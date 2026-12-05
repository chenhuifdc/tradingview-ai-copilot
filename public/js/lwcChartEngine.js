/**
 * TradingView Lightweight Charts™ v5.2.1 Rendering Engine for ChartCopilot.
 *
 * Features:
 * - Native LWC v5.2.1 ISeriesPrimitive (AIAnnotationSeriesPrimitive) locked to data coordinates.
 * - Full suite of TradingView-standard indicators:
 *   Overlays: EMA (customizable), SMA/MA (20/50/100/200), Bollinger Bands (20,2),
 *             VWAP, Parabolic SAR (0.02,0.2), SuperTrend (10,3), Keltner Channels (20,10,2).
 *   Sub-panes: MACD (10,21,9), RSI (14), KDJ (9,3,3), ATR (14), CCI (20), OBV.
 * - Dynamic candlestick color scheme: 'intl' (绿涨红跌) vs 'cn' (红涨绿跌).
 * - Clean series reset on timeframe switch so 1w / 1M / custom periods never drift to stale timestamps.
 */

import {
  computeAllIndicators,
  calcEMA,
  calcSMA,
  calcBollinger,
  calcVWAP,
  calcParabolicSAR,
  calcSuperTrend,
  calcKeltnerChannels,
  calcMACD,
  calcRSI,
  calcKDJ,
  calcATR,
  calcCCI,
  calcOBV,
  calcLuxAlgoSR,
  getPrecision,
  getEmaColor
} from './indicators.js';
import {
  resolveExchangeTimezone,
  formatLwcTickMark,
  formatLwcCrosshairTime,
  normalizeAndSortCandles,
  toLwcCandlestickData,
  toLwcVolumeData,
  toLwcLineData,
  toLwcColoredLineData,
  toLwcBollingerData,
  toLwcMacdData,
  toLwcRealtimeUpdate
} from './lwcAdapter.js';
import { AIAnnotationSeriesPrimitive } from './lwcAnnotationPrimitive.js';
import { mergeCandlesByTimestamp } from './realtimeStream.js';
import { computeRedZigZagSwings } from './zigzagCore.js';

const THEMES = {
  light: {
    bg: '#ffffff',
    paneBorder: '#e0e3eb',
    grid: '#f0f3fa',
    text: '#131722',
    muted: '#787b86',
    crosshair: '#787b86',
    crosshairBg: '#131722',
    bull: '#089981',
    bear: '#f23645',
    volBull: 'rgba(8, 153, 129, 0.34)',
    volBear: 'rgba(242, 54, 69, 0.34)',
    resistance: '#ef5350',
    support: '#2962ff',
    bollLine: 'rgba(41, 98, 255, 0.62)',
    bollMid: 'rgba(41, 98, 255, 0.44)',
    kcLine: 'rgba(0, 150, 136, 0.65)',
    kcMid: 'rgba(0, 150, 136, 0.45)',
    vwapLine: '#9c27b0',
    macdLine: '#2962ff',
    signalLine: '#ff6d00',
    histUpStrong: '#26a69a',
    histUpWeak: '#b2dfdb',
    histDownStrong: '#ef5350',
    histDownWeak: '#ffcdd2'
  },
  dark: {
    bg: '#131722',
    paneBorder: '#2a2e39',
    grid: '#1e222d',
    text: '#d1d4dc',
    muted: '#787b86',
    crosshair: '#9598a1',
    crosshairBg: '#363a45',
    bull: '#089981',
    bear: '#f23645',
    volBull: 'rgba(8, 153, 129, 0.32)',
    volBear: 'rgba(242, 54, 69, 0.32)',
    resistance: '#f23645',
    support: '#3b82f6',
    bollLine: 'rgba(59, 130, 246, 0.65)',
    bollMid: 'rgba(59, 130, 246, 0.48)',
    kcLine: 'rgba(38, 166, 154, 0.72)',
    kcMid: 'rgba(38, 166, 154, 0.48)',
    vwapLine: '#ce93d8',
    macdLine: '#3b82f6',
    signalLine: '#f59e0b',
    histUpStrong: '#26a69a',
    histUpWeak: 'rgba(38, 166, 154, 0.42)',
    histDownStrong: '#ef5350',
    histDownWeak: 'rgba(239, 83, 80, 0.42)'
  }
};

const SMA_CONFIGS = [
  { period: 20, color: '#2962ff' },
  { period: 50, color: '#f59e0b' },
  { period: 100, color: '#9333ea' },
  { period: 200, color: '#e11d48' }
];

export class ChartEngine {
  constructor(containerOrStage, options = {}) {
    this.onHoverChange = options.onHoverChange || (() => {});

    this.theme = 'light';
    this.colorScheme = 'intl'; // 'intl' (green up / red down) | 'cn' (red up / green down)
    this.lang = 'zh-CN';
    this.candles = [];
    this.events = [];
    this.instrument = { displaySymbol: 'ALKALI', name: '碱金属有限公司', exchange: 'NSE' };
    this.interval = '1d';
    this.precision = 2;
    this.indicators = null;
    this.dataMeta = null;
    this.exchangeTimezone = 'Asia/Kolkata';
    this.timezoneAbbr = 'IST';
    this.timeToIndexMap = new Map();

    // Main pane overlays
    this._showVolume = true;
    this._showEMA = false;
    this._showSMA = true;
    this._showBoll = false;
    this._showVWAP = false;
    this._showSAR = false;
    this._showSuperTrend = false;
    this._showKC = false;
    this._showLuxSR = false;
    this.emaPeriods = [5, 10, 20];

    // Sub-pane oscillators
    this._showMACD = true;
    this._showRSI = false;
    this._showKDJ = false;
    this._showATR = false;
    this._showCCI = false;
    this._showOBV = false;

    this._showAIAnnotations = true;

    this.priceAxisWidth = 78;
    this.timeAxisHeight = 28;
    this.width = 900;
    this.height = 560;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.mouse = { x: -1, y: -1, inside: false };

    this.aiAnnotations = null;
    this.zigzagSensitivity = 'standard';
    this.aiLayerFlags = {
      zigzag: true,
      horizontalLevels: true,
      trendlines: true,
      patterns: true,
      patternTriangles: true,
      patternBox: true,
      patternFlags: true,
      patternReversals: true,
      signals: true
    };
    this.highlightPrice = null;
    this.highlightTimer = null;

    this.lwcChart = null;
    this.candleSeries = null;
    this.annotationPrimitive = null;
    this.volumeSeries = null;

    // Overlay series handles
    this.emaSeriesMap = new Map();
    this.smaSeriesMap = new Map();
    this.bollUpperSeries = null;
    this.bollMidSeries = null;
    this.bollLowerSeries = null;
    this.kcUpperSeries = null;
    this.kcMidSeries = null;
    this.kcLowerSeries = null;
    this.vwapSeries = null;
    this.sarSeries = null;
    this.superTrendSeries = null;
    this.luxPriceLines = [];

    // Sub-pane series handles
    this.macdHistSeries = null;
    this.macdLineSeries = null;
    this.macdSignalSeries = null;
    this.rsiSeries = null;
    this.kdjKSeries = null;
    this.kdjDSeries = null;
    this.kdjJSeries = null;
    this.atrSeries = null;
    this.cciSeries = null;
    this.obvSeries = null;

    this._initDOM(containerOrStage);
    this._initLwcChart();
    this.resize();
  }

  _getPalette() {
    const base = THEMES[this.theme] || THEMES.light;
    if (this.colorScheme !== 'cn') return base;
    return {
      ...base,
      bull: base.bear,
      bear: base.bull,
      volBull: base.volBear,
      volBear: base.volBull,
      histUpStrong: base.histDownStrong,
      histUpWeak: base.histDownWeak,
      histDownStrong: base.histUpStrong,
      histDownWeak: base.histUpWeak
    };
  }

  _getActiveIndicatorFlags() {
    return {
      ema: this._showEMA,
      sma: this._showSMA,
      boll: this._showBoll,
      vwap: this._showVWAP,
      sar: this._showSAR,
      supertrend: this._showSuperTrend,
      kc: this._showKC,
      macd: this._showMACD,
      rsi: this._showRSI,
      kdj: this._showKDJ,
      atr: this._showATR,
      cci: this._showCCI,
      obv: this._showOBV,
      luxSR: this._showLuxSR
    };
  }

