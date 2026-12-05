/**
 * Symbol Search Modal Controller (Global Stocks, India NSE/BSE, Korea KRX, Crypto, Forex)
 * Supports both 'chart' mode (load symbol onto chart) and 'watchlist' mode (add symbol to watchlist),
 * plus an inline ☆ / ★ watchlist toggle button on every search result row.
 * Strictly uses textContent for all dynamic symbol/name rendering (XSS-safe).
 */

import { escapeHtml } from './sanitize.js';

export class SymbolSearchModal {
  constructor(modalEl, { onSelect, onToggleWatchlist, isInWatchlist } = {}) {
    this.modal = modalEl;
    this.titleEl = modalEl.querySelector('#symbolSearchTitle');
    this.input = modalEl.querySelector('#symbolSearchInput');
    this.closeBtn = modalEl.querySelector('#symbolSearchClose');
    this.resultsEl = modalEl.querySelector('#symbolSearchResults');
    this.statusEl = modalEl.querySelector('#symbolSearchStatus');
    this.tabs = modalEl.querySelectorAll('[data-market-tab]');
    this.onSelect = onSelect || (() => {});
    this.onToggleWatchlist = onToggleWatchlist || null;
    this.isInWatchlist = isInWatchlist || (() => false);

    this.mode = 'chart';
    this.defaultTitle = this.titleEl ? this.titleEl.textContent : '商品代码搜索';
    this.watchlistTitle = '添加自选股票代码';

    this.activeMarket = 'all';
    this.items = [];
    this.activeIdx = 0;
    this.abortCtrl = null;
    this.debounceTimer = null;

    this._bind();
  }

  setTitles({ chartTitle, watchlistTitle } = {}) {
    if (chartTitle) this.defaultTitle = chartTitle;
    if (watchlistTitle) this.watchlistTitle = watchlistTitle;
    if (this.titleEl && this.modal.classList.contains('open')) {
      this.titleEl.textContent = this.mode === 'watchlist' ? this.watchlistTitle : this.defaultTitle;
    }
  }

  open(prefill = '', { mode = 'chart' } = {}) {
    this.mode = mode === 'watchlist' ? 'watchlist' : 'chart';
    if (this.titleEl) {
      this.titleEl.textContent = this.mode === 'watchlist' ? this.watchlistTitle : this.defaultTitle;
    }
    this.modal.dataset.searchMode = this.mode;
    this.modal.classList.add('open');
    this.input.value = prefill;
    setTimeout(() => this.input.focus(), 40);
    this.search(prefill);
  }

  close() {
    this.modal.classList.remove('open');
  }

  async search(query) {
    if (this.abortCtrl) this.abortCtrl.abort();
    this.abortCtrl = new AbortController();
    if (this.statusEl) {
      this.statusEl.hidden = false;
      this.statusEl.textContent = '搜索中...';
    }

    try {
      const res = await fetch(
        `/api/search?q=${encodeURIComponent(query)}&market=${encodeURIComponent(this.activeMarket)}`,
        { signal: this.abortCtrl.signal }
      );
      const data = await res.json();
      this.items = data.results || [];
      this.activeIdx = 0;
      if (this.statusEl) {
        if (this.mode === 'watchlist') {
          this.statusEl.hidden = false;
          this.statusEl.textContent = '点击任意标的或按回车即可加入右侧自选股票列表';
        } else if (data.remoteOnline) {
          this.statusEl.hidden = true;
          this.statusEl.textContent = '';
        } else {
          this.statusEl.hidden = false;
          this.statusEl.textContent = '离线内置代码库（可直接输入任意代码加载）';
        }
      }
      this.render();
    } catch (err) {
      if (err.name === 'AbortError') return;
      if (this.statusEl) {
        this.statusEl.hidden = false;
        this.statusEl.textContent = '搜索服务暂时不可用';
      }
    }
  }

