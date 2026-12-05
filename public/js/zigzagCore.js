/**
 * Core Red ZigZag Swing Detection Algorithm Module
 *
 * Dedicated, side-effect-free algorithm that connects confirmed swing highs
 * and swing lows with a clean alternating polyline while automatically filtering
 * single-candle wicks, isolated spikes, and micro-bar noise.
 *
 * Designed as Layer 1 (the primary default AI chart structure layer) with three
 * user-selectable sensitivity presets:
 * - loose    : Major trend swings (deeper noise filtering)
 * - standard : Balanced adaptive ATR + percentage filter (default)
 * - fine     : Intermediate swings inside consolidation ranges
 */

import { calcATR } from './indicators.js';

export const ZIGZAG_SENSITIVITY_PRESETS = {
  loose: {
    id: 'loose',
    leftBars: 6,
    rightBars: 6,
    minSwingPct: 0.048,
    atrMultiplier: 2.1,
    minLegBars: 7,
    spikeAtrRatio: 1.9
  },
  standard: {
    id: 'standard',
    leftBars: 4,
    rightBars: 4,
    minSwingPct: 0.028,
    atrMultiplier: 1.45,
    minLegBars: 5,
    spikeAtrRatio: 2.1
  },
  fine: {
    id: 'fine',
    leftBars: 3,
    rightBars: 3,
    minSwingPct: 0.015,
    atrMultiplier: 0.95,
    minLegBars: 3,
    spikeAtrRatio: 2.4
  }
};

export function resolveZigZagPreset(sensitivity = 'standard') {
  const key = String(sensitivity || 'standard').toLowerCase();
  return ZIGZAG_SENSITIVITY_PRESETS[key] || ZIGZAG_SENSITIVITY_PRESETS.standard;
}

/**
 * Suppress isolated single-candle outlier wicks / spike noise before pivot extraction.
 * If a single bar prints an extreme wick far beyond BOTH neighbors' high/low (> spikeAtrRatio * ATR)
 * and closes back inside the neighbor envelope, return the denoised high/low so a lone spike
 * does not distort the swing polyline.
 */
function getDenoisedBarExtremes(candles, i, atr, spikeAtrRatio) {
  const cur = candles[i];
  if (!cur) return { high: 0, low: 0, denoisedHigh: false, denoisedLow: false };

  let high = cur.high;
  let low = cur.low;
  let denoisedHigh = false;
  let denoisedLow = false;

  const prev = i > 0 ? candles[i - 1] : null;
  const next = i < candles.length - 1 ? candles[i + 1] : null;
  const effAtr = Number.isFinite(atr) && atr > 0 ? atr : Math.max(1e-6, cur.close * 0.015);

  if (prev && next && Number.isFinite(spikeAtrRatio) && spikeAtrRatio > 0) {
    const bodyTop = Math.max(cur.open, cur.close);
    const bodyBot = Math.min(cur.open, cur.close);
    const neighborHigh = Math.max(prev.high, next.high);
    const neighborLow = Math.min(prev.low, next.low);
    const upperWick = cur.high - bodyTop;
    const lowerWick = bodyBot - cur.low;

    // Isolated 1-bar upper spike that fails to hold above neighbor highs
    if (
      cur.high > neighborHigh + effAtr * spikeAtrRatio &&
      bodyTop <= neighborHigh + effAtr * 0.4 &&
      upperWick > effAtr * spikeAtrRatio
    ) {
      high = Math.max(bodyTop, neighborHigh);
      denoisedHigh = true;
    }

    // Isolated 1-bar lower spike that fails to hold below neighbor lows
    if (
      cur.low < neighborLow - effAtr * spikeAtrRatio &&
      bodyBot >= neighborLow - effAtr * 0.4 &&
      lowerWick > effAtr * spikeAtrRatio
    ) {
      low = Math.min(bodyBot, neighborLow);
      denoisedLow = true;
    }
  }

  return { high, low, denoisedHigh, denoisedLow };
}

