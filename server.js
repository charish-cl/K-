import http from 'node:http';
import { mkdir, readFile, writeFile, appendFile, unlink, readdir } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';
import nodemailer from 'nodemailer';
import { calculateSma, calculateBreakthroughs, calculateSignals, runStrategy, buildStopLine, STRATEGIES, getStrategy } from './strategy-core.js';
import { aggregateWeekly, readLocalDaily } from './local-market-data.js';

const root = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.env.PORT || 3000);
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8', '.svg': 'image/svg+xml' };
const cacheDir = join(root, '.cache');
const cacheTtl = 5 * 60 * 1000;
const alertSubscriptions = new Set();
const sellSubscriptions = new Set();
// 每只订阅股票使用的策略（勾选提醒时的当前策略），默认 K 均。
const alertStrategy = new Map();
const alertState = new Map();
const alertStateFile = join(cacheDir, 'stock-alert-state.json');
const alertTransport = process.env.ALERT_SMTP_HOST && process.env.ALERT_SMTP_USER && process.env.ALERT_SMTP_PASS
  ? nodemailer.createTransport({ host: process.env.ALERT_SMTP_HOST, port: Number(process.env.ALERT_SMTP_PORT || 465), secure: process.env.ALERT_SMTP_SECURE !== 'false', auth: { user: process.env.ALERT_SMTP_USER, pass: process.env.ALERT_SMTP_PASS } })
  : null;

function chinaDate() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
}

async function loadAlertState() {
  try {
    const saved = JSON.parse(await readFile(alertStateFile, 'utf8'));
    Object.entries(saved).forEach(([symbol, state]) => alertState.set(symbol, state));
  } catch {}
}

async function saveAlertState() {
  await mkdir(cacheDir, { recursive: true });
  await writeFile(alertStateFile, JSON.stringify(Object.fromEntries(alertState)), 'utf8');
}

// 检查单只股票的买卖提醒：用所选策略回测识别"最近两天"的策略交易（买入/主动卖出/止损卖出）。
async function checkStockAlert(symbol, strategyId = 'junxian') {
  const buyOn = alertSubscriptions.has(symbol);
  const sellOn = sellSubscriptions.has(symbol);
  if (!buyOn && !sellOn) return { symbol, sent: false, reason: 'alert-disabled' };
  const strategy = getStrategy(alertStrategy.get(symbol) || strategyId);
  // 复用行情缓存，按策略声明的周期拉数据（周线策略读本地数据集）。
  const { result } = await getSeries(symbol, strategy.adjustDays(90), strategy.timeframe);
  const data = result.data;
  if (!data?.length) return { symbol, sent: false, reason: 'no-data' };
  const signals = strategy.generateSignals(data);
  const strategyResult = runStrategy(data, signals, 1);
  const since = Date.now() / 1000 - 2 * 86400;
  // 只提醒最近两天（48 小时）内出现的信号；休市日不会补发更早的老信号。
  const today = chinaDate();
  const state = alertState.get(symbol) || {};
  const name = result.name || symbol;
  const lastClose = data.at(-1).close;
  // 当前动态止损（策略仍持仓时随前低上移；用于邮件中提示当前防线）。均线穿越等无止损策略返回空。
  const holdingPosition = (() => {
    const lastBuyIndex = strategyResult.trades.findLastIndex((trade) => trade.type === 'buy');
    return lastBuyIndex >= 0 && strategyResult.trades.findLastIndex((trade) => trade.type === 'sell') < lastBuyIndex ? strategyResult.trades[lastBuyIndex] : null;
  })();
  let dynamicStop = null;
  if (holdingPosition?.stopPeriod) {
    const stopLine = buildStopLine(data, strategyResult);
    dynamicStop = stopLine.points.at(-1)?.value ?? null;
  }
  const pct = (value, base) => base ? ((value - base) / base * 100).toFixed(1) : '--';
  const sendAlert = async (direction, trade, body) => {
    if (!alertTransport || !process.env.ALERT_RECEIVER) return { symbol, sent: false, reason: 'smtp-not-configured' };
    const beijingTime = new Date(trade.time * 1000).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
    await alertTransport.sendMail({
      from: process.env.ALERT_SMTP_USER,
      to: process.env.ALERT_RECEIVER,
      subject: `【股票${direction}提醒】${name}(${symbol}) ${trade.pattern || trade.reason || ''}`,
      text: `${name}（${symbol}）最近两天出现${direction}信号\n${body}\n信号时间：${beijingTime}\n当前价格：${lastClose.toFixed(2)}\n（同方向每天最多提醒一次）`,
    });
    return { symbol, sent: true, reason: 'sent', direction };
  };
  const outcomes = [];
  // 买点：策略最近两天执行的买入（含初始止损位、当前动态止损与距离百分比，方便下单时直接设置）。
  if (buyOn) {
    const lastBuy = [...strategyResult.trades].reverse().find((trade) => trade.type === 'buy' && trade.time >= since);
    if (lastBuy && state.buyDate !== today) {
      const body = [
        `原因：${lastBuy.pattern}`,
        `级别：${lastBuy.source}`,
        `买入价：${lastBuy.price.toFixed(2)}`,
        lastBuy.stopPeriod ? `初始止损：${lastBuy.initialStop?.toFixed?.(2) ?? '--'}（SMA${lastBuy.stopPeriod} 级别，距买入价 ${pct(lastBuy.initialStop, lastBuy.price)}%）` : `平仓规则：${strategy.description}`,
        dynamicStop ? `当前动态止损：${dynamicStop.toFixed(2)}（距现价 ${pct(dynamicStop, lastClose)}%，跌破即卖出）` : null,
      ].filter(Boolean).join('\n');
      const outcome = await sendAlert('买入', lastBuy, body);
      if (outcome.sent) { state.buyDate = today; state.buyTime = lastBuy.time; alertState.set(symbol, state); await saveAlertState(); }
      outcomes.push(outcome);
    }
  }
  // 卖点：策略最近两天执行的卖出（主动跌破前低或动态止损），排除回测结束的强制平仓。
  if (sellOn) {
    const lastSell = [...strategy.trades].reverse().find((trade) => trade.type === 'sell' && trade.time >= since && !trade.forcedExit);
    if (lastSell && state.sellDate !== today) {
      const profitText = Number.isFinite(lastSell.returnPct) ? `本笔收益：${lastSell.returnPct.toFixed(2)}%\n` : '';
      const stopText = dynamicStop ? `当前动态止损：${dynamicStop.toFixed(2)}（距现价 ${pct(dynamicStop, lastClose)}%）\n` : '';
      const outcome = await sendAlert('卖出', lastSell, `原因：${lastSell.reason}\n止损级别：SMA${lastSell.stopPeriod}\n卖出价：${lastSell.price.toFixed(2)}\n${profitText}${stopText}`);
      if (outcome.sent) { state.sellDate = today; state.sellTime = lastSell.time; alertState.set(symbol, state); await saveAlertState(); }
      outcomes.push(outcome);
    }
  }
  const sent = outcomes.find((outcome) => outcome.sent);
  return sent || { symbol, sent: false, reason: 'no-today-signal' };
}

