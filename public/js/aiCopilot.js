/**
 * BYOK AI Copilot Engine.
 * - Supports DeepSeek, OpenAI, OpenRouter, SiliconFlow, Ollama/LM Studio, and any OpenAI-compatible API.
 * - API keys are stored strictly in the user's browser localStorage.
 * - Combines quantitative OHLCV + Pivot + Indicator grounding with optional Vision chart screenshot input.
 * - Maps returned annotations to global candle coordinates and triggers both live chart drawing
 *   and annotated PNG screenshot rendering.
 */

import { extractChartContext } from './localAnalyzer.js';
import { buildAnnotationsFromPatternEngine } from './lwcAnnotationPrimitive.js';
import { renderAnnotatedScreenshot, downloadDataUrl } from './screenshotAnnotator.js';
import { getLangPack } from './i18n.js';
import { escapeHtml, sanitizeImageDataUrl } from './sanitize.js';
import { copyTextToClipboard, safeStorageGetJson, safeStorageSetJson } from './clientUtils.js';
import { runM4Pipeline } from './m4Pipeline.js';

const STORAGE_KEY = 'chartcopilot_ai_settings_v1';

export const PROVIDER_PRESETS = {
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek 官方',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    defaultVision: false,
    allowLocal: false,
    note: 'DeepSeek V3/R1 官方接口，性价比极高（纯文本模型请保持“视觉识图”关闭，系统将自动发送精准 K 线数据并在截屏上自动画线）'
  },
  openai: {
    id: 'openai',
    name: 'OpenAI 官方',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o',
    models: ['gpt-4o', 'gpt-4o-mini', 'o3-mini'],
    defaultVision: true,
    allowLocal: false,
    note: '支持多模态视觉识图（GPT-4o 可同时读取 K 线截屏图片与精确 OHLCV 数据）'
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter 聚合',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'deepseek/deepseek-chat-v3-0324',
    models: [
      'deepseek/deepseek-chat-v3-0324',
      'openai/gpt-4o',
      'anthropic/claude-3.7-sonnet',
      'google/gemini-2.5-pro-preview'
    ],
    defaultVision: false,
    allowLocal: false,
    note: '一个 Key 调用 DeepSeek / GPT-4o / Claude / Gemini 全部主流模型'
  },
  siliconflow: {
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    models: [
      'deepseek-ai/DeepSeek-V3',
      'deepseek-ai/DeepSeek-R1',
      'Qwen/Qwen2.5-VL-72B-Instruct'
    ],
    defaultVision: false,
    allowLocal: false,
    note: '国内高速直连 DeepSeek V3/R1 与通义千问 Qwen2.5-VL 视觉模型'
  },
  ollama: {
    id: 'ollama',
    name: '本地 Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:14b',
    models: ['qwen2.5:14b', 'deepseek-r1:14b', 'llama3.2-vision'],
    defaultVision: false,
    allowLocal: true,
    note: '仅允许连接本地回环地址 (127.0.0.1 / localhost) 的 Ollama 或 LM Studio 服务'
  },
  custom: {
    id: 'custom',
    name: '自定义 HTTPS',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat', 'gpt-4o', 'claude-3-7-sonnet'],
    defaultVision: false,
    allowLocal: false,
    note: '兼容任意公网 HTTPS OpenAI 格式接口（出于安全限制禁止访问内网地址）'
  }
};

export function loadAISettings() {
  const parsed = safeStorageGetJson(STORAGE_KEY, null);
  if (parsed && typeof parsed === 'object') {
    return {
      provider: parsed.provider || 'deepseek',
      apiKey: parsed.apiKey || '',
      baseUrl: parsed.baseUrl || PROVIDER_PRESETS.deepseek.baseUrl,
      model: parsed.model || PROVIDER_PRESETS.deepseek.defaultModel,
      enableVision: Boolean(parsed.enableVision),
      demoMode: Boolean(parsed.demoMode)
    };
  }
  return {
    provider: 'deepseek',
    apiKey: '',
    baseUrl: PROVIDER_PRESETS.deepseek.baseUrl,
    model: PROVIDER_PRESETS.deepseek.defaultModel,
    enableVision: false,
    demoMode: false
  };
}

