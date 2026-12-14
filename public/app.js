import { DEFAULT_CONFIG, calculateSma, calculateDeviation, calculatePivots, calculateBreakthroughs, calculateFarMovingLineRegions, runStrategy as runCoreStrategy, buildStopLine, STRATEGIES, getStrategy } from './strategy-core.js';
const API_BASE = String(globalThis.RUNTIME_CONFIG?.apiBase || '').replace(/\/$/, '');
const apiUrl = (path) => `${API_BASE}${path}`;

// ---------------- 多策略切换：当前策略决定信号生成与推荐周期 ----------------
// 观察台策略（含周期联动）；扫描页有独立的 #scan-strategy。事件绑定与初始化在文件末尾执行。
function currentStrategyDef() {
  return getStrategy($('#strategy').value);
}
function restoreStrategySelection() {
  const saved = localStorage.getItem('stock-strategy');
  if (saved && STRATEGIES[saved]) $('#strategy').value = saved;
  const savedScan = localStorage.getItem('stock-scan-strategy');
  if (savedScan && STRATEGIES[savedScan]) $('#scan-strategy').value = savedScan;
}
const apiFetch = (path, options) => fetch(apiUrl(path), options);
const RANGE_OPTIONS = [{ days: 30, label: '近 30 天' }, { days: 90, label: '近 90 天' }, { days: 180, label: '近 6 个月' }, { days: 365, label: '近 1 年' }, { days: 730, label: '近 2 年' }, { days: 1095, label: '近 3 年' }, { days: 1825, label: '近 5 年' }, { days: 2920, label: '近 8 年' }, { days: 3650, label: '近 10 年' }, { days: 5000, label: '全部可用' }];
const rangeDays = () => RANGE_OPTIONS[Number($('#days').value)]?.days || 180;
const updateRangeLabel = () => { const option = RANGE_OPTIONS[Number($('#days').value)] || RANGE_OPTIONS[2]; $('#days-label').textContent = option.label; };
const { createChart, ColorType, CrosshairMode } = LightweightCharts;
const beijingDateFormatter = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const beijingLongDateFormatter = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const chartDateFormatter = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
const chartMonthDayFormatter = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit' });
const beijingTimeFormatter = (time) => {
  if (typeof time !== 'number') return '';
  return (rangeDays() > 365 ? beijingLongDateFormatter : beijingDateFormatter).format(new Date(time * 1000));
};
const beijingTickFormatter = (time) => {
  if (typeof time !== 'number') return '';
  const date = new Date(time * 1000);
  return (rangeDays() > 365 ? chartDateFormatter : chartMonthDayFormatter).format(date);
};
const chartEl = document.querySelector('#chart');
const chart = createChart(chartEl, { layout: { background: { type: ColorType.Solid, color: '#151b1e' }, textColor: '#829098', fontFamily: 'DM Mono, monospace', fontSize: 13 }, localization: { timeFormatter: beijingTimeFormatter }, grid: { vertLines: { color: '#202a2e' }, horzLines: { color: '#202a2e' } }, crosshair: { mode: CrosshairMode.Normal }, rightPriceScale: { borderColor: '#344046' }, timeScale: { borderColor: '#344046', timeVisible: true, secondsVisible: false, rightOffset: 4, tickMarkFormatter: beijingTickFormatter }, handleScroll: true, handleScale: true });
const candles = chart.addCandlestickSeries({ upColor: '#35c995', downColor: '#ef6c70', borderUpColor: '#35c995', borderDownColor: '#ef6c70', wickUpColor: '#35c995', wickDownColor: '#ef6c70' });
const ma30 = chart.addLineSeries({ color: '#f0a55d', lineWidth: 2, title: 'SMA30', priceLineVisible: false, lastValueVisible: false });
const ma150 = chart.addLineSeries({ color: '#65a7dc', lineWidth: 2, title: 'SMA150', priceLineVisible: false, lastValueVisible: false });
const stopLine = chart.addLineSeries({ color: '#f3d36b', lineWidth: 2, lineStyle: 2, title: '动态止损', priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false });
const levelLines = { 30: [], 150: [] };
const breakoutLines = [];
const stopContextLines = [];
// 图表上下文：观察台主图与扫描页预览图共用同一套绘制函数，通过 ctx 指定各自图表。
const mainCtx = { chart, candles, ma30, ma150, stopLine, levelLines, breakoutLines, stopContextLines };
const farRegionOverlay = document.createElement('div');
farRegionOverlay.className = 'far-region-overlay';
chartEl.appendChild(farRegionOverlay);
const deviationChart = createChart(document.querySelector('#deviation-chart'), { layout: { background: { type: ColorType.Solid, color: '#151b1e' }, textColor: '#718087', fontFamily: 'DM Mono, monospace', fontSize: 10 }, grid: { vertLines: { color: '#202a2e' }, horzLines: { color: '#202a2e' } }, rightPriceScale: { borderColor: '#344046' }, timeScale: { visible: false }, handleScroll: false, handleScale: false });
const deviation30 = deviationChart.addLineSeries({ color: '#f0a55d', lineWidth: 1, title: 'SMA30偏离度', priceLineVisible: false, lastValueVisible: false });
const deviation150 = deviationChart.addLineSeries({ color: '#65a7dc', lineWidth: 1, title: 'SMA150偏离度', priceLineVisible: false, lastValueVisible: false });
const deviationZero = deviationChart.addLineSeries({ color: '#46545a', lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false });
const structureEl = document.querySelector('#structure-chart');
const structureChart = createChart(structureEl, { layout: { background: { type: ColorType.Solid, color: '#151b1e' }, textColor: '#718087', fontFamily: 'DM Mono, monospace', fontSize: 10 }, localization: { timeFormatter: beijingTimeFormatter }, grid: { vertLines: { color: '#202a2e' }, horzLines: { color: '#202a2e' } }, rightPriceScale: { borderColor: '#344046' }, timeScale: { borderColor: '#344046', timeVisible: true, secondsVisible: false, tickMarkFormatter: beijingTickFormatter }, handleScroll: true, handleScale: true });
const structure30 = structureChart.addLineSeries({ color: '#f0a55d', lineWidth: 2, title: 'SMA30结构', priceLineVisible: false, lastValueVisible: false });
const structure150 = structureChart.addLineSeries({ color: '#65a7dc', lineWidth: 2, title: 'SMA150结构', priceLineVisible: false, lastValueVisible: false });
new ResizeObserver(() => { chart.applyOptions({ width: chartEl.clientWidth }); deviationChart.applyOptions({ width: document.querySelector('#deviation-chart').clientWidth }); structureChart.applyOptions({ width: structureEl.clientWidth }); scheduleFarRegionRender(); }).observe(chartEl);
// 三图时间轴双向联动：拖动/缩放任意一图，主图与两个副图同步移动缩放。
let syncingChartRanges = false;
const syncChartRange = (source) => (range) => {
  if (syncingChartRanges || !range) return;
  syncingChartRanges = true;
  [chart, structureChart, deviationChart].filter((target) => target !== source).forEach((target) => {
    try { target.timeScale().setVisibleRange(range); } catch {}
  });
  syncingChartRanges = false;
};
chart.timeScale().subscribeVisibleTimeRangeChange(syncChartRange(chart));
structureChart.timeScale().subscribeVisibleTimeRangeChange(syncChartRange(structureChart));
deviationChart.timeScale().subscribeVisibleTimeRangeChange(syncChartRange(deviationChart));
// ---------------- 主图悬停信息卡（同花顺风格）：日期/开高低收/涨跌/距今收益 ----------------

const $ = (selector) => document.querySelector(selector);
const chartTooltip = document.createElement('div');
chartTooltip.className = 'chart-tooltip';
chartTooltip.style.display = 'none';
chartEl.appendChild(chartTooltip);