async function checkSubscribedAlerts() {
  const symbols = new Set([...alertSubscriptions, ...sellSubscriptions]);
  await Promise.all([...symbols].map((symbol) => checkStockAlert(symbol, alertStrategy.get(symbol) || 'junxian').catch((error) => ({ symbol, sent: false, reason: error.message }))));
}

loadAlertState().catch(() => {});
restoreScanDone().catch(() => {});
setInterval(() => { checkSubscribedAlerts().catch(() => {}); }, 30 * 60 * 1000);

async function readCache(key, ttl = cacheTtl) {
  try {
    const file = await readFile(join(cacheDir, `${key}.json`), 'utf8');
    const cached = JSON.parse(file);
    return Date.now() - cached.createdAt < ttl ? cached.value : null;
  } catch {
    return null;
  }
}

// 新浪时间使用中国时区。只有交易时段才检查上游，收盘后直接使用本地缓存。
function chinaNow() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date());
  return Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
}

function latestClosedBarTime() {
  const now = chinaNow();
  const weekday = !['Sat', 'Sun'].includes(now.weekday);
  const minutes = Number(now.hour) * 60 + Number(now.minute);
  const shanghaiYmd = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(date);
  // 周末：最近已收盘 K 线是上周五 15:00；缓存末根更早就必须增量补齐（周末打开页面也要能看到周五数据）。
  if (!weekday) {
    const friday = new Date(Date.now() - (now.weekday === 'Sat' ? 1 : 2) * 86400000);
    return Math.floor(new Date(`${shanghaiYmd(friday)}T15:00:00+08:00`).getTime() / 1000);
  }
  let closeMinutes = 0;
  if (minutes >= 900) closeMinutes = 900;
  else if (minutes >= 810) closeMinutes = 780 + Math.floor((minutes - 780) / 30) * 30;
  else if (minutes >= 690) closeMinutes = 690;
  else if (minutes >= 570) closeMinutes = 570 + Math.floor((minutes - 570) / 30) * 30;
  if (!closeMinutes) {
    // 开盘前：上一交易日 15:00（周一凌晨回退到周日，其数据等同周五收盘）。
    const prev = new Date(Date.now() - 86400000);
    return Math.floor(new Date(`${shanghaiYmd(prev)}T15:00:00+08:00`).getTime() / 1000);
  }
  const hh = String(Math.floor(closeMinutes / 60)).padStart(2, '0');
  const mm = String(closeMinutes % 60).padStart(2, '0');
  return Math.floor(new Date(`${now.year}-${now.month}-${now.day}T${hh}:${mm}:00+08:00`).getTime() / 1000);
}

function shouldCheckNewBars(data) {
  if (!data?.length) return true;
  const latestClosed = latestClosedBarTime();
  return latestClosed !== null && data.at(-1).time < latestClosed;
}

function cacheCoversBegin(entry, beginTime) {
  if (!entry || !Array.isArray(entry.data) || !entry.data.length) return false;
  // 优先用上次成功拉取的起始时间：停牌/新股数据不足时，实际第一根 K 线会晚于请求范围，但该范围已拉取过，无需重复请求。
  const earliest = Number.isFinite(entry.fetchedBegin) ? Math.min(entry.fetchedBegin, entry.data[0].time) : entry.data[0].time;
  return earliest <= beginTime;
}

function mergeKlines(...sets) {
  return [...new Map(sets.flat().map((item) => [item.time, item])).values()].sort((a, b) => a.time - b.time);
}

function isShanghaiSymbol(code) {
  // 上交所股票、科创板和基金/ETF 均使用 sh 前缀；5xxxxx 覆盖 510300 等沪市 ETF。
  return /^(5|600|601|603|605|688)/.test(code);
}

async function writeCache(key, value) {
  await mkdir(cacheDir, { recursive: true });
  await writeFile(join(cacheDir, `${key}.json`), JSON.stringify({ createdAt: Date.now(), value }), 'utf8');
}

function marketCode(symbol) {
  const code = symbol.trim().toUpperCase().replace(/^(SH|SZ|BJ)/, '');
  if (!/^\d{6}$/.test(code)) throw new Error('请输入 6 位 A 股代码，例如 600519');
  if (isShanghaiSymbol(code)) return `1.${code}`;
  if (/^(000|001|002|003|300|301)/.test(code)) return `0.${code}`;
  if (/^(430|830|831|832|833|834|835|836|837|838|839|870|871|872|873|920)/.test(code)) return `0.${code}`;
  throw new Error('暂不支持该市场代码');
}

async function getKlines(url) {
  const response = await fetch(url, { headers: { Referer: 'https://quote.eastmoney.com/' } });
  if (!response.ok) throw new Error(`行情服务返回 HTTP ${response.status}`);
  const payload = await response.json();
  if (!payload.data?.klines?.length) throw new Error('没有找到该股票的 30 分钟行情');
  return payload.data.klines.map((row) => {
    const [date, open, close, high, low, volume, amount] = row.split(',');
    return { time: Math.floor(new Date(date.replace(' ', 'T') + '+08:00').getTime() / 1000), open: +open, close: +close, high: +high, low: +low, volume: +volume, amount: +amount };
  }).filter((item) => Number.isFinite(item.time) && item.open > 0);
}

async function getSinaKlines(symbol, days) {
  const code = symbol.trim().replace(/^(SH|SZ|BJ)/i, '');
  const prefix = isShanghaiSymbol(code) ? 'sh' : 'sz';
  const url = `https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20_${Date.now()}=/CN_MarketData.getKLineData?symbol=${prefix}${code}&scale=30&ma=no&datalen=1024`;
  const response = await fetch(url, { headers: { Referer: 'https://finance.sina.com.cn/' } });
  if (!response.ok) throw new Error(`备用行情服务返回 HTTP ${response.status}`);
  const text = await response.text();
  const start = text.indexOf('['), end = text.lastIndexOf(']');
  if (start < 0 || end < start) throw new Error('备用行情返回格式异常');
  const rows = JSON.parse(text.slice(start, end + 1));
  if (!rows.length) throw new Error('没有找到该股票的 30 分钟行情');
  return rows.map((row) => ({ time: Math.floor(new Date(row.day.replace(' ', 'T') + '+08:00').getTime() / 1000), open: +row.open, close: +row.close, high: +row.high, low: +row.low, volume: +row.volume })).filter((item) => Number.isFinite(item.time) && item.open > 0);
}

async function getTencentKlines(symbol) {
  const code = symbol.trim().replace(/^(SH|SZ|BJ)/i, '');
  const prefix = isShanghaiSymbol(code) ? 'sh' : 'sz';
  const response = await fetch(`https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=${prefix}${code}`);
  if (!response.ok) throw new Error(`腾讯行情服务返回 HTTP ${response.status}`);
  const payload = await response.json();
  const rows = payload.data?.[`${prefix}${code}`]?.data?.data;
  if (!Array.isArray(rows) || !rows.length) throw new Error('腾讯行情没有返回分钟数据');
  let previous = 0;
  return rows.map((row) => {
    const [clock, price, volume, amount] = row.split(' ');
    const close = +price;
    const open = previous || close;
    previous = close;
    return { time: Math.floor(new Date(`${new Date().toISOString().slice(0, 10)}T${clock}:00+08:00`).getTime() / 1000), open, high: Math.max(open, close), low: Math.min(open, close), close, volume: +volume, amount: +amount };
  }).filter((item) => item.open > 0);
}

