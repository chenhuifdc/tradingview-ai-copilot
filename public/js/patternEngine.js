// ============================================================================
// Deterministic Rule Engine for Technical Structure & Pattern Recognition (M2 / M2.1 / M2.2)
// Pure JavaScript (Zero dependencies, runs identically in Node.js & Browser)
// ============================================================================

import { calcATR, calcMACD } from './indicators.js';
import { normalizeAndSortCandles } from './lwcAdapter.js';
import {
  computeRedZigZagSwings,
  extendZigZagLiveTail,
  ZIGZAG_SENSITIVITY_PRESETS,
  resolveZigZagPreset
} from './zigzagCore.js';

export { computeRedZigZagSwings, extendZigZagLiveTail, ZIGZAG_SENSITIVITY_PRESETS, resolveZigZagPreset };

/**
 * Centralized configuration for the deterministic pattern rule engine.
 * Tuned on real NSE daily data fixtures across 5 sectors:
 * RELIANCE.NS (Energy), TCS.NS (IT), HDFCBANK.NS (Banking), SUNPHARMA.NS (Pharma), ITC.NS (FMCG).
 */
export const PATTERN_ENGINE_CONFIG = {
  tickSize: {
    defaultNse: 0.05
  },
  zigzag: {
    leftBars: 4,
    rightBars: 4,
    minSwingPct: 0.024,
    atrMultiplier: 1.25
  },
  supportResistance: {
    tolerancePct: 0.013,
    maxBandPct: 0.018,
    weeklyWeight: 2.0,
    dailyWeight: 1.0,
    minDistinctTouches: 2,
    minTouchSeparationBars: 4,
    minSpanBars: 5,
    activeWindowBars: 240
  },
  trendline: {
    minBarDistance: 10,
    maxBarDistance: 240,
    activeWindowBars: 260,
    minTouches: 2,
    touchAtrMult: 0.28,
    touchTolerancePct: 0.004,
    // ATR-multiple tolerance for candle body/close violations between startIndex and latest bar.
    violationAtrMult: 0.20,
    postBreakAtrMult: 0.28,
    maxAllowedViolationsInTolerance: 2
  },
  boxRange: {
    minBars: 12,
    maxBars: 65,
    minRangePct: 0.018,
    maxRangePct: 0.11,
    touchZonePct: 0.20,
    minDistinctTouchesPerSide: 3,
    minTouchGapBars: 3
  },
  divergence: {
    minBarDistance: 4,
    maxBarDistance: 80
  },
  scoring: {
    // Smooth non-saturating calibration parameters (theoretical ceiling < 1.0 to avoid clamping ties)
    supportResistance: {
      touchScale: 3.2,
      distanceAtrDecay: 10.0,
      recencyHalfFraction: 0.45,
      weightDistance: 0.32,
      weightTouches: 0.34,
      weightConfluence: 0.12,
      weightRecency: 0.14,
      weightQuality: 0.06
    },
    trendline: {
      touchScale: 1.65,
      distanceAtrDecay: 6.0,
      weightTouches: 0.32,
      weightSpan: 0.22,
      weightRecency: 0.22,
      weightProximity: 0.20,
      maxViolationPenalty: 0.18
    },
    boxRange: {
      touchScale: 8.0,
      durationScale: 30.0,
      weightTouches: 0.30,
      weightTightness: 0.24,
      weightRecency: 0.22,
      weightDuration: 0.12,
      weightClean: 0.08
    },
    divergence: {
      priceMoveScale: 0.05,
      macdRatioScale: 0.55,
      weightPrice: 0.34,
      weightMacd: 0.30,
      weightRecency: 0.24,
      weightSpan: 0.08
    },
    pattern: {
      distanceAtrDecay: 6.0
    }
  },
  // Strict geometric minimum score thresholds per candidate family (high-confidence only).
  // Candidates below threshold are dropped rather than padded up to maxCandidates.
  minScores: {
    supportResistance: 0.44,
    trendline: 0.56,
    channel: 0.76,
    boxRange: 0.78,
    divergence: 0.48,
    pattern: 0.78
  },
  resultCache: {
    maxEntries: 24
  },
  maxCandidates: {
    supports: 4,
    resistances: 4,
    trendlines: 4,
    channels: 2,
    boxRanges: 2,
    divergences: 4,
    patterns: 4
  }
};

// Official Indian NSE Exchange Holidays (2025–2027) for future trendline/channel ray projection
const NSE_HOLIDAYS = new Set([
  // 2025
  '2025-02-26', '2025-03-14', '2025-03-31', '2025-04-10', '2025-04-14', '2025-04-18',
  '2025-05-01', '2025-08-15', '2025-08-27', '2025-10-02', '2025-10-21', '2025-10-22',
  '2025-11-05', '2025-12-25',
  // 2026
  '2026-01-26', '2026-03-03', '2026-03-20', '2026-03-26', '2026-03-31', '2026-04-03',
  '2026-04-14', '2026-05-01', '2026-05-28', '2026-06-26', '2026-09-14', '2026-10-02',
  '2026-10-20', '2026-11-08', '2026-11-10', '2026-11-24', '2026-12-25',
  // 2027
  '2027-01-26', '2027-03-22', '2027-03-26', '2027-04-14', '2027-05-01', '2027-08-15',
  '2027-10-02', '2027-10-29', '2027-12-25'
]);

/**
 * Project a future timestamp by `tradingDays` skipping weekends and Indian NSE holidays.
 */
export function projectNseTradingDayTimestamp(baseTimeSec, tradingDays = 8) {
  const base = Number(baseTimeSec);
  if (!Number.isFinite(base)) return baseTimeSec;
  const d = new Date(base * 1000);
  let remaining = Math.max(0, Math.round(tradingDays));
  while (remaining > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    const iso = d.toISOString().slice(0, 10);
    if (NSE_HOLIDAYS.has(iso)) continue;
    remaining--;
  }
  return Math.floor(d.getTime() / 1000);
}

/**
 * Detect Indian market data quality anomalies:
 * - Circuit-limit lock bars (2%, 5%, 10%, 20% bands with flat intraday range)
 * - Unadjusted > ±40% single-day jumps (split/bonus adjustment anomalies)
 */
export function detectIndiaMarketAnomalies(candles) {
  if (!Array.isArray(candles) || candles.length < 5) {
    return {
      circuitHits: 0,
      consecutiveCircuitMax: 0,
      circuitPenalty: 0,
      splitAnomaly: false,
      jumpEvents: []
    };
  }
  const bands = [0.02, 0.05, 0.10, 0.20];
  let circuitHits = 0;
  let curConsec = 0;
  let consecutiveCircuitMax = 0;
  const jumpEvents = [];
  const startScan = Math.max(1, candles.length - 90);

  for (let i = startScan; i < candles.length; i++) {
    const prev = candles[i - 1];
    const cur = candles[i];
    if (!prev || !cur || !(prev.close > 0)) continue;
    const ret = (cur.close - prev.close) / prev.close;
    const absRet = Math.abs(ret);
    const rangePct = (cur.high - cur.low) / Math.max(1e-9, cur.close);

    // Check unexplained > ±40% single-day jump
    if (absRet >= 0.40) {
      jumpEvents.push({
        index: i,
        time: cur.time,
        pctChange: Number((ret * 100).toFixed(2))
      });
    }

    // Circuit limit lock: tiny intraday range + move hugging standard Indian 2/5/10/20% band
    const hitsBand = bands.some((b) => Math.abs(absRet - b) <= 0.0045);
    const isLocked = rangePct <= 0.005 && (hitsBand || absRet >= 0.019);
    if (isLocked) {
      circuitHits++;
      curConsec++;
      if (curConsec > consecutiveCircuitMax) consecutiveCircuitMax = curConsec;
    } else {
      curConsec = 0;
    }
  }

  let circuitPenalty = 0;
  if (consecutiveCircuitMax >= 3 || circuitHits >= 8) {
    circuitPenalty = 0.22;
  } else if (consecutiveCircuitMax >= 2 || circuitHits >= 4) {
    circuitPenalty = 0.12;
  }

  return {
    circuitHits,
    consecutiveCircuitMax,
    circuitPenalty,
    splitAnomaly: jumpEvents.length > 0,
    jumpEvents
  };
}

/**
 * Clamp and round a normalized score to [0, 1] with 4 decimal places.
 */
export function clampScore(rawScore) {
  if (!Number.isFinite(rawScore)) return 0;
  return Number(Math.min(1, Math.max(0, rawScore)).toFixed(4));
}

/**
 * Stable deterministic sort for any candidate list:
 * Primary: score descending
 * Secondary: most recent end index descending
 * Tertiary: deterministic id lexicographical ascending
 */
export function sortCandidatesDeterministically(candidates) {
  return [...candidates].sort((a, b) => {
    const scoreDiff = (b.score ?? 0) - (a.score ?? 0);
    if (Math.abs(scoreDiff) > 1e-9) return scoreDiff;
    const endA = a.endIndex ?? a.lastTouchIndex ?? a.anchorIndex ?? 0;
    const endB = b.endIndex ?? b.lastTouchIndex ?? b.anchorIndex ?? 0;
    if (endB !== endA) return endB - endA;
    return String(a.id || '').localeCompare(String(b.id || ''));
  });
}

/**
 * Round price to market tick size (NSE default: ₹0.05 for stocks >= ₹10, ₹0.01 below).
 */
export function roundToTick(price, tickSize = PATTERN_ENGINE_CONFIG.tickSize.defaultNse) {
  if (!Number.isFinite(price)) return 0;
  const effTick = tickSize || (Math.abs(price) < 10 ? 0.01 : PATTERN_ENGINE_CONFIG.tickSize.defaultNse);
  const inv = Math.round(1 / effTick);
  if (inv > 0 && Math.abs(1 / inv - effTick) < 1e-9) {
    return Number((Math.round(price * inv) / inv).toFixed(4));
  }
  return Number((Math.round(price / effTick) * effTick).toFixed(4));
}

/**
 * Pre-normalize input candles using the exact same normalizeAndSortCandles pipeline
 * as the chart renderer so all indices and timestamps are 100% consistent.
 */
export function ensureNormalizedCandles(candles, options = {}) {
  if (!Array.isArray(candles) || candles.length === 0) return [];
  if (options._alreadyNormalized === true) return candles;
  return normalizeAndSortCandles(candles, {
    interval: options.interval || '1d',
    timeZone: options.timeZone || 'Asia/Kolkata'
  });
}

function getLatestAtrValue(atrSeries, fallbackPrice) {
  if (Array.isArray(atrSeries)) {
    for (let i = atrSeries.length - 1; i >= 0; i--) {
      if (Number.isFinite(atrSeries[i]) && atrSeries[i] > 0) {
        return atrSeries[i];
      }
    }
  }
  return Math.max(1e-6, (fallbackPrice || 100) * 0.015);
}

/**
 * Exact in-place Quickselect on a Float64Array slice [0, len) to find the k-th smallest element
 * in O(len) average time with zero heap allocations.
 */
function selectKthInPlace(buf, len, k) {
  let left = 0;
  let right = len - 1;
  while (left < right) {
    const mid = (left + right) >> 1;
    const pivot = buf[mid];
    let i = left;
    let j = right;
    while (i <= j) {
      while (buf[i] < pivot) i++;
      while (buf[j] > pivot) j--;
      if (i <= j) {
        const tmp = buf[i];
        buf[i] = buf[j];
        buf[j] = tmp;
        i++;
        j--;
      }
    }
    if (j < k) left = i;
    if (k < i) right = j;
  }
  return buf[k];
}

const tzDateFormatterCache = new Map();
function getTzDateFormatter(timeZone) {
  const tz = timeZone || 'Asia/Kolkata';
  if (!tzDateFormatterCache.has(tz)) {
    tzDateFormatterCache.set(
      tz,
      new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      })
    );
  }
  return tzDateFormatterCache.get(tz);
}

/**
 * Compute the exchange-timezone calendar date ('YYYY-MM-DD') and Monday week key ('YYYY-MM-DD')
 * for a candle timestamp.
 */
