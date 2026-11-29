#!/usr/bin/env node
// 股票买卖点邮件提醒（GitHub Actions / 本地定时任务均可运行）。
//
// 用法：node alerts-cron.js
// 订阅：alerts.json   { "buy": ["600519"], "sell": ["000001"] }
// 状态：alerts-state.json（去重，跨运行保留；CI 里由 workflow commit 回仓库）
// 凭据：环境变量 ALERT_SMTP_HOST/PORT/SECURE/USER/PASS/RECEIVER
//
// 只提醒最近 48 小时内出现的策略信号；回测强平（forcedExit）不算卖点。

import { readFile, writeFile } from 'node:fs/promises';
import 'dotenv/config';
import nodemailer from 'nodemailer';
import { calculateSma, calculateSignals, runStrategy, buildStopLine } from './strategy-core.js';

const DAYS = 90;
const WINDOW_SECONDS = 2 * 86400;

function chinaDate() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
}

function marketCode(code) {
  if (/^(5|600|601|603|605|688)/.test(code)) return `1.${code}`;
  return `0.${code}`;
}

// 东财单请求拉 90 天 30 分钟 K 线（CI 无缓存，冷拉即可）。
async function fetchKlines(code) {
  const end = new Date();
  const begin = new Date(end.getTime() - DAYS * 86400000);
  const datePart = (date) => date.toISOString().slice(0, 10).replaceAll('-', '');
  const params = new URLSearchParams({ secid: marketCode(code), klt: '30', fqt: '1', beg: datePart(begin), end: datePart(end), lmt: '1000', fields1: 'f1,f2,f3,f4,f5,f6', fields2: 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61', ut: 'fa5fd1943c7b386f172d6893dbfba10b' });
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(`https://push2his.eastmoney.com/api/qt/stock/kline/get?${params}`, { headers: { Referer: 'https://quote.eastmoney.com/' } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      const klines = payload.data?.klines;
      if (!klines?.length) throw new Error('无 30 分钟行情');
      return klines.map((row) => {
        const [date, open, close, high, low, volume, amount] = row.split(',');
        return { time: Math.floor(new Date(`${date.replace(' ', 'T')}+08:00`).getTime() / 1000), open: +open, close: +close, high: +high, low: +low, volume: +volume, amount };
      }).filter((item) => Number.isFinite(item.time) && item.open > 0);
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 800));
    }
  }
  throw lastError;
}

async function main() {
  const config = JSON.parse(await readFile('alerts.json', 'utf8'));
  let state = {};
  try { state = JSON.parse(await readFile('alerts-state.json', 'utf8')); } catch {}
  const transport = process.env.ALERT_SMTP_HOST && process.env.ALERT_SMTP_USER && process.env.ALERT_SMTP_PASS
    ? nodemailer.createTransport({ host: process.env.ALERT_SMTP_HOST, port: Number(process.env.ALERT_SMTP_PORT || 465), secure: process.env.ALERT_SMTP_SECURE !== 'false', auth: { user: process.env.ALERT_SMTP_USER, pass: process.env.ALERT_SMTP_PASS } })
    : null;
  if (!transport || !process.env.ALERT_RECEIVER) {
    console.log('SMTP 未配置，只输出信号不发送邮件');
  }
  const since = Date.now() / 1000 - WINDOW_SECONDS;
  const today = chinaDate();
  let sentCount = 0;
  const jobs = [['buy', config.buy || []], ['sell', config.sell || []]];
  for (const [type, codes] of jobs) {
    for (const code of codes) {
      if (!/^\d{6}$/.test(code)) continue;
      try {
        const data = await fetchKlines(code);
        if (data.length < 200) continue;
        const sma150 = calculateSma(data, 150);
        const signals = calculateSignals(data, sma150);
        const strategy = runStrategy(data, signals, 1);
        const lastClose = data.at(-1).close;
        const stopLine = buildStopLine(data, strategy);
        const dynamicStop = stopLine.points.at(-1)?.value ?? null;
        const pct = (value, base) => base ? ((value - base) / base * 100).toFixed(1) : '--';
        const symbolState = state[code] || {};
        if (type === 'buy') {
          const lastBuy = [...strategy.trades].reverse().find((trade) => trade.type === 'buy' && trade.time >= since);
          if (lastBuy && symbolState.buyDate !== today) {
            const body = [
              `原因：${lastBuy.pattern}`,
              `级别：${lastBuy.source}`,
              `买入价：${lastBuy.price.toFixed(2)}`,
              `初始止损：${lastBuy.initialStop?.toFixed?.(2) ?? '--'}（SMA${lastBuy.stopPeriod} 级别，距买入价 ${pct(lastBuy.initialStop, lastBuy.price)}%）`,
              dynamicStop ? `当前动态止损：${dynamicStop.toFixed(2)}（距现价 ${pct(dynamicStop, lastClose)}%，跌破即卖出）` : null,
            ].filter(Boolean).join('\n');
            await deliver('买入', code, lastBuy, body, lastClose, transport);
            symbolState.buyDate = today;
            state[code] = symbolState;
            sentCount += 1;
          }
        } else {
          const lastSell = [...strategy.trades].reverse().find((trade) => trade.type === 'sell' && trade.time >= since && !trade.forcedExit);
          if (lastSell && symbolState.sellDate !== today) {
            const profitText = Number.isFinite(lastSell.returnPct) ? `本笔收益：${lastSell.returnPct.toFixed(2)}%\n` : '';
            const stopText = dynamicStop ? `当前动态止损：${dynamicStop.toFixed(2)}（距现价 ${pct(dynamicStop, lastClose)}%）\n` : '';
            await deliver('卖出', code, lastSell, `原因：${lastSell.reason}\n止损级别：SMA${lastSell.stopPeriod}\n卖出价：${lastSell.price.toFixed(2)}\n${profitText}${stopText}`, lastClose, transport);
            symbolState.sellDate = today;
            state[code] = symbolState;
            sentCount += 1;
          }
        }
      } catch (error) {
        console.log(`[alert] ${code} 检查失败: ${error.message}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }
  await writeFile('alerts-state.json', JSON.stringify(state, null, 2));
  console.log(`提醒检查完成: ${sentCount} 封新提醒`);
}

async function deliver(direction, code, trade, body, lastClose, transport) {
  const beijingTime = new Date(trade.time * 1000).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
  const subject = `【股票${direction}提醒】${code} ${trade.pattern || trade.reason || ''}`;
  const text = `${code} 最近两天出现${direction}信号\n${body}\n信号时间：${beijingTime}\n当前价格：${lastClose.toFixed(2)}\n（同方向每天最多提醒一次）`;
  if (transport && process.env.ALERT_RECEIVER) {
    await transport.sendMail({ from: process.env.ALERT_SMTP_USER, to: process.env.ALERT_RECEIVER, subject, text });
    console.log(`已发送: ${subject}`);
  } else {
    console.log(`[仅输出] ${subject}\n${text}`);
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