async function getStockName(symbol) {
  const code = symbol.trim().replace(/^(SH|SZ|BJ)/i, '');
  const prefix = isShanghaiSymbol(code) ? 'sh' : 'sz';
  try {
    const response = await fetch(`https://qt.gtimg.cn/q=${prefix}${code}`);
    const text = new TextDecoder('gb18030').decode(await response.arrayBuffer());
    const fields = text.split('~');
    if (fields[1]) return fields[1];
  } catch {}
  try {
    const response = await fetch(`https://suggest3.sinajs.cn/suggest/type=11,12&key=${code}`);
    const text = await response.text();
    const match = text.match(/name=([^,]+)/);
    if (match?.[1]) return match[1];
  } catch {}
  return code;
}

// 同一股票的上游请求合并：并发请求共享同一 Promise，成功后 60 秒内直接用缓存。
const upstreamInFlight = new Map();
const upstreamFreshUntil = new Map();
const upstreamFreshTtl = 60 * 1000;

// 增量拉取：缓存已覆盖请求范围时，只请求末根 K 线之后的新数据（东财 beg=末根日期，merge 去重）。
async function fetchIncrementalKlines(symbol, lastTime, timeframe = '30m') {
  const secid = marketCode(symbol);
  const begDate = new Date(lastTime * 1000).toISOString().slice(0, 10).replaceAll('-', '');
  const endDate = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const params = new URLSearchParams({ secid, klt: timeframe === 'day' ? '101' : '102', fqt: '1', beg: begDate, end: endDate, lmt: '1000', fields1: 'f1,f2,f3,f4,f5,f6', fields2: 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61', ut: 'fa5fd1943c7b386f172d6893dbbfa10b' });
  return getKlines(`https://push2his.eastmoney.com/api/qt/stock/kline/get?${params}`);
}

// 本地数据集只有代码没有名称：从全市场清单缓存补齐（universe 拉取时带名称）。
async function lookupStockName(symbol) {
  try {
    const universe = await readCache('universe', Number.MAX_SAFE_INTEGER);
    const found = Array.isArray(universe) ? universe.find((item) => item.code === symbol) : null;
    if (found?.name) return found.name;
  } catch {}
  return null;
}

async function fetchUpstreamSeries(symbol, days, cached, cacheKey, timeframe = '30m') {
  if (timeframe !== '30m') {
    const localDaily = await readLocalDaily(symbol, timeframe === 'week' ? days * 7 : days);
    const data = timeframe === 'week' ? aggregateWeekly(localDaily) : localDaily;
    // 周线数据可能因 ETF 上市时间较晚而不足 150 根，仍返回真实数据，页面会按实际长度处理 SMA150。
    if (data.length >= (timeframe === 'week' ? 30 : 150)) {
      // 名称优先用缓存中的真实名称，缓存缺失或只是代码时查全市场清单，最后退回代码。
      const cachedName = cached?.name && cached.name !== symbol.toUpperCase() ? cached.name : null;
      const name = cachedName || await lookupStockName(symbol) || symbol.toUpperCase();
      const result = { symbol: symbol.toUpperCase(), name, interval: timeframe, source: 'LightGBM_Alpha300', data, fetchedBegin: data[0]?.time };
      await writeCache(cacheKey, result);
      upstreamFreshUntil.set(cacheKey, Date.now() + upstreamFreshTtl);
      return result;
    }
    throw new Error(`本地日线数据不足：${data.length} 根`);
  }
  // 增量优先：缓存已覆盖请求范围时只拉新 K 线（日常更新从"半年全量"降为"当天几根"），失败自动回退全量。
  if (cached?.data?.length && cacheCoversBegin(cached, Math.floor((Date.now() - days * 86400000) / 1000))) {
    try {
      const incremental = await fetchIncrementalKlines(symbol, cached.data.at(-1).time, timeframe);
      const fresh = incremental.filter((bar) => bar.time > cached.data.at(-1).time);
      if (fresh.length) {
        const merged = mergeKlines(cached.data, incremental);
        const result = { ...cached, data: merged, incremental: true };
        await writeCache(cacheKey, result);
        upstreamFreshUntil.set(cacheKey, Date.now() + upstreamFreshTtl);
        return result;
      }
      // 没有新数据（收盘后/周末）：末根已是最新，直接复用缓存。
      upstreamFreshUntil.set(cacheKey, Date.now() + upstreamFreshTtl);
      return { ...cached, incremental: true };
    } catch { /* 增量失败（限流/接口异常）走全量 */ }
  }
  const secid = marketCode(symbol);
  const end = new Date();
  const begin = new Date(end.getTime() - days * 86400000);
  const datePart = (date) => date.toISOString().slice(0, 10).replaceAll('-', '');
  const params = new URLSearchParams({ secid, klt: timeframe === 'day' ? '101' : timeframe === 'week' ? '102' : '30', fqt: '1', beg: datePart(begin), end: datePart(end), lmt: '1000', fields1: 'f1,f2,f3,f4,f5,f6', fields2: 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61', ut: 'fa5fd1943c7b386f172d6893dbfba10b' });
  let data;
  let source = '';
  const errors = [];
  const historicalLoader = async () => {
    const beginDate = datePart(begin);
    const endDate = datePart(end);
    const rows = await getHistoricalChunks(symbol, `${beginDate.slice(0, 4)}-${beginDate.slice(4, 6)}-${beginDate.slice(6, 8)}`, `${endDate.slice(0, 4)}-${endDate.slice(4, 6)}-${endDate.slice(6, 8)}`);
    if (rows.length < 150) throw new Error('东方财富历史 K 线数量不足');
    return rows;
  };
  // 数据完整性校验：行情源限流时可能返回"只到最近 N 根"的截断数据。
  // 判据：窗口应有大半年数据（期望根数 ≈ days × 5.7），实际根数明显偏少且首根远晚于请求起点，视为截断。
  const beginTime = Math.floor(begin.getTime() / 1000);
  const expectedBars = timeframe === 'day' ? Math.round(days * 0.7) : timeframe === 'week' ? Math.round(days / 7 * 0.7) : Math.round(days * 5.7);
  const verifyRows = (rows, name) => {
    if (rows.length >= expectedBars * 0.7) return rows;
    const firstTime = rows[0]?.time ?? 0;
    if (firstTime > beginTime + 14 * 86400) throw new Error(`${name} 返回数据被截断（${rows.length} 根）`);
    // 首根贴近请求起点说明该股本来就只有这些数据（次新/长期停牌），不是截断。
    return rows;
  };
  // 半年内的 30 分钟 K 线不超过 1000 根，单次请求即可取全，比分月拉取快数倍。
  // 全部通道都经过 verifyRows 校验：限流期任何通道都可能只返回"最近 N 根"的截断数据。
  const loaders = timeframe !== '30m'
    ? [['Eastmoney', async () => verifyRows(await getKlines(`https://push2his.eastmoney.com/api/qt/stock/kline/get?${params}`), '东财')]]
    : days > 60
    ? [['Eastmoney', async () => verifyRows(await getKlines(`https://push2his.eastmoney.com/api/qt/stock/kline/get?${params}`), '东财')], ['EastmoneyMonthly', async () => verifyRows(await historicalLoader(), '东财分月')], ['Sina', async () => { const rows = await getSinaKlines(symbol, days); if (rows.length < 150) throw new Error('新浪历史 K 线数量不足'); return verifyRows(rows, '新浪'); }]]
    : [['Sina', () => getSinaKlines(symbol, days)], ['Tencent', () => getTencentKlines(symbol)], ['Eastmoney', () => getKlines(`https://push2his.eastmoney.com/api/qt/stock/kline/get?${params}`)]];
  for (const [name, loader] of loaders) {
    try { data = await loader(); source = name; break; } catch (error) { errors.push(error.message); }
  }
  if (!data?.length) throw new Error(`免费数据源均不可用：${errors.join('；')}`);
  const name = await getStockName(symbol);
  const merged = cached ? mergeKlines(cached.data, data) : data;
  // fetchedBegin 只在数据真正覆盖请求起点时才标记覆盖；数据天然不足（次新/停牌）时用真实起点，
  // 避免残缺数据被"虚标覆盖"后永远不再重拉（恒瑞 248 根 bug 的根源）。
  const actualFirst = merged[0]?.time ?? Number.POSITIVE_INFINITY;
  const coversRequest = actualFirst <= beginTime + 14 * 86400;
  const result = { symbol: symbol.toUpperCase(), name: cached?.name || name, interval: '30m', source, data: merged, fetchedBegin: coversRequest ? Math.min(beginTime, cached?.fetchedBegin ?? Number.POSITIVE_INFINITY) : Math.min(actualFirst, cached?.fetchedBegin ?? Number.POSITIVE_INFINITY) };
  await writeCache(cacheKey, result);
  upstreamFreshUntil.set(cacheKey, Date.now() + upstreamFreshTtl);
  return result;
}

async function getSeries(symbol, days, timeframe = '30m') {
  const cacheKey = `series-${symbol}-${timeframe}`;
  const beginTime = Math.floor((Date.now() - days * 86400000) / 1000);
  // 行情缓存长期保留；是否请求新 K 线由交易时段和最后一根已收盘 K 线决定。
  const cached = await readCache(cacheKey, Number.MAX_SAFE_INTEGER);
  if (cached && cacheCoversBegin(cached, beginTime)) {
    // 本地日线/周线数据集不会像 30 分钟行情一样实时变化，命中缓存后直接返回，
    // 避免每次切换周期都重新启动 Python 和扫描 Parquet。
    if (timeframe !== '30m') return { result: cached, beginTime, cacheHit: true };
    if (!shouldCheckNewBars(cached.data)) return { result: cached, beginTime, cacheHit: true };
    // 交易时段 60 秒内上游刚成功过，直接用缓存，避免轮询重复请求上游。
    if (Date.now() < (upstreamFreshUntil.get(cacheKey) || 0)) return { result: cached, beginTime, cacheHit: true };
  }
  let promise = upstreamInFlight.get(cacheKey);
  if (!promise) {
    promise = fetchUpstreamSeries(symbol, days, cached, cacheKey, timeframe).finally(() => { upstreamInFlight.delete(cacheKey); });
    upstreamInFlight.set(cacheKey, promise);
  }
  const result = await promise;
  // 并发共享的结果可能来自更小的观察范围，覆盖不了本次请求时单独补拉。
  if (!cacheCoversBegin(result, beginTime)) return { result: await fetchUpstreamSeries(symbol, days, result, cacheKey, timeframe), beginTime, cacheHit: false };
  return { result, beginTime, cacheHit: false };
}

async function handleApi(url, response) {
  const symbol = url.searchParams.get('symbol') || '600519';
  const timeframe = ['30m', 'day', 'week'].includes(url.searchParams.get('timeframe')) ? url.searchParams.get('timeframe') : '30m';
  const maxDays = timeframe === '30m' ? 180 : 5000;
  const days = Math.min(Math.max(Number(url.searchParams.get('days') || 90), 5), maxDays);
  const { result, beginTime, cacheHit } = await getSeries(symbol, days, timeframe);
  response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(cacheHit ? { 'X-Cache': 'HIT' } : {}) });
  response.end(JSON.stringify({ ...result, data: result.data.filter((item) => item.time >= beginTime) }));
}

async function handleAlertSubscription(url, response) {
  const symbol = (url.searchParams.get('symbol') || '').replace(/^(SH|SZ|BJ)/i, '');
  const enabled = url.searchParams.get('enabled') === 'true';
  // type=buy 买点提醒 / type=sell 卖点提醒；分开勾选，买入后可只开卖点提醒。
  const type = url.searchParams.get('type') === 'sell' ? 'sell' : 'buy';
  // 记住勾选时使用的策略，提醒按该策略的周期与信号发送。
  const strategyId = url.searchParams.get('strategy') || 'junxian';
  if (!/^\d{6}$/.test(symbol)) throw new Error('请输入 6 位股票代码');
  const pool = type === 'sell' ? sellSubscriptions : alertSubscriptions;
  if (enabled) { pool.add(symbol); alertStrategy.set(symbol, strategyId); }
  else pool.delete(symbol);
  if (!alertSubscriptions.has(symbol) && !sellSubscriptions.has(symbol)) alertStrategy.delete(symbol);
  response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify({ symbol, enabled: pool.has(symbol), type, strategy: alertStrategy.get(symbol) || strategyId, dailyLimit: 1 }));
}

async function getHistoricalChunks(symbol, beginDate, endDate) {
  const secid = marketCode(symbol);
  const begin = new Date(`${beginDate}T00:00:00+08:00`);
  const end = new Date(`${endDate}T23:59:59+08:00`);
  const chunks = [];
  for (let cursor = new Date(begin.getFullYear(), begin.getMonth(), 1); cursor <= end; cursor.setMonth(cursor.getMonth() + 1)) {
    const chunkEnd = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0, 23, 59, 59);
    const chunkStart = cursor < begin ? begin : cursor;
    const actualEnd = chunkEnd > end ? end : chunkEnd;
    const params = new URLSearchParams({ secid, klt: '30', fqt: '1', beg: chunkStart.toISOString().slice(0, 10).replaceAll('-', ''), end: actualEnd.toISOString().slice(0, 10).replaceAll('-', ''), lmt: '1000', fields1: 'f1,f2,f3,f4,f5,f6', fields2: 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61', ut: 'fa5fd1943c7b386f172d6893dbfba10b' });
    chunks.push(`https://push2his.eastmoney.com/api/qt/stock/kline/get?${params}`);
  }
  // 各月数据并行请求，避免串行逐月等待拖慢冷启动。
  const pages = await Promise.all(chunks.map(async (url) => {
    let lastError = null;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const rows = await getKlines(url);
        if (rows.length) return rows;
      } catch (error) {
        lastError = error;
        if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, attempt * 500));
      }
    }
    if (lastError) console.warn(`[history] ${symbol} 月度请求失败: ${lastError.message}`);
    return [];
  }));
  const result = [...new Map(pages.flat().map((item) => [item.time, item])).values()].sort((a, b) => a.time - b.time);
  if (!result.length) throw new Error('东方财富分月历史数据全部请求失败');
  return result;
}