export function getExchangeWeekKey(timeInput, timeZone = 'Asia/Kolkata') {
  const ms = typeof timeInput === 'number'
    ? (timeInput < 1e11 ? timeInput * 1000 : timeInput)
    : Date.parse(String(timeInput));
  if (!Number.isFinite(ms)) return { localDate: '1970-01-01', weekKey: '1969-12-29', dayOfWeek: 0 };

  const formatter = getTzDateFormatter(timeZone);
  const parts = formatter.formatToParts(new Date(ms));
  let year = '1970';
  let month = '01';
  let day = '01';
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  const localDate = `${year}-${month}-${day}`;
  const utcMidnight = Date.UTC(Number(year), Number(month) - 1, Number(day));
  // Monday = 0, Tuesday = 1, ..., Friday = 4, Saturday = 5, Sunday = 6
  const dayOfWeek = (new Date(utcMidnight).getUTCDay() + 6) % 7;
  const mondayMs = utcMidnight - dayOfWeek * 86400000;
  const weekKey = new Date(mondayMs).toISOString().slice(0, 10);
  return { localDate, weekKey, dayOfWeek };
}

/**
 * 1. ZigZag / Fractal Swing High & Swing Low Detector
 * Delegates to the dedicated Core Red ZigZag algorithm module (`zigzagCore.js`),
 * enforcing 3-stage single-candle noise filtering and strict high/low alternation.
 * Every returned swing point includes { index, time, price, polarity, amplitudePct, legBars }.
 */
export function detectZigZagSwings(rawCandles, options = {}) {
  const candles = ensureNormalizedCandles(rawCandles, options);
  if (candles.length < 5) return [];

  const hasExplicitSensitivity = typeof options.zigzagSensitivity === 'string' || typeof options.sensitivity === 'string';
  const sensitivity = options.zigzagSensitivity || options.sensitivity || 'standard';

  return computeRedZigZagSwings(candles, {
    sensitivity,
    // Preserve explicit custom overrides (e.g. unit tests) when no preset sensitivity is forced
    leftBars: options.leftBars ?? (hasExplicitSensitivity ? undefined : PATTERN_ENGINE_CONFIG.zigzag.leftBars),
    rightBars: options.rightBars ?? (hasExplicitSensitivity ? undefined : PATTERN_ENGINE_CONFIG.zigzag.rightBars),
    minSwingPct: options.minSwingPct ?? (hasExplicitSensitivity ? undefined : PATTERN_ENGINE_CONFIG.zigzag.minSwingPct),
    atrMultiplier: options.atrMultiplier ?? (hasExplicitSensitivity ? undefined : PATTERN_ENGINE_CONFIG.zigzag.atrMultiplier),
    minLegBars: options.minLegBars,
    spikeAtrRatio: options.spikeAtrRatio,
    skipUnclosedLastBar: options.skipUnclosedLastBar === true,
    _atrSeries: options._atrSeries
  });
}

/**
 * Aggregate daily candles into exchange-timezone (IST Monday–Friday) weekly candles
 * for multi-timeframe (Daily + Weekly) confluence analysis.
 */
export function aggregateDailyToWeeklyCandles(dailyCandles, options = {}) {
  if (!Array.isArray(dailyCandles) || dailyCandles.length === 0) return [];
  const timeZone = options.timeZone || 'Asia/Kolkata';

  const indexed = dailyCandles
    .map((c, idx) => {
      const ms = typeof c.time === 'number'
        ? (c.time < 1e11 ? c.time * 1000 : c.time)
        : Date.parse(String(c.time));
      return { candle: c, originalIndex: idx, ms };
    })
    .filter((item) =>
      Number.isFinite(item.ms) &&
      Number.isFinite(Number(item.candle.open)) &&
      Number.isFinite(Number(item.candle.high)) &&
      Number.isFinite(Number(item.candle.low)) &&
      Number.isFinite(Number(item.candle.close))
    )
    .sort((a, b) => a.ms - b.ms);

  const weeksMap = new Map();
  for (let i = 0; i < indexed.length; i++) {
    const { candle } = indexed[i];
    const { localDate, weekKey } = getExchangeWeekKey(candle.time, timeZone);
    if (!weeksMap.has(weekKey)) {
      weeksMap.set(weekKey, []);
    }
    weeksMap.get(weekKey).push({
      candle,
      dailyIndex: i,
      localDate
    });
  }

  const weekly = [];
  for (const [weekKey, entries] of weeksMap.entries()) {
    let high = -Infinity;
    let low = Infinity;
    let highDailyIndex = entries[0].dailyIndex;
    let lowDailyIndex = entries[0].dailyIndex;
    let volume = 0;

    for (const entry of entries) {
      const c = entry.candle;
      if (c.high > high) {
        high = c.high;
        highDailyIndex = entry.dailyIndex;
      }
      if (c.low < low) {
        low = c.low;
        lowDailyIndex = entry.dailyIndex;
      }
      volume += Number(c.volume) || 0;
    }

    const first = entries[0];
    const last = entries[entries.length - 1];
    weekly.push({
      weekKey,
      time: first.candle.time,
      startLocalDate: first.localDate,
      endLocalDate: last.localDate,
      barCount: entries.length,
      startDailyIndex: first.dailyIndex,
      endDailyIndex: last.dailyIndex,
      highDailyIndex,
      lowDailyIndex,
      highTime: indexed[highDailyIndex].candle.time,
      lowTime: indexed[lowDailyIndex].candle.time,
      open: first.candle.open,
      high,
      low,
      close: last.candle.close,
      volume
    });
  }
  return weekly;
}

/**
 * 2. Multi-Timeframe Support & Resistance Clustering (Daily + Weekly Resonance)
 * Recalibrated non-saturating score in (0, 0.98) combining:
 * - ATR-normalized distance from current price (closer levels rank higher)
 * - Smooth asymptotic touch count (never hard-clamps to 1.0)
 * - Daily + Weekly confluence
 * - Exponential recency decay
 * - Average touch volume/quality weight
 * Strictly partitions supports (price <= currentPrice) and resistances (price > currentPrice).
 */
