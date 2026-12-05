/**
 * Pure OHLCV resampling and server-side technical summary computations.
 */

import { type Candle, getPricePrecision } from './configAndNormalize.ts';

export function aggregateCandles(candles: Candle[], factor: number): Candle[] {
  if (factor <= 1) return candles;
  const out: Candle[] = [];
  for (let i = 0; i < candles.length; i += factor) {
    const slice = candles.slice(i, i + factor);
    if (!slice.length) continue;
    out.push({
      time: slice[0].time,
      open: slice[0].open,
      high: Math.max(...slice.map((c) => c.high)),
      low: Math.min(...slice.map((c) => c.low)),
      close: slice[slice.length - 1].close,
      volume: slice.reduce((acc, c) => acc + c.volume, 0)
    });
  }
  return out;
}

export function aggregateCandlesByBucket(candles: Candle[], bucketSec: number): Candle[] {
  if (!bucketSec || bucketSec <= 60 || !candles.length) return candles;
  const out: Candle[] = [];
  let currentBucket = -1;
  let acc: Candle | null = null;

  for (const c of candles) {
    const bucket = Math.floor(c.time / bucketSec) * bucketSec;
    if (acc && bucket === currentBucket) {
      acc.high = Math.max(acc.high, c.high);
      acc.low = Math.min(acc.low, c.low);
      acc.close = c.close;
      acc.volume += c.volume;
    } else {
      if (acc) out.push(acc);
      currentBucket = bucket;
      acc = {
        time: bucket,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume
      };
    }
  }
  if (acc) out.push(acc);
  return out;
}

export function aggregateCandlesByMonth(candles: Candle[], monthsPerBar = 1, timeZone = 'UTC'): Candle[] {
  if (!candles.length) return candles;
  const step = Math.max(1, Math.floor(monthsPerBar));
  const out: Candle[] = [];
  let currentKey = '';
  let acc: Candle | null = null;
  let fmt: Intl.DateTimeFormat | null = null;
  try {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'UTC',
      year: 'numeric',
      month: '2-digit'
    });
  } catch {
    fmt = null;
  }

  for (const c of candles) {
    const d = new Date(c.time * 1000);
    let year = d.getUTCFullYear();
    let month = d.getUTCMonth() + 1;
    if (fmt) {
      const parts = fmt.formatToParts(d);
      for (const p of parts) {
        if (p.type === 'year') year = Number(p.value) || year;
        else if (p.type === 'month') month = Number(p.value) || month;
      }
    }
    const bucketMonthIndex = Math.floor((month - 1) / step) * step;
    const key = `${year}-${String(bucketMonthIndex + 1).padStart(2, '0')}`;
    const bucketTs = Math.floor(Date.UTC(year, bucketMonthIndex, 1) / 1000);
    if (acc && key === currentKey) {
      acc.high = Math.max(acc.high, c.high);
      acc.low = Math.min(acc.low, c.low);
      acc.close = c.close;
      acc.volume += c.volume;
    } else {
      if (acc) out.push(acc);
      currentKey = key;
      acc = {
        time: bucketTs,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume
      };
    }
  }
  if (acc) out.push(acc);
  return out;
}

export function seededRandom(seedStr: string) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return function next() {
    h += 0x6d2b79f5;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function calcSimpleEmaLast(closes: number[], period: number): number | null {
  if (!Array.isArray(closes) || closes.length < period) return null;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += closes[i];
  let ema = sum / period;
  for (let i = period; i < closes.length; i++) {
    ema = closes[i] * k + ema * (1 - k);
  }
  return ema;
}

export function calcSimpleSmaLast(closes: number[], period: number): number | null {
  if (!Array.isArray(closes) || closes.length < period) return null;
  let sum = 0;
  for (let i = closes.length - period; i < closes.length; i++) sum += closes[i];
  return sum / period;
}

export function calcRsiLast(closes: number[], period = 14): number | null {
  if (!Array.isArray(closes) || closes.length <= period) return null;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += -diff;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }
  return avgLoss === 0 ? 100 : Number((100 - 100 / (1 + avgGain / avgLoss)).toFixed(2));
}

