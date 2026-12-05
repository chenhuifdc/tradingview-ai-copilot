/**
 * Technical indicators & quantitative pattern primitives for ChartCopilot.
 * Includes EMA, Bollinger Bands, MACD (10,21,9), RSI (14), ATR (14),
 * Swing Pivots, and LuxAlgo-style Support/Resistance + Wick rejection detection.
 */

export function isIntradayInterval(interval = '1d') {
  return /[mh]$/.test(String(interval || '').trim());
}

export function isDailyOrLongerInterval(interval = '1d') {
  return /[dwM]$/.test(String(interval || '1d').trim());
}

export function getPrecision(price) {
  if (!Number.isFinite(price)) return 2;
  const abs = Math.abs(price);
  if (abs >= 100000) return 0;
  if (abs >= 1000) return 2;
  if (abs >= 10) return 2;
  if (abs >= 1) return 3;
  return 4;
}

export function formatPrice(val, precision) {
  if (!Number.isFinite(val)) return '—';
  const p = typeof precision === 'number' ? precision : getPrecision(val);
  return val.toFixed(p);
}

export function formatVolume(vol) {
  if (!Number.isFinite(vol)) return '0';
  if (vol >= 1e12) return (vol / 1e12).toFixed(2) + 'T';
  if (vol >= 1e9) return (vol / 1e9).toFixed(2) + 'B';
  if (vol >= 1e6) return (vol / 1e6).toFixed(2) + 'M';
  if (vol >= 1e3) return (vol / 1e3).toFixed(2) + 'K';
  return Math.round(vol).toString();
}

export function formatTimeLabel(tsSec, interval, full = false, timeZone = 'Asia/Kolkata') {
  const isDailyOrLonger = isDailyOrLongerInterval(interval);
  const effectiveTz = isDailyOrLonger && tsSec % 86400 === 0 ? 'UTC' : (timeZone || 'Asia/Kolkata');

  let Y, M, D, hh, mm;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: effectiveTz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(new Date(tsSec * 1000));
    const map = {};
    for (const p of parts) map[p.type] = p.value;
    Y = Number(map.year);
    M = Number(map.month);
    D = Number(map.day);
    hh = map.hour === '24' ? '00' : (map.hour || '00');
    mm = map.minute || '00';
  } catch {
    const d = new Date(tsSec * 1000);
    Y = d.getUTCFullYear();
    M = d.getUTCMonth() + 1;
    D = d.getUTCDate();
    hh = String(d.getUTCHours()).padStart(2, '0');
    mm = String(d.getUTCMinutes()).padStart(2, '0');
  }

  if (full) {
    if (isDailyOrLonger) {
      return `${Y}-${String(M).padStart(2, '0')}-${String(D).padStart(2, '0')}`;
    }
    return `${Y}-${String(M).padStart(2, '0')}-${String(D).padStart(2, '0')} ${hh}:${mm}`;
  }

  const rawIv = String(interval || '1d');
  if (rawIv.endsWith('m')) {
    return `${M}/${D} ${hh}:${mm}`;
  }
  if (rawIv.endsWith('h')) {
    return `${M}月${D}日 ${hh}:${mm}`;
  }
  if (D <= 4 && M === 1) return `${Y}`;
  return `${M}月${D}日`;
}

export function calcEMA(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  out[period - 1] = ema;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

export function calcBollinger(candles, period = 20, mult = 2) {
  const upper = new Array(candles.length).fill(null);
  const mid = new Array(candles.length).fill(null);
  const lower = new Array(candles.length).fill(null);
  if (candles.length < period) return { upper, mid, lower };

  for (let i = period - 1; i < candles.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += candles[j].close;
    const mean = sum / period;
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = candles[j].close - mean;
      sq += diff * diff;
    }
    const std = Math.sqrt(sq / period);
    mid[i] = mean;
    upper[i] = mean + mult * std;
    lower[i] = mean - mult * std;
  }
  return { upper, mid, lower };
}

