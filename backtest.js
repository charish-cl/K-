import { calculateSma, calculateBreakthroughs, runStrategy } from './strategy-core.js';
const symbols = { '000858': '五粮液', '601318': '中国平安', '600036': '招商银行', '300750': '宁德时代', '002594': '比亚迪' };
const initialCash = 20000;
const base = 'http://localhost:3000';

function pivots(data, radius = 7) {
  const raw = [];
  for (let i = radius; i < data.length - radius; i += 1) {
    const left = data.slice(i - radius, i), right = data.slice(i + 1, i + radius + 1);
    if (left.every((x) => x.high <= data[i].high) && right.every((x) => x.high <= data[i].high)) raw.push({ index: i, confirmedIndex: i + radius, time: data[i].time, value: data[i].high, type: 'high' });
    if (left.every((x) => x.low >= data[i].low) && right.every((x) => x.low >= data[i].low)) raw.push({ index: i, confirmedIndex: i + radius, time: data[i].time, value: data[i].low, type: 'low' });
  }
  const selected = [];
  raw.sort((a, b) => a.index - b.index).forEach((point) => {
    const previous = selected.at(-1);
    if (!previous) return selected.push(point);
    if (point.type === previous.type) {
      if (point.type === 'high' ? point.value >= previous.value : point.value <= previous.value) selected[selected.length - 1] = point;
    } else if (point.index - previous.index >= radius) selected.push(point);
  });
  return selected;
}

function sma(data, period) {
  let sum = 0;
  return data.reduce((result, item, index) => {
    sum += item.close;
    if (index >= period) sum -= data[index - period].close;
    if (index >= period - 1) result.push({ index, time: item.time, value: sum / period });
    return result;
  }, []);
}

function findSignals(data) {
  const structure150 = pivots(data, 7), structure30 = pivots(data, 3), sma150 = sma(data, 150);
  const candidates = [...structure150.filter((p) => p.type === 'high').map((p) => ({ ...p, period: 150 })), ...structure30.filter((p) => p.type === 'high').map((p) => ({ ...p, period: 30 }))];
  const volumes = data.map((x) => x.volume || 0).filter(Boolean).sort((a, b) => a - b);
  const median = volumes[Math.floor(volumes.length / 2)] || 1;
  const recentSince = data.at(-1)?.time - 2 * 86400;
  const signals = [];
  candidates.forEach((neckline) => {
    const structureVolume = data.slice(Math.max(0, neckline.index - neckline.period), neckline.index + 1).reduce((sum, x) => sum + (x.volume || median), 0) / Math.min(neckline.period + 1, neckline.index + 1);
    for (let i = neckline.index + 1; i < data.length; i += 1) {
      const candle = data[i], range = Math.max(candle.high - candle.low, candle.close * 0.001), bodyRatio = Math.abs(candle.close - candle.open) / range;
      const upperShadow = candle.high - Math.max(candle.open, candle.close);
      const ma150AtCandle = sma150[i - 149];
      const farFrom150 = ma150AtCandle && Math.abs(candle.close - ma150AtCandle.value) / ma150AtCandle.value >= 0.1;
      if (neckline.period === 30 && !farFrom150) continue;
      if (candle.close > neckline.value * 1.005 && candle.close > candle.open && upperShadow / range <= 0.25 && bodyRatio >= 0.65 && (candle.volume || median) / structureVolume >= 1.5) {
        const priorLow = (neckline.period === 150 ? structure150 : structure30).filter((p) => p.type === 'low' && p.index < i).at(-1);
        const priorHigh = (neckline.period === 150 ? structure150 : structure30).filter((p) => p.type === 'high' && p.index < neckline.index).at(-1);
        const stopPeriod = farFrom150 ? 30 : 150;
        const stopLow = (stopPeriod === 150 ? structure150 : structure30).filter((p) => p.type === 'low' && p.index < i).at(-1);
        signals.push({ index: i, time: candle.time, entry: candle.close, initialStop: stopLow?.value || priorLow?.value || candle.low, stopPeriod, neckline: neckline.value, source: `SMA${neckline.period}`, pattern: priorLow && priorHigh ? 'N型' : '突破', recent: candle.time >= recentSince });
        break;
      }
    }
  });
  return signals.sort((a, b) => a.index - b.index);
}

function run(data) {
  const sma150 = calculateSma(data, 150);
  const strategy = runStrategy(data, calculateBreakthroughs(data, sma150), initialCash);
  return { start: data[0]?.time, end: data.at(-1)?.time, trades: strategy.trades, final: strategy.final, profit: strategy.profit, returnPct: strategy.returnPct, signals: strategy.trades.filter((trade) => trade.type === 'buy').length };
  /* const signals = findSignals(data), trades = [];
  let cash = initialCash, position = null, signalCursor = 0;
  for (let i = 0; i < data.length; i += 1) {
    const candle = data[i];
    if (position) {
      const structure = pivots(data, position.stopPeriod === 30 ? 3 : 7);
      structure.filter((p) => p.type === 'low' && p.confirmedIndex > position.entryIndex && p.confirmedIndex <= i).forEach((p) => { position.stop = Math.max(position.stop, p.value); });
      if (candle.low <= position.stop) {
      const exit = position.stop, proceeds = position.shares * exit, profit = proceeds - position.invested;
        cash = proceeds; trades.push({ entryTime: position.entryTime, entry: position.entry, exitTime: candle.time, exit, stop: position.stop, profit, returnPct: profit / initialCash * 100 }); position = null;
      }
    }
    if (!position && signals[signalCursor]?.index === i) {
      const signal = signals[signalCursor]; position = { entryIndex: i, entryTime: candle.time, entry: signal.entry, invested: cash, shares: cash / signal.entry, stop: signal.initialStop, stopPeriod: signal.stopPeriod }; cash = 0; signalCursor += 1;
    }
    if (position && signals[signalCursor]?.index <= i) signalCursor += 1;
  }
  if (position) { const exit = data.at(-1).close, profit = position.shares * exit - position.invested; trades.push({ entryTime: position.entryTime, entry: position.entry, exitTime: data.at(-1).time, exit, stop: position.stop, profit, returnPct: profit / position.invested * 100, forcedExit: true }); cash = position.shares * exit; }
  return { start: data[0]?.time, end: data.at(-1)?.time, trades, final: cash, profit: cash - initialCash, returnPct: (cash / initialCash - 1) * 100, signals: signals.length; */
}

const response = await fetch(`${base}/api/backtest-data?symbols=${Object.keys(symbols).join(',')}&begin=20260101&end=20261117`);
const payload = await response.json();
const results = {};
let total = 0;
for (const [code, name] of Object.entries(symbols)) {
  const data = payload.data[code]?.data || [];
  const result = run(data); results[code] = { name, bars: data.length, ...result }; total += result.final;
}
console.log(JSON.stringify({ range: payload.begin + ' - ' + payload.end, allocation: initialCash, portfolio: { initial: initialCash * 5, final: total, profit: total - initialCash * 5, returnPct: (total / (initialCash * 5) - 1) * 100 }, results }, null, 2));