  render() {
    this.resultsEl.textContent = '';
    if (!this.items.length) {
      const empty = document.createElement('div');
      empty.className = 'search-empty';
      empty.textContent = '未找到匹配标的。请尝试输入股票代码（如 RELIANCE.NS、005930.KS、ALKALI.NS、AAPL、BTCUSDT）或直接按回车加载。';
      this.resultsEl.appendChild(empty);
      return;
    }

    const tvTypeLabel = {
      us: 'STOCK',
      in: 'STOCK',
      kr: 'STOCK',
      hk: 'STOCK',
      cn: 'STOCK',
      crypto: 'CRYPTO',
      forex: 'FOREX'
    };
    const avatarColors = ['#2962ff', '#089981', '#f23645', '#7e57c2', '#ef6c00', '#00897b'];

    const fragment = document.createDocumentFragment();

    this.items.forEach((item, idx) => {
      const typeTag = tvTypeLabel[item.market] || String(item.type || 'STOCK').toUpperCase();
      const symLabel = String(item.displaySymbol || item.symbol || '');
      const nameLabel = String(item.name || item.enName || '');
      const subParts = [];
      if (item.enName && item.enName !== nameLabel) subParts.push(item.enName);
      if (item.koName && item.koName !== nameLabel && item.koName !== item.enName) subParts.push(item.koName);

      const row = document.createElement('div');
      row.className = `search-item${idx === this.activeIdx ? ' active' : ''}`;
      row.dataset.idx = String(idx);

      const left = document.createElement('div');
      left.className = 'search-item-left';

      const avatar = document.createElement('span');
      avatar.className = 'search-avatar';
      const code = symLabel.replace(/[^A-Za-z0-9]/g, '');
      avatar.textContent = (code.slice(0, 2) || '?').toUpperCase();
      let hash = 0;
      for (let i = 0; i < symLabel.length; i++) hash = (hash * 31 + symLabel.charCodeAt(i)) >>> 0;
      avatar.style.backgroundColor = avatarColors[hash % avatarColors.length];

      const meta = document.createElement('div');
      meta.className = 'search-item-meta';

      const symEl = document.createElement('span');
      symEl.className = 'search-sym';
      symEl.textContent = symLabel;

      const subRow = document.createElement('div');
      subRow.className = 'search-sub-row';
      const nameEl = document.createElement('span');
      nameEl.className = 'search-name';
      nameEl.textContent = nameLabel;
      subRow.appendChild(nameEl);
      if (subParts.length) {
        const subEl = document.createElement('span');
        subEl.className = 'search-en';
        subEl.textContent = subParts.join(' · ');
        subRow.appendChild(subEl);
      }
      const pill = document.createElement('span');
      pill.className = 'search-type-pill';
      pill.textContent = typeTag;
      subRow.appendChild(pill);

      meta.append(symEl, subRow);
      left.append(avatar, meta);

      const right = document.createElement('div');
      right.className = 'search-item-right';
      const exch = document.createElement('span');
      exch.className = 'search-exchange';
      exch.textContent = String(item.exchange || '');
      right.append(exch);

      if (this.onToggleWatchlist) {
        const inWl = Boolean(this.isInWatchlist(item.symbol));
        const wlBtn = document.createElement('button');
        wlBtn.type = 'button';
        wlBtn.className = `search-wl-btn${inWl ? ' active' : ''}`;
        wlBtn.title = inWl ? '移出自选列表' : '加入自选列表';
        wlBtn.textContent = inWl ? '★ 已自选' : '+ 自选';
        wlBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const nowAdded = this.onToggleWatchlist(item);
          wlBtn.classList.toggle('active', Boolean(nowAdded));
          wlBtn.title = nowAdded ? '移出自选列表' : '加入自选列表';
          wlBtn.textContent = nowAdded ? '★ 已自选' : '+ 自选';
        });
        right.append(wlBtn);
      }

      row.append(left, right);
      row.addEventListener('click', () => {
        const picked = this.items[idx];
        if (picked) {
          this.close();
          this.onSelect(picked, { mode: this.mode });
        }
      });
      row.addEventListener('mouseenter', () => {
        this.activeIdx = idx;
        this._updateActiveHighlight();
      });
      fragment.appendChild(row);
    });

    this.resultsEl.appendChild(fragment);
  }

  _updateActiveHighlight() {
    this.resultsEl.querySelectorAll('.search-item').forEach((el, idx) => {
      el.classList.toggle('active', idx === this.activeIdx);
    });
  }

  _escape(str) {
    return escapeHtml(str);
  }

  _bind() {
    this.closeBtn.addEventListener('click', () => this.close());
    this.modal.addEventListener('click', (e) => {
      if (e.target === this.modal) this.close();
    });

    this.tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        this.tabs.forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        this.activeMarket = tab.dataset.marketTab;
        this.search(this.input.value.trim());
      });
    });

    this.input.addEventListener('input', () => {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = setTimeout(() => {
        this.search(this.input.value.trim());
      }, 150);
    });

    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (this.items.length) {
          this.activeIdx = (this.activeIdx + 1) % this.items.length;
          this._updateActiveHighlight();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (this.items.length) {
          this.activeIdx = (this.activeIdx - 1 + this.items.length) % this.items.length;
          this._updateActiveHighlight();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const picked = this.items[this.activeIdx];
        if (picked) {
          this.close();
          this.onSelect(picked, { mode: this.mode });
        } else if (this.input.value.trim()) {
          const raw = this.input.value.trim().toUpperCase();
          this.close();
          this.onSelect({ symbol: raw, displaySymbol: raw, name: raw, exchange: '' }, { mode: this.mode });
        }
      } else if (e.key === 'Escape') {
        this.close();
      }
    });
  }
}