export function calcMACD(candles, fast = 10, slow = 21, signalLen = 9) {
  const closes = candles.map((c) => c.close);
  const emaFast = calcEMA(closes, fast);
  const emaSlow = calcEMA(closes, slow);

  const macd = new Array(candles.length).fill(null);
  const validMacd = [];
  const validIndices = [];

  for (let i = 0; i < candles.length; i++) {
    if (emaFast[i] !== null && emaSlow[i] !== null) {
      const val = emaFast[i] - emaSlow[i];
      macd[i] = val;
      validMacd.push(val);
      validIndices.push(i);
    }
  }

  const signalVals = calcEMA(validMacd, signalLen);
  const signal = new Array(candles.length).fill(null);
  const hist = new Array(candles.length).fill(null);

  for (let k = 0; k < validIndices.length; k++) {
    const idx = validIndices[k];
    if (signalVals[k] !== null) {
      signal[idx] = signalVals[k];
      hist[idx] = macd[idx] - signalVals[k];
    }
  }

  return { macd, signal, hist, params: { fast, slow, signalLen } };
}

export function calcRSI(candles, period = 14) {
  const out = new Array(candles.length).fill(null);
  if (candles.length <= period) return out;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    if (diff >= 0) gainSum += diff;
    else lossSum += -diff;
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < candles.length; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export function calcATR(candles, period = 14) {
  const out = new Array(candles.length).fill(null);
  if (candles.length < period + 1) return out;
  const trs = [candles[0].high - candles[0].low];
  for (let i = 1; i < candles.length; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const pc = candles[i - 1].close;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  let sum = 0;
  for (let i = 0; i < period; i++) sum += trs[i];
  let atr = sum / period;
  out[period - 1] = atr;
  for (let i = period; i < candles.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
    out[i] = atr;
  }
  return out;
}

export function detectPivots(candles, left = 5, right = 5) {
  const highs = [];
  const lows = [];
  for (let i = left; i < candles.length - right; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - left; j <= i + right; j++) {
      if (j === i) continue;
      if (candles[j].high >= candles[i].high) isHigh = false;
      if (candles[j].low <= candles[i].low) isLow = false;
      if (!isHigh && !isLow) break;
    }
    if (isHigh) {
      highs.push({ index: i, time: candles[i].time, price: candles[i].high, volume: candles[i].volume });
    }
    if (isLow) {
      lows.push({ index: i, time: candles[i].time, price: candles[i].low, volume: candles[i].volume });
    }
  }
  return { highs, lows };
}

export function calcLuxAlgoSR(candles, left = 8, right = 8) {
  const segments = [];
  const wicks = [];
  if (candles.length < left + right + 5) return { segments, wicks, currentResistance: null, currentSupport: null };

  const { highs, lows } = detectPivots(candles, left, right);

  for (let i = 0; i < highs.length; i++) {
    const startIdx = highs[i].index;
    const endIdx = i < highs.length - 1 ? highs[i + 1].index : candles.length - 1;
    segments.push({
      type: 'resistance',
      price: highs[i].price,
      startIndex: startIdx,
      endIndex: endIdx
    });
  }

  for (let i = 0; i < lows.length; i++) {
    const startIdx = lows[i].index;
    const endIdx = i < lows.length - 1 ? lows[i + 1].index : candles.length - 1;
    segments.push({
      type: 'support',
      price: lows[i].price,
      startIndex: startIdx,
      endIndex: endIdx
    });
  }

  const avgVol = candles.reduce((s, c) => s + c.volume, 0) / Math.max(1, candles.length);
  let lastWickIdx = -12;
  for (let i = 10; i < candles.length - 2; i++) {
    if (i - lastWickIdx < 12) continue;
    const c = candles[i];
    const body = Math.max(Math.abs(c.close - c.open), c.close * 0.002);
    const upperWick = c.high - Math.max(c.open, c.close);
    const lowerWick = Math.min(c.open, c.close) - c.low;
    const range = c.high - c.low;
    if (range <= 0) continue;

    if (upperWick > body * 1.65 && upperWick / range > 0.48 && c.volume > avgVol * 0.85) {
      wicks.push({ index: i, time: c.time, price: c.high, kind: 'bear_wick', label: 'Bear Wick' });
      lastWickIdx = i;
    } else if (lowerWick > body * 1.65 && lowerWick / range > 0.48 && c.volume > avgVol * 0.85) {
      wicks.push({ index: i, time: c.time, price: c.low, kind: 'bull_wick', label: 'Bull Wick' });
      lastWickIdx = i;
    }
  }

  return {
    segments,
    wicks: wicks.slice(-6),
    currentResistance: highs.length ? highs[highs.length - 1].price : null,
    currentSupport: lows.length ? lows[lows.length - 1].price : null
  };
}

export const PRESET_EMA_PERIODS = [5, 10, 20, 30, 50, 60, 120, 200];

export const EMA_COLOR_MAP = {
  5: '#f59e0b',
  10: '#06b6d4',
  20: '#2962ff',
  30: '#ec4899',
  50: '#ff6d00',
  60: '#10b981',
  120: '#8b5cf6',
  200: '#a855f7'
};

const CUSTOM_EMA_COLORS = ['#e11d48', '#0284c7', '#16a34a', '#d97706', '#7c3aed', '#0d9488', '#db2777', '#4f46e5'];

export function getEmaColor(period) {
  const p = Number(period);
  if (EMA_COLOR_MAP[p]) return EMA_COLOR_MAP[p];
  return CUSTOM_EMA_COLORS[Math.abs(p) % CUSTOM_EMA_COLORS.length];
}

export function calcSMA(values, period) {
  const out = new Array(values.length).fill(null);
  if (!Array.isArray(values) || values.length < period || period < 1) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function calcVWAP(candles, interval = '1d') {
  const out = new Array(candles.length).fill(null);
  if (!Array.isArray(candles) || !candles.length) return out;
  const iv = String(interval || '1d');
  const isIntraday = /[mh]$/.test(iv);
  const isDaily = iv.endsWith('d');

  let cumPV = 0;
  let cumVol = 0;
  let prevBucket = '';

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const d = new Date((Number(c.time) || 0) * 1000);
    let bucket = '';
    if (isIntraday) {
      bucket = `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
    } else if (isDaily) {
      bucket = `${d.getUTCFullYear()}-${d.getUTCMonth()}`;
    } else {
      bucket = `${d.getUTCFullYear()}`;
    }
    if (bucket !== prevBucket) {
      cumPV = 0;
      cumVol = 0;
      prevBucket = bucket;
    }
    const tp = (c.high + c.low + c.close) / 3;
    const vol = Math.max(0, Number(c.volume) || 0);
    if (vol > 0) {
      cumPV += tp * vol;
      cumVol += vol;
      out[i] = cumPV / cumVol;
    } else {
      out[i] = cumVol > 0 ? cumPV / cumVol : tp;
    }
  }
  return out;
}

export function calcParabolicSAR(candles, step = 0.02, maxStep = 0.2) {
  const n = candles.length;
  const values = new Array(n).fill(null);
  const trend = new Array(n).fill(0);
  if (n < 3) return { values, trend };

  let isUp = candles[1].close >= candles[0].close;
  let af = step;
  let ep = isUp ? Math.max(candles[0].high, candles[1].high) : Math.min(candles[0].low, candles[1].low);
  let sar = isUp ? Math.min(candles[0].low, candles[1].low) : Math.max(candles[0].high, candles[1].high);

  values[1] = sar;
  trend[1] = isUp ? 1 : -1;

  for (let i = 2; i < n; i++) {
    const prev = candles[i - 1];
    const prev2 = candles[i - 2];
    const cur = candles[i];

    sar = sar + af * (ep - sar);

    if (isUp) {
      sar = Math.min(sar, prev.low, prev2.low);
      if (cur.low < sar) {
        isUp = false;
        sar = ep;
        ep = cur.low;
        af = step;
      } else {
        if (cur.high > ep) {
          ep = cur.high;
          af = Math.min(maxStep, af + step);
        }
      }
    } else {
      sar = Math.max(sar, prev.high, prev2.high);
      if (cur.high > sar) {
        isUp = true;
        sar = ep;
        ep = cur.high;
        af = step;
      } else {
        if (cur.low < ep) {
          ep = cur.low;
          af = Math.min(maxStep, af + step);
        }
      }
    }

    values[i] = sar;
    trend[i] = isUp ? 1 : -1;
  }

  return { values, trend };
}

export function calcSuperTrend(candles, period = 10, mult = 3) {
  const n = candles.length;
  const values = new Array(n).fill(null);
  const up = new Array(n).fill(null);
  const down = new Array(n).fill(null);
  const trend = new Array(n).fill(0);
  if (n < period + 2) return { values, up, down, trend };

  const atr = calcATR(candles, period);
  const finalUpper = new Array(n).fill(null);
  const finalLower = new Array(n).fill(null);

  for (let i = period - 1; i < n; i++) {
    if (atr[i] === null) continue;
    const hl2 = (candles[i].high + candles[i].low) / 2;
    const basicUpper = hl2 + mult * atr[i];
    const basicLower = hl2 - mult * atr[i];

    if (i === period - 1 || finalUpper[i - 1] === null) {
      finalUpper[i] = basicUpper;
      finalLower[i] = basicLower;
      trend[i] = candles[i].close >= hl2 ? 1 : -1;
    } else {
      const prevClose = candles[i - 1].close;
      finalUpper[i] = basicUpper < finalUpper[i - 1] || prevClose > finalUpper[i - 1] ? basicUpper : finalUpper[i - 1];
      finalLower[i] = basicLower > finalLower[i - 1] || prevClose < finalLower[i - 1] ? basicLower : finalLower[i - 1];

      if (trend[i - 1] === -1 && candles[i].close > finalUpper[i - 1]) {
        trend[i] = 1;
      } else if (trend[i - 1] === 1 && candles[i].close < finalLower[i - 1]) {
        trend[i] = -1;
      } else {
        trend[i] = trend[i - 1];
      }
    }

    if (trend[i] === 1) {
      values[i] = finalLower[i];
      up[i] = finalLower[i];
    } else {
      values[i] = finalUpper[i];
      down[i] = finalUpper[i];
    }
  }

  return { values, up, down, trend };
}

export function calcKeltnerChannels(candles, emaPeriod = 20, atrPeriod = 10, mult = 2) {
  const n = candles.length;
  const upper = new Array(n).fill(null);
  const mid = calcEMA(candles.map((c) => c.close), emaPeriod);
  const lower = new Array(n).fill(null);
  const atr = calcATR(candles, atrPeriod);

  for (let i = 0; i < n; i++) {
    if (mid[i] !== null && atr[i] !== null) {
      upper[i] = mid[i] + mult * atr[i];
      lower[i] = mid[i] - mult * atr[i];
    }
  }
  return { upper, mid, lower };
}

export function calcKDJ(candles, period = 9, kSmooth = 3, dSmooth = 3) {
  const n = candles.length;
  const k = new Array(n).fill(null);
  const d = new Array(n).fill(null);
  const j = new Array(n).fill(null);
  if (n < period) return { k, d, j };

  let prevK = 50;
  let prevD = 50;
  const alphaK = 1 / Math.max(1, kSmooth);
  const alphaD = 1 / Math.max(1, dSmooth);

  for (let i = period - 1; i < n; i++) {
    let highest = -Infinity;
    let lowest = Infinity;
    for (let m = i - period + 1; m <= i; m++) {
      if (candles[m].high > highest) highest = candles[m].high;
      if (candles[m].low < lowest) lowest = candles[m].low;
    }
    const denom = highest - lowest;
    const rsv = denom > 0 ? ((candles[i].close - lowest) / denom) * 100 : 50;
    const curK = (1 - alphaK) * prevK + alphaK * rsv;
    const curD = (1 - alphaD) * prevD + alphaD * curK;
    const curJ = 3 * curK - 2 * curD;
    k[i] = curK;
    d[i] = curD;
    j[i] = curJ;
    prevK = curK;
    prevD = curD;
  }

  return { k, d, j };
}

export function calcCCI(candles, period = 20) {
  const n = candles.length;
  const out = new Array(n).fill(null);
  if (n < period) return out;
  const tps = candles.map((c) => (c.high + c.low + c.close) / 3);

  for (let i = period - 1; i < n; i++) {
    let sum = 0;
    for (let m = i - period + 1; m <= i; m++) sum += tps[m];
    const mean = sum / period;
    let devSum = 0;
    for (let m = i - period + 1; m <= i; m++) devSum += Math.abs(tps[m] - mean);
    const md = devSum / period;
    out[i] = md > 0 ? (tps[i] - mean) / (0.015 * md) : 0;
  }
  return out;
}

export function calcOBV(candles) {
  const n = candles.length;
  const out = new Array(n).fill(null);
  if (!n) return out;
  let obv = 0;
  out[0] = 0;
  for (let i = 1; i < n; i++) {
    const vol = Math.max(0, Number(candles[i].volume) || 0);
    if (candles[i].close > candles[i - 1].close) obv += vol;
    else if (candles[i].close < candles[i - 1].close) obv -= vol;
    out[i] = obv;
  }
  return out;
}

export function computeAllIndicators(candles, emaPeriods = [5, 10, 20], interval = '1d', activeFlags = null) {
  const computeAll = !activeFlags || typeof activeFlags !== 'object';
  const need = (key) => computeAll || Boolean(activeFlags[key]);
  const closes = candles.map((c) => c.close);

  const periodSet = new Set(computeAll ? [5, 10, 20, 30, 50, 60, 120, 200] : []);
  if (need('ema') && Array.isArray(emaPeriods)) {
    for (const raw of emaPeriods) {
      const n = parseInt(raw, 10);
      if (Number.isFinite(n) && n >= 2 && n <= 500) periodSet.add(n);
    }
  }
  const emaMap = {};
  if (need('ema')) {
    for (const p of [...periodSet].sort((a, b) => a - b)) {
      emaMap[p] = calcEMA(closes, p);
    }
  }

  const smaMap = need('sma')
    ? {
        5: calcSMA(closes, 5),
        10: calcSMA(closes, 10),
        20: calcSMA(closes, 20),
        50: calcSMA(closes, 50),
        100: calcSMA(closes, 100),
        200: calcSMA(closes, 200)
      }
    : null;

  return {
    emaMap,
    smaMap,
    ema5: emaMap[5] || null,
    ema10: emaMap[10] || null,
    ema20: emaMap[20] || null,
    ema30: emaMap[30] || null,
    ema50: emaMap[50] || null,
    ema60: emaMap[60] || null,
    ema120: emaMap[120] || null,
    ema200: emaMap[200] || null,
    boll: need('boll') ? calcBollinger(candles, 20, 2) : null,
    vwap: need('vwap') ? calcVWAP(candles, interval) : null,
    sar: need('sar') ? calcParabolicSAR(candles, 0.02, 0.2) : null,
    supertrend: need('supertrend') ? calcSuperTrend(candles, 10, 3) : null,
    kc: need('kc') ? calcKeltnerChannels(candles, 20, 10, 2) : null,
    macd: need('macd') ? calcMACD(candles, 10, 21, 9) : null,
    rsi: need('rsi') ? calcRSI(candles, 14) : null,
    kdj: need('kdj') ? calcKDJ(candles, 9, 3, 3) : null,
    atr: need('atr') ? calcATR(candles, 14) : null,
    cci: need('cci') ? calcCCI(candles, 20) : null,
    obv: need('obv') ? calcOBV(candles) : null,
    luxSR: need('luxSR') ? calcLuxAlgoSR(candles, 9, 9) : null
  };
}