export function detectSupportResistanceClusters(rawCandles, options = {}) {
  const candles = ensureNormalizedCandles(rawCandles, options);
  if (candles.length < 10) {
    return { supports: [], resistances: [], allClusters: [] };
  }

  const tolerancePct = options.tolerancePct ?? PATTERN_ENGINE_CONFIG.supportResistance.tolerancePct;
  const maxSupports = options.maxLevels ?? PATTERN_ENGINE_CONFIG.maxCandidates.supports;
  const maxResistances = options.maxLevels ?? PATTERN_ENGINE_CONFIG.maxCandidates.resistances;
  const minScore = options.minScore ?? PATTERN_ENGINE_CONFIG.minScores.supportResistance;
  const tickSize = options.tickSize ?? PATTERN_ENGINE_CONFIG.tickSize.defaultNse;
  const timeZone = options.timeZone || 'Asia/Kolkata';
  const lastIdx = candles.length - 1;
  const currentPrice = candles[lastIdx].close;
  const atrSeries = options._atrSeries || calcATR(candles, 14);
  const latestAtr = getLatestAtrValue(atrSeries, currentPrice);
  const scCfg = PATTERN_ENGINE_CONFIG.scoring.supportResistance;

  const interval = String(options.interval || '1d').trim();
  const dailySwings = options.swings || detectZigZagSwings(candles, { ...options, _alreadyNormalized: true, _atrSeries: atrSeries });
  const isDailyInterval = interval === '1d';
  const weeklyCandles = isDailyInterval ? aggregateDailyToWeeklyCandles(candles, { timeZone }) : [];
  const weeklySwings = isDailyInterval
    ? detectZigZagSwings(weeklyCandles, {
        leftBars: 1,
        rightBars: 1,
        minSwingPct: 0.02,
        _alreadyNormalized: true
      })
    : [];

  const avgVolume = candles.reduce((s, c) => s + (Number(c.volume) || 0), 0) / candles.length || 1;

  const points = [];
  for (const s of dailySwings) {
    const vol = Number(candles[s.index]?.volume) || avgVolume;
    const volWeight = Math.min(2.0, Math.max(0.6, vol / avgVolume));
    const recencyWeight = 0.7 + 0.6 * (s.index / Math.max(1, lastIdx));
    points.push({
      price: s.price,
      index: s.index,
      time: candles[s.index].time,
      polarity: s.polarity,
      source: 'daily',
      weight: PATTERN_ENGINE_CONFIG.supportResistance.dailyWeight * volWeight * recencyWeight
    });
  }

  for (const ws of weeklySwings) {
    const wkBar = weeklyCandles[ws.index];
    const mappedDailyIndex = ws.polarity === 'high'
      ? (wkBar?.highDailyIndex ?? wkBar?.endDailyIndex ?? 0)
      : (wkBar?.lowDailyIndex ?? wkBar?.endDailyIndex ?? 0);
    const safeDailyIndex = Math.min(lastIdx, Math.max(0, mappedDailyIndex));
    points.push({
      price: ws.price,
      index: safeDailyIndex,
      time: candles[safeDailyIndex].time,
      polarity: ws.polarity,
      source: 'weekly',
      weight: PATTERN_ENGINE_CONFIG.supportResistance.weeklyWeight
    });
  }

  // Strict polarity-separated clustering with anti-chaining band cap:
  // - Resistance lines ONLY connect >= 2 distinct swing highs
  // - Support lines ONLY connect >= 2 distinct swing lows
  const minDistinctTouches = options.minDistinctTouches ?? PATTERN_ENGINE_CONFIG.supportResistance.minDistinctTouches ?? 2;
  const minTouchSep = options.minTouchSeparationBars ?? PATTERN_ENGINE_CONFIG.supportResistance.minTouchSeparationBars ?? 4;
  const minSpanBars = options.minSpanBars ?? PATTERN_ENGINE_CONFIG.supportResistance.minSpanBars ?? 5;
  const activeWindowBars = options.activeWindowBars ?? PATTERN_ENGINE_CONFIG.supportResistance.activeWindowBars ?? 240;
  const maxBandPct = options.maxBandPct ?? PATTERN_ENGINE_CONFIG.supportResistance.maxBandPct ?? 0.018;
  // Cap recency decay scale to ~110 bars so recent actionable shelves always outrank 3-year-old levels
  const recencyScaleBars = Math.min(110, Math.max(22, candles.length * 0.35));

  function buildPolarityClusters(polarityPoints, expectedRole) {
    const sorted = [...polarityPoints].sort((a, b) => a.price - b.price);
    const rawClusters = [];

    for (const pt of sorted) {
      const lastCluster = rawClusters[rawClusters.length - 1];
      const canMerge = lastCluster && (() => {
        const refMean = Math.max(1e-9, lastCluster.meanPrice);
        const distPct = Math.abs(pt.price - lastCluster.meanPrice) / refMean;
        if (distPct > tolerancePct) return false;
        // Anti-chaining guard: prevent gradual drift into overly wide 2.5-3.5% zones
        const nextMin = Math.min(lastCluster.minPrice, pt.price);
        const nextMax = Math.max(lastCluster.maxPrice, pt.price);
        const nextBandPct = (nextMax - nextMin) / refMean;
        const atrBandCap = Math.max(maxBandPct, (latestAtr * 1.15) / refMean);
        return nextBandPct <= Math.min(maxBandPct * 1.25, atrBandCap);
      })();

      if (canMerge) {
        lastCluster.points.push(pt);
        lastCluster.minPrice = Math.min(lastCluster.minPrice, pt.price);
        lastCluster.maxPrice = Math.max(lastCluster.maxPrice, pt.price);
        const totalW = lastCluster.points.reduce((s, p) => s + p.weight, 0);
        lastCluster.meanPrice = lastCluster.points.reduce((s, p) => s + p.price * p.weight, 0) / totalW;
      } else {
        rawClusters.push({
          meanPrice: pt.price,
          minPrice: pt.price,
          maxPrice: pt.price,
          points: [pt]
        });
      }
    }

    const results = [];
    for (const c of rawClusters) {
      // Collapse points within `minTouchSep` bars (e.g. daily + weekly on the exact same swing peak) into 1 distinct touch
      const byIndex = [...c.points].sort(
        (a, b) => a.index - b.index || (b.source === 'weekly' ? 1 : 0) - (a.source === 'weekly' ? 1 : 0)
      );
      const distinctGroups = [];
      for (const p of byIndex) {
        const prevGrp = distinctGroups[distinctGroups.length - 1];
        if (prevGrp && p.index - prevGrp.rep.index < minTouchSep) {
          prevGrp.members.push(p);
          // Keep the true extremum representative for this bar neighborhood
          if (
            (expectedRole === 'resistance' && p.price > prevGrp.rep.price) ||
            (expectedRole === 'support' && p.price < prevGrp.rep.price) ||
            (p.price === prevGrp.rep.price && p.weight > prevGrp.rep.weight)
          ) {
            prevGrp.rep = p;
          }
          if (p.source === 'weekly') prevGrp.hasWeekly = true;
          if (p.source === 'daily') prevGrp.hasDaily = true;
        } else {
          distinctGroups.push({
            rep: p,
            members: [p],
            hasDaily: p.source === 'daily',
            hasWeekly: p.source === 'weekly'
          });
        }
      }

      // Hard authenticity rule: NEVER draw a horizontal line from a single isolated high/low
      if (distinctGroups.length < minDistinctTouches) continue;

      const distinctPts = distinctGroups.map((g) => {
        const ageBars = lastIdx - g.rep.index;
        const recencyBoost = ageBars <= activeWindowBars ? 1.45 : Math.max(0.45, Math.exp(-ageBars / 220));
        return {
          ...g.rep,
          hasWeekly: g.hasWeekly,
          hasDaily: g.hasDaily,
          isRecent: ageBars <= activeWindowBars,
          groupWeight: g.members.reduce((s, m) => s + m.weight, 0) * recencyBoost
        };
      });

      const firstPt = distinctPts[0];
      const lastPt = distinctPts[distinctPts.length - 1];
      if (lastPt.index - firstPt.index < minSpanBars) continue;

      // Prefer snapping the exact horizontal line price to the recency-weighted cluster center
      // (using recent active-window touches when >= 2 recent touches exist so old 4-year outliers don't pull the line)
      const recentPts = distinctPts.filter((p) => p.isRecent);
      const snapPool = recentPts.length >= 2 ? recentPts : distinctPts;
      const snapTotalWeight = snapPool.reduce((s, p) => s + p.groupWeight, 0);
      const weightedMean = snapPool.reduce((s, p) => s + p.price * p.groupWeight, 0) / Math.max(1e-9, snapTotalWeight);

      let bestAnchorPt = snapPool[0];
      let bestDist = Math.abs(bestAnchorPt.price - weightedMean);
      for (let k = 1; k < snapPool.length; k++) {
        const d = Math.abs(snapPool[k].price - weightedMean);
        if (d < bestDist || (Math.abs(d - bestDist) < 1e-9 && snapPool[k].index > bestAnchorPt.index)) {
          bestAnchorPt = snapPool[k];
          bestDist = d;
        }
      }
      const snappedPrice = bestAnchorPt.price;

      // Enforce strict side partitioning relative to current price
      if (expectedRole === 'support' && snappedPrice > currentPrice) continue;
      if (expectedRole === 'resistance' && snappedPrice <= currentPrice) continue;

      const prices = snapPool.map((p) => p.price);
      const bandLow = Math.min(...prices);
      const bandHigh = Math.max(...prices);
      const bandWidthPct = (bandHigh - bandLow) / Math.max(1e-9, snappedPrice);

      const dailyTouches = distinctGroups.filter((g) => g.hasDaily).length;
      const weeklyTouches = distinctGroups.filter((g) => g.hasWeekly).length;
      const hasConfluence = dailyTouches > 0 && weeklyTouches > 0;
      const distinctTouchCount = distinctPts.length;
      const recentTouchCount = recentPts.length;
      const totalWeight = distinctPts.reduce((s, p) => s + p.groupWeight, 0);

      // Smooth non-saturating precision score rewarding proximity, multi-touch density, tight alignment, & active recency
      const distanceAtr = Math.abs(currentPrice - snappedPrice) / Math.max(1e-9, latestAtr);
      const distanceSub = Math.exp(-distanceAtr / scCfg.distanceAtrDecay);
      const touchSub = 1 - Math.exp(-distinctTouchCount / scCfg.touchScale);
      const confluenceSub = hasConfluence ? 1.0 : (weeklyTouches > 0 ? 0.55 : 0.0);
      const recencySub = Math.exp(-(lastIdx - lastPt.index) / recencyScaleBars);
      const tightnessSub = Math.exp(-bandWidthPct / 0.0085);
      const avgTouchWeight = totalWeight / Math.max(1, distinctTouchCount);
      const qualitySub = 0.55 * tightnessSub + 0.45 * (1 - Math.exp(-avgTouchWeight / 1.5));

      // Strong active-window precision bonus when >= 2 touches occurred in the recent trading year;
      // mild staleness penalty when zero touches occurred in the recent active window
      const recentActivityAdj = recentTouchCount >= 2
        ? 0.07
        : (recentTouchCount === 1 ? 0.015 : (candles.length > activeWindowBars ? -0.10 : 0));

      const rawScore =
        scCfg.weightDistance * distanceSub +
        scCfg.weightTouches * touchSub +
        scCfg.weightConfluence * confluenceSub +
        scCfg.weightRecency * recencySub +
        scCfg.weightQuality * qualitySub +
        recentActivityAdj;
      const score = clampScore(rawScore);

      const priceAnchor = {
        index: bestAnchorPt.index,
        time: candles[bestAnchorPt.index].time,
        price: snappedPrice,
        polarity: bestAnchorPt.polarity,
        source: bestAnchorPt.source
      };
      const startAnchor = {
        index: firstPt.index,
        time: candles[firstPt.index].time,
        price: firstPt.price,
        polarity: firstPt.polarity
      };
      const endAnchor = {
        index: lastPt.index,
        time: candles[lastPt.index].time,
        price: lastPt.price,
        polarity: lastPt.polarity
      };
      const anchors = distinctPts.map((p) => ({
        index: p.index,
        time: candles[p.index].time,
        price: p.price,
        source: p.source,
        polarity: p.polarity
      }));

      const id = `sr_${expectedRole}_${snappedPrice.toFixed(2)}_${startAnchor.index}_${startAnchor.time}_${endAnchor.index}_${endAnchor.time}`;

      results.push({
        id,
        type: 'support_resistance',
        role: expectedRole,
        price: snappedPrice,
        bandLow,
        bandHigh,
        distanceAtr: Number(distanceAtr.toFixed(3)),
        touches: distinctTouchCount,
        recentTouches: recentTouchCount,
        dailyTouches,
        weeklyTouches,
        confluence: hasConfluence,
        score,
        rawWeightScore: Number((totalWeight * (hasConfluence ? 1.35 : 1.0)).toFixed(3)),
        firstTouchIndex: startAnchor.index,
        firstTouchTime: startAnchor.time,
        lastTouchIndex: endAnchor.index,
        lastTouchTime: endAnchor.time,
        startIndex: startAnchor.index,
        startTime: startAnchor.time,
        endIndex: endAnchor.index,
        endTime: endAnchor.time,
        priceAnchor,
        startAnchor,
        endAnchor,
        anchors
      });
    }
    return results;
  }

  // Enforce clean vertical tier spacing so two near-identical S/R lines never overlap visually
  function selectSeparatedLevels(sortedList, maxCount) {
    const minPriceGap = Math.max(latestAtr * 0.85, currentPrice * 0.015);
    const picked = [];
    for (const cand of sortedList) {
      if (picked.length >= maxCount) break;
      const tooClose = picked.some((p) => Math.abs(p.price - cand.price) < minPriceGap);
      if (tooClose) continue;
      picked.push(cand);
    }
    return picked;
  }

  const highPoints = points.filter((p) => p.polarity === 'high');
  const lowPoints = points.filter((p) => p.polarity === 'low');
  const scoredResistances = buildPolarityClusters(highPoints, 'resistance');
  const scoredSupports = buildPolarityClusters(lowPoints, 'support');
  const allSorted = sortCandidatesDeterministically([...scoredResistances, ...scoredSupports]);

  const supports = selectSeparatedLevels(
    sortCandidatesDeterministically(scoredSupports).filter((c) => c.price <= currentPrice && c.score >= minScore),
    maxSupports
  );

  const resistances = selectSeparatedLevels(
    sortCandidatesDeterministically(scoredResistances).filter((c) => c.price > currentPrice && c.score >= minScore),
    maxResistances
  );

  return {
    supports,
    resistances,
    allClusters: allSorted
  };
}

/**
 * 3. Precision Active Trendline Detector (M2.1 / M2.2)
 * - Focuses on the active structural window (~260 recent bars) so 4-year-old zombie lines never drown out live trends
 * - Validates candle body/close envelope BOTH between anchors AND after p2 up to the latest bar (zero broken trendlines)
 * - Collects all distinct wick-hugging touch anchors across [p1..lastIdx] and scores tangency precision
 * - Deduplicates overlapping same-role trendlines via NMS so each direction keeps the sharpest primary trendline
 */