  _ensureIndicatorComputed(kind) {
    if (!this.candles.length) return;
    if (!this.indicators) this.indicators = { emaMap: {} };
    const ind = this.indicators;
    switch (kind) {
      case 'sma':
        if (!ind.smaMap) {
          const closes = this.candles.map((c) => c.close);
          ind.smaMap = {
            5: calcSMA(closes, 5),
            10: calcSMA(closes, 10),
            20: calcSMA(closes, 20),
            50: calcSMA(closes, 50),
            100: calcSMA(closes, 100),
            200: calcSMA(closes, 200)
          };
        }
        break;
      case 'boll':
        if (!ind.boll) ind.boll = calcBollinger(this.candles, 20, 2);
        break;
      case 'vwap':
        if (!ind.vwap) ind.vwap = calcVWAP(this.candles, this.interval);
        break;
      case 'sar':
        if (!ind.sar) ind.sar = calcParabolicSAR(this.candles, 0.02, 0.2);
        break;
      case 'supertrend':
        if (!ind.supertrend) ind.supertrend = calcSuperTrend(this.candles, 10, 3);
        break;
      case 'kc':
        if (!ind.kc) ind.kc = calcKeltnerChannels(this.candles, 20, 10, 2);
        break;
      case 'macd':
        if (!ind.macd) ind.macd = calcMACD(this.candles, 10, 21, 9);
        break;
      case 'rsi':
        if (!ind.rsi) ind.rsi = calcRSI(this.candles, 14);
        break;
      case 'kdj':
        if (!ind.kdj) ind.kdj = calcKDJ(this.candles, 9, 3, 3);
        break;
      case 'atr':
        if (!ind.atr) ind.atr = calcATR(this.candles, 14);
        break;
      case 'cci':
        if (!ind.cci) ind.cci = calcCCI(this.candles, 20);
        break;
      case 'obv':
        if (!ind.obv) ind.obv = calcOBV(this.candles);
        break;
      case 'luxSR':
        if (!ind.luxSR) ind.luxSR = calcLuxAlgoSR(this.candles, 9, 9);
        break;
      default:
        break;
    }
  }

  getAiIndicators() {
    if (!this.candles.length) return this.indicators;
    if (!this.indicators) this.indicators = { emaMap: {} };
    const ind = this.indicators;
    if (!ind.emaMap) ind.emaMap = {};

    const requiredEmas = new Set([5, 10, 20, 30, 50, 60, 120, 200, ...(this.emaPeriods || [])]);
    let closes = null;
    for (const p of requiredEmas) {
      if (!ind.emaMap[p]) {
        if (!closes) closes = this.candles.map((c) => c.close);
        ind.emaMap[p] = calcEMA(closes, p);
      }
      if (p === 5 || p === 10 || p === 20 || p === 30 || p === 50 || p === 60 || p === 120 || p === 200) {
        ind[`ema${p}`] = ind.emaMap[p];
      }
    }
    this._ensureIndicatorComputed('sma');
    this._ensureIndicatorComputed('macd');
    this._ensureIndicatorComputed('rsi');
    this._ensureIndicatorComputed('atr');
    return ind;
  }

  get showVolume() { return this._showVolume; }
  set showVolume(val) {
    this._showVolume = Boolean(val);
    if (this.volumeSeries) this.volumeSeries.applyOptions({ visible: this._showVolume });
  }

  get showEMA() { return this._showEMA; }
  set showEMA(val) {
    this._showEMA = Boolean(val);
    this._syncEmaSeries();
  }

  get showSMA() { return this._showSMA; }
  set showSMA(val) {
    this._showSMA = Boolean(val);
    if (this._showSMA) this._ensureIndicatorComputed('sma');
    this._syncSmaSeries();
  }

  get showBoll() { return this._showBoll; }
  set showBoll(val) {
    this._showBoll = Boolean(val);
    if (this._showBoll) this._ensureIndicatorComputed('boll');
    this._syncBollingerSeries();
  }

  get showVWAP() { return this._showVWAP; }
  set showVWAP(val) {
    this._showVWAP = Boolean(val);
    if (this._showVWAP) this._ensureIndicatorComputed('vwap');
    this._syncVwapSeries();
  }

  get showSAR() { return this._showSAR; }
  set showSAR(val) {
    this._showSAR = Boolean(val);
    if (this._showSAR) this._ensureIndicatorComputed('sar');
    this._syncSarSeries();
  }

  get showSuperTrend() { return this._showSuperTrend; }
  set showSuperTrend(val) {
    this._showSuperTrend = Boolean(val);
    if (this._showSuperTrend) this._ensureIndicatorComputed('supertrend');
    this._syncSuperTrendSeries();
  }

  get showKC() { return this._showKC; }
  set showKC(val) {
    this._showKC = Boolean(val);
    if (this._showKC) this._ensureIndicatorComputed('kc');
    this._syncKeltnerSeries();
  }

  get showMACD() { return this._showMACD; }
  set showMACD(val) {
    const next = Boolean(val);
    if (this._showMACD === next) return;
    this._showMACD = next;
    if (this._showMACD) this._ensureIndicatorComputed('macd');
    this._rebuildSubPanes();
  }

  get showRSI() { return this._showRSI; }
  set showRSI(val) {
    const next = Boolean(val);
    if (this._showRSI === next) return;
    this._showRSI = next;
    if (this._showRSI) this._ensureIndicatorComputed('rsi');
    this._rebuildSubPanes();
  }

  get showKDJ() { return this._showKDJ; }
  set showKDJ(val) {
    const next = Boolean(val);
    if (this._showKDJ === next) return;
    this._showKDJ = next;
    if (this._showKDJ) this._ensureIndicatorComputed('kdj');
    this._rebuildSubPanes();
  }

  get showATR() { return this._showATR; }
  set showATR(val) {
    const next = Boolean(val);
    if (this._showATR === next) return;
    this._showATR = next;
    if (this._showATR) this._ensureIndicatorComputed('atr');
    this._rebuildSubPanes();
  }

  get showCCI() { return this._showCCI; }
  set showCCI(val) {
    const next = Boolean(val);
    if (this._showCCI === next) return;
    this._showCCI = next;
    if (this._showCCI) this._ensureIndicatorComputed('cci');
    this._rebuildSubPanes();
  }

  get showOBV() { return this._showOBV; }
  set showOBV(val) {
    const next = Boolean(val);
    if (this._showOBV === next) return;
    this._showOBV = next;
    if (this._showOBV) this._ensureIndicatorComputed('obv');
    this._rebuildSubPanes();
  }

  get showLuxSR() { return this._showLuxSR; }
  set showLuxSR(val) {
    this._showLuxSR = Boolean(val);
    if (this._showLuxSR) this._ensureIndicatorComputed('luxSR');
    this._syncLuxPriceLines();
  }

  get showAIAnnotations() { return this._showAIAnnotations; }
  set showAIAnnotations(val) {
    this._showAIAnnotations = Boolean(val);
    this.annotationPrimitive?.setVisible(this._showAIAnnotations);
    this._syncLuxPriceLines();
  }

  _initDOM(containerOrStage) {
    if (containerOrStage?.id === 'lwcChartContainer') {
      this.container = containerOrStage;
      this.stageEl = containerOrStage.parentElement || containerOrStage;
    } else {
      this.stageEl = containerOrStage;
      let container = this.stageEl?.querySelector?.('#lwcChartContainer');
      if (!container) {
        container = document.createElement('div');
        container.id = 'lwcChartContainer';
        container.className = 'lwc-chart-container';
        container.setAttribute('aria-label', 'Lightweight Charts K线与技术指标主副图容器');
        this.stageEl?.appendChild?.(container);
      }
      this.container = container;
    }
  }

