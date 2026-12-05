/**
 * Price Alerts & Toast Controller methods for ChartCopilotApp.
 * Handles alert CRUD, persistence, real-time price crossing evaluation,
 * chime audio, strong trigger popups, and toast notifications.
 */

import { formatPrice, getPrecision } from '../indicators.js';
import { escapeHtml } from '../sanitize.js';
import { safeStorageGetJson, safeStorageSetJson } from '../clientUtils.js';
import {
  formatChineseNoteTime,
  getSymbolAvatarMeta,
  toLocalDatetimeValue,
  ALERT_COND_LABELS
} from './formatHelpers.js';

const ALERTS_STORAGE_KEY = 'chartcopilot_alerts_v1';
const ALERT_LOGS_STORAGE_KEY = 'chartcopilot_alert_logs_v1';

export const alertsControllerMethods = {
  _loadAlerts() {
    const parsed = safeStorageGetJson(ALERTS_STORAGE_KEY, []);
    return Array.isArray(parsed) ? parsed : [];
  },

  _saveAlerts() {
    safeStorageSetJson(ALERTS_STORAGE_KEY, this.alerts);
  },

  _loadAlertLogs() {
    const parsed = safeStorageGetJson(ALERT_LOGS_STORAGE_KEY, []);
    return Array.isArray(parsed) ? parsed : [];
  },

  _saveAlertLogs() {
    safeStorageSetJson(ALERT_LOGS_STORAGE_KEY, this.alertLogs.slice(0, 30));
  },

  _openAlertModal(prefillPrice = null) {
    const modal = document.getElementById('alertModal');
    if (!modal) return;
    const dispSym = this.currentInstrument?.displaySymbol || this.currentSymbol;
    const av = getSymbolAvatarMeta(dispSym);
    const avEl = document.getElementById('alertModalAvatar');
    const symEl = document.getElementById('alertModalSymbol');
    const condSel = document.getElementById('alertConditionSelect');
    const priceIn = document.getElementById('alertPriceInput');
    const expiryIn = document.getElementById('alertExpiryInput');
    const msgIn = document.getElementById('alertMessageInput');

    if (avEl) {
      avEl.textContent = av.text;
      avEl.style.background = av.bg;
    }
    if (symEl) symEl.textContent = dispSym;
    if (condSel) condSel.value = 'crossing';

    const pVal = Number.isFinite(prefillPrice) ? prefillPrice : (this.chart.candles[this.chart.candles.length - 1]?.close ?? '');
    const formattedPrice = pVal !== '' ? Number(pVal).toFixed(this.chart.precision) : '';
    if (priceIn) priceIn.value = formattedPrice;

    if (expiryIn) {
      const expDate = new Date(Date.now() + 30 * 86400000);
      expiryIn.value = toLocalDatetimeValue(expDate);
    }

    this._alertMessageDirty = false;
    if (msgIn) msgIn.value = `${dispSym} 穿过 ${formattedPrice}`.trim();

    modal.classList.add('open');
    setTimeout(() => priceIn?.focus(), 40);
  },

  _closeAlertModal() {
    document.getElementById('alertModal')?.classList.remove('open');
  },

  _createPriceAlert() {
    const price = parseFloat(document.getElementById('alertPriceInput')?.value);
    if (!Number.isFinite(price)) {
      document.getElementById('alertPriceInput')?.focus();
      return;
    }
    const condition = document.getElementById('alertConditionSelect')?.value || 'crossing';
    const trigger = document.getElementById('alertTriggerSelect')?.value || 'once';
    const expiryRaw = document.getElementById('alertExpiryInput')?.value || '';
    const expiresAt = expiryRaw ? new Date(expiryRaw).getTime() : Date.now() + 30 * 86400000;
    const strongPopup = document.getElementById('alertStrongPopupCheck')?.checked !== false;
    const soundEnabled = document.getElementById('alertSoundCheck')?.checked !== false;

    const sym = this.currentInstrument?.symbol || this.currentSymbol;
    const dispSym = this.currentInstrument?.displaySymbol || sym;
    const condTxt = ALERT_COND_LABELS[condition] || '穿过';
    const message = document.getElementById('alertMessageInput')?.value.trim() || `${dispSym} ${condTxt} ${price}`;
    const latestClose = this.chart.candles[this.chart.candles.length - 1]?.close ?? price;

    this.alerts.unshift({
      id: `al_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      symbol: sym,
      displaySymbol: dispSym,
      condition,
      price,
      trigger,
      expiresAt: Number.isFinite(expiresAt) ? expiresAt : Date.now() + 30 * 86400000,
      message,
      strongPopup,
      soundEnabled,
      lastPrice: latestClose,
      createdAt: Date.now()
    });
    this._saveAlerts();
    this._syncAlertBadge();
    this._renderAlertsDrawer();
    this._closeAlertModal();
    this._openRightDrawer('alerts');
    this._showAlertToast(`已创建警报：${dispSym} ${condTxt} ${price}`);
  },

  _renderAlertsDrawer() {
    const listEl = this.el.drawerAlertsList;
    const countEl = this.el.drawerAlertActiveCount;
    if (countEl) countEl.textContent = String(this.alerts.length);
    if (listEl) {
      if (!this.alerts.length) {
        listEl.innerHTML = '<div class="drawer-wl-empty">暂无运行中的价格警报。<br/>点击右上角「+ 创建警报」或在 K 线图上右键快速添加。</div>';
      } else {
        listEl.innerHTML = this.alerts.map((al) => {
          const disp = al.displaySymbol || al.symbol;
          const av = getSymbolAvatarMeta(disp);
          const condTxt = ALERT_COND_LABELS[al.condition] || al.condition;
          const expTxt = al.expiresAt ? formatChineseNoteTime(al.expiresAt) : '长期有效';
          return `
            <div class="alert-card-item" data-alert-id="${escapeHtml(al.id)}">
              <div class="alert-card-top">
                <div class="alert-card-sym">
                  <span class="tv-wl-avatar" style="background:${av.bg}">${escapeHtml(av.text)}</span>
                  <strong class="alert-card-ticker">${escapeHtml(disp)}</strong>
                  <span class="alert-card-cond-tag">${escapeHtml(condTxt)} ${escapeHtml(String(al.price))}</span>
                </div>
                <div class="alert-card-actions">
                  <button type="button" class="alert-test-btn" data-test-alert="${escapeHtml(al.id)}" title="测试强弹窗提醒">测试</button>
                  <button type="button" class="alert-del-btn" data-del-alert="${escapeHtml(al.id)}" title="删除警报">✕</button>
                </div>
              </div>
              <div class="alert-card-msg">${escapeHtml(al.message || '')}</div>
              <div class="alert-card-meta">
                <span>${al.trigger === 'once' ? '仅触发一次' : '每次触发'}</span>
                <span>到期 ${escapeHtml(expTxt)}</span>
              </div>
            </div>
          `;
        }).join('');

        listEl.querySelectorAll('[data-del-alert]').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const id = btn.dataset.delAlert;
            this.alerts = this.alerts.filter((x) => x.id !== id);
            this._saveAlerts();
            this._syncAlertBadge();
            this._renderAlertsDrawer();
          });
        });

        listEl.querySelectorAll('[data-test-alert]').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const al = this.alerts.find((x) => x.id === btn.dataset.testAlert);
            if (al) this._triggerStrongAlert(al, al.price, { isTest: true });
          });
        });

        listEl.querySelectorAll('.alert-card-item').forEach((card) => {
          card.addEventListener('click', (e) => {
            if (e.target.closest('button')) return;
            const al = this.alerts.find((x) => x.id === card.dataset.alertId);
            if (al?.symbol) this.loadSymbol(al.symbol, this.currentInterval);
          });
        });
      }
    }

    const logSec = this.el.triggeredAlertsSection;
    const logList = this.el.triggeredAlertsList;
    if (logSec && logList) {
      if (!this.alertLogs.length) {
        logSec.hidden = true;
      } else {
        logSec.hidden = false;
        logList.innerHTML = this.alertLogs.slice(0, 10).map((lg) => `
          <div class="alert-log-row">
            <div class="alert-log-main">
              <strong>${escapeHtml(lg.displaySymbol || lg.symbol)}</strong>
              <span>${escapeHtml(lg.message || '')}</span>
            </div>
            <div class="alert-log-time">${escapeHtml(formatChineseNoteTime(lg.triggeredAt))}</div>
          </div>
        `).join('');
      }
    }
  },

  _syncAlertBadge() {
    const badge = document.getElementById('alertCountBadge');
    if (!badge) return;
    badge.hidden = this.alerts.length === 0;
    badge.textContent = String(this.alerts.length);
  },

  _playAlertChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const notes = [880, 1174.66, 1318.51];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + i * 0.12);
        gain.gain.setValueAtTime(0.001, now + i * 0.12);
        gain.gain.exponentialRampToValueAtTime(0.16, now + i * 0.12 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.12 + 0.34);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + i * 0.12);
        osc.stop(now + i * 0.12 + 0.36);
      });
      setTimeout(() => { try { ctx.close(); } catch { /* ignore */ } }, 1200);
    } catch { /* ignore audio autoplay block */ }
  },

  _triggerStrongAlert(al, triggeredPrice, { isTest = false } = {}) {
    const dispSym = al.displaySymbol || al.symbol;
    const condTxt = ALERT_COND_LABELS[al.condition] || al.condition;
    const prec = getPrecision(triggeredPrice);
    const nowTs = Date.now();

    if (!isTest) {
      this.alertLogs.unshift({
        id: `log_${nowTs}`,
        symbol: al.symbol,
        displaySymbol: dispSym,
        message: al.message,
        triggeredPrice,
        triggeredAt: nowTs
      });
      this._saveAlertLogs();
    }

    if (al.soundEnabled !== false) {
      this._playAlertChime();
    }

    if (al.strongPopup !== false) {
      this._strongAlertSymbol = al.symbol;
      const modal = document.getElementById('alertStrongModal');
      const titleEl = document.getElementById('strongAlertTitle');
      const priceEl = document.getElementById('strongAlertPrice');
      const condEl = document.getElementById('strongAlertCond');
      const msgEl = document.getElementById('strongAlertMessage');
      const timeEl = document.getElementById('strongAlertTime');
      const jumpBtn = document.getElementById('btnStrongAlertJump');

      if (titleEl) titleEl.textContent = `${dispSym}${isTest ? '（测试预览）' : ''}`;
      if (priceEl) priceEl.textContent = formatPrice(triggeredPrice, prec);
      if (condEl) condEl.textContent = `${condTxt} ${al.price}`;
      if (msgEl) msgEl.textContent = al.message || `${dispSym} ${condTxt} ${al.price}`;
      if (timeEl) timeEl.textContent = `触发时间：${formatChineseNoteTime(nowTs)}`;
      if (jumpBtn) jumpBtn.hidden = al.symbol === this.currentSymbol;
      modal?.classList.add('open');
    } else {
      this._showAlertToast(`🔔 价格警报触发：${al.message}`);
    }
  },

  _checkPriceAlerts(candle) {
    if (!candle || !this.alerts.length) return;
    const sym = this.currentInstrument?.symbol || this.currentSymbol;
    const now = Date.now();
    const remaining = [];
    let changed = false;
    for (const al of this.alerts) {
      if (al.expiresAt && now > al.expiresAt) {
        changed = true;
        continue;
      }
      if (al.symbol !== sym) {
        remaining.push(al);
        continue;
      }
      const prev = al.lastPrice ?? candle.close;
      const cur = candle.close;
      let hit = false;
      if (al.condition === 'crossing_up') hit = prev < al.price && cur >= al.price;
      else if (al.condition === 'crossing_down') hit = prev > al.price && cur <= al.price;
      else if (al.condition === 'greater') hit = cur > al.price && prev <= al.price;
      else if (al.condition === 'less') hit = cur < al.price && prev >= al.price;
      else hit = (prev < al.price && cur >= al.price) || (prev > al.price && cur <= al.price);
      al.lastPrice = cur;
      if (hit) {
        changed = true;
        this._triggerStrongAlert(al, cur);
        if (al.trigger === 'once') continue;
      }
      remaining.push(al);
    }
    if (changed) {
      this.alerts = remaining;
      this._saveAlerts();
      this._syncAlertBadge();
      this._renderAlertsDrawer();
    }
  },

  _showAlertToast(text) {
    const wrap = document.getElementById('alertToastContainer');
    if (!wrap) return;
    const toast = document.createElement('div');
    toast.className = 'alert-toast';
    toast.textContent = String(text);
    wrap.appendChild(toast);
    setTimeout(() => toast.remove(), 4200);
  }
};