chart.subscribeCrosshairMove((param) => {
  const candle = param?.time && param?.point ? param.seriesData.get(candles) : null;
  if (!candle) { chartTooltip.style.display = 'none'; return; }
  const index = currentData.findIndex((item) => item.time === param.time);
  const bar = index >= 0 ? currentData[index] : null;
  const previous = index > 0 ? currentData[index - 1] : null;
  const lastClose = currentData.at(-1)?.close;
  const change = previous ? ((candle.close - previous.close) / previous.close) * 100 : null;
  // 距今收益：悬停这根收盘买入，拿到现在的浮动盈亏。
  const gain = lastClose ? ((lastClose - candle.close) / candle.close) * 100 : null;
  const timeText = beijingDateFormatter.format(new Date(param.time * 1000));
  const fmt = (value) => Number(value).toFixed(2);
  const volumeText = bar?.volume >= 1e8 ? `${(bar.volume / 1e8).toFixed(2)}亿` : bar?.volume >= 1e4 ? `${(bar.volume / 1e4).toFixed(1)}万` : bar ? String(bar.volume) : '--';
  chartTooltip.innerHTML = [
    `<b>${timeText}</b>`,
    `开 ${fmt(candle.open)}　高 ${fmt(candle.high)}`,
    `低 ${fmt(candle.low)}　收 <span class="${(change ?? 0) >= 0 ? 'tt-up' : 'tt-down'}">${fmt(candle.close)}</span>${change !== null ? ` <span class="${change >= 0 ? 'tt-up' : 'tt-down'}">${change >= 0 ? '+' : ''}${change.toFixed(2)}%</span>` : ''}`,
    `量 ${volumeText}`,
    gain !== null ? `距今 <span class="${gain >= 0 ? 'tt-up' : 'tt-down'}">${gain >= 0 ? '+' : ''}${gain.toFixed(2)}%</span>（${fmt(candle.close)} → ${fmt(lastClose)}）` : null,
  ].filter(Boolean).join('<br>');
  chartTooltip.style.display = 'block';
  const tooltipWidth = chartTooltip.offsetWidth;
  const flip = param.point.x + tooltipWidth + 28 > chartEl.clientWidth;
  chartTooltip.style.left = `${flip ? param.point.x - tooltipWidth - 16 : param.point.x + 16}px`;
  chartTooltip.style.top = `${Math.max(6, param.point.y - 60)}px`;
});
const showTrades = document.querySelector('#show-trades');
const preferencesStorageKey = 'stock-chart-preferences';
const chartPreferences = JSON.parse(localStorage.getItem(preferencesStorageKey) || '{}');
const layoutStorageKey = 'stock-chart-layout';
const defaultLayout = { layout: 'sidebar', density: 'normal', modules: { watchlist: true, quote: true, chart: true, trades: true, deviation: true, structure: true } };
const layoutPreferences = { ...defaultLayout, ...JSON.parse(localStorage.getItem(layoutStorageKey) || '{}'), modules: { ...defaultLayout.modules, ...(JSON.parse(localStorage.getItem(layoutStorageKey) || '{}').modules || {}) } };
if (!['sidebar', 'wide', 'stacked'].includes(layoutPreferences.layout)) layoutPreferences.layout = defaultLayout.layout;
if (!['compact', 'normal', 'roomy'].includes(layoutPreferences.density)) layoutPreferences.density = defaultLayout.density;
const layoutTargets = { watchlist: '.watchlist', quote: '.quote-strip', chart: '.chart-card', trades: '.trade-card', deviation: '.deviation-card', structure: '.structure-card' };
function applyLayout() {
  document.body.dataset.viewDensity = layoutPreferences.density;
  document.body.dataset.viewLayout = layoutPreferences.layout;
  Object.entries(layoutTargets).forEach(([name, selector]) => { const element = document.querySelector(selector); if (element) element.hidden = layoutPreferences.modules[name] === false; const control = document.querySelector(`[data-view-module="${name}"]`); if (control) control.checked = layoutPreferences.modules[name] !== false; });
  const panel = $('#view-settings-panel'); if (panel) panel.hidden = true;
}
function saveLayout() { localStorage.setItem(layoutStorageKey, JSON.stringify(layoutPreferences)); applyLayout(); }
if (['30m', 'day', 'week'].includes(chartPreferences.timeframe)) $('#timeframe').value = chartPreferences.timeframe;
if (Number.isInteger(chartPreferences.rangeIndex) && chartPreferences.rangeIndex >= 0 && chartPreferences.rangeIndex < RANGE_OPTIONS.length) $('#days').value = String(chartPreferences.rangeIndex);
['show-ma30', 'show-ma150', 'show-trades', 'use-lower-low-n'].forEach((id) => {
  if (typeof chartPreferences[id] === 'boolean') $(`#${id}`).checked = chartPreferences[id];
});
const layoutSelect = document.createElement('select'); layoutSelect.id = 'view-layout'; layoutSelect.innerHTML = '<option value="sidebar">侧栏</option><option value="wide">宽屏</option><option value="stacked">单列</option>'; const densitySelect = document.querySelector('#view-density'); densitySelect.parentElement.before(Object.assign(document.createElement('label'), { textContent: '布局' })); densitySelect.parentElement.previousElementSibling.appendChild(layoutSelect); layoutSelect.value = layoutPreferences.layout; document.querySelector('#view-density').value = layoutPreferences.density;
document.querySelector('#view-settings-toggle').addEventListener('click', () => { const panel = $('#view-settings-panel'); panel.hidden = !panel.hidden; $('#view-settings-toggle').setAttribute('aria-expanded', String(!panel.hidden)); });
document.querySelectorAll('[data-view-module]').forEach((control) => control.addEventListener('change', () => { layoutPreferences.modules[control.dataset.viewModule] = control.checked; saveLayout(); }));
document.querySelector('#view-density').addEventListener('change', (event) => { layoutPreferences.density = event.target.value; saveLayout(); });
layoutSelect.addEventListener('change', (event) => { layoutPreferences.layout = event.target.value; saveLayout(); });
document.querySelector('#view-layout-reset').addEventListener('click', () => { layoutPreferences.layout = defaultLayout.layout; layoutPreferences.density = defaultLayout.density; layoutPreferences.modules = { ...defaultLayout.modules }; layoutSelect.value = defaultLayout.layout; document.querySelector('#view-density').value = defaultLayout.density; saveLayout(); });
applyLayout();
function saveChartPreferences() {
  const preferences = {
    timeframe: $('#timeframe').value,
    rangeIndex: Number($('#days').value),
    'show-ma30': $('#show-ma30').checked,
    'show-ma150': $('#show-ma150').checked,
    'show-trades': $('#show-trades').checked,
    'use-lower-low-n': $('#use-lower-low-n').checked,
  };
  localStorage.setItem(preferencesStorageKey, JSON.stringify(preferences));
}
const format = (value) => Number(value).toFixed(2);
const watchStorageKey = 'stock-chart-watchlist';
const watchNamesKey = 'stock-chart-watchlist-names';
const starterWatchlist = ['600519', '000858', '601318', '600036', '000001', '300750', '002594', '601012', '600900', '000333'];
let watchlist = JSON.parse(localStorage.getItem(watchStorageKey) || JSON.stringify(starterWatchlist)).filter((code) => /^\d{6}$/.test(code));
let watchNames = JSON.parse(localStorage.getItem(watchNamesKey) || '{}');
const alertStorageKey = 'stock-alert-subscriptions';
const alertSellStorageKey = 'stock-alert-sell-subscriptions';
let alertSubscriptions = JSON.parse(localStorage.getItem(alertStorageKey) || '{}');
let alertSellSubscriptions = JSON.parse(localStorage.getItem(alertSellStorageKey) || '{}');
const signalStorageKey = 'stock-chart-breakthroughs';
let signalCache = JSON.parse(localStorage.getItem(signalStorageKey) || '{}');
const signalHighlightDays = DEFAULT_CONFIG.highlight.recentDays;
const portfolioTotalKey = 'stock-portfolio-total';
const portfolioWeightsKey = 'stock-portfolio-weights';
let portfolioTotal = Number(localStorage.getItem(portfolioTotalKey) || 100000);
let portfolioWeights = JSON.parse(localStorage.getItem(portfolioWeightsKey) || '{}');
document.querySelector('#portfolio-total')?.addEventListener('change', (event) => { portfolioTotal = Math.max(0, Number(event.target.value) || 0); localStorage.setItem(portfolioTotalKey, String(portfolioTotal)); renderPortfolioSummary(); });
document.querySelector('#portfolio-auto')?.addEventListener('click', () => { portfolioWeights = {}; localStorage.setItem(portfolioWeightsKey, '{}'); renderPortfolioSummary(); });

// 红点只提示当前时间往前 N 天内的买入突破，历史缓存信号自动过期。
function isRecentBuySignal(signal) {
  if (!signal || signal.type !== 'buy' || !Number.isFinite(signal.time)) return false;
  const ageSeconds = Math.floor(Date.now() / 1000) - signal.time;
  return ageSeconds >= 0 && ageSeconds <= signalHighlightDays * 86400;
}

// ---------------- 自选/订阅/组合配置：服务端持久化（watchlist.json 随仓库提交备份） ----------------

let watchlistSyncTimer = null;
// 自选、订阅、组合资金变化后自动同步到服务端文件；去抖避免连点多次写盘。
function syncWatchlistToServer() {
  clearTimeout(watchlistSyncTimer);
  watchlistSyncTimer = setTimeout(() => {
    apiFetch('/api/watchlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ watchlist, watchNames, alertSubscriptions, alertSellSubscriptions, portfolioWeights, portfolioTotal }),
    }).catch(() => {});
  }, 800);
}

// 启动时从服务端恢复（换浏览器/机器也能拿回自选），服务端没有时保留本地 localStorage。
async function restoreWatchlistFromServer() {
  try {
    const response = await apiFetch('/api/watchlist');
    if (!response.ok) return;
    const saved = await response.json();
    if (!saved?.savedAt || !Array.isArray(saved.watchlist) || !saved.watchlist.length) return;
    watchlist = saved.watchlist.filter((code) => /^\d{6}$/.test(code));
    watchNames = { ...watchNames, ...(saved.watchNames || {}) };
    alertSubscriptions = saved.alertSubscriptions || {};
    alertSellSubscriptions = saved.alertSellSubscriptions || {};
    portfolioWeights = saved.portfolioWeights || {};
    if (Number.isFinite(Number(saved.portfolioTotal))) portfolioTotal = Number(saved.portfolioTotal);
    localStorage.setItem(watchStorageKey, JSON.stringify(watchlist));
    localStorage.setItem(watchNamesKey, JSON.stringify(watchNames));
    localStorage.setItem(alertStorageKey, JSON.stringify(alertSubscriptions));
    localStorage.setItem(alertSellStorageKey, JSON.stringify(alertSellSubscriptions));
    localStorage.setItem(portfolioWeightsKey, JSON.stringify(portfolioWeights));
    localStorage.setItem(portfolioTotalKey, String(portfolioTotal));
  } catch {}
}

// 自选筛选：全部 / 有买点（最近两天出现买入信号）/ 持仓（策略当前持有中）。
let watchFilter = localStorage.getItem('stock-watch-filter') || 'all';
function applyWatchFilterButtons() {
  document.querySelectorAll('.watch-filter button').forEach((button) => button.classList.toggle('active', button.dataset.filter === watchFilter));
}
document.querySelectorAll('.watch-filter button').forEach((button) => {
  button.addEventListener('click', () => { watchFilter = button.dataset.filter; localStorage.setItem('stock-watch-filter', watchFilter); applyWatchFilterButtons(); renderWatchlist(); });
});

// 持仓口径：策略当前持有中，或用户勾选了卖点提醒（买入后勾选即视为持仓）。
function isPosition(code) {
  return signalCache[code]?.holding === true || alertSellSubscriptions[code] === true;
}

function renderWatchlist() {
  const container = $('#watch-items');
  container.innerHTML = '';
  // 按当前筛选口径过滤：有买点 = 最近两天买入信号；持仓 = 策略持有中或勾了卖点提醒。
  const visible = watchlist.filter((code) => {
    if (watchFilter === 'signal') return isRecentBuySignal(signalCache[code]);
    if (watchFilter === 'holding') return isPosition(code);
    return true;
  });
  if (!visible.length) {
    const emptyText = watchFilter === 'signal' ? '最近两天没有出现买点的自选' : watchFilter === 'holding' ? '暂无持仓（勾选卖点提醒的股票会显示在这里）' : '还没有收藏股票，输入代码后点击“加入自选”';
    container.innerHTML = `<span class="watch-empty">${emptyText}</span>`;
    syncWatchlistToServer();
    return;
  }
  // 勾选了卖点提醒（持仓）的股票稳定置顶。
  const sorted = [...visible].sort((a, b) => (alertSellSubscriptions[b] === true ? 1 : 0) - (alertSellSubscriptions[a] === true ? 1 : 0));
  sorted.forEach((code) => {
    const item = document.createElement('div');
    const recent = isRecentBuySignal(signalCache[code]);
    item.className = `watch-item${$('#symbol').value.trim() === code ? ' active' : ''}${recent ? ' breakthrough' : ''}${alertSubscriptions[code] === true ? ' alert-enabled' : ''}`;
    item.innerHTML = `<button class="watch-code" type="button"><strong>${watchNames[code] || '股票'}</strong><small>${code}</small>${recent ? `<i class="signal-dot" title="${signalHighlightDays}天内买入突破"></i>` : ''}</button><button class="watch-remove" type="button" aria-label="移除 ${code}">×</button>`;
    item.querySelector('.watch-code').addEventListener('click', () => { $('#symbol').value = code; load(); });
    item.querySelector('.watch-remove').addEventListener('click', () => { watchlist = watchlist.filter((itemCode) => itemCode !== code); localStorage.setItem(watchStorageKey, JSON.stringify(watchlist)); renderWatchlist(); });
    container.appendChild(item);
  });
  syncWatchlistToServer();
}