  _initLwcChart() {
    const LWC = window.LightweightCharts;
    if (!LWC || typeof LWC.createChart !== 'function') {
      throw new Error('LightweightCharts v5.2.x standalone library is not loaded on window.LightweightCharts.');
    }
    this.LWC = LWC;
    const palette = this._getPalette();

    const rect = (this.container || this.stageEl)?.getBoundingClientRect();
    this.width = Math.max(300, Math.floor(rect?.width || 900));
    this.height = Math.max(240, Math.floor(rect?.height || 560));

    this.lwcChart = LWC.createChart(this.container, {
      width: this.width,
      height: this.height,
      layout: {
        background: { type: LWC.ColorType.Solid, color: palette.bg },
        textColor: palette.text,
        fontSize: 11.5,
        fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
        attributionLogo: true,
        panes: {
          enableResize: true,
          separatorColor: palette.paneBorder,
          separatorHoverColor: 'rgba(41, 98, 255, 0.25)'
        }
      },
      grid: {
        vertLines: { color: palette.grid },
        horzLines: { color: palette.grid }
      },
      crosshair: {
        mode: LWC.CrosshairMode.Normal,
        vertLine: {
          color: palette.crosshair,
          width: 1,
          style: LWC.LineStyle.Dashed,
          labelBackgroundColor: palette.crosshairBg
        },
        horzLine: {
          color: palette.crosshair,
          width: 1,
          style: LWC.LineStyle.Dashed,
          labelBackgroundColor: palette.crosshairBg
        }
      },
      rightPriceScale: {
        borderColor: palette.paneBorder,
        scaleMargins: { top: 0.08, bottom: 0.22 },
        entireTextOnly: true
      },
      localization: {
        timeFormatter: (time) =>
          formatLwcCrosshairTime(time, {
            interval: this.interval,
            timeZone: this.exchangeTimezone,
            tzAbbr: this.timezoneAbbr
          })
      },
      timeScale: {
        borderColor: palette.paneBorder,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 10,
        barSpacing: 8.5,
        minBarSpacing: 2,
        tickMarkFormatter: (time, tickMarkType) =>
          formatLwcTickMark(time, tickMarkType, {
            interval: this.interval,
            timeZone: this.exchangeTimezone
          })
      }
    });

    this.candleSeries = this.lwcChart.addSeries(
      LWC.CandlestickSeries,
      {
        upColor: palette.bull,
        downColor: palette.bear,
        borderUpColor: palette.bull,
        borderDownColor: palette.bear,
        wickUpColor: palette.bull,
        wickDownColor: palette.bear,
        priceLineVisible: true,
        lastValueVisible: true
      },
      0
    );

    this.annotationPrimitive = new AIAnnotationSeriesPrimitive({
      theme: this.theme,
      precision: this.precision,
      layers: this.aiLayerFlags,
      visible: this._showAIAnnotations,
      lang: this.lang,
      getLatestBarIndex: () => (this.candles.length > 0 ? this.candles.length - 1 : null)
    });
    if (typeof this.candleSeries?.attachPrimitive === 'function') {
      this.candleSeries.attachPrimitive(this.annotationPrimitive);
    }

    this.volumeSeries = this.lwcChart.addSeries(
      LWC.HistogramSeries,
      {
        priceFormat: { type: 'volume' },
        priceScaleId: 'volume',
        lastValueVisible: false,
        priceLineVisible: false,
        visible: this._showVolume
      },
      0
    );
    this.lwcChart.priceScale('volume', 0).applyOptions({
      scaleMargins: { top: 0.78, bottom: 0 }
    });

    this._rebuildSubPanes();

    this.lwcChart.subscribeCrosshairMove((param) => {
      if (!param || !param.point || param.point.x < 0 || param.point.y < 0) {
        this.mouse.inside = false;
        if (this.candles.length) {
          const lastIdx = this.candles.length - 1;
          const last = this.candles[lastIdx];
          const prev = this.candles[lastIdx - 1] || last;
          this.onHoverChange({ candle: last, prevClose: prev.close, index: lastIdx });
        }
        return;
      }

      this.mouse = { x: param.point.x, y: param.point.y, inside: true };
      let idx = -1;
      if (param.time !== undefined && param.time !== null && this.timeToIndexMap.has(param.time)) {
        idx = this.timeToIndexMap.get(param.time);
      } else if (typeof param.logical === 'number' && Number.isFinite(param.logical)) {
        const rounded = Math.round(param.logical);
        if (rounded >= 0 && rounded < this.candles.length) {
          idx = rounded;
        }
      }

      if (idx >= 0 && idx < this.candles.length) {
        const c = this.candles[idx];
        const prev = this.candles[idx - 1] || c;
        this.onHoverChange({ candle: c, prevClose: prev.close, index: idx });
      }
    });
  }

  _safeRemoveSeries(series) {
    if (!series || !this.lwcChart) return;
    try {
      this.lwcChart.removeSeries(series);
    } catch { /* ignore */ }
  }

  _clearAllSubPaneSeries() {
    this._safeRemoveSeries(this.macdHistSeries);
    this._safeRemoveSeries(this.macdLineSeries);
    this._safeRemoveSeries(this.macdSignalSeries);
    this._safeRemoveSeries(this.rsiSeries);
    this._safeRemoveSeries(this.kdjKSeries);
    this._safeRemoveSeries(this.kdjDSeries);
    this._safeRemoveSeries(this.kdjJSeries);
    this._safeRemoveSeries(this.atrSeries);
    this._safeRemoveSeries(this.cciSeries);
    this._safeRemoveSeries(this.obvSeries);

    this.macdHistSeries = null;
    this.macdLineSeries = null;
    this.macdSignalSeries = null;
    this.rsiSeries = null;
    this.kdjKSeries = null;
    this.kdjDSeries = null;
    this.kdjJSeries = null;
    this.atrSeries = null;
    this.cciSeries = null;
    this.obvSeries = null;

    if (this.lwcChart) {
      const panes = this.lwcChart.panes();
      for (let i = panes.length - 1; i >= 1; i--) {
        try { this.lwcChart.removePane(i); } catch { /* ignore */ }
      }
    }
  }

  _rebuildSubPanes() {
    if (!this.lwcChart) return;
    const LWC = this.LWC;
    const palette = this._getPalette();
    this._clearAllSubPaneSeries();

    const activeKinds = [];
    if (this._showMACD) activeKinds.push('macd');
    if (this._showRSI) activeKinds.push('rsi');
    if (this._showKDJ) activeKinds.push('kdj');
    if (this._showATR) activeKinds.push('atr');
    if (this._showCCI) activeKinds.push('cci');
    if (this._showOBV) activeKinds.push('obv');

    if (!activeKinds.length) {
      const panes = this.lwcChart.panes();
      if (panes[0]) panes[0].setStretchFactor(1);
      return;
    }

    let paneIndex = 1;
    for (const kind of activeKinds) {
      if (kind === 'macd') {
        this.macdHistSeries = this.lwcChart.addSeries(
          LWC.HistogramSeries,
          { priceLineVisible: false, lastValueVisible: false, base: 0 },
          paneIndex
        );
        this.macdLineSeries = this.lwcChart.addSeries(
          LWC.LineSeries,
          { color: palette.macdLine, lineWidth: 1.5, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: true },
          paneIndex
        );
        this.macdSignalSeries = this.lwcChart.addSeries(
          LWC.LineSeries,
          { color: palette.signalLine, lineWidth: 1.5, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: true },
          paneIndex
        );
      } else if (kind === 'rsi') {
        this.rsiSeries = this.lwcChart.addSeries(
          LWC.LineSeries,
          {
            color: '#7e57c2',
            lineWidth: 1.6,
            priceLineVisible: false,
            lastValueVisible: true,
            title: 'RSI(14)',
            autoscaleInfoProvider: () => ({ priceRange: { minValue: 10, maxValue: 90 } })
          },
          paneIndex
        );
        this.rsiSeries.createPriceLine({ price: 70, color: 'rgba(242, 54, 69, 0.5)', lineWidth: 1, lineStyle: LWC.LineStyle.Dashed, axisLabelVisible: false, title: '70' });
        this.rsiSeries.createPriceLine({ price: 50, color: 'rgba(120, 123, 134, 0.35)', lineWidth: 1, lineStyle: LWC.LineStyle.Dotted, axisLabelVisible: false, title: '' });
        this.rsiSeries.createPriceLine({ price: 30, color: 'rgba(8, 153, 129, 0.5)', lineWidth: 1, lineStyle: LWC.LineStyle.Dashed, axisLabelVisible: false, title: '30' });
      } else if (kind === 'kdj') {
        this.kdjKSeries = this.lwcChart.addSeries(
          LWC.LineSeries,
          { color: '#2962ff', lineWidth: 1.4, priceLineVisible: false, lastValueVisible: true, title: 'K' },
          paneIndex
        );
        this.kdjDSeries = this.lwcChart.addSeries(
          LWC.LineSeries,
          { color: '#ff9800', lineWidth: 1.4, priceLineVisible: false, lastValueVisible: true, title: 'D' },
          paneIndex
        );
        this.kdjJSeries = this.lwcChart.addSeries(
          LWC.LineSeries,
          { color: '#ab47bc', lineWidth: 1.3, priceLineVisible: false, lastValueVisible: true, title: 'J' },
          paneIndex
        );
        this.kdjKSeries.createPriceLine({ price: 80, color: 'rgba(242, 54, 69, 0.45)', lineWidth: 1, lineStyle: LWC.LineStyle.Dashed, axisLabelVisible: false, title: '' });
        this.kdjKSeries.createPriceLine({ price: 20, color: 'rgba(8, 153, 129, 0.45)', lineWidth: 1, lineStyle: LWC.LineStyle.Dashed, axisLabelVisible: false, title: '' });
      } else if (kind === 'atr') {
        this.atrSeries = this.lwcChart.addSeries(
          LWC.LineSeries,
          { color: '#f59e0b', lineWidth: 1.6, priceLineVisible: false, lastValueVisible: true, title: 'ATR(14)' },
          paneIndex
        );
      } else if (kind === 'cci') {
        this.cciSeries = this.lwcChart.addSeries(
          LWC.LineSeries,
          { color: '#00bcd4', lineWidth: 1.5, priceLineVisible: false, lastValueVisible: true, title: 'CCI(20)' },
          paneIndex
        );
        this.cciSeries.createPriceLine({ price: 100, color: 'rgba(242, 54, 69, 0.45)', lineWidth: 1, lineStyle: LWC.LineStyle.Dashed, axisLabelVisible: false, title: '' });
        this.cciSeries.createPriceLine({ price: -100, color: 'rgba(8, 153, 129, 0.45)', lineWidth: 1, lineStyle: LWC.LineStyle.Dashed, axisLabelVisible: false, title: '' });
      } else if (kind === 'obv') {
        this.obvSeries = this.lwcChart.addSeries(
          LWC.LineSeries,
          {
            color: '#6366f1',
            lineWidth: 1.6,
            priceLineVisible: false,
            lastValueVisible: true,
            title: 'OBV',
            priceFormat: { type: 'volume' }
          },
          paneIndex
        );
      }
      paneIndex++;
    }

    const panes = this.lwcChart.panes();
    const subCount = activeKinds.length;
    const mainFactor = subCount === 1 ? 0.74 : subCount === 2 ? 0.60 : Math.max(0.46, 1 - subCount * 0.16);
    const subFactor = (1 - mainFactor) / subCount;
    if (panes[0]) panes[0].setStretchFactor(mainFactor);
    for (let i = 1; i < panes.length; i++) {
      panes[i].setStretchFactor(subFactor);
    }

    this._populateSubPaneData();
  }