export function detectTrendlines(rawCandles, swingsInput, options = {}) {
  const candles = ensureNormalizedCandles(rawCandles, options);
  if (candles.length < 10) return [];
  const atrSeries = options._atrSeries || calcATR(candles, 14);
  const swings = Array.isArray(swingsInput)
    ? swingsInput
    : detectZigZagSwings(candles, { ...options, _alreadyNormalized: true, _atrSeries: atrSeries });
  if (swings.length < 2) return [];

  const minBarDistance = options.minBarDistance ?? PATTERN_ENGINE_CONFIG.trendline.minBarDistance;
  const maxBarDistance = options.maxBarDistance ?? PATTERN_ENGINE_CONFIG.trendline.maxBarDistance ?? 240;
  const activeWindowBars = options.activeWindowBars ?? PATTERN_ENGINE_CONFIG.trendline.activeWindowBars ?? 260;
  const minTouches = options.minTouches ?? PATTERN_ENGINE_CONFIG.trendline.minTouches;
  const maxLines = options.maxLines ?? PATTERN_ENGINE_CONFIG.maxCandidates.trendlines;
  const minScore = options.minScore ?? PATTERN_ENGINE_CONFIG.minScores.trendline;
  const tickSize = options.tickSize ?? PATTERN_ENGINE_CONFIG.tickSize.defaultNse;
  const touchAtrMult = options.touchAtrMult ?? PATTERN_ENGINE_CONFIG.trendline.touchAtrMult;
  const touchTolerancePct = options.touchTolerancePct ?? PATTERN_ENGINE_CONFIG.trendline.touchTolerancePct;
  const violationAtrMult = options.violationAtrMult ?? PATTERN_ENGINE_CONFIG.trendline.violationAtrMult;
  const postBreakAtrMult = options.postBreakAtrMult ?? PATTERN_ENGINE_CONFIG.trendline.postBreakAtrMult ?? 0.28;
  const maxAllowedViolations =
    options.maxAllowedViolationsInTolerance ?? PATTERN_ENGINE_CONFIG.trendline.maxAllowedViolationsInTolerance;

  const lastIdx = candles.length - 1;
  const windowStartIdx = Math.max(0, lastIdx - activeWindowBars);
  const currentPrice = candles[lastIdx].close;
  const latestAtr = getLatestAtrValue(atrSeries, currentPrice);
  const fallbackAtr = (currentPrice || 100) * 0.015;
  const scCfg = PATTERN_ENGINE_CONFIG.scoring.trendline;
  // Fixed trading-window calibration scales (independent of multi-year history length)
  const spanScale = Math.min(55, Math.max(12, candles.length * 0.28));
  const recencyScale = Math.min(45, Math.max(16, candles.length * 0.32));
  const maxStaleTrendBars = Math.min(80, Math.max(35, Math.floor(candles.length * 0.35)));

  const activeSwings = swings.filter((s) => !s.isProvisional && s.index >= windowStartIdx);
  const lows = activeSwings.filter((s) => s.polarity === 'low');
  const highs = activeSwings.filter((s) => s.polarity === 'high');
  const candidates = [];

  function evaluatePairs(points, role) {
    for (let a = 0; a < points.length - 1; a++) {
      for (let b = a + 1; b < points.length; b++) {
        const p1 = points[a];
        const p2 = points[b];
        const dx = p2.index - p1.index;
        if (dx < minBarDistance || dx > maxBarDistance) continue;
        if (lastIdx - p2.index > maxStaleTrendBars) continue;

        const slope = (p2.price - p1.price) / dx;
        if (role === 'support' && slope <= 0) continue;
        if (role === 'resistance' && slope >= 0) continue;

        // Reject near-horizontal lines (horizontal S/R handles flat levels) and absurdly steep spikes
        const priceMoveAbs = Math.abs(p2.price - p1.price);
        const priceMovePct = priceMoveAbs / Math.max(1e-9, p1.price);
        if (priceMovePct < 0.02 || priceMoveAbs < latestAtr * 1.05) continue;
        if (Math.abs(slope) > latestAtr * 0.95) continue;

        // 1) Strict candle-body & close envelope check BETWEEN p1 and p2 (zero body cut-through)
        let closingViolations = 0;
        let maxViolationPrice = 0;
        let maxViolationAtrRatio = 0;
        let exceededTolerance = false;

        for (let idx = p1.index + 1; idx < p2.index; idx++) {
          const linePrice = p1.price + slope * (idx - p1.index);
          const bar = candles[idx];
          const barAtr = atrSeries[idx] || atrSeries[p2.index] || fallbackAtr;
          const noiseFloor = Math.min(barAtr * 0.08, linePrice * 0.0015);
          const maxAllowedDist = Math.max(barAtr * violationAtrMult, linePrice * 0.003);

          if (role === 'support') {
            const bodyFloor = Math.min(bar.open, bar.close);
            if (bodyFloor < linePrice - noiseFloor) {
              const violationDist = linePrice - bodyFloor;
              const atrRatio = violationDist / Math.max(1e-9, barAtr);
              closingViolations++;
              if (violationDist > maxViolationPrice) maxViolationPrice = violationDist;
              if (atrRatio > maxViolationAtrRatio) maxViolationAtrRatio = atrRatio;
              if (violationDist > maxAllowedDist + 1e-9 || closingViolations > maxAllowedViolations) {
                exceededTolerance = true;
                break;
              }
            }
          } else {
            const bodyCeil = Math.max(bar.open, bar.close);
            if (bodyCeil > linePrice + noiseFloor) {
              const violationDist = bodyCeil - linePrice;
              const atrRatio = violationDist / Math.max(1e-9, barAtr);
              closingViolations++;
              if (violationDist > maxViolationPrice) maxViolationPrice = violationDist;
              if (atrRatio > maxViolationAtrRatio) maxViolationAtrRatio = atrRatio;
              if (violationDist > maxAllowedDist + 1e-9 || closingViolations > maxAllowedViolations) {
                exceededTolerance = true;
                break;
              }
            }
          }
        }
        if (exceededTolerance) continue;

        // 2) Post-anchor validity check AFTER p2 up to lastIdx — eliminate broken zombie trendlines!
        // Allow at most 1 brief graze or a fresh breakout in the last <= 2 bars.
        let postBreaks = 0;
        let historicalDeepBreak = false;
        for (let idx = p2.index + 1; idx <= lastIdx; idx++) {
          const linePrice = p1.price + slope * (idx - p1.index);
          const closePrice = candles[idx].close;
          const barAtr = atrSeries[idx] || latestAtr || fallbackAtr;
          const breakDist = role === 'support' ? (linePrice - closePrice) : (closePrice - linePrice);
          if (breakDist > barAtr * postBreakAtrMult) {
            postBreaks++;
            const isBrandNewBar = idx >= lastIdx - 1;
            if (!isBrandNewBar && breakDist > barAtr * 0.85) {
              historicalDeepBreak = true;
              break;
            }
            if (postBreaks > 2) {
              historicalDeepBreak = true;
              break;
            }
          }
        }
        if (historicalDeepBreak) continue;

        // 3) Collect ALL distinct swing touches across [p1.index .. lastIdx] (not just up to p2!)
        const touchedPoints = [];
        let touchErrAtrSum = 0;
        for (const pt of points) {
          if (pt.index < p1.index || pt.index > lastIdx) continue;
          const linePrice = p1.price + slope * (pt.index - p1.index);
          const localAtr = atrSeries[pt.index] || fallbackAtr;
          const tol = Math.max(localAtr * touchAtrMult, linePrice * touchTolerancePct);
          const err = Math.abs(pt.price - linePrice);
          if (err <= tol) {
            const prevT = touchedPoints[touchedPoints.length - 1];
            if (prevT && pt.index - prevT.index < 5) continue;
            touchedPoints.push({
              index: pt.index,
              time: candles[pt.index].time,
              price: pt.price,
              linePrice: roundToTick(linePrice, tickSize),
              polarity: pt.polarity
            });
            touchErrAtrSum += err / Math.max(1e-9, localAtr);
          }
        }
        if (touchedPoints.length < minTouches) continue;

        // Extend anchor span if a 3rd+ later touch sits cleanly on the exact same line after p2
        const finalTouch = touchedPoints[touchedPoints.length - 1];
        const effectiveEndPt = finalTouch.index > p2.index ? finalTouch : p2;
        const effectiveDx = effectiveEndPt.index - p1.index;

        const projectedCurrentPrice = p1.price + slope * (lastIdx - p1.index);
        if (!Number.isFinite(projectedCurrentPrice) || projectedCurrentPrice <= 0) continue;
        const distanceAtr = Math.abs(currentPrice - projectedCurrentPrice) / Math.max(1e-9, latestAtr);
        if (distanceAtr > 3.8) continue;

        const startAnchor = {
          index: p1.index,
          time: candles[p1.index].time,
          price: p1.price,
          polarity: p1.polarity
        };
        const endAnchor = {
          index: effectiveEndPt.index,
          time: candles[effectiveEndPt.index].time,
          price: effectiveEndPt.price,
          polarity: effectiveEndPt.polarity
        };

        // Precision trendline score: multi-touch density + span + recency + proximity + tangency accuracy - penalties
        const touchSub = 1 - Math.exp(-(touchedPoints.length - 1) / scCfg.touchScale);
        const spanSub = 1 - Math.exp(-effectiveDx / spanScale);
        const recencySub = Math.exp(-(lastIdx - endAnchor.index) / recencyScale);
        const proximitySub = Math.exp(-distanceAtr / scCfg.distanceAtrDecay);
        const avgTouchErrAtr = touchErrAtrSum / Math.max(1, touchedPoints.length);
        const tangencyBonus = touchedPoints.length >= 3 ? Math.max(0, 0.08 * Math.exp(-avgTouchErrAtr / 0.14)) : 0;
        const violationPenalty = (closingViolations > 0
          ? Math.min(scCfg.maxViolationPenalty, 0.05 * closingViolations + 0.12 * maxViolationAtrRatio)
          : 0) + (postBreaks > 0 ? 0.04 * postBreaks : 0);

        const score = clampScore(
          scCfg.weightTouches * touchSub +
          scCfg.weightSpan * spanSub +
          scCfg.weightRecency * recencySub +
          scCfg.weightProximity * proximitySub +
          tangencyBonus -
          violationPenalty
        );

        const id = `tl_${role}_${startAnchor.index}_${startAnchor.time}_${endAnchor.index}_${endAnchor.time}`;

        candidates.push({
          id,
          type: 'trendline',
          role,
          startIndex: startAnchor.index,
          startTime: startAnchor.time,
          startPrice: startAnchor.price,
          endIndex: endAnchor.index,
          endTime: endAnchor.time,
          endPrice: endAnchor.price,
          startAnchor,
          endAnchor,
          anchors: touchedPoints.length >= 2 ? touchedPoints : [startAnchor, endAnchor],
          touchAnchors: touchedPoints,
          slope: Number(slope.toFixed(6)),
          touches: touchedPoints.length,
          spanBars: effectiveDx,
          projectedCurrentPrice: roundToTick(projectedCurrentPrice, tickSize),
          distanceAtr: Number(distanceAtr.toFixed(3)),
          closingViolations,
          postBreaks,
          maxViolationPrice: roundToTick(maxViolationPrice, tickSize),
          maxViolationAtrRatio: Number(maxViolationAtrRatio.toFixed(4)),
          withinTolerance: true,
          violationAtrMult,
          score
        });
      }
    }
  }

  evaluatePairs(lows, 'support');
  evaluatePairs(highs, 'resistance');

  // Non-Maximum Suppression (NMS): keep distinct high-precision lines, never duplicate near-identical rays
  const sorted = sortCandidatesDeterministically(candidates).filter((c) => c.score >= minScore);
  const deduped = [];
  for (const cand of sorted) {
    if (deduped.length >= maxLines) break;
    const isDuplicate = deduped.some((existing) => {
      if (existing.role !== cand.role) return false;
      const projGapAtr = Math.abs(existing.projectedCurrentPrice - cand.projectedCurrentPrice) / Math.max(1e-9, latestAtr);
      const endClose = Math.abs(existing.endIndex - cand.endIndex) <= 12;
      const startClose = Math.abs(existing.startIndex - cand.startIndex) <= 16;
      return (endClose && projGapAtr < 1.1) || (startClose && endClose) || projGapAtr < 0.65;
    });
    if (isDuplicate) continue;
    deduped.push(cand);
  }

  return deduped;
}

/**
 * 4. Consolidation Box (Range) Detector
 * Optimized via pre-extracted Float64Arrays + reusable scratch buffers + O(len) Quickselect
 * (profile-driven fix: eliminates ~28,000 per-window array allocations & sorts on 1500 bars).
 */