/**
 * Extend confirmed ZigZag swings with a developing live tail up to the rightmost candle
 * so the visual red swing polyline never truncates abruptly before the latest bar.
 *
 * Trailing points are explicitly tagged with `isProvisional: true` so downstream
 * pattern / S&R algorithms can ignore unconfirmed bars while the chart canvas
 * renders a continuous red swing structure all the way to the current candle.
 */
export function extendZigZagLiveTail(confirmedSwings, candles, options = {}) {
  if (!Array.isArray(confirmedSwings) || confirmedSwings.length < 2) {
    return Array.isArray(confirmedSwings) ? [...confirmedSwings] : [];
  }
  if (!Array.isArray(candles) || candles.length === 0) {
    return [...confirmedSwings];
  }

  const lastIdx = candles.length - 1;
  const last = confirmedSwings[confirmedSwings.length - 1];
  if (!last || last.index >= lastIdx) {
    return [...confirmedSwings];
  }

  const preset = resolveZigZagPreset(options.sensitivity || options.zigzagSensitivity);
  const minSwingPct = Number.isFinite(options.minSwingPct) ? options.minSwingPct : preset.minSwingPct;
  const atrMultiplier = Number.isFinite(options.atrMultiplier) ? options.atrMultiplier : preset.atrMultiplier;
  const atrSeries = options._atrSeries || calcATR(candles, 14);
  const localAtr = atrSeries[lastIdx] || atrSeries[last.index] || (last.price * 0.015);
  const fullThreshold = Math.max(last.price * minSwingPct, localAtr * atrMultiplier);

  const extended = confirmedSwings.map((pt) => ({
    ...pt,
    isProvisional: Boolean(pt.isProvisional)
  }));

  const lastBar = candles[lastIdx];
  const makeLegMeta = (fromPt, toIdx, toPrice) => ({
    amplitudePct: Number((Math.abs(toPrice - fromPt.price) / Math.max(1e-9, fromPt.price) * 100).toFixed(2)),
    legBars: Math.max(1, toIdx - fromPt.index)
  });

  if (last.polarity === 'low') {
    // Search for the highest high after the last confirmed swing low
    let maxHighIdx = last.index + 1;
    let maxHighPrice = candles[maxHighIdx].high;
    for (let i = last.index + 2; i <= lastIdx; i++) {
      if (candles[i].high >= maxHighPrice) {
        maxHighPrice = candles[i].high;
        maxHighIdx = i;
      }
    }

    const riseFromLast = maxHighPrice - last.price;
    const pullbackToLatest = maxHighPrice - lastBar.low;
    const revThreshold = Math.max(maxHighPrice * minSwingPct * 0.5, localAtr * atrMultiplier * 0.55);

    if (
      maxHighIdx < lastIdx &&
      maxHighIdx - last.index >= 2 &&
      lastIdx - maxHighIdx >= 2 &&
      riseFromLast >= fullThreshold * 0.55 &&
      pullbackToLatest >= revThreshold
    ) {
      const midPt = {
        index: maxHighIdx,
        time: candles[maxHighIdx].time,
        price: maxHighPrice,
        polarity: 'high',
        ...makeLegMeta(last, maxHighIdx, maxHighPrice),
        isProvisional: true
      };
      extended.push(midPt);

      const endPrice = lastBar.low <= midPt.price ? lastBar.low : lastBar.close;
      extended.push({
        index: lastIdx,
        time: lastBar.time,
        price: endPrice,
        polarity: 'low',
        ...makeLegMeta(midPt, lastIdx, endPrice),
        isProvisional: true,
        isLiveEndpoint: true
      });
    } else {
      const endPrice = maxHighIdx === lastIdx
        ? lastBar.high
        : (lastBar.close >= last.price ? lastBar.close : lastBar.low);
      const endPolarity = endPrice >= last.price ? 'high' : 'low';
      extended.push({
        index: lastIdx,
        time: lastBar.time,
        price: endPrice,
        polarity: endPolarity,
        ...makeLegMeta(last, lastIdx, endPrice),
        isProvisional: true,
        isLiveEndpoint: true
      });
    }
  } else {
    // last.polarity === 'high': search for the lowest low after the last confirmed swing high
    let minLowIdx = last.index + 1;
    let minLowPrice = candles[minLowIdx].low;
    for (let i = last.index + 2; i <= lastIdx; i++) {
      if (candles[i].low <= minLowPrice) {
        minLowPrice = candles[i].low;
        minLowIdx = i;
      }
    }

    const dropFromLast = last.price - minLowPrice;
    const bounceToLatest = lastBar.high - minLowPrice;
    const revThreshold = Math.max(minLowPrice * minSwingPct * 0.5, localAtr * atrMultiplier * 0.55);

    if (
      minLowIdx < lastIdx &&
      minLowIdx - last.index >= 2 &&
      lastIdx - minLowIdx >= 2 &&
      dropFromLast >= fullThreshold * 0.55 &&
      bounceToLatest >= revThreshold
    ) {
      const midPt = {
        index: minLowIdx,
        time: candles[minLowIdx].time,
        price: minLowPrice,
        polarity: 'low',
        ...makeLegMeta(last, minLowIdx, minLowPrice),
        isProvisional: true
      };
      extended.push(midPt);

      const endPrice = lastBar.high >= midPt.price ? lastBar.high : lastBar.close;
      extended.push({
        index: lastIdx,
        time: lastBar.time,
        price: endPrice,
        polarity: 'high',
        ...makeLegMeta(midPt, lastIdx, endPrice),
        isProvisional: true,
        isLiveEndpoint: true
      });
    } else {
      const endPrice = minLowIdx === lastIdx
        ? lastBar.low
        : (lastBar.close <= last.price ? lastBar.close : lastBar.high);
      const endPolarity = endPrice <= last.price ? 'low' : 'high';
      extended.push({
        index: lastIdx,
        time: lastBar.time,
        price: endPrice,
        polarity: endPolarity,
        ...makeLegMeta(last, lastIdx, endPrice),
        isProvisional: true,
        isLiveEndpoint: true
      });
    }
  }

  return extended;
}