  _populateSubPaneData() {
    if (!this.candles.length || !this.indicators) return;
    const palette = this._getPalette();
    const preOpt = { preNormalized: true };

    if (this._showMACD && this.indicators.macd) {
      const macdData = toLwcMacdData(this.candles, this.indicators.macd, palette, preOpt);
      this.macdHistSeries?.setData(macdData.histogram);
      this.macdLineSeries?.setData(macdData.macdLine);
      this.macdSignalSeries?.setData(macdData.signalLine);
    }
    if (this._showRSI && this.indicators.rsi) {
      this.rsiSeries?.setData(toLwcLineData(this.candles, this.indicators.rsi, preOpt));
    }
    if (this._showKDJ && this.indicators.kdj) {
      this.kdjKSeries?.setData(toLwcLineData(this.candles, this.indicators.kdj.k, preOpt));
      this.kdjDSeries?.setData(toLwcLineData(this.candles, this.indicators.kdj.d, preOpt));
      this.kdjJSeries?.setData(toLwcLineData(this.candles, this.indicators.kdj.j, preOpt));
    }
    if (this._showATR && this.indicators.atr) {
      this.atrSeries?.setData(toLwcLineData(this.candles, this.indicators.atr, preOpt));
    }
    if (this._showCCI && this.indicators.cci) {
      this.cciSeries?.setData(toLwcLineData(this.candles, this.indicators.cci, preOpt));
    }
    if (this._showOBV && this.indicators.obv) {
      this.obvSeries?.setData(toLwcLineData(this.candles, this.indicators.obv, preOpt));
    }
  }

  _syncEmaSeries() {
    if (!this.lwcChart) return;
    const activeSet = new Set(this._showEMA ? this.emaPeriods : []);

    for (const [period, series] of this.emaSeriesMap.entries()) {
      if (!activeSet.has(period)) {
        this._safeRemoveSeries(series);
        this.emaSeriesMap.delete(period);
      }
    }
    if (!this._showEMA) return;

    for (const period of this.emaPeriods) {
      let series = this.emaSeriesMap.get(period);
      if (!series) {
        series = this.lwcChart.addSeries(
          this.LWC.LineSeries,
          {
            color: getEmaColor(period),
            lineWidth: period >= 60 ? 1.5 : 1.25,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false
          },
          0
        );
        this.emaSeriesMap.set(period, series);
      }
      if (this.candles.length && this.indicators?.emaMap?.[period]) {
        series.setData(toLwcLineData(this.candles, this.indicators.emaMap[period], { preNormalized: true }));
      }
    }
  }

  _syncSmaSeries() {
    if (!this.lwcChart) return;
    if (!this._showSMA) {
      for (const series of this.smaSeriesMap.values()) {
        this._safeRemoveSeries(series);
      }
      this.smaSeriesMap.clear();
      return;
    }

    for (const cfg of SMA_CONFIGS) {
      let series = this.smaSeriesMap.get(cfg.period);
      if (!series) {
        series = this.lwcChart.addSeries(
          this.LWC.LineSeries,
          {
            color: cfg.color,
            lineWidth: cfg.period >= 50 ? 1.5 : 1.2,
            lineStyle: this.LWC.LineStyle.Solid,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false
          },
          0
        );
        this.smaSeriesMap.set(cfg.period, series);
      }
      if (this.candles.length && this.indicators?.smaMap?.[cfg.period]) {
        series.setData(toLwcLineData(this.candles, this.indicators.smaMap[cfg.period], { preNormalized: true }));
      }
    }
  }

  _syncBollingerSeries() {
    if (!this.lwcChart) return;
    if (!this._showBoll) {
      this._safeRemoveSeries(this.bollUpperSeries);
      this._safeRemoveSeries(this.bollMidSeries);
      this._safeRemoveSeries(this.bollLowerSeries);
      this.bollUpperSeries = null;
      this.bollMidSeries = null;
      this.bollLowerSeries = null;
      return;
    }
    const palette = this._getPalette();
    const LWC = this.LWC;
    if (!this.bollUpperSeries) {
      this.bollUpperSeries = this.lwcChart.addSeries(LWC.LineSeries, { color: palette.bollLine, lineWidth: 1.2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }, 0);
      this.bollMidSeries = this.lwcChart.addSeries(LWC.LineSeries, { color: palette.bollMid, lineWidth: 1.1, lineStyle: LWC.LineStyle.Dashed, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }, 0);
      this.bollLowerSeries = this.lwcChart.addSeries(LWC.LineSeries, { color: palette.bollLine, lineWidth: 1.2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }, 0);
    }
    if (this.candles.length && this.indicators?.boll) {
      const bollData = toLwcBollingerData(this.candles, this.indicators.boll, { preNormalized: true });
      this.bollUpperSeries.setData(bollData.upper);
      this.bollMidSeries.setData(bollData.middle);
      this.bollLowerSeries.setData(bollData.lower);
    }
  }

  _syncKeltnerSeries() {
    if (!this.lwcChart) return;
    if (!this._showKC) {
      this._safeRemoveSeries(this.kcUpperSeries);
      this._safeRemoveSeries(this.kcMidSeries);
      this._safeRemoveSeries(this.kcLowerSeries);
      this.kcUpperSeries = null;
      this.kcMidSeries = null;
      this.kcLowerSeries = null;
      return;
    }
    const palette = this._getPalette();
    const LWC = this.LWC;
    if (!this.kcUpperSeries) {
      this.kcUpperSeries = this.lwcChart.addSeries(LWC.LineSeries, { color: palette.kcLine, lineWidth: 1.2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }, 0);
      this.kcMidSeries = this.lwcChart.addSeries(LWC.LineSeries, { color: palette.kcMid, lineWidth: 1.1, lineStyle: LWC.LineStyle.Dashed, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }, 0);
      this.kcLowerSeries = this.lwcChart.addSeries(LWC.LineSeries, { color: palette.kcLine, lineWidth: 1.2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }, 0);
    }
    if (this.candles.length && this.indicators?.kc) {
      const kcData = toLwcBollingerData(this.candles, this.indicators.kc, { preNormalized: true });
      this.kcUpperSeries.setData(kcData.upper);
      this.kcMidSeries.setData(kcData.middle);
      this.kcLowerSeries.setData(kcData.lower);
    }
  }

  _syncVwapSeries() {
    if (!this.lwcChart) return;
    if (!this._showVWAP) {
      this._safeRemoveSeries(this.vwapSeries);
      this.vwapSeries = null;
      return;
    }
    const palette = this._getPalette();
    if (!this.vwapSeries) {
      this.vwapSeries = this.lwcChart.addSeries(
        this.LWC.LineSeries,
        {
          color: palette.vwapLine,
          lineWidth: 1.6,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false
        },
        0
      );
    }
    if (this.candles.length && this.indicators?.vwap) {
      this.vwapSeries.setData(toLwcLineData(this.candles, this.indicators.vwap, { preNormalized: true }));
    }
  }

