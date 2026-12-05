/**
 * ChartCopilot Main Application Coordinator.
 * Connects live multi-market K-line feeds (Binance WebSocket + Yahoo/Server polling),
 * interactive ChartEngine, SymbolSearchModal, AICopilotController, ScreenshotStudio,
 * modular Watchlist/Fundamentals/Alerts/ChartExtras controllers, custom K-line timeframes,
 * and BYOK Settings modal.
 */

import { ChartEngine } from './lwcChartEngine.js';
import { formatPrice, formatVolume, getPrecision, PRESET_EMA_PERIODS, getEmaColor } from './indicators.js';
import { SymbolSearchModal } from './symbolSearch.js';
import { ScreenshotStudio } from './screenshotAnnotator.js';
import { AICopilotController, PROVIDER_PRESETS, formatFeedStatusDisplay } from './aiCopilot.js';
import { getLangPack, formatIntervalLabel, getChartAnnotationLexicon } from './i18n.js';
import { escapeHtml } from './sanitize.js';
import { RealtimeStreamManager, STREAM_CONFIG } from './realtimeStream.js';
import {
  safeStorageGet,
  safeStorageSet,
  safeStorageGetJson,
  safeStorageSetJson
} from './clientUtils.js';
import { watchlistControllerMethods } from './controllers/watchlistController.js';
import { fundamentalsControllerMethods } from './controllers/fundamentalsController.js';
import { alertsControllerMethods } from './controllers/alertsController.js';
import { chartExtrasControllerMethods } from './controllers/chartExtrasController.js';

const PRESET_TIMEFRAMES = [
  '1m', '2m', '3m', '5m', '10m', '15m', '30m', '45m',
  '1h', '2h', '3h', '4h',
  '1d', '1w', '1M', '3M', '6M', '12M'
];
const CUSTOM_TF_LIMITS = {
  m: { min: 1, max: 1440 },
  h: { min: 1, max: 168 },
  d: { min: 1, max: 365 },
  w: { min: 1, max: 52 },
  M: { min: 1, max: 12 }
};

class ChartCopilotApp {
  constructor() {
    const urlParams = new URLSearchParams(window.location.search);
    const paramSymbol = (urlParams.get('symbol') || '').trim();
    const paramInterval = (urlParams.get('interval') || '').trim();
    this._pendingAutoAnalyze = urlParams.get('autoAnalyze') === '1';

    this.currentSymbol = paramSymbol || safeStorageGet('chartcopilot_last_symbol', 'ALKALI.NS');
    this.currentInterval = paramInterval || safeStorageGet('chartcopilot_last_interval', '1d');
    this.currentInstrument = null;
    this.theme = safeStorageGet('chartcopilot_theme', 'light');
    this.colorScheme = safeStorageGet('chartcopilot_color_scheme_v1', 'intl');
    // AI Copilot, Fundamentals, Watchlist & Alerts ALWAYS stay Simplified Chinese;
    // top-right language switcher ONLY affects chart labels & annotations.
    this.uiLang = 'zh-CN';
    this.chartLang = safeStorageGet('chartcopilot_chart_lang', 'zh-CN');
    this.emaPeriods = this._loadSavedEmaPeriods();
    const savedShowEma = safeStorageGet('chartcopilot_show_ema_v2', null);
    this.showEMA = savedShowEma === null ? false : savedShowEma === 'true';
    const savedShowSma = safeStorageGet('chartcopilot_show_sma_v1', null);
    this.showSMA = savedShowSma === null ? true : savedShowSma === 'true';

    this.customIntervals = this._loadCustomIntervals();
    this.lastFeedSource = 'live';
    this.lastFeedMeta = null;
    this.streamState = 'idle';
    this.lastStreamStatus = null;
    this._loadSymbolSeq = 0;
    this._loadSymbolAbort = null;
    this.watchlist = this._loadWatchlist();
    this.watchlistQuotes = new Map();
    this._selectedNoteSymbol = null;
    this._isEditingNote = false;
    this._dragSourceSymbol = null;
    this.alerts = this._loadAlerts();
    this.alertLogs = this._loadAlertLogs();
    this._strongAlertSymbol = null;
    this._alertMessageDirty = false;
    this.displayTimezone = safeStorageGet('chartcopilot_tz_v1', 'Asia/Kolkata');
    this._lastContextPrice = null;
    this._fundReqId = 0;
    this._fundAbortController = null;
    this._fundamentalsData = null;
    this._finModes = { income: 'quarterly', balanceSheet: 'quarterly', cashFlow: 'annual' };
    this._chartLayerPrefs = this._loadChartLayerPrefs();
    this._zigzagSensitivity = this._loadZigZagSensitivity();

    this._initElements();
    this._initModules();
    this._initStreamManager();
    this._initTradingViewExtras();
    this._applyTheme(this.theme);
    this._applyColorScheme(this.colorScheme, { silent: true });
    this._applyLanguage('zh-CN', this.chartLang);
    this._renderCustomTimeframeUI();
    this._syncEmaPickerUI();
    this._syncChartLayerBarUI();
    this._bindEvents();
    this._syncSettingsUI();
    this.loadSymbol(this.currentSymbol, this.currentInterval);
  }

  _loadZigZagSensitivity() {
    const saved = safeStorageGet('chartcopilot_zigzag_sensitivity_v1', '');
    if (saved === 'loose' || saved === 'standard' || saved === 'fine') {
      return saved;
    }
    return 'standard';
  }

  _saveZigZagSensitivity() {
    safeStorageSet('chartcopilot_zigzag_sensitivity_v1', this._zigzagSensitivity);
  }

  _loadChartLayerPrefs() {
    const defaults = {
      zigzag: true,
      trendlines: true,
      horizontalLevels: true,
      patternTriangles: true,
      patternBox: true,
      patternFlags: true,
      patternReversals: true
    };
    const parsedV2 = safeStorageGetJson('chartcopilot_layer_visibility_v2', null);
    if (parsedV2 && typeof parsedV2 === 'object' && !Array.isArray(parsedV2)) {
      return {
        zigzag: parsedV2.zigzag !== false,
        trendlines: parsedV2.trendlines !== false,
        horizontalLevels: parsedV2.horizontalLevels !== false,
        patternTriangles: parsedV2.patternTriangles !== false,
        patternBox: parsedV2.patternBox !== false,
        patternFlags: parsedV2.patternFlags !== false,
        patternReversals: parsedV2.patternReversals !== false
      };
    }
    const parsedV1 = safeStorageGetJson('chartcopilot_chart_layers_v1', null);
    if (parsedV1 && typeof parsedV1 === 'object' && !Array.isArray(parsedV1)) {
      const patAll = parsedV1.patterns !== false;
      return {
        zigzag: parsedV1.zigzag !== false,
        trendlines: parsedV1.trendlines !== false,
        horizontalLevels: parsedV1.horizontalLevels !== false,
        patternTriangles: patAll,
        patternBox: patAll,
        patternFlags: patAll,
        patternReversals: patAll
      };
    }
    return defaults;
  }

  _saveChartLayerPrefs() {
    safeStorageSetJson('chartcopilot_layer_visibility_v2', this._chartLayerPrefs);
  }

  _getChartAnnotationKey(symbol = this.currentInstrument?.symbol || this.currentSymbol, interval = this.currentInterval) {
    return `${String(symbol || '').trim().toUpperCase()}::${String(interval || '1d').trim()}`;
  }

  _computeCandleFingerprint(candles) {
    if (!Array.isArray(candles) || !candles.length) return '';
    const first = candles[0];
    const last = candles[candles.length - 1];
    return `${candles.length}|${first?.time ?? ''}|${last?.time ?? ''}`;
  }

