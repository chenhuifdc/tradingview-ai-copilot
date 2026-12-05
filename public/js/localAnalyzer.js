/**
 * Quantitative Feature Extraction Engine.
 * Extracts structured mathematical features (pivots, S&R clusters, trendline candidates,
 * MACD/RSI/EMA regime) to ground M4 BYOK & local deterministic analysis so AI drawings
 * land on exact candle prices.
 */

import { getPrecision } from './indicators.js';
import { safeStorageGet } from './clientUtils.js';
import { runPatternRuleEngine } from './patternEngine.js';

/**
 * Extract rich quantitative chart summary for both LLM prompt grounding and local analysis
 */
export function extractChartContext(
  candles,
  indicators,
  visibleStart,
  visibleEnd,
  instrument,
  interval,
  fundamentals = null,
  activeEmaPeriods = [5, 10, 20]
) {
  const start = Math.max(0, Math.floor(visibleStart));
  const end = Math.min(candles.length - 1, Math.ceil(visibleEnd));
  const slice = candles.slice(start, end + 1);
  if (slice.length < 10) return null;

  const latest = slice[slice.length - 1];
  const prev = slice[slice.length - 2] || latest;
  const precision = getPrecision(latest.close);
  const change = latest.close - prev.close;
  const changePct = prev.close ? (change / prev.close) * 100 : 0;

  let periodHigh = -Infinity;
  let periodLow = Infinity;
  let highIdx = 0;
  let lowIdx = 0;
  for (let i = 0; i < slice.length; i++) {
    if (slice[i].high > periodHigh) {
      periodHigh = slice[i].high;
      highIdx = i;
    }
    if (slice[i].low < periodLow) {
      periodLow = slice[i].low;
      lowIdx = i;
    }
  }

  // Pull real-time indicator snapshots at the latest visible bar
  const lastGlobalIdx = end;
  const prevGlobalIdx = Math.max(0, end - 1);
  const emaAt = (p, idx = lastGlobalIdx) => indicators?.emaMap?.[p]?.[idx] ?? indicators?.[`ema${p}`]?.[idx] ?? null;
  const smaAt = (p, idx = lastGlobalIdx) => indicators?.smaMap?.[p]?.[idx] ?? null;

  const ema5 = emaAt(5);
  const ema10 = emaAt(10);
  const ema20 = emaAt(20);
  const ema30 = emaAt(30);
  const ema50 = emaAt(50);
  const ema60 = emaAt(60);
  const ema120 = emaAt(120);
  const ema200 = emaAt(200);
  const prevEma5 = emaAt(5, prevGlobalIdx);
  const prevEma10 = emaAt(10, prevGlobalIdx);

  const ma5 = smaAt(5);
  const ma10 = smaAt(10);
  const ma20 = smaAt(20);
  const ma50 = smaAt(50);
  const ma100 = smaAt(100);
  const ma200 = smaAt(200);

  const recentVolSlice = slice.slice(-20);
  const avgVol20 = recentVolSlice.reduce((acc, c) => acc + (c.volume || 0), 0) / Math.max(1, recentVolSlice.length);
  const volRatio = avgVol20 > 0 ? latest.volume / avgVol20 : 1;

  const rsi = indicators?.rsi?.[lastGlobalIdx] ?? null;
  const atr = indicators?.atr?.[lastGlobalIdx] ?? (periodHigh - periodLow) * 0.04;
  const macdVal = indicators?.macd?.macd?.[lastGlobalIdx] ?? null;
  const macdSig = indicators?.macd?.signal?.[lastGlobalIdx] ?? null;
  const macdHist = indicators?.macd?.hist?.[lastGlobalIdx] ?? null;
  const prevHist = indicators?.macd?.hist?.[prevGlobalIdx] ?? null;

  const savedSens = safeStorageGet('chartcopilot_zigzag_sensitivity_v1', '');
  const zigzagSensitivity =
    savedSens === 'loose' || savedSens === 'standard' || savedSens === 'fine'
      ? savedSens
      : 'standard';

  const marketTzFallback = {
    in: 'Asia/Kolkata',
    kr: 'Asia/Seoul',
    hk: 'Asia/Hong_Kong',
    cn: 'Asia/Shanghai',
    crypto: 'UTC',
    us: 'America/New_York'
  };
  const resolvedTimeZone =
    instrument?.timezone ||
    marketTzFallback[String(instrument?.market || '').toLowerCase()] ||
    'Asia/Kolkata';

  const patternEngine = runPatternRuleEngine(candles, {
    tickSize: instrument?.market === 'in' ? 0.05 : 0.01,
    interval: interval || '1d',
    timeZone: resolvedTimeZone,
    zigzagSensitivity,
    skipUnclosedLastBar: (interval || '1d') === '1d'
  });

  return {
    instrument,
    interval,
    precision,
    visibleStart: start,
    visibleEnd: end,
    visibleCount: slice.length,
    candles: slice,
    allCandles: candles,
    latest,
    change,
    changePct,
    periodHigh,
    periodLow,
    highIdx,
    lowIdx,
    patternEngine,
    fundamentals,
    activeEmaPeriods,
    indicators: {
      ema5,
      ema10,
      ema20,
      ema30,
      ema50,
      ema60,
      ema120,
      ema200,
      prevEma5,
      prevEma10,
      ma5,
      ma10,
      ma20,
      ma50,
      ma100,
      ma200,
      volRatio,
      rsi,
      atr,
      macdVal,
      macdSig,
      macdHist,
      prevHist
    }
  };
}