  _syncSarSeries() {
    if (!this.lwcChart) return;
    if (!this._showSAR) {
      this._safeRemoveSeries(this.sarSeries);
      this.sarSeries = null;
      return;
    }
    const palette = this._getPalette();
    if (!this.sarSeries) {
      this.sarSeries = this.lwcChart.addSeries(
        this.LWC.LineSeries,
        {
          lineVisible: false,
          pointMarkersVisible: true,
          pointMarkersRadius: 2.2,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false
        },
        0
      );
    }
    if (this.candles.length && this.indicators?.sar) {
      this.sarSeries.setData(
        toLwcColoredLineData(
          this.candles,
          this.indicators.sar.values,
          this.indicators.sar.trend,
          { up: palette.bull, down: palette.bear },
          { preNormalized: true }
        )
      );
    }
  }

  _syncSuperTrendSeries() {
    if (!this.lwcChart) return;
    if (!this._showSuperTrend) {
      this._safeRemoveSeries(this.superTrendSeries);
      this.superTrendSeries = null;
      return;
    }
    const palette = this._getPalette();
    if (!this.superTrendSeries) {
      this.superTrendSeries = this.lwcChart.addSeries(
        this.LWC.LineSeries,
        {
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false
        },
        0
      );
    }
    if (this.candles.length && this.indicators?.supertrend) {
      this.superTrendSeries.setData(
        toLwcColoredLineData(
          this.candles,
          this.indicators.supertrend.values,
          this.indicators.supertrend.trend,
          { up: palette.bull, down: palette.bear },
          { preNormalized: true }
        )
      );
    }
  }

  _syncLuxPriceLines() {
    if (!this.candleSeries) return;
    for (const line of this.luxPriceLines) {
      try { this.candleSeries.removePriceLine(line); } catch { /* ignore */ }
    }
    this.luxPriceLines = [];

    if (!this._showLuxSR || !this.indicators?.luxSR || (this._showAIAnnotations && this.aiAnnotations)) return;
    const palette = this._getPalette();
    const { currentResistance, currentSupport } = this.indicators.luxSR;

    if (Number.isFinite(currentResistance)) {
      this.luxPriceLines.push(
        this.candleSeries.createPriceLine({
          price: currentResistance,
          color: palette.resistance,
          lineWidth: 1,
          lineStyle: this.LWC.LineStyle.Dashed,
          axisLabelVisible: true,
          title: 'Auto R'
        })
      );
    }
    if (Number.isFinite(currentSupport)) {
      this.luxPriceLines.push(
        this.candleSeries.createPriceLine({
          price: currentSupport,
          color: palette.support,
          lineWidth: 1,
          lineStyle: this.LWC.LineStyle.Dashed,
          axisLabelVisible: true,
          title: 'Auto S'
        })
      );
    }
  }

  _clearAllSeriesDataBeforeReload() {
    // CRITICAL: Clearing all auxiliary series before setting new timeframe data guarantees
    // Lightweight Charts never merges timestamps from previous timeframes (fixes 1w / 1M jump bug).
    try { this.volumeSeries?.setData([]); } catch { /* ignore */ }
    for (const s of this.emaSeriesMap.values()) { try { s.setData([]); } catch { /* ignore */ } }
    for (const s of this.smaSeriesMap.values()) { try { s.setData([]); } catch { /* ignore */ } }
    try { this.bollUpperSeries?.setData([]); } catch { /* ignore */ }
    try { this.bollMidSeries?.setData([]); } catch { /* ignore */ }
    try { this.bollLowerSeries?.setData([]); } catch { /* ignore */ }
    try { this.kcUpperSeries?.setData([]); } catch { /* ignore */ }
    try { this.kcMidSeries?.setData([]); } catch { /* ignore */ }
    try { this.kcLowerSeries?.setData([]); } catch { /* ignore */ }
    try { this.vwapSeries?.setData([]); } catch { /* ignore */ }
    try { this.sarSeries?.setData([]); } catch { /* ignore */ }
    try { this.superTrendSeries?.setData([]); } catch { /* ignore */ }
    try { this.macdHistSeries?.setData([]); } catch { /* ignore */ }
    try { this.macdLineSeries?.setData([]); } catch { /* ignore */ }
    try { this.macdSignalSeries?.setData([]); } catch { /* ignore */ }
    try { this.rsiSeries?.setData([]); } catch { /* ignore */ }
    try { this.kdjKSeries?.setData([]); } catch { /* ignore */ }
    try { this.kdjDSeries?.setData([]); } catch { /* ignore */ }
    try { this.kdjJSeries?.setData([]); } catch { /* ignore */ }
    try { this.atrSeries?.setData([]); } catch { /* ignore */ }
    try { this.cciSeries?.setData([]); } catch { /* ignore */ }
    try { this.obvSeries?.setData([]); } catch { /* ignore */ }
  }

  _applyPaletteToChart() {
    if (!this.lwcChart) return;
    const LWC = this.LWC;
    const palette = this._getPalette();

    this.lwcChart.applyOptions({
      layout: {
        background: { type: LWC.ColorType.Solid, color: palette.bg },
        textColor: palette.text,
        attributionLogo: true,
        panes: {
          enableResize: true,
          separatorColor: palette.paneBorder,
          separatorHoverColor: 'rgba(41, 98, 255, 0.25)'
        }
      },
      grid: {
        vertLines: { color: palette.grid },
        horzLines: { color: palette.grid }
      },
      crosshair: {
        vertLine: { color: palette.crosshair, labelBackgroundColor: palette.crosshairBg },
        horzLine: { color: palette.crosshair, labelBackgroundColor: palette.crosshairBg }
      },
      rightPriceScale: { borderColor: palette.paneBorder },
      timeScale: { borderColor: palette.paneBorder }
    });

    this.candleSeries?.applyOptions({
      upColor: palette.bull,
      downColor: palette.bear,
      borderUpColor: palette.bull,
      borderDownColor: palette.bear,
      wickUpColor: palette.bull,
      wickDownColor: palette.bear
    });

    this.bollUpperSeries?.applyOptions({ color: palette.bollLine });
    this.bollMidSeries?.applyOptions({ color: palette.bollMid });
    this.bollLowerSeries?.applyOptions({ color: palette.bollLine });
    this.kcUpperSeries?.applyOptions({ color: palette.kcLine });
    this.kcMidSeries?.applyOptions({ color: palette.kcMid });
    this.kcLowerSeries?.applyOptions({ color: palette.kcLine });
    this.vwapSeries?.applyOptions({ color: palette.vwapLine });
    if (this.macdLineSeries) this.macdLineSeries.applyOptions({ color: palette.macdLine });
    if (this.macdSignalSeries) this.macdSignalSeries.applyOptions({ color: palette.signalLine });

    if (this.candles.length) {
      this.volumeSeries?.setData(
        toLwcVolumeData(this.candles, { upColor: palette.volBull, downColor: palette.volBear, preNormalized: true })
      );
      if (this._showSAR) this._syncSarSeries();
      if (this._showSuperTrend) this._syncSuperTrendSeries();
      this._populateSubPaneData();
      this._syncLuxPriceLines();
    }

    this.annotationPrimitive?.setTheme(this.theme);
  }

  setTheme(theme) {
    this.theme = theme === 'dark' ? 'dark' : 'light';
    this._applyPaletteToChart();
  }

  setColorScheme(scheme) {
    this.colorScheme = scheme === 'cn' ? 'cn' : 'intl';
    this._applyPaletteToChart();
  }

  setLanguage(lang) {
    this.lang = lang || 'zh-CN';
    this.annotationPrimitive?.setLanguage(this.lang);
    if (this.annotationPrimitive && this.aiAnnotations) {
      this.annotationPrimitive.setAnnotations(this.aiAnnotations, {
        lang: this.lang
      });
    }
  }

  setEmaConfig({ showEMA, periods } = {}) {
    if (typeof showEMA === 'boolean') this._showEMA = showEMA;
    if (Array.isArray(periods)) {
      const clean = [...new Set(periods.map((n) => parseInt(n, 10)).filter((n) => Number.isFinite(n) && n >= 2 && n <= 500))]
        .sort((a, b) => a - b);
      this.emaPeriods = clean;
    }
    if (this.candles.length) {
      this.indicators = computeAllIndicators(this.candles, this.emaPeriods, this.interval, this._getActiveIndicatorFlags());
    }
    this._syncEmaSeries();
  }

  setTimezone(tz) {
    if (!tz) return;
    this.userTimezone = tz;
    this.exchangeTimezone = tz;
    const isIntraday = /[mh]$/.test(String(this.interval || ''));
    this.lwcChart?.applyOptions({
      localization: {
        timeFormatter: (time) =>
          formatLwcCrosshairTime(time, {
            interval: this.interval,
            timeZone: this.exchangeTimezone,
            tzAbbr: ''
          })
      },
      timeScale: {
        timeVisible: isIntraday,
        secondsVisible: false,
        tickMarkFormatter: (time, tickMarkType) =>
          formatLwcTickMark(time, tickMarkType, {
            interval: this.interval,
            timeZone: this.exchangeTimezone
          })
      }
    });
  }