  _loadPersistedAiAnnotations() {
    if (this._persistedAiAnnotations && typeof this._persistedAiAnnotations === 'object') {
      return this._persistedAiAnnotations;
    }
    const parsed = safeStorageGetJson('chartcopilot_persisted_ai_ann_v1', null);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      this._persistedAiAnnotations = parsed;
      return parsed;
    }
    this._persistedAiAnnotations = {};
    return this._persistedAiAnnotations;
  }

  _flushPersistedAiAnnotations() {
    const store = this._loadPersistedAiAnnotations();
    const entries = Object.entries(store);
    if (entries.length > 16) {
      entries.sort((a, b) => (b[1]?.savedAt || 0) - (a[1]?.savedAt || 0));
      this._persistedAiAnnotations = Object.fromEntries(entries.slice(0, 16));
    }
    safeStorageSetJson('chartcopilot_persisted_ai_ann_v1', this._persistedAiAnnotations);
  }

  _persistCurrentAiAnnotations(annotations) {
    if (!annotations) return;
    const candles = this.chart?.candles;
    const key = this._getChartAnnotationKey();
    const fp = this._computeCandleFingerprint(candles);
    if (!key || !fp || !candles?.length) return;
    const refIdx = Math.max(0, candles.length - 2);
    const refCandle = candles[refIdx];
    const store = this._loadPersistedAiAnnotations();
    store[key] = {
      annotations,
      fingerprint: fp,
      firstTime: candles[0].time,
      lastTime: candles[candles.length - 1].time,
      refBar: refCandle ? { time: refCandle.time, close: refCandle.close } : null,
      savedAt: Date.now()
    };
    this._flushPersistedAiAnnotations();
  }

  _remapAnnotationsToCandles(annotations, candles) {
    if (!annotations || typeof annotations !== 'object' || !Array.isArray(candles) || !candles.length) {
      return null;
    }
    const timeToIndex = new Map();
    for (let i = 0; i < candles.length; i++) {
      timeToIndex.set(candles[i].time, i);
    }
    const resolveIdx = (time, fallbackIdx) => {
      if (time !== undefined && time !== null && timeToIndex.has(time)) {
        return timeToIndex.get(time);
      }
      return Number.isFinite(fallbackIdx) ? Math.max(0, Math.min(candles.length - 1, fallbackIdx)) : 0;
    };
    const remapAnchor = (a) => (a && typeof a === 'object'
      ? { ...a, index: resolveIdx(a.time, a.index) }
      : a);
    const remapAnchors = (arr) => (Array.isArray(arr) ? arr.map(remapAnchor) : arr);

    return {
      ...annotations,
      zigzag: [],
      horizontalLevels: (annotations.horizontalLevels || []).map((lvl) => ({
        ...lvl,
        startIndex: resolveIdx(lvl.startTime, lvl.startIndex),
        endIndex: resolveIdx(lvl.endTime, lvl.endIndex),
        anchorIndex: resolveIdx(lvl.anchorTime, lvl.anchorIndex),
        anchors: remapAnchors(lvl.anchors)
      })),
      trendlines: (annotations.trendlines || []).map((tl) => ({
        ...tl,
        startIndex: resolveIdx(tl.startTime, tl.startIndex),
        endIndex: resolveIdx(tl.endTime, tl.endIndex),
        startAnchor: remapAnchor(tl.startAnchor),
        endAnchor: remapAnchor(tl.endAnchor),
        anchors: remapAnchors(tl.anchors),
        touchAnchors: remapAnchors(tl.touchAnchors)
      })),
      channels: (annotations.channels || []).map((ch) => ({
        ...ch,
        startIndex: resolveIdx(ch.upper?.startTime ?? ch.lower?.startTime, ch.startIndex),
        endIndex: resolveIdx(ch.upper?.endTime ?? ch.lower?.endTime, ch.endIndex),
        points: remapAnchors(ch.points)
      })),
      patterns: (annotations.patterns || []).map((pat) => ({
        ...pat,
        startIndex: resolveIdx(pat.startTime, pat.startIndex),
        endIndex: resolveIdx(pat.endTime, pat.endIndex),
        upperAnchor: remapAnchor(pat.upperAnchor),
        lowerAnchor: remapAnchor(pat.lowerAnchor),
        anchors: remapAnchors(pat.anchors),
        points: remapAnchors(pat.points)
      })),
      signals: (annotations.signals || []).map((sig) => ({
        ...sig,
        index: resolveIdx(sig.time, sig.index),
        startAnchor: remapAnchor(sig.startAnchor),
        endAnchor: remapAnchor(sig.endAnchor),
        anchors: remapAnchors(sig.anchors)
      }))
    };
  }

  _getPersistedAiAnnotationsFor(symbol, interval, candles) {
    const key = this._getChartAnnotationKey(symbol, interval);
    const fp = this._computeCandleFingerprint(candles);
    if (!key || !fp || !Array.isArray(candles) || !candles.length) return null;
    const store = this._loadPersistedAiAnnotations();
    const rec = store[key];
    if (!rec || !rec.annotations) return null;
    if (rec.fingerprint === fp) {
      return rec.annotations;
    }

    // Check time-range overlap and split/dividend drift against reference bar
    const curFirstTime = candles[0].time;
    const curLastTime = candles[candles.length - 1].time;
    const hasOverlap =
      (!Number.isFinite(rec.firstTime) || curLastTime >= rec.firstTime) &&
      (!Number.isFinite(rec.lastTime) || curFirstTime <= rec.lastTime);

    let splitDrifted = false;
    if (hasOverlap && rec.refBar && Number.isFinite(rec.refBar.time) && Number.isFinite(rec.refBar.close) && rec.refBar.close > 0) {
      const matched = candles.find((c) => c.time === rec.refBar.time);
      if (matched && Math.abs(matched.close - rec.refBar.close) / rec.refBar.close > 0.015) {
        splitDrifted = true;
      }
    }

    if (!hasOverlap || splitDrifted) {
      delete store[key];
      this._flushPersistedAiAnnotations();
      return null;
    }

    const remapped = this._remapAnnotationsToCandles(rec.annotations, candles);
    if (!remapped) return null;

    const refIdx = Math.max(0, candles.length - 2);
    const refCandle = candles[refIdx];
    store[key] = {
      annotations: remapped,
      fingerprint: fp,
      firstTime: curFirstTime,
      lastTime: curLastTime,
      refBar: refCandle ? { time: refCandle.time, close: refCandle.close } : rec.refBar,
      savedAt: rec.savedAt || Date.now()
    };
    this._flushPersistedAiAnnotations();
    return remapped;
  }

  _clearCurrentAiAnnotations() {
    const key = this._getChartAnnotationKey();
    const store = this._loadPersistedAiAnnotations();
    if (key && store[key]) {
      delete store[key];
      this._flushPersistedAiAnnotations();
    }
    this.chart.clearAIAnnotations();
    this._hideAiLayerBar();
  }

  _isAnyPatternLayerEnabled() {
    const p = this._chartLayerPrefs;
    return Boolean(p.patternTriangles || p.patternBox || p.patternFlags || p.patternReversals);
  }

  _syncChartLayerBarUI() {
    const anyPatterns = this._isAnyPatternLayerEnabled();
    if (this.chart) {
      this.chart.zigzagSensitivity = this._zigzagSensitivity;
      this.chart.setAnnotationLayerVisibility({
        ...this._chartLayerPrefs,
        patterns: anyPatterns
      });
    }
    this.el?.chartLayerBtns?.forEach((btn) => {
      const key = btn.dataset.chartLayer;
      if (!key) return;
      if (key === 'patterns') {
        btn.classList.toggle('active', anyPatterns);
      } else if (key in this._chartLayerPrefs) {
        btn.classList.toggle('active', Boolean(this._chartLayerPrefs[key]));
      }
    });
    document.querySelectorAll('[data-ctx-layer]').forEach((cb) => {
      const key = cb.dataset.ctxLayer;
      if (key && key in this._chartLayerPrefs) {
        cb.checked = Boolean(this._chartLayerPrefs[key]);
      }
    });
    document.querySelectorAll('[data-zz-sensitivity]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.zzSensitivity === this._zigzagSensitivity);
    });
    const presetHint = document.getElementById('ctxLayersPresetHint');
    if (presetHint) {
      presetHint.hidden = Boolean(this.chart?.aiAnnotations);
    }
  }

  _loadSavedEmaPeriods() {
    const parsed = safeStorageGetJson('chartcopilot_ema_periods_v1', null);
    if (Array.isArray(parsed)) {
      const valid = [...new Set(parsed.map((n) => parseInt(n, 10)).filter((n) => Number.isFinite(n) && n >= 2 && n <= 500))]
        .sort((a, b) => a - b);
      if (valid.length) return valid;
    }
    return [5, 10, 20];
  }

  _loadCustomIntervals() {
    const parsed = safeStorageGetJson('chartcopilot_custom_intervals_v1', null);
    if (Array.isArray(parsed)) {
      return [...new Set(parsed.filter((iv) => typeof iv === 'string' && this._validateCustomIntervalString(iv) && !PRESET_TIMEFRAMES.includes(iv)))];
    }
    return ['6h', '2d'];
  }

  _saveCustomIntervals() {
    safeStorageSetJson('chartcopilot_custom_intervals_v1', this.customIntervals);
  }

  _validateCustomIntervalString(iv) {
    const m = String(iv || '').trim().match(/^(\d+)([mhdwM])$/);
    if (!m) return false;
    const count = Number(m[1]);
    const unit = m[2];
    const lim = CUSTOM_TF_LIMITS[unit];
    return Boolean(lim && Number.isInteger(count) && count >= lim.min && count <= lim.max);
  }

  _initElements() {
    this.el = {
      symbolTrigger: document.getElementById('symbolTriggerBtn'),
      symbolTickerText: document.getElementById('symbolTickerText'),
      symbolNameText: document.getElementById('symbolNameText'),
      quickTimeframeBar: document.getElementById('quickTimeframeBar'),
      timeframeSelectBtn: document.getElementById('timeframeSelectBtn'),
      timeframeDropdown: document.getElementById('timeframeDropdown'),
      timeframeCurrentText: document.getElementById('timeframeCurrentText'),
      timeframeBtns: document.querySelectorAll('#timeframeDropdown [data-interval]'),
      customTfList: document.getElementById('customTfList'),
      customTfForm: document.getElementById('customTfForm'),
      customTfValue: document.getElementById('customTfValue'),
      customTfUnit: document.getElementById('customTfUnit'),
      customTfError: document.getElementById('customTfError'),
      indicatorMenuBtn: document.getElementById('indicatorMenuBtn'),
      indicatorDropdown: document.getElementById('indicatorDropdown'),
      indCheckboxes: document.querySelectorAll('[data-indicator-toggle]'),
      emaMasterLabel: document.getElementById('emaMasterLabel'),
      emaPickerPanel: document.getElementById('emaPickerPanel'),
      emaPeriodGrid: document.getElementById('emaPeriodGrid'),
      customEmaList: document.getElementById('customEmaList'),
      customEmaInput: document.getElementById('customEmaInput'),
      btnAddCustomEma: document.getElementById('btnAddCustomEma'),
      btnAiAnnotateNow: document.getElementById('btnAiAnnotateNow'),
      btnAiAnalyzeNow: document.getElementById('btnAiAnalyzeNow'),
      liveBadge: document.getElementById('liveStatusBadge'),
      liveBadgeText: document.getElementById('liveStatusText'),
      langSelect: document.getElementById('langSelect'),
      btnThemeToggle: document.getElementById('btnThemeToggle'),
      btnToggleCopilot: document.getElementById('btnToggleCopilot'),

      btnDockWatchlist: document.getElementById('btnDockWatchlist'),
      btnDockAlerts: document.getElementById('btnDockAlerts'),
      btnDockFundamentals: document.getElementById('btnDockFundamentals'),
      btnDockCopilot: document.getElementById('btnDockCopilot'),
      watchlistPane: document.getElementById('watchlistPane'),
      alertsPane: document.getElementById('alertsPane'),
      fundamentalsPane: document.getElementById('fundamentalsPane'),
      btnCloseWatchlist: document.getElementById('btnCloseWatchlist'),
      btnCloseAlerts: document.getElementById('btnCloseAlerts'),
      btnDrawerNewAlert: document.getElementById('btnDrawerNewAlert'),
      drawerAlertsList: document.getElementById('drawerAlertsList'),
      drawerAlertActiveCount: document.getElementById('drawerAlertActiveCount'),
      triggeredAlertsSection: document.getElementById('triggeredAlertsSection'),
      triggeredAlertsList: document.getElementById('triggeredAlertsList'),
      btnClearAlertLog: document.getElementById('btnClearAlertLog'),
      btnCloseFundamentals: document.getElementById('btnCloseFundamentals'),
      btnRefreshFundamentals: document.getElementById('btnRefreshFundamentals'),
      btnOpenSearchFromWl: document.getElementById('btnOpenSearchFromWl'),
      wlQuickAddForm: document.getElementById('wlQuickAddForm'),
      wlQuickAddInput: document.getElementById('wlQuickAddInput'),
      drawerWatchlistList: document.getElementById('drawerWatchlistList'),
      watchlistNotePanel: document.getElementById('watchlistNotePanel'),
      btnCloseWlNote: document.getElementById('btnCloseWlNote'),
      wlNotePanelAvatar: document.getElementById('wlNotePanelAvatar'),
      wlNotePanelTitle: document.getElementById('wlNotePanelTitle'),
      btnEditWlNote: document.getElementById('btnEditWlNote'),
      wlNoteViewBox: document.getElementById('wlNoteViewBox'),
      wlNoteViewText: document.getElementById('wlNoteViewText'),
      wlNoteViewTime: document.getElementById('wlNoteViewTime'),
      wlNoteEditBox: document.getElementById('wlNoteEditBox'),
      wlNoteTextarea: document.getElementById('wlNoteTextarea'),
      wlNoteCharCount: document.getElementById('wlNoteCharCount'),
      btnClearWlNote: document.getElementById('btnClearWlNote'),
      btnCancelWlNote: document.getElementById('btnCancelWlNote'),
      btnSaveWlNote: document.getElementById('btnSaveWlNote'),

      chartStage: document.querySelector('.chart-stage'),
      chartContainer: document.getElementById('lwcChartContainer'),
      hudTitle: document.getElementById('hudInstrumentTitle'),
      hudExchange: document.getElementById('hudExchangeBadge'),
      hudDataStatusBadge: document.getElementById('hudDataStatusBadge'),
      simulatedWatermark: document.getElementById('simulatedWatermark'),
      hudOHLCV: document.getElementById('hudOHLCV'),
      hudIndicators: document.getElementById('hudIndicatorLine'),
      topBarLayerDivider: document.getElementById('topBarLayerDivider'),
      chartLayerBar: document.getElementById('chartLayerBar'),
      chartLayerBtns: document.querySelectorAll('[data-chart-layer]'),
      btnClearLayerOverlay: document.getElementById('btnClearLayerOverlay'),
      btnZoomIn: document.getElementById('btnZoomIn'),
      btnZoomOut: document.getElementById('btnZoomOut'),
      btnZoomReset: document.getElementById('btnZoomReset'),

      copilotPane: document.getElementById('copilotPane'),
      copilotResizer: document.getElementById('copilotResizer'),
      btnNewChat: document.getElementById('btnNewChat'),
      btnCopilotSettings: document.getElementById('btnCopilotSettings'),
      btnCloseCopilot: document.getElementById('btnCloseCopilot'),
      copilotWelcome: document.getElementById('copilotWelcome'),
      copilotFeed: document.getElementById('copilotChatFeed'),
      quickPromptBtns: document.querySelectorAll('[data-quick-prompt]'),
      promptInput: document.getElementById('copilotPromptInput'),
      chkAttachShot: document.getElementById('chkAttachScreenshot'),
      chkAutoDraw: document.getElementById('chkAutoDraw'),
      chkDemoMode: document.getElementById('chkDemoMode'),
      demoModeBanner: document.getElementById('demoModeBanner'),
      demoModeBannerText: document.getElementById('demoModeBannerText'),
      modelSwitcherBtn: document.getElementById('modelSwitcherBtn'),
      activeModelText: document.getElementById('activeModelText'),
      btnSendPrompt: document.getElementById('btnSendPrompt'),
      quickSymbolBtns: document.querySelectorAll('[data-quick-symbol]'),

      searchModal: document.getElementById('symbolSearchModal'),
      studioModal: document.getElementById('screenshotStudioModal'),
      settingsModal: document.getElementById('apiSettingsModal'),

      presetBtns: document.querySelectorAll('[data-provider-preset]'),
      inputApiKey: document.getElementById('inputApiKey'),
      btnToggleKeyVis: document.getElementById('btnToggleKeyVis'),
      inputBaseUrl: document.getElementById('inputBaseUrl'),
      inputModelName: document.getElementById('inputModelName'),
      modelSuggestions: document.getElementById('modelQuickChips'),
      chkEnableVision: document.getElementById('chkEnableVision'),
      providerNote: document.getElementById('providerNote'),
      btnTestApi: document.getElementById('btnTestApi'),
      apiTestResult: document.getElementById('apiTestResult'),
      btnClearApiKey: document.getElementById('btnClearApiKey'),
      btnSaveApiSettings: document.getElementById('btnSaveApiSettings'),
      btnCloseSettings: document.getElementById('btnCloseSettings')
    };
  }

  _initModules() {
    this.chart = new ChartEngine(this.el.chartContainer, {
      onHoverChange: ({ candle, prevClose, index }) => this._updateOHLCVHud(candle, prevClose, index)
    });
    this.chart.setEmaConfig({ showEMA: this.showEMA, periods: this.emaPeriods });
    this.chart.showSMA = this.showSMA;

    this.studio = new ScreenshotStudio(this.el.studioModal);

    this.searchModal = new SymbolSearchModal(this.el.searchModal, {
      isInWatchlist: (symbol) => this._isInWatchlist(symbol),
      onToggleWatchlist: (instrument) => this._toggleWatchlistSymbol(instrument),
      onSelect: (instrument, { mode } = {}) => {
        if (mode === 'watchlist') {
          this._addToWatchlist(instrument);
          this._openRightDrawer('watchlist');
        } else {
          this.loadSymbol(instrument.symbol, this.currentInterval, instrument);
        }
      }
    });

    this.copilot = new AICopilotController({
      chartEngine: this.chart,
      screenshotStudio: this.studio,
      chatFeedEl: this.el.copilotFeed,
      welcomeEl: this.el.copilotWelcome,
      getFundamentals: () => this._getOrLoadFundamentals(),
      onAnnotationsApplied: (annotations) => {
        this._persistCurrentAiAnnotations(annotations);
        this._showAiLayerBar(annotations);
      },
      onOpenSettings: () => this.openSettingsModal()
    });

    const ro = new ResizeObserver(() => this.chart.resize());
    ro.observe(this.el.chartContainer.parentElement);
  }

  _applyTheme(theme) {
    this.theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', this.theme);
    safeStorageSet('chartcopilot_theme', this.theme);
    this.chart.setTheme(this.theme);
    if (this.el.btnThemeToggle) {
      this.el.btnThemeToggle.title = this.theme === 'dark' ? '切换亮色主题 (TradingView Classic)' : '切换专业暗色主题';
      this.el.btnThemeToggle.textContent = this.theme === 'dark' ? '☀' : '☾';
    }
  }

  _applyColorScheme(scheme, { silent = false } = {}) {
    this.colorScheme = scheme === 'cn' ? 'cn' : 'intl';
    safeStorageSet('chartcopilot_color_scheme_v1', this.colorScheme);
    if (this.el.chartStage) {
      this.el.chartStage.setAttribute('data-color-scheme', this.colorScheme);
    }
    this.chart?.setColorScheme(this.colorScheme);
    document.querySelectorAll('[data-candle-scheme]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.candleScheme === this.colorScheme);
    });
    if (this.chart?.candles?.length) {
      const last = this.chart.candles[this.chart.candles.length - 1];
      const prev = this.chart.candles[this.chart.candles.length - 2] || last;
      this._updateOHLCVHud(last, prev?.close, this.chart.candles.length - 1);
    }
    if (!silent) {
      this._showAlertToast(this.colorScheme === 'cn' ? '已切换蜡烛图配色：红涨绿跌' : '已切换蜡烛图配色：绿涨红跌');
    }
  }

  _renderCustomTimeframeUI() {
    if (this.el.timeframeDropdown) {
      this.el.timeframeDropdown.querySelectorAll('[data-interval]').forEach((btn) => {
        const iv = btn.dataset.interval;
        btn.textContent = formatIntervalLabel(iv, this.chartLang);
        btn.classList.toggle('active', iv === this.currentInterval);
      });
    }

    if (this.el.customTfList) {
      this.el.customTfList.textContent = '';
      if (!this.customIntervals.length) {
        const empty = document.createElement('span');
        empty.className = 'tf-custom-empty';
        empty.textContent = '暂无自定义周期，可在下方添加如 10m、3h、2d';
        this.el.customTfList.appendChild(empty);
      } else {
        for (const iv of this.customIntervals) {
          const wrap = document.createElement('div');
          wrap.className = `tf-custom-chip${iv === this.currentInterval ? ' active' : ''}`;

          const pickBtn = document.createElement('button');
          pickBtn.type = 'button';
          pickBtn.className = 'tf-custom-pick';
          pickBtn.textContent = formatIntervalLabel(iv, this.chartLang);
          pickBtn.title = `切换到 ${iv} 周期`;
          pickBtn.addEventListener('click', () => {
            this.el.timeframeDropdown?.classList.remove('open');
            this._switchTimeframe(iv);
          });

          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'tf-custom-del';
          delBtn.textContent = '×';
          delBtn.title = `删除自定义周期 ${iv}`;
          delBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.customIntervals = this.customIntervals.filter((x) => x !== iv);
            this._saveCustomIntervals();
            this._renderCustomTimeframeUI();
          });

          wrap.append(pickBtn, delBtn);
          this.el.customTfList.appendChild(wrap);
        }
      }
    }

    if (this.el.timeframeCurrentText) {
      this.el.timeframeCurrentText.textContent = formatIntervalLabel(this.currentInterval, this.chartLang);
    }
  }

  _switchTimeframe(iv) {
    const clean = String(iv || '').trim();
    if (!this._validateCustomIntervalString(clean)) return;
    if (clean === this.currentInterval) return;
    this.loadSymbol(this.currentSymbol, clean, this.currentInstrument);
  }

  _handleAddCustomTimeframe(e) {
    e?.preventDefault();
    const rawVal = parseInt(this.el.customTfValue?.value || '', 10);
    const unit = this.el.customTfUnit?.value || 'm';
    const lim = CUSTOM_TF_LIMITS[unit];

    if (!lim || !Number.isInteger(rawVal) || rawVal < lim.min || rawVal > lim.max) {
      if (this.el.customTfError) {
        this.el.customTfError.hidden = false;
        this.el.customTfError.textContent = `请输入有效数值（范围 ${lim ? `${lim.min} ~ ${lim.max}` : '1 ~ 1440'}）`;
      }
      this.el.customTfValue?.focus();
      return;
    }

    if (this.el.customTfError) {
      this.el.customTfError.hidden = true;
      this.el.customTfError.textContent = '';
    }

    const iv = `${rawVal}${unit}`;
    if (!PRESET_TIMEFRAMES.includes(iv) && !this.customIntervals.includes(iv)) {
      this.customIntervals.push(iv);
      if (this.customIntervals.length > 8) {
        this.customIntervals = this.customIntervals.slice(-8);
      }
      this._saveCustomIntervals();
    }
    if (this.el.customTfValue) this.el.customTfValue.value = '';
    this.el.timeframeDropdown?.classList.remove('open');
    this._renderCustomTimeframeUI();
    this._switchTimeframe(iv);
    this._showAlertToast(`已切换至自定义周期：${formatIntervalLabel(iv, this.uiLang)} (${iv})`);
  }

  async loadSymbol(symbol, interval = this.currentInterval, prefilledInstrument = null) {
    if (this._loadSymbolAbort) {
      try { this._loadSymbolAbort.abort(); } catch { /* ignore */ }
    }
    const controller = new AbortController();
    this._loadSymbolAbort = controller;
    const reqSeq = ++this._loadSymbolSeq;

    this._stopLiveStreams();
    this.currentSymbol = symbol;
    this.currentInterval = interval;
    safeStorageSet('chartcopilot_last_symbol', symbol);
    safeStorageSet('chartcopilot_last_interval', interval);

    this._renderCustomTimeframeUI();

    if (this.el.liveBadge) this.el.liveBadge.className = 'live-badge status-loading';
    if (this.el.liveBadgeText) this.el.liveBadgeText.textContent = '加载行情...';
    if (this.el.hudDataStatusBadge) {
      this.el.hudDataStatusBadge.className = 'hud-data-status status-loading';
      this.el.hudDataStatusBadge.textContent = '加载行情...';
    }

    try {
      const res = await fetch(
        `/api/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}`,
        { signal: controller.signal }
      );
      const data = await res.json();
      if (reqSeq !== this._loadSymbolSeq) return;
      if (!res.ok || data.error) {
        throw new Error(data.error || '加载失败');
      }

      this.currentInstrument = prefilledInstrument
        ? { ...data.instrument, ...prefilledInstrument, symbol: data.instrument.symbol }
        : data.instrument;
      this.lastFeedSource = data.meta?.source || data.source;
      this.lastFeedMeta = data.meta || {
        source: data.source,
        fetchedAt: data.serverTime || Date.now(),
        ageMs: 0,
        stale: false
      };
      this.chart.dataMeta = this.lastFeedMeta;
      this.copilot.setDataMeta(this.lastFeedMeta);

      this.chart.setData({
        candles: data.candles,
        events: data.events || [],
        instrument: this.currentInstrument,
        interval
      });

      const savedAnn = this._getPersistedAiAnnotationsFor(
        this.currentInstrument?.symbol || symbol,
        interval,
        data.candles
      );
      if (savedAnn) {
        this.chart.setAIAnnotations(savedAnn);
        this._showAiLayerBar(savedAnn);
      } else {
        this.chart.clearAIAnnotations();
        this._hideAiLayerBar();
      }

      this._updateHeaderInstrumentUI();
      const last = data.candles[data.candles.length - 1];
      const prev = data.candles[data.candles.length - 2] || last;
      this._updateOHLCVHud(last, prev.close);
      this._updateInstrumentInfoCard(last, prev.close);
      this._updateFeedStatus(data.source, data.feedName, this.lastFeedMeta);
      this._syncWatchlistQuoteFromCandle(this.currentInstrument.symbol, last, prev?.close);

      const loadedSymUpper = String(this.currentInstrument?.symbol || symbol || '').toUpperCase();
      const activeWlEntry = this.watchlist.find((w) => String(w.symbol || '').toUpperCase() === loadedSymUpper);
      this._isEditingNote = false;
      this._selectedNoteSymbol =
        activeWlEntry && activeWlEntry.note && String(activeWlEntry.note).trim()
          ? loadedSymUpper
          : null;

      this._renderDrawerWatchlist();
      const cachedFundSym = String(this._fundamentalsData?.symbol || '').toUpperCase();
      if (cachedFundSym && cachedFundSym !== loadedSymUpper) {
        if (this._fundAbortController) {
          try { this._fundAbortController.abort(); } catch { /* ignore */ }
        }
        this._fundamentalsData = null;
      }
      if (this._getOpenRightDrawerPane() === this.el.fundamentalsPane) {
        if (!this._fundamentalsData) {
          this._fetchAndRenderFundamentals(false);
        } else {
          this._syncLivePriceToFundamentals(last, prev.close);
        }
      }
      this._startLiveStreams(data);

      if (this._pendingAutoAnalyze) {
        this._pendingAutoAnalyze = false;
        setTimeout(() => {
          if (reqSeq !== this._loadSymbolSeq) return;
          const dispSym = this.currentInstrument?.displaySymbol || this.currentSymbol || '标的';
          this._submitPrompt(`全面分析 ${dispSym} 的最新走势，标注波段高低点折线、趋势通道、支撑阻力位与经典形态`);
        }, 250);
      }
    } catch (err) {
      if (err?.name === 'AbortError' || reqSeq !== this._loadSymbolSeq) return;
      if (this.el.liveBadge) this.el.liveBadge.className = 'live-badge status-error';
      if (this.el.liveBadgeText) this.el.liveBadgeText.textContent = '行情异常';
      if (this.el.hudDataStatusBadge) {
        this.el.hudDataStatusBadge.className = 'hud-data-status status-error';
        this.el.hudDataStatusBadge.textContent = '行情异常';
      }
      console.error('[LoadSymbol]', err);
    }
  }

  _applyLanguage(_uiLang = 'zh-CN', chartLang = this.chartLang) {
    this.uiLang = 'zh-CN';
    this.chartLang = chartLang || 'zh-CN';
    safeStorageSet('chartcopilot_chart_lang', this.chartLang);
    document.documentElement.lang = 'zh-CN';

    const chartUi = getLangPack(this.chartLang).ui;

    if (this.el.langSelect) this.el.langSelect.value = this.chartLang;

    this._renderCustomTimeframeUI();

    const indSpan = this.el.indicatorMenuBtn?.querySelector('span');
    if (indSpan) indSpan.textContent = chartUi.indicators;

    const overlayTitle = this.el.indicatorDropdown?.querySelector('[data-ind-group="overlay"]');
    if (overlayTitle) overlayTitle.textContent = chartUi.indTitle;
    const oscTitle = this.el.indicatorDropdown?.querySelector('[data-ind-group="osc"]');
    if (oscTitle) oscTitle.textContent = chartUi.indOscTitle || '副图震荡指标';

    const indLabelMap = {
      luxsr: chartUi.indAutoSR,
      volume: chartUi.indVol,
      sma: chartUi.indSma,
      boll: chartUi.indBoll,
      vwap: chartUi.indVwap,
      sar: chartUi.indSar,
      supertrend: chartUi.indSupertrend,
      kc: chartUi.indKc,
      macd: chartUi.indMacd,
      rsi: chartUi.indRsi,
      kdj: chartUi.indKdj,
      atr: chartUi.indAtr,
      cci: chartUi.indCci,
      obv: chartUi.indObv
    };
    this.el.indCheckboxes.forEach((cb) => {
      const sp = cb.parentElement?.querySelector('span');
      const key = cb.dataset.indicatorToggle;
      if (sp && key !== 'ema' && indLabelMap[key]) {
        sp.textContent = indLabelMap[key];
      }
    });
    this._syncEmaPickerUI();

    if (this.el.btnZoomReset) this.el.btnZoomReset.textContent = chartUi.resetView;
    const ctxColorTitle = document.getElementById('ctxColorGroupTitle');
    if (ctxColorTitle) ctxColorTitle.textContent = chartUi.ctxColorTitle || '蜡烛图涨跌配色';
    const ctxIntlTxt = document.querySelector('#ctxColorIntl .ctx-color-text');
    if (ctxIntlTxt) ctxIntlTxt.textContent = chartUi.ctxColorIntl || '绿涨红跌';
    const ctxCnTxt = document.querySelector('#ctxColorCn .ctx-color-text');
    if (ctxCnTxt) ctxCnTxt.textContent = chartUi.ctxColorCn || '红涨绿跌';
    const ctxReset = document.getElementById('ctxResetChart');
    if (ctxReset) ctxReset.textContent = chartUi.ctxResetChart || '↺ 重置图表';
    const ctxClear = document.getElementById('ctxClearAi');
    if (ctxClear) ctxClear.textContent = chartUi.ctxClearAi || '✕ 清除 AI 标注';

    const L = getChartAnnotationLexicon(this.chartLang).layersUi;
    const ctxAiTitle = document.getElementById('ctxAiLayersTitle');
    if (ctxAiTitle) ctxAiTitle.textContent = L.menuTitle;
    const ctxPresetHint = document.getElementById('ctxLayersPresetHint');
    if (ctxPresetHint) ctxPresetHint.textContent = L.presetHint;
    const ctxGroupCore = document.getElementById('ctxGroupCoreTitle');
    if (ctxGroupCore) ctxGroupCore.textContent = L.coreGroup;
    const ctxGroupPat = document.getElementById('ctxGroupPatternTitle');
    if (ctxGroupPat) ctxGroupPat.textContent = L.patternGroup;
    const ctxGroupSens = document.getElementById('ctxGroupSensitivityTitle');
    if (ctxGroupSens) ctxGroupSens.textContent = L.sensitivityGroup;

    const ctxLayerTextMap = {
      zigzag: L.zigzag,
      trendlines: L.trendlines,
      horizontalLevels: L.horizontalLevels,
      patternTriangles: L.patternTriangles,
      patternBox: L.patternBox,
      patternFlags: L.patternFlags,
      patternReversals: L.patternReversals
    };
    document.querySelectorAll('[data-ctx-layer-text]').forEach((el) => {
      const k = el.dataset.ctxLayerText;
      if (k && ctxLayerTextMap[k]) el.textContent = ctxLayerTextMap[k];
    });

    const sensLabelMap = { loose: L.zzLoose, standard: L.zzStandard, fine: L.zzFine };
    document.querySelectorAll('[data-zz-sensitivity]').forEach((btn) => {
      const k = btn.dataset.zzSensitivity;
      if (k && sensLabelMap[k]) btn.textContent = sensLabelMap[k];
    });

    const btnAll = document.getElementById('btnCtxLayersAll');
    if (btnAll) btnAll.textContent = L.showAll;
    const btnZzOnly = document.getElementById('btnCtxLayersZigzagOnly');
    if (btnZzOnly) btnZzOnly.textContent = L.zigzagOnly;

    const quickBarMap = {
      zigzag: L.zigzagShort,
      trendlines: L.trendlinesShort,
      horizontalLevels: L.horizontalLevelsShort,
      patterns: L.patternsShort
    };
    this.el.chartLayerBtns?.forEach((btn) => {
      const k = btn.dataset.chartLayer;
      const lbl = btn.querySelector('.chart-layer-label');
      if (lbl && k && quickBarMap[k]) lbl.textContent = quickBarMap[k];
    });
    if (this.el.btnClearLayerOverlay) {
      this.el.btnClearLayerOverlay.title = L.clearOverlay;
    }

    this.chart.setLanguage(this.chartLang);
    this.copilot.setLanguages('zh-CN', this.chartLang);
    this._syncSettingsUI();
    this._updateHeaderInstrumentUI();
    if (this.chart.candles.length) {
      const last = this.chart.candles[this.chart.candles.length - 1];
      const prev = this.chart.candles[this.chart.candles.length - 2] || last;
      this._updateOHLCVHud(last, prev.close, this.chart.candles.length - 1);
    }
    if (this.lastFeedSource) {
      this._updateFeedStatus(this.lastFeedSource, '');
    }
  }

  _updateHeaderInstrumentUI() {
    const zhUI = getLangPack('zh-CN').ui;
    const inst = this.currentInstrument || { displaySymbol: this.currentSymbol, name: this.currentSymbol, exchange: '' };
    const chartDisplayName =
      this.chartLang === 'en'
        ? (inst.enName || inst.name || inst.displaySymbol)
        : this.chartLang === 'ko'
          ? (inst.koName || inst.enName || inst.name || inst.displaySymbol)
          : (inst.name || inst.displaySymbol);
    this.el.symbolTickerText.textContent = inst.displaySymbol || inst.symbol;
    this.el.symbolNameText.textContent = chartDisplayName;
    this.el.hudTitle.textContent = chartDisplayName;
    this.el.hudExchange.textContent = inst.exchange || '';
    if (this.el.promptInput) {
      this.el.promptInput.placeholder = `${zhUI.placeholderPrefix}${inst.displaySymbol || inst.symbol}${zhUI.placeholderSuffix}`;
    }

    const dynBtn = document.getElementById('quickPromptDynamic');
    if (dynBtn) {
      dynBtn.dataset.quickPrompt = `${zhUI.qp6PromptPrefix}${inst.displaySymbol}${zhUI.qp6PromptSuffix}`;
      const chipTxt = dynBtn.querySelector('.chip-text');
      if (chipTxt) chipTxt.textContent = `${inst.displaySymbol}${zhUI.qp6Suffix}`;
    }
  }

  _updateOHLCVHud(candle, prevClose, candleIdx) {
    if (!candle) return;
    const H = getLangPack(this.chartLang).hud;
    const p = getPrecision(candle.close);
    const diff = candle.close - (prevClose ?? candle.open);
    const pct = prevClose ? (diff / prevClose) * 100 : 0;
    const cls = diff >= 0 ? 'num-up' : 'num-down';

    this.el.hudOHLCV.innerHTML = `
      <span>${escapeHtml(H.open)}=<b class="${cls}">${escapeHtml(formatPrice(candle.open, p))}</b></span>
      <span>${escapeHtml(H.high)}=<b class="${cls}">${escapeHtml(formatPrice(candle.high, p))}</b></span>
      <span>${escapeHtml(H.low)}=<b class="${cls}">${escapeHtml(formatPrice(candle.low, p))}</b></span>
      <span>${escapeHtml(H.close)}=<b class="${cls}">${escapeHtml(formatPrice(candle.close, p))}</b></span>
      <span class="${cls}">${diff >= 0 ? '+' : ''}${escapeHtml(formatPrice(diff, p))} (${diff >= 0 ? '+' : ''}${pct.toFixed(2)}%)</span>
      <span class="hud-vol">${escapeHtml(H.vol)} <b>${escapeHtml(formatVolume(candle.volume))}</b></span>
    `;

    const idx =
      typeof candleIdx === 'number' && candleIdx >= 0 && candleIdx < this.chart.candles.length
        ? candleIdx
        : this.chart.candles.length - 1;
    const ind = this.chart.indicators || {};
    const indParts = [];

    if (this.chart.showEMA && ind.emaMap && this.chart.emaPeriods.length) {
      const emaSpans = this.chart.emaPeriods
        .map((period) => {
          const val = ind.emaMap[period]?.[idx];
          const color = getEmaColor(period);
          return `<span class="hud-ema-val" style="color:${escapeHtml(color)}">EMA${Number(period)} <b>${escapeHtml(formatPrice(val, p))}</b></span>`;
        })
        .join('');
      indParts.push(`<span class="ind-item hud-ema-group">${emaSpans}</span>`);
    }
    if (this.chart.showSMA && ind.smaMap) {
      const smaItems = [
        ['SMA20', ind.smaMap[20]?.[idx], '#2962ff'],
        ['SMA50', ind.smaMap[50]?.[idx], '#f59e0b'],
        ['SMA100', ind.smaMap[100]?.[idx], '#9333ea'],
        ['SMA200', ind.smaMap[200]?.[idx], '#e11d48']
      ]
        .filter(([, v]) => Number.isFinite(v))
        .map(([lbl, v, col]) => `<span class="hud-ema-val" style="color:${col}">${lbl} <b>${escapeHtml(formatPrice(v, p))}</b></span>`)
        .join('');
      if (smaItems) indParts.push(`<span class="ind-item hud-ema-group">${smaItems}</span>`);
    }
    if (this.chart.showBoll && ind.boll) {
      const u = ind.boll.upper?.[idx];
      const m = ind.boll.mid?.[idx];
      const l = ind.boll.lower?.[idx];
      if (Number.isFinite(m)) {
        indParts.push(`<span class="ind-item" style="color:#6366f1">BOLL <b>${escapeHtml(formatPrice(u, p))}</b>/<b>${escapeHtml(formatPrice(m, p))}</b>/<b>${escapeHtml(formatPrice(l, p))}</b></span>`);
      }
    }
    if (this.chart.showVWAP && ind.vwap) {
      const v = ind.vwap[idx];
      if (Number.isFinite(v)) {
        indParts.push(`<span class="ind-item" style="color:#d946ef">VWAP <b>${escapeHtml(formatPrice(v, p))}</b></span>`);
      }
    }
    if (this.chart.showSAR && ind.sar) {
      const v = ind.sar.values?.[idx];
      if (Number.isFinite(v)) {
        indParts.push(`<span class="ind-item" style="color:#0ea5e9">SAR <b>${escapeHtml(formatPrice(v, p))}</b></span>`);
      }
    }
    if (this.chart.showSuperTrend && ind.supertrend) {
      const v = ind.supertrend.values?.[idx];
      const tr = ind.supertrend.trend?.[idx];
      if (Number.isFinite(v)) {
        const upCol = this.colorScheme === 'cn' ? '#f23645' : '#089981';
        const dnCol = this.colorScheme === 'cn' ? '#089981' : '#f23645';
        indParts.push(`<span class="ind-item" style="color:${tr >= 0 ? upCol : dnCol}">ST(10,3) <b>${escapeHtml(formatPrice(v, p))}</b></span>`);
      }
    }
    if (this.chart.showKC && ind.kc) {
      const u = ind.kc.upper?.[idx];
      const m = ind.kc.mid?.[idx];
      const l = ind.kc.lower?.[idx];
      if (Number.isFinite(m)) {
        indParts.push(`<span class="ind-item" style="color:#0284c7">KC <b>${escapeHtml(formatPrice(u, p))}</b>/<b>${escapeHtml(formatPrice(m, p))}</b>/<b>${escapeHtml(formatPrice(l, p))}</b></span>`);
      }
    }
    if (this.chart.showRSI && ind.rsi) {
      const v = ind.rsi[idx];
      if (Number.isFinite(v)) {
        indParts.push(`<span class="ind-item" style="color:#7e57c2">RSI(14) <b>${v.toFixed(1)}</b></span>`);
      }
    }
    if (this.chart.showKDJ && ind.kdj) {
      const k = ind.kdj.k?.[idx];
      const d = ind.kdj.d?.[idx];
      const j = ind.kdj.j?.[idx];
      if (Number.isFinite(k) && Number.isFinite(d) && Number.isFinite(j)) {
        indParts.push(`<span class="ind-item" style="color:#2962ff">KDJ <b>${k.toFixed(1)}</b>/${d.toFixed(1)}/${j.toFixed(1)}</span>`);
      }
    }
    if (this.chart.showATR && ind.atr) {
      const v = ind.atr[idx];
      if (Number.isFinite(v)) {
        indParts.push(`<span class="ind-item" style="color:#f59e0b">ATR(14) <b>${escapeHtml(formatPrice(v, p))}</b></span>`);
      }
    }
    if (this.chart.showCCI && ind.cci) {
      const v = ind.cci[idx];
      if (Number.isFinite(v)) {
        indParts.push(`<span class="ind-item" style="color:#0d9488">CCI(20) <b>${v.toFixed(1)}</b></span>`);
      }
    }
    if (this.chart.showOBV && ind.obv) {
      const v = ind.obv[idx];
      if (Number.isFinite(v)) {
        indParts.push(`<span class="ind-item" style="color:#2563eb">OBV <b>${escapeHtml(formatVolume(v))}</b></span>`);
      }
    }

    this.el.hudIndicators.innerHTML = indParts.join('');
  }

  _persistAndApplyEma() {
    safeStorageSetJson('chartcopilot_ema_periods_v1', this.emaPeriods);
    safeStorageSet('chartcopilot_show_ema_v2', String(this.showEMA));
    this.chart.setEmaConfig({ showEMA: this.showEMA, periods: this.emaPeriods });
    this._syncEmaPickerUI();
    if (this.chart.candles.length) {
      const last = this.chart.candles[this.chart.candles.length - 1];
      const prev = this.chart.candles[this.chart.candles.length - 2] || last;
      this._updateOHLCVHud(last, prev?.close, this.chart.candles.length - 1);
    }
  }

  _syncEmaPickerUI() {
    const emaCb = document.querySelector('[data-indicator-toggle="ema"]');
    if (emaCb) emaCb.checked = this.showEMA;
    const smaCb = document.querySelector('[data-indicator-toggle="sma"]');
    if (smaCb) smaCb.checked = this.showSMA;
    if (this.el.emaMasterLabel) {
      const activeText = this.emaPeriods.length ? ` (${this.emaPeriods.join(' / ')})` : '';
      const base = this.chartLang === 'en' ? 'EMA Moving Averages' : this.chartLang === 'ja' ? '指数移動平均 EMA' : this.chartLang === 'ko' ? '지수이동평균 EMA' : '指数移动平均线 EMA';
      this.el.emaMasterLabel.textContent = `${base}${activeText}`;
    }
    if (this.el.emaPeriodGrid) {
      this.el.emaPeriodGrid.querySelectorAll('[data-ema-period]').forEach((btn) => {
        const p = parseInt(btn.dataset.emaPeriod, 10);
        const active = this.showEMA && this.emaPeriods.includes(p);
        btn.classList.toggle('active', active);
        const color = getEmaColor(p);
        btn.style.borderColor = active ? color : '';
      });
    }
    if (this.el.customEmaList) {
      const customPeriods = this.emaPeriods.filter((p) => !PRESET_EMA_PERIODS.includes(p));
      this.el.customEmaList.innerHTML = customPeriods
        .map((p) => {
          const safeP = Number(p);
          const safeColor = escapeHtml(getEmaColor(safeP));
          return `<span class="ema-custom-chip" style="border-color:${safeColor}"><i class="ema-dot" style="background:${safeColor}"></i>EMA ${safeP}<button type="button" class="ema-del-btn" data-remove-ema="${safeP}" title="移除">×</button></span>`;
        })
        .join('');
      this.el.customEmaList.querySelectorAll('[data-remove-ema]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const p = parseInt(btn.dataset.removeEma, 10);
          this.emaPeriods = this.emaPeriods.filter((x) => x !== p);
          if (!this.emaPeriods.length) this.showEMA = false;
          this._persistAndApplyEma();
        });
      });
    }
  }

  _toggleEmaPeriod(period) {
    const p = parseInt(period, 10);
    if (!Number.isFinite(p) || p < 2 || p > 500) return;
    if (!this.showEMA) {
      this.showEMA = true;
      if (!this.emaPeriods.includes(p)) {
        this.emaPeriods = [...this.emaPeriods, p].sort((a, b) => a - b);
      }
    } else if (this.emaPeriods.includes(p)) {
      this.emaPeriods = this.emaPeriods.filter((x) => x !== p);
      if (!this.emaPeriods.length) this.showEMA = false;
    } else {
      this.emaPeriods = [...this.emaPeriods, p].sort((a, b) => a - b);
    }
    this._persistAndApplyEma();
  }

  _addCustomEmaPeriod() {
    if (!this.el.customEmaInput) return;
    const val = parseInt(this.el.customEmaInput.value, 10);
    if (!Number.isFinite(val) || val < 2 || val > 500) {
      this.el.customEmaInput.focus();
      return;
    }
    this.showEMA = true;
    if (!this.emaPeriods.includes(val)) {
      this.emaPeriods = [...this.emaPeriods, val].sort((a, b) => a - b);
    }
    this.el.customEmaInput.value = '';
    this._persistAndApplyEma();
  }

  _initStreamManager() {
    this.streamManager = new RealtimeStreamManager({
      onCandle: (liveCandle) => {
        this.chart.updateLiveCandle(liveCandle);
        const prev = this.chart.candles[this.chart.candles.length - 2] || liveCandle;
        if (!this.chart.mouse.inside) {
          this._updateOHLCVHud(liveCandle, prev.close);
        }
        this._updateInstrumentInfoCard(liveCandle, prev.close);
        this._syncLivePriceToFundamentals(liveCandle, prev.close);
        this._syncWatchlistQuoteFromCandle(this.currentInstrument?.symbol || this.currentSymbol, liveCandle, prev.close);
        this._checkPriceAlerts(liveCandle);
      },
      onBackfillCandles: (bars) => {
        this.chart.mergeBackfillCandles(bars);
        if (!this.chart.mouse.inside && this.chart.candles.length) {
          const latest = this.chart.candles[this.chart.candles.length - 1];
          const prev = this.chart.candles[this.chart.candles.length - 2] || latest;
          this._updateOHLCVHud(latest, prev.close);
        }
      },
      fetchBackfillFn: async ({ symbol, interval, sinceTime }) => {
        const res = await fetch(
          `/api/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}`
        );
        if (!res.ok) return [];
        const data = await res.json();
        const all = Array.isArray(data?.candles) ? data.candles : [];
        return sinceTime ? all.filter((c) => Number(c.time) >= Number(sinceTime)) : all;
      },
      onPollTick: async () => {
        const res = await fetch(
          `/api/quote?symbol=${encodeURIComponent(this.currentSymbol)}&interval=${encodeURIComponent(this.currentInterval)}`
        );
        if (!res.ok) return null;
        const tick = await res.json();
        if (tick?.candle) {
          this.chart.updateLiveCandle(tick.candle);
          if (!this.chart.mouse.inside) {
            this._updateOHLCVHud(tick.candle, tick.prevClose);
          }
          this._updateInstrumentInfoCard(tick.candle, tick.prevClose);
          this._syncLivePriceToFundamentals(tick.candle, tick.prevClose);
          this._syncWatchlistQuoteFromCandle(this.currentInstrument?.symbol || this.currentSymbol, tick.candle, tick.prevClose);
          this._checkPriceAlerts(tick.candle);
          if (tick.meta && (tick.meta.stale || tick.meta.source === 'simulated' || this.lastFeedMeta?.source !== tick.meta.source)) {
            this.lastFeedSource = tick.meta.source;
            this.lastFeedMeta = tick.meta;
            this.chart.dataMeta = tick.meta;
            this.copilot.setDataMeta(tick.meta);
            this._updateFeedStatus(tick.source, tick.feedName, tick.meta);
          }
        }
        return tick;
      },
      onStatusChange: (status) => {
        this.streamState = status.state;
        this.lastStreamStatus = status;
        this._updateFeedStatus(this.lastFeedSource, '', this.lastFeedMeta, status);
      }
    });
  }

  _updateFeedStatus(source, feedName, meta = this.lastFeedMeta, streamStatus = this.lastStreamStatus) {
    const disp = formatFeedStatusDisplay(meta, source, feedName);
    const st = streamStatus?.state || this.streamState || 'idle';
    const streamSuffix =
      st === 'reconnecting'
        ? ` · 重连中${streamStatus?.attempt ? `(${streamStatus.attempt})` : ''}`
        : st === 'recovered'
          ? ' · 已恢复'
          : st === 'paused'
            ? ' · 已暂停'
            : '';

    if (this.el.liveBadge) {
      this.el.liveBadge.className = disp.badgeClass;
      this.el.liveBadge.dataset.feedStatus = disp.source;
      this.el.liveBadge.dataset.feedStale = String(disp.stale);
      this.el.liveBadge.dataset.streamState = st;
      this.el.liveBadge.title = disp.tooltip;
    }
    if (this.el.liveBadgeText) {
      this.el.liveBadgeText.textContent = `${disp.badgeText}${streamSuffix}`;
    }
    if (this.el.hudDataStatusBadge) {
      this.el.hudDataStatusBadge.className = disp.hudClass;
      this.el.hudDataStatusBadge.dataset.feedStatus = disp.source;
      this.el.hudDataStatusBadge.dataset.feedStale = String(disp.stale);
      this.el.hudDataStatusBadge.dataset.streamState = st;
      this.el.hudDataStatusBadge.textContent = `${disp.hudText}${streamSuffix}`;
      this.el.hudDataStatusBadge.title = disp.tooltip;
    }
    if (this.el.simulatedWatermark) {
      this.el.simulatedWatermark.hidden = !disp.showSimWatermark;
      this.el.simulatedWatermark.dataset.watermarkVisible = String(disp.showSimWatermark);
    }
    this._syncDemoModeBanner(disp);
  }

  _syncDemoModeBanner(disp = formatFeedStatusDisplay(this.lastFeedMeta, this.lastFeedSource, '')) {
    if (!this.el.demoModeBanner) return;
    const isSim = disp.source === 'simulated';
    const isDemoOn = Boolean(this.copilot?.demoMode);
    if (!isSim && !isDemoOn) {
      this.el.demoModeBanner.hidden = true;
      return;
    }
    this.el.demoModeBanner.hidden = false;
    if (this.el.demoModeBannerText) {
      if (isSim && !isDemoOn) {
        this.el.demoModeBannerText.textContent = '当前为模拟数据：AI 分析默认已禁用（开启下方「演示模式」开关后可运行演示分析）';
      } else if (isSim && isDemoOn) {
        this.el.demoModeBannerText.textContent = '基于模拟数据，仅供演示（演示模式已开启，此声明仅在界面横幅与图上水印展示，不进入可复制文本）';
      } else {
        this.el.demoModeBannerText.textContent = '演示模式开关已开启（当前行情为真实/缓存数据）';
      }
    }
  }

  _stopLiveStreams() {
    this.streamManager?.stop();
  }

  _startLiveStreams(initialData) {
    const isRealUpstream =
      initialData.source === 'live' ||
      (initialData.source === 'cache' && !initialData.meta?.stale);

    const wsBase = (typeof window !== 'undefined' && window.__WS_BASE_URL) || STREAM_CONFIG.wsBaseUrl;
    const wsUrl = initialData.wsUrl
      ? initialData.wsUrl
      : (isRealUpstream && initialData.wsSymbol && initialData.wsInterval)
        ? `${wsBase}/${initialData.wsSymbol}@kline_${initialData.wsInterval}`
        : null;

    const latestTime = this.chart.candles.length ? this.chart.candles[this.chart.candles.length - 1].time : 0;
    this.streamManager?.start({
      symbol: this.currentSymbol,
      interval: this.currentInterval,
      wsUrl,
      isRealUpstream,
      lastBarTime: latestTime
    });
  }

  _showAiLayerBar(annotations) {
    if (!annotations) return;
    if (this.el.topBarLayerDivider) {
      this.el.topBarLayerDivider.hidden = false;
    }
    if (this.el.chartLayerBar) {
      this.el.chartLayerBar.hidden = false;
    }
    this._syncChartLayerBarUI();
  }

  _hideAiLayerBar() {
    if (this.el.topBarLayerDivider) {
      this.el.topBarLayerDivider.hidden = true;
    }
    if (this.el.chartLayerBar) {
      this.el.chartLayerBar.hidden = true;
    }
  }

  _syncSettingsUI() {
    if (this.el.activeModelText) {
      this.el.activeModelText.textContent = this.copilot.getActiveModelLabel();
    }
    if (this.el.chkDemoMode) {
      this.el.chkDemoMode.checked = Boolean(this.copilot.demoMode);
    }
    this._syncDemoModeBanner();
  }

  openSettingsModal() {
    const s = this.copilot.settings;
    this.el.inputApiKey.value = s.apiKey || '';
    this.el.inputBaseUrl.value = s.baseUrl || PROVIDER_PRESETS.deepseek.baseUrl;
    this.el.inputModelName.value = s.model || PROVIDER_PRESETS.deepseek.defaultModel;
    this.el.chkEnableVision.checked = Boolean(s.enableVision);
    this.el.apiTestResult.textContent = '';
    this.el.apiTestResult.className = 'api-test-result';
    this._selectProviderPreset(s.provider || 'deepseek', false);
    this.el.settingsModal.classList.add('open');
  }

  _selectProviderPreset(providerId, overwriteFields = true) {
    const preset = PROVIDER_PRESETS[providerId] || PROVIDER_PRESETS.deepseek;
    this.el.presetBtns.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.providerPreset === preset.id);
    });
    if (overwriteFields) {
      this.el.inputBaseUrl.value = preset.baseUrl;
      this.el.inputModelName.value = preset.defaultModel;
      this.el.chkEnableVision.checked = preset.defaultVision;
    }
    this.el.providerNote.textContent = preset.note;
    this.el.modelSuggestions.innerHTML = preset.models
      .map((m) => `<button type="button" class="model-chip" data-pick-model="${escapeHtml(m)}">${escapeHtml(m)}</button>`)
      .join('');
    this.el.modelSuggestions.querySelectorAll('[data-pick-model]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.el.inputModelName.value = btn.dataset.pickModel;
        const isVis = /(gpt-4o|vision|vl|claude-3|gemini)/i.test(btn.dataset.pickModel);
        this.el.chkEnableVision.checked = isVis;
      });
    });
  }

  async _getOrLoadFundamentals() {
    const targetSym = String(this.currentInstrument?.symbol || this.currentSymbol || '').toUpperCase();
    if (this._fundamentalsData && String(this._fundamentalsData.symbol || '').toUpperCase() === targetSym) {
      return this._fundamentalsData;
    }
    await this._fetchAndRenderFundamentals(false);
    if (this._fundamentalsData && String(this._fundamentalsData.symbol || '').toUpperCase() === targetSym) {
      return this._fundamentalsData;
    }
    return null;
  }

  _getOpenRightDrawerPane() {
    const panes = [this.el.watchlistPane, this.el.alertsPane, this.el.fundamentalsPane, this.el.copilotPane];
    return panes.find((p) => p && p.style.display !== 'none' && !p.classList.contains('collapsed')) || null;
  }

  _openRightDrawer(name) {
    const panes = {
      watchlist: this.el.watchlistPane,
      alerts: this.el.alertsPane,
      fundamentals: this.el.fundamentalsPane,
      copilot: this.el.copilotPane
    };
    const dockBtns = {
      watchlist: this.el.btnDockWatchlist,
      alerts: this.el.btnDockAlerts,
      fundamentals: this.el.btnDockFundamentals,
      copilot: this.el.btnDockCopilot
    };

    Object.keys(panes).forEach((k) => {
      const p = panes[k];
      const b = dockBtns[k];
      if (p) {
        p.classList.add('collapsed');
        p.style.display = 'none';
      }
      if (b) b.classList.remove('active');
    });

    const targetPane = panes[name];
    const targetBtn = dockBtns[name];
    if (targetPane) {
      targetPane.classList.remove('collapsed');
      targetPane.style.display = 'flex';
      if (targetBtn) targetBtn.classList.add('active');
      if (this.el.copilotResizer) this.el.copilotResizer.style.display = 'block';
      if (name === 'watchlist') {
        this._renderDrawerWatchlist();
        this._refreshWatchlistQuotes();
      } else if (name === 'alerts') {
        this._renderAlertsDrawer();
      } else if (name === 'fundamentals') {
        const curSymUpper = String(this.currentInstrument?.symbol || this.currentSymbol || '').toUpperCase();
        if (!this._fundamentalsData || String(this._fundamentalsData.symbol || '').toUpperCase() !== curSymUpper) {
          this._fetchAndRenderFundamentals(false);
        } else {
          this._renderFundamentalsDashboard(this._fundamentalsData);
        }
      }
    }
    setTimeout(() => this.chart?.resize(), 60);
  }

  _toggleRightDrawer(name) {
    const panes = {
      watchlist: this.el.watchlistPane,
      alerts: this.el.alertsPane,
      fundamentals: this.el.fundamentalsPane,
      copilot: this.el.copilotPane
    };
    const targetPane = panes[name];
    if (!targetPane) return;
    const isCurrentlyOpen = targetPane.style.display !== 'none' && !targetPane.classList.contains('collapsed');
    if (isCurrentlyOpen) {
      targetPane.classList.add('collapsed');
      targetPane.style.display = 'none';
      const dockBtns = {
        watchlist: this.el.btnDockWatchlist,
        alerts: this.el.btnDockAlerts,
        fundamentals: this.el.btnDockFundamentals,
        copilot: this.el.btnDockCopilot
      };
      if (dockBtns[name]) dockBtns[name].classList.remove('active');
      if (this.el.copilotResizer) this.el.copilotResizer.style.display = 'none';
      setTimeout(() => this.chart?.resize(), 60);
    } else {
      this._openRightDrawer(name);
    }
  }

  _submitPrompt(text) {
    const prompt = (text ?? this.el.promptInput.value).trim();
    if (!prompt) return;
    if (text === undefined) {
      this.el.promptInput.value = '';
      this.el.promptInput.style.height = 'auto';
    }
    this._openRightDrawer('copilot');
    this.copilot.ask(prompt, {
      captureScreenshot: this.el.chkAttachShot.checked,
      autoDraw: this.el.chkAutoDraw.checked,
      demoMode: true
    });
  }

  _bindEvents() {
    this.el.chkDemoMode?.addEventListener('change', (e) => {
      this.copilot.setDemoMode(Boolean(e.target.checked));
      this._syncDemoModeBanner();
    });
    this.el.symbolTrigger?.addEventListener('click', () => this.searchModal.open('', { mode: 'chart' }));

    this.el.quickSymbolBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.loadSymbol(btn.dataset.quickSymbol, this.currentInterval);
      });
    });

    window.addEventListener('keydown', (e) => {
      const tag = document.activeElement?.tagName;
      if (e.key === '/' && tag !== 'INPUT' && tag !== 'TEXTAREA') {
        e.preventDefault();
        this.searchModal.open('', { mode: 'chart' });
      } else if (e.key === 'Escape') {
        this.el.settingsModal?.classList.remove('open');
        this.el.indicatorDropdown?.classList.remove('open');
        this.el.timeframeDropdown?.classList.remove('open');
      }
    });

    // Timeframe dropdown & custom timeframe creator
    this.el.timeframeSelectBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.el.indicatorDropdown?.classList.remove('open');
      this.el.timeframeDropdown?.classList.toggle('open');
    });

    this.el.timeframeDropdown?.addEventListener('click', (e) => {
      if (e.target.closest('.tf-custom-section')) {
        e.stopPropagation();
      }
    });

    document.addEventListener('click', (e) => {
      if (
        this.el.timeframeDropdown &&
        !this.el.timeframeDropdown.contains(e.target) &&
        e.target !== this.el.timeframeSelectBtn &&
        !this.el.timeframeSelectBtn?.contains(e.target)
      ) {
        this.el.timeframeDropdown.classList.remove('open');
      }
    });

    this.el.timeframeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.el.timeframeDropdown?.classList.remove('open');
        const iv = btn.dataset.interval;
        if (iv) this._switchTimeframe(iv);
      });
    });

    this.el.customTfForm?.addEventListener('submit', (e) => this._handleAddCustomTimeframe(e));

    // Indicators dropdown
    this.el.indicatorMenuBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.el.timeframeDropdown?.classList.remove('open');
      this.el.indicatorDropdown?.classList.toggle('open');
    });
    document.addEventListener('click', (e) => {
      if (
        this.el.indicatorDropdown &&
        !this.el.indicatorDropdown.contains(e.target) &&
        e.target !== this.el.indicatorMenuBtn &&
        !this.el.indicatorMenuBtn?.contains(e.target)
      ) {
        this.el.indicatorDropdown.classList.remove('open');
      }
    });
    this.el.indCheckboxes.forEach((cb) => {
      cb.addEventListener('change', (e) => {
        const key = e.target.dataset.indicatorToggle;
        const checked = e.target.checked;
        if (key === 'ema') {
          this.showEMA = checked;
          if (this.showEMA && !this.emaPeriods.length) this.emaPeriods = [5, 10, 20];
          this._persistAndApplyEma();
          return;
        }
        const flagMap = {
          volume: 'showVolume',
          sma: 'showSMA',
          boll: 'showBoll',
          vwap: 'showVWAP',
          sar: 'showSAR',
          supertrend: 'showSuperTrend',
          kc: 'showKC',
          macd: 'showMACD',
          rsi: 'showRSI',
          kdj: 'showKDJ',
          atr: 'showATR',
          cci: 'showCCI',
          obv: 'showOBV',
          luxsr: 'showLuxSR'
        };
        if (key === 'sma') {
          this.showSMA = checked;
          safeStorageSet('chartcopilot_show_sma_v1', String(this.showSMA));
        }
        if (flagMap[key]) {
          this.chart[flagMap[key]] = checked;
        }
        this.chart.render();
        const last = this.chart.candles[this.chart.candles.length - 1];
        const prev = this.chart.candles[this.chart.candles.length - 2] || last;
        this._updateOHLCVHud(last, prev?.close, this.chart.candles.length - 1);
      });
    });

    this.el.emaPickerPanel?.addEventListener('click', (e) => e.stopPropagation());
    this.el.emaPeriodGrid?.querySelectorAll('[data-ema-period]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._toggleEmaPeriod(btn.dataset.emaPeriod);
      });
    });
    this.el.btnAddCustomEma?.addEventListener('click', (e) => {
      e.stopPropagation();
      this._addCustomEmaPeriod();
    });
    this.el.customEmaInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        this._addCustomEmaPeriod();
      }
    });

    const runAiAnalysis = () => {
      const sym = this.currentInstrument?.displaySymbol || this.currentSymbol || '标的';
      this._submitPrompt(`全面分析 ${sym} 的最新走势，标注关键支撑阻力位、趋势线与技术形态`);
    };

    this.el.btnAiAnnotateNow?.addEventListener('click', runAiAnalysis);
    this.el.btnAiAnalyzeNow?.addEventListener('click', runAiAnalysis);

    this.el.langSelect?.addEventListener('change', (e) => {
      const nextChartLang = e.target.value;
      this._applyLanguage('zh-CN', nextChartLang);
    });

    this.el.btnThemeToggle?.addEventListener('click', () => {
      this._applyTheme(this.theme === 'light' ? 'dark' : 'light');
    });

    this.el.btnZoomIn?.addEventListener('click', () => this.chart.zoomBy(1.2));
    this.el.btnZoomOut?.addEventListener('click', () => this.chart.zoomBy(0.82));
    this.el.btnZoomReset?.addEventListener('click', () => {
      this.chart.fitDefaultZoom();
      this.chart.render();
      if (this.currentInterval === '1d') {
        document.querySelectorAll('[data-chart-range]').forEach((b) => {
          b.classList.toggle('active', b.dataset.chartRange === '1Y');
        });
      }
    });

    this.el.chartLayerBtns?.forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.chartLayer;
        if (!key) return;
        if (key === 'patterns') {
          const nextState = !this._isAnyPatternLayerEnabled();
          this._chartLayerPrefs.patternTriangles = nextState;
          this._chartLayerPrefs.patternBox = nextState;
          this._chartLayerPrefs.patternFlags = nextState;
          this._chartLayerPrefs.patternReversals = nextState;
        } else {
          this._chartLayerPrefs[key] = !this._chartLayerPrefs[key];
        }
        this._saveChartLayerPrefs();
        this._syncChartLayerBarUI();
      });
    });
    this.el.btnClearLayerOverlay?.addEventListener('click', () => {
      this._clearCurrentAiAnnotations();
    });

    // Annual / Quarterly Financial Statement Toggle Tabs
    document.querySelectorAll('[data-fin-stmt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const stmt = btn.dataset.finStmt;
        const period = btn.dataset.finPeriod;
        if (!stmt || !period) return;
        this._finModes[stmt] = period;
        document.querySelectorAll(`[data-fin-stmt="${stmt}"]`).forEach((b) => {
          b.classList.toggle('active', b.dataset.finPeriod === period);
        });
        this._renderFinancialStatement(stmt);
      });
    });

    // Right Dock Rail Toggles
    this.el.btnDockWatchlist?.addEventListener('click', () => this._toggleRightDrawer('watchlist'));
    this.el.btnDockAlerts?.addEventListener('click', () => this._toggleRightDrawer('alerts'));
    this.el.btnDockFundamentals?.addEventListener('click', () => this._toggleRightDrawer('fundamentals'));
    this.el.btnDockCopilot?.addEventListener('click', () => this._toggleRightDrawer('copilot'));
    this.el.btnCloseWatchlist?.addEventListener('click', () => this._toggleRightDrawer('watchlist'));
    this.el.btnCloseAlerts?.addEventListener('click', () => this._toggleRightDrawer('alerts'));
    this.el.btnCloseFundamentals?.addEventListener('click', () => this._toggleRightDrawer('fundamentals'));
    this.el.btnCloseCopilot?.addEventListener('click', () => this._toggleRightDrawer('copilot'));
    this.el.btnToggleCopilot?.addEventListener('click', () => this._toggleRightDrawer('copilot'));
    this.el.btnRefreshFundamentals?.addEventListener('click', () => this._fetchAndRenderFundamentals(true));

    // Alerts Drawer actions
    this.el.btnDrawerNewAlert?.addEventListener('click', () => {
      const latestClose = this.chart.candles[this.chart.candles.length - 1]?.close ?? null;
      this._openAlertModal(latestClose);
    });
    this.el.btnClearAlertLog?.addEventListener('click', () => {
      this.alertLogs = [];
      this._saveAlertLogs();
      this._renderAlertsDrawer();
    });

    // Bottom Watchlist Note Panel actions
    const exitNoteEditMode = () => {
      this._isEditingNote = false;
      const item = this.watchlist.find((w) => String(w.symbol || '').toUpperCase() === this._selectedNoteSymbol);
      if (!item || !String(item.note || '').trim()) {
        this._selectedNoteSymbol = null;
      }
      this._renderDrawerWatchlist();
    };
    const enterNoteEditMode = () => {
      if (!this._selectedNoteSymbol) return;
      this._isEditingNote = true;
      this._renderWatchlistNotePanel();
      if (this.el.wlNoteTextarea) {
        this.el.wlNoteTextarea.focus();
        this.el.wlNoteTextarea.setSelectionRange(this.el.wlNoteTextarea.value.length, this.el.wlNoteTextarea.value.length);
      }
    };
    this.el.btnCloseWlNote?.addEventListener('click', () => {
      this._selectedNoteSymbol = null;
      this._isEditingNote = false;
      this._renderDrawerWatchlist();
    });
    this.el.btnEditWlNote?.addEventListener('click', () => {
      if (this._isEditingNote) {
        exitNoteEditMode();
      } else {
        enterNoteEditMode();
      }
    });
    this.el.wlNoteViewBox?.addEventListener('click', enterNoteEditMode);
    this.el.wlNoteViewBox?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        enterNoteEditMode();
      }
    });
    this.el.wlNoteTextarea?.addEventListener('input', () => {
      if (this.el.wlNoteCharCount && this.el.wlNoteTextarea) {
        this.el.wlNoteCharCount.textContent = `${this.el.wlNoteTextarea.value.length}/500`;
      }
    });
    this.el.btnSaveWlNote?.addEventListener('click', () => {
      if (!this._selectedNoteSymbol) return;
      this._saveWatchlistNote(this._selectedNoteSymbol, this.el.wlNoteTextarea?.value || '');
    });
    this.el.btnClearWlNote?.addEventListener('click', () => {
      if (!this._selectedNoteSymbol) return;
      this._saveWatchlistNote(this._selectedNoteSymbol, '');
    });
    this.el.btnCancelWlNote?.addEventListener('click', exitNoteEditMode);
    this.el.wlNoteTextarea?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        if (this._selectedNoteSymbol) {
          this._saveWatchlistNote(this._selectedNoteSymbol, this.el.wlNoteTextarea.value);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        exitNoteEditMode();
      }
    });

    this.el.btnOpenSearchFromWl?.addEventListener('click', () => {
      this.searchModal.open('', { mode: 'watchlist' });
    });
    this.el.wlQuickAddForm?.addEventListener('submit', (e) => this._handleQuickAddWatchlist(e));

    // Right drawer resizer
    let resizing = false;
    this.el.copilotResizer?.addEventListener('mousedown', () => {
      resizing = true;
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'col-resize';
    });
    window.addEventListener('mousemove', (e) => {
      if (!resizing) return;
      const openPane = this._getOpenRightDrawerPane();
      if (!openPane) return;
      const dockWidth = 44;
      const newW = Math.max(320, Math.min(620, window.innerWidth - e.clientX - dockWidth));
      openPane.style.width = `${newW}px`;
      this.chart.resize();
    });
    window.addEventListener('mouseup', () => {
      if (!resizing) return;
      resizing = false;
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    });

    this.el.btnNewChat?.addEventListener('click', () => this.copilot.clearChat());
    this.el.quickPromptBtns.forEach((btn) => {
      btn.addEventListener('click', () => this._submitPrompt(btn.dataset.quickPrompt));
    });
    this.el.btnSendPrompt?.addEventListener('click', () => this._submitPrompt());
    this.el.promptInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this._submitPrompt();
      }
    });
    this.el.promptInput?.addEventListener('input', () => {
      this.el.promptInput.style.height = 'auto';
      this.el.promptInput.style.height = Math.min(110, this.el.promptInput.scrollHeight) + 'px';
    });

    this.el.btnCopilotSettings?.addEventListener('click', () => this.openSettingsModal());
    this.el.modelSwitcherBtn?.addEventListener('click', () => this.openSettingsModal());
    this.el.btnCloseSettings?.addEventListener('click', () => this.el.settingsModal?.classList.remove('open'));
    this.el.settingsModal?.addEventListener('click', (e) => {
      if (e.target === this.el.settingsModal) this.el.settingsModal.classList.remove('open');
    });

    this.el.presetBtns.forEach((btn) => {
      btn.addEventListener('click', () => this._selectProviderPreset(btn.dataset.providerPreset, true));
    });

    this.el.btnToggleKeyVis?.addEventListener('click', () => {
      const isPwd = this.el.inputApiKey.type === 'password';
      this.el.inputApiKey.type = isPwd ? 'text' : 'password';
      this.el.btnToggleKeyVis.textContent = isPwd ? '隐藏' : '显示';
    });

    this.el.btnClearApiKey?.addEventListener('click', () => {
      this.el.inputApiKey.value = '';
      this.copilot.updateSettings({ apiKey: '' });
      this._syncSettingsUI();
      this.el.apiTestResult.className = 'api-test-result info';
      this.el.apiTestResult.textContent = '已清除 API Key，当前切回内置量化演示引擎。';
    });

    this.el.btnSaveApiSettings?.addEventListener('click', () => {
      const activePresetBtn = document.querySelector('[data-provider-preset].active');
      this.copilot.updateSettings({
        provider: activePresetBtn?.dataset.providerPreset || 'deepseek',
        apiKey: this.el.inputApiKey.value.trim(),
        baseUrl: this.el.inputBaseUrl.value.trim(),
        model: this.el.inputModelName.value.trim() || 'deepseek-chat',
        enableVision: this.el.chkEnableVision.checked
      });
      this._syncSettingsUI();
      this.el.settingsModal.classList.remove('open');
    });

    this.el.btnTestApi?.addEventListener('click', async () => {
      const activePresetBtn = document.querySelector('[data-provider-preset].active');
      const activeProvider = activePresetBtn?.dataset.providerPreset || 'deepseek';
      const allowLocal = Boolean(PROVIDER_PRESETS[activeProvider]?.allowLocal);
      const apiKey = this.el.inputApiKey.value.trim();
      const baseUrl = this.el.inputBaseUrl.value.trim();
      const model = this.el.inputModelName.value.trim();
      if (!apiKey && !allowLocal) {
        this.el.apiTestResult.className = 'api-test-result error';
        this.el.apiTestResult.textContent = '请先输入您的 API Key（本地 Ollama 预设可留空）';
        return;
      }

      this.el.btnTestApi.disabled = true;
      this.el.apiTestResult.className = 'api-test-result info';
      this.el.apiTestResult.textContent = '正在测试 API 连通性...';

      try {
        const res = await fetch('/api/ai/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ apiKey, baseUrl, model, allowLocal })
        });
        const data = await res.json();
        if (!res.ok || data.error) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }
        this.el.apiTestResult.className = 'api-test-result success';
        this.el.apiTestResult.textContent = `✓ 连接成功！模型 ${data.model} 响应耗时 ${data.latencyMs}ms`;
      } catch (err) {
        this.el.apiTestResult.className = 'api-test-result error';
        this.el.apiTestResult.textContent = `✕ ${err.message}`;
      } finally {
        this.el.btnTestApi.disabled = false;
      }
    });
  }
}

Object.assign(
  ChartCopilotApp.prototype,
  watchlistControllerMethods,
  fundamentalsControllerMethods,
  alertsControllerMethods,
  chartExtrasControllerMethods
);

window.addEventListener('DOMContentLoaded', () => {
  window.__chartCopilot = new ChartCopilotApp();
});