export function calcAtrLast(candles: Candle[], period = 14): number | null {
  if (!Array.isArray(candles) || candles.length < period + 1) return null;
  const trs: number[] = [candles[0].high - candles[0].low];
  for (let i = 1; i < candles.length; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const pc = candles[i - 1].close;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  let sum = 0;
  for (let i = 0; i < period; i++) sum += trs[i];
  let atr = sum / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  return atr;
}

export function calcMacdLast(closes: number[], fast = 12, slow = 26, signalLen = 9) {
  if (!Array.isArray(closes) || closes.length < slow + signalLen) return null;
  const calcEmaArr = (vals: number[], p: number) => {
    const out: (number | null)[] = new Array(vals.length).fill(null);
    const k = 2 / (p + 1);
    let s = 0;
    for (let i = 0; i < p; i++) s += vals[i];
    let e = s / p;
    out[p - 1] = e;
    for (let i = p; i < vals.length; i++) {
      e = vals[i] * k + e * (1 - k);
      out[i] = e;
    }
    return out;
  };
  const ef = calcEmaArr(closes, fast);
  const es = calcEmaArr(closes, slow);
  const macdVals: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (ef[i] !== null && es[i] !== null) macdVals.push((ef[i] as number) - (es[i] as number));
  }
  if (macdVals.length < signalLen) return null;
  const sigArr = calcEmaArr(macdVals, signalLen);
  const dif = macdVals[macdVals.length - 1];
  const dea = sigArr[sigArr.length - 1];
  if (dea === null) return null;
  const hist = dif - dea;
  return {
    dif: Number(dif.toFixed(4)),
    dea: Number(dea.toFixed(4)),
    hist: Number(hist.toFixed(4)),
    bias: hist > 0 ? 'bullish' : hist < 0 ? 'bearish' : 'neutral'
  };
}

export function calcAnnualizedVolatility(closes: number[], period = 20): number | null {
  if (!Array.isArray(closes) || closes.length < period + 1) return null;
  const returns: number[] = [];
  for (let i = closes.length - period; i < closes.length; i++) {
    if (closes[i - 1] > 0 && closes[i] > 0) {
      returns.push(Math.log(closes[i] / closes[i - 1]));
    }
  }
  if (returns.length < 5) return null;
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const variance = returns.reduce((acc, r) => acc + (r - mean) ** 2, 0) / (returns.length - 1);
  return Number((Math.sqrt(variance * 252) * 100).toFixed(2));
}

export function calcPeriodReturns(candles: Candle[]) {
  if (!candles.length) return { d5: null, m1: null, m3: null, ytd: null, y1: null };
  const last = candles[candles.length - 1];
  const pctFrom = (idx: number) => {
    if (idx < 0 || idx >= candles.length - 1) return null;
    const base = candles[idx].close;
    if (!base) return null;
    return Number((((last.close - base) / base) * 100).toFixed(2));
  };

  const curYear = new Date(last.time * 1000).getUTCFullYear();
  let ytdIdx = -1;
  for (let i = candles.length - 1; i >= 0; i--) {
    if (new Date(candles[i].time * 1000).getUTCFullYear() < curYear) {
      ytdIdx = i;
      break;
    }
  }
  if (ytdIdx === -1 && candles.length > 1) {
    ytdIdx = 0;
  }

  return {
    d5: pctFrom(candles.length - 6),
    m1: pctFrom(candles.length - 22),
    m3: pctFrom(candles.length - 64),
    ytd: ytdIdx >= 0 ? pctFrom(ytdIdx) : null,
    y1: pctFrom(candles.length - 253)
  };
}

export function computeDailySupplyDemandZones(candles: Candle[]) {
  if (!Array.isArray(candles) || candles.length < 25) {
    return { supports: [], resistances: [] };
  }
  const recent = candles.slice(-140);
  const lastClose = recent[recent.length - 1].close;
  const highs: number[] = [];
  const lows: number[] = [];
  for (let i = 4; i < recent.length - 4; i++) {
    let isH = true;
    let isL = true;
    for (let j = i - 4; j <= i + 4; j++) {
      if (j === i) continue;
      if (recent[j].high > recent[i].high) isH = false;
      if (recent[j].low < recent[i].low) isL = false;
    }
    if (isH) highs.push(recent[i].high);
    if (isL) lows.push(recent[i].low);
  }
  const cluster = (vals: number[]) => {
    const out: { price: number; count: number }[] = [];
    for (const v of vals) {
      const hit = out.find((c) => Math.abs(c.price - v) / Math.max(v, 1e-6) <= 0.025);
      if (hit) {
        hit.count += 1;
        hit.price = (hit.price * (hit.count - 1) + v) / hit.count;
      } else {
        out.push({ price: v, count: 1 });
      }
    }
    return out;
  };
  const supports = cluster(lows)
    .filter((c) => c.price <= lastClose * 1.005)
    .sort((a, b) => b.price - a.price)
    .slice(0, 3)
    .map((c) => Number(c.price.toFixed(getPricePrecision(c.price))));
  const resistances = cluster(highs)
    .filter((c) => c.price >= lastClose * 0.995)
    .sort((a, b) => a.price - b.price)
    .slice(0, 3)
    .map((c) => Number(c.price.toFixed(getPricePrecision(c.price))));
  return { supports, resistances };
}