export function detectBoxRanges(rawCandles, options = {}) {
  const candles = ensureNormalizedCandles(rawCandles, options);
  const minBars = options.minBars ?? PATTERN_ENGINE_CONFIG.boxRange.minBars;
  const maxBars = options.maxBars ?? PATTERN_ENGINE_CONFIG.boxRange.maxBars;
  const minRangePct = options.minRangePct ?? PATTERN_ENGINE_CONFIG.boxRange.minRangePct;
  const maxRangePct = options.maxRangePct ?? PATTERN_ENGINE_CONFIG.boxRange.maxRangePct;
  const tickSize = options.tickSize ?? PATTERN_ENGINE_CONFIG.tickSize.defaultNse;
  const maxBoxes = options.maxBoxes ?? PATTERN_ENGINE_CONFIG.maxCandidates.boxRanges;
  const minScore = options.minScore ?? PATTERN_ENGINE_CONFIG.minScores.boxRange;

  const n = candles.length;
  if (n < minBars) return [];

  const effMaxLen = Math.min(maxBars, n);
  const highsArr = new Float64Array(n);
  const lowsArr = new Float64Array(n);
  const closesArr = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    highsArr[i] = candles[i].high;
    lowsArr[i] = candles[i].low;
    closesArr[i] = candles[i].close;
  }

  const tmpHighs = new Float64Array(effMaxLen);
  const tmpLows = new Float64Array(effMaxLen);

  const boxes = [];
  const step = Math.max(2, Math.floor(minBars / 3));
  const lastIdx = n - 1;
  const recencyScale = Math.max(20, n * 0.40);
  const scCfg = PATTERN_ENGINE_CONFIG.scoring.boxRange;

  const minDistinctSideTouches = PATTERN_ENGINE_CONFIG.boxRange.minDistinctTouchesPerSide ?? 3;
  const minTouchGapBars = PATTERN_ENGINE_CONFIG.boxRange.minTouchGapBars ?? 3;

  for (let len = minBars; len <= effMaxLen; len += step) {
    const kUpper = Math.floor(len * 0.9);
    const kLower = Math.floor(len * 0.1);
    const maxOutside = Math.max(1, Math.floor(len * 0.05));

    const maxStaleBoxBars = Math.min(18, Math.max(10, Math.floor(n * 0.12)));
    for (let start = n - len; start >= 0; start -= step) {
      const end = start + len - 1;
      if (lastIdx - end > maxStaleBoxBars) break;

      for (let k = 0; k < len; k++) {
        tmpHighs[k] = highsArr[start + k];
        tmpLows[k] = lowsArr[start + k];
      }

      const upper = selectKthInPlace(tmpHighs, len, kUpper);
      const lower = selectKthInPlace(tmpLows, len, kLower);
      const mid = (upper + lower) * 0.5;
      const heightPct = (upper - lower) / Math.max(1e-9, mid);

      if (heightPct < minRangePct || heightPct > maxRangePct) continue;

      const touchBand = (upper - lower) * PATTERN_ENGINE_CONFIG.boxRange.touchZonePct;
      const upperThresh = upper - touchBand;
      const lowerThresh = lower + touchBand;
      const closeMax = upper + touchBand * 0.65;
      const closeMin = lower - touchBand * 0.65;

      let upperTouches = 0;
      let lowerTouches = 0;
      let lastUpperCountedIdx = -999;
      let lastLowerCountedIdx = -999;
      let firstUpperTouchIndex = -1;
      let firstLowerTouchIndex = -1;
      let upperTouchIndex = start;
      let lowerTouchIndex = start;
      let bestUpperIdx = start;
      let bestUpperDist = Infinity;
      let bestLowerIdx = start;
      let bestLowerDist = Infinity;
      let outsideCloses = 0;

      for (let idx = start; idx <= end; idx++) {
        if (highsArr[idx] >= upperThresh) {
          if (firstUpperTouchIndex === -1) firstUpperTouchIndex = idx;
          if (idx - lastUpperCountedIdx >= minTouchGapBars) {
            upperTouches++;
            lastUpperCountedIdx = idx;
          }
          upperTouchIndex = idx;
          const dUp = Math.abs(highsArr[idx] - upper);
          if (dUp <= bestUpperDist) {
            bestUpperDist = dUp;
            bestUpperIdx = idx;
          }
        }
        if (lowsArr[idx] <= lowerThresh) {
          if (firstLowerTouchIndex === -1) firstLowerTouchIndex = idx;
          if (idx - lastLowerCountedIdx >= minTouchGapBars) {
            lowerTouches++;
            lastLowerCountedIdx = idx;
          }
          lowerTouchIndex = idx;
          const dLo = Math.abs(lowsArr[idx] - lower);
          if (dLo <= bestLowerDist) {
            bestLowerDist = dLo;
            bestLowerIdx = idx;
          }
        }
        const cl = closesArr[idx];
        if (cl > closeMax || cl < closeMin) {
          outsideCloses++;
          if (outsideCloses > maxOutside) break;
        }
      }

      const hasHorizontalOscillation =
        firstUpperTouchIndex !== -1 &&
        firstLowerTouchIndex !== -1 &&
        firstUpperTouchIndex < lowerTouchIndex &&
        firstLowerTouchIndex < upperTouchIndex;

      if (
        upperTouches >= minDistinctSideTouches &&
        lowerTouches >= minDistinctSideTouches &&
        outsideCloses <= maxOutside &&
        hasHorizontalOscillation
      ) {
        const snappedUpper = highsArr[bestUpperIdx];
        const snappedLower = lowsArr[bestLowerIdx];
        if (snappedUpper <= snappedLower) continue;

        const startAnchor = {
          index: start,
          time: candles[start].time,
          price: candles[start].low,
          polarity: 'low'
        };
        const endAnchor = {
          index: end,
          time: candles[end].time,
          price: candles[end].high,
          polarity: 'high'
        };
        const upperAnchor = {
          index: bestUpperIdx,
          time: candles[bestUpperIdx].time,
          price: snappedUpper,
          polarity: 'high'
        };
        const lowerAnchor = {
          index: bestLowerIdx,
          time: candles[bestLowerIdx].time,
          price: snappedLower,
          polarity: 'low'
        };

        // Smooth non-saturating box score (theoretical max = 0.96)
        const touchSub = 1 - Math.exp(-(upperTouches + lowerTouches) / scCfg.touchScale);
        const tightnessSub = Math.max(0, 1 - heightPct / maxRangePct);
        const recencySub = Math.exp(-(lastIdx - end) / recencyScale);
        const durationSub = 1 - Math.exp(-len / scCfg.durationScale);
        const cleanSub = Math.max(0, 1 - outsideCloses / Math.max(1, len * 0.12));
        const score = clampScore(
          scCfg.weightTouches * touchSub +
          scCfg.weightTightness * tightnessSub +
          scCfg.weightRecency * recencySub +
          scCfg.weightDuration * durationSub +
          scCfg.weightClean * cleanSub
        );
        const id = `box_${start}_${candles[start].time}_${end}_${candles[end].time}`;

        boxes.push({
          id,
          type: 'box_range',
          startIndex: start,
          endIndex: end,
          startTime: candles[start].time,
          endTime: candles[end].time,
          startAnchor,
          endAnchor,
          upperAnchor,
          lowerAnchor,
          anchors: [upperAnchor, lowerAnchor],
          upperBound: snappedUpper,
          lowerBound: snappedLower,
          midPrice: roundToTick((snappedUpper + snappedLower) * 0.5, tickSize),
          heightPct: Number((heightPct * 100).toFixed(2)),
          upperTouches,
          lowerTouches,
          barCount: len,
          score
        });
      }
    }
  }

  // Filter below-threshold boxes before deduplicating overlapping ranges
  const sorted = sortCandidatesDeterministically(boxes).filter((b) => b.score >= minScore);
  const selected = [];
  for (const box of sorted) {
    const overlaps = selected.some(
      (b) => Math.max(b.startIndex, box.startIndex) <= Math.min(b.endIndex, box.endIndex)
    );
    if (!overlaps) {
      selected.push(box);
      if (selected.length >= maxBoxes) break;
    }
  }
  return sortCandidatesDeterministically(selected);
}

/**
 * 5. MACD Divergence Detector (Regular Bullish & Bearish Divergences)
 */
export function detectMacdDivergences(rawCandles, swingsInput, options = {}) {
  const candles = ensureNormalizedCandles(rawCandles, options);
  if (candles.length < 30) return [];

  const swings = Array.isArray(swingsInput)
    ? swingsInput
    : detectZigZagSwings(candles, { ...options, _alreadyNormalized: true });
  const { macd, hist } = calcMACD(candles, 10, 21, 9);
  const histogram = hist || [];
  const minBarDistance = options.minBarDistance ?? PATTERN_ENGINE_CONFIG.divergence.minBarDistance;
  const maxBarDistance = options.maxBarDistance ?? PATTERN_ENGINE_CONFIG.divergence.maxBarDistance;
  const tickSize = options.tickSize ?? PATTERN_ENGINE_CONFIG.tickSize.defaultNse;
  const maxDivergences = options.maxDivergences ?? PATTERN_ENGINE_CONFIG.maxCandidates.divergences;
  const minScore = options.minScore ?? PATTERN_ENGINE_CONFIG.minScores.divergence;

  const lastIdx = candles.length - 1;
  const recencyScale = Math.max(20, candles.length * 0.35);
  const scCfg = PATTERN_ENGINE_CONFIG.scoring.divergence;

  const lows = swings.filter((s) => s.polarity === 'low');
  const highs = swings.filter((s) => s.polarity === 'high');
  const divergences = [];

  // Bullish divergences on swing lows
  for (let i = 0; i < lows.length - 1; i++) {
    const p1 = lows[i];
    const p2 = lows[i + 1];
    const dist = p2.index - p1.index;
    if (dist < minBarDistance || dist > maxBarDistance) continue;

    const m1 = macd[p1.index];
    const m2 = macd[p2.index];
    const h1 = histogram[p1.index];
    const h2 = histogram[p2.index];
    if (m1 == null || m2 == null) continue;

    const priceLowerLow = p2.price < p1.price * 0.998;
    const macdHigherLow = m2 > m1 || (h1 != null && h2 != null && h2 > h1 && m2 >= m1 * 0.98);

    if (priceLowerLow && macdHigherLow) {
      const startAnchor = {
        index: p1.index,
        time: candles[p1.index].time,
        price: p1.price,
        macd: Number(m1.toFixed(4)),
        polarity: 'low'
      };
      const endAnchor = {
        index: p2.index,
        time: candles[p2.index].time,
        price: p2.price,
        macd: Number(m2.toFixed(4)),
        polarity: 'low'
      };
      const priceDropPct = (p1.price - p2.price) / Math.max(1e-9, p1.price);
      const macdRise = Math.abs(m2 - m1) / Math.max(1e-4, Math.abs(m1));
      const priceSub = 1 - Math.exp(-priceDropPct / scCfg.priceMoveScale);
      const macdSub = 1 - Math.exp(-macdRise / scCfg.macdRatioScale);
      const recencySub = Math.exp(-(lastIdx - p2.index) / recencyScale);
      const spanSub = Math.exp(-Math.abs(dist - 20) / 35);
      const score = clampScore(
        scCfg.weightPrice * priceSub +
        scCfg.weightMacd * macdSub +
        scCfg.weightRecency * recencySub +
        scCfg.weightSpan * spanSub
      );
      const id = `div_bullish_${startAnchor.index}_${startAnchor.time}_${endAnchor.index}_${endAnchor.time}`;

      divergences.push({
        id,
        type: 'macd_divergence',
        bias: 'bullish',
        label: 'MACD 底背离 (Bullish Divergence)',
        startIndex: startAnchor.index,
        startTime: startAnchor.time,
        endIndex: endAnchor.index,
        endTime: endAnchor.time,
        anchorIndex: endAnchor.index,
        anchorTime: endAnchor.time,
        anchorPrice: endAnchor.price,
        startAnchor,
        endAnchor,
        anchors: [startAnchor, endAnchor],
        score
      });
    }
  }

  // Bearish divergences on swing highs
  for (let i = 0; i < highs.length - 1; i++) {
    const p1 = highs[i];
    const p2 = highs[i + 1];
    const dist = p2.index - p1.index;
    if (dist < minBarDistance || dist > maxBarDistance) continue;

    const m1 = macd[p1.index];
    const m2 = macd[p2.index];
    const h1 = histogram[p1.index];
    const h2 = histogram[p2.index];
    if (m1 == null || m2 == null) continue;

    const priceHigherHigh = p2.price > p1.price * 1.002;
    const macdLowerHigh = m2 < m1 || (h1 != null && h2 != null && h2 < h1 && m2 <= m1 * 1.02);

    if (priceHigherHigh && macdLowerHigh) {
      const startAnchor = {
        index: p1.index,
        time: candles[p1.index].time,
        price: p1.price,
        macd: Number(m1.toFixed(4)),
        polarity: 'high'
      };
      const endAnchor = {
        index: p2.index,
        time: candles[p2.index].time,
        price: p2.price,
        macd: Number(m2.toFixed(4)),
        polarity: 'high'
      };
      const priceRisePct = (p2.price - p1.price) / Math.max(1e-9, p1.price);
      const macdDrop = Math.abs(m1 - m2) / Math.max(1e-4, Math.abs(m1));
      const priceSub = 1 - Math.exp(-priceRisePct / scCfg.priceMoveScale);
      const macdSub = 1 - Math.exp(-macdDrop / scCfg.macdRatioScale);
      const recencySub = Math.exp(-(lastIdx - p2.index) / recencyScale);
      const spanSub = Math.exp(-Math.abs(dist - 20) / 35);
      const score = clampScore(
        scCfg.weightPrice * priceSub +
        scCfg.weightMacd * macdSub +
        scCfg.weightRecency * recencySub +
        scCfg.weightSpan * spanSub
      );
      const id = `div_bearish_${startAnchor.index}_${startAnchor.time}_${endAnchor.index}_${endAnchor.time}`;

      divergences.push({
        id,
        type: 'macd_divergence',
        bias: 'bearish',
        label: 'MACD 顶背离 (Bearish Divergence)',
        startIndex: startAnchor.index,
        startTime: startAnchor.time,
        endIndex: endAnchor.index,
        endTime: endAnchor.time,
        anchorIndex: endAnchor.index,
        anchorTime: endAnchor.time,
        anchorPrice: endAnchor.price,
        startAnchor,
        endAnchor,
        anchors: [startAnchor, endAnchor],
        score
      });
    }
  }

  return sortCandidatesDeterministically(divergences)
    .filter((c) => c.score >= minScore)
    .slice(0, maxDivergences);
}

