/**
 * Native TradingView Lightweight Charts™ v5.2.1 Series Primitive for AI Annotations (M3).
 *
 * Responsibilities:
 * 1. Centralized palette, typography, and aesthetic cap configuration (ANNOTATION_STYLE_CONFIG).
 * 2. Deterministic candidate-to-annotation builder sourced exclusively from patternEngine outputs
 *    (sorted by score descending; zero dependency on legacy clusterLevels / analyzeTrendlinesAndPatterns).
 * 3. Native ISeriesPrimitive renderer using useBitmapCoordinateSpace with device-pixel snapping,
 *    logical-coordinate ray extension clipped strictly inside the plot rect, semi-transparent zones,
 *    and right-axis price label collision avoidance.
 */

import { formatPrice } from './indicators.js';
import { getChartAnnotationLexicon } from './i18n.js';

export const ANNOTATION_STYLE_CONFIG = {
  limits: {
    maxSupports: 2,
    maxResistances: 2,
    maxTrendlines: 2,
    maxChannels: 1,
    maxPatterns: 2,
    maxSignals: 2,
    maxRayExtendBars: 14
  },
  geometry: {
    lineWidthCss: 1.35,
    strongLineWidthCss: 1.85,
    zigzagLineWidthCss: 1.8,
    anchorDotRadiusCss: 3.1,
    minLabelGapCss: 22,
    labelHeightCss: 18,
    labelPaddingXCss: 7,
    labelRightMarginCss: 5,
    plotVerticalPadCss: 16
  },
  palette: {
    light: {
      zigzagLine: '#e53935',
      zigzagDot: '#d32f2f',
      supportLine: '#0d9488',
      supportZoneFill: 'rgba(13, 148, 136, 0.08)',
      supportZoneEdge: 'rgba(13, 148, 136, 0.24)',
      supportLabelBg: '#0f766e',
      supportLabelText: '#ffffff',
      resistanceLine: '#e11d48',
      resistanceZoneFill: 'rgba(225, 29, 72, 0.08)',
      resistanceZoneEdge: 'rgba(225, 29, 72, 0.24)',
      resistanceLabelBg: '#be123c',
      resistanceLabelText: '#ffffff',
      neckline: '#2962ff',
      necklineLabelBg: '#1d4ed8',
      necklineLabelText: '#ffffff',
      trendlineUp: '#059669',
      trendlineDown: '#dc2626',
      trendlineLine: '#2563eb',
      trendlineRay: 'rgba(37, 99, 235, 0.55)',
      trendlineGlassBg: 'rgba(255, 255, 255, 0.94)',
      trendlineLabelBg: '#1d4ed8',
      trendlineLabelText: '#1e3a8a',
      channelFill: 'rgba(41, 98, 255, 0.065)',
      channelUpper: '#e11d48',
      channelLower: '#059669',
      patternLine: '#2962ff',
      patternUpper: '#e11d48',
      patternLower: '#059669',
      patternFillTop: 'rgba(41, 98, 255, 0.11)',
      patternFillBot: 'rgba(41, 98, 255, 0.02)',
      patternFill: 'rgba(41, 98, 255, 0.065)',
      patternGlassBg: 'rgba(255, 255, 255, 0.94)',
      patternLabelBg: '#1d4ed8',
      patternLabelText: '#1e3a8a',
      signalBull: '#059669',
      signalBear: '#dc2626',
      anchorFill: '#ffffff',
      anchorStroke: '#ffffff',
      leaderLine: 'rgba(100, 116, 139, 0.45)'
    },
    dark: {
      zigzagLine: '#ef5350',
      zigzagDot: '#f87171',
      supportLine: '#2dd4bf',
      supportZoneFill: 'rgba(45, 212, 191, 0.10)',
      supportZoneEdge: 'rgba(45, 212, 191, 0.26)',
      supportLabelBg: '#0f766e',
      supportLabelText: '#f0fdfa',
      resistanceLine: '#fb7185',
      resistanceZoneFill: 'rgba(251, 113, 133, 0.10)',
      resistanceZoneEdge: 'rgba(251, 113, 133, 0.26)',
      resistanceLabelBg: '#be123c',
      resistanceLabelText: '#fff1f2',
      neckline: '#60a5fa',
      necklineLabelBg: '#2563eb',
      necklineLabelText: '#eff6ff',
      trendlineUp: '#34d399',
      trendlineDown: '#f87171',
      trendlineLine: '#60a5fa',
      trendlineRay: 'rgba(96, 165, 250, 0.6)',
      trendlineGlassBg: 'rgba(19, 23, 34, 0.90)',
      trendlineLabelBg: '#2563eb',
      trendlineLabelText: '#dbeafe',
      channelFill: 'rgba(96, 165, 250, 0.09)',
      channelUpper: '#fb7185',
      channelLower: '#34d399',
      patternLine: '#60a5fa',
      patternUpper: '#fb7185',
      patternLower: '#34d399',
      patternFillTop: 'rgba(96, 165, 250, 0.14)',
      patternFillBot: 'rgba(96, 165, 250, 0.03)',
      patternFill: 'rgba(96, 165, 250, 0.085)',
      patternGlassBg: 'rgba(19, 23, 34, 0.90)',
      patternLabelBg: '#2563eb',
      patternLabelText: '#dbeafe',
      signalBull: '#34d399',
      signalBear: '#f87171',
      anchorFill: '#131722',
      anchorStroke: '#131722',
      leaderLine: 'rgba(148, 163, 184, 0.45)'
    }
  }
};

/**
 * Snap a CSS/media coordinate onto the device pixel grid so 1-2px lines remain razor-sharp
 * while keeping coordinate error strictly <= 0.5 CSS px (<= 0.25 CSS px at DPR 2).
 */
export function snapBitmapCoord(mediaCoord, pixelRatio, bitmapLineWidth) {
  const ratio = Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : 1;
  const raw = mediaCoord * ratio;
  return bitmapLineWidth % 2 === 1 ? Math.floor(raw) + 0.5 : Math.round(raw);
}

/**
 * Exact Liang-Barsky parametric clipping of segment (x1, y1)-(x2, y2) to rectangle [minX, maxX] x [minY, maxY].
 * Returns null when the segment lies completely outside the rectangle.
 */
export function clipSegmentToRect(x1, y1, x2, y2, minX, minY, maxX, maxY) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;

  const p = [-dx, dx, -dy, dy];
  const q = [x1 - minX, maxX - x1, y1 - minY, maxY - y1];

  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-12) {
      if (q[i] < 0) return null;
    } else {
      const r = q[i] / p[i];
      if (p[i] < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }

  return {
    x1: x1 + t0 * dx,
    y1: y1 + t0 * dy,
    x2: x1 + t1 * dx,
    y2: y1 + t1 * dy
  };
}

const RUPEE_GLYPH_FONT = '600 18px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const rupeeSupportCache = new Map();

export function clearRupeeGlyphCache() {
  rupeeSupportCache.clear();
}

/**
 * Pixel-based detection of whether '₹' (U+20B9) renders as a distinct non-tofu glyph
 * in the active Canvas 2D font stack.
 * Compares rendered pixels of '₹' against '\uFFFD' (replacement), '\uFFFF' (undef), and '\u25A1' (tofu box).
 */
export function detectRupeeGlyphSupport({
  fontFamily = RUPEE_GLYPH_FONT,
  createCanvas = null,
  forceCheck = false
} = {}) {
  if (!forceCheck && !createCanvas && rupeeSupportCache.has(fontFamily)) {
    return rupeeSupportCache.get(fontFamily);
  }

  const canvasFactory = createCanvas || (
    typeof document !== 'undefined' && typeof document.createElement === 'function'
      ? () => document.createElement('canvas')
      : null
  );
  if (!canvasFactory) {
    return true;
  }

  let supported = true;
  try {
    const w = 48;
    const h = 36;
    const renderGlyph = (ch) => {
      const c = canvasFactory();
      c.width = w;
      c.height = h;
      const ctx = c.getContext?.('2d');
      if (!ctx || typeof ctx.getImageData !== 'function') return null;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#000000';
      ctx.font = fontFamily;
      ctx.textBaseline = 'middle';
      ctx.fillText(ch, 8, Math.floor(h / 2));
      const data = ctx.getImageData(0, 0, w, h).data;
      let ink = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 200 || data[i + 1] < 200 || data[i + 2] < 200) ink++;
      }
      return { data, ink };
    };

    const diffPixels = (a, b) => {
      let diff = 0;
      for (let i = 0; i < a.length; i += 4) {
        if (
          Math.abs(a[i] - b[i]) > 24 ||
          Math.abs(a[i + 1] - b[i + 1]) > 24 ||
          Math.abs(a[i + 2] - b[i + 2]) > 24
        ) {
          diff++;
        }
      }
      return diff;
    };

    const rupee = renderGlyph('\u20B9');
    if (!rupee) {
      supported = true;
    } else if (rupee.ink < 12) {
      supported = false;
    } else {
      const rep = renderGlyph('\uFFFD');
      const undef = renderGlyph('\uFFFF');
      const tofu = renderGlyph('\u25A1');
      if (rep && diffPixels(rupee.data, rep.data) < 10) supported = false;
      else if (undef && diffPixels(rupee.data, undef.data) < 10) supported = false;
      else if (tofu && diffPixels(rupee.data, tofu.data) < 10) supported = false;
      else supported = true;
    }
  } catch {
    supported = false;
  }

  if (!createCanvas) {
    rupeeSupportCache.set(fontFamily, supported);
  }
  return supported;
}