async function handleBacktestData(url, response) {
  const symbols = (url.searchParams.get('symbols') || '000858,601318,600036,300750,002594').split(',').filter((symbol) => /^\d{6}$/.test(symbol));
  const begin = url.searchParams.get('begin') || '20260101';
  const end = url.searchParams.get('end') || '20261117';
  const cacheKey = `backtest-${symbols.join('-')}-${begin}-${end}`;
  const cached = await readCache(cacheKey);
  if (cached) {
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'X-Cache': 'HIT' });
    response.end(JSON.stringify(cached));
    return;
  }
  const beginDate = `${begin.slice(0, 4)}-${begin.slice(4, 6)}-${begin.slice(6, 8)}`;
  const endDate = `${end.slice(0, 4)}-${end.slice(4, 6)}-${end.slice(6, 8)}`;
  const entries = await Promise.all(symbols.map(async (symbol) => {
    try { return [symbol, { data: await getHistoricalChunks(symbol, beginDate, endDate) }]; }
    catch (error) { return [symbol, { error: error.message, data: [] }]; }
  }));
  response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  const result = { begin, end, interval: '30m', data: Object.fromEntries(entries) };
  await writeCache(cacheKey, result);
  response.end(JSON.stringify(result));
}

// ---------------- 全市场策略扫描 ----------------

