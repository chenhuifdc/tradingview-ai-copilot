/**
 * Watchlist Controller methods for ChartCopilotApp.
 * Handles watchlist CRUD, live quote refresh, drag-and-drop sorting, and per-stock note panel.
 */

import { formatPrice, getPrecision } from '../indicators.js';
import { escapeHtml } from '../sanitize.js';
import { safeStorageGetJson, safeStorageSetJson } from '../clientUtils.js';
import { formatChineseNoteTime, getSymbolAvatarMeta } from './formatHelpers.js';

const WATCHLIST_STORAGE_KEY = 'chartcopilot_watchlist_v1';

export const watchlistControllerMethods = {
  _loadWatchlist() {
    const parsed = safeStorageGetJson(WATCHLIST_STORAGE_KEY, []);
    return Array.isArray(parsed) ? parsed : [];
  },

  _saveWatchlist() {
    safeStorageSetJson(WATCHLIST_STORAGE_KEY, this.watchlist);
  },

  _isInWatchlist(symbol) {
    const target = String(symbol || '').trim().toUpperCase();
    if (!target) return false;
    return this.watchlist.some((w) => String(w.symbol || '').toUpperCase() === target);
  },

  _addToWatchlist(inst, { silent = false } = {}) {
    const rawSym = String(inst?.symbol || '').trim();
    if (!rawSym) return false;
    const normUpper = rawSym.toUpperCase();
    const existing = this.watchlist.find((w) => String(w.symbol || '').toUpperCase() === normUpper);
    if (existing) {
      if (!silent) {
        this._showAlertToast(`${existing.displaySymbol || existing.symbol} 已在自选列表中`);
      }
      this._renderDrawerWatchlist();
      return false;
    }

    const entry = {
      symbol: rawSym,
      displaySymbol: inst.displaySymbol || rawSym,
      name: inst.name || inst.enName || rawSym,
      exchange: inst.exchange || '',
      market: inst.market || '',
      currency: inst.currency || ''
    };
    this.watchlist.unshift(entry);
    this._saveWatchlist();
    this._renderDrawerWatchlist();
    this._fetchSingleWatchlistQuote(entry.symbol);
    if (!silent) {
      this._showAlertToast(`★ 已加入自选：${entry.displaySymbol}`);
    }
    return true;
  },

  _removeFromWatchlist(symbol, { silent = false } = {}) {
    const target = String(symbol || '').trim().toUpperCase();
    const idx = this.watchlist.findIndex((w) => String(w.symbol || '').toUpperCase() === target);
    if (idx < 0) return false;
    const [removed] = this.watchlist.splice(idx, 1);
    this._saveWatchlist();
    this._renderDrawerWatchlist();
    if (!silent) {
      this._showAlertToast(`已移出自选：${removed.displaySymbol || removed.symbol}`);
    }
    return true;
  },

  _toggleWatchlistSymbol(inst) {
    const sym = inst?.symbol;
    if (!sym) return false;
    if (this._isInWatchlist(sym)) {
      this._removeFromWatchlist(sym);
      return false;
    }
    this._addToWatchlist(inst);
    return true;
  },

  async _handleQuickAddWatchlist(e) {
    e?.preventDefault();
    const raw = (this.el.wlQuickAddInput?.value || '').trim();
    if (!raw) return;

    const btn = document.getElementById('btnWlQuickAdd');
    if (btn) btn.disabled = true;

    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(raw)}&market=all`);
      const data = await res.json();
      const first = Array.isArray(data?.results) && data.results.length ? data.results[0] : null;
      const upper = raw.toUpperCase();
      const exact = (data?.results || []).find(
        (r) =>
          String(r.symbol || '').toUpperCase() === upper ||
          String(r.displaySymbol || '').toUpperCase() === upper
      );
      const picked = exact || first || { symbol: upper, displaySymbol: upper, name: upper, exchange: '' };
      this._addToWatchlist(picked);
      if (this.el.wlQuickAddInput) this.el.wlQuickAddInput.value = '';
    } catch {
      const upper = raw.toUpperCase();
      this._addToWatchlist({ symbol: upper, displaySymbol: upper, name: upper, exchange: '' });
      if (this.el.wlQuickAddInput) this.el.wlQuickAddInput.value = '';
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  _syncWatchlistQuoteFromCandle(symbol, candle, prevClose) {
    if (!symbol || !candle) return;
    const key = String(symbol).toUpperCase();
    const base = prevClose ?? candle.open;
    const diff = candle.close - base;
    const pct = base ? (diff / base) * 100 : 0;
    this.watchlistQuotes.set(key, {
      price: candle.close,
      diff,
      pct,
      currency: this.currentInstrument?.currency || '',
      market: this.currentInstrument?.market || ''
    });

    if (this.el.watchlistPane && this.el.watchlistPane.style.display !== 'none') {
      this._updateWatchlistRowQuoteDom(key);
    }
  },

  async _fetchSingleWatchlistQuote(symbol) {
    if (!symbol) return;
    try {
      const res = await fetch(`/api/quote?symbol=${encodeURIComponent(symbol)}&interval=1d`);
      if (!res.ok) return;
      const tick = await res.json();
      if (!tick?.candle) return;
      const key = String(symbol).toUpperCase();
      const base = tick.prevClose ?? tick.candle.open;
      const diff = tick.candle.close - base;
      const pct = base ? (diff / base) * 100 : 0;
      this.watchlistQuotes.set(key, {
        price: tick.candle.close,
        diff,
        pct,
        currency: '',
        market: ''
      });
      this._updateWatchlistRowQuoteDom(key);
    } catch { /* ignore */ }
  },

  async _refreshWatchlistQuotes() {
    if (!this.watchlist.length) return;
    const batch = this.watchlist.slice(0, 12);
    await Promise.allSettled(batch.map((item) => this._fetchSingleWatchlistQuote(item.symbol)));
  },

  _updateWatchlistRowQuoteDom(symbolUpper) {
    const listEl = this.el.drawerWatchlistList;
    if (!listEl) return;
    const q = this.watchlistQuotes.get(symbolUpper);
    if (!q) return;
    listEl.querySelectorAll('[data-wl-symbol]').forEach((row) => {
      if (String(row.dataset.wlSymbol || '').toUpperCase() !== symbolUpper) return;
      const priceEl = row.querySelector('.tv-wl-price');
      const diffEl = row.querySelector('.tv-wl-diff');
      const pctEl = row.querySelector('.tv-wl-pct');
      const prec = getPrecision(q.price);
      const cls = q.diff >= 0 ? 'up' : 'down';
      if (priceEl) priceEl.textContent = formatPrice(q.price, prec);
      if (diffEl) {
        diffEl.textContent = `${q.diff >= 0 ? '+' : ''}${formatPrice(q.diff, prec)}`;
        diffEl.className = `tv-wl-diff ${cls}`;
      }
      if (pctEl) {
        pctEl.textContent = `${q.pct >= 0 ? '+' : ''}${q.pct.toFixed(2)}%`;
        pctEl.className = `tv-wl-pct ${cls}`;
      }
    });
  },

  _saveWatchlistNote(symbol, noteText) {
    const target = String(symbol || '').trim().toUpperCase();
    const item = this.watchlist.find((w) => String(w.symbol || '').toUpperCase() === target);
    if (!item) return;
    const clean = String(noteText || '').trim();
    item.note = clean;
    item.noteUpdatedAt = clean ? Date.now() : null;
    this._saveWatchlist();
    this._isEditingNote = false;
    if (!clean) {
      this._selectedNoteSymbol = null;
    } else {
      this._selectedNoteSymbol = target;
    }
    this._renderDrawerWatchlist();
    this._showAlertToast(clean ? `已保存 ${item.displaySymbol || item.symbol} 笔记` : `已清除 ${item.displaySymbol || item.symbol} 笔记`);
  },

  _reorderWatchlist(fromSymUpper, toSymUpper, insertAfter = false) {
    if (!fromSymUpper || !toSymUpper || fromSymUpper === toSymUpper) return;
    const fromIdx = this.watchlist.findIndex((w) => String(w.symbol || '').toUpperCase() === fromSymUpper);
    let toIdx = this.watchlist.findIndex((w) => String(w.symbol || '').toUpperCase() === toSymUpper);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = this.watchlist.splice(fromIdx, 1);
    if (fromIdx < toIdx) toIdx -= 1;
    const targetIdx = insertAfter ? toIdx + 1 : toIdx;
    this.watchlist.splice(targetIdx, 0, moved);
    this._saveWatchlist();
    this._renderDrawerWatchlist();
  },

  _renderWatchlistNotePanel() {
    const panel = this.el.watchlistNotePanel;
    if (!panel) return;
    const targetSym = this._selectedNoteSymbol;
    const item = targetSym
      ? this.watchlist.find((w) => String(w.symbol || '').toUpperCase() === targetSym)
      : null;

    if (!item) {
      panel.hidden = true;
      return;
    }

    panel.hidden = false;
    const dispSym = String(item.displaySymbol || item.symbol || '');
    const av = getSymbolAvatarMeta(dispSym);
    if (this.el.wlNotePanelAvatar) {
      this.el.wlNotePanelAvatar.textContent = av.text;
      this.el.wlNotePanelAvatar.style.background = av.bg;
    }
    if (this.el.wlNotePanelTitle) {
      this.el.wlNotePanelTitle.textContent = `${dispSym}笔记`;
    }

    const noteStr = String(item.note || '').trim();
    if (this.el.btnEditWlNote) {
      this.el.btnEditWlNote.classList.toggle('is-editing', Boolean(this._isEditingNote));
      this.el.btnEditWlNote.setAttribute('aria-pressed', this._isEditingNote ? 'true' : 'false');
      this.el.btnEditWlNote.title = this._isEditingNote ? '取消编辑' : '编辑笔记';
    }
    if (this._isEditingNote) {
      if (this.el.wlNoteViewBox) this.el.wlNoteViewBox.hidden = true;
      if (this.el.wlNoteEditBox) this.el.wlNoteEditBox.hidden = false;
      const val = item.note || '';
      if (this.el.wlNoteTextarea) {
        this.el.wlNoteTextarea.value = val;
      }
      if (this.el.wlNoteCharCount) {
        this.el.wlNoteCharCount.textContent = `${val.length}/500`;
      }
      if (this.el.btnClearWlNote) {
        this.el.btnClearWlNote.hidden = !noteStr;
      }
    } else {
      if (this.el.wlNoteEditBox) this.el.wlNoteEditBox.hidden = true;
      if (this.el.wlNoteViewBox) this.el.wlNoteViewBox.hidden = false;
      if (this.el.wlNoteViewText) {
        this.el.wlNoteViewText.textContent = noteStr || '暂无笔记，点击编辑开始记录...';
        this.el.wlNoteViewText.classList.toggle('is-empty', !noteStr);
      }
      if (this.el.wlNoteViewTime) {
        this.el.wlNoteViewTime.textContent = noteStr && item.noteUpdatedAt
          ? formatChineseNoteTime(item.noteUpdatedAt)
          : '';
      }
    }
  },

  _renderDrawerWatchlist() {
    const listEl = document.getElementById('drawerWatchlistList');
    if (!listEl) return;
    if (!this.watchlist.length) {
      listEl.innerHTML = '<div class="drawer-wl-empty">暂无自选标的。可点击上方「+ 添加代码」、在输入框直接输入代码，或在 K 线图上右键选择「加入自选」。</div>';
      this._selectedNoteSymbol = null;
      this._isEditingNote = false;
      this._renderWatchlistNotePanel();
      return;
    }

    const currentSym = String(this.currentInstrument?.symbol || this.currentSymbol || '').toUpperCase();
    if (!this._selectedNoteSymbol) {
      const curWl = this.watchlist.find((w) => String(w.symbol || '').toUpperCase() === currentSym);
      if (curWl && curWl.note && String(curWl.note).trim()) {
        this._selectedNoteSymbol = currentSym;
      }
    } else if (!this.watchlist.some((w) => String(w.symbol || '').toUpperCase() === this._selectedNoteSymbol)) {
      this._selectedNoteSymbol = null;
      this._isEditingNote = false;
    }

    const pencilSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="13" height="13"><path d="M12 20h9"></path><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>';
    const trashSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" width="14" height="14"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6M14 11v6"></path></svg>';

    listEl.innerHTML = this.watchlist.map((item) => {
      const symUpper = String(item.symbol || '').toUpperCase();
      const dispSym = String(item.displaySymbol || item.symbol || '');
      const isActive = symUpper === currentSym;
      const isNoteSelected = this._selectedNoteSymbol === symUpper;
      const hasNote = Boolean(item.note && String(item.note).trim());
      const q = this.watchlistQuotes.get(symUpper);
      const prec = q ? getPrecision(q.price) : 2;
      const priceText = q ? formatPrice(q.price, prec) : '--';
      const diffText = q ? `${q.diff >= 0 ? '+' : ''}${formatPrice(q.diff, prec)}` : '--';
      const pctText = q ? `${q.pct >= 0 ? '+' : ''}${q.pct.toFixed(2)}%` : '--';
      const chgCls = q ? (q.diff >= 0 ? 'up' : 'down') : '';
      const av = getSymbolAvatarMeta(dispSym);

      return `
        <div class="tv-wl-entry ${isActive ? 'active' : ''} ${isNoteSelected ? 'note-focused' : ''}" draggable="true" data-wl-symbol="${escapeHtml(item.symbol)}">
          <div class="tv-wl-row">
            <div class="tv-wl-sym-cell">
              <span class="tv-wl-drag-grip" title="按住上下拖动排序">⋮⋮</span>
              <span class="tv-wl-avatar" style="background:${av.bg}">${escapeHtml(av.text)}</span>
              <span class="tv-wl-ticker" title="${escapeHtml(item.name || dispSym)}">${escapeHtml(dispSym)}</span>
              <button
                type="button"
                class="tv-wl-note-btn ${hasNote ? 'has-note' : ''} ${isNoteSelected ? 'editing' : ''}"
                data-note-wl="${escapeHtml(item.symbol)}"
                title="${hasNote ? '查看/编辑笔记' : '添加自选笔记'}"
              >${pencilSvg}</button>
            </div>
            <span class="tv-wl-price">${escapeHtml(priceText)}</span>
            <span class="tv-wl-diff ${chgCls}">${escapeHtml(diffText)}</span>
            <div class="tv-wl-pct-cell">
              <span class="tv-wl-pct ${chgCls}">${escapeHtml(pctText)}</span>
              <button type="button" class="tv-wl-del-btn" data-remove-wl="${escapeHtml(item.symbol)}" title="移出自选">${trashSvg}</button>
            </div>
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('[data-wl-symbol]').forEach((entry) => {
      const sym = entry.dataset.wlSymbol;
      const symUpper = String(sym || '').toUpperCase();

      entry.addEventListener('click', (e) => {
        if (e.target.closest('[data-remove-wl]') || e.target.closest('[data-note-wl]')) return;
        const found = this.watchlist.find((w) => String(w.symbol || '').toUpperCase() === symUpper);
        this._isEditingNote = false;
        this._selectedNoteSymbol =
          found && found.note && String(found.note).trim()
            ? symUpper
            : null;
        this._renderWatchlistNotePanel();
        this.loadSymbol(sym, this.currentInterval, found || null);
      });

      entry.addEventListener('dragstart', (e) => {
        this._dragSourceSymbol = symUpper;
        entry.classList.add('is-dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', symUpper);
        }
      });

      entry.addEventListener('dragover', (e) => {
        if (!this._dragSourceSymbol || this._dragSourceSymbol === symUpper) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        const rect = entry.getBoundingClientRect();
        const isAfter = e.clientY - rect.top > rect.height / 2;
        entry.classList.toggle('drag-over-top', !isAfter);
        entry.classList.toggle('drag-over-bottom', isAfter);
      });

      entry.addEventListener('dragleave', () => {
        entry.classList.remove('drag-over-top', 'drag-over-bottom');
      });

      entry.addEventListener('drop', (e) => {
        e.preventDefault();
        const rect = entry.getBoundingClientRect();
        const isAfter = e.clientY - rect.top > rect.height / 2;
        entry.classList.remove('drag-over-top', 'drag-over-bottom');
        if (this._dragSourceSymbol && this._dragSourceSymbol !== symUpper) {
          this._reorderWatchlist(this._dragSourceSymbol, symUpper, isAfter);
        }
        this._dragSourceSymbol = null;
      });

      entry.addEventListener('dragend', () => {
        this._dragSourceSymbol = null;
        listEl.querySelectorAll('.tv-wl-entry').forEach((el) => {
          el.classList.remove('is-dragging', 'drag-over-top', 'drag-over-bottom');
        });
      });
    });

    listEl.querySelectorAll('[data-note-wl]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const symUpper = String(btn.dataset.noteWl || '').toUpperCase();
        const item = this.watchlist.find((w) => String(w.symbol || '').toUpperCase() === symUpper);
        const hasNote = Boolean(item?.note && String(item.note).trim());
        const isSwitchingStock = this._selectedNoteSymbol !== symUpper;
        this._selectedNoteSymbol = symUpper;
        this._isEditingNote = isSwitchingStock ? !hasNote : !this._isEditingNote;
        this._renderDrawerWatchlist();
        if (this._isEditingNote && this.el.wlNoteTextarea) {
          this.el.wlNoteTextarea.focus();
          this.el.wlNoteTextarea.setSelectionRange(this.el.wlNoteTextarea.value.length, this.el.wlNoteTextarea.value.length);
        }
      });
    });

    listEl.querySelectorAll('[data-remove-wl]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const rmUpper = String(btn.dataset.removeWl || '').toUpperCase();
        if (this._selectedNoteSymbol === rmUpper) {
          this._selectedNoteSymbol = null;
          this._isEditingNote = false;
        }
        this._removeFromWatchlist(btn.dataset.removeWl);
      });
    });

    this._renderWatchlistNotePanel();
  }
};
