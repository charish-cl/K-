import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const readerScript = fileURLToPath(new URL('./scripts/read_quantdb.py', import.meta.url));
const root = fileURLToPath(new URL('.', import.meta.url));

function normalizeSymbol(symbol) {
  return symbol.trim().toUpperCase().replace(/^(SH|SZ|BJ)/, '');
}

export function readLocalDaily(symbol, days = 730) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.PYTHON || 'python', [readerScript, normalizeSymbol(symbol), String(days), process.env.QUANTDB_ROOT || join(root, 'data', 'quantdb', '.repo')], { windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(stderr.trim() || `本地数据读取失败（退出码 ${code}）`));
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error(stderr.trim() || '本地数据返回格式异常')); }
    });
  });
}

export function aggregateWeekly(data) {
  const weeks = new Map();
  data.forEach((row) => {
    const date = new Date(row.time * 1000);
    const day = date.getUTCDay() || 7;
    const monday = new Date(date);
    monday.setUTCDate(date.getUTCDate() - day + 1);
    const key = monday.toISOString().slice(0, 10);
    const current = weeks.get(key);
    if (!current) weeks.set(key, { ...row, time: Math.floor(monday.getTime() / 1000) });
    else { current.high = Math.max(current.high, row.high); current.low = Math.min(current.low, row.low); current.close = row.close; current.volume += row.volume; current.amount += row.amount; }
  });
  return [...weeks.values()].sort((a, b) => a.time - b.time);
}