function addToWatchlist() {
  const code = $('#symbol').value.trim();
  if (!/^\d{6}$/.test(code)) { $('#status').textContent = '请输入 6 位股票代码后再收藏'; return; }
  if (!watchlist.includes(code)) watchlist.push(code);
  localStorage.setItem(watchStorageKey, JSON.stringify(watchlist));
  renderWatchlist();
  $('#status').textContent = `${code} 已加入自选`;
}

function sma(data, period) {
  let sum = 0;
  return data.reduce((result, item, index) => { sum += item.close; if (index >= period) sum -= data[index - period].close; if (index >= period - 1) result.push({ time: item.time, value: sum / period }); return result; }, []);
}

function findDefenseLevels(data, period, average) {
  const radius = period === 30 ? 3 : 7;
  const candidates = [];
  const aligned = data.map((_, index) => average[index - period + 1] || null);
  const threshold = period === 30 ? 0.06 : 0.1;
  const farRuns = [];
  let runStart = -1;
  aligned.forEach((line, index) => {
    const far = line && Math.abs(data[index].close - line.value) / line.value >= threshold;
    if (far && runStart < 0) runStart = index;
    if ((!far || index === data.length - 1) && runStart >= 0) {
      const end = far ? index : index - 1;
      if (end - runStart >= radius * 2) farRuns.push({ start: runStart, end });
      runStart = -1;
    }
  });
  farRuns.forEach(({ start, end }) => {
    [start - 1, end + 1].filter((index) => index >= 0 && index < data.length && aligned[index]).forEach((index) => {
      const line = aligned[index];
      const near = Math.abs(data[index].close - line.value) / line.value;
      if (near <= (period === 30 ? 0.04 : 0.07)) candidates.push({ index, time: data[index].time, value: data[index].close, type: data[index].close >= line.value ? 'high' : 'low', score: 1 - near });
    });
  });
  for (let i = radius; i < data.length - radius; i += 1) {
    const averageAtIndex = average[i - period + 1];
    if (!averageAtIndex) continue;
    const left = data.slice(i - radius, i), right = data.slice(i + 1, i + radius + 1);
    const high = left.every((x) => x.high <= data[i].high) && right.every((x) => x.high <= data[i].high);
    const low = left.every((x) => x.low >= data[i].low) && right.every((x) => x.low >= data[i].low);
    const value = high ? data[i].high : low ? data[i].low : null;
    if (value === null) continue;
    const distance = Math.abs(value - averageAtIndex.value) / averageAtIndex.value;
    const range = Math.max(...data.slice(i - radius, i + radius + 1).map((x) => x.high)) - Math.min(...data.slice(i - radius, i + radius + 1).map((x) => x.low));
    const maxDistance = period === 30 ? 0.06 : 0.12;
    const minRange = period === 30 ? 0.012 : 0.008;
    if (distance <= maxDistance && range / averageAtIndex.value >= minRange) candidates.push({ index: i, time: data[i].time, value, type: high ? 'high' : 'low', score: range / averageAtIndex.value - distance });
  }
  const selected = [];
  candidates.sort((a, b) => a.index - b.index).forEach((candidate) => {
    const previous = selected.at(-1);
    if (!previous) return selected.push(candidate);
    if (candidate.type === previous.type) {
      const moreImportant = candidate.score > previous.score || (candidate.type === 'high' ? candidate.value > previous.value : candidate.value < previous.value);
      if (moreImportant) selected[selected.length - 1] = candidate;
    } else if (candidate.index - previous.index >= radius) selected.push(candidate);
  });
  return selected.sort((a, b) => a.index - b.index);
}

function findStructurePivots(data, period = 150) {
  const radius = period === 150 ? 7 : 3;
  const pivots = [];
  for (let i = radius; i < data.length - radius; i += 1) {
    const left = data.slice(i - radius, i);
    const right = data.slice(i + 1, i + radius + 1);
    const candle = data[i];
    // 结构点使用真实最高价/最低价，上下影线同样属于有效的前高/前低。
    const high = left.every((item) => item.high <= candle.high) && right.every((item) => item.high <= candle.high);
    const low = left.every((item) => item.low >= candle.low) && right.every((item) => item.low >= candle.low);
    if (high) pivots.push({ index: i, confirmedIndex: i + radius, time: candle.time, value: candle.high, type: 'high' });
    if (low) pivots.push({ index: i, confirmedIndex: i + radius, time: candle.time, value: candle.low, type: 'low' });
  }
  const selected = [];
  pivots.sort((a, b) => a.index - b.index).forEach((pivot) => {
    const previous = selected.at(-1);
    if (!previous) return selected.push(pivot);
    if (pivot.type === previous.type) {
      const moreExtreme = pivot.type === 'high' ? pivot.value >= previous.value : pivot.value <= previous.value;
      if (moreExtreme) selected[selected.length - 1] = pivot;
    } else if (pivot.index - previous.index >= radius) {
      selected.push(pivot);
    }
  });
  return selected;
}

// 150 级别绘制点：先取完整结构点，再用均线距离做软过滤，避免把明显前高/前低全部筛掉。
function findDisplayLevels150(data, sma150) {
  return findStructurePivots(data, 150).filter((level) => {
    const average = sma150[level.index - 149];
    return average && Math.abs(level.value - average.value) / average.value <= 0.12;
  });
}

function renderTradeMarkers(ctx, trades, selectedIndex = -1, options = {}) {
  const visible = options.show ?? showTrades.checked;
  const tradeMarkers = visible ? trades.map((trade, index) => ({ time: trade.time, position: trade.type === 'buy' ? 'belowBar' : 'aboveBar', color: index === selectedIndex || selectedIndex < 0 ? (trade.type === 'buy' ? '#a7192e' : '#35c995') : '#526168', shape: 'circle', text: trade.type === 'buy' ? `买入·${trade.pattern || trade.source || '突破'}` : `卖出·${trade.reason || '动态止损'}` })) : [];
  ctx.candles.setMarkers(tradeMarkers);
}

// 只把核心算法确认的突破 K 线标成黄色；普通动态止损 K 线不改变颜色。
function renderCandles(ctx, data, signals) {
  // 只有 150 主级别突破标黄，30 级别突破保持原有涨跌颜色。
  const breakoutIndexes = new Set(signals.filter((signal) => signal.source === 'SMA150' && signal.type === 'buy').map((signal) => signal.index));
  ctx.candles.setData(data.map((candle, index) => breakoutIndexes.has(index) ? {
    ...candle,
    color: '#f3d36b',
    borderColor: '#f3d36b',
    wickColor: '#f3d36b',
  } : candle));
}

// 将不同价格级别的结构点归一到同一基准，只比较高低点形状，不比较绝对价格。
function normalizeStructureLevels(levels) {
  const base = levels[0]?.value;
  if (!base) return [];
  return levels.map(({ time, value }) => ({ time, value: (value / base) * 100 }));
}

// 用图表坐标把核心算法返回的远离 SMA150 区域转换成白色调试框。
function drawFarMovingLineRegions(data, regions = currentFarRegions) {
  farRegionOverlay.innerHTML = '';
  regions.forEach((region) => {
    try {
      const startX = chart.timeScale().timeToCoordinate(region.startTime);
      const endX = chart.timeScale().timeToCoordinate(region.endTime);
      const values = data.slice(region.startIndex, region.endIndex + 1);
      if (!values.length) return;
      const high = Math.max(...values.map((item) => item.high));
      const low = Math.min(...values.map((item) => item.low));
      // Lightweight Charts 4.x 的价格坐标转换属于 Series，不属于 chart.priceScale。
      const top = candles.priceToCoordinate(high);
      const bottom = candles.priceToCoordinate(low);
      if ([startX, endX, top, bottom].some((value) => value === null || value === undefined)) return;
      const box = document.createElement('div');
      box.className = `far-region-box ${region.direction}`;
      box.style.left = `${Math.min(startX, endX)}px`;
      box.style.top = `${Math.min(top, bottom)}px`;
      box.style.width = `${Math.max(1, Math.abs(endX - startX))}px`;
      box.style.height = `${Math.max(1, Math.abs(bottom - top))}px`;
      farRegionOverlay.appendChild(box);
    } catch {
      // 调试框不能影响行情、策略和图表主流程。
    }
  });
}

// 缩放/拖动会连续触发事件，只在下一帧统一更新一次白框位置。
function scheduleFarRegionRender() {
  if (farRegionRenderQueued || !currentData.length) return;
  farRegionRenderQueued = true;
  requestAnimationFrame(() => {
    farRegionRenderQueued = false;
    drawFarMovingLineRegions(currentData);
  });
}

function renderTradeLog(trades) {
  const container = $('#trade-items');
  container.innerHTML = '';
  for (let i = 0; i < trades.length; i += 2) {
    const buy = trades[i], sell = trades[i + 1]?.forcedExit ? null : trades[i + 1];
    if (!buy || buy.type !== 'buy') continue;
    const row = document.createElement('button');
    row.type = 'button'; row.className = 'trade-row';
    row.innerHTML = `<span>${new Date(buy.time * 1000).toLocaleDateString('zh-CN')}<br><b>买 ${format(buy.price)}</b></span><span>${sell ? `${new Date(sell.time * 1000).toLocaleDateString('zh-CN')}<br><b>卖 ${format(sell.price)}${sell.stopPeriod ? ` · ${sell.stopPeriod}止损` : ''}</b>` : '<br><b>持有中</b>'}</span><strong class="${sell && sell.profit >= 0 ? 'profit' : 'loss'}">${sell ? `${sell.profit >= 0 ? '+' : ''}${sell.profit.toFixed(2)}<br>${sell.returnPct.toFixed(2)}%` : '--'}</strong>`;
    row.addEventListener('click', () => { document.querySelectorAll('.trade-row').forEach((item) => item.classList.remove('selected')); row.classList.add('selected'); const markerStart = i; renderTradeMarkers(mainCtx, currentStrategy.trades, markerStart); });
    container.appendChild(row);
  }
  if (!container.children.length) container.innerHTML = '<span class="trade-empty">当前区间没有完成交易</span>';
}

