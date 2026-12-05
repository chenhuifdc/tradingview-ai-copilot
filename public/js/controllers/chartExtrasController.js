/**
 * Chart Extras Controller methods for ChartCopilotApp.
 * Handles bottom range bar, live timezone clock, chart context menu + AI layers submenu,
 * alert modal wiring, and instrument info card updates.
 */

import { formatPrice, formatVolume, getPrecision } from '../indicators.js';
import { getLangPack } from '../i18n.js';
import { safeStorageSet } from '../clientUtils.js';
import { getCurrencyPrefix, ALERT_COND_LABELS } from './formatHelpers.js';

export const chartExtrasControllerMethods = {
  _initTradingViewExtras() {
    // 1. Bottom-left K-line range selector
    document.querySelectorAll('[data-chart-range]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('[data-chart-range]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.chart.setVisibleRangePreset(btn.dataset.chartRange);
      });
    });

    // 2. Bottom-right live chart clock & expanded global timezone selector
    const clockEl = document.getElementById('chartClockDisplay');
    const tzSelect = document.getElementById('chartTzSelect');
    const updateClock = () => {
      if (!clockEl) return;
      try {
        const nowStr = new Intl.DateTimeFormat('en-GB', {
          timeZone: this.displayTimezone,
          hour12: false,
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit'
        }).format(new Date());
        clockEl.textContent = nowStr;
      } catch {
        clockEl.textContent = new Date().toISOString().slice(11, 19);
      }
    };
    if (tzSelect) {
      if ([...tzSelect.options].some((opt) => opt.value === this.displayTimezone)) {
        tzSelect.value = this.displayTimezone;
      } else {
        this.displayTimezone = tzSelect.value;
      }
      if (this.chart?.setTimezone) this.chart.setTimezone(this.displayTimezone);
      tzSelect.addEventListener('change', () => {
        this.displayTimezone = tzSelect.value;
        safeStorageSet('chartcopilot_tz_v1', this.displayTimezone);
        if (this.chart?.setTimezone) {
          this.chart.setTimezone(this.displayTimezone);
        }
        updateClock();
      });
    }
    updateClock();
    this._clockTimer = setInterval(updateClock, 1000);

    // 3. Right-click Context Menu on Chart Stage
    const stageEl = document.querySelector('.chart-stage');
    const ctxMenu = document.getElementById('chartContextMenu');
    const ctxPriceLabel = document.getElementById('ctxPriceLabel');
    const ctxToggleWatchlist = document.getElementById('ctxToggleWatchlist');
    const ctxAiWrap = document.getElementById('ctxAiLayersWrap');
    const ctxAiTrigger = document.getElementById('ctxAiLayersTrigger');
    const ctxAiSubmenu = document.getElementById('ctxAiLayersSubmenu');

    const closeCtxSubmenu = () => {
      ctxAiWrap?.classList.remove('open');
      ctxAiTrigger?.setAttribute('aria-expanded', 'false');
    };

    const openCtxSubmenu = () => {
      if (!ctxAiWrap || !ctxAiSubmenu) return;
      this._syncChartLayerBarUI();
      ctxAiWrap.classList.add('open');
      ctxAiTrigger?.setAttribute('aria-expanded', 'true');

      ctxAiSubmenu.classList.remove('flip-left', 'align-bottom');
      const menuRect = ctxMenu?.getBoundingClientRect();
      const subWidth = ctxAiSubmenu.offsetWidth || 242;
      const subHeight = ctxAiSubmenu.offsetHeight || 340;
      if (menuRect && menuRect.right + subWidth + 12 > window.innerWidth) {
        ctxAiSubmenu.classList.add('flip-left');
      }
      const wrapRect = ctxAiWrap.getBoundingClientRect();
      if (wrapRect.top + subHeight + 12 > window.innerHeight) {
        ctxAiSubmenu.classList.add('align-bottom');
      }
    };

    stageEl?.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (!ctxMenu) return;
      closeCtxSubmenu();
      const rect = this.el.chartContainer?.getBoundingClientRect() || stageEl.getBoundingClientRect();
      const relY = e.clientY - rect.top;
      const price = this.chart.getPriceAtY(relY);
      this._lastContextPrice = price;
      const prefix = getCurrencyPrefix(this.currentInstrument?.currency, this.currentInstrument?.market);
      if (ctxPriceLabel) {
        ctxPriceLabel.textContent = price !== null ? `${prefix}${formatPrice(price, this.chart.precision)}` : '当前价格';
      }

      if (ctxToggleWatchlist) {
        const sym = this.currentInstrument?.symbol || this.currentSymbol;
        const dispSym = this.currentInstrument?.displaySymbol || sym;
        const inWl = this._isInWatchlist(sym);
        const U = getLangPack(this.chartLang).ui;
        ctxToggleWatchlist.textContent = inWl
          ? `${U.ctxRemoveWatchlist || '★ 取消加入自选'} (${dispSym})`
          : `${U.ctxAddWatchlist || '☆ 加入自选'} (${dispSym})`;
        ctxToggleWatchlist.classList.toggle('is-active-wl', inWl);
      }

      document.querySelectorAll('[data-candle-scheme]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.candleScheme === this.colorScheme);
      });
      this._syncChartLayerBarUI();

      ctxMenu.style.left = `${Math.min(window.innerWidth - 245, e.clientX)}px`;
      ctxMenu.style.top = `${Math.min(window.innerHeight - 330, e.clientY)}px`;
      ctxMenu.hidden = false;
    });

    let submenuCloseTimer = null;
    ctxAiWrap?.addEventListener('mouseenter', () => {
      clearTimeout(submenuCloseTimer);
      openCtxSubmenu();
    });
    ctxAiWrap?.addEventListener('mouseleave', () => {
      submenuCloseTimer = setTimeout(() => closeCtxSubmenu(), 120);
    });
    ctxAiTrigger?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (ctxAiWrap?.classList.contains('open')) {
        closeCtxSubmenu();
      } else {
        openCtxSubmenu();
      }
    });
    ctxAiSubmenu?.addEventListener('click', (e) => {
      e.stopPropagation();
    });

    document.querySelectorAll('[data-ctx-layer]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const key = cb.dataset.ctxLayer;
        if (!key || !(key in this._chartLayerPrefs)) return;
        this._chartLayerPrefs[key] = Boolean(cb.checked);
        this._saveChartLayerPrefs();
        this._syncChartLayerBarUI();
      });
    });

    document.querySelectorAll('[data-zz-sensitivity]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sens = btn.dataset.zzSensitivity;
        if (sens !== 'loose' && sens !== 'standard' && sens !== 'fine') return;
        this._zigzagSensitivity = sens;
        this._saveZigZagSensitivity();
        this.chart?.recomputeZigZag(sens);
        if (this.chart?.aiAnnotations) {
          this._persistCurrentAiAnnotations(this.chart.aiAnnotations);
        }
        this._syncChartLayerBarUI();
      });
    });

    document.getElementById('btnCtxLayersAll')?.addEventListener('click', () => {
      Object.keys(this._chartLayerPrefs).forEach((k) => {
        this._chartLayerPrefs[k] = true;
      });
      this._saveChartLayerPrefs();
      this._syncChartLayerBarUI();
    });

    document.getElementById('btnCtxLayersZigzagOnly')?.addEventListener('click', () => {
      Object.keys(this._chartLayerPrefs).forEach((k) => {
        this._chartLayerPrefs[k] = k === 'zigzag';
      });
      this._saveChartLayerPrefs();
      this._syncChartLayerBarUI();
    });

    document.addEventListener('click', (e) => {
      if (ctxMenu && !ctxMenu.hidden && !ctxMenu.contains(e.target)) {
        closeCtxSubmenu();
        ctxMenu.hidden = true;
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && ctxMenu && !ctxMenu.hidden) {
        closeCtxSubmenu();
        ctxMenu.hidden = true;
      }
    });

    ctxToggleWatchlist?.addEventListener('click', () => {
      closeCtxSubmenu();
      if (ctxMenu) ctxMenu.hidden = true;
      const inst = this.currentInstrument || {
        symbol: this.currentSymbol,
        displaySymbol: this.currentSymbol,
        name: this.currentSymbol,
        exchange: ''
      };
      this._toggleWatchlistSymbol(inst);
    });

    document.querySelectorAll('[data-candle-scheme]').forEach((btn) => {
      btn.addEventListener('click', () => {
        closeCtxSubmenu();
        if (ctxMenu) ctxMenu.hidden = true;
        this._applyColorScheme(btn.dataset.candleScheme);
      });
    });

    document.getElementById('ctxCreateAlert')?.addEventListener('click', () => {
      closeCtxSubmenu();
      if (ctxMenu) ctxMenu.hidden = true;
      this._openAlertModal(this._lastContextPrice);
    });
    document.getElementById('ctxResetChart')?.addEventListener('click', () => {
      closeCtxSubmenu();
      if (ctxMenu) ctxMenu.hidden = true;
      this.chart.resetChartView();
    });
    document.getElementById('ctxClearAi')?.addEventListener('click', () => {
      closeCtxSubmenu();
      if (ctxMenu) ctxMenu.hidden = true;
      this._clearCurrentAiAnnotations();
    });

    // 4. Price Alert Creation Modal & Strong Alert Trigger Modal
    const alertModal = document.getElementById('alertModal');
    alertModal?.addEventListener('click', (e) => {
      if (e.target === alertModal) this._closeAlertModal();
    });
    document.getElementById('btnCloseAlertModal')?.addEventListener('click', () => this._closeAlertModal());
    document.getElementById('btnCancelAlert')?.addEventListener('click', () => this._closeAlertModal());
    document.getElementById('btnSubmitAlert')?.addEventListener('click', () => this._createPriceAlert());

    const condSel = document.getElementById('alertConditionSelect');
    const priceIn = document.getElementById('alertPriceInput');
    const msgIn = document.getElementById('alertMessageInput');
    const autoUpdateAlertMsg = () => {
      if (this._alertMessageDirty || !msgIn) return;
      const sym = this.currentInstrument?.displaySymbol || this.currentSymbol;
      const condTxt = ALERT_COND_LABELS[condSel?.value] || '穿过';
      msgIn.value = `${sym} ${condTxt} ${priceIn?.value || ''}`.trim();
    };
    condSel?.addEventListener('change', autoUpdateAlertMsg);
    priceIn?.addEventListener('input', autoUpdateAlertMsg);
    msgIn?.addEventListener('input', () => { this._alertMessageDirty = true; });

    const strongModal = document.getElementById('alertStrongModal');
    document.getElementById('btnStrongAlertAck')?.addEventListener('click', () => {
      strongModal?.classList.remove('open');
    });
    document.getElementById('btnStrongAlertJump')?.addEventListener('click', () => {
      strongModal?.classList.remove('open');
      if (this._strongAlertSymbol && this._strongAlertSymbol !== this.currentSymbol) {
        this.loadSymbol(this._strongAlertSymbol, this.currentInterval);
      }
    });

    this._syncAlertBadge();
    this._renderAlertsDrawer();
  },

  _updateInstrumentInfoCard(candle, prevClose) {
    const symEl = document.getElementById('infoSymbol');
    const exEl = document.getElementById('infoExchangeBadge');
    const nameEl = document.getElementById('infoName');
    const priceEl = document.getElementById('infoPrice');
    const chgEl = document.getElementById('infoChange');
    const metaEl = document.getElementById('infoMetaLine');

    const inst = this.currentInstrument || { symbol: this.currentSymbol };
    const sym = inst.symbol || this.currentSymbol;

    if (symEl) symEl.textContent = inst.displaySymbol || sym;
    if (exEl) exEl.textContent = this.lastFeedMeta?.exchange || inst.exchange || (inst.market === 'in' ? 'NSE' : 'LIVE');
    if (nameEl) nameEl.textContent = inst.name || inst.enName || '';

    if (candle && priceEl && chgEl && metaEl) {
      const prec = getPrecision(candle.close);
      const prefix = getCurrencyPrefix(inst.currency, inst.market);
      const base = prevClose ?? candle.open;
      const diff = candle.close - base;
      const pct = base ? (diff / base) * 100 : 0;
      priceEl.textContent = `${prefix}${formatPrice(candle.close, prec)}`;
      chgEl.className = `inst-info-chg ${diff >= 0 ? 'up' : 'down'}`;
      chgEl.textContent = `${diff >= 0 ? '+' : ''}${formatPrice(diff, prec)} (${diff >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
      metaEl.textContent = `O ${formatPrice(candle.open, prec)} · H ${formatPrice(candle.high, prec)} · L ${formatPrice(candle.low, prec)} · V ${formatVolume(candle.volume)}`;
    }
  }
};