/**
 * 6. Classic Geometric Chart Pattern Detector
 */
export function detectChartPatterns(rawCandles, swingsInput, options = {}) {
  const candles = ensureNormalizedCandles(rawCandles, options);
  if (candles.length < 15) return [];

  const atrSeries = options._atrSeries || calcATR(candles, 14);
  const swings = Array.isArray(swingsInput)
    ? swingsInput
    : detectZigZagSwings(candles, { ...options, _alreadyNormalized: true, _atrSeries: atrSeries });
  if (swings.length < 3) return [];

  const tolerancePct = options.tolerancePct ?? 0.018;
  const tickSize = options.tickSize ?? PATTERN_ENGINE_CONFIG.tickSize.defaultNse;
  const maxPatterns = options.maxPatterns ?? PATTERN_ENGINE_CONFIG.maxCandidates.patterns;
  const minScore = options.minScore ?? PATTERN_ENGINE_CONFIG.minScores.pattern;
  const lastIdx = candles.length - 1;
  const currentPrice = candles[lastIdx].close;
  const latestAtr = getLatestAtrValue(atrSeries, currentPrice);
  const recencyScale = Math.max(20, candles.length * 0.40);
  const maxStalePatternBars = Math.max(24, Math.floor(candles.length * 0.22));
  const proxDecay = PATTERN_ENGINE_CONFIG.scoring.pattern.distanceAtrDecay;
  const patterns = [];

  function makePoint(role, swingPt) {
    return {
      role,
      index: swingPt.index,
      time: candles[swingPt.index].time,
      price: swingPt.price,
      polarity: swingPt.polarity
    };
  }

  const circuitPenalty = options._circuitPenalty ?? 0;

  // 6a. Double Bottom (W底: L1 - H1 - L2) & Double Top (M头: H1 - L1 - H2) — Strict geometry
  for (let i = 0; i <= swings.length - 3; i++) {
    const s1 = swings[i];
    const s2 = swings[i + 1];
    const s3 = swings[i + 2];
    const barSpan = s3.index - s1.index;
    if (barSpan < 8 || barSpan > 90) continue;
    if (lastIdx - s3.index > maxStalePatternBars) continue;

    if (s1.polarity === 'low' && s2.polarity === 'high' && s3.polarity === 'low') {
      const diffPct = Math.abs(s1.price - s3.price) / Math.max(1e-9, s1.price);
      const avgBottom = (s1.price + s3.price) * 0.5;
      const bounceHeight = s2.price - Math.max(s1.price, s3.price);
      const bouncePct = bounceHeight / Math.max(1e-9, avgBottom);
      const localAtr = atrSeries[s2.index] || latestAtr;
      // Strict check: symmetrical bottoms <= 1.8%, meaningful bounce >= 2.0 ATR & >= 4.0%
      if (diffPct <= tolerancePct && bouncePct >= 0.04 && bounceHeight >= localAtr * 2.0) {
        const points = [
          makePoint('left_bottom', s1),
          makePoint('neckline', s2),
          makePoint('right_bottom', s3)
        ];
        const symmetrySub = Math.exp(-diffPct / (tolerancePct * 0.55));
        const amplitudeSub = 1 - Math.exp(-bouncePct / 0.08);
        const recencySub = Math.exp(-(lastIdx - s3.index) / recencyScale);
        const proxSub = Math.exp(-Math.abs(currentPrice - s2.price) / Math.max(1e-9, latestAtr * proxDecay));
        const score = clampScore(0.32 * symmetrySub + 0.28 * amplitudeSub + 0.24 * recencySub + 0.16 * proxSub - circuitPenalty);
        const id = `pat_double_bottom_${s1.index}_${candles[s1.index].time}_${s3.index}_${candles[s3.index].time}`;

        patterns.push({
          id,
          type: 'double_bottom',
          category: 'reversal',
          bias: 'bullish',
          label: '双底 (W底)',
          necklinePrice: roundToTick(s2.price, tickSize),
          targetPrice: roundToTick(s2.price + (s2.price - avgBottom), tickSize),
          startIndex: s1.index,
          endIndex: s3.index,
          startTime: candles[s1.index].time,
          endTime: candles[s3.index].time,
          startAnchor: points[0],
          endAnchor: points[2],
          points,
          anchors: points,
          score
        });
      }
    }

    if (s1.polarity === 'high' && s2.polarity === 'low' && s3.polarity === 'high') {
      const diffPct = Math.abs(s1.price - s3.price) / Math.max(1e-9, s1.price);
      const avgTop = (s1.price + s3.price) * 0.5;
      const dropHeight = Math.min(s1.price, s3.price) - s2.price;
      const dropPct = dropHeight / Math.max(1e-9, s2.price);
      const localAtr = atrSeries[s2.index] || latestAtr;
      if (diffPct <= tolerancePct && dropPct >= 0.04 && dropHeight >= localAtr * 2.0) {
        const points = [
          makePoint('left_top', s1),
          makePoint('neckline', s2),
          makePoint('right_top', s3)
        ];
        const symmetrySub = Math.exp(-diffPct / (tolerancePct * 0.55));
        const amplitudeSub = 1 - Math.exp(-dropPct / 0.08);
        const recencySub = Math.exp(-(lastIdx - s3.index) / recencyScale);
        const proxSub = Math.exp(-Math.abs(currentPrice - s2.price) / Math.max(1e-9, latestAtr * proxDecay));
        const score = clampScore(0.32 * symmetrySub + 0.28 * amplitudeSub + 0.24 * recencySub + 0.16 * proxSub - circuitPenalty);
        const id = `pat_double_top_${s1.index}_${candles[s1.index].time}_${s3.index}_${candles[s3.index].time}`;

        patterns.push({
          id,
          type: 'double_top',
          category: 'reversal',
          bias: 'bearish',
          label: '双顶 (M头)',
          necklinePrice: roundToTick(s2.price, tickSize),
          targetPrice: roundToTick(s2.price - (avgTop - s2.price), tickSize),
          startIndex: s1.index,
          endIndex: s3.index,
          startTime: candles[s1.index].time,
          endTime: candles[s3.index].time,
          startAnchor: points[0],
          endAnchor: points[2],
          points,
          anchors: points,
          score
        });
      }
    }
  }

  // 6b. Head and Shoulders (5 consecutive swings) — Strict prominence & neckline sanity
  for (let i = 0; i <= swings.length - 5; i++) {
    const [s1, s2, s3, s4, s5] = swings.slice(i, i + 5);
    const barSpan = s5.index - s1.index;
    if (barSpan < 12 || barSpan > 115) continue;
    if (lastIdx - s5.index > maxStalePatternBars) continue;
    const localAtr = atrSeries[s3.index] || latestAtr;

    if (s1.polarity === 'high' && s3.polarity === 'high' && s5.polarity === 'high') {
      const shoulderDiff = Math.abs(s1.price - s5.price) / Math.max(1e-9, s1.price);
      const headHeight = s3.price - Math.max(s1.price, s5.price);
      const headProminence = headHeight / Math.max(1e-9, s1.price);
      const necklineDrift = Math.abs(s4.price - s2.price);
      if (
        s3.price > s1.price &&
        s3.price > s5.price &&
        shoulderDiff <= 0.024 &&
        headProminence >= 0.028 &&
        headHeight >= localAtr * 1.6 &&
        necklineDrift <= localAtr * 2.0
      ) {
        const neckline = (s2.price + s4.price) / 2;
        const points = [
          makePoint('left_shoulder', s1),
          makePoint('neckline_left', s2),
          makePoint('head', s3),
          makePoint('neckline_right', s4),
          makePoint('right_shoulder', s5)
        ];
        const symmetrySub = Math.exp(-shoulderDiff / (tolerancePct * 0.8));
        const prominenceSub = 1 - Math.exp(-headProminence / 0.06);
        const recencySub = Math.exp(-(lastIdx - s5.index) / recencyScale);
        const proxSub = Math.exp(-Math.abs(currentPrice - neckline) / Math.max(1e-9, latestAtr * proxDecay));
        const score = clampScore(0.30 * symmetrySub + 0.30 * prominenceSub + 0.24 * recencySub + 0.16 * proxSub - circuitPenalty);
        const id = `pat_head_and_shoulders_top_${s1.index}_${candles[s1.index].time}_${s5.index}_${candles[s5.index].time}`;

        patterns.push({
          id,
          type: 'head_and_shoulders_top',
          category: 'reversal',
          bias: 'bearish',
          label: '头肩顶',
          necklinePrice: roundToTick(neckline, tickSize),
          targetPrice: roundToTick(neckline - (s3.price - neckline), tickSize),
          startIndex: s1.index,
          endIndex: s5.index,
          startTime: candles[s1.index].time,
          endTime: candles[s5.index].time,
          startAnchor: points[0],
          endAnchor: points[4],
          points,
          anchors: points,
          score
        });
      }
    }

    if (s1.polarity === 'low' && s3.polarity === 'low' && s5.polarity === 'low') {
      const shoulderDiff = Math.abs(s1.price - s5.price) / Math.max(1e-9, s1.price);
      const headDepth = Math.min(s1.price, s5.price) - s3.price;
      const headProminence = headDepth / Math.max(1e-9, s3.price);
      const necklineDrift = Math.abs(s4.price - s2.price);
      if (
        s3.price < s1.price &&
        s3.price < s5.price &&
        shoulderDiff <= 0.024 &&
        headProminence >= 0.028 &&
        headDepth >= localAtr * 1.6 &&
        necklineDrift <= localAtr * 2.0
      ) {
        const neckline = (s2.price + s4.price) / 2;
        const points = [
          makePoint('left_shoulder', s1),
          makePoint('neckline_left', s2),
          makePoint('head', s3),
          makePoint('neckline_right', s4),
          makePoint('right_shoulder', s5)
        ];
        const symmetrySub = Math.exp(-shoulderDiff / (tolerancePct * 0.8));
        const prominenceSub = 1 - Math.exp(-headProminence / 0.06);
        const recencySub = Math.exp(-(lastIdx - s5.index) / recencyScale);
        const proxSub = Math.exp(-Math.abs(currentPrice - neckline) / Math.max(1e-9, latestAtr * proxDecay));
        const score = clampScore(0.30 * symmetrySub + 0.30 * prominenceSub + 0.24 * recencySub + 0.16 * proxSub - circuitPenalty);
        const id = `pat_head_and_shoulders_bottom_${s1.index}_${candles[s1.index].time}_${s5.index}_${candles[s5.index].time}`;

        patterns.push({
          id,
          type: 'head_and_shoulders_bottom',
          category: 'reversal',
          bias: 'bullish',
          label: '头肩底',
          necklinePrice: roundToTick(neckline, tickSize),
          targetPrice: roundToTick(neckline + (neckline - s3.price), tickSize),
          startIndex: s1.index,
          endIndex: s5.index,
          startTime: candles[s1.index].time,
          endTime: candles[s5.index].time,
          startAnchor: points[0],
          endAnchor: points[4],
          points,
          anchors: points,
          score
        });
      }
    }
  }

  // 6c. Converging Triangles (Ascending / Descending / Symmetrical) — Strict containment check
  for (let i = 0; i <= swings.length - 4; i++) {
    const windowSwings = swings.slice(i, i + 4);
    const highs = windowSwings.filter((s) => s.polarity === 'high');
    const lows = windowSwings.filter((s) => s.polarity === 'low');
    if (highs.length === 2 && lows.length === 2) {
      const [h1, h2] = highs;
      const [l1, l2] = lows;
      const startIdx = Math.min(h1.index, l1.index);
      const endIdx = Math.max(h2.index, l2.index);
      if (endIdx - startIdx < 10 || endIdx - startIdx > 85) continue;
      if (lastIdx - endIdx > maxStalePatternBars) continue;

      const highSlope = (h2.price - h1.price) / Math.max(1, h2.index - h1.index);
      const lowSlope = (l2.price - l1.price) / Math.max(1, l2.index - l1.index);

      if (highSlope <= 0.0006 * h1.price && lowSlope >= -0.0006 * l1.price && highSlope < lowSlope) {
        const initialSpan = h1.price - l1.price;
        const finalSpan = h2.price - l2.price;
        if (initialSpan > latestAtr * 1.8 && finalSpan > 0 && finalSpan < initialSpan * 0.72) {
          // Strict geometric containment: verify interior closes stay inside converging boundaries
          let violations = 0;
          for (let idx = startIdx + 1; idx < endIdx; idx++) {
            const upperVal = h1.price + highSlope * (idx - h1.index);
            const lowerVal = l1.price + lowSlope * (idx - l1.index);
            const barAtr = atrSeries[idx] || latestAtr;
            if (candles[idx].close > upperVal + barAtr * 0.30 || candles[idx].close < lowerVal - barAtr * 0.30) {
              violations++;
              if (violations > 1) break;
            }
          }
          if (violations > 1) continue;

          const flatTolUpper = Math.abs(h2.price - h1.price) / Math.max(1e-9, h1.price) <= 0.012;
          const flatTolLower = Math.abs(l2.price - l1.price) / Math.max(1e-9, l1.price) <= 0.012;
          const isAscending = flatTolUpper && lowSlope > 0;
          const isDescending = flatTolLower && highSlope < 0;
          const subtype = isAscending
            ? 'ascending_triangle'
            : isDescending
              ? 'descending_triangle'
              : 'symmetrical_triangle';
          const bias = isAscending ? 'bullish' : isDescending ? 'bearish' : 'neutral';
          const points = [
            makePoint('upper_start', h1),
            makePoint('upper_end', h2),
            makePoint('lower_start', l1),
            makePoint('lower_end', l2)
          ];
          const convergenceRatio = 1 - finalSpan / initialSpan;
          const midPrice = (h2.price + l2.price) * 0.5;
          const convSub = 1 - Math.exp(-convergenceRatio / 0.40);
          const recencySub = Math.exp(-(lastIdx - endIdx) / recencyScale);
          const spanSub = 1 - Math.exp(-(endIdx - startIdx) / 30);
          const proxSub = Math.exp(-Math.abs(currentPrice - midPrice) / Math.max(1e-9, latestAtr * proxDecay));
          const cleanPenalty = violations * 0.05;
          const score = clampScore(0.34 * convSub + 0.28 * recencySub + 0.18 * spanSub + 0.20 * proxSub - cleanPenalty - circuitPenalty);
          const id = `pat_${subtype}_${startIdx}_${candles[startIdx].time}_${endIdx}_${candles[endIdx].time}`;

          const sortedTriPts = [...points].sort((a, b) => a.index - b.index);
          patterns.push({
            id,
            type: subtype,
            category: 'continuation',
            bias,
            label:
              subtype === 'ascending_triangle'
                ? '上升三角形'
                : subtype === 'descending_triangle'
                  ? '下降三角形'
                  : '对称三角形',
            startIndex: startIdx,
            endIndex: endIdx,
            startTime: candles[startIdx].time,
            endTime: candles[endIdx].time,
            startAnchor: sortedTriPts[0],
            endAnchor: sortedTriPts[sortedTriPts.length - 1],
            points,
            anchors: points,
            score
          });
        }
      }
    }
  }

  // 6d. Bull / Bear Flag Continuation Patterns (旗杆 + 反向平行旗面)
  const flagCandidates = detectFlagPatterns(candles, swings, {
    ...options,
    _alreadyNormalized: true,
    _atrSeries: atrSeries,
    _circuitPenalty: circuitPenalty
  });
  for (const fl of flagCandidates) {
    patterns.push(fl);
  }

  return sortCandidatesDeterministically(patterns)
    .filter((c) => c.score >= minScore)
    .slice(0, maxPatterns);
}

