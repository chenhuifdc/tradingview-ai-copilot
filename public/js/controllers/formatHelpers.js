/**
 * Shared display & formatting helpers for ChartCopilot UI controllers.
 */

export function getCurrencyPrefix(currency, market) {
  const c = String(currency || '').toUpperCase();
  if (c === 'INR' || market === 'in') return '₹';
  if (c === 'KRW' || market === 'kr') return '₩';
  if (c === 'HKD' || market === 'hk') return 'HK$';
  if (c === 'CNY' || market === 'cn') return '¥';
  if (c === 'JPY') return '¥';
  if (c === 'EUR') return '€';
  if (c === 'GBP') return '£';
  if (c === 'USD') return '$';
  return '';
}

export function formatCompactMoney(val, prefix = '') {
  if (!Number.isFinite(val) || val === 0) return '--';
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 1e12) return `${sign}${prefix}${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${sign}${prefix}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${prefix}${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}${prefix}${(abs / 1e3).toFixed(2)}K`;
  return `${sign}${prefix}${abs.toFixed(2)}`;
}

export function formatSignedPct(val) {
  if (!Number.isFinite(val)) return '--';
  return `${val >= 0 ? '+' : ''}${val.toFixed(2)}%`;
}

export function formatChineseNoteTime(ts) {
  if (!ts) return '';
  try {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return '';
  }
}

export function getSymbolAvatarMeta(dispSym = '') {
  const avatarColors = ['#2962ff', '#089981', '#e65100', '#7e57c2', '#00897b', '#c62828'];
  const clean = String(dispSym || '');
  let hash = 0;
  for (let i = 0; i < clean.length; i++) hash = (hash * 31 + clean.charCodeAt(i)) >>> 0;
  return {
    bg: avatarColors[hash % avatarColors.length],
    text: (clean.replace(/[^A-Za-z0-9]/g, '').slice(0, 2) || '?').toUpperCase()
  };
}

export function toLocalDatetimeValue(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export const ALERT_COND_LABELS = {
  crossing: '穿过',
  crossing_up: '上穿',
  crossing_down: '下穿',
  greater: '大于',
  less: '小于'
};