const EM_LIST_URL = 'https://push2.eastmoney.com/api/qt/clist/get';
// A 股清单：沪主板、深主板、创业板、科创板；北交所用独立 fs；ETF 走新浪接口。
const EM_LIST_FS = 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23';
const EM_LIST_FS_BJ = 'm:0+t:81+s:2048';
const EM_LIST_FIELDS = 'f2,f3,f6,f12,f14,f20,f100';
const SCAN_MIN_BARS = 350;
// 并发与节流：并发过高会把行情源打到限流，返回截断数据（恒瑞 248 根事故的根源）。
const SCAN_WORKERS = 4;
const SCAN_REQUEST_GAP = 120;
const SCAN_RETRY_COOLDOWN = 90 * 1000;

// 拉取日志：每次回测用的数据源、根数、首末日期都落盘，可在 .cache/scan-pull.log 核对。
async function appendScanLog(line) {
  try {
    await mkdir(cacheDir, { recursive: true });
    await appendFile(join(cacheDir, 'scan-pull.log'), `${new Date().toLocaleString('zh-CN', { hour12: false })} ${line}\n`);
  } catch {}
}
const ALL_BOARDS = ['SH_MAIN', 'SZ_MAIN', 'CHINEXT', 'STAR', 'BJ', 'ETF'];

// 按代码段判断板块：沪 ETF(5 开头)与深 ETF(15 开头)单独标记，其余沿用 K均 的市场划分。
function boardOf(code) {
  if (/^(5)/.test(code)) return 'ETF';
  if (/^(15)/.test(code)) return 'ETF';
  if (/^(43|83|87|92)/.test(code)) return 'BJ';
  if (/^(688|689)/.test(code)) return 'STAR';
  if (/^(30|301)/.test(code)) return 'CHINEXT';
  if (/^(6)/.test(code)) return 'SH_MAIN';
  return 'SZ_MAIN';
}

// 拉取全市场 A 股清单（剔除 ST/退市），缓存 12 小时。进程冷启动时首个请求偶发被重置，带重试。
async function fetchJsonWithRetry(url, headers, attempts = 3) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, { headers });
      if (response.ok) return await response.json();
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, attempt * 700));
  }
  throw lastError;
}

// ETF 段拉取失败时的兜底清单：覆盖常见宽基与大盘指数 ETF。
const CORE_ETFS = [
  { code: '510050', name: '上证50ETF' }, { code: '510300', name: '沪深300ETF' }, { code: '510500', name: '中证500ETF' },
  { code: '510880', name: '红利ETF' }, { code: '512100', name: '中证1000ETF' }, { code: '512880', name: '证券ETF' },
  { code: '512480', name: '半导体ETF' }, { code: '515050', name: '5G通信ETF' }, { code: '515700', name: '新能车ETF' },
  { code: '516160', name: '新能源ETF' }, { code: '518880', name: '黄金ETF' }, { code: '588000', name: '科创50ETF' },
  { code: '159915', name: '创业板ETF' }, { code: '159919', name: '沪深300ETF' }, { code: '159949', name: '创业板50ETF' },
  { code: '159611', name: '电力ETF' }, { code: '159865', name: '养殖ETF' }, { code: '159766', name: '旅游ETF' },
  { code: '513050', name: '中概互联网ETF' }, { code: '513100', name: '纳指ETF' },
];