/**
 * 7. Parallel Channel & Descending Wedge/Channel Detector
 * Detects strict parallel ascending & descending channels using swing high/low pairs.
 */
export function detectParallelChannels(rawCandles, swingsInput, options = {}) {
  const candles = ensureNormalizedCandles(rawCandles, options);
  if (candles.length < 20) return [];
  const atrSeries = options._atrSeries || calcATR(candles, 14);
  const swings = Array.isArray(swingsInput)
    ? swingsInput
    : detectZigZagSwings(candles, { ...options, _alreadyNormalized: true, _atrSeries: atrSeries });
  if (swings.length < 4) return [];

  const minScore = options.minScore ?? PATTERN_ENGINE_CONFIG.minScores.channel;
  const maxChannels = options.maxChannels ?? PATTERN_ENGINE_CONFIG.maxCandidates.channels;
  const tickSize = options.tickSize ?? PATTERN_ENGINE_CONFIG.tickSize.defaultNse;
  const circuitPenalty = options._circuitPenalty ?? 0;
  const lastIdx = candles.length - 1;
  const currentPrice = candles[lastIdx].close;
  const latestAtr = getLatestAtrValue(atrSeries, currentPrice);
  const recencyScale = Math.max(25, candles.length * 0.42);

  const channels = [];
  for (let i = 0; i <= swings.length - 4; i++) {
    const win = swings.slice(i, i + 4);
    const highs = win.filter((s) => s.polarity === 'high');
    const lows = win.filter((s) => s.polarity === 'low');
    if (highs.length !== 2 || lows.length !== 2) continue;

    const [h1, h2] = highs;
    const [l1, l2] = lows;
    const startIdx = Math.min(h1.index, l1.index);
    const endIdx = Math.max(h2.index, l2.index);
    const span = endIdx - startIdx;
    if (span < 12 || span > 105) continue;
    const maxStaleChannelBars = Math.max(22, Math.floor(candles.length * 0.20));
    if (lastIdx - endIdx > maxStaleChannelBars) continue;

    const upperSlope = (h2.price - h1.price) / Math.max(1, h2.index - h1.index);
    const lowerSlope = (l2.price - l1.price) / Math.max(1, l2.index - l1.index);

    // Must share clear directional slope (both rising or both falling, not flat box)
    const sameDir = (upperSlope > 0 && lowerSlope > 0) || (upperSlope < 0 && lowerSlope < 0);
    if (!sameDir) continue;
    const avgAbsSlope = (Math.abs(upperSlope) + Math.abs(lowerSlope)) * 0.5;
    if (avgAbsSlope * span < latestAtr * 1.6) continue;

    const ratio = Math.min(Math.abs(upperSlope), Math.abs(lowerSlope)) / Math.max(1e-9, Math.max(Math.abs(upperSlope), Math.abs(lowerSlope)));
    if (ratio < 0.70) continue; // strict parallelism

    const heightStart = (h1.price + upperSlope * (startIdx - h1.index)) - (l1.price + lowerSlope * (startIdx - l1.index));
    const heightEnd = (h1.price + upperSlope * (endIdx - h1.index)) - (l1.price + lowerSlope * (endIdx - l1.index));
    if (heightStart < latestAtr * 1.3 || heightEnd < latestAtr * 1.1) continue;

    // Strict containment check
    let violations = 0;
    for (let idx = startIdx + 1; idx < endIdx; idx++) {
      const up = h1.price + upperSlope * (idx - h1.index);
      const lo = l1.price + lowerSlope * (idx - l1.index);
      const barAtr = atrSeries[idx] || latestAtr;
      if (candles[idx].close > up + barAtr * 0.28 || candles[idx].close < lo - barAtr * 0.28) {
        violations++;
        if (violations > 1) break;
      }
    }
    if (violations > 1) continue;

    const isAscending = upperSlope > 0;
    const subtype = isAscending ? 'ascending_channel' : 'descending_channel';
    const parallelSub = ratio;
    const recencySub = Math.exp(-(lastIdx - endIdx) / recencyScale);
    const spanSub = 1 - Math.exp(-span / 35);
    const midEnd = ((h1.price + upperSlope * (endIdx - h1.index)) + (l1.price + lowerSlope * (endIdx - l1.index))) * 0.5;
    const proxSub = Math.exp(-Math.abs(currentPrice - midEnd) / Math.max(1e-9, latestAtr * 6));
    const score = clampScore(0.32 * parallelSub + 0.28 * recencySub + 0.20 * spanSub + 0.20 * proxSub - violations * 0.05 - circuitPenalty);

    if (score < minScore) continue;
    const extIdx = Math.min(lastIdx, endIdx + 10);
    const futureTime = projectNseTradingDayTimestamp(candles[lastIdx].time, 6);

    channels.push({
      id: `ch_${subtype}_${startIdx}_${candles[startIdx].time}_${endIdx}_${candles[endIdx].time}`,
      type: subtype,
      category: 'channel',
      bias: isAscending ? 'bullish' : 'bearish',
      label: isAscending ? '上升平行通道' : '下降平行通道',
      startIndex: startIdx,
      endIndex: extIdx,
      startTime: candles[startIdx].time,
      endTime: candles[extIdx].time,
      projectedEndTime: futureTime,
      upper: {
        startTime: candles[startIdx].time,
        startPrice: roundToTick(h1.price + upperSlope * (startIdx - h1.index), tickSize),
        endTime: candles[extIdx].time,
        endPrice: roundToTick(h1.price + upperSlope * (extIdx - h1.index), tickSize),
        slope: upperSlope
      },
      lower: {
        startTime: candles[startIdx].time,
        startPrice: roundToTick(l1.price + lowerSlope * (startIdx - l1.index), tickSize),
        endTime: candles[extIdx].time,
        endPrice: roundToTick(l1.price + lowerSlope * (extIdx - l1.index), tickSize),
        slope: lowerSlope
      },
      points: [
        { role: 'upper_start', index: h1.index, time: candles[h1.index].time, price: h1.price },
        { role: 'upper_end', index: h2.index, time: candles[h2.index].time, price: h2.price },
        { role: 'lower_start', index: l1.index, time: candles[l1.index].time, price: l1.price },
        { role: 'lower_end', index: l2.index, time: candles[l2.index].time, price: l2.price }
      ],
      score
    });
  }

  return sortCandidatesDeterministically(channels).slice(0, maxChannels);
}

/**
 * 8. Bull / Bear Flag Continuation Detector (旗杆 + 旗面)
 * Requires strong impulsive flagpole (>= 3.2 ATR) followed by tight counter-trend parallel flag.
 */