  setData({ candles, events, instrument, interval }) {
    this.events = events || [];
    if (instrument) this.instrument = instrument;
    if (interval) this.interval = interval;

    const tzInfo = resolveExchangeTimezone({
      dataMeta: this.dataMeta,
      instrument: this.instrument,
      symbol: this.instrument?.symbol
    });
    this.exchangeTimezone = this.userTimezone || tzInfo.timeZone;
    this.timezoneAbbr = this.userTimezone ? '' : tzInfo.tzAbbr;

    const normalized = normalizeAndSortCandles(candles || [], {
      interval: this.interval,
      timeZone: this.exchangeTimezone
    });
    this.candles = normalized.map(({ time, open, high, low, close, volume }) => ({
      time,
      open,
      high,
      low,
      close,
      volume
    }));
    this.timeToIndexMap.clear();
    for (let i = 0; i < this.candles.length; i++) {
      this.timeToIndexMap.set(this.candles[i].time, i);
    }

    const lastClose = this.candles.length ? this.candles[this.candles.length - 1].close : 100;
    this.precision = getPrecision(lastClose);
    const minMove = Number((1 / Math.pow(10, this.precision)).toFixed(this.precision));

    this.candleSeries?.applyOptions({
      priceFormat: { type: 'price', precision: this.precision, minMove }
    });
    this.annotationPrimitive?.setPrecision(this.precision);

    const isIntraday = /[mh]$/.test(String(this.interval || ''));
    this.lwcChart?.applyOptions({
      localization: {
        timeFormatter: (time) =>
          formatLwcCrosshairTime(time, {
            interval: this.interval,
            timeZone: this.exchangeTimezone,
            tzAbbr: this.timezoneAbbr
          })
      },
      timeScale: {
        timeVisible: isIntraday,
        secondsVisible: false,
        tickMarkFormatter: (time, tickMarkType) =>
          formatLwcTickMark(time, tickMarkType, {
            interval: this.interval,
            timeZone: this.exchangeTimezone
          })
      }
    });

    this.indicators = computeAllIndicators(this.candles, this.emaPeriods, this.interval, this._getActiveIndicatorFlags());
    const palette = this._getPalette();

    // Clear all auxiliary series first so no stale timestamps from previous interval remain in timeScale
    this._clearAllSeriesDataBeforeReload();

    this.candleSeries?.setData(toLwcCandlestickData(this.candles, { preNormalized: true }));
    this.volumeSeries?.setData(
      toLwcVolumeData(this.candles, { upColor: palette.volBull, downColor: palette.volBear, preNormalized: true })
    );
    this.volumeSeries?.applyOptions({ visible: this._showVolume });

    this._syncEmaSeries();
    this._syncSmaSeries();
    this._syncBollingerSeries();
    this._syncKeltnerSeries();
    this._syncVwapSeries();
    this._syncSarSeries();
    this._syncSuperTrendSeries();
    this._syncLuxPriceLines();
    this._populateSubPaneData();

    this.fitDefaultZoom();
  }

  updateLiveCandle(candle) {
    if (!candle || !this.candles.length) return;
    const palette = this._getPalette();
    const formatted = toLwcRealtimeUpdate(candle, {
      upColor: palette.volBull,
      downColor: palette.volBear,
      interval: this.interval,
      timeZone: this.exchangeTimezone
    });
    if (!formatted) return;

    const { candleBar, volumeBar } = formatted;
    const lastIdx = this.candles.length - 1;
    const last = this.candles[lastIdx];

    if (candleBar.time < last.time) return;

    if (candleBar.time === last.time) {
      this.candles[lastIdx] = {
        time: candleBar.time,
        open: candleBar.open,
        high: candleBar.high,
        low: candleBar.low,
        close: candleBar.close,
        volume: volumeBar.value
      };
    } else {
      this.candles.push({
        time: candleBar.time,
        open: candleBar.open,
        high: candleBar.high,
        low: candleBar.low,
        close: candleBar.close,
        volume: volumeBar.value
      });
      this.timeToIndexMap.set(candleBar.time, this.candles.length - 1);
    }

    try {
      this.candleSeries?.update(candleBar);
      this.volumeSeries?.update(volumeBar);
    } catch {
      this.candleSeries?.setData(toLwcCandlestickData(this.candles, { preNormalized: true }));
      this.volumeSeries?.setData(
        toLwcVolumeData(this.candles, { upColor: palette.volBull, downColor: palette.volBear, preNormalized: true })
      );
    }

    this.indicators = computeAllIndicators(this.candles, this.emaPeriods, this.interval, this._getActiveIndicatorFlags());
    const latestIdx = this.candles.length - 1;
    const latestTime = this.candles[latestIdx].time;

    if (this._showEMA && this.indicators?.emaMap) {
      for (const period of this.emaPeriods) {
        const series = this.emaSeriesMap.get(period);
        const val = this.indicators.emaMap[period]?.[latestIdx];
        if (series && Number.isFinite(val)) {
          try { series.update({ time: latestTime, value: val }); } catch { /* ignore */ }
        }
      }
    }
    if (this._showSMA && this.indicators?.smaMap) {
      for (const cfg of SMA_CONFIGS) {
        const series = this.smaSeriesMap.get(cfg.period);
        const val = this.indicators.smaMap[cfg.period]?.[latestIdx];
        if (series && Number.isFinite(val)) {
          try { series.update({ time: latestTime, value: val }); } catch { /* ignore */ }
        }
      }
    }
    if (this._showBoll && this.indicators?.boll) {
      const u = this.indicators.boll.upper?.[latestIdx];
      const m = this.indicators.boll.mid?.[latestIdx];
      const l = this.indicators.boll.lower?.[latestIdx];
      if (Number.isFinite(u)) try { this.bollUpperSeries?.update({ time: latestTime, value: u }); } catch { /* ignore */ }
      if (Number.isFinite(m)) try { this.bollMidSeries?.update({ time: latestTime, value: m }); } catch { /* ignore */ }
      if (Number.isFinite(l)) try { this.bollLowerSeries?.update({ time: latestTime, value: l }); } catch { /* ignore */ }
    }
    if (this._showVWAP && this.indicators?.vwap) {
      const v = this.indicators.vwap[latestIdx];
      if (Number.isFinite(v)) try { this.vwapSeries?.update({ time: latestTime, value: v }); } catch { /* ignore */ }
    }
    if (this._showSAR && this.indicators?.sar) {
      const v = this.indicators.sar.values?.[latestIdx];
      const tr = this.indicators.sar.trend?.[latestIdx] ?? 1;
      if (Number.isFinite(v)) try { this.sarSeries?.update({ time: latestTime, value: v, color: tr >= 0 ? palette.bull : palette.bear }); } catch { /* ignore */ }
    }
    if (this._showSuperTrend && this.indicators?.supertrend) {
      const v = this.indicators.supertrend.values?.[latestIdx];
      const tr = this.indicators.supertrend.trend?.[latestIdx] ?? 1;
      if (Number.isFinite(v)) try { this.superTrendSeries?.update({ time: latestTime, value: v, color: tr >= 0 ? palette.bull : palette.bear }); } catch { /* ignore */ }
    }
    if (this._showKC && this.indicators?.kc) {
      const u = this.indicators.kc.upper?.[latestIdx];
      const m = this.indicators.kc.mid?.[latestIdx];
      const l = this.indicators.kc.lower?.[latestIdx];
      if (Number.isFinite(u)) try { this.kcUpperSeries?.update({ time: latestTime, value: u }); } catch { /* ignore */ }
      if (Number.isFinite(m)) try { this.kcMidSeries?.update({ time: latestTime, value: m }); } catch { /* ignore */ }
      if (Number.isFinite(l)) try { this.kcLowerSeries?.update({ time: latestTime, value: l }); } catch { /* ignore */ }
    }
    if (this._showMACD && this.indicators?.macd) {
      const mVal = this.indicators.macd.macd?.[latestIdx];
      const sVal = this.indicators.macd.signal?.[latestIdx];
      const hVal = this.indicators.macd.hist?.[latestIdx];
      const prevH = latestIdx > 0 ? (this.indicators.macd.hist?.[latestIdx - 1] ?? 0) : 0;
      if (Number.isFinite(hVal)) {
        const hColor = hVal >= 0
          ? (hVal >= prevH ? palette.histUpStrong : palette.histUpWeak)
          : (hVal <= prevH ? palette.histDownStrong : palette.histDownWeak);
        try { this.macdHistSeries?.update({ time: latestTime, value: hVal, color: hColor }); } catch { /* ignore */ }
      }
      if (Number.isFinite(mVal)) try { this.macdLineSeries?.update({ time: latestTime, value: mVal }); } catch { /* ignore */ }
      if (Number.isFinite(sVal)) try { this.macdSignalSeries?.update({ time: latestTime, value: sVal }); } catch { /* ignore */ }
    }
    if (this._showRSI && this.indicators?.rsi) {
      const r = this.indicators.rsi[latestIdx];
      if (Number.isFinite(r)) try { this.rsiSeries?.update({ time: latestTime, value: r }); } catch { /* ignore */ }
    }
    if (this._showKDJ && this.indicators?.kdj) {
      const kv = this.indicators.kdj.k?.[latestIdx];
      const dv = this.indicators.kdj.d?.[latestIdx];
      const jv = this.indicators.kdj.j?.[latestIdx];
      if (Number.isFinite(kv)) try { this.kdjKSeries?.update({ time: latestTime, value: kv }); } catch { /* ignore */ }
      if (Number.isFinite(dv)) try { this.kdjDSeries?.update({ time: latestTime, value: dv }); } catch { /* ignore */ }
      if (Number.isFinite(jv)) try { this.kdjJSeries?.update({ time: latestTime, value: jv }); } catch { /* ignore */ }
    }
    if (this._showATR && this.indicators?.atr) {
      const a = this.indicators.atr[latestIdx];
      if (Number.isFinite(a)) try { this.atrSeries?.update({ time: latestTime, value: a }); } catch { /* ignore */ }
    }
    if (this._showCCI && this.indicators?.cci) {
      const c = this.indicators.cci[latestIdx];
      if (Number.isFinite(c)) try { this.cciSeries?.update({ time: latestTime, value: c }); } catch { /* ignore */ }
    }
    if (this._showOBV && this.indicators?.obv) {
      const o = this.indicators.obv[latestIdx];
      if (Number.isFinite(o)) try { this.obvSeries?.update({ time: latestTime, value: o }); } catch { /* ignore */ }
    }
  }