// ETF 清单走新浪接口（东财 clist 对基金类 fs 表达式返回空数据），返回新浪 GBK 文本需解码。
async function fetchEtfUniverse() {
  const items = [];
  for (let page = 1; page <= 30; page += 1) {
    const url = `https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData?page=${page}&num=100&sort=symbol&asc=1&node=etf_hq_fund`;
    const response = await fetch(url, { headers: { Referer: 'https://finance.sina.com.cn/' } });
    if (!response.ok) throw new Error(`新浪 ETF 清单返回 HTTP ${response.status}`);
    const rows = JSON.parse(new TextDecoder('gb18030').decode(await response.arrayBuffer()));
    if (!Array.isArray(rows) || !rows.length) break;
    rows.forEach((row) => {
      const code = String(row.code ?? '').trim();
      const name = String(row.name ?? '').trim();
      if (!/^\d{6}$/.test(code) || !name || /退|ST/.test(name)) return;
      items.push({ code, name, board: 'ETF', price: Number(row.trade) || null, changePct: Number(row.changepercent) || null });
    });
    if (rows.length < 100) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return items;
}

async function fetchUniverse() {
  const cached = await readCache('universe', 12 * 3600 * 1000);
  // 全市场清单接口偶发被上游断开时，允许使用旧缓存保证龙头/扫描页面可用。
  const stale = cached || await readCache('universe', Number.MAX_SAFE_INTEGER);
  if (cached) return cached;
  const items = [];
  // A 股与北交所走东财 clist（必须成功）；ETF 走新浪，失败时用内置宽基兜底。
  const segments = [['A股', EM_LIST_FS, true], ['北交所', EM_LIST_FS_BJ, false]];
  for (const [label, fs, required] of segments) {
    let segmentFailed = false;
    for (let page = 1; page <= 80; page += 1) {
      // 东财清单接口对 fs 中的 + 号敏感，URLSearchParams 会编码成 %2B 导致连接被断开，必须手动拼接。po=0 按代码升序。
      const query = `pn=${page}&pz=100&po=0&np=1&fltt=2&invt=2&fid=f12&fs=${fs}&fields=${EM_LIST_FIELDS}`;
      let payload;
      try {
        payload = await fetchJsonWithRetry(`${EM_LIST_URL}?${query}`, { Referer: 'https://quote.eastmoney.com/' }, 4);
      } catch (error) {
        if (required && stale?.length) {
          console.warn(`[scan] ${label} 清单拉取失败，使用旧缓存`);
          return stale;
        }
        if (required) throw error;
        segmentFailed = true;
        break;
      }
      // 东财列表接口在部分分页大小下返回对象而非数组，两种都要兼容。
      const rows = Array.isArray(payload.data?.diff) ? payload.data.diff : Object.values(payload.data?.diff || {});
      if (!rows.length) break;
      rows.forEach((row) => {
        const code = String(row.f12 ?? '').trim();
        const name = String(row.f14 ?? '').trim();
        if (!/^\d{6}$/.test(code) || !name || /ST|退/.test(name)) return;
        // f6 成交额、f20 总市值、f100 东财行业，用于龙头判定与展示。
        items.push({ code, name, board: boardOf(code), price: Number(row.f2) || null, changePct: Number(row.f3) || null, amount: Number(row.f6) || null, marketCap: Number(row.f20) || null, industry: String(row.f100 ?? '').trim() || null });
      });
      // total 是当前 fs 段的总数，翻满即止。
      if (page * 100 >= (payload.data?.total ?? 0)) break;
    }
    if (segmentFailed) console.warn(`[scan] ${label} 清单拉取失败，跳过该板块`);
    // 段与段之间稍作停顿，降低被行情源限流的概率。
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  try {
    const etfs = await fetchEtfUniverse();
    etfs.forEach((etf) => { if (!items.some((item) => item.code === etf.code)) items.push(etf); });
  } catch (error) {
    console.warn(`[scan] ETF 清单拉取失败（${error.message}），使用内置宽基 ETF 兜底`);
  }
  // ETF 拉取异常时兜底：内置主流宽基 ETF，保证"ETF基金"板块始终可用。
  if (!items.some((item) => item.board === 'ETF')) {
    CORE_ETFS.forEach((etf) => { if (!items.some((item) => item.code === etf.code)) items.push({ ...etf, board: 'ETF', price: null, changePct: null }); });
  }
  if (items.length < 1000) {
    if (stale?.length) {
      console.warn(`[scan] 股票清单数量异常（${items.length} 只），使用旧缓存`);
      return stale;
    }
    throw new Error(`股票清单数量异常（${items.length} 只）`);
  }
  await writeCache('universe', items);
  return items;
}

function annualizedReturn(returnPct, spanDays) {
  if (!Number.isFinite(returnPct) || spanDays <= 0) return null;
  return ((1 + returnPct / 100) ** (365 / spanDays) - 1) * 100;
}

// 对单只股票跑指定策略回测并返回统计行（不做阈值过滤，由调用方筛选）。
// 筛选标准是策略区间收益（按买卖点回测的直接收益），年化仅作参考字段。
function evaluateStrategyRow(data, strategyId = 'junxian') {
  const strategy = getStrategy(strategyId);
  if (!Array.isArray(data) || data.length < strategy.minBars) return null;
  const spanDays = (data.at(-1).time - data[0].time) / 86400;
  if (spanDays < 60) return null;
  const signals = strategy.generateSignals(data);
  const result = runStrategy(data, signals, 1);
  if (result.trades.length < 2) return null;
  const lastBuy = [...result.trades].reverse().find((trade) => trade.type === 'buy') || null;
  return { strategy: strategy.id, annual: annualizedReturn(result.returnPct, spanDays), returnPct: result.returnPct, spanDays, wins: result.wins, losses: result.losses, tradeCount: result.trades.length, winRate: result.wins + result.losses > 0 ? Math.round((result.wins / (result.wins + result.losses)) * 1000) / 10 : 0, lastBuyTime: lastBuy?.time || 0, lastBuyPattern: lastBuy?.pattern || '' };
}

// 策略结果内存缓存：同一天数据（末根 K 线不变）重扫直接复用，不再读文件重算。
// 勾选板块、调阈值都由前端本地过滤，服务端只按观察范围（days）真实重算。
const strategyRowCache = new Map();
// 无数据负缓存：行情源确认没有 30 分钟数据的股票（大量次新 ETF），短期内跳过避免每轮重复请求。
const noDataUntil = new Map();
const NODATA_TTL = 2 * 3600 * 1000;

function getCachedStrategyRow(symbol, days, data, strategyId = 'junxian') {
  const lastTime = data.at(-1)?.time ?? 0;
  const cacheKey = `${strategyId}:${symbol}`;
  const cached = strategyRowCache.get(cacheKey);
  if (cached && cached.days === days && cached.lastTime === lastTime && cached.bars === data.length) return cached;
  const entry = { days, lastTime, bars: data.length, row: evaluateStrategyRow(data, strategyId), evaluatedAt: Date.now() };
  strategyRowCache.set(cacheKey, entry);
  return entry;
}

// 龙头名单：同一行业内总市值最大的股票即为该行业龙头（全市场口径，与扫描范围无关）。
function buildLeaderSet(universe) {
  const leaders = new Set();
  const byIndustry = new Map();
  universe.forEach((item) => {
    if (!item.industry || !item.marketCap) return;
    const current = byIndustry.get(item.industry);
    if (!current || item.marketCap > current.marketCap) byIndustry.set(item.industry, item);
  });
  byIndustry.forEach((item) => leaders.add(item.code));
  return leaders;
}

let activeScan = null;

// 扫描结果落盘：服务器重启后页面重连仍能看到上次结果，不用重新扫描。
async function persistScanDone(state) {
  try {
    await mkdir(cacheDir, { recursive: true });
    await writeFile(join(cacheDir, 'scan-result.json'), JSON.stringify({ savedAt: Date.now(), lastDone: state.lastDone, days: state.days, minReturn: state.minReturn, boards: state.boards, limit: state.limit }), 'utf8');
  } catch {}
}

async function restoreScanDone() {
  try {
    const saved = JSON.parse(await readFile(join(cacheDir, 'scan-result.json'), 'utf8'));
    if (saved?.lastDone?.results) {
      activeScan = { state: { running: false, results: saved.lastDone.results, total: saved.lastDone.total ?? saved.lastDone.results.length, days: saved.days, minReturn: saved.minReturn, boards: saved.boards, limit: saved.limit, lastDone: saved.lastDone }, subscribers: new Set(), abort: () => {} };
    }
  } catch {}
}

// 创建扫描任务：低并发拉 K 线（防止把行情源打到限流返回截断数据），逐只回测筛选区间收益达标的股票。
function createScanJob(days, minReturn, boards, limit = 0, strategyId = 'junxian') {
  const strategy = getStrategy(strategyId);
  // 策略感知的观察窗口与数据周期：K 均=30 分钟线原窗口；均线穿越=周线（天数×7 的日线重采样）。
  const effectiveDays = strategy.adjustDays(days);
  const subscribers = new Set();
  const state = { running: true, aborted: false, done: 0, total: 0, found: 0, failed: 0, retried: 0, results: [], startedAt: Date.now(), days, effectiveDays, minReturn, boards, limit, strategy: strategy.id, lastDone: null };
  const broadcast = (event, data) => { for (const send of subscribers) { try { send(event, data); } catch {} } };
  const finish = (extra = {}) => {
    if (!state.running) return;
    state.running = false;
    state.results.sort((a, b) => b.returnPct - a.returnPct);
    state.lastDone = { total: state.total, done: state.done, found: state.found, failed: state.failed, retried: state.retried, strategy: strategy.id, results: state.results, elapsed: Math.round((Date.now() - state.startedAt) / 1000), ...extra };
    persistScanDone(state).catch(() => {});
    appendScanLog(`===== 扫描结束: ${state.total} 只, 策略 ${strategy.name}, ${state.found} 只达标, ${state.failed} 只失败, ${state.retried} 只二轮重试后仍数据不足, 耗时 ${state.lastDone.elapsed}s =====`);
    broadcast('done', state.lastDone);
  };
  const dateText = (time) => new Date(time * 1000).toISOString().slice(0, 10);
  let leaderSet = new Set();
  // 组装一行结果：策略行由内存缓存提供（同数据末根不重算），阈值过滤在这里做。
  // recentBuy：最近两天内出现的买点，前端标红提示。
  const buildRow = (item, result, data) => {
    const entry = getCachedStrategyRow(item.code, effectiveDays, data, strategy.id);
    if (!entry.row || entry.row.returnPct < minReturn) return null;
    return { code: item.code, name: result.name || item.name, board: item.board, price: item.price, changePct: item.changePct, industry: item.industry, leader: leaderSet.has(item.code), bars: data.length, recentBuy: entry.row.lastBuyTime > 0 && Date.now() / 1000 - entry.row.lastBuyTime <= 2 * 86400, ...entry.row };
  };
  // 拉取并回测一只股票；数据不足时返回 incomplete 供二轮重试。
  // 返回 { status, incremental }：增量更新（每股几根新 K 线）时跳过请求节流，全量拉取才限速。
  const scanOne = async (item, expectedBars) => {
    // 负缓存：行情源确认无数据的股票短期跳过，避免每轮扫描重复请求。
    if ((noDataUntil.get(item.code) || 0) > Date.now()) return { status: 'skip', incremental: true };
    const { result, beginTime } = await getSeries(item.code, effectiveDays, strategy.timeframe);
    // 扫描窗口与观察台一致：只回测观察范围内的 K 线。
    const data = result.data.filter((bar) => bar.time >= beginTime);
    if (!data.length) { noDataUntil.set(item.code, Date.now() + NODATA_TTL); return { status: 'skip', incremental: true }; }
    if (data.length < expectedBars * 0.7 && data[0]?.time > beginTime + 14 * 86400) {
      appendScanLog(`${item.code} ${result.source} ${data.length}根 [${dateText(data[0]?.time)}~${dateText(data.at(-1)?.time)}] 数据不完整→二轮重试`);
      return { status: 'incomplete', incremental: result.incremental === true };
    }
    const row = buildRow(item, result, data);
    const cached = strategyRowCache.get(`${strategy.id}:${item.code}`);
    const fromCache = cached && Date.now() - cached.evaluatedAt > 2000 ? '缓存' : '计算';
    appendScanLog(`${item.code} ${result.source} ${data.length}根 [${dateText(data[0]?.time)}~${dateText(data.at(-1)?.time)}] ${row ? `达标 区间${row.returnPct.toFixed(1)}%` : '未达标'} (${fromCache})`);
    if (row) {
      state.results.push(row);
      state.found = state.results.length;
    }
    return { status: 'ok', incremental: result.incremental === true };
  };
  (async () => {
    try {
      const universe = await fetchUniverse();
      leaderSet = buildLeaderSet(universe);
      // 全市场一次扫完，结果自带板块字段；板块勾选由前端本地过滤，切换板块零重扫。
      const targets = universe.slice(0, limit > 0 ? limit : undefined);
      state.total = targets.length;
      // 期望根数按周期换算：30 分钟 ≈ days×5.7；日线 ≈ days×0.7；周线 ≈ days/7。
      const barsPerDay = strategy.timeframe === '30m' ? 5.7 : strategy.timeframe === 'day' ? 0.7 : 1 / 7;
      const expectedBars = Math.round(effectiveDays * barsPerDay);
      broadcast('start', { total: state.total, days, minReturn, boards, strategy: strategy.id, timeframe: strategy.timeframe });
      appendScanLog(`===== 扫描开始: ${state.total} 只(全市场), 策略 ${strategy.name}(${strategy.timeframe}), 阈值 ${minReturn}%, 窗口 ${effectiveDays} 天, 并发 ${SCAN_WORKERS} =====`);
      const incomplete = [];
      let cursor = 0;
      const workers = Array.from({ length: Math.min(SCAN_WORKERS, targets.length) }, () => (async () => {
        while (!state.aborted) {
          const index = cursor;
          cursor += 1;
          if (index >= targets.length) return;
          const item = targets[index];
          try {
            const outcome = await scanOne(item, expectedBars);
            if (outcome?.status === 'incomplete') incomplete.push(item);
            // 增量更新（每股几根新 K 线）不做节流；只有全量拉取才限速防限流。
            if (outcome?.incremental !== true) await new Promise((resolve) => setTimeout(resolve, SCAN_REQUEST_GAP));
          } catch { state.failed += 1; }
          state.done += 1;
          if (state.done % 20 === 0 || state.done === state.total) broadcast('progress', { done: state.done, total: state.total, found: state.found, failed: state.failed, incomplete: incomplete.length, recent: state.results.slice(-5) });
        }
      })());
      await Promise.all(workers);
      // 二轮重试：限流冷却后重新拉取第一轮数据不完整的股票（删除其缓存强制重拉）。
      if (incomplete.length && !state.aborted) {
        broadcast('progress', { done: state.done, total: state.total, found: state.found, failed: state.failed, incomplete: incomplete.length, note: `${incomplete.length} 只数据不完整，冷却 ${SCAN_RETRY_COOLDOWN / 1000}s 后二轮重试` });
        appendScanLog(`----- 第一轮结束, ${incomplete.length} 只数据不完整, 冷却 ${SCAN_RETRY_COOLDOWN / 1000}s -----`);
        await new Promise((resolve) => setTimeout(resolve, SCAN_RETRY_COOLDOWN));
        for (const item of incomplete) {
          if (state.aborted) break;
          try {
            // 强制重拉：清掉截断缓存与新鲜度标记。
            const cacheKey = `series-${item.code}-${strategy.timeframe}`;
            upstreamFreshUntil.delete(cacheKey);
            try { await unlink(join(cacheDir, `${cacheKey}.json`)); } catch {}
            strategyRowCache.delete(`${strategy.id}:${item.code}`);
            const { result, beginTime } = await getSeries(item.code, effectiveDays, strategy.timeframe);
            const data = result.data.filter((bar) => bar.time >= beginTime);
            const row = buildRow(item, result, data);
            appendScanLog(`[重试] ${item.code} ${result.source} ${data.length}根 [${dateText(data[0]?.time)}~${dateText(data.at(-1)?.time)}] ${row ? `达标 区间${row.returnPct.toFixed(1)}%` : data.length < strategy.minBars ? '数据源确实不足' : '未达标'}`);
            if (row) {
              state.results.push(row);
              state.found = state.results.length;
              broadcast('progress', { done: state.done, total: state.total, found: state.found, failed: state.failed, incomplete: 0, recent: state.results.slice(-5) });
            }
          } catch { state.failed += 1; }
          state.retried += 1;
          await new Promise((resolve) => setTimeout(resolve, SCAN_REQUEST_GAP * 2));
        }
      }
      finish();
    } catch (error) {
      finish({ error: `${error.message}${error.cause ? ` (${error.cause.message})` : ''}` });
    }
  })();
  return { state, subscribers, abort: () => { state.aborted = true; } };
}

// 龙头名单接口：全市场各行业市值第一的股票，附带策略回测数据（不按阈值过滤，收益正负都显示）。
async function handleLeaders(url, response) {
  const days = Math.min(Math.max(Number(url.searchParams.get('days') || 180), 30), 180);
  const strategy = getStrategy(url.searchParams.get('strategy'));
  const effectiveDays = strategy.adjustDays(days);
  const universe = await fetchUniverse();
  const byIndustry = new Map();
  universe.forEach((item) => {
    if (!item.industry || !item.marketCap) return;
    const current = byIndustry.get(item.industry);
    if (!current || item.marketCap > current.marketCap) byIndustry.set(item.industry, item);
  });
  // 龙头约 70-90 只，逐只带策略数据；K 线缓存命中时秒级返回。传 -1000 表示不按收益过滤。
  const rows = await Promise.all([...byIndustry.values()].map(async (item) => {
    const base = { code: item.code, name: item.name, board: item.board, industry: item.industry, marketCap: item.marketCap, price: item.price, changePct: item.changePct, leader: true };
    try {
      const { result, beginTime } = await getSeries(item.code, effectiveDays, strategy.timeframe);
      const data = result.data.filter((bar) => bar.time >= beginTime);
      const row = evaluateStrategyRow(data, strategy.id);
      const recentBuy = row?.lastBuyTime > 0 && Date.now() / 1000 - row.lastBuyTime <= 2 * 86400;
      return { ...base, bars: data.length, recentBuy, ...(row || {}) };
    } catch { return base; }
  }));
  rows.sort((a, b) => (b.returnPct ?? -9999) - (a.returnPct ?? -9999));
  response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify({ count: rows.length, days, strategy: strategy.id, results: rows }));
}

// SSE 扫描接口：连接即订阅当前任务；force=1 时重启扫描；limit 仅供调试。
function handleScan(request, url, response) {
  const minReturn = Math.min(Math.max(Number(url.searchParams.get('minReturn') ?? url.searchParams.get('minAnnual') ?? 10), 0), 1000);
  const days = Math.min(Math.max(Number(url.searchParams.get('days') || 180), 30), 180);
  const force = url.searchParams.get('force') === '1';
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') || 0), 0), 10000);
  const boards = (url.searchParams.get('boards') || '').split(',').map((b) => b.trim().toUpperCase()).filter((b) => ALL_BOARDS.includes(b));
  const strategyId = url.searchParams.get('strategy') || 'junxian';
  // 只有点击"开始扫描"（force）才创建/重启任务；普通连接只订阅现状，避免打开页面就误触发全市场扫描。
  // 板块勾选已改为前端本地过滤，服务端只在观察范围（days）或策略变化时才真实重扫。
  const mismatched = activeScan && (activeScan.state.days !== days || (activeScan.state.strategy || 'junxian') !== strategyId);
  if (force || mismatched) {
    if (activeScan?.state.running) activeScan.abort();
    activeScan = createScanJob(days, minReturn, boards, limit, strategyId);
  }
  response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'Connection': 'keep-alive' });
  const send = (event, data) => {
    try { response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch {}
  };
  // 从未扫描过且未点击开始：直接报告空闲，不做任何工作。
  if (!activeScan) {
    send('idle', {});
    response.end();
    return;
  }
  // 任务已完成：直接补发上次结果并结束，不重新扫描。
  if (!activeScan.state.running) {
    if (activeScan.state.lastDone) send('done', activeScan.state.lastDone);
    response.end();
    return;
  }
  // 新订阅者先补发当前进度，刷新页面也能立即看到状态。
  if (activeScan.state.total) send('start', { total: activeScan.state.total, days: activeScan.state.days, minReturn: activeScan.state.minReturn, boards: activeScan.state.boards });
  send('progress', { done: activeScan.state.done, total: activeScan.state.total, found: activeScan.state.found, failed: activeScan.state.failed, recent: activeScan.state.results.slice(-5) });
  const wrapped = (event, data) => {
    send(event, data);
    if (event === 'done') { cleanup(); setTimeout(() => { try { response.end(); } catch {} }, 100); }
  };
  const heartbeat = setInterval(() => { try { response.write(': hb\n\n'); } catch {} }, 15000);
  const cleanup = () => { clearInterval(heartbeat); activeScan?.subscribers.delete(wrapped); };
  activeScan.subscribers.add(wrapped);
  request.on('close', cleanup);
}