export function resolveInrCurrencyPrefix(options = {}) {
  return detectRupeeGlyphSupport(options) ? '₹' : 'Rs.';
}

/**
 * Build M3 chart annotations strictly from deterministic patternEngine candidates,
 * ordered by score descending and bounded by ANNOTATION_STYLE_CONFIG.limits.
 */
export function buildAnnotationsFromPatternEngine(engineResult, options = {}) {
  if (!engineResult || typeof engineResult !== 'object') {
    return {
      source: 'patternEngine',
      zigzag: [],
      horizontalLevels: [],
      trendlines: [],
      channels: [],
      patterns: [],
      signals: []
    };
  }

  const limits = {
    ...ANNOTATION_STYLE_CONFIG.limits,
    ...(options.limits || {})
  };
  const indexOffset = Number.isFinite(options.indexOffset) ? Math.round(options.indexOffset) : 0;
  const globalCandles = Array.isArray(options.candles) ? options.candles : (engineResult.candles || []);
  const precision = Number.isFinite(options.precision) ? options.precision : 2;
  const requestedPrefix = options.currencyPrefix ?? '₹';
  const currencyPrefix = requestedPrefix === '₹'
    ? resolveInrCurrencyPrefix({ fontFamily: options.labelFontFamily, createCanvas: options.createCanvas })
    : requestedPrefix;
  const lang = options.lang || 'zh-CN';
  const lex = getChartAnnotationLexicon(lang);
  const visibleStart = Number.isFinite(options.visibleStart) ? options.visibleStart : null;
  const visibleEnd = Number.isFinite(options.visibleEnd) ? options.visibleEnd : null;
  const selectedIds = Array.isArray(options.selectedIds) && options.selectedIds.length
    ? new Set(options.selectedIds)
    : null;

  const mapAnchor = (anchor) => {
    if (!anchor || !Number.isFinite(anchor.index)) return null;
    const globalIndex = anchor.index + indexOffset;
    const candle = globalCandles[globalIndex];
    return {
      ...anchor,
      index: globalIndex,
      time: candle ? candle.time : anchor.time,
      price: Number(anchor.price)
    };
  };

  const overlapsVisible = (startIdx, endIdx) => {
    if (visibleStart === null || visibleEnd === null) return true;
    const gStart = startIdx + indexOffset;
    const gEnd = endIdx + indexOffset;
    return gEnd >= visibleStart && gStart <= visibleEnd;
  };

  const filterSelected = (list) => {
    if (!Array.isArray(list)) return [];
    return selectedIds ? list.filter((c) => selectedIds.has(c.id)) : list;
  };

  // 1) Horizontal Supports (<= maxSupports) & Resistances (<= maxResistances), ordered by score desc
  // Strictly enforce >= 2 distinct swing touches AND prefer levels with touches inside the visible viewport
  const isMultiTouchLevel = (lvl) =>
    Boolean(lvl && ((Number(lvl.touches) >= 2) || (Array.isArray(lvl.anchors) && lvl.anchors.length >= 2)));
  const hasVisibleAnchor = (lvl) => {
    if (visibleStart === null || visibleEnd === null) return true;
    if (Array.isArray(lvl.anchors) && lvl.anchors.length) {
      return lvl.anchors.some((a) => {
        const gIdx = (a.index ?? 0) + indexOffset;
        return gIdx >= visibleStart - 12 && gIdx <= visibleEnd + 12;
      });
    }
    return overlapsVisible(lvl.startIndex, lvl.endIndex);
  };
  const pickViewportFirstLevels = (list, maxCount) => {
    const inView = list.filter(hasVisibleAnchor);
    const outView = list.filter((l) => !hasVisibleAnchor(l));
    return [...inView, ...outView].slice(0, maxCount);
  };
  const rawSupports = filterSelected(engineResult.supportResistance?.supports || []).filter(isMultiTouchLevel);
  const rawResistances = filterSelected(engineResult.supportResistance?.resistances || []).filter(isMultiTouchLevel);
  // Label in institutional price-proximity order: R1 = nearest resistance above price (ascending), S1 = nearest support below price (descending)
  const topSupports = pickViewportFirstLevels(rawSupports, limits.maxSupports)
    .sort((a, b) => b.price - a.price);
  const topResistances = pickViewportFirstLevels(rawResistances, limits.maxResistances)
    .sort((a, b) => a.price - b.price);

  const horizontalLevels = [];
  topResistances.forEach((r, idx) => {
    const anchors = (r.anchors || []).map(mapAnchor).filter(Boolean);
    const primaryAnchor = mapAnchor(r.priceAnchor || r.endAnchor || anchors[anchors.length - 1]);
    const priceStr = `${currencyPrefix}${formatPrice(r.price, precision)}`;
    horizontalLevels.push({
      id: r.id,
      type: 'resistance',
      role: 'resistance',
      price: r.price,
      bandLow: r.bandLow ?? r.price,
      bandHigh: r.bandHigh ?? r.price,
      startIndex: (r.startIndex ?? 0) + indexOffset,
      endIndex: (r.endIndex ?? Math.max(0, globalCandles.length - 1 - indexOffset)) + indexOffset,
      startTime: primaryAnchor ? (globalCandles[(r.startIndex ?? 0) + indexOffset]?.time ?? r.startTime) : r.startTime,
      endTime: globalCandles[(r.endIndex ?? 0) + indexOffset]?.time ?? r.endTime,
      anchorIndex: primaryAnchor?.index ?? ((r.endIndex ?? 0) + indexOffset),
      anchorTime: primaryAnchor?.time ?? r.endTime,
      anchors,
      strength: idx === 0 ? 'strong' : 'medium',
      touches: r.touches,
      confluence: Boolean(r.confluence),
      score: r.score,
      shortTag: `R${idx + 1}`,
      label: `R${idx + 1} ${priceStr}`
    });
  });

  topSupports.forEach((s, idx) => {
    const anchors = (s.anchors || []).map(mapAnchor).filter(Boolean);
    const primaryAnchor = mapAnchor(s.priceAnchor || s.endAnchor || anchors[anchors.length - 1]);
    const priceStr = `${currencyPrefix}${formatPrice(s.price, precision)}`;
    horizontalLevels.push({
      id: s.id,
      type: 'support',
      role: 'support',
      price: s.price,
      bandLow: s.bandLow ?? s.price,
      bandHigh: s.bandHigh ?? s.price,
      startIndex: (s.startIndex ?? 0) + indexOffset,
      endIndex: (s.endIndex ?? Math.max(0, globalCandles.length - 1 - indexOffset)) + indexOffset,
      startTime: globalCandles[(s.startIndex ?? 0) + indexOffset]?.time ?? s.startTime,
      endTime: globalCandles[(s.endIndex ?? 0) + indexOffset]?.time ?? s.endTime,
      anchorIndex: primaryAnchor?.index ?? ((s.endIndex ?? 0) + indexOffset),
      anchorTime: primaryAnchor?.time ?? s.endTime,
      anchors,
      strength: idx === 0 ? 'strong' : 'medium',
      touches: s.touches,
      confluence: Boolean(s.confluence),
      score: s.score,
      shortTag: `S${idx + 1}`,
      label: `S${idx + 1} ${priceStr}`
    });
  });

  // 2) Trendlines (<= maxTrendlines), preferring in-viewport active trendlines and at most 1 per direction
  const rawTrendlines = filterSelected(engineResult.trendlines || []);
  const visibleTrendlines = rawTrendlines.filter((tl) => overlapsVisible(tl.startIndex, tl.endIndex));
  const tlPool = visibleTrendlines.length ? visibleTrendlines : rawTrendlines;
  const pickedTrendlines = [];
  const seenRoles = new Set();
  for (const tl of tlPool) {
    if (pickedTrendlines.length >= limits.maxTrendlines) break;
    if (seenRoles.has(tl.role) && tlPool.some((other) => other.role !== tl.role)) continue;
    pickedTrendlines.push(tl);
    seenRoles.add(tl.role);
  }

  const trendlines = pickedTrendlines.map((tl) => {
    const startAnchor = mapAnchor(tl.startAnchor || { index: tl.startIndex, time: tl.startTime, price: tl.startPrice });
    const endAnchor = mapAnchor(tl.endAnchor || { index: tl.endIndex, time: tl.endTime, price: tl.endPrice });
    const mappedTouches = (Array.isArray(tl.touchAnchors) && tl.touchAnchors.length ? tl.touchAnchors : [startAnchor, endAnchor])
      .map(mapAnchor)
      .filter(Boolean);
    const isUp = tl.role === 'support';
    return {
      id: tl.id,
      type: isUp ? 'uptrend' : 'downtrend',
      role: tl.role,
      startIndex: startAnchor.index,
      startTime: startAnchor.time,
      startPrice: startAnchor.price,
      endIndex: endAnchor.index,
      endTime: endAnchor.time,
      endPrice: endAnchor.price,
      startAnchor,
      endAnchor,
      anchors: mappedTouches.length >= 2 ? mappedTouches : [startAnchor, endAnchor],
      touchAnchors: mappedTouches,
      slope: tl.slope,
      touches: tl.touches,
      extendRight: true,
      extendBars: limits.maxRayExtendBars,
      score: tl.score,
      label: isUp ? lex.uptrendLine : lex.downtrendLine
    };
  });

  // 0) Mandatory Red ZigZag Swing Polyline (always Layer 1 on every chart)
  const rawSwings = Array.isArray(engineResult.zigzag) && engineResult.zigzag.length
    ? engineResult.zigzag
    : (Array.isArray(engineResult.swings) ? engineResult.swings : []);
  const zigzag = rawSwings.map(mapAnchor).filter(Boolean);

  // 2b) Parallel Channels (<= maxChannels = 1)
  const rawChannelsAll = Array.isArray(engineResult.channels) ? engineResult.channels : [];
  const rawChannelsSel = selectedIds ? rawChannelsAll.filter((c) => selectedIds.has(c.id)) : rawChannelsAll;
  const effectiveChannels = rawChannelsSel.length ? rawChannelsSel : rawChannelsAll;
  const visibleChannels = effectiveChannels.filter((ch) => overlapsVisible(ch.startIndex, ch.endIndex));
  const pickedChannels = (visibleChannels.length ? visibleChannels : effectiveChannels).slice(0, limits.maxChannels ?? 1);
  const channels = pickedChannels.map((ch) => {
    const mappedPoints = (ch.points || []).map(mapAnchor).filter(Boolean);
    return {
      id: ch.id,
      type: ch.type,
      bias: ch.bias || 'neutral',
      label: lex.patterns[ch.type] || lex.parallelChannel,
      startIndex: (ch.startIndex ?? 0) + indexOffset,
      endIndex: (ch.endIndex ?? 0) + indexOffset,
      upper: ch.upper || null,
      lower: ch.lower || null,
      points: mappedPoints,
      extendBars: Math.min(10, limits.maxRayExtendBars),
      score: ch.score
    };
  });

  // 3) Patterns + Consolidation Boxes combined (<= maxPatterns), ranked strictly by score descending
  const rawPatterns = filterSelected(engineResult.patterns || []).map((p) => ({
    ...p,
    _sourceKind: 'pattern'
  }));
  const rawBoxes = filterSelected(engineResult.boxRanges || []).map((b) => ({
    ...b,
    _sourceKind: 'box'
  }));
  const combinedStructures = [...rawPatterns, ...rawBoxes].sort((a, b) => {
    const diff = (b.score ?? 0) - (a.score ?? 0);
    if (Math.abs(diff) > 1e-9) return diff;
    return String(a.id || '').localeCompare(String(b.id || ''));
  });
  const visibleStructures = combinedStructures.filter((st) => overlapsVisible(st.startIndex, st.endIndex));
  const pickedStructures = (visibleStructures.length ? visibleStructures : combinedStructures).slice(0, limits.maxPatterns);

  const patterns = pickedStructures.map((st) => {
    const patType = st._sourceKind === 'box' ? 'box_range' : st.type;
    const displayName = lex.patterns[patType] || st.name || st.label || patType;
    if (st._sourceKind === 'box') {
      const upperAnchor = mapAnchor(st.upperAnchor);
      const lowerAnchor = mapAnchor(st.lowerAnchor);
      const startIndex = st.startIndex + indexOffset;
      const endIndex = st.endIndex + indexOffset;
      return {
        id: st.id,
        kind: 'box',
        type: 'box_range',
        name: displayName,
        label: displayName,
        bias: st.bias || 'neutral',
        startIndex,
        endIndex,
        startTime: globalCandles[startIndex]?.time ?? st.startTime,
        endTime: globalCandles[endIndex]?.time ?? st.endTime,
        upperBound: st.upperBound,
        lowerBound: st.lowerBound,
        upperAnchor,
        lowerAnchor,
        anchors: [upperAnchor, lowerAnchor].filter(Boolean),
        points: [upperAnchor, lowerAnchor].filter(Boolean),
        score: st.score
      };
    }

    const mappedPoints = (st.points || []).map(mapAnchor).filter(Boolean);
    const isTriangle = st.type && st.type.includes('triangle');
    const isFlag = st.type === 'bull_flag' || st.type === 'bear_flag';
    const isHS = st.type === 'head_and_shoulders_top' || st.type === 'head_and_shoulders_bottom';
    const isDouble = st.type === 'double_bottom' || st.type === 'double_top';
    const kind = isTriangle ? 'triangle' : isFlag ? 'flag' : isHS ? 'head_and_shoulders' : isDouble ? 'double' : 'polyline';
    return {
      id: st.id,
      kind,
      type: st.type,
      name: displayName,
      label: displayName,
      bias: st.bias || 'neutral',
      startIndex: st.startIndex + indexOffset,
      endIndex: st.endIndex + indexOffset,
      startTime: globalCandles[st.startIndex + indexOffset]?.time ?? st.startTime,
      endTime: globalCandles[st.endIndex + indexOffset]?.time ?? st.endTime,
      necklinePrice: st.necklinePrice ?? null,
      targetPrice: st.targetPrice ?? null,
      currencyPrefix,
      points: mappedPoints,
      anchors: mappedPoints,
      score: st.score
    };
  });

  // 4) Divergence Signal Markers (<= maxSignals = 2)
  const rawDivergences = filterSelected(engineResult.divergences || []);
  const visibleDivs = rawDivergences.filter((d) => overlapsVisible(d.startIndex, d.endIndex));
  const pickedDivs = (visibleDivs.length ? visibleDivs : rawDivergences).slice(0, limits.maxSignals);

  const signals = pickedDivs.map((d) => {
    const startAnchor = mapAnchor(d.startAnchor);
    const endAnchor = mapAnchor(d.endAnchor);
    const isBull = d.bias === 'bullish';
    return {
      id: d.id,
      type: d.type,
      kind: isBull ? 'bull_div' : 'bear_div',
      bias: d.bias,
      index: endAnchor.index,
      time: endAnchor.time,
      price: endAnchor.price,
      startAnchor,
      endAnchor,
      anchors: [startAnchor, endAnchor],
      score: d.score,
      label: isBull ? lex.bullDiv : lex.bearDiv
    };
  });

  return {
    source: 'patternEngine',
    zigzag,
    horizontalLevels,
    trendlines,
    channels,
    patterns,
    signals
  };
}