function renderPortfolioSummary() {
  const container = $('#portfolio-items');
  const totalInput = $('#portfolio-total');
  if (totalInput && document.activeElement !== totalInput) totalInput.value = portfolioTotal;
  const customTotal = Object.entries(portfolioWeights).filter(([code]) => watchlist.includes(code)).reduce((sum, [, value]) => sum + (Number(value) || 0), 0);
  const remainingCodes = watchlist.filter((code) => !(Number(portfolioWeights[code]) > 0));
  const averageWeight = remainingCodes.length ? Math.max(0, portfolioTotal - customTotal) / remainingCodes.length : 0;
  let portfolioReturn = 0;
  container.innerHTML = watchlist.map((code) => {
    const state = signalCache[code];
    const value = state?.returnPct;
    const weight = Number(portfolioWeights[code]) > 0 ? Number(portfolioWeights[code]) : averageWeight;
    const contribution = Number.isFinite(value) && portfolioTotal > 0 ? value * weight / portfolioTotal : 0;
    portfolioReturn += contribution;
    return `<div class="portfolio-row"><span><b>${watchNames[code] || code}</b><small>${weight.toFixed(0)}元</small></span><strong class="${value >= 0 ? 'profit' : 'loss'}">${Number.isFinite(value) ? `${value >= 0 ? '+' : ''}${value.toFixed(2)}% · 贡献 ${contribution >= 0 ? '+' : ''}${contribution.toFixed(2)}%` : '--'}</strong><input class="portfolio-weight" data-code="${code}" type="number" min="0" step="100" value="${Number(portfolioWeights[code]) || ''}" placeholder="均分"></div>`;
  }).join('');
  const profitAmount = portfolioTotal * portfolioReturn / 100;
  $('#portfolio-summary').innerHTML = `<span>总资金 <b>${portfolioTotal.toFixed(0)}元</b></span><span>已配置 <b>${customTotal.toFixed(0)}元</b></span><strong class="${portfolioReturn >= 0 ? 'profit' : 'loss'}">组合 ${profitAmount >= 0 ? '+' : ''}${profitAmount.toFixed(0)}元 · ${portfolioReturn >= 0 ? '+' : ''}${portfolioReturn.toFixed(2)}%</strong>`;
  container.querySelectorAll('.portfolio-weight').forEach((input) => input.addEventListener('change', () => { const code = input.dataset.code; const value = Number(input.value); if (value > 0) portfolioWeights[code] = value; else delete portfolioWeights[code]; localStorage.setItem(portfolioWeightsKey, JSON.stringify(portfolioWeights)); renderPortfolioSummary(); }));
  syncWatchlistToServer();
}

// 结构副图买卖点：红点买 / 绿点卖，直接挂在结构线上（时间对齐到最近的结构点），缩放时跟随线条。
function renderStructureMarkers(trades, levels) {
  structure150.setMarkers([]);
  if (!Array.isArray(trades) || !trades.length || !levels?.length) return;
  const nearestTime = (time) => levels.reduce((best, level) => Math.abs(level.time - time) < Math.abs(best.time - time) ? level : best, levels[0]).time;
  structure150.setMarkers(trades.map((trade) => ({ time: nearestTime(trade.time), position: trade.type === 'buy' ? 'belowBar' : 'aboveBar', color: trade.type === 'buy' ? '#ff4350' : '#35c995', shape: 'circle', size: 2 })));
}