// 自选股/订阅/组合配置持久化到仓库根目录 watchlist.json，随 git 提交备份与跨设备同步。
const watchlistFile = join(root, 'watchlist.json');

function readBodyJson(request) {
  return new Promise((resolve, reject) => {
    let raw = '';
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch (error) { reject(new Error('配置内容格式错误')); } });
    request.on('error', reject);
  });
}

async function handleWatchlist(request, response) {
  if (request.method === 'POST') {
    const body = await readBodyJson(request);
    if (!Array.isArray(body.watchlist)) throw new Error('自选列表格式错误');
    await writeFile(watchlistFile, JSON.stringify({ savedAt: Date.now(), watchlist: body.watchlist, watchNames: body.watchNames || {}, alertSubscriptions: body.alertSubscriptions || {}, alertSellSubscriptions: body.alertSellSubscriptions || {}, portfolioWeights: body.portfolioWeights || {}, portfolioTotal: Number(body.portfolioTotal) || 100000 }, null, 2), 'utf8');
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify({ ok: true }));
    return;
  }
  let saved = null;
  try { saved = JSON.parse(await readFile(watchlistFile, 'utf8')); } catch {}
  response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(saved || { savedAt: 0, watchlist: [] }));
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host}`);
    if (url.pathname === '/api/klines') return await handleApi(url, response);
    if (url.pathname === '/api/scan') return handleScan(request, url, response);
    if (url.pathname === '/api/leaders') return await handleLeaders(url, response);
    if (url.pathname === '/api/watchlist') return await handleWatchlist(request, response);
    if (url.pathname === '/api/alert-subscription') return await handleAlertSubscription(url, response);
    if (url.pathname === '/api/backtest-data') return await handleBacktestData(url, response);
    if (url.pathname === '/strategy-core.js') {
      const body = await readFile(join(root, 'strategy-core.js'));
      response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      response.end(body);
      return;
    }
    const requested = url.pathname === '/' ? '/index.html' : url.pathname;
    const filePath = normalize(join(root, 'public', requested));
    if (!filePath.startsWith(normalize(join(root, 'public')))) throw new Error('Not found');
    const body = await readFile(filePath);
    // 页面/app.js 迭代频繁，禁止浏览器启发式缓存导致新旧文件混用（预览空白等问题的根源）。
    response.writeHead(200, { 'Content-Type': mime[extname(filePath)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    response.end(body);
  } catch (error) {
    response.writeHead(error.message === 'Not found' ? 404 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ error: error.message || '请求失败' }));
  }
});

server.listen(port, () => console.log(`Stock chart running at http://localhost:${port}`));