  mergeBackfillCandles(incomingCandles = []) {
    if (!Array.isArray(incomingCandles) || !incomingCandles.length) {
      return { addedCount: 0, updatedCount: 0 };
    }
    const prevLastTime = this.candles.length ? this.candles[this.candles.length - 1].time : -Infinity;
    const tailIncoming = incomingCandles.filter((c) => c && Number(c.time) >= prevLastTime);
    if (tailIncoming.length === incomingCandles.length && tailIncoming.length <= 2) {
      for (const bar of tailIncoming) {
        this.updateLiveCandle(bar);
      }
      return {
        addedCount: tailIncoming.filter((c) => Number(c.time) > prevLastTime).length,
        updatedCount: tailIncoming.filter((c) => Number(c.time) === prevLastTime).length
      };
    }

    const { merged, addedCount, updatedCount } = mergeCandlesByTimestamp(this.candles, incomingCandles);
    if (!addedCount && !updatedCount) return { addedCount: 0, updatedCount: 0 };

    this.candles = merged;
    this.timeToIndexMap.clear();
    for (let i = 0; i < this.candles.length; i++) {
      this.timeToIndexMap.set(this.candles[i].time, i);
    }
    const palette = this._getPalette();
    this.candleSeries?.setData(toLwcCandlestickData(this.candles, { preNormalized: true }));
    this.volumeSeries?.setData(
      toLwcVolumeData(this.candles, { upColor: palette.volBull, downColor: palette.volBear, preNormalized: true })
    );
    this.indicators = computeAllIndicators(this.candles, this.emaPeriods, this.interval, this._getActiveIndicatorFlags());
    this._syncEmaSeries();
    this._syncSmaSeries();
    this._syncBollingerSeries();
    this._syncKeltnerSeries();
    this._syncVwapSeries();
    this._syncSarSeries();
    this._syncSuperTrendSeries();
    this._populateSubPaneData();
    return { addedCount, updatedCount };
  }

  setAIAnnotations(annotations) {
    this.aiAnnotations = annotations || null;
    // Guarantee Layer 1 Red ZigZag is always computed if candles are loaded and zigzag is missing
    if (this.aiAnnotations && (!Array.isArray(this.aiAnnotations.zigzag) || this.aiAnnotations.zigzag.length < 2) && this.candles.length >= 5) {
      this.aiAnnotations = {
        ...this.aiAnnotations,
        zigzag: computeRedZigZagSwings(this.candles, {
          sensitivity: this.zigzagSensitivity,
          skipUnclosedLastBar: this.interval === '1d',
          includeLiveTail: true
        })
      };
    }
    this._showAIAnnotations = true;
    this._syncLuxPriceLines();
    const curPrefix = this.instrument?.market === 'in' ? '₹' : this.instrument?.market === 'us' ? '$' : this.instrument?.market === 'hk' ? 'HK$' : this.instrument?.market === 'cn' ? '¥' : '';
    this.annotationPrimitive?.setAnnotations(this.aiAnnotations, {
      theme: this.theme,
      precision: this.precision,
      layers: this.aiLayerFlags,
      visible: true,
      lang: this.lang,
      currencyPrefix: curPrefix
    });
  }

  recomputeZigZag(sensitivity = this.zigzagSensitivity) {
    this.zigzagSensitivity = sensitivity || 'standard';
    if (!this.candles.length) return [];
    const nextSwings = computeRedZigZagSwings(this.candles, {
      sensitivity: this.zigzagSensitivity,
      skipUnclosedLastBar: this.interval === '1d',
      includeLiveTail: true
    });
    if (this.aiAnnotations) {
      this.aiAnnotations = {
        ...this.aiAnnotations,
        zigzag: nextSwings
      };
      this.annotationPrimitive?.setAnnotations(this.aiAnnotations, {
        theme: this.theme,
        precision: this.precision,
        layers: this.aiLayerFlags,
        visible: this._showAIAnnotations,
        lang: this.lang
      });
    }
    return nextSwings;
  }

  setAnnotationLayerVisibility(partialLayers = {}) {
    if (partialLayers && typeof partialLayers === 'object') {
      this.aiLayerFlags = { ...this.aiLayerFlags, ...partialLayers };
      this.aiLayerFlags.patterns = Boolean(
        this.aiLayerFlags.patternTriangles ||
        this.aiLayerFlags.patternBox ||
        this.aiLayerFlags.patternFlags ||
        this.aiLayerFlags.patternReversals
      );
      this.annotationPrimitive?.setLayers(this.aiLayerFlags);
    }
    return { ...this.aiLayerFlags };
  }

  getAnnotationLayerVisibility() {
    return { ...this.aiLayerFlags };
  }

  clearAIAnnotations() {
    this.aiAnnotations = null;
    this.highlightPrice = null;
    if (this.highlightTimer) {
      clearTimeout(this.highlightTimer);
      this.highlightTimer = null;
    }
    this.annotationPrimitive?.clear();
    this._syncLuxPriceLines();
  }

  getAnnotationLayout() {
    return this.annotationPrimitive?.getLastRenderedLayout() || null;
  }

  highlightLevel(price) {
    this.highlightPrice = price;
    if (this.highlightTimer) clearTimeout(this.highlightTimer);
    this.annotationPrimitive?.setHighlightPrice(price);
    this.highlightTimer = setTimeout(() => {
      this.highlightPrice = null;
      this.annotationPrimitive?.setHighlightPrice(null);
    }, 2400);
  }

  fitDefaultZoom() {
    if (!this.lwcChart || !this.candles.length) return;
    const n = this.candles.length;
    const iv = String(this.interval || '1d');
    const targetBars = iv.endsWith('M') ? 72 : iv.endsWith('w') ? 104 : iv === '1d' ? 250 : 120;
    const visibleBars = Math.min(n, targetBars);
    const fromIdx = Math.max(0, n - visibleBars);
    const rightPad = Math.min(10, Math.max(4, Math.round(visibleBars * 0.08)));

    const ts = this.lwcChart.timeScale();
    ts.setVisibleLogicalRange({
      from: fromIdx,
      to: n - 1 + rightPad
    });
    this.candleSeries?.priceScale().setAutoScale(true);
  }

  resetChartView() {
    this.fitDefaultZoom();
  }

  getPriceAtY(offsetY) {
    if (!this.candleSeries || !Number.isFinite(offsetY)) return null;
    const p = this.candleSeries.coordinateToPrice(offsetY);
    return Number.isFinite(p) ? Number(p.toFixed(this.precision)) : null;
  }