/**
 * Core Red ZigZag Swing High / Swing Low Detector.
 *
 * Pipeline:
 * 1. Optional unclosed final bar protection (`skipUnclosedLastBar: true`).
 * 2. Single-candle outlier wick suppression (`spikeAtrRatio * ATR`).
 * 3. Symmetric fractal confirmation window (`leftBars`, `rightBars`).
 * 4. Strict alternation state machine enforcing:
 *    - Dual reversal amplitude threshold: max(price * minSwingPct, ATR(14) * atrMultiplier)
 *    - Minimum bar separation (`minLegBars`) to eliminate micro-bar whipsaw noise
 *    - Same-polarity extremum replacement (keeps the true highest high / lowest low)
 * 5. Optional developing live tail (`includeLiveTail: true`) extending smoothly to the latest candle.
 *
 * Returns an array of swing vertices:
 *   [{ index, time, price, polarity: 'high' | 'low', amplitudePct, legBars, isProvisional }]
 */
export function computeRedZigZagSwings(candles, options = {}) {
  if (!Array.isArray(candles) || candles.length < 5) return [];

  const preset = resolveZigZagPreset(options.sensitivity);
  const leftBars = Number.isFinite(options.leftBars) ? options.leftBars : preset.leftBars;
  const rightBars = Number.isFinite(options.rightBars) ? options.rightBars : preset.rightBars;
  const minSwingPct = Number.isFinite(options.minSwingPct) ? options.minSwingPct : preset.minSwingPct;
  const atrMultiplier = Number.isFinite(options.atrMultiplier) ? options.atrMultiplier : preset.atrMultiplier;
  const minLegBars = Number.isFinite(options.minLegBars) ? options.minLegBars : preset.minLegBars;
  const spikeAtrRatio = Number.isFinite(options.spikeAtrRatio) ? options.spikeAtrRatio : preset.spikeAtrRatio;

  const atrSeries = options._atrSeries || calcATR(candles, 14);
  const skipLastBar = options.skipUnclosedLastBar === true ? 1 : 0;
  const effectiveEnd = Math.max(leftBars + 1, candles.length - rightBars - skipLastBar);

  // Precompute denoised bar highs/lows so isolated 1-bar spikes never pollute swing vertices
  const effHighs = new Array(candles.length);
  const effLows = new Array(candles.length);
  for (let i = 0; i < candles.length; i++) {
    const d = getDenoisedBarExtremes(candles, i, atrSeries[i], spikeAtrRatio);
    effHighs[i] = d.high;
    effLows[i] = d.low;
  }

  const rawCandidates = [];
  for (let i = leftBars; i < effectiveEnd; i++) {
    const curHigh = effHighs[i];
    const curLow = effLows[i];
    let isHigh = true;
    let isLow = true;

    for (let j = i - leftBars; j <= i + rightBars; j++) {
      if (j === i) continue;
      if (effHighs[j] > curHigh) isHigh = false;
      if (effLows[j] < curLow) isLow = false;
      if (!isHigh && !isLow) break;
    }

    // If a single wide outside bar is simultaneously local high and local low,
    // pick the dominant direction based on bar close vs open to prevent 1-bar double pivot noise.
    if (isHigh && isLow) {
      const c = candles[i];
      if (c.close >= c.open) {
        isLow = false;
      } else {
        isHigh = false;
      }
    }

    if (isHigh) {
      rawCandidates.push({
        index: i,
        time: candles[i].time,
        price: curHigh,
        polarity: 'high'
      });
    } else if (isLow) {
      rawCandidates.push({
        index: i,
        time: candles[i].time,
        price: curLow,
        polarity: 'low'
      });
    }
  }

  // Strict alternation with dual amplitude + minimum leg spacing noise filter
  const swings = [];
  for (const cand of rawCandidates) {
    if (swings.length === 0) {
      swings.push({ ...cand, amplitudePct: 0, legBars: 0, isProvisional: false });
      continue;
    }

    const last = swings[swings.length - 1];
    if (cand.polarity === last.polarity) {
      // Extend same-direction swing to the more extreme point
      if (
        (cand.polarity === 'high' && cand.price >= last.price) ||
        (cand.polarity === 'low' && cand.price <= last.price)
      ) {
        const prev = swings.length >= 2 ? swings[swings.length - 2] : null;
        const ampPct = prev
          ? Number((Math.abs(cand.price - prev.price) / Math.max(1e-9, prev.price) * 100).toFixed(2))
          : 0;
        const legBars = prev ? cand.index - prev.index : 0;
        swings[swings.length - 1] = { ...cand, amplitudePct: ampPct, legBars, isProvisional: false };
      }
    } else {
      const barGap = cand.index - last.index;
      if (barGap < minLegBars) continue;

      const priceDelta = Math.abs(cand.price - last.price);
      const pctDelta = priceDelta / Math.max(1e-9, last.price);
      const localAtr = atrSeries[cand.index] || atrSeries[last.index] || (last.price * 0.015);
      const minDelta = Math.max(last.price * minSwingPct, localAtr * atrMultiplier);

      if (priceDelta >= minDelta || pctDelta >= minSwingPct * 1.35) {
        swings.push({
          ...cand,
          amplitudePct: Number((pctDelta * 100).toFixed(2)),
          legBars: barGap,
          isProvisional: false
        });
      }
    }
  }

  if (swings.length < 2) return [];
  if (options.includeLiveTail === true) {
    return extendZigZagLiveTail(swings, candles, { ...options, _atrSeries: atrSeries });
  }
  return swings;
}