export function saveAISettings(settings) {
  safeStorageSetJson(STORAGE_KEY, settings);
}

export function formatAgeDelay(ageMs = 0) {
  const sec = Math.max(0, Math.round(Number(ageMs || 0) / 1000));
  if (sec < 60) return `${sec}秒`;
  const min = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (min < 60) return remSec > 0 ? `${min}分${remSec}秒` : `${min}分钟`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return remMin > 0 ? `${hr}小时${remMin}分` : `${hr}小时`;
}

export function formatCutoffTimestamp(meta, fallbackTimeSec = null) {
  const tz = meta?.exchangeTimezone || 'Asia/Kolkata';
  const tzLabel = meta?.timezone || (tz === 'Asia/Kolkata' ? 'IST' : 'UTC');
  const rawMs = Number.isFinite(meta?.latestBarTime) && meta.latestBarTime > 0
    ? meta.latestBarTime * 1000
    : Number.isFinite(fallbackTimeSec) && fallbackTimeSec > 0
      ? fallbackTimeSec * 1000
      : Number.isFinite(meta?.fetchedAt) && meta.fetchedAt > 0
        ? meta.fetchedAt
        : Date.now();
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    }).formatToParts(new Date(rawMs));
    const map = {};
    for (const p of parts) map[p.type] = p.value;
    return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second} ${tzLabel}`;
  } catch {
    return `${new Date(rawMs).toISOString().replace('T', ' ').slice(0, 19)} ${tzLabel}`;
  }
}

export function formatShortCutoffTime(meta) {
  const full = formatCutoffTimestamp(meta);
  const m = full.match(/^\d{4}-(\d{2}-\d{2})\s+(\d{2}:\d{2}):\d{2}\s+(.+)$/);
  if (m) return `${m[2]} ${m[3]}`;
  return full;
}

export function formatFeedStatusDisplay(meta, fallbackSource = 'live', feedName = '') {
  const source = meta?.source || fallbackSource || 'live';
  const stale = Boolean(meta?.stale);
  const provider = meta?.provider || feedName || source;
  const exchange = meta?.exchange || '';
  const resolvedSym = meta?.resolvedSymbol || '';
  const exchangeFallback = Boolean(meta?.exchangeFallback);
  const exBadgeSuffix = exchange
    ? (exchangeFallback ? ` · ${exchange}(回退)` : ` · ${exchange}`)
    : '';

  if (source === 'simulated') {
    return {
      source: 'simulated',
      stale: false,
      exchange,
      resolvedSymbol: resolvedSym,
      badgeClass: 'live-badge status-sim',
      hudClass: 'hud-data-status status-sim',
      badgeText: '模拟数据',
      hudText: '模拟演示数据 (非真实行情)',
      tooltip: `当前为离线模拟演示数据 (${provider})`,
      showSimWatermark: true
    };
  }

  if (source === 'cache' || stale) {
    const shortTime = formatShortCutoffTime(meta);
    const fullCutoff = formatCutoffTimestamp(meta);
    const ageStr = formatAgeDelay(meta?.ageMs || 0);
    const tag = stale ? '缓存(陈旧)' : '缓存';
    const hudTag = stale ? '缓存降级(陈旧)' : '缓存行情';
    return {
      source: 'cache',
      stale,
      exchange,
      resolvedSymbol: resolvedSym,
      badgeClass: stale ? 'live-badge status-cache-stale' : 'live-badge status-cache',
      hudClass: stale ? 'hud-data-status status-cache-stale' : 'hud-data-status status-cache',
      badgeText: `${tag}${exBadgeSuffix} · ${shortTime} (延迟 ${ageStr})`,
      hudText: `${hudTag}${exBadgeSuffix} · 数据时间 ${shortTime} · 延迟 ${ageStr}`,
      tooltip: `${hudTag}${exBadgeSuffix}${resolvedSym ? ` (${resolvedSym})` : ''} | 数据截至: ${fullCutoff} | 延迟: ${ageStr} | 来源: ${provider}`,
      showSimWatermark: false
    };
  }

  const shortTime = formatShortCutoffTime(meta);
  const fullCutoff = formatCutoffTimestamp(meta);
  return {
    source: 'live',
    stale: false,
    exchange,
    resolvedSymbol: resolvedSym,
    badgeClass: 'live-badge status-live',
    hudClass: 'hud-data-status status-live',
    badgeText: exchangeFallback ? `实时行情 · ${exchange}(回退)` : (exchange ? `实时行情 · ${exchange}` : '实时行情'),
    hudText: `实时${exBadgeSuffix} · ${shortTime}`,
    tooltip: `实时行情${exBadgeSuffix}${resolvedSym ? ` (${resolvedSym})` : ''} | 数据时间: ${fullCutoff} | 来源: ${provider}`,
    showSimWatermark: false
  };
}

/**
 * Main AI Copilot Controller
 */
export class AICopilotController {
  constructor({
    chartEngine,
    screenshotStudio,
    chatFeedEl,
    welcomeEl,
    getFundamentals,
    onAnnotationsApplied,
    onOpenSettings
  }) {
    this.chart = chartEngine;
    this.studio = screenshotStudio;
    this.chatFeed = chatFeedEl;
    this.welcomeEl = welcomeEl;
    this.getFundamentals = typeof getFundamentals === 'function' ? getFundamentals : null;
    this.onAnnotationsApplied = onAnnotationsApplied || (() => {});
    this.onOpenSettings = onOpenSettings || (() => {});

    this.settings = loadAISettings();
    this.uiLang = 'zh-CN';
    this.chartLang = 'zh-CN';
    this.isBusy = false;
    this.dataMeta = null;
    this.demoMode = Boolean(this.settings?.demoMode);
    this.lastResult = null;
    this.lastScreenshotImgEl = null;
  }

  setDataMeta(meta) {
    this.dataMeta = meta || null;
  }

  setDemoMode(enabled) {
    this.demoMode = Boolean(enabled);
    this.updateSettings({ demoMode: this.demoMode });
  }

  setLanguages(_uiLang, chartLang) {
    // AI Copilot panel always remains in Simplified Chinese; language toggle only controls chart area
    this.uiLang = 'zh-CN';
    if (chartLang) this.chartLang = chartLang;
  }

  async refreshLatestScreenshot(chartLang = this.chartLang) {
    if (!this.lastResult?.annotations || !this.lastScreenshotImgEl) return;
    if (typeof this.chart.setAIAnnotations === 'function') {
      this.chart.setLanguage?.(chartLang);
      this.chart.setAIAnnotations(this.lastResult.annotations);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const liveShot = this.chart.captureSnapshot({ includeCurrentAI: true });
      const url = await renderAnnotatedScreenshot(liveShot, this.lastResult.annotations, this.lastResult.meta);
      if (url) {
        this.lastResult.snapshot = liveShot;
        this.lastResult.annotatedImageUrl = url;
        this.lastScreenshotImgEl.src = url;
      }
    }
  }

  updateSettings(newSettings) {
    this.settings = { ...this.settings, ...newSettings };
    if (newSettings.demoMode !== undefined) {
      this.demoMode = Boolean(newSettings.demoMode);
    }
    saveAISettings(this.settings);
  }

  hasApiKey() {
    if (PROVIDER_PRESETS[this.settings.provider]?.allowLocal) {
      return Boolean((this.settings.baseUrl || '').trim());
    }
    return Boolean(this.settings.apiKey && this.settings.apiKey.trim().length >= 6);
  }

  getActiveModelLabel() {
    if (!this.hasApiKey()) {
      return getLangPack(this.uiLang).ui.demoEngine;
    }
    return this.settings.model || 'deepseek-chat';
  }

  clearChat() {
    this.chatFeed.textContent = '';
    this.welcomeEl.style.display = 'flex';
  }

  async ask(userPrompt, { autoDraw = true, captureScreenshot = true, blockOnSimulated, demoMode } = {}) {
    if (this.isBusy || !userPrompt?.trim()) return;
    if (!this.chart.candles.length) return;

    const activeDataMeta = this.dataMeta || this.chart?.dataMeta || null;
    const isDemoAllowed = demoMode !== undefined
      ? Boolean(demoMode)
      : blockOnSimulated !== undefined
        ? !blockOnSimulated
        : Boolean(this.demoMode || this.settings?.demoMode);

    if (activeDataMeta?.source === 'simulated' && !isDemoAllowed) {
      this.welcomeEl.style.display = 'none';
      this._appendUserMessage(userPrompt.trim());
      this._appendErrorMessage('当前行情为模拟数据，AI 分析默认已禁用。如需在模拟数据下体验分析，请先开启下方「演示模式」开关。');
      return { blocked: true, reason: 'simulated' };
    }

    this.isBusy = true;
    this.welcomeEl.style.display = 'none';
    const U = getLangPack(this.uiLang).ui;

    this._appendUserMessage(userPrompt.trim());

    const loadingCard = this._appendLoadingMessage(
      this.hasApiKey()
        ? `${U.loadingAI} (${this.settings.model})`
        : U.loadingAI
    );

    const snapshot = this.chart.captureSnapshot({ includeCurrentAI: false });

    let fundamentals = null;
    try {
      if (this.getFundamentals) {
        fundamentals = await this.getFundamentals();
      } else {
        const sym = this.chart.instrument?.symbol || '';
        if (sym) {
          const fResp = await fetch(`/api/fundamentals?symbol=${encodeURIComponent(sym)}`);
          if (fResp.ok) fundamentals = await fResp.json();
        }
      }
    } catch {
      // proceed with chart OHLCV & indicator grounding
    }

    const effectiveMeta = activeDataMeta || fundamentals?.meta || null;
    const aiIndicators = typeof this.chart.getAiIndicators === 'function'
      ? this.chart.getAiIndicators()
      : this.chart.indicators;
    const ctx = extractChartContext(
      this.chart.candles,
      aiIndicators,
      snapshot.visibleStart,
      snapshot.visibleEnd,
      this.chart.instrument,
      this.chart.interval,
      fundamentals,
      this.chart.emaPeriods
    );
    ctx.dataMeta = effectiveMeta;

    try {
      let analysisResult;
      let modelLabel = U.demoEngine;
      let fallbackNotice = '';

      const allowLocal = Boolean(PROVIDER_PRESETS[this.settings.provider]?.allowLocal);
      const hasKey = this.hasApiKey();
      if (hasKey) {
        modelLabel = this.settings.model;
      }

      const callModelFn = hasKey
        ? async (messages) => {
            const payloadMessages = messages.map((m, idx) => {
              if (idx === messages.length - 1 && m.role === 'user' && this.settings.enableVision && snapshot.cleanDataUrl) {
                return {
                  role: 'user',
                  content: [
                    { type: 'text', text: m.content },
                    { type: 'image_url', image_url: { url: snapshot.cleanDataUrl } }
                  ]
                };
              }
              return m;
            });
            const resp = await fetch('/api/ai/chat', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                apiKey: this.settings.apiKey,
                baseUrl: this.settings.baseUrl,
                model: this.settings.model,
                allowLocal,
                messages: payloadMessages,
                temperature: 0.2,
                maxTokens: 1600
              })
            });
            const data = await resp.json();
            if (!resp.ok || data.error) {
              throw new Error(data.error || `HTTP ${resp.status}`);
            }
            return { content: data.content, latencyMs: data.latencyMs };
          }
        : null;

      if (!hasKey) {
        await new Promise((r) => setTimeout(r, 120));
      }

      const m4Out = await runM4Pipeline({
        ctx,
        userPrompt: userPrompt.trim(),
        dataMeta: effectiveMeta,
        callModelFn,
        chartLang: this.chartLang
      });

      if (hasKey && m4Out.usedFallback) {
        fallbackNotice = `模型输出未通过 M4 严格校验，已自动回退本地模板（原因：${m4Out.fallbackReason}）`;
        modelLabel = U.demoEngine;
      }

      analysisResult = {
        bias: m4Out.bias,
        confidence: m4Out.confidence,
        summary: m4Out.summary,
        reportText: m4Out.reportText,
        analysisMarkdown: m4Out.reportText,
        annotations: m4Out.annotations,
        latencyMs: m4Out.latencyMs,
        engine: hasKey && !m4Out.usedFallback ? 'byok_llm' : 'm4_local_template',
        fundamentalsSufficient: m4Out.fundamentalsSufficient,
        fundamentalsBadge: m4Out.fundamentalsBadge,
        usedFallback: m4Out.usedFallback,
        fallbackReason: m4Out.fallbackReason,
        droppedIds: m4Out.droppedIds,
        selectedSupport: m4Out.selectedSupport,
        selectedResistance: m4Out.selectedResistance,
        inputDigest: m4Out.inputDigest,
        cacheHit: m4Out.cacheHit
      };

      // Clean report directly without telemetry/cache status prefix
      analysisResult.dataMeta = effectiveMeta;

      const globalAnnotations = autoDraw
        ? (m4Out.annotations || buildAnnotationsFromPatternEngine(ctx.patternEngine, {
            indexOffset: 0,
            candles: this.chart.candles,
            visibleStart: ctx.visibleStart,
            visibleEnd: ctx.visibleEnd,
            precision: ctx.precision,
            lang: this.chartLang,
            currencyPrefix: ctx.instrument?.market === 'in' ? '₹' : ctx.instrument?.market === 'us' ? '$' : ''
          }))
        : null;

      if (autoDraw && globalAnnotations) {
        this.chart.setAIAnnotations(globalAnnotations);
        this.onAnnotationsApplied(globalAnnotations, ctx);
      }

      let exportSnapshot = snapshot;
      let annotatedImageUrl = null;
      if (captureScreenshot) {
        // Wait for live chart primitive to paint, then take a pure real-time screenshot of the live K-line chart
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        exportSnapshot = this.chart.captureSnapshot({ includeCurrentAI: Boolean(globalAnnotations) });
        annotatedImageUrl = await renderAnnotatedScreenshot(
          exportSnapshot,
          globalAnnotations,
          {
            bias: analysisResult.bias,
            confidence: analysisResult.confidence,
            modelLabel,
            dataMeta: effectiveMeta,
            chartLang: this.chartLang
          }
        );
      }

      this.lastResult = {
        snapshot: exportSnapshot,
        annotations: globalAnnotations,
        meta: { bias: analysisResult.bias, confidence: analysisResult.confidence, modelLabel, dataMeta: effectiveMeta, chartLang: this.chartLang },
        annotatedImageUrl,
        analysisResult
      };

      loadingCard.remove();
      const cardEl = this._appendAssistantMessage({
        analysisResult,
        annotations: globalAnnotations,
        snapshot: exportSnapshot,
        annotatedImageUrl,
        modelLabel,
        fallbackNotice,
        usedDemoMode: !this.hasApiKey(),
        isSimulatedData: effectiveMeta?.source === 'simulated'
      });
      this.lastScreenshotImgEl = cardEl.querySelector('.screenshot-preview-img');
      requestAnimationFrame(() => {
        cardEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    } catch (err) {
      loadingCard.remove();
      this._appendErrorMessage(err.message || 'Analysis failed.');
    } finally {
      this.isBusy = false;
    }
  }

  _appendUserMessage(text) {
    const el = document.createElement('div');
    el.className = 'chat-msg chat-msg-user';
    const bubble = document.createElement('div');
    bubble.className = 'chat-bubble-user';
    bubble.textContent = String(text ?? '');
    el.appendChild(bubble);
    this.chatFeed.appendChild(el);
    this._scrollToBottom();
  }

  _appendLoadingMessage(label) {
    const el = document.createElement('div');
    el.className = 'chat-msg chat-msg-ai';
    const box = document.createElement('div');
    box.className = 'chat-loading';
    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    const textSpan = document.createElement('span');
    textSpan.textContent = String(label ?? '');
    box.append(spinner, textSpan);
    el.appendChild(box);
    this.chatFeed.appendChild(el);
    this._scrollToBottom();
    return el;
  }

  _appendErrorMessage(msg) {
    const el = document.createElement('div');
    el.className = 'chat-msg chat-msg-ai';
    const box = document.createElement('div');
    box.className = 'chat-error-box';
    box.textContent = `⚠️ ${String(msg ?? '')}`;
    el.appendChild(box);
    this.chatFeed.appendChild(el);
    this._scrollToBottom();
  }

  _appendAssistantMessage({
    analysisResult,
    annotations,
    snapshot,
    annotatedImageUrl,
    modelLabel,
    fallbackNotice,
    usedDemoMode,
    isSimulatedData = false
  }) {
    const el = document.createElement('div');
    el.className = 'chat-msg chat-msg-ai';

    const U = getLangPack(this.uiLang).ui;
    const C = getLangPack(this.uiLang).chart;
    const bias = analysisResult.bias || 'neutral';
    const biasText = bias === 'bullish' ? C.biasBull : bias === 'bearish' ? C.biasBear : C.biasNeu;
    const biasClass = bias === 'bullish' ? 'badge-bull' : bias === 'bearish' ? 'badge-bear' : 'badge-neutral';
    const safeConfidence = Number.isFinite(Number(analysisResult.confidence))
      ? Math.round(Number(analysisResult.confidence))
      : 72;

    const srCount = annotations?.horizontalLevels?.length || 0;
    const tlCount = annotations?.trendlines?.length || 0;
    const patCount = annotations?.patterns?.length || 0;

    const summaryStats = [];
    if (srCount) summaryStats.push(`${U.layerSR} ${srCount}`);
    if (tlCount) summaryStats.push(`${U.layerTrend} ${tlCount}`);
    if (patCount) summaryStats.push(`${U.layerPattern} ${patCount}`);

    const cleanReportText = String(analysisResult.reportText || analysisResult.analysisMarkdown || '');
    const safeShotUrl = sanitizeImageDataUrl(annotatedImageUrl);

    const card = document.createElement('div');
    card.className = 'ai-card';

    const header = document.createElement('div');
    header.className = 'ai-card-header';
    const badges = document.createElement('div');
    badges.className = 'ai-card-badges';

    const biasBadge = document.createElement('span');
    biasBadge.className = `bias-badge ${biasClass}`;
    biasBadge.textContent = `${biasText} · ${safeConfidence}%`;

    const modelTag = document.createElement('span');
    modelTag.className = 'model-tag';
    const latencySuffix = Number.isFinite(Number(analysisResult.latencyMs)) && Number(analysisResult.latencyMs) > 0
      ? ` · ${(Number(analysisResult.latencyMs) / 1000).toFixed(1)}s`
      : '';
    modelTag.textContent = `${String(modelLabel ?? '')}${latencySuffix}`;

    badges.append(biasBadge, modelTag);
    if (analysisResult.fundamentalsBadge) {
      const fundBadge = document.createElement('span');
      fundBadge.className = 'model-tag fundamentals-badge';
      fundBadge.textContent = String(analysisResult.fundamentalsBadge);
      badges.appendChild(fundBadge);
    }

    const summaryEl = document.createElement('div');
    summaryEl.className = 'ai-card-summary';
    summaryEl.textContent = String(analysisResult.summary || '');

    header.append(badges, summaryEl);
    card.appendChild(header);

    if (isSimulatedData || analysisResult?.dataMeta?.source === 'simulated') {
      const simBanner = document.createElement('div');
      simBanner.className = 'ai-notice ai-notice-sim';
      simBanner.textContent = '⚠️ 基于模拟数据，仅供演示（此声明仅在界面横幅与图上水印展示，不进入下方可复制报告文本）';
      card.appendChild(simBanner);
    }

    if (fallbackNotice) {
      const warnEl = document.createElement('div');
      warnEl.className = 'ai-notice ai-notice-warn';
      warnEl.textContent = String(fallbackNotice);
      card.appendChild(warnEl);
    }

    if (usedDemoMode) {
      const infoEl = document.createElement('div');
      infoEl.className = 'ai-notice ai-notice-info';
      const infoSpan = document.createElement('span');
      infoSpan.textContent = String(U.demoNotice || '');
      const cfgBtn = document.createElement('button');
      cfgBtn.type = 'button';
      cfgBtn.className = 'link-btn js-open-settings';
      cfgBtn.textContent = String(U.configKey || '');
      infoEl.append(infoSpan, cfgBtn);
      card.appendChild(infoEl);
    }

    const reportWrap = document.createElement('div');
    reportWrap.className = 'strict-report-wrap';
    const reportHead = document.createElement('div');
    reportHead.className = 'strict-report-head';
    const reportTitle = document.createElement('span');
    reportTitle.textContent = '综合研判报告（纯文本可直接复制）';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'strict-report-copy-btn js-copy-report';
    copyBtn.textContent = '一键复制报告';
    reportHead.append(reportTitle, copyBtn);

    const reportPre = document.createElement('pre');
    reportPre.className = 'strict-report-body';
    reportPre.textContent = cleanReportText;

    reportWrap.append(reportHead, reportPre);
    card.appendChild(reportWrap);

    if (safeShotUrl) {
      const shotCard = document.createElement('div');
      shotCard.className = 'screenshot-card';

      const shotHead = document.createElement('div');
      shotHead.className = 'screenshot-card-head';
      const shotBadge = document.createElement('span');
      shotBadge.className = 'screenshot-badge';
      shotBadge.textContent = String(U.shotCardTitle || '');
      const shotStats = document.createElement('span');
      shotStats.className = 'screenshot-stats';
      shotStats.textContent = summaryStats.join(' · ');
      shotHead.append(shotBadge, shotStats);

      const previewWrap = document.createElement('div');
      previewWrap.className = 'screenshot-preview-wrap js-open-studio';
      previewWrap.title = String(U.shotHoverHint || '');
      const img = document.createElement('img');
      img.src = safeShotUrl;
      img.alt = 'AI Annotated Snapshot';
      img.className = 'screenshot-preview-img';
      const hoverHint = document.createElement('div');
      hoverHint.className = 'screenshot-hover-hint';
      hoverHint.textContent = String(U.shotHoverHint || '');
      previewWrap.append(img, hoverHint);

      const actions = document.createElement('div');
      actions.className = 'screenshot-actions';
      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = 'mini-action-btn js-download-shot';
      dlBtn.textContent = String(U.shotDownload || '');
      const syncBtn = document.createElement('button');
      syncBtn.type = 'button';
      syncBtn.className = 'mini-action-btn js-sync-live';
      syncBtn.textContent = String(U.shotSync || '');
      actions.append(dlBtn, syncBtn);

      shotCard.append(shotHead, previewWrap, actions);
      card.appendChild(shotCard);
    }

    el.appendChild(card);

    el.querySelector('.js-copy-report')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const copied = await copyTextToClipboard(cleanReportText);
      const orig = btn.textContent;
      btn.textContent = copied ? '✓ 已复制' : '复制受限';
      setTimeout(() => { btn.textContent = orig; }, 1600);
    });

    el.querySelectorAll('.js-open-studio').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.studio.open(
          snapshot,
          annotations,
          { bias, confidence: safeConfidence, modelLabel, chartLang: this.chartLang }
        );
      });
    });

    el.querySelector('.js-download-shot')?.addEventListener('click', () => {
      const sym = (snapshot.instrument?.displaySymbol || 'chart').replace(/[^a-zA-Z0-9_-]/g, '_');
      const liveSrc = sanitizeImageDataUrl(el.querySelector('.screenshot-preview-img')?.src || safeShotUrl);
      if (liveSrc) {
        downloadDataUrl(liveSrc, `${sym}_AI_${this.chartLang}.png`);
      }
    });

    el.querySelector('.js-sync-live')?.addEventListener('click', (e) => {
      if (annotations) {
        this.chart.setAIAnnotations(annotations);
        this.onAnnotationsApplied(annotations);
        e.currentTarget.textContent = U.shotSynced;
        setTimeout(() => { e.currentTarget.textContent = U.shotSync; }, 1800);
      }
    });

    el.querySelector('.js-open-settings')?.addEventListener('click', () => {
      this.onOpenSettings();
    });

    this.chatFeed.appendChild(el);
    return el;
  }

  _escape(s) {
    return escapeHtml(s);
  }

  _scrollToBottom() {
    requestAnimationFrame(() => {
      this.chatFeed.scrollTop = this.chatFeed.scrollHeight;
    });
  }
}
