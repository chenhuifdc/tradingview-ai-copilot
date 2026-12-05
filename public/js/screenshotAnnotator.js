/**
 * Pure Live K-Line Chart Screenshot Exporter & Lightbox Viewer.
 * Captures the user's live K-line chart (with native LWC Series Primitive annotations drawn directly on it)
 * WITHOUT injecting any extra top header banner, bottom footer legend, or descriptive text bars.
 */

export const EXPORT_CONFIG = {
  width: 1600,
  height: 900,
  headerHeight: 0,
  footerHeight: 0,
  chartHeight: 900,
  dpr: 2,
  theme: 'light',
  language: 'zh-CN'
};

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function resolveScreenshotStockName(instrument, chartLang = 'zh-CN') {
  if (!instrument) return '';
  if (chartLang === 'en') {
    return String(instrument.enName || instrument.name || instrument.displaySymbol || instrument.symbol || '').trim();
  }
  if (chartLang === 'ko') {
    return String(instrument.koName || instrument.enName || instrument.name || instrument.displaySymbol || instrument.symbol || '').trim();
  }
  return String(instrument.name || instrument.enName || instrument.displaySymbol || instrument.symbol || '').trim();
}

/**
 * Composites the live K-line chart screenshot slightly extended upward with a clean stock-name header bar
 * (matching the active chart theme, strictly WITHOUT timeframe suffixes like ". 1日" or "• 1D").
 */
export async function renderAnnotatedScreenshot(snapshot, _annotations = null, meta = {}) {
  if (!snapshot?.cleanDataUrl) return '';
  const dataMeta = snapshot.dataMeta || meta.dataMeta || null;
  const chartLang = meta.chartLang || snapshot.lang || EXPORT_CONFIG.language;
  const isDark = (snapshot.theme || meta.theme || 'light') === 'dark';

  const baseImg = await loadImage(snapshot.cleanDataUrl);
  const dpr = Number.isFinite(snapshot.dpr) && snapshot.dpr > 0 ? snapshot.dpr : 2;
  const headerH = Math.round(42 * dpr);

  const canvas = document.createElement('canvas');
  canvas.width = baseImg.width;
  canvas.height = baseImg.height + headerH;
  const ctx = canvas.getContext('2d');

  // 1. Clean top header strip matching the chart canvas background (extended slightly upward for stock name)
  const bg = isDark ? '#131722' : '#ffffff';
  const borderCol = isDark ? '#2a2e39' : '#e2e8f0';
  const textCol = isDark ? '#f1f5f9' : '#0f172a';
  const badgeBg = isDark ? '#1e293b' : '#f1f5f9';
  const badgeBorder = isDark ? '#334155' : '#cbd5e1';
  const badgeText = isDark ? '#94a3b8' : '#475569';

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, canvas.width, headerH);

  // Subtle 1px bottom hairline separating header from chart plot
  ctx.fillStyle = borderCol;
  ctx.fillRect(0, headerH - Math.max(1, Math.round(dpr * 0.5)), canvas.width, Math.max(1, Math.round(dpr * 0.5)));

  // Stock name + exchange badge (NO timeframe suffix!)
  const stockName = resolveScreenshotStockName(snapshot.instrument, chartLang) || 'Chart';
  const exchange = String(snapshot.instrument?.exchange || '').trim();

  const padX = Math.round(14 * dpr);
  const midY = Math.round(headerH * 0.5);

  // Live accent dot matching HUD
  const dotR = Math.round(3.5 * dpr);
  ctx.beginPath();
  ctx.arc(padX + dotR, midY, dotR, 0, Math.PI * 2);
  ctx.fillStyle = '#2962ff';
  ctx.fill();

  const titleX = padX + dotR * 2 + Math.round(8 * dpr);
  const titleFontPx = Math.round(14 * dpr);
  ctx.font = `700 ${titleFontPx}px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", Roboto, sans-serif`;
  ctx.fillStyle = textCol;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(stockName, titleX, midY + Math.round(0.5 * dpr));

  if (exchange) {
    const titleW = ctx.measureText(stockName).width;
    const badgeFontPx = Math.round(10.5 * dpr);
    ctx.font = `600 ${badgeFontPx}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
    const exW = ctx.measureText(exchange).width;
    const bPadX = Math.round(6 * dpr);
    const bW = Math.round(exW + bPadX * 2);
    const bH = Math.round(18 * dpr);
    const bX = Math.round(titleX + titleW + 10 * dpr);
    const bY = Math.round(midY - bH * 0.5);
    const rad = Math.round(3 * dpr);

    ctx.beginPath();
    ctx.moveTo(bX + rad, bY);
    ctx.lineTo(bX + bW - rad, bY);
    ctx.quadraticCurveTo(bX + bW, bY, bX + bW, bY + rad);
    ctx.lineTo(bX + bW, bY + bH - rad);
    ctx.quadraticCurveTo(bX + bW, bY + bH, bX + bW - rad, bY + bH);
    ctx.lineTo(bX + rad, bY + bH);
    ctx.quadraticCurveTo(bX, bY + bH, bX, bY + bH - rad);
    ctx.lineTo(bX, bY + rad);
    ctx.quadraticCurveTo(bX, bY, bX + rad, bY);
    ctx.closePath();
    ctx.fillStyle = badgeBg;
    ctx.fill();
    ctx.lineWidth = Math.max(1, Math.round(0.8 * dpr));
    ctx.strokeStyle = badgeBorder;
    ctx.stroke();

    ctx.fillStyle = badgeText;
    ctx.fillText(exchange, bX + bPadX, midY + Math.round(0.5 * dpr));
  }

  // 2. Draw live K-line chart screenshot directly below the clean header
  ctx.drawImage(baseImg, 0, headerH);

  // Optional simulated data watermark only when feed is simulated
  if (dataMeta?.source === 'simulated') {
    ctx.save();
    ctx.translate(canvas.width / 2, headerH + baseImg.height / 2);
    ctx.rotate(-0.24);
    ctx.font = `800 ${Math.round(Math.min(canvas.width, baseImg.height) * 0.05)}px -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.fillStyle = 'rgba(242, 54, 69, 0.14)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('SIMULATED DATA - DEMO ONLY', 0, 0);
    ctx.restore();
  }

  return canvas.toDataURL('image/png');
}