  setVisibleRangePreset(preset = '1Y') {
    if (!this.lwcChart || !this.candles.length) return;
    const n = this.candles.length;
    const lastSec = this.candles[n - 1].time;
    const presetDays = {
      '1D': 1,
      '5D': 5,
      '1M': 30,
      '3M': 90,
      '6M': 180,
      '1Y': 365,
      '5Y': 365 * 5
    };
    if (preset === 'All') {
      this.lwcChart.timeScale().fitContent();
      this.candleSeries?.priceScale().setAutoScale(true);
      return;
    }
    let fromSec;
    if (preset === 'YTD') {
      const d = new Date(lastSec * 1000);
      fromSec = Math.floor(Date.UTC(d.getUTCFullYear(), 0, 1) / 1000);
    } else {
      const days = presetDays[preset] || 180;
      fromSec = lastSec - days * 86400;
    }
    let startIdx = this.candles.findIndex((c) => c.time >= fromSec);
    if (startIdx < 0) startIdx = 0;
    const minBars = Math.min(n, 15);
    if (n - startIdx < minBars) startIdx = Math.max(0, n - minBars);
    this.lwcChart.timeScale().setVisibleLogicalRange({
      from: startIdx,
      to: n - 1 + 8
    });
    this.candleSeries?.priceScale().setAutoScale(true);
  }

  zoomBy(factor) {
    if (!this.lwcChart || !this.candles.length) return;
    const ts = this.lwcChart.timeScale();
    const range = ts.getVisibleLogicalRange();
    if (!range) return;
    const span = Math.max(10, range.to - range.from);
    const nextSpan = Math.max(12, Math.min(this.candles.length + 40, span / factor));
    const center = range.to - span * 0.25;
    ts.setVisibleLogicalRange({
      from: center - nextSpan * 0.75,
      to: center + nextSpan * 0.25
    });
  }

  resize() {
    const rect = (this.container || this.stageEl)?.getBoundingClientRect();
    if (!rect || rect.width < 10 || rect.height < 10) return;
    this.width = Math.floor(rect.width);
    this.height = Math.floor(rect.height);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (this.lwcChart) {
      this.lwcChart.resize(this.width, this.height, true);
    }
  }

  getGeometry() {
    const n = this.candles.length;
    let mainPaneSize = { width: Math.max(120, this.width - 78), height: Math.max(120, this.height - 28) };
    let priceAxisW = 78;
    let timeAxisH = 28;

    try {
      if (this.lwcChart) {
        const ps = this.lwcChart.paneSize(0);
        if (ps && ps.width > 0 && ps.height > 0) mainPaneSize = ps;
        const pw = this.candleSeries?.priceScale()?.width?.() || 0;
        if (pw > 0) priceAxisW = pw;
        const th = this.lwcChart.timeScale()?.height?.() || 0;
        if (th > 0) timeAxisH = th;
      }
    } catch { /* fallback */ }

    const plotLeft = 0;
    const plotTop = 0;
    const plotWidth = mainPaneSize.width;
    const mainHeight = mainPaneSize.height;
    const totalPlotH = Math.max(mainHeight, this.height - timeAxisH);
    const macdHeight = this._showMACD ? Math.max(0, totalPlotH - mainHeight) : 0;

    let visibleStart = Math.max(0, n - 120);
    let visibleEnd = Math.max(0, n - 1);
    const logicalRange = this.lwcChart?.timeScale()?.getVisibleLogicalRange?.();
    if (logicalRange && Number.isFinite(logicalRange.from) && Number.isFinite(logicalRange.to)) {
      visibleStart = Math.max(0, Math.floor(logicalRange.from));
      visibleEnd = Math.min(Math.max(0, n - 1), Math.ceil(logicalRange.to));
    }

    let minP = Infinity;
    let maxP = -Infinity;
    for (let i = visibleStart; i <= visibleEnd; i++) {
      const c = this.candles[i];
      if (!c) continue;
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
    }
    if (!Number.isFinite(minP) || !Number.isFinite(maxP) || minP === maxP) {
      minP = 90;
      maxP = 110;
    }

    const fallbackSpan = Math.max(1, visibleEnd - visibleStart + 6);
    const fallbackIndexToX = (idx) => ((idx - visibleStart) / fallbackSpan) * plotWidth;
    const fallbackXToIndex = (x) => visibleStart + (x / Math.max(1, plotWidth)) * fallbackSpan;
    const fallbackPriceToY = (p) => plotTop + 24 + ((maxP - p) / Math.max(1e-9, maxP - minP)) * Math.max(40, mainHeight - 48);
    const fallbackYToPrice = (y) => maxP - ((y - plotTop - 24) / Math.max(40, mainHeight - 48)) * (maxP - minP);

    const indexToX = (idx) => {
      const coord = this.lwcChart?.timeScale()?.logicalToCoordinate?.(idx);
      return coord !== null && coord !== undefined && Number.isFinite(Number(coord))
        ? Number(coord)
        : fallbackIndexToX(idx);
    };

    const xToIndex = (x) => {
      const logical = this.lwcChart?.timeScale()?.coordinateToLogical?.(x);
      return logical !== null && logical !== undefined && Number.isFinite(Number(logical))
        ? Number(logical)
        : fallbackXToIndex(x);
    };

    const priceToY = (p) => {
      const coord = this.candleSeries?.priceToCoordinate?.(p);
      return coord !== null && coord !== undefined && Number.isFinite(Number(coord))
        ? Number(coord)
        : fallbackPriceToY(p);
    };

    const yToPrice = (y) => {
      const price = this.candleSeries?.coordinateToPrice?.(y);
      return price !== null && price !== undefined && Number.isFinite(Number(price))
        ? Number(price)
        : fallbackYToPrice(y);
    };

    return {
      width: this.width,
      height: this.height,
      theme: this.theme,
      colorScheme: this.colorScheme,
      lang: this.lang,
      precision: this.precision,
      plotLeft,
      plotTop,
      plotWidth,
      plotHeight: mainHeight,
      mainHeight,
      macdTop: mainHeight,
      macdHeight,
      priceAxisWidth: priceAxisW,
      timeAxisTop: totalPlotH,
      timeAxisHeight: timeAxisH,
      visibleStart,
      visibleEnd,
      minPrice: minP,
      maxPrice: maxP,
      indexToX,
      xToIndex,
      priceToY,
      yToPrice
    };
  }

  getVisibleRange() {
    const geo = this.getGeometry();
    return { visibleStart: geo.visibleStart, visibleEnd: geo.visibleEnd };
  }

  captureSnapshot({ includeCurrentAI = false } = {}) {
    const geo = this.getGeometry();
    const prevVis = this._showAIAnnotations;
    const wantAI = Boolean(includeCurrentAI && this.aiAnnotations);
    if (this.annotationPrimitive && prevVis !== wantAI) {
      this.annotationPrimitive.setVisible(wantAI);
    }

    let cleanDataUrl = '';
    let shotWidth = this.width;
    let shotHeight = this.height;
    let dprUsed = this.dpr;

    try {
      if (this.lwcChart && typeof this.lwcChart.takeScreenshot === 'function') {
        const shotCanvas = this.lwcChart.takeScreenshot(true, false);
        shotWidth = shotCanvas.width;
        shotHeight = shotCanvas.height;
        dprUsed = this.width > 0 ? shotCanvas.width / this.width : this.dpr;
        cleanDataUrl = shotCanvas.toDataURL('image/png');
      }
    } finally {
      if (this.annotationPrimitive && prevVis !== wantAI) {
        this.annotationPrimitive.setVisible(prevVis);
      }
    }

    const lastCandle = this.candles.length ? { ...this.candles[this.candles.length - 1] } : null;
    const prevCandle = this.candles.length > 1 ? { ...this.candles[this.candles.length - 2] } : lastCandle;

    return {
      cleanDataUrl,
      width: this.width,
      height: this.height,
      bitmapWidth: shotWidth,
      bitmapHeight: shotHeight,
      dpr: dprUsed,
      theme: this.theme,
      geometry: geo,
      visibleStart: geo.visibleStart,
      visibleEnd: geo.visibleEnd,
      instrument: { ...this.instrument },
      interval: this.interval,
      latestCandle: lastCandle,
      prevClose: prevCandle?.close ?? null,
      dataMeta: this.dataMeta ? { ...this.dataMeta } : null,
      capturedAt: Date.now()
    };
  }

  render() {
    if (this.volumeSeries) this.volumeSeries.applyOptions({ visible: this._showVolume });
    this._syncEmaSeries();
    this._syncSmaSeries();
    this._syncBollingerSeries();
    this._syncKeltnerSeries();
    this._syncVwapSeries();
    this._syncSarSeries();
    this._syncSuperTrendSeries();
    this._syncLuxPriceLines();
    this._populateSubPaneData();
    this.annotationPrimitive?.setLayers(this.aiLayerFlags);
    this.annotationPrimitive?.setVisible(this._showAIAnnotations);
  }
}