function drawDefenseLines(ctx, period, levels, visible, data) {
  ctx.levelLines[period].forEach((series) => ctx.chart.removeSeries(series));
  ctx.levelLines[period] = [];
  if (!visible || !levels.length || (period === 150 && data.length < 150)) return;
  const readyLevels = period === 150 ? levels.filter((level) => level.index >= 149) : levels;
  const volumes = data.map((item) => item.volume || 0).filter(Boolean).sort((a, b) => a - b);
  const medianVolume = volumes[Math.floor(volumes.length / 2)] || 1;
  const volumeAt = (index) => data[index]?.volume || medianVolume;
  readyLevels.forEach((level) => {
    const volumeRatio = Math.max(0.45, Math.min(2.5, volumeAt(level.index) / medianVolume));
    const lengthBars = Math.round((period === 150 ? 34 : 12) * (0.65 + volumeRatio * 0.35));
    const endIndex = Math.min(data.length - 1, level.index + lengthBars);
    const end = data[endIndex].time;
    const highColor = '#ef6c70';
    const lowColor = '#35c995';
    const color = level.type === 'high' ? highColor : lowColor;
    const series = ctx.chart.addLineSeries({ color, lineWidth: period === 150 ? 3 : 2, lineStyle: 0, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    series.setData([{ time: level.time, value: level.value }, { time: end, value: level.value }]);
    ctx.levelLines[period].push(series);
  });
}

// 前高确认后，突破前的一段用虚线延展到收盘突破位置，不再绘制额外突破标记。
function drawBreakoutExtensions(ctx, data, signals, visible) {
  ctx.breakoutLines.splice(0).forEach((series) => ctx.chart.removeSeries(series));
  if (!visible) return;
  signals.forEach((signal) => {
    const period = Number(signal.source.replace('SMA', ''));
    const pivot = calculatePivots(data, period).filter((level) => level.type === 'high' && level.value === signal.neckline && level.confirmedIndex < signal.index).at(-1);
    if (!pivot || signal.index <= pivot.index + 1) return;
    const startIndex = pivot.index + Math.ceil((signal.index - pivot.index) / 2);
    const series = ctx.chart.addLineSeries({ color: period === 150 ? '#ef6c70' : '#f0a55d', lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    series.setData([{ time: data[startIndex].time, value: pivot.value }, { time: data[signal.index].time, value: pivot.value }]);
    ctx.breakoutLines.push(series);
  });
}

// 绘制当前持仓的动态止损线，策略计算和图形绘制分离。
// 返回结构化数据：止损价/级别/持仓状态，供界面文本提醒直接使用。
function drawDynamicStop(ctx, data, strategy) {
  ctx.stopContextLines.splice(0).forEach((series) => ctx.chart.removeSeries(series));
  const points = [];
  const buyIndex = strategy.trades.findLastIndex((trade) => trade.type === 'buy');
  // 回测末尾的强制平仓只是为了计算收益，不代表真实卖点。
  const sellIndex = strategy.trades.findLastIndex((trade) => trade.type === 'sell' && !trade.forcedExit);
  if (buyIndex < 0 || sellIndex > buyIndex) { ctx.stopLine.setData([]); return { points: [], description: '当前空仓', stopValue: null, stopPeriod: null, holding: false, entryPrice: null }; }
  const buy = strategy.trades[buyIndex];
  const stopPeriod = buy.stopPeriod;
  const structure = findStructurePivots(data, stopPeriod);
  // 30 级别交易额外画一条黄色连接线，把买入点和对应前低止损结构连起来。
  if (stopPeriod === 30) {
    const stopPoint = structure.filter((level) => level.type === 'low' && level.confirmedIndex < buy.index).at(-1);
    if (stopPoint) {
      const contextLine = ctx.chart.addLineSeries({ color: '#f3d36b', lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
      contextLine.setData([{ time: stopPoint.time, value: stopPoint.value }, { time: data[buy.index].time, value: stopPoint.value }]);
      ctx.stopContextLines.push(contextLine);
    }
  }
  const lowsAfterEntry = structure.filter((level) => level.type === 'low' && level.confirmedIndex > buy.index);
  let trailing = buy.initialStop;
  points.push({ time: data[buy.index].time, value: trailing });
  lowsAfterEntry.forEach((level) => {
    trailing = Math.max(trailing, level.value);
    points.push({ time: level.time, value: trailing });
  });
  points.push({ time: data.at(-1).time, value: trailing });
  ctx.stopLine.setData(points);
  return { points, description: `突破买入 · SMA${stopPeriod} 动态前低 ${format(trailing)} · ${stopPeriod}止损`, stopValue: trailing, stopPeriod, holding: true, entryPrice: buy.price };
}

let currentData = [];
let currentFarRegions = [];
let farRegionRenderQueued = false;
let currentLevels = { 30: [], 150: [] };
let currentBreakthroughs = [];
let currentStrategy = { trades: [] };

// 根据图表开关生成本次策略配置；其他核心参数仍使用 strategy-core 默认值。
function getStrategyConfig() {
  return { nPattern: { useLowerLowNStop30: $('#use-lower-low-n').checked } };
}

async function load() {
  const symbol = $('#symbol').value.trim(); const days = rangeDays(); const timeframe = $('#timeframe').value; const button = $('#load');
  const activeStrategy = currentStrategyDef();
  const timeframeName = { '30m': '30 分钟', day: '日线', week: '周线' }[timeframe] || '30 分钟';
  button.disabled = true; button.textContent = '加载中...'; $('#status').textContent = '正在获取行情';
  try {
    const response = await apiFetch(`/api/klines?symbol=${encodeURIComponent(symbol)}&days=${activeStrategy.adjustDays(days)}&timeframe=${timeframe}`); const result = await response.json();
    if (!response.ok) throw new Error(result.error || '行情加载失败');
     const data = result.data; currentData = data; document.querySelector('.chart-head h2').textContent = `${timeframeName} K 线`; $('#alert-buy').checked = alertSubscriptions[result.symbol] === true; $('#alert-sell').checked = alertSellSubscriptions[result.symbol] === true; const sma30 = sma(data, 30); const sma150 = sma(data, 150); ma30.setData(sma30); ma150.setData(sma150);
    currentLevels = { 30: findDefenseLevels(data, 30, sma30), 150: findDisplayLevels150(data, sma150) };
    // 只要存在至少一根有效 SMA150，就允许绘制从该时间点开始的 SMA150。
    const ma150Ready = sma150.length > 0;
    ma150.applyOptions({ visible: ma150Ready && $('#show-ma150').checked });
    $('#show-ma150').disabled = !ma150Ready;
    $('#show-ma150').closest('.toggle').classList.toggle('disabled', !ma150Ready);
    drawDefenseLines(mainCtx, 30, currentLevels[30], $('#show-ma30').checked, data); drawDefenseLines(mainCtx, 150, currentLevels[150], $('#show-ma150').checked, data);
    // 当前策略生成信号：K均沿用突破逻辑，均线穿越等策略用各自信号生成器（activeStrategy 已在函数开头取得）。
    currentBreakthroughs = activeStrategy.generateSignals(data, { config: getStrategyConfig() });
    renderCandles(mainCtx, data, currentBreakthroughs);
    currentFarRegions = calculateFarMovingLineRegions(data, sma150);
    drawFarMovingLineRegions(data);
    drawBreakoutExtensions(mainCtx, data, currentBreakthroughs, true);
    currentStrategy = runCoreStrategy(data, currentBreakthroughs, 1, { config: getStrategyConfig() }); renderTradeMarkers(mainCtx, currentStrategy.trades); renderTradeLog(currentStrategy.trades);
    const stopInfo = drawDynamicStop(mainCtx, data, currentStrategy);
    // 顶部止损状态条：文本展示当前动态止损位与现价距离，跌破前红色预警。
    const stopStatusEl = $('#stop-status');
    const lastClose = data.at(-1).close;
    if (stopInfo.holding && stopInfo.stopValue) {
      const gap = ((stopInfo.stopValue - lastClose) / lastClose) * 100;
      const nearStop = gap <= 2;
      stopStatusEl.innerHTML = `${format(stopInfo.stopValue)} <i class="${nearStop ? 'near' : ''}">SMA${stopInfo.stopPeriod} · 现价距止损 ${gap >= 0 ? '+' : ''}${gap.toFixed(1)}%${nearStop ? ' · 接近止损' : ''}</i>`;
      stopStatusEl.classList.toggle('danger', nearStop);
      stopStatusEl.classList.toggle('holding', true);
    } else {
      stopStatusEl.innerHTML = '空仓 <i>等待买点</i>';
      stopStatusEl.classList.remove('danger', 'holding');
    }
    const stopDescription = stopInfo.description;
    // 结构副图只看形状：两条线都从 100 起步，避免绝对价格差异影响比较。
    structure30.setData(normalizeStructureLevels(currentLevels[30]));
    structure150.setData(ma150Ready ? normalizeStructureLevels(currentLevels[150]) : []);
    // 结构副图买卖点：红点买 / 绿点卖，画在结构线上。
    renderStructureMarkers(currentStrategy.trades, ma150Ready ? currentLevels[150] : currentLevels[30]);
    structure30.applyOptions({ visible: $('#show-ma30').checked }); structure150.applyOptions({ visible: ma150Ready && $('#show-ma150').checked }); structureChart.timeScale().fitContent();
    const deviation = (period, average) => data.map((item, index) => { const line = average[index - period + 1]; return line ? { time: item.time, value: ((item.close - line.value) / line.value) * 100 } : null; }).filter(Boolean);
    const dev30 = deviation(30, sma30); const dev150 = deviation(150, sma150); deviation30.setData(dev30); deviation150.setData(dev150); deviationZero.setData(data.slice(149).map((item) => ({ time: item.time, value: 0 }))); deviationChart.timeScale().fitContent();
    const latest30 = dev30.at(-1)?.value || 0; const latest150 = dev150.at(-1)?.value; $('#dev30').textContent = `${latest30 >= 0 ? '+' : ''}${latest30.toFixed(2)}%`; $('#dev150').textContent = latest150 === undefined ? '--' : `${latest150 >= 0 ? '+' : ''}${latest150.toFixed(2)}%`;
    chart.timeScale().fitContent();
    const last = data.at(-1), previous = data.at(-2); const change = previous ? ((last.close - previous.close) / previous.close) * 100 : 0;
    // 只把状态机真正执行的买入作为红点依据，持仓期间重复突破不算新的买点。
    currentBreakthroughs = currentBreakthroughs;
    const recentSignal = currentStrategy.trades.filter((trade) => trade.type === 'buy').at(-1);
    // 当前标的也纳入持仓面板数据。
    const lastBuyIndex = currentStrategy.trades.findLastIndex((trade) => trade.type === 'buy');
    const lastSellIndex = currentStrategy.trades.findLastIndex((trade) => trade.type === 'sell' && !trade.forcedExit);
    const holdingNow = lastBuyIndex >= 0 && lastSellIndex < lastBuyIndex;
    const entryNow = holdingNow ? currentStrategy.trades[lastBuyIndex] : null;
     signalCache[result.symbol] = { type: recentSignal ? 'buy' : '', source: recentSignal?.source || '', pattern: recentSignal?.pattern || '', time: recentSignal?.time || 0, returnPct: currentStrategy.returnPct, holding: holdingNow, entryPrice: entryNow?.price ?? null, entryTime: entryNow?.time ?? 0, holdingPct: holdingNow && entryNow ? ((last.close - entryNow.price) / entryNow.price) * 100 : null }; localStorage.setItem(signalStorageKey, JSON.stringify(signalCache)); watchNames[result.symbol] = result.name; localStorage.setItem(watchNamesKey, JSON.stringify(watchNames)); pushSymbolHistory(result.symbol); $('#quote-name').innerHTML = `${result.name} <i>${result.symbol}</i>`; $('#last-price').textContent = format(last.close); $('#change').textContent = `${change >= 0 ? '+' : ''}${change.toFixed(2)}%`; $('#change').style.color = change >= 0 ? 'var(--green)' : 'var(--red)'; $('#updated').textContent = new Date(last.time * 1000).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }); const stopText = stopInfo.holding && stopInfo.stopValue ? ` · 当前动态止损 ${format(stopInfo.stopValue)}（SMA${stopInfo.stopPeriod}）` : ''; const rangeStart = new Date(data[0].time * 1000).toLocaleDateString('zh-CN'); const rangeEnd = new Date(last.time * 1000).toLocaleDateString('zh-CN'); $('#range-text').textContent = `${timeframeName} · ${rangeStart} 至 ${rangeEnd} · ${data.length} 根 K 线 · SMA30 ${currentLevels[30].length} 个防守位 · SMA150 ${currentLevels[150].length} 个防守位${recentSignal ? ` · ${recentSignal.source} ${recentSignal.pattern}买入信号` : ''}${stopText}`; $('#trade-summary').textContent = `收益 ${currentStrategy.returnPct.toFixed(2)}% · 胜 ${currentStrategy.wins} / 负 ${currentStrategy.losses} · 最大回撤 ${currentStrategy.maxDrawdownPct.toFixed(2)}%`; $('#status').textContent = `${stopDescription} · ${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`; renderWatchlist(); renderPositions(); renderPortfolioSummary();
  } catch (error) { $('#range-text').textContent = `加载失败：${error.message}`; $('#status').textContent = '行情请求失败'; } finally { button.disabled = false; button.innerHTML = '加载行情 <span>↗</span>'; }
}
function updateTimeframeRanges() {
  const isIntraday = $('#timeframe').value === '30m';
  if (isIntraday && rangeDays() > 180) $('#days').value = '2';
  updateRangeLabel();
}
async function refreshWatchSignals(reload = true) {
  const button = $('#refresh-watch');
  const days = rangeDays();
  // 当前标的已由 load() 拉取，跳过它避免同一接口重复请求。
  const current = $('#symbol').value.trim();
  const codes = watchlist.filter((code) => code !== current);
  button.disabled = true; button.textContent = '刷新中...';
  if (codes.length) $('#status').textContent = `正在刷新 ${codes.length} 只自选股`;
  await Promise.all(codes.map(async (code) => {
    try {
       // 策略需要 SMA150 和完整结构，不能用固定 30 天数据刷新。
        const response = await apiFetch(`/api/klines?symbol=${code}&days=${currentStrategyDef().adjustDays(days)}&timeframe=${$('#timeframe').value}`);
      if (!response.ok) return;
       const result = await response.json(); const data = result.data; const signals = currentStrategyDef().generateSignals(data, { config: getStrategyConfig() }); const strategy = runCoreStrategy(data, signals, 1, { config: getStrategyConfig() }); const signal = strategy.trades.filter((trade) => trade.type === 'buy').at(-1);
       // 持仓状态：最后一笔是买入且未卖出，记下买入价供持仓面板展示。
       const lastBuyIndex = strategy.trades.findLastIndex((trade) => trade.type === 'buy');
       const lastSellIndex = strategy.trades.findLastIndex((trade) => trade.type === 'sell');
       const holding = lastBuyIndex >= 0 && lastSellIndex < lastBuyIndex;
       const lastClose = data.at(-1)?.close;
       const entry = holding ? strategy.trades[lastBuyIndex] : null;
       signalCache[code] = { type: signal ? 'buy' : '', source: signal?.source || '', pattern: signal?.pattern || '', time: signal?.time || 0, returnPct: strategy.returnPct, holding, entryPrice: entry?.price ?? null, entryTime: entry?.time ?? 0, holdingPct: holding && entry ? ((lastClose - entry.price) / entry.price) * 100 : null }; watchNames[code] = result.name;
     } catch {}
   }));
   localStorage.setItem(signalStorageKey, JSON.stringify(signalCache)); localStorage.setItem(watchNamesKey, JSON.stringify(watchNames)); renderWatchlist(); renderPositions(); renderPortfolioSummary();
  // 手动点击时才刷新当前标的的完整页面；初始加载刚拉过，不再重复请求。
  if (reload) await load();
  button.disabled = false; button.innerHTML = '刷新全部自选 <b>↻</b>'; $('#status').textContent = '全部自选股刷新完成';
}
async function toggleChartFullscreen() {
  const card = document.querySelector('.chart-card');
  if (!document.fullscreenElement) await card.requestFullscreen();
  else await document.exitFullscreen();
}
document.addEventListener('fullscreenchange', () => { $('#fullscreen-chart').textContent = document.fullscreenElement ? '退出全屏' : '全屏'; chart.applyOptions({ width: chartEl.clientWidth, height: chartEl.clientHeight }); chart.timeScale().fitContent(); });
chart.timeScale().subscribeVisibleTimeRangeChange(scheduleFarRegionRender);
// ---------------- 浏览器返回栈：切换股票写入历史，返回键回到上一只而不是退出页面 ----------------

let suppressPushState = false;
function pushSymbolHistory(symbol) {
  if (suppressPushState) return;
  try { history.pushState({ symbol }, '', `/?symbol=${symbol}`); } catch {}
}
window.addEventListener('popstate', (event) => {
  const symbol = event.state?.symbol;
  if (symbol && /^\d{6}$/.test(symbol)) {
    $('#symbol').value = symbol;
    suppressPushState = true;
    load().finally(() => { suppressPushState = false; });
  }
});
// 初始进入时用 URL 中的代码，并替换首条历史（保证第一个状态也有 symbol）。
if (new URLSearchParams(location.search).get('symbol')) $('#symbol').value = new URLSearchParams(location.search).get('symbol');
try { history.replaceState({ symbol: $('#symbol').value.trim() }, '', `/?symbol=${$('#symbol').value.trim()}`); } catch {}

$('#load').addEventListener('click', load); $('#add-watch').addEventListener('click', addToWatchlist); $('#refresh-watch').addEventListener('click', () => refreshWatchSignals(true)); $('#fullscreen-chart').addEventListener('click', toggleChartFullscreen); $('#use-lower-low-n').addEventListener('change', () => { saveChartPreferences(); load(); }); $('#timeframe').addEventListener('change', () => { updateTimeframeRanges(); saveChartPreferences(); load(); }); $('#days').addEventListener('input', updateRangeLabel); $('#days').addEventListener('change', () => { saveChartPreferences(); load(); }); $('#symbol').addEventListener('keydown', (event) => { if (event.key === 'Enter') load(); }); updateTimeframeRanges();
// 先从服务端恢复自选（换设备也能拿回），再渲染并加载行情。
restoreWatchlistFromServer().finally(() => { renderWatchlist(); load().then(() => refreshWatchSignals(false)); });
// 提醒订阅只在启动时同步一次到服务器，renderWatchlist 不再重复请求。
Object.keys(alertSubscriptions).filter((code) => alertSubscriptions[code] === true).forEach((code) => { apiFetch(`/api/alert-subscription?symbol=${code}&enabled=true&type=buy&strategy=${$('#strategy').value}`).catch(() => {}); });
Object.keys(alertSellSubscriptions).filter((code) => alertSellSubscriptions[code] === true).forEach((code) => { apiFetch(`/api/alert-subscription?symbol=${code}&enabled=true&type=sell&strategy=${$('#strategy').value}`).catch(() => {}); });
// ---------------- 持仓面板与批量提醒 ----------------

// 持仓面板：偏离度图右侧空白区，列出持仓（策略持有中或勾选卖点提醒的），逐只勾选卖点提醒。
function renderPositions() {
  const container = $('#position-items');
  const positions = watchlist.map((code) => ({ code, state: signalCache[code] })).filter(({ code }) => isPosition(code));
  if (!positions.length) { container.innerHTML = '<div class="watch-empty">暂无持仓（勾选卖点提醒或策略买入后显示）</div>'; return; }
  container.innerHTML = positions.map(({ code, state }) => {
    const pct = state.holdingPct;
    const hasStrategy = state.holding === true && state.entryPrice;
    const pctText = hasStrategy && pct !== null && pct !== undefined ? `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%` : '--';
    const entryText = hasStrategy ? format(state.entryPrice) : '标记';
    const checked = alertSellSubscriptions[code] === true ? ' checked' : '';
    return `<div class="position-row" data-code="${code}"><button class="position-code" type="button"><strong>${watchNames[code] || code}</strong><small>买 ${entryText} · <b class="${(pct ?? 0) >= 0 ? 'profit' : 'loss'}">${pctText}</b></small></button><label class="position-alert" title="卖点邮件提醒"><input type="checkbox" data-code="${code}"${checked}><span class="switch"></span></label></div>`;
  }).join('');
  container.querySelectorAll('.position-code').forEach((button) => button.addEventListener('click', () => { $('#symbol').value = button.closest('.position-row').dataset.code; load(); }));
  container.querySelectorAll('.position-alert input').forEach((input) => input.addEventListener('change', async (event) => {
    const code = input.dataset.code;
    const enabled = event.target.checked;
    alertSellSubscriptions[code] = enabled;
    localStorage.setItem(alertSellStorageKey, JSON.stringify(alertSellSubscriptions));
    try { await apiFetch(`/api/alert-subscription?symbol=${code}&enabled=${enabled}&type=sell&strategy=${$('#strategy').value}`); } catch { alertSellSubscriptions[code] = !enabled; localStorage.setItem(alertSellStorageKey, JSON.stringify(alertSellSubscriptions)); input.checked = !enabled; }
    renderWatchlist();
  }));
}

// 一键给全部自选开买点/卖点邮件提醒。
function enableAllAlerts(type) {
  const storage = type === 'sell' ? alertSellSubscriptions : alertSubscriptions;
  const storageKey = type === 'sell' ? alertSellStorageKey : alertStorageKey;
  watchlist.forEach((code) => { storage[code] = true; });
  localStorage.setItem(storageKey, JSON.stringify(storage));
  watchlist.forEach((code) => { apiFetch(`/api/alert-subscription?symbol=${code}&enabled=true&type=${type}&strategy=${$('#strategy').value}`).catch(() => {}); });
  renderWatchlist();
  renderPositions();
  $('#status').textContent = `已为 ${watchlist.length} 只自选开启${type === 'sell' ? '卖点' : '买点'}邮件提醒`;
}
$('#enable-all-buy-alert').addEventListener('click', () => enableAllAlerts('buy'));
$('#enable-all-sell-alert').addEventListener('click', () => enableAllAlerts('sell'));

$('#alert-buy').addEventListener('change', async (event) => { const symbol = $('#symbol').value.trim(); const enabled = event.target.checked; const previous = alertSubscriptions[symbol]; alertSubscriptions[symbol] = enabled; localStorage.setItem(alertStorageKey, JSON.stringify(alertSubscriptions)); renderWatchlist(); try { await apiFetch(`/api/alert-subscription?symbol=${symbol}&enabled=${enabled}&type=buy&strategy=${$('#strategy').value}`); } catch { if (previous === undefined) delete alertSubscriptions[symbol]; else alertSubscriptions[symbol] = previous; localStorage.setItem(alertStorageKey, JSON.stringify(alertSubscriptions)); event.target.checked = !enabled; renderWatchlist(); } });
// 卖点提醒独立勾选：买入后开启，出现策略卖点（跌破前低/动态止损）时邮件提醒。
$('#alert-sell').addEventListener('change', async (event) => { const symbol = $('#symbol').value.trim(); const enabled = event.target.checked; const previous = alertSellSubscriptions[symbol]; alertSellSubscriptions[symbol] = enabled; localStorage.setItem(alertSellStorageKey, JSON.stringify(alertSellSubscriptions)); renderWatchlist(); try { await apiFetch(`/api/alert-subscription?symbol=${symbol}&enabled=${enabled}&type=sell&strategy=${$('#strategy').value}`); } catch { if (previous === undefined) delete alertSellSubscriptions[symbol]; else alertSellSubscriptions[symbol] = previous; localStorage.setItem(alertSellStorageKey, JSON.stringify(alertSellSubscriptions)); event.target.checked = !enabled; renderWatchlist(); } });
$('#show-ma30').addEventListener('change', (event) => { saveChartPreferences(); ma30.applyOptions({ visible: event.target.checked }); structure30.applyOptions({ visible: event.target.checked }); drawDefenseLines(mainCtx, 30, currentLevels[30], event.target.checked, currentData); });
$('#show-ma150').addEventListener('change', (event) => { saveChartPreferences(); ma150.applyOptions({ visible: event.target.checked }); structure150.applyOptions({ visible: event.target.checked }); drawDefenseLines(mainCtx, 150, currentLevels[150], event.target.checked, currentData); });
showTrades.addEventListener('change', () => { saveChartPreferences(); renderTradeMarkers(mainCtx, currentStrategy.trades); });

// ---------------- 页签切换 ----------------

function switchTab(name) {
  document.querySelectorAll('.tabs .tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.tab === name));
  $('#tab-observe').hidden = name !== 'observe';
  $('#tab-scan').hidden = name !== 'scan';
  localStorage.setItem('stock-active-tab', name);
  // 图表在隐藏容器中尺寸为 0，切回时重新量宽（预览图额外兜底，防止 ResizeObserver 未触发）。
  if (name === 'scan') previewChart.applyOptions({ width: previewEl.clientWidth });
  chart.applyOptions({ width: chartEl.clientWidth });
  structureChart.applyOptions({ width: structureEl.clientWidth });
  deviationChart.applyOptions({ width: document.querySelector('#deviation-chart').clientWidth });
}
document.querySelectorAll('.tabs .tab').forEach((tab) => tab.addEventListener('click', () => switchTab(tab.dataset.tab)));

// ---------------- 全市场扫描 ----------------

const scanStorageKey = 'stock-scan-results';
const scanBoardsKey = 'stock-scan-boards';
// 结果结构版本：字段结构变化（如新增龙头/胜率/行业列）时递增，旧版本本地缓存自动失效。
const scanStorageVersion = 3;
const boardNames = { SH_MAIN: '沪主板', SZ_MAIN: '深主板', CHINEXT: '创业板', STAR: '科创板', BJ: '北交所', ETF: 'ETF' };
let scanResults = [];
let scanSource = null;
// 表头排序状态：默认区间收益降序；点表头切换字段与方向，龙头优先叠加置顶。
const scanSort = { key: 'returnPct', asc: false };
const scanSortFields = {
  changePct: (row) => row.changePct ?? -999,
  returnPct: (row) => row.returnPct ?? -999,
  winRate: (row) => row.winRate ?? -1,
  wins: (row) => (row.wins ?? 0) / Math.max(1, (row.wins ?? 0) + (row.losses ?? 0)),
  tradeCount: (row) => row.tradeCount ?? 0,
  bars: (row) => row.bars ?? 0,
  lastBuyTime: (row) => row.lastBuyTime ?? 0,
};

// 板块勾选状态持久化；默认沪深主板（与 K均 推荐一致）。
function selectedBoards() {
  return [...document.querySelectorAll('.scan-boards input:checked')].map((input) => input.value);
}

// 最近两天买点判定：优先用服务端 recentBuy 字段，旧缓存数据用 lastBuyTime 现算兜底。
function isRecentBuyRow(row) {
  if (row.recentBuy === true) return true;
  return row.lastBuyTime > 0 && Date.now() / 1000 - row.lastBuyTime <= 2 * 86400;
}

function scanRowHtml(row, index) {
  const change = row.changePct === null || row.changePct === undefined ? '--' : `${row.changePct >= 0 ? '+' : ''}${row.changePct.toFixed(2)}%`;
  const winRate = row.winRate ?? (row.wins + row.losses > 0 ? Math.round((row.wins / (row.wins + row.losses)) * 1000) / 10 : 0);
  const rateClass = winRate >= 60 ? 'up' : winRate >= 40 ? '' : 'down';
  const hot = isRecentBuyRow(row);
  return `<tr data-code="${row.code}" data-name="${row.name || ''}" class="${row.leader ? 'leader-row' : ''}${hot ? ' recent-buy-row' : ''}"><td>${index + 1}</td><td><strong>${row.name || row.code}${hot ? '<i class="signal-dot" title="最近两天出现买点"></i>' : ''}${row.leader ? '<i class="leader-badge">龙头</i>' : ''}</strong><small>${row.code}</small></td><td><i class="board-tag">${boardNames[row.board] || 'A股'}</i></td><td class="industry-cell">${row.industry || '--'}</td><td>${row.price ? row.price.toFixed(2) : '--'}</td><td class="${(row.changePct ?? 0) >= 0 ? 'up' : 'down'}">${change}</td><td class="annual">${row.returnPct.toFixed(1)}%</td><td class="${rateClass}">${winRate.toFixed(1)}%</td><td>${row.wins} / ${row.losses}</td><td>${row.tradeCount}</td><td>${row.bars || '--'}</td><td>${row.lastBuyTime ? beijingDateFormatter.format(new Date(row.lastBuyTime * 1000)) : '--'}</td></tr>`;
}

function renderScanTableHead() {
  document.querySelectorAll('.scan-table th[data-sort]').forEach((th) => {
    th.classList.toggle('active', th.dataset.sort === scanSort.key);
    th.classList.toggle('asc', th.dataset.sort === scanSort.key && scanSort.asc);
  });
}

// 扫描页搜索：按代码/名称过滤达标榜单与龙头名单，回车直接在观察台打开。
function scanSearchTerm() { return $('#scan-search').value.trim().toLowerCase(); }
function matchesSearch(row, term) { return !term || row.code.includes(term) || (row.name || '').toLowerCase().includes(term); }
$('#scan-search').addEventListener('input', () => { renderScanResults(); renderLeaders(); });
$('#scan-search').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return;
  const term = scanSearchTerm();
  if (/^\d{6}$/.test(term)) { switchTab('observe'); $('#symbol').value = term; load(); }
});

function renderScanResults() {
  // 阈值、板块勾选、搜索关键字、仅最近买点都在本地过滤：调数字、勾选板块即时生效，不重新扫描。
  const threshold = Number($('#scan-min-annual').value) || 0;
  const boards = selectedBoards();
  const term = scanSearchTerm();
  const onlyRecent = $('#only-recent-buy').checked;
  const field = scanSortFields[scanSort.key] || scanSortFields.returnPct;
  let rows = scanResults.filter((row) => boards.includes(row.board) && (row.returnPct ?? 0) >= threshold && matchesSearch(row, term) && (!onlyRecent || isRecentBuyRow(row)));
  rows.sort((a, b) => (scanSort.asc ? field(a) - field(b) : field(b) - field(a)));
  // 龙头优先叠加：稳定排序保持组内原顺序，龙头整体置顶。
  if ($('#leader-first').checked) rows = [...rows.filter((row) => row.leader), ...rows.filter((row) => !row.leader)];
  $('#scan-tbody').innerHTML = rows.map(scanRowHtml).join('');
  $('#scan-empty').style.display = rows.length ? 'none' : 'block';
  const leaderCount = rows.filter((row) => row.leader).length;
  $('#scan-found').textContent = `${rows.length} 只达标${leaderCount ? ` · ${leaderCount} 只龙头` : ''}`;
  $('#scan-add-watch').disabled = !rows.length;
  renderScanTableHead();
  $('#scan-tbody').querySelectorAll('tr').forEach((tr) => {
    tr.addEventListener('click', () => {
      switchTab('observe');
      $('#symbol').value = tr.dataset.code;
      load();
    });
    // 悬停预览：底部图表展示该股的 K 线、均线和策略买卖点。
    tr.addEventListener('mouseenter', () => queueScanPreview(tr.dataset.code, tr.dataset.name));
  });
}

document.querySelectorAll('.scan-table th[data-sort]').forEach((th) => {
  th.addEventListener('click', () => {
    const key = th.dataset.sort;
    if (scanSort.key === key) scanSort.asc = !scanSort.asc;
    else { scanSort.key = key; scanSort.asc = false; }
    renderScanResults();
  });
});
$('#leader-first').addEventListener('change', renderScanResults);
$('#scan-min-annual').addEventListener('input', renderScanResults);

// ---------------- 龙头名单视图（各行业市值第一，独立于扫描结果） ----------------

let leadersData = [];
let leadersLoaded = false;
const leaderSort = { key: 'returnPct', asc: false };
const leaderSortFields = {
  changePct: (row) => row.changePct ?? -999,
  returnPct: (row) => row.returnPct ?? -999,
  winRate: (row) => row.winRate ?? -1,
  wins: (row) => (row.wins ?? 0) / Math.max(1, (row.wins ?? 0) + (row.losses ?? 0)),
  tradeCount: (row) => row.tradeCount ?? 0,
  lastBuyTime: (row) => row.lastBuyTime ?? 0,
};

function leaderRowHtml(row, index) {
  const change = row.changePct === null || row.changePct === undefined ? '--' : `${row.changePct >= 0 ? '+' : ''}${row.changePct.toFixed(2)}%`;
  const winRate = row.winRate ?? (row.wins + row.losses > 0 ? Math.round((row.wins / (row.wins + row.losses)) * 1000) / 10 : 0);
  const rateClass = winRate >= 60 ? 'up' : winRate >= 40 ? '' : 'down';
  const hasStrategy = row.returnPct !== undefined;
  const hot = isRecentBuyRow(row);
  return `<tr data-code="${row.code}" data-name="${row.name || ''}" class="leader-row${hot ? ' recent-buy-row' : ''}"><td>${index + 1}</td><td><strong>${row.name || row.code}${hot ? '<i class="signal-dot" title="最近两天出现买点"></i>' : ''}<i class="leader-badge">龙头</i></strong><small>${row.code}</small></td><td class="industry-cell">${row.industry || '--'}</td><td>${row.marketCap ? (row.marketCap / 1e8).toFixed(0) : '--'}</td><td>${row.price ? row.price.toFixed(2) : '--'}</td><td class="${(row.changePct ?? 0) >= 0 ? 'up' : 'down'}">${change}</td><td class="annual">${hasStrategy ? row.returnPct.toFixed(1) + '%' : '--'}</td><td class="${rateClass}">${hasStrategy ? winRate.toFixed(1) + '%' : '--'}</td><td>${hasStrategy ? `${row.wins} / ${row.losses}` : '--'}</td><td>${row.tradeCount ?? '--'}</td><td>${row.lastBuyTime ? beijingDateFormatter.format(new Date(row.lastBuyTime * 1000)) : '--'}</td></tr>`;
}

function renderLeaders() {
  const field = leaderSortFields[leaderSort.key] || leaderSortFields.returnPct;
  const term = scanSearchTerm();
  const onlyRecent = $('#only-recent-buy')?.checked;
  const rows = [...leadersData].filter((row) => matchesSearch(row, term) && (!onlyRecent || isRecentBuyRow(row))).sort((a, b) => (leaderSort.asc ? field(a) - field(b) : field(b) - field(a)));
  $('#leaders-tbody').innerHTML = rows.map(leaderRowHtml).join('');
  $('#scan-empty').style.display = 'leaders' in window && window.scanView === 'leaders' && !rows.length ? 'block' : 'none';
  document.querySelectorAll('#scan-leaders-table th[data-sort]').forEach((th) => {
    const key = th.dataset.sort.replace(/^l-/, '');
    th.classList.toggle('active', key === leaderSort.key);
    th.classList.toggle('asc', key === leaderSort.key && leaderSort.asc);
  });
  $('#leaders-tbody').querySelectorAll('tr').forEach((tr) => {
    tr.addEventListener('click', () => {
      switchTab('observe');
      $('#symbol').value = tr.dataset.code;
      load();
    });
    tr.addEventListener('mouseenter', () => queueScanPreview(tr.dataset.code, tr.dataset.name));
  });
}

document.querySelectorAll('#scan-leaders-table th[data-sort]').forEach((th) => {
  th.addEventListener('click', () => {
    const key = th.dataset.sort.replace(/^l-/, '');
    if (leaderSort.key === key) leaderSort.asc = !leaderSort.asc;
    else { leaderSort.key = key; leaderSort.asc = false; }
    renderLeaders();
  });
});

async function loadLeaders() {
  $('#scan-stats').textContent = '正在加载龙头名单...';
  try {
    const response = await apiFetch(`/api/leaders?days=${$('#scan-days').value}&strategy=${$('#scan-strategy').value}`);
    if (!response.ok) throw new Error('加载失败');
    const result = await response.json();
    leadersData = result.results || [];
    leadersLoaded = true;
    renderLeaders();
    $('#scan-stats').textContent = `龙头名单：${leadersData.length} 个行业 · 按区间收益排序，点击行直达观察台`;
  } catch (error) {
    $('#scan-stats').textContent = `龙头名单加载失败：${error.message}`;
  }
}

// 视图切换：达标榜单 / 龙头名单。
window.scanView = 'results';
document.querySelectorAll('.scan-view').forEach((button) => {
  button.addEventListener('click', () => {
    window.scanView = button.dataset.view;
    document.querySelectorAll('.scan-view').forEach((b) => b.classList.toggle('active', b === button));
    const showLeaders = window.scanView === 'leaders';
    $('#scan-results-table').hidden = showLeaders;
    $('#scan-leaders-table').hidden = !showLeaders;
    $('#scan-progress').style.display = showLeaders ? 'none' : 'block';
    $('#scan-empty').style.display = 'none';
    if (showLeaders && !leadersLoaded) loadLeaders();
    if (!showLeaders) renderScanResults();
  });
});
// 勾选板块只做本地过滤（零网络请求）；只有切换观察范围才真实重扫。
document.querySelectorAll('.scan-boards input').forEach((input) => {
  input.addEventListener('change', () => {
    if (!selectedBoards().length) { input.checked = true; $('#scan-stats').textContent = '至少保留一个板块'; return; }
    localStorage.setItem(scanBoardsKey, JSON.stringify(selectedBoards()));
    renderScanResults();
  });
});
$('#only-recent-buy').addEventListener('change', () => { renderScanResults(); renderLeaders(); });
$('#scan-days').addEventListener('change', () => startScan(true));
applyWatchFilterButtons();

// 扫描结果一键全部加入自选：之后切到观察台就能长期跟踪。
$('#scan-add-watch').addEventListener('click', () => {
  let added = 0;
  scanResults.forEach((row) => {
    if (!watchlist.includes(row.code)) { watchlist.push(row.code); added += 1; }
    if (row.name) watchNames[row.code] = row.name;
  });
  localStorage.setItem(watchStorageKey, JSON.stringify(watchlist));
  localStorage.setItem(watchNamesKey, JSON.stringify(watchNames));
  renderWatchlist();
  $('#scan-add-watch').textContent = `已加入自选 +${added} <b>✓</b>`;
  if (added === 0) $('#scan-add-watch').textContent = '全部已在自选中 ✓';
  $('#scan-stats').textContent = `已把 ${scanResults.length} 只达标股票加入自选，切到"转折观察台"即可跟踪`;
});

// ---------------- 扫描页底部 K 线预览（复用观察台绘制函数） ----------------

const previewEl = document.querySelector('#scan-preview-chart');
const previewChart = createChart(previewEl, { layout: { background: { type: ColorType.Solid, color: '#151b1e' }, textColor: '#829098', fontFamily: 'DM Mono, monospace', fontSize: 11 }, grid: { vertLines: { color: '#202a2e' }, horzLines: { color: '#202a2e' } }, rightPriceScale: { borderColor: '#344046' }, timeScale: { borderColor: '#344046', timeVisible: true, secondsVisible: false, tickMarkFormatter: beijingTickFormatter }, handleScroll: true, handleScale: true });
const previewCandles = previewChart.addCandlestickSeries({ upColor: '#35c995', downColor: '#ef6c70', borderUpColor: '#35c995', borderDownColor: '#ef6c70', wickUpColor: '#35c995', wickDownColor: '#ef6c70' });
const previewMa30 = previewChart.addLineSeries({ color: '#f0a55d', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
const previewMa150 = previewChart.addLineSeries({ color: '#65a7dc', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
const previewStopLine = previewChart.addLineSeries({ color: '#f3d36b', lineWidth: 2, lineStyle: 2, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false });
// 预览图与观察台主图共用同一套绘制函数：防守位、突破标黄、买卖点、突破延伸、动态止损全部一致。
const previewCtx = { chart: previewChart, candles: previewCandles, ma30: previewMa30, ma150: previewMa150, stopLine: previewStopLine, levelLines: { 30: [], 150: [] }, breakoutLines: [], stopContextLines: [] };
new ResizeObserver(() => previewChart.applyOptions({ width: previewEl.clientWidth })).observe(previewEl);

// 预览数据内存缓存：只保留最近 20 只，避免全市场数据撑爆内存。
const previewCache = new Map();
let previewTimer = null;

function queueScanPreview(code, name) {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => showScanPreview(code, name), 250);
}

async function showScanPreview(code, name) {
  if (previewCache.has(code)) return renderScanPreview(code, name, previewCache.get(code));
  $('#scan-preview-name').textContent = `${name || ''} ${code} · 预览加载中...`;
  try {
    // 预览跟随扫描页所选策略与周期。
    const previewStrategy = getStrategy($('#scan-strategy').value);
    const response = await apiFetch(`/api/klines?symbol=${code}&days=${previewStrategy.adjustDays($('#scan-days').value)}&timeframe=${previewStrategy.timeframe}`);
    if (!response.ok) throw new Error('加载失败');
    const result = await response.json();
    const data = result.data;
    const sma30 = sma(data, 30);
    const sma150 = sma(data, 150);
    const signals = previewStrategy.generateSignals(data, { config: getStrategyConfig() });
    const strategy = runCoreStrategy(data, signals, 1, { config: getStrategyConfig() });
    const bundle = { data, sma30, sma150, signals, strategy, levels30: findDefenseLevels(data, 30, sma30), levels150: findDisplayLevels150(data, sma150) };
    previewCache.set(code, bundle);
    if (previewCache.size > 20) previewCache.delete(previewCache.keys().next().value);
    renderScanPreview(code, name, bundle);
  } catch (error) {
    $('#scan-preview-name').textContent = `${name || ''} ${code} · 预览加载失败`;
  }
}

function renderScanPreview(code, name, bundle) {
  const row = scanResults.find((item) => item.code === code);
  const stopInfo = drawDynamicStop(previewCtx, bundle.data, bundle.strategy);
  const stopDescription = stopInfo.description;
  const title = row
    ? `${row.name} ${row.code} · 区间收益 ${row.returnPct.toFixed(1)}% · 胜/负 ${row.wins}/${row.losses} · ${stopDescription}`
    : `${name || ''} ${code} · ${stopDescription}`;
  $('#scan-preview-name').textContent = title;
  previewMa30.setData(bundle.sma30);
  previewMa150.setData(bundle.sma150);
  renderCandles(previewCtx, bundle.data, bundle.signals);
  drawDefenseLines(previewCtx, 30, bundle.levels30, true, bundle.data);
  drawDefenseLines(previewCtx, 150, bundle.levels150, bundle.data.length >= 150, bundle.data);
  drawBreakoutExtensions(previewCtx, bundle.data, bundle.signals, true);
  renderTradeMarkers(previewCtx, bundle.strategy.trades, -1, { show: true });
  previewChart.timeScale().fitContent();
}

function updateScanProgress(data) {
  if (data.total) $('#scan-progress-bar').style.width = `${((data.done / data.total) * 100).toFixed(1)}%`;
  const extra = [];
  if (data.failed) extra.push(`${data.failed} 只失败`);
  if (data.incomplete) extra.push(`${data.incomplete} 只待二轮重试`);
  const extraText = extra.length ? ` · ${extra.join(' · ')}` : '';
  $('#scan-stats').textContent = data.note ? data.note : `已回测 ${data.done} / ${data.total || '?'} 只 · 找到 ${data.found} 只达标${extraText}`;
  if (Array.isArray(data.recent) && data.recent.length) {
    data.recent.forEach((row) => { if (!scanResults.some((item) => item.code === row.code)) scanResults.push(row); });
    renderScanResults();
  }
}

function startScan(force) {
  if (scanSource) { scanSource.close(); scanSource = null; }
  const minReturn = Number($('#scan-min-annual').value) || 10;
  const days = $('#scan-days').value;
  const boards = selectedBoards();
  if (!boards.length) { $('#scan-stats').textContent = '请至少勾选一个板块'; return; }
  localStorage.setItem(scanBoardsKey, JSON.stringify(boards));
  if (force) scanResults = [];
  if (force) { $('#scan-stats').textContent = '正在连接扫描服务...'; $('#scan-start').disabled = true; $('#scan-start').textContent = '扫描中...'; }
  const source = new EventSource(apiUrl(`/api/scan?force=${force ? 1 : 0}&minReturn=${minReturn}&days=${days}&boards=${boards.join(',')}&strategy=${$('#scan-strategy').value}`));
  scanSource = source;
  // 无任务且未点击开始：服务端报告空闲，静默关闭即可。
  source.addEventListener('idle', () => { source.close(); if (scanSource === source) scanSource = null; });
  source.addEventListener('progress', (event) => updateScanProgress(JSON.parse(event.data)));
  source.addEventListener('done', (event) => {
    const data = JSON.parse(event.data);
    scanResults = data.results || [];
    renderScanResults();
    if (data.error) $('#scan-stats').textContent = `扫描失败：${data.error}`;
    else if (data.aborted) $('#scan-stats').textContent = '扫描已被新的扫描取代';
    else {
      const parts = [`扫描完成：${data.total} 只回测 · ${data.found} 只区间收益达标`];
      if (data.failed) parts.push(`${data.failed} 只失败`);
      if (data.retried) parts.push(`${data.retried} 只二轮重试`);
      parts.push(`耗时 ${data.elapsed}s（K 线已缓存）`);
      $('#scan-stats').textContent = parts.join(' · ');
    }
    localStorage.setItem(scanStorageKey, JSON.stringify({ version: scanStorageVersion, at: Date.now(), days: $('#scan-days').value, minReturn, boards, results: scanResults }));
    source.close(); scanSource = null;
    $('#scan-start').disabled = false; $('#scan-start').innerHTML = '开始扫描 <span>↗</span>';
  });
  source.addEventListener('fail', (event) => {
    const data = JSON.parse(event.data || '{}');
    $('#scan-stats').textContent = `扫描出错：${data.message || '未知错误'}`;
    source.close(); scanSource = null;
    $('#scan-start').disabled = false; $('#scan-start').innerHTML = '开始扫描 <span>↗</span>';
  });
  // 原生连接错误（断网等）：EventSource 会自动重连，这里只更新提示。
  source.onerror = () => { if (scanSource === source) $('#scan-stats').textContent = '连接中断，正在重连...'; };
}

$('#scan-start').addEventListener('click', () => startScan(true));
// 进入扫描页时恢复上次结果、板块勾选并自动连接（有正在运行的任务会立即看到进度）。
function restoreScanResults() {
  try {
    const savedBoards = JSON.parse(localStorage.getItem(scanBoardsKey) || 'null');
    if (Array.isArray(savedBoards) && savedBoards.length) {
      document.querySelectorAll('.scan-boards input').forEach((input) => { input.checked = savedBoards.includes(input.value); });
    }
    const saved = JSON.parse(localStorage.getItem(scanStorageKey) || 'null');
    // 只恢复同版本且带龙头/胜率字段的结果，旧结构直接丢弃，等待服务端补发最新扫描。
    if (saved?.version === scanStorageVersion && saved?.results?.length) {
      scanResults = saved.results;
      $('#scan-min-annual').value = saved.minReturn ?? saved.minAnnual ?? 10;
      if (saved.days) $('#scan-days').value = saved.days;
      renderScanResults();
      $('#scan-stats').textContent = `上次扫描结果 · ${new Date(saved.at).toLocaleString('zh-CN')}`;
    }
  } catch {}
}
restoreScanResults();
startScan(false);
switchTab(localStorage.getItem('stock-active-tab') === 'scan' ? 'scan' : 'observe');
// 策略选择与切换绑定（放最后：此时 $、load、startScan 等均已定义）。
restoreStrategySelection();
$('#strategy').addEventListener('change', () => {
  const def = currentStrategyDef();
  localStorage.setItem('stock-strategy', def.id);
  $('#timeframe').value = def.timeframe;
  updateTimeframeRanges();
  load();
});
$('#scan-strategy').addEventListener('change', () => {
  localStorage.setItem('stock-scan-strategy', $('#scan-strategy').value);
  startScan(true);
});