export function downloadDataUrl(dataUrl, filename = 'chart-ai-annotation.png') {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

/**
 * Clean Lightbox Viewer for AI Annotated Chart Screenshots.
 * Displays ONLY top-right Copy, Download HD PNG, and Close controls (always in Simplified Chinese).
 */
export class ScreenshotStudio {
  constructor(modalEl) {
    this.modal = modalEl;
    this.canvas = modalEl.querySelector('#studioCanvas');
    this.ctx = this.canvas.getContext('2d');
    this.titleEl = modalEl.querySelector('#studioTitle');
    this.btnDownload = modalEl.querySelector('#studioDownload');
    this.btnCopy = modalEl.querySelector('#studioCopy');
    this.btnClose = modalEl.querySelector('#studioClose');

    this.snapshot = null;
    this.annotations = null;
    this.meta = {};
    this.currentDataUrl = '';

    this._bind();
  }

  _setTitle() {
    if (!this.titleEl || !this.snapshot) return;
    const stockName = resolveScreenshotStockName(this.snapshot.instrument, this.meta?.chartLang || 'zh-CN') || 'Chart';
    this.titleEl.textContent = `AI 标注截图 · ${stockName}`;
    if (this.btnCopy) this.btnCopy.textContent = '复制图片';
    if (this.btnDownload) this.btnDownload.textContent = '下载高清 PNG';
  }

  async open(snapshot, annotations, meta = {}) {
    this.snapshot = snapshot;
    this.annotations = annotations;
    this.meta = meta;
    this._setTitle();
    this.modal.classList.add('open');
    await this.redraw();
  }

  close() {
    this.modal.classList.remove('open');
  }

  async redraw() {
    if (!this.snapshot) return;
    const dataUrl = await renderAnnotatedScreenshot(this.snapshot, this.annotations, this.meta);
    if (!dataUrl) return;
    this.currentDataUrl = dataUrl;
    const img = await loadImage(dataUrl);
    this.canvas.width = img.width;
    this.canvas.height = img.height;
    this.ctx.clearRect(0, 0, img.width, img.height);
    this.ctx.drawImage(img, 0, 0);
  }

  _filename() {
    const sym = (this.snapshot?.instrument?.displaySymbol || 'chart').replace(/[^a-zA-Z0-9_-]/g, '_');
    return `${sym}_AI_annotated.png`;
  }

  _bind() {
    this.btnClose?.addEventListener('click', () => this.close());
    this.modal.addEventListener('click', (e) => {
      if (e.target === this.modal) this.close();
    });

    this.btnDownload?.addEventListener('click', () => {
      if (!this.currentDataUrl) return;
      downloadDataUrl(this.currentDataUrl, this._filename());
    });

    this.btnCopy?.addEventListener('click', async () => {
      if (!this.currentDataUrl) return;
      try {
        const res = await fetch(this.currentDataUrl);
        const blob = await res.blob();
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        const orig = this.btnCopy.textContent;
        this.btnCopy.textContent = '已复制 ✓';
        setTimeout(() => { this.btnCopy.textContent = orig; }, 1600);
      } catch {
        downloadDataUrl(this.currentDataUrl, this._filename());
      }
    });
  }
}