function drawRoundedRectBitmap(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

/**
 * Native Lightweight Charts v5.2.1 Series Primitive renderer for AI annotations.
 */
export class AIAnnotationSeriesPrimitive {
  constructor(options = {}) {
    this._chart = null;
    this._series = null;
    this._requestUpdate = null;

    this._annotations = null;
    this._visible = true;
    this._theme = options.theme === 'dark' ? 'dark' : 'light';
    this._lang = options.lang || 'zh-CN';
    this._currencyPrefix = options.currencyPrefix ?? '';
    this._precision = options.precision ?? 2;
    this._layers = {
      zigzag: true,
      horizontalLevels: true,
      trendlines: true,
      patterns: true,
      patternTriangles: true,
      patternBox: true,
      patternFlags: true,
      patternReversals: true,
      signals: true,
      ...(options.layers || {})
    };
    this._highlightPrice = null;
    this._lastLayout = null;
    this._getLatestBarIndex = typeof options.getLatestBarIndex === 'function' ? options.getLatestBarIndex : null;

    this._paneView = {
      zOrder: () => 'top',
      renderer: () => ({
        draw: (target) => {
          target.useBitmapCoordinateSpace((scope) => this._drawBitmap(scope));
        }
      })
    };
  }

  attached({ chart, series, requestUpdate }) {
    this._chart = chart;
    this._series = series;
    this._requestUpdate = requestUpdate;
  }

  detached() {
    this._chart = null;
    this._series = null;
    this._requestUpdate = null;
  }

  updateAllViews() {
    // Coordinates are evaluated dynamically against live timeScale/series on every draw frame
    // so pan, zoom, and resize automatically stay 100% locked to data coordinates.
  }

  paneViews() {
    return [this._paneView];
  }

  setAnnotations(annotations, opts = {}) {
    this._annotations = annotations || null;
    if (opts.theme) this._theme = opts.theme === 'dark' ? 'dark' : 'light';
    if (opts.lang) this._lang = opts.lang;
    if (opts.currencyPrefix !== undefined) this._currencyPrefix = opts.currencyPrefix;
    if (Number.isFinite(opts.precision)) this._precision = opts.precision;
    if (opts.layers) this._layers = { ...this._layers, ...opts.layers };
    if (typeof opts.visible === 'boolean') this._visible = opts.visible;
    this._requestUpdate?.();
  }

  setLanguage(lang) {
    this._lang = lang || 'zh-CN';
    this._requestUpdate?.();
  }

  setVisible(visible) {
    this._visible = Boolean(visible);
    this._requestUpdate?.();
  }

  setTheme(theme) {
    this._theme = theme === 'dark' ? 'dark' : 'light';
    this._requestUpdate?.();
  }

  setLayers(layers) {
    if (layers && typeof layers === 'object') {
      this._layers = { ...this._layers, ...layers };
    }
    this._requestUpdate?.();
  }

  getLayers() {
    return { ...this._layers };
  }

  _isPatternVisible(pat) {
    if (!pat) return false;
    const type = String(pat.type || '');
    const kind = String(pat.kind || '');
    if (kind === 'box' || type === 'box_range') {
      return this._layers.patternBox !== false;
    }
    if (kind === 'triangle' || type.includes('triangle')) {
      return this._layers.patternTriangles !== false;
    }
    if (kind === 'flag' || type.includes('flag')) {
      return this._layers.patternFlags !== false;
    }
    return this._layers.patternReversals !== false;
  }

  setPrecision(precision) {
    if (Number.isFinite(precision)) this._precision = precision;
    this._requestUpdate?.();
  }

  setHighlightPrice(price) {
    this._highlightPrice = Number.isFinite(price) ? price : null;
    this._requestUpdate?.();
  }

  clear() {
    this._annotations = null;
    this._highlightPrice = null;
    this._lastLayout = null;
    this._requestUpdate?.();
  }

  getLastRenderedLayout() {
    return this._lastLayout;
  }

  _coordX(anchor) {
    if (!this._chart || !anchor) return null;
    const ts = this._chart.timeScale();
    if (anchor.time !== undefined && anchor.time !== null && typeof ts.timeToCoordinate === 'function') {
      const x = ts.timeToCoordinate(anchor.time);
      if (x !== null && x !== undefined && Number.isFinite(Number(x))) return Number(x);
    }
    if (Number.isFinite(anchor.index) && typeof ts.logicalToCoordinate === 'function') {
      const lx = ts.logicalToCoordinate(anchor.index);
      if (lx !== null && lx !== undefined && Number.isFinite(Number(lx))) return Number(lx);
    }
    return null;
  }

  _logicalX(logicalIndex) {
    if (!this._chart || !Number.isFinite(logicalIndex)) return null;
    const ts = this._chart.timeScale();
    if (typeof ts.logicalToCoordinate !== 'function') return null;
    const x = ts.logicalToCoordinate(logicalIndex);
    return x !== null && x !== undefined && Number.isFinite(Number(x)) ? Number(x) : null;
  }

  _coordY(price) {
    if (!this._series || !Number.isFinite(price)) return null;
    const y = this._series.priceToCoordinate(price);
    return y !== null && y !== undefined && Number.isFinite(Number(y)) ? Number(y) : null;
  }

  _getLatestCandleIndex(ann) {
    if (this._getLatestBarIndex) {
      try {
        const idx = this._getLatestBarIndex();
        if (Number.isFinite(idx) && idx >= 0) return idx;
      } catch { /* ignore */ }
    }
    if (Array.isArray(this._candles) && this._candles.length > 0) {
      return this._candles.length - 1;
    }
    if (typeof this._series?.data === 'function') {
      try {
        const data = this._series.data();
        if (Array.isArray(data) && data.length > 0) return data.length - 1;
      } catch { /* ignore */ }
    }
    if (Number.isFinite(ann?.meta?.candleCount) && ann.meta.candleCount > 0) {
      return ann.meta.candleCount - 1;
    }
    if (Array.isArray(ann?.zigzag) && ann.zigzag.length > 0) {
      const lastZ = ann.zigzag[ann.zigzag.length - 1];
      if (Number.isFinite(lastZ?.index) && lastZ.index >= 0) return lastZ.index;
    }
    return null;
  }

  _drawAnchorDot(ctx, mx, my, ringColor, centerFill, hRatio, vRatio) {
    const rCss = ANNOTATION_STYLE_CONFIG.geometry.anchorDotRadiusCss;
    const bx = mx * hRatio;
    const by = my * vRatio;
    const scale = Math.min(hRatio, vRatio);
    const br = Math.max(2.4, rCss * scale);
    ctx.save();
    ctx.beginPath();
    ctx.arc(bx, by, br + 1.5 * scale, 0, Math.PI * 2);
    ctx.fillStyle = ringColor;
    ctx.globalAlpha = 0.18;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(bx, by, br, 0, Math.PI * 2);
    ctx.fillStyle = centerFill;
    ctx.fill();
    ctx.lineWidth = Math.max(1.4, 1.8 * scale);
    ctx.strokeStyle = ringColor;
    ctx.stroke();
    ctx.restore();
  }

  _drawBitmap(scope) {
    if (!this._visible || !this._annotations || !this._chart || !this._series) {
      this._lastLayout = null;
      return;
    }

    const { context: ctx, bitmapSize, mediaSize, horizontalPixelRatio: hRatio, verticalPixelRatio: vRatio } = scope;
    const plotW = mediaSize.width;
    const plotH = mediaSize.height;
    if (plotW <= 10 || plotH <= 10) return;

    const palette = ANNOTATION_STYLE_CONFIG.palette[this._theme] || ANNOTATION_STYLE_CONFIG.palette.light;
    const geomCfg = ANNOTATION_STYLE_CONFIG.geometry;
    const limits = ANNOTATION_STYLE_CONFIG.limits;
    const ann = this._annotations;
    const lex = getChartAnnotationLexicon(this._lang);

    const layout = {
      mediaSize: { width: plotW, height: plotH },
      bitmapSize: { width: bitmapSize.width, height: bitmapSize.height },
      horizontalPixelRatio: hRatio,
      verticalPixelRatio: vRatio,
      zigzagCount: 0,
      horizontalLevels: [],
      trendlines: [],
      channels: [],
      patterns: [],
      signals: [],
      labels: []
    };

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, bitmapSize.width, bitmapSize.height);
    ctx.clip();

    const pendingAnchorDots = [];

    // ----------------------------------------------------------------------
    // 0. Mandatory Red ZigZag Swing Polyline (波段高低点红色折线 + 实时末端延伸)
    // ----------------------------------------------------------------------
    if (this._layers.zigzag !== false && Array.isArray(ann.zigzag) && ann.zigzag.length >= 2) {
      const zPts = ann.zigzag
        .map((p) => ({
          ...p,
          mediaX: this._coordX(p),
          mediaY: this._coordY(p.price)
        }))
        .filter((p) => p.mediaX !== null && p.mediaY !== null);

      if (zPts.length >= 2) {
        const zBw = Math.max(1.5, Math.round((geomCfg.zigzagLineWidthCss || 1.85) * Math.min(hRatio, vRatio)));
        // Partition confirmed backbone vs trailing developing live leg(s)
        let firstProvIdx = zPts.findIndex((p) => Boolean(p.isProvisional));
        if (firstProvIdx === -1) firstProvIdx = zPts.length;
        const confirmedEndIdx = Math.max(0, firstProvIdx - 1);

        ctx.save();
        ctx.strokeStyle = palette.zigzagLine;
        ctx.lineWidth = zBw;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';

        // 0a. Solid confirmed swing polyline
        if (confirmedEndIdx >= 1) {
          ctx.globalAlpha = 0.94;
          ctx.setLineDash([]);
          ctx.beginPath();
          for (let i = 0; i <= confirmedEndIdx; i++) {
            const bx = zPts[i].mediaX * hRatio;
            const by = zPts[i].mediaY * vRatio;
            if (i === 0) ctx.moveTo(bx, by);
            else ctx.lineTo(bx, by);
          }
          ctx.stroke();
        }

        // 0b. Continuous live developing tail extending right onto the latest candle
        if (firstProvIdx < zPts.length) {
          const tailStart = Math.max(0, firstProvIdx - 1);
          ctx.globalAlpha = 0.86;
          ctx.setLineDash([Math.round(6 * hRatio), Math.round(4 * hRatio)]);
          ctx.beginPath();
          for (let i = tailStart; i < zPts.length; i++) {
            const bx = zPts[i].mediaX * hRatio;
            const by = zPts[i].mediaY * vRatio;
            if (i === tailStart) ctx.moveTo(bx, by);
            else ctx.lineTo(bx, by);
          }
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // 0c. Crisp vertex markers: filled dots for confirmed pivots, hollow ring for live endpoint
        const dotR = Math.max(2, 2.2 * Math.min(hRatio, vRatio));
        const liveR = Math.max(2.6, 2.8 * Math.min(hRatio, vRatio));
        for (const p of zPts) {
          if (p.mediaX < -4 || p.mediaX > plotW + 4 || p.mediaY < -4 || p.mediaY > plotH + 4) continue;
          const bx = p.mediaX * hRatio;
          const by = p.mediaY * vRatio;
          if (p.isProvisional) {
            ctx.globalAlpha = 0.92;
            ctx.fillStyle = palette.bgSurface || (this._theme === 'dark' ? '#131722' : '#ffffff');
            ctx.strokeStyle = palette.zigzagLine;
            ctx.lineWidth = Math.max(1.4, 1.5 * Math.min(hRatio, vRatio));
            ctx.beginPath();
            ctx.arc(bx, by, liveR, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          } else {
            ctx.globalAlpha = 0.94;
            ctx.fillStyle = palette.zigzagDot;
            ctx.beginPath();
            ctx.arc(bx, by, dotR, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();
        layout.zigzagCount = zPts.length;
      }
    }

    // ----------------------------------------------------------------------
    // 1. Multi-Touch Horizontal Support & Resistance Lines (max 2 each)
    //    Starts at the first confirmed swing touch (never full-width from the left edge)
    //    and extends rightward past the latest candle with ~7 bars forward projection.
    // ----------------------------------------------------------------------
    if (this._layers.horizontalLevels !== false && Array.isArray(ann.horizontalLevels)) {
      const supports = ann.horizontalLevels
        .filter((l) => l.type === 'support' && ((l.touches ?? 0) >= 2 || (l.anchors?.length ?? 0) >= 2))
        .slice(0, limits.maxSupports);
      const resistances = ann.horizontalLevels
        .filter((l) => l.type === 'resistance' && ((l.touches ?? 0) >= 2 || (l.anchors?.length ?? 0) >= 2))
        .slice(0, limits.maxResistances);
      const levelsToDraw = [...resistances, ...supports];
      const usedInlineTagYs = [];

      // Precompute rightward projection target: latest candle + ~7 bars forward breathing space
      const latestCandleIdx = this._getLatestCandleIndex(ann);
      const latestBarMediaX = latestCandleIdx !== null ? this._logicalX(latestCandleIdx) : null;
      const prevBarMediaX = latestCandleIdx !== null && latestCandleIdx >= 1 ? this._logicalX(latestCandleIdx - 1) : null;
      const estBarStep = (latestBarMediaX !== null && prevBarMediaX !== null && latestBarMediaX > prevBarMediaX)
        ? Math.max(4, Math.min(18, latestBarMediaX - prevBarMediaX))
        : 8;
      const forwardLogicalX = latestCandleIdx !== null ? this._logicalX(latestCandleIdx + 7) : null;
      const liveForwardEndX = forwardLogicalX !== null
        ? forwardLogicalX
        : (latestBarMediaX !== null ? latestBarMediaX + estBarStep * 7 : null);

      for (const lvl of levelsToDraw) {
        const my = this._coordY(lvl.price);
        if (my === null || my < 4 || my > plotH - 4) continue;

        const isRes = lvl.type === 'resistance';
        const lineColor = isRes ? palette.resistanceLine : palette.supportLine;
        const zoneFill = isRes ? palette.resistanceZoneFill : palette.supportZoneFill;
        const zoneEdge = isRes ? palette.resistanceZoneEdge : palette.supportZoneEdge;
        const labelBg = isRes ? palette.resistanceLabelBg : palette.supportLabelBg;
        const labelText = isRes ? palette.resistanceLabelText : palette.supportLabelText;

        // Resolve exact X positions of every confirmed multi-touch anchor
        const anchorCoords = [];
        for (const anc of Array.isArray(lvl.anchors) ? lvl.anchors : []) {
          const ax = this._coordX(anc);
          if (ax !== null) {
            const ay = this._coordY(anc.price);
            anchorCoords.push({ mx: ax, my: ay !== null ? ay : my });
          }
        }

        const visibleAnchors = anchorCoords.filter((a) => a.mx >= -24 && a.mx <= plotW + 24);
        let firstMediaX;
        let lastMediaX;
        if (visibleAnchors.length >= 2) {
          // Start strictly at the first visible confirmed swing high/low
          firstMediaX = Math.min(...visibleAnchors.map((a) => a.mx));
          lastMediaX = Math.max(...visibleAnchors.map((a) => a.mx));
        } else if (visibleAnchors.length === 1) {
          // Only one touch is in the current viewport (older touch is off-screen left):
          // start slightly left of the visible anchor rather than crossing the entire left half
          const vx = visibleAnchors[0].mx;
          const rawFirst = Math.min(...anchorCoords.map((a) => a.mx));
          const rawLast = Math.max(...anchorCoords.map((a) => a.mx));
          firstMediaX = rawFirst < vx ? Math.max(4, vx - 48) : vx;
          lastMediaX = rawLast > vx ? Math.min(plotW - 16, vx + 48) : vx;
        } else if (anchorCoords.length > 0) {
          // All confirmed touches are outside the current viewport — do not draw a floating full-width line
          continue;
        } else {
          firstMediaX = this._coordX({ index: lvl.startIndex, time: lvl.startTime });
          lastMediaX = this._coordX({ index: lvl.endIndex, time: lvl.endTime });
        }

        if (firstMediaX === null || lastMediaX === null) continue;
        if (lastMediaX < firstMediaX) {
          const tmp = firstMediaX;
          firstMediaX = lastMediaX;
          lastMediaX = tmp;
        }

        // Extend rightward from the confirmed touches through the latest candle + ~7 bars forward projection
        const projectedEndX = liveForwardEndX !== null
          ? Math.max(lastMediaX + 28, liveForwardEndX)
          : lastMediaX + 120;

        // Skip segments completely outside the visible plot viewport
        if (projectedEndX < 0 || firstMediaX > plotW) continue;

        const segStartMediaX = Math.max(4, firstMediaX - 6);
        const segEndMediaX = Math.min(plotW - 10, Math.max(segStartMediaX + 24, projectedEndX));
        if (segEndMediaX - segStartMediaX < 10) continue;

        // Subtle bounded supply/demand zone band strictly between first and last touch
        const hasBand = Number.isFinite(lvl.bandLow) && Number.isFinite(lvl.bandHigh) && lvl.bandHigh > lvl.bandLow;
        if (hasBand) {
          const yHigh = this._coordY(lvl.bandHigh);
          const yLow = this._coordY(lvl.bandLow);
          if (yHigh !== null && yLow !== null) {
            const topB = Math.max(0, Math.round(Math.min(yHigh, yLow) * vRatio));
            const botB = Math.min(bitmapSize.height, Math.round(Math.max(yHigh, yLow) * vRatio));
            const hB = Math.max(3, Math.min(Math.round(22 * vRatio), botB - topB));
            const zoneX1 = Math.round(segStartMediaX * hRatio);
            const zoneX2 = Math.round(segEndMediaX * hRatio);
            const zoneW = Math.max(1, zoneX2 - zoneX1);
            ctx.fillStyle = zoneFill;
            ctx.fillRect(zoneX1, topB, zoneW, hB);

            ctx.save();
            ctx.strokeStyle = zoneEdge;
            ctx.lineWidth = Math.max(1, Math.round(0.75 * vRatio));
            ctx.beginPath();
            ctx.moveTo(zoneX1, topB + 0.5);
            ctx.lineTo(zoneX2, topB + 0.5);
            ctx.moveTo(zoneX1, topB + hB - 0.5);
            ctx.lineTo(zoneX2, topB + hB - 0.5);
            ctx.stroke();
            ctx.restore();
          }
        }

        const isHighlight = this._highlightPrice !== null && Math.abs(lvl.price - this._highlightPrice) < 1e-6;
        const lineCss = isHighlight ? 2.2 : (lvl.strength === 'strong' ? geomCfg.strongLineWidthCss : geomCfg.lineWidthCss);
        const bw = Math.max(1, Math.min(Math.round(2.2 * vRatio), Math.round(lineCss * vRatio)));
        const by = snapBitmapCoord(my, vRatio, bw);
        const bx1 = Math.round(segStartMediaX * hRatio);
        const bx2 = Math.round(segEndMediaX * hRatio);

        ctx.save();
        ctx.strokeStyle = lineColor;
        ctx.lineWidth = bw;
        if (lvl.strength !== 'strong') {
          ctx.setLineDash([Math.round(5 * hRatio), Math.round(4 * hRatio)]);
        }
        ctx.beginPath();
        ctx.moveTo(bx1, by);
        ctx.lineTo(bx2, by);
        ctx.stroke();
        ctx.restore();

        // Mark every confirmed swing high/low anchor connected by this horizontal line
        for (const ac of anchorCoords) {
          if (ac.mx >= 4 && ac.mx <= plotW - 10) {
            pendingAnchorDots.push({ mx: ac.mx, my, fill: lineColor });
          }
        }

        // Draw compact price badge anchored directly at the segment's right end (avoids full-width look)
        const tagText = lvl.label || `${isRes ? 'R' : 'S'} ${formatPrice(lvl.price, this._precision)}`;
        let tagY = isRes ? my - 12 : my + 12;
        for (const prevY of usedInlineTagYs) {
          if (Math.abs(tagY - prevY) < 20) {
            tagY = isRes ? prevY - 21 : prevY + 21;
          }
        }
        tagY = Math.max(14, Math.min(plotH - 14, tagY));
        usedInlineTagYs.push(tagY);

        this._drawBoundedLevelTag(
          ctx,
          tagText,
          segEndMediaX,
          tagY,
          labelBg,
          labelText,
          plotW,
          plotH,
          hRatio,
          vRatio
        );

        layout.horizontalLevels.push({
          id: lvl.id,
          type: lvl.type,
          price: lvl.price,
          mediaY: my,
          bitmapY: by,
          startMediaX: segStartMediaX,
          endMediaX: segEndMediaX,
          anchorCount: anchorCoords.length
        });

        layout.labels.push({
          id: lvl.id,
          text: tagText,
          targetY: my,
          y: tagY,
          x: segEndMediaX
        });
      }
    }

    // ----------------------------------------------------------------------
    // 2. Classic Continuation & Reversal Patterns (Box, Triangle, Flag, W/M, H&S)
    // ----------------------------------------------------------------------
    const anyPatternSubEnabled =
      this._layers.patternTriangles !== false ||
      this._layers.patternBox !== false ||
      this._layers.patternFlags !== false ||
      this._layers.patternReversals !== false;
    if (anyPatternSubEnabled && Array.isArray(ann.patterns)) {
      const patternsToDraw = ann.patterns
        .filter((pat) => this._isPatternVisible(pat))
        .slice(0, limits.maxPatterns);
      const bw = Math.max(1, Math.round(geomCfg.strongLineWidthCss * Math.min(hRatio, vRatio)));

      for (const pat of patternsToDraw) {
        const resolvedPatTitle = lex.patterns[pat.type] || (pat.kind === 'box' ? lex.patterns.box_range : null) || pat.label || pat.name || '';
        if (pat.kind === 'box') {
          const x1 = this._coordX({ index: pat.startIndex, time: pat.startTime });
          const x2 = this._coordX({ index: pat.endIndex, time: pat.endTime });
          const yTop = this._coordY(pat.upperBound);
          const yBot = this._coordY(pat.lowerBound);
          if (x1 === null || x2 === null || yTop === null || yBot === null) continue;

          const leftM = Math.max(0, Math.min(x1, x2));
          const rightM = Math.min(plotW, Math.max(x1, x2));
          const topM = Math.max(0, Math.min(yTop, yBot));
          const botM = Math.min(plotH, Math.max(yTop, yBot));
          if (rightM - leftM < 4 || botM - topM < 4) continue;

          const bx = snapBitmapCoord(leftM, hRatio, bw);
          const by = snapBitmapCoord(topM, vRatio, bw);
          const bx2 = snapBitmapCoord(rightM, hRatio, bw);
          const by2 = snapBitmapCoord(botM, vRatio, bw);

          ctx.save();
          ctx.fillStyle = palette.patternFill;
          ctx.fillRect(bx, by, bx2 - bx, by2 - by);

          // Red top resistance boundary + Green bottom support boundary (per screenshot 6)
          ctx.lineWidth = bw;
          ctx.strokeStyle = palette.patternUpper;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(bx2, by);
          ctx.stroke();

          ctx.strokeStyle = palette.patternLower;
          ctx.beginPath();
          ctx.moveTo(bx, by2);
          ctx.lineTo(bx2, by2);
          ctx.stroke();

          // Subtle vertical side hairlines
          ctx.strokeStyle = palette.patternLine;
          ctx.globalAlpha = 0.28;
          ctx.setLineDash([Math.round(4 * hRatio), Math.round(4 * hRatio)]);
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(bx, by2);
          ctx.moveTo(bx2, by);
          ctx.lineTo(bx2, by2);
          ctx.stroke();
          ctx.restore();

          // Breakout arrow at top-right of rectangle box
          const isBearBox = pat.bias === 'bearish';
          const arrowStartX = Math.min(plotW - 28, rightM + 4);
          const arrowStartY = isBearBox ? botM - 2 : topM + 2;
          const arrowEndX = Math.min(plotW - 14, arrowStartX + 18);
          const arrowEndY = isBearBox ? Math.min(plotH - 12, arrowStartY + 24) : Math.max(12, arrowStartY - 24);
          this._drawBreakoutArrow(ctx, arrowStartX, arrowStartY, arrowEndX, arrowEndY, isBearBox ? palette.signalBear : palette.signalBull, hRatio, vRatio);

          const renderedAnchors = [];
          for (const anc of pat.anchors || []) {
            const ax = this._coordX(anc);
            const ay = this._coordY(anc.price);
            if (ax !== null && ay !== null) {
              if (ax >= 0 && ax <= plotW && ay >= 0 && ay <= plotH) {
                pendingAnchorDots.push({ mx: ax, my: ay, fill: palette.patternLine });
              }
              renderedAnchors.push({ index: anc.index, price: anc.price, mediaX: ax, mediaY: ay });
            }
          }

          this._drawInlineTag(ctx, resolvedPatTitle, (leftM + rightM) * 0.5, Math.max(14, topM - 13), palette.patternGlassBg, palette.patternLabelText, plotW - 104, plotH, hRatio, vRatio, palette.patternLine);

          layout.patterns.push({
            id: pat.id,
            kind: 'box',
            leftMediaX: leftM,
            rightMediaX: rightM,
            topMediaY: topM,
            bottomMediaY: botM,
            anchors: renderedAnchors
          });
        } else if (Array.isArray(pat.points) && pat.points.length >= 2) {
          const pts = pat.points
            .map((p) => ({
              ...p,
              mediaX: this._coordX(p),
              mediaY: this._coordY(p.price)
            }))
            .filter((p) => p.mediaX !== null && p.mediaY !== null);
          if (pts.length < 2) continue;

          ctx.save();
          ctx.lineWidth = bw;
          ctx.lineJoin = 'round';
          ctx.lineCap = 'round';

          if (pat.kind === 'triangle' && pts.length === 4) {
            // [upper_start, upper_end, lower_start, lower_end]
            const [u1, u2, l1, l2] = pts;
            ctx.fillStyle = palette.patternFill;
            ctx.beginPath();
            ctx.moveTo(u1.mediaX * hRatio, u1.mediaY * vRatio);
            ctx.lineTo(u2.mediaX * hRatio, u2.mediaY * vRatio);
            ctx.lineTo(l2.mediaX * hRatio, l2.mediaY * vRatio);
            ctx.lineTo(l1.mediaX * hRatio, l1.mediaY * vRatio);
            ctx.closePath();
            ctx.fill();

            // Red upper resistance convergence line
            const upperClip = clipSegmentToRect(u1.mediaX, u1.mediaY, u2.mediaX, u2.mediaY, 0, 0, plotW, plotH);
            if (upperClip) {
              ctx.strokeStyle = palette.patternUpper;
              ctx.beginPath();
              ctx.moveTo(snapBitmapCoord(upperClip.x1, hRatio, bw), snapBitmapCoord(upperClip.y1, vRatio, bw));
              ctx.lineTo(snapBitmapCoord(upperClip.x2, hRatio, bw), snapBitmapCoord(upperClip.y2, vRatio, bw));
              ctx.stroke();
            }
            // Green lower support convergence line
            const lowerClip = clipSegmentToRect(l1.mediaX, l1.mediaY, l2.mediaX, l2.mediaY, 0, 0, plotW, plotH);
            if (lowerClip) {
              ctx.strokeStyle = palette.patternLower;
              ctx.beginPath();
              ctx.moveTo(snapBitmapCoord(lowerClip.x1, hRatio, bw), snapBitmapCoord(lowerClip.y1, vRatio, bw));
              ctx.lineTo(snapBitmapCoord(lowerClip.x2, hRatio, bw), snapBitmapCoord(lowerClip.y2, vRatio, bw));
              ctx.stroke();
            }

            const endX = Math.max(u2.mediaX, l2.mediaX);
            const midY = (u2.mediaY + l2.mediaY) * 0.5;
            if (pat.bias === 'bullish' || pat.bias === 'bearish') {
              const isBull = pat.bias === 'bullish';
              this._drawBreakoutArrow(
                ctx,
                Math.min(plotW - 28, endX + 4),
                midY,
                Math.min(plotW - 12, endX + 22),
                isBull ? Math.max(12, midY - 26) : Math.min(plotH - 12, midY + 26),
                isBull ? palette.signalBull : palette.signalBear,
                hRatio,
                vRatio
              );
            }
          } else if (pat.kind === 'flag' && pts.length === 5) {
            // Flagpole + parallel flag channel
            const poleStart = pts.find((p) => p.role === 'pole_start') || pts[0];
            const u1 = pts.find((p) => p.role === 'upper_start') || pts[1];
            const l1 = pts.find((p) => p.role === 'lower_start') || pts[2];
            const u2 = pts.find((p) => p.role === 'upper_end') || pts[3];
            const l2 = pts.find((p) => p.role === 'lower_end') || pts[4];
            const isBullFlag = pat.type === 'bull_flag';
            const poleEnd = isBullFlag ? u1 : l1;

            // Bold Flagpole (旗杆)
            ctx.strokeStyle = isBullFlag ? palette.signalBull : palette.signalBear;
            ctx.lineWidth = Math.max(2, Math.round(2.4 * Math.min(hRatio, vRatio)));
            ctx.beginPath();
            ctx.moveTo(poleStart.mediaX * hRatio, poleStart.mediaY * vRatio);
            ctx.lineTo(poleEnd.mediaX * hRatio, poleEnd.mediaY * vRatio);
            ctx.stroke();

            // Flag shaded body (旗面)
            ctx.fillStyle = palette.channelFill;
            ctx.beginPath();
            ctx.moveTo(u1.mediaX * hRatio, u1.mediaY * vRatio);
            ctx.lineTo(u2.mediaX * hRatio, u2.mediaY * vRatio);
            ctx.lineTo(l2.mediaX * hRatio, l2.mediaY * vRatio);
            ctx.lineTo(l1.mediaX * hRatio, l1.mediaY * vRatio);
            ctx.closePath();
            ctx.fill();

            ctx.lineWidth = bw;
            ctx.strokeStyle = palette.patternUpper;
            ctx.beginPath();
            ctx.moveTo(u1.mediaX * hRatio, u1.mediaY * vRatio);
            ctx.lineTo(u2.mediaX * hRatio, u2.mediaY * vRatio);
            ctx.stroke();

            ctx.strokeStyle = palette.patternLower;
            ctx.beginPath();
            ctx.moveTo(l1.mediaX * hRatio, l1.mediaY * vRatio);
            ctx.lineTo(l2.mediaX * hRatio, l2.mediaY * vRatio);
            ctx.stroke();

            const breakX = Math.max(u2.mediaX, l2.mediaX);
            const breakY = isBullFlag ? u2.mediaY : l2.mediaY;
            this._drawBreakoutArrow(
              ctx,
              Math.min(plotW - 28, breakX + 4),
              breakY,
              Math.min(plotW - 12, breakX + 22),
              isBullFlag ? Math.max(12, breakY - 28) : Math.min(plotH - 12, breakY + 28),
              isBullFlag ? palette.signalBull : palette.signalBear,
              hRatio,
              vRatio
            );
          } else {
            // Reversal Polylines: Double Bottom (W底), Double Top (M头), H&S Top/Bottom
            ctx.strokeStyle = palette.patternLine;
            ctx.lineWidth = Math.max(1.5, Math.round(2.0 * Math.min(hRatio, vRatio)));
            ctx.beginPath();
            for (let i = 0; i < pts.length; i++) {
              const bx = snapBitmapCoord(pts[i].mediaX, hRatio, bw);
              const by = snapBitmapCoord(pts[i].mediaY, vRatio, bw);
              if (i === 0) ctx.moveTo(bx, by);
              else ctx.lineTo(bx, by);
            }
            ctx.stroke();

            // Necklines intentionally omitted per user preference (draw only pure pattern structure)

            // Structural role labels synced dynamically to active chart language
            const roleLabels = lex.roles || {};
            for (const p of pts) {
              const rText = roleLabels[p.role];
              if (!rText) continue;
              const isHighPt = p.polarity === 'high' || p.role === 'top1' || p.role === 'top2';
              const offsetY = isHighPt ? -13 : 14;
              this._drawInlineTag(ctx, rText, p.mediaX, p.mediaY + offsetY, palette.patternGlassBg, palette.patternLabelText, plotW - 96, plotH, hRatio, vRatio, palette.patternLine);
            }
          }
          ctx.restore();

          let minY = Infinity;
          let tagX = pts[0].mediaX;
          for (const p of pts) {
            if (p.mediaY < minY) {
              minY = p.mediaY;
              tagX = p.mediaX;
            }
            if (p.mediaX >= 0 && p.mediaX <= plotW && p.mediaY >= 0 && p.mediaY <= plotH) {
              pendingAnchorDots.push({ mx: p.mediaX, my: p.mediaY, fill: palette.patternLine });
            }
          }

          if (Number.isFinite(minY)) {
            this._drawInlineTag(ctx, resolvedPatTitle, tagX, Math.max(14, minY - 16), palette.patternGlassBg, palette.patternLabelText, plotW - 104, plotH, hRatio, vRatio, palette.patternLine);
          }

          layout.patterns.push({
            id: pat.id,
            kind: pat.kind || 'polyline',
            anchors: pts.map((p) => ({ index: p.index, price: p.price, mediaX: p.mediaX, mediaY: p.mediaY }))
          });
        }
      }
    }

    // ----------------------------------------------------------------------
    // 2b. Parallel Channels (上升/下降平行通道, gated by trendlines layer)
    // ----------------------------------------------------------------------
    if (this._layers.trendlines !== false && Array.isArray(ann.channels) && ann.channels.length) {
      const chs = ann.channels.slice(0, limits.maxChannels ?? 1);
      const bw = Math.max(1.5, Math.round(geomCfg.strongLineWidthCss * Math.min(hRatio, vRatio)));
      for (const ch of chs) {
        if (!ch.upper || !ch.lower) continue;
        const ux1 = this._coordX({ index: ch.startIndex, time: ch.upper.startTime });
        const uy1 = this._coordY(ch.upper.startPrice);
        const ux2 = this._coordX({ index: ch.endIndex, time: ch.upper.endTime });
        const uy2 = this._coordY(ch.upper.endPrice);
        const lx1 = this._coordX({ index: ch.startIndex, time: ch.lower.startTime });
        const ly1 = this._coordY(ch.lower.startPrice);
        const lx2 = this._coordX({ index: ch.endIndex, time: ch.lower.endTime });
        const ly2 = this._coordY(ch.lower.endPrice);
        if ([ux1, uy1, ux2, uy2, lx1, ly1, lx2, ly2].some((v) => v === null)) continue;

        ctx.save();
        ctx.fillStyle = palette.channelFill;
        ctx.beginPath();
        ctx.moveTo(ux1 * hRatio, uy1 * vRatio);
        ctx.lineTo(ux2 * hRatio, uy2 * vRatio);
        ctx.lineTo(lx2 * hRatio, ly2 * vRatio);
        ctx.lineTo(lx1 * hRatio, ly1 * vRatio);
        ctx.closePath();
        ctx.fill();

        const uClip = clipSegmentToRect(ux1, uy1, ux2, uy2, 0, 0, plotW, plotH);
        if (uClip) {
          ctx.strokeStyle = palette.channelUpper;
          ctx.lineWidth = bw;
          ctx.beginPath();
          ctx.moveTo(snapBitmapCoord(uClip.x1, hRatio, bw), snapBitmapCoord(uClip.y1, vRatio, bw));
          ctx.lineTo(snapBitmapCoord(uClip.x2, hRatio, bw), snapBitmapCoord(uClip.y2, vRatio, bw));
          ctx.stroke();
        }
        const lClip = clipSegmentToRect(lx1, ly1, lx2, ly2, 0, 0, plotW, plotH);
        if (lClip) {
          ctx.strokeStyle = palette.channelLower;
          ctx.lineWidth = bw;
          ctx.beginPath();
          ctx.moveTo(snapBitmapCoord(lClip.x1, hRatio, bw), snapBitmapCoord(lClip.y1, vRatio, bw));
          ctx.lineTo(snapBitmapCoord(lClip.x2, hRatio, bw), snapBitmapCoord(lClip.y2, vRatio, bw));
          ctx.stroke();
        }
        ctx.restore();

        const midX = (ux1 + ux2) * 0.5;
        const midY = Math.min(uy1, uy2) - 14;
        const chLabel = lex.patterns[ch.type] || lex.parallelChannel;
        this._drawInlineTag(ctx, chLabel, midX, Math.max(14, midY), palette.trendlineGlassBg, palette.trendlineLabelText, plotW - 110, plotH, hRatio, vRatio, palette.patternLine);

        layout.channels.push({ id: ch.id, type: ch.type });
      }
    }

    // ----------------------------------------------------------------------
    // 3. Trendline with Slope Quality Guard & Bounded Ray Extension (max 2)
    // ----------------------------------------------------------------------
    if (this._layers.trendlines !== false && Array.isArray(ann.trendlines)) {
      const tls = ann.trendlines.slice(0, limits.maxTrendlines);
      const bw = Math.max(1, Math.min(Math.round(2 * vRatio), Math.round(geomCfg.strongLineWidthCss * vRatio)));

      for (const tl of tls) {
        const sAnc = tl.startAnchor || { index: tl.startIndex, time: tl.startTime, price: tl.startPrice };
        const eAnc = tl.endAnchor || { index: tl.endIndex, time: tl.endTime, price: tl.endPrice };
        const x1 = this._coordX(sAnc);
        const y1 = this._coordY(sAnc.price);
        const x2 = this._coordX(eAnc);
        const y2 = this._coordY(eAnc.price);
        if (x1 === null || y1 === null || x2 === null || y2 === null) continue;

        // Quality guard: skip flat/near-horizontal trendlines that look amateurish or overlap horizontal S/R
        const dxPx = Math.abs(x2 - x1);
        const dyPx = Math.abs(y2 - y1);
        const pxSlope = dxPx > 1 ? dyPx / dxPx : 0;
        const pctDiff = Math.abs(eAnc.price - sAnc.price) / Math.max(1e-9, sAnc.price);
        if (dxPx < 24 || dyPx < 10 || pxSlope < 0.045 || pctDiff < 0.012) continue;

        const isBullTl = tl.role === 'support';
        const tlColor = isBullTl ? palette.trendlineUp : palette.trendlineDown;

        const baseClipped = clipSegmentToRect(x1, y1, x2, y2, 0, 0, plotW, plotH);
        if (baseClipped) {
          ctx.save();
          // Subtle soft halo under-stroke for institutional clarity
          ctx.strokeStyle = tlColor;
          ctx.globalAlpha = 0.16;
          ctx.lineWidth = bw * 3;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(baseClipped.x1 * hRatio, baseClipped.y1 * vRatio);
          ctx.lineTo(baseClipped.x2 * hRatio, baseClipped.y2 * vRatio);
          ctx.stroke();

          ctx.globalAlpha = 1;
          ctx.lineWidth = bw;
          ctx.beginPath();
          ctx.moveTo(snapBitmapCoord(baseClipped.x1, hRatio, bw), snapBitmapCoord(baseClipped.y1, vRatio, bw));
          ctx.lineTo(snapBitmapCoord(baseClipped.x2, hRatio, bw), snapBitmapCoord(baseClipped.y2, vRatio, bw));
          ctx.stroke();
          ctx.restore();
        }

        // Ray extension strictly via logical coordinates — extends cleanly through the latest candle + 6 bars forward
        let rayClipped = null;
        const latestIdxForTl = this._getLatestCandleIndex(ann);
        const minExtendBars = Math.min(limits.maxRayExtendBars, Math.max(6, tl.extendBars ?? limits.maxRayExtendBars));
        const targetRayIdx = latestIdxForTl !== null && latestIdxForTl >= eAnc.index
          ? Math.max(eAnc.index + minExtendBars, latestIdxForTl + 6)
          : eAnc.index + minExtendBars;
        const dynamicExtendBars = Math.max(0, targetRayIdx - eAnc.index);

        if (tl.extendRight !== false && dynamicExtendBars > 0 && eAnc.index > sAnc.index) {
          const exactSlope = (eAnc.price - sAnc.price) / (eAnc.index - sAnc.index);
          const rayPrice = eAnc.price + exactSlope * dynamicExtendBars;
          let rx = this._logicalX(targetRayIdx);
          if (rx === null && eAnc.index > sAnc.index) {
            const estBarStep = (x2 - x1) / (eAnc.index - sAnc.index);
            if (Number.isFinite(estBarStep) && estBarStep > 0) {
              rx = x2 + estBarStep * dynamicExtendBars;
            }
          }
          const ry = this._coordY(rayPrice);
          if (rx !== null && ry !== null) {
            rayClipped = clipSegmentToRect(x2, y2, rx, ry, 0, 0, plotW - 10, plotH);
            if (rayClipped) {
              ctx.save();
              ctx.strokeStyle = tlColor;
              ctx.globalAlpha = 0.72;
              ctx.lineWidth = Math.max(1, Math.round(geomCfg.lineWidthCss * vRatio));
              ctx.setLineDash([Math.round(5 * hRatio), Math.round(4 * hRatio)]);
              ctx.beginPath();
              ctx.moveTo(snapBitmapCoord(rayClipped.x1, hRatio, bw), snapBitmapCoord(rayClipped.y1, vRatio, bw));
              ctx.lineTo(snapBitmapCoord(rayClipped.x2, hRatio, bw), snapBitmapCoord(rayClipped.y2, vRatio, bw));
              ctx.stroke();
              ctx.restore();
            }
          }
        }

        // Draw crisp anchor dots on EVERY confirmed touch along the trendline (2nd, 3rd, 4th touches)
        const allTlAnchors = Array.isArray(tl.touchAnchors) && tl.touchAnchors.length >= 2
          ? tl.touchAnchors
          : [sAnc, eAnc];
        for (const anc of allTlAnchors) {
          const ax = this._coordX(anc);
          const ay = this._coordY(anc.price);
          if (ax !== null && ay !== null && ax >= 0 && ax <= plotW && ay >= 0 && ay <= plotH) {
            pendingAnchorDots.push({ mx: ax, my: ay, fill: tlColor });
          }
        }

        // Sleek glass tag positioned cleanly beside trendline midpoint
        const tagRef = baseClipped || rayClipped;
        if (tagRef) {
          const midX = (tagRef.x1 + tagRef.x2) * 0.5;
          const midY = (tagRef.y1 + tagRef.y2) * 0.5 + (isBullTl ? 16 : -16);
          const tlLabel = isBullTl ? lex.uptrendLine : lex.downtrendLine;
          this._drawInlineTag(ctx, tlLabel, midX, midY, palette.trendlineGlassBg, tlColor, plotW - 110, plotH, hRatio, vRatio, tlColor);
        }

        layout.trendlines.push({
          id: tl.id,
          role: tl.role,
          startAnchor: { index: sAnc.index, price: sAnc.price, mediaX: x1, mediaY: y1 },
          endAnchor: { index: eAnc.index, price: eAnc.price, mediaX: x2, mediaY: y2 },
          clippedBase: baseClipped,
          clippedRay: rayClipped
        });
      }
    }

    // ----------------------------------------------------------------------
    // 4. Signal Markers (MACD Divergences, max 2)
    // ----------------------------------------------------------------------
    if (this._layers.signals !== false && Array.isArray(ann.signals)) {
      const sigs = ann.signals.slice(0, limits.maxSignals);
      const bw = Math.max(1, Math.round(1.25 * Math.min(hRatio, vRatio)));
      for (const sig of sigs) {
        const ax = this._coordX(sig.endAnchor || { index: sig.index, time: sig.time });
        const ay = this._coordY(sig.price);
        if (ax === null || ay === null) continue;

        const isBull = sig.bias === 'bullish' || sig.kind === 'bull_div';
        const color = isBull ? palette.signalBull : palette.signalBear;

        if (sig.startAnchor) {
          const sx = this._coordX(sig.startAnchor);
          const sy = this._coordY(sig.startAnchor.price);
          if (sx !== null && sy !== null) {
            const seg = clipSegmentToRect(sx, sy, ax, ay, 0, 0, plotW, plotH);
            if (seg) {
              ctx.save();
              ctx.strokeStyle = color;
              ctx.lineWidth = bw;
              ctx.setLineDash([Math.round(3 * hRatio), Math.round(3 * hRatio)]);
              ctx.beginPath();
              ctx.moveTo(snapBitmapCoord(seg.x1, hRatio, bw), snapBitmapCoord(seg.y1, vRatio, bw));
              ctx.lineTo(snapBitmapCoord(seg.x2, hRatio, bw), snapBitmapCoord(seg.y2, vRatio, bw));
              ctx.stroke();
              ctx.restore();
            }
          }
        }

        if (ax >= 0 && ax <= plotW && ay >= 0 && ay <= plotH) {
          const r = 4.5 * Math.min(hRatio, vRatio);
          const bx = ax * hRatio;
          const by = ay * vRatio;
          const dir = isBull ? 1 : -1;
          ctx.save();
          ctx.fillStyle = color;
          ctx.strokeStyle = palette.anchorStroke;
          ctx.lineWidth = Math.max(1, 1.2 * Math.min(hRatio, vRatio));
          ctx.beginPath();
          ctx.moveTo(bx, by + dir * 2 * vRatio);
          ctx.lineTo(bx - r, by + dir * (2 * vRatio + r * 1.4));
          ctx.lineTo(bx + r, by + dir * (2 * vRatio + r * 1.4));
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }

        layout.signals.push({
          id: sig.id,
          index: sig.index,
          price: sig.price,
          mediaX: ax,
          mediaY: ay
        });
      }
    }

    // Top anchor-dot pass: crisp hollow-ring pivot markers
    for (const dot of pendingAnchorDots) {
      this._drawAnchorDot(ctx, dot.mx, dot.my, dot.fill, palette.anchorFill || palette.anchorStroke, hRatio, vRatio);
    }

    ctx.restore();
    this._lastLayout = layout;
  }

  _drawInlineTag(ctx, text, mediaX, mediaY, bg, fg, maxRightMediaX, plotH, hRatio, vRatio, borderColor = null) {
    if (!text) return;
    const fontPx = Math.round(10.5 * vRatio);
    ctx.save();
    ctx.font = `600 ${fontPx}px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif`;
    ctx.textBaseline = 'middle';
    const textWB = ctx.measureText(text).width;
    const padXB = Math.round(7 * hRatio);
    const pillWB = Math.round(textWB + padXB * 2);
    const pillHB = Math.round(19 * vRatio);

    const maxLeftB = Math.max(4, Math.round(maxRightMediaX * hRatio) - pillWB - 4);
    const xB = Math.max(4, Math.min(maxLeftB, Math.round(mediaX * hRatio - pillWB * 0.5)));
    const yCenterB = Math.max(pillHB * 0.5 + 4, Math.min(Math.round(plotH * vRatio) - pillHB * 0.5 - 4, Math.round(mediaY * vRatio)));
    const yB = Math.round(yCenterB - pillHB * 0.5);

    const isDark = this._theme === 'dark';
    const glassBg = borderColor ? bg : (isDark ? 'rgba(19, 23, 34, 0.88)' : 'rgba(255, 255, 255, 0.92)');
    const strokeCol = borderColor || bg;
    const textCol = borderColor ? fg : strokeCol;

    ctx.save();
    ctx.shadowColor = 'rgba(15, 23, 42, 0.12)';
    ctx.shadowBlur = Math.round(5 * vRatio);
    ctx.shadowOffsetY = Math.round(1.5 * vRatio);
    drawRoundedRectBitmap(ctx, xB, yB, pillWB, pillHB, Math.round(4 * Math.min(hRatio, vRatio)));
    ctx.fillStyle = glassBg;
    ctx.fill();
    ctx.restore();

    drawRoundedRectBitmap(ctx, xB + 0.5, yB + 0.5, pillWB - 1, pillHB - 1, Math.round(4 * Math.min(hRatio, vRatio)));
    ctx.strokeStyle = strokeCol;
    ctx.lineWidth = Math.max(1, Math.round(1 * vRatio));
    ctx.stroke();

    ctx.fillStyle = textCol;
    ctx.fillText(text, xB + padXB, yCenterB + 0.5);
    ctx.restore();
  }

  _drawBoundedLevelTag(ctx, text, segEndMediaX, mediaY, bg, fg, plotW, plotH, hRatio, vRatio) {
    if (!text) return;
    const fontPx = Math.round(10.5 * vRatio);
    ctx.save();
    ctx.font = `600 ${fontPx}px ui-monospace, SFMono-Regular, Menlo, Consolas, "PingFang SC", "Microsoft YaHei", sans-serif`;
    ctx.textBaseline = 'middle';
    const textWB = ctx.measureText(text).width;
    const padXB = Math.round(6.5 * hRatio);
    const pillWB = Math.round(textWB + padXB * 2);
    const pillHB = Math.round(18 * vRatio);

    const plotWB = Math.round(plotW * hRatio);
    const plotHB = Math.round(plotH * vRatio);
    // Right-align tag cleanly to segment end so it sits directly above/below the bounded line
    let xB = Math.round(segEndMediaX * hRatio) - pillWB;
    xB = Math.max(4, Math.min(plotWB - pillWB - 6, xB));
    const yCenterB = Math.max(pillHB * 0.5 + 4, Math.min(plotHB - pillHB * 0.5 - 4, Math.round(mediaY * vRatio)));
    const yB = Math.round(yCenterB - pillHB * 0.5);

    ctx.save();
    ctx.shadowColor = 'rgba(15, 23, 42, 0.14)';
    ctx.shadowBlur = Math.round(4 * vRatio);
    ctx.shadowOffsetY = Math.round(1 * vRatio);
    drawRoundedRectBitmap(ctx, xB, yB, pillWB, pillHB, Math.round(3.5 * Math.min(hRatio, vRatio)));
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.restore();

    ctx.fillStyle = fg;
    ctx.fillText(text, xB + padXB, yCenterB + 0.5);
    ctx.restore();
  }

  _drawBreakoutArrow(ctx, x1, y1, x2, y2, color, hRatio, vRatio) {
    const bx1 = x1 * hRatio;
    const by1 = y1 * vRatio;
    const bx2 = x2 * hRatio;
    const by2 = y2 * vRatio;
    const angle = Math.atan2(by2 - by1, bx2 - bx1);
    const headLen = Math.max(6, 7.5 * Math.min(hRatio, vRatio));

    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = Math.max(1.5, 2.0 * Math.min(hRatio, vRatio));
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(bx1, by1);
    ctx.lineTo(bx2, by2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(bx2, by2);
    ctx.lineTo(bx2 - headLen * Math.cos(angle - Math.PI / 6), by2 - headLen * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(bx2 - headLen * Math.cos(angle + Math.PI / 6), by2 - headLen * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}