export function detectFlagPatterns(rawCandles, swingsInput, options = {}) {
  const candles = ensureNormalizedCandles(rawCandles, options);
  if (candles.length < 25) return [];
  const atrSeries = options._atrSeries || calcATR(candles, 14);
  const swings = Array.isArray(swingsInput)
    ? swingsInput
    : detectZigZagSwings(candles, { ...options, _alreadyNormalized: true, _atrSeries: atrSeries });
  if (swings.length < 5) return [];

  const tickSize = options.tickSize ?? PATTERN_ENGINE_CONFIG.tickSize.defaultNse;
  const circuitPenalty = options._circuitPenalty ?? 0;
  const lastIdx = candles.length - 1;
  const currentPrice = candles[lastIdx].close;
  const latestAtr = getLatestAtrValue(atrSeries, currentPrice);
  const recencyScale = Math.max(20, candles.length * 0.35);

  const flags = [];
  for (let i = 0; i <= swings.length - 5; i++) {
    const [p0, p1, p2, p3, p4] = swings.slice(i, i + 5);
    const poleBars = p1.index - p0.index;
    const flagBars = p4.index - p1.index;
    if (poleBars < 3 || poleBars > 16 || flagBars < 5 || flagBars > 26) continue;
    if (lastIdx - p4.index > 22) continue;
    const poleAtr = atrSeries[p1.index] || latestAtr;

    // Bull Flag: sharp rally p0(low) -> p1(high), then downward/flat parallel channel (p1->p3 highs, p2->p4 lows)
    if (p0.polarity === 'low' && p1.polarity === 'high' && p2.polarity === 'low' && p3.polarity === 'high' && p4.polarity === 'low') {
      const poleGain = p1.price - p0.price;
      if (poleGain < poleAtr * 3.4 || poleGain / Math.max(1e-9, p0.price) < 0.06) continue;
      const retrace = (p1.price - Math.min(p2.price, p4.price)) / Math.max(1e-9, poleGain);
      if (retrace < 0.14 || retrace > 0.50) continue;
      const upSlope = (p3.price - p1.price) / Math.max(1, p3.index - p1.index);
      const loSlope = (p4.price - p2.price) / Math.max(1, p4.index - p2.index);
      if (upSlope > 0.0005 * p1.price || loSlope > 0.0005 * p2.price) continue; // counter-trend downward/flat flag
      const flagHeight = p1.price - p2.price;
      if (flagHeight > poleGain * 0.48 || flagHeight <= 0) continue;

      const poleSub = 1 - Math.exp(-(poleGain / Math.max(1e-9, poleAtr)) / 5.5);
      const retraceSub = 1 - Math.abs(retrace - 0.32) / 0.35;
      const recencySub = Math.exp(-(lastIdx - p4.index) / recencyScale);
      const score = clampScore(0.36 * poleSub + 0.30 * Math.max(0, retraceSub) + 0.34 * recencySub - circuitPenalty);
      if (score < 0.78) continue;

      const points = [
        { role: 'pole_start', index: p0.index, time: candles[p0.index].time, price: p0.price, polarity: p0.polarity },
        { role: 'upper_start', index: p1.index, time: candles[p1.index].time, price: p1.price, polarity: p1.polarity },
        { role: 'lower_start', index: p2.index, time: candles[p2.index].time, price: p2.price, polarity: p2.polarity },
        { role: 'upper_end', index: p3.index, time: candles[p3.index].time, price: p3.price, polarity: p3.polarity },
        { role: 'lower_end', index: p4.index, time: candles[p4.index].time, price: p4.price, polarity: p4.polarity }
      ];
      flags.push({
        id: `pat_bull_flag_${p0.index}_${candles[p0.index].time}_${p4.index}_${candles[p4.index].time}`,
        type: 'bull_flag',
        category: 'continuation',
        bias: 'bullish',
        label: '看涨旗形',
        targetPrice: roundToTick(p4.price + poleGain, tickSize),
        startIndex: p0.index,
        endIndex: p4.index,
        startTime: candles[p0.index].time,
        endTime: candles[p4.index].time,
        startAnchor: points[0],
        endAnchor: points[4],
        points,
        anchors: points,
        score
      });
    }

    // Bear Flag: sharp selloff p0(high) -> p1(low), then upward/flat parallel channel (p2->p4 highs, p1->p3 lows)
    if (p0.polarity === 'high' && p1.polarity === 'low' && p2.polarity === 'high' && p3.polarity === 'low' && p4.polarity === 'high') {
      const poleDrop = p0.price - p1.price;
      if (poleDrop < poleAtr * 3.4 || poleDrop / Math.max(1e-9, p0.price) < 0.06) continue;
      const retrace = (Math.max(p2.price, p4.price) - p1.price) / Math.max(1e-9, poleDrop);
      if (retrace < 0.14 || retrace > 0.50) continue;
      const upSlope = (p4.price - p2.price) / Math.max(1, p4.index - p2.index);
      const loSlope = (p3.price - p1.price) / Math.max(1, p3.index - p1.index);
      if (upSlope < -0.0005 * p2.price || loSlope < -0.0005 * p1.price) continue;
      const flagHeight = p2.price - p1.price;
      if (flagHeight > poleDrop * 0.48 || flagHeight <= 0) continue;

      const poleSub = 1 - Math.exp(-(poleDrop / Math.max(1e-9, poleAtr)) / 5.5);
      const retraceSub = 1 - Math.abs(retrace - 0.32) / 0.35;
      const recencySub = Math.exp(-(lastIdx - p4.index) / recencyScale);
      const score = clampScore(0.36 * poleSub + 0.30 * Math.max(0, retraceSub) + 0.34 * recencySub - circuitPenalty);
      if (score < 0.78) continue;

      const points = [
        { role: 'pole_start', index: p0.index, time: candles[p0.index].time, price: p0.price, polarity: p0.polarity },
        { role: 'lower_start', index: p1.index, time: candles[p1.index].time, price: p1.price, polarity: p1.polarity },
        { role: 'upper_start', index: p2.index, time: candles[p2.index].time, price: p2.price, polarity: p2.polarity },
        { role: 'lower_end', index: p3.index, time: candles[p3.index].time, price: p3.price, polarity: p3.polarity },
        { role: 'upper_end', index: p4.index, time: candles[p4.index].time, price: p4.price, polarity: p4.polarity }
      ];
      flags.push({
        id: `pat_bear_flag_${p0.index}_${candles[p0.index].time}_${p4.index}_${candles[p4.index].time}`,
        type: 'bear_flag',
        category: 'continuation',
        bias: 'bearish',
        label: '看跌旗形',
        targetPrice: roundToTick(Math.max(tickSize, p4.price - poleDrop), tickSize),
        startIndex: p0.index,
        endIndex: p4.index,
        startTime: candles[p0.index].time,
        endTime: candles[p4.index].time,
        startAnchor: points[0],
        endAnchor: points[4],
        points,
        anchors: points,
        score
      });
    }
  }

  return sortCandidatesDeterministically(flags).slice(0, 2);
}

// ============================================================================
// Data-Version Result Cache (prevents redundant recomputation on identical bar sets)
// ============================================================================
const engineResultCache = new Map();
const engineCacheStats = { hits: 0, misses: 0 };

function cloneEngineResult(val) {
  if (typeof structuredClone === 'function') {
    return structuredClone(val);
  }
  return JSON.parse(JSON.stringify(val));
}

export function computeCandlesVersionKey(candles, options = {}) {
  if (!Array.isArray(candles) || candles.length === 0) return 'empty';
  let h1 = 2166136261 >>> 0;
  let h2 = 0x811c9dc5 >>> 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (!c) continue;
    if (typeof c.time === 'number') {
      h1 = Math.imul(h1 ^ (Math.floor(c.time) >>> 0), 16777619) >>> 0;
    } else if (typeof c.time === 'string') {
      for (let j = 0; j < c.time.length; j++) {
        h1 = Math.imul(h1 ^ c.time.charCodeAt(j), 16777619) >>> 0;
      }
    }
    const o = Math.round((Number(c.open) || 0) * 100);
    const h = Math.round((Number(c.high) || 0) * 100);
    const l = Math.round((Number(c.low) || 0) * 100);
    const cl = Math.round((Number(c.close) || 0) * 100);
    h1 = Math.imul(h1 ^ (cl >>> 0), 16777619) >>> 0;
    h1 = Math.imul(h1 ^ (o >>> 0), 16777619) >>> 0;
    h2 = Math.imul(h2 ^ (h >>> 0), 16777619) >>> 0;
    h2 = Math.imul(h2 ^ (l >>> 0), 16777619) >>> 0;
  }
  const first = candles[0];
  const last = candles[candles.length - 1];
  const optKeys = Object.keys(options || {})
    .filter((k) => k !== 'useCache' && !k.startsWith('_') && options[k] !== undefined)
    .sort();
  const optSig = optKeys.map((k) => `${k}=${String(options[k])}`).join('&');
  return `${candles.length}|${first?.time}|${last?.time}|${last?.close}|${h1.toString(16)}_${h2.toString(16)}|${optSig}`;
}

export function getPatternEngineCacheStats() {
  return {
    hits: engineCacheStats.hits,
    misses: engineCacheStats.misses,
    size: engineResultCache.size
  };
}

export function clearPatternEngineCache() {
  engineResultCache.clear();
  engineCacheStats.hits = 0;
  engineCacheStats.misses = 0;
}

/**
 * Master entry point: Run the entire deterministic pattern rule engine on daily candles.
 * Supports deterministic data-version result caching (`useCache: true` by default; pass
 * `{ useCache: false }` for raw compute benchmarks). Cached entries are isolated via deep clone
 * so caller mutations can never pollute cached results.
 */
export function runPatternRuleEngine(rawCandles, options = {}) {
  const useCache = options.useCache !== false;
  const cacheKey = useCache ? computeCandlesVersionKey(rawCandles, options) : null;

  if (useCache && cacheKey && engineResultCache.has(cacheKey)) {
    const cached = engineResultCache.get(cacheKey);
    // Refresh LRU order
    engineResultCache.delete(cacheKey);
    engineResultCache.set(cacheKey, cached);
    engineCacheStats.hits += 1;
    return cloneEngineResult(cached);
  }

  const candles = ensureNormalizedCandles(rawCandles, options);
  if (candles.length === 0) {
    return {
      candles: [],
      swings: [],
      zigzag: [],
      supportResistance: { supports: [], resistances: [], allClusters: [] },
      trendlines: [],
      channels: [],
      boxRanges: [],
      divergences: [],
      patterns: [],
      anomalies: { circuitHits: 0, consecutiveCircuitMax: 0, circuitPenalty: 0, splitAnomaly: false, jumpEvents: [] },
      config: cloneEngineResult(PATTERN_ENGINE_CONFIG)
    };
  }

  const atrSeries = calcATR(candles, 14);
  const anomalies = detectIndiaMarketAnomalies(candles);
  const normalizedOpts = {
    ...options,
    _alreadyNormalized: true,
    _atrSeries: atrSeries,
    _circuitPenalty: anomalies.circuitPenalty
  };
  const swings = detectZigZagSwings(candles, normalizedOpts);
  const visualZigZag = extendZigZagLiveTail(swings, candles, normalizedOpts);
  // Crisp confirmed fractal pivots dedicated to S/R and Trendline precision (unaffected by wider visual ZigZag span)
  const structuralSwings = computeRedZigZagSwings(candles, {
    sensitivity: 'fine',
    leftBars: 3,
    rightBars: 3,
    minSwingPct: 0.015,
    atrMultiplier: 0.85,
    minLegBars: 3,
    skipUnclosedLastBar: normalizedOpts.skipUnclosedLastBar === true,
    _atrSeries: atrSeries
  });
  const srTrendSwings = structuralSwings.length >= 4 ? structuralSwings : swings;
  const supportResistance = detectSupportResistanceClusters(candles, { ...normalizedOpts, swings: srTrendSwings });
  const trendlines = detectTrendlines(candles, srTrendSwings, normalizedOpts);
  const channels = detectParallelChannels(candles, swings, normalizedOpts);
  const boxRanges = detectBoxRanges(candles, normalizedOpts);
  const divergences = detectMacdDivergences(candles, swings, normalizedOpts);
  const patterns = detectChartPatterns(candles, swings, normalizedOpts);

  const result = {
    candles,
    swings,
    zigzag: visualZigZag,
    supportResistance,
    trendlines,
    channels,
    boxRanges,
    divergences,
    patterns,
    anomalies,
    config: PATTERN_ENGINE_CONFIG
  };

  if (useCache && cacheKey) {
    engineCacheStats.misses += 1;
    const maxEntries = PATTERN_ENGINE_CONFIG.resultCache.maxEntries;
    if (engineResultCache.size >= maxEntries) {
      const oldestKey = engineResultCache.keys().next().value;
      if (oldestKey !== undefined) engineResultCache.delete(oldestKey);
    }
    engineResultCache.set(cacheKey, result);
    return cloneEngineResult(result);
  }

  return result;
}
