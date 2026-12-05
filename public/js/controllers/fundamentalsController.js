/**
 * Fundamentals Dashboard Controller methods for ChartCopilotApp.
 * Fetches & renders real-time quote, valuation, technicals, capital flow, dividends,
 * and SVG financial statements with AbortController race-condition protection.
 */

import { formatPrice, formatVolume, getPrecision } from '../indicators.js';
import { escapeHtml } from '../sanitize.js';
import { getCurrencyPrefix, formatCompactMoney, formatSignedPct } from './formatHelpers.js';

export const fundamentalsControllerMethods = {
  async _fetchAndRenderFundamentals(forceRefresh = false) {
    const sym = this.currentInstrument?.symbol || this.currentSymbol;
    if (!sym) return;

    if (this._fundAbortController) {
      try { this._fundAbortController.abort(); } catch { /* ignore */ }
    }
    const controller = new AbortController();
    this._fundAbortController = controller;
    const reqId = ++this._fundReqId;

    const loadingBar = document.getElementById('fundLoadingBar');
    if (loadingBar) loadingBar.hidden = false;
    if (this.el.btnRefreshFundamentals) this.el.btnRefreshFundamentals.classList.add('spinning');

    this._renderFundamentalsSkeletonFromChart();

    try {
      const url = `/api/fundamentals?symbol=${encodeURIComponent(sym)}${forceRefresh ? '&refresh=1' : ''}`;
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (reqId !== this._fundReqId) return;
      this._fundamentalsData = data;
      this._renderFundamentalsDashboard(data);
    } catch (err) {
      if (err?.name === 'AbortError' || reqId !== this._fundReqId) return;
      console.error('[Fundamentals]', err);
      const newsList = document.getElementById('fundNewsList');
      if (newsList) {
        newsList.innerHTML = '<div class="fund-news-empty">暂时无法拉取扩展基本面数据，已显示本地实时行情快照。</div>';
      }
    } finally {
      if (reqId === this._fundReqId) {
        if (loadingBar) loadingBar.hidden = true;
        if (this.el.btnRefreshFundamentals) this.el.btnRefreshFundamentals.classList.remove('spinning');
      }
    }
  },

  _renderFundamentalsSkeletonFromChart() {
    const inst = this.currentInstrument || { symbol: this.currentSymbol };
    const candles = this.chart.candles || [];
    const last = candles[candles.length - 1];
    const prev = candles[candles.length - 2] || last;
    const setTxt = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };

    setTxt('fundSymbol', inst.displaySymbol || inst.symbol || '--');
    setTxt('fundExchange', this.lastFeedMeta?.exchange || inst.exchange || '--');
    setTxt('fundName', inst.name || inst.enName || inst.symbol || '--');

    if (last) {
      const prec = getPrecision(last.close);
      const prefix = getCurrencyPrefix(inst.currency, inst.market);
      const base = prev?.close ?? last.open;
      const diff = last.close - base;
      const pct = base ? (diff / base) * 100 : 0;
      setTxt('fundPrice', `${prefix}${formatPrice(last.close, prec)}`);
      const chgEl = document.getElementById('fundChange');
      if (chgEl) {
        chgEl.textContent = `${diff >= 0 ? '+' : ''}${formatPrice(diff, prec)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
        chgEl.className = `fund-change ${diff >= 0 ? 'text-support' : 'text-resistance'}`;
      }
    }
  },

  _syncLivePriceToFundamentals(candle, prevClose) {
    if (!candle || !this.el.fundamentalsPane || this.el.fundamentalsPane.style.display === 'none') return;
    const d = this._fundamentalsData;
    const inst = this.currentInstrument || { symbol: this.currentSymbol };
    const prefix = getCurrencyPrefix(d?.currency || inst.currency, d?.market || inst.market);
    const prec = getPrecision(candle.close);
    const base = d?.previousClose ?? prevClose ?? candle.open;
    const diff = candle.close - base;
    const pct = base ? (diff / base) * 100 : 0;

    const priceEl = document.getElementById('fundPrice');
    const chgEl = document.getElementById('fundChange');
    if (priceEl) priceEl.textContent = `${prefix}${formatPrice(candle.close, prec)}`;
    if (chgEl) {
      chgEl.textContent = `${diff >= 0 ? '+' : ''}${formatPrice(diff, prec)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
      chgEl.className = `fund-change ${diff >= 0 ? 'text-support' : 'text-resistance'}`;
    }

    const lo = Math.min(d?.dayLow ?? candle.low, candle.low);
    const hi = Math.max(d?.dayHigh ?? candle.high, candle.high);
    if (hi > lo) {
      const pos = Math.max(0, Math.min(100, ((candle.close - lo) / (hi - lo)) * 100));
      const fill = document.getElementById('fundDayBarFill');
      const marker = document.getElementById('fundDayBarMarker');
      if (fill) fill.style.width = `${pos.toFixed(1)}%`;
      if (marker) marker.style.left = `${pos.toFixed(1)}%`;
    }
  },

  _renderFundamentalsDashboard(data = this._fundamentalsData) {
    if (!data) {
      this._renderFundamentalsSkeletonFromChart();
      return;
    }

    const setTxt = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };

    const prefix = getCurrencyPrefix(data.currency, data.market);
    const price = Number.isFinite(data.latestPrice) ? data.latestPrice : null;
    const prec = price !== null ? getPrecision(price) : 2;
    const fmtP = (v) => (Number.isFinite(v) ? `${prefix}${formatPrice(v, prec)}` : '--');

    setTxt('fundSymbol', data.displaySymbol || data.symbol || '--');
    setTxt('fundExchange', data.exchange || data.meta?.exchange || '--');

    const stateEl = document.getElementById('fundMarketState');
    if (stateEl) {
      const rawState = String(data.marketState || '').toUpperCase();
      const stateLabelMap = {
        REGULAR: '交易中',
        PRE: '盘前',
        POST: '盘后',
        CLOSED: '已休市',
        '24/7 TRADING': '24/7 实时'
      };
      const label = stateLabelMap[rawState] || (data.meta?.source === 'simulated' ? '模拟数据' : '实时行情');
      stateEl.textContent = label;
      stateEl.className = `fund-market-state ${rawState === 'REGULAR' || rawState === '24/7 TRADING' ? 'is-live' : ''}`;
    }

    const titleName = data.enName && data.enName !== data.name ? `${data.name} · ${data.enName}` : (data.name || data.symbol);
    setTxt('fundName', titleName);
    setTxt('fundPrice', fmtP(price));

    const chgEl = document.getElementById('fundChange');
    if (chgEl) {
      const diff = Number.isFinite(data.dailyChange) ? data.dailyChange : 0;
      const pct = Number.isFinite(data.dailyChangePct) ? data.dailyChangePct : 0;
      chgEl.textContent = `${diff >= 0 ? '+' : ''}${formatPrice(diff, prec)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
      chgEl.className = `fund-change ${diff >= 0 ? 'text-support' : 'text-resistance'}`;
    }

    setTxt('fundAssetType', data.assetType || '股票');
    const sectorRow = document.getElementById('fundSectorRow');
    const sectorDetailEl = document.getElementById('fundSectorDetail');
    const sectorText = data.sectorDisplayZh || [data.sectorZh || data.sector, data.industryZh || data.industry].filter(Boolean).join(' · ');
    if (sectorRow) {
      if (sectorText) {
        sectorRow.hidden = false;
        setTxt('fundSectorVal', sectorText);
      } else {
        sectorRow.hidden = true;
      }
    }
    if (sectorDetailEl) {
      if (data.sectorDetailZh) {
        sectorDetailEl.hidden = false;
        sectorDetailEl.textContent = data.sectorDetailZh;
      } else {
        sectorDetailEl.hidden = true;
      }
    }

    // Key Statistics
    const ks = data.keyStats || {};
    const ksSec = document.getElementById('fundKeyStatsSection');
    if (ksSec) {
      const isCrypto = Boolean(data.crypto24h);
      ksSec.hidden = isCrypto;
      if (!isCrypto) {
        const daysLeft = ks.nextEarningsDays ?? ks.nextEarningsDaysLeft;
        const earnDate = ks.nextEarningsDate || ks.nextEarningsDateLabel || '';
        const earnTxt = Number.isFinite(daysLeft)
          ? `${daysLeft}天后${earnDate ? `（${earnDate}）` : ''}`
          : (earnDate || '--');
        setTxt('fundNextEarnings', earnTxt);
        setTxt('fundKeyMarketCap', formatCompactMoney(ks.marketCap ?? data.valuation?.marketCap, prefix));
        const dy = ks.dividendYield ?? ks.dividendYieldIndicated ?? data.valuation?.dividendYield;
        setTxt('fundKeyDivYield', Number.isFinite(dy) ? `${dy.toFixed(2)}%` : '--');
        const pe = ks.trailingPE ?? ks.peTtm ?? data.valuation?.trailingPE;
        setTxt('fundKeyPeTtm', Number.isFinite(pe) ? pe.toFixed(2) : '--');
      }
    }

    // Company Basic Profile
    const profSec = document.getElementById('fundCompanyProfileSection');
    const prof = data.companyProfile || {};
    if (profSec) {
      const isCrypto = Boolean(data.crypto24h);
      profSec.hidden = isCrypto;
      if (!isCrypto) {
        setTxt('fundProfFullName', prof.fullName || data.enName || data.name || '--');
        const countryEx = [prof.countryZh || prof.country, prof.exchange || data.exchange].filter(Boolean).join(' · ');
        setTxt('fundProfCountry', countryEx || '--');
        setTxt('fundProfEmployees', Number.isFinite(prof.employees) && prof.employees > 0 ? `${Math.round(prof.employees).toLocaleString()} 人` : '--');
        setTxt('fundProfShares', Number.isFinite(prof.sharesOutstanding) && prof.sharesOutstanding > 0 ? formatVolume(prof.sharesOutstanding) : '--');
        setTxt('fundProfFreeFloat', Number.isFinite(prof.freeFloatPct) ? `${prof.freeFloatPct.toFixed(2)}%` : '--');
        const sumEl = document.getElementById('fundProfSummary');
        if (sumEl) {
          if (prof.businessSummaryZh) {
            sumEl.hidden = false;
            sumEl.textContent = prof.businessSummaryZh;
          } else {
            sumEl.hidden = true;
          }
        }
      }
    }

    this._renderCapitalFlowSection(data, prefix);
    this._renderDividendsSection(data, prefix);
    this._renderAllFinancialStatements(data, prefix);

    // Day Range Bar
    const dayLo = data.dayLow;
    const dayHi = data.dayHigh;
    const dayPos = Number.isFinite(price) && Number.isFinite(dayLo) && Number.isFinite(dayHi) && dayHi > dayLo
      ? Math.max(0, Math.min(100, ((price - dayLo) / (dayHi - dayLo)) * 100))
      : 50;
    const dayFill = document.getElementById('fundDayBarFill');
    const dayMarker = document.getElementById('fundDayBarMarker');
    if (dayFill) dayFill.style.width = `${dayPos.toFixed(1)}%`;
    if (dayMarker) dayMarker.style.left = `${dayPos.toFixed(1)}%`;
    setTxt('fundDayLowLabel', `低 ${fmtP(dayLo)}`);
    setTxt('fundDayHighLabel', `高 ${fmtP(dayHi)}`);
    setTxt('fundDayAmp', Number.isFinite(data.dayAmplitudePct) ? `日内振幅 ${data.dayAmplitudePct.toFixed(2)}%` : '日内振幅 --');

    // 52W Range Bar
    const pos52 = Number.isFinite(data.pos52wPct) ? Math.max(0, Math.min(100, data.pos52wPct)) : 50;
    const w52Fill = document.getElementById('fund52wBarFill');
    const w52Marker = document.getElementById('fund52wBarMarker');
    if (w52Fill) w52Fill.style.width = `${pos52.toFixed(1)}%`;
    if (w52Marker) w52Marker.style.left = `${pos52.toFixed(1)}%`;
    setTxt('fund52wLowLabel', `52W 低 ${fmtP(data.low52w)}`);
    setTxt('fund52wHighLabel', `52W 高 ${fmtP(data.high52w)}`);
    const distTxt = Number.isFinite(data.distFrom52wHighPct) ? `距高点 ${data.distFrom52wHighPct.toFixed(1)}%` : '';
    setTxt('fund52wPosNote', Number.isFinite(data.pos52wPct) ? `分位 ${data.pos52wPct.toFixed(0)}%${distTxt ? ` · ${distTxt}` : ''}` : '分位 --');

    // Multi-period Returns Strip
    const rets = data.returns || {};
    const applyRet = (id, v) => {
      const el = document.getElementById(id);
      if (!el) return;
      if (!Number.isFinite(v)) {
        el.textContent = '--';
        el.className = 'fund-ret-val';
        return;
      }
      el.textContent = formatSignedPct(v);
      el.className = `fund-ret-val ${v >= 0 ? 'text-support' : 'text-resistance'}`;
    };
    applyRet('fundRet5d', rets.d5);
    applyRet('fundRet1m', rets.m1);
    applyRet('fundRet3m', rets.m3);
    applyRet('fundRetYtd', rets.ytd);
    applyRet('fundRet1y', rets.y1);

    // Core Quote & Liquidity Grid
    setTxt('fundOpen', fmtP(data.dayOpen));
    setTxt('fundPrevClose', fmtP(data.previousClose));
    setTxt('fundHigh', fmtP(data.dayHigh));
    setTxt('fundLow', fmtP(data.dayLow));
    setTxt('fundVol', Number.isFinite(data.dayVolume) ? formatVolume(data.dayVolume) : '--');
    const avgVolTxt = Number.isFinite(data.avgVolume20d) ? formatVolume(data.avgVolume20d) : '--';
    const ratioTxt = Number.isFinite(data.volumeRatio) ? `${data.volumeRatio.toFixed(2)}x` : '--';
    setTxt('fundVolRatio', `${avgVolTxt} / ${ratioTxt}`);
    setTxt('fundTurnover', formatCompactMoney(data.turnoverEst, prefix));
    const atrStr = Number.isFinite(data.atr14) ? `${formatPrice(data.atr14, prec)} (${data.atrPct ?? '--'}%)` : '--';
    const volaStr = Number.isFinite(data.volatility20d) ? `${data.volatility20d.toFixed(1)}%` : '--';
    setTxt('fundAtrVol', `${atrStr} · ${volaStr}`);

    // Technical Rating Gauge
    const ratingSection = document.getElementById('fundRatingSection');
    if (ratingSection) {
      if (data.technicalRating && Number.isFinite(data.technicalRating.score)) {
        ratingSection.hidden = false;
        const r = data.technicalRating;
        const lblEl = document.getElementById('fundRatingLabel');
        const scoreEl = document.getElementById('fundRatingScore');
        const ptrEl = document.getElementById('fundRatingPointer');
        if (lblEl) {
          lblEl.textContent = r.label;
          lblEl.className = `fund-rating-label is-${r.code}`;
        }
        if (scoreEl) scoreEl.textContent = `评分 ${r.score >= 0 ? '+' : ''}${r.score.toFixed(2)}`;
        if (ptrEl) {
          const pctPos = Math.max(4, Math.min(96, ((r.score + 1) / 2) * 100));
          ptrEl.style.left = `${pctPos.toFixed(1)}%`;
        }
      } else {
        ratingSection.hidden = true;
      }
    }

    // Valuation or Crypto 24h Dynamic Section
    const valSection = document.getElementById('fundValuationSection');
    const valTitle = document.getElementById('fundValuationTitle');
    const valGrid = document.getElementById('fundValuationGrid');
    const finSection = document.getElementById('fundFinancialsSection');
    const finGrid = document.getElementById('fundFinancialsGrid');

    if (valSection && valGrid) {
      const cards = [];
      const finCards = [];
      if (data.crypto24h) {
        if (valTitle) valTitle.textContent = '24H 实时盘口与链上流动性';
        const c24 = data.crypto24h;
        if (Number.isFinite(c24.quoteVolume)) cards.push(['24H 成交额 (USDT)', formatCompactMoney(c24.quoteVolume, '$')]);
        if (Number.isFinite(c24.weightedAvgPrice)) cards.push(['24H 加权均价', fmtP(c24.weightedAvgPrice)]);
        if (Number.isFinite(c24.tradeCount)) cards.push(['24H 成交笔数', formatVolume(c24.tradeCount)]);
        if (Number.isFinite(c24.bidPrice) && Number.isFinite(c24.askPrice)) {
          cards.push(['买一 / 卖一价', `${formatPrice(c24.bidPrice, prec)} / ${formatPrice(c24.askPrice, prec)}`]);
        }
      } else if (data.valuation) {
        if (valTitle) valTitle.textContent = '核心估值指标';
        const v = data.valuation;
        if (Number.isFinite(v.marketCap)) cards.push(['总市值 (Market Cap)', formatCompactMoney(v.marketCap, prefix)]);
        if (Number.isFinite(v.trailingPE)) cards.push(['市盈率 (PE TTM)', `${v.trailingPE.toFixed(2)}x`]);
        if (Number.isFinite(v.priceToBook)) cards.push(['市净率 (P/B)', `${v.priceToBook.toFixed(2)}x`]);
        if (Number.isFinite(v.priceToSales)) cards.push(['市销率 (P/S)', `${v.priceToSales.toFixed(2)}x`]);
        if (Number.isFinite(v.eps)) cards.push(['每股收益 (EPS TTM)', `${prefix}${v.eps.toFixed(2)}`]);
        if (Number.isFinite(v.dividendYield)) cards.push(['股息率 (Div Yield)', `${v.dividendYield.toFixed(2)}%`]);
        if (Number.isFinite(v.beta)) cards.push(['Beta 系数 (1Y)', v.beta.toFixed(2)]);
        if (Number.isFinite(v.sharesOutstanding)) cards.push(['总股本', formatVolume(v.sharesOutstanding)]);

        if (Number.isFinite(v.totalRevenue)) finCards.push(['年化总营收 (TTM)', formatCompactMoney(v.totalRevenue, prefix)]);
        if (Number.isFinite(v.netIncome)) finCards.push(['年化净利润 (TTM)', formatCompactMoney(v.netIncome, prefix)]);
        if (Number.isFinite(v.roe)) finCards.push(['净资产收益率 (ROE)', `${v.roe.toFixed(2)}%`]);
        if (Number.isFinite(v.grossMargin)) finCards.push(['毛利率 (Gross)', `${v.grossMargin.toFixed(2)}%`]);
        if (Number.isFinite(v.netMargin)) finCards.push(['净利率 (Net)', `${v.netMargin.toFixed(2)}%`]);
        if (Number.isFinite(v.debtToEquity)) finCards.push(['债务股本比 (D/E)', v.debtToEquity.toFixed(2)]);
      }

      const renderCards = (el, list) => {
        el.innerHTML = list
          .map(([label, val]) => `
            <div class="fund-metric-item">
              <span class="metric-label">${escapeHtml(label)}</span>
              <span class="metric-val">${escapeHtml(val)}</span>
            </div>
          `)
          .join('');
      };

      if (cards.length) {
        valSection.hidden = false;
        renderCards(valGrid, cards);
      } else {
        valSection.hidden = true;
        valGrid.textContent = '';
      }

      if (finSection && finGrid) {
        if (finCards.length) {
          finSection.hidden = false;
          renderCards(finGrid, finCards);
        } else {
          finSection.hidden = true;
          finGrid.textContent = '';
        }
      }
    }

    // Technical Signals: RSI, MACD, EMA Alignment & Table
    const rsi = data.rsi14;
    const rsiFill = document.getElementById('fundRsiFill');
    const rsiValEl = document.getElementById('fundRsiVal');
    if (Number.isFinite(rsi)) {
      const clamped = Math.max(0, Math.min(100, rsi));
      const rsiTag = rsi >= 70 ? '超买' : rsi <= 30 ? '超卖' : rsi >= 55 ? '偏强' : rsi <= 45 ? '偏弱' : '中性';
      if (rsiFill) {
        rsiFill.style.width = `${clamped.toFixed(0)}%`;
        rsiFill.className = `fund-rsi-fill ${rsi >= 70 ? 'is-bear' : rsi <= 30 ? 'is-bull' : ''}`;
      }
      if (rsiValEl) {
        rsiValEl.textContent = `${rsi.toFixed(1)} · ${rsiTag}`;
        rsiValEl.className = `fund-tech-val ${rsi >= 70 ? 'text-resistance' : rsi <= 30 ? 'text-support' : ''}`;
      }
    } else {
      if (rsiFill) rsiFill.style.width = '0%';
      if (rsiValEl) rsiValEl.textContent = '--';
    }

    const macdEl = document.getElementById('fundMacdVal');
    if (macdEl) {
      if (data.macd) {
        const mBias = data.macd.bias === 'bullish' ? '多头动能' : data.macd.bias === 'bearish' ? '空头动能' : '动能中性';
        macdEl.textContent = `${mBias} (柱 ${data.macd.hist >= 0 ? '+' : ''}${data.macd.hist.toFixed(2)})`;
        macdEl.className = `fund-tech-val ${data.macd.bias === 'bullish' ? 'text-support' : data.macd.bias === 'bearish' ? 'text-resistance' : ''}`;
      } else {
        macdEl.textContent = '--';
        macdEl.className = 'fund-tech-val';
      }
    }

    const maAlignEl = document.getElementById('fundMaAlign');
    if (maAlignEl) {
      const map = { bullish: '多头排列 (EMA5>10>20>50)', bearish: '空头排列 (EMA5<10<20<50)', mixed: '均线交织震荡' };
      maAlignEl.textContent = map[data.maAlignment] || '均线交织震荡';
      maAlignEl.className = `fund-tech-val ${data.maAlignment === 'bullish' ? 'text-support' : data.maAlignment === 'bearish' ? 'text-resistance' : ''}`;
    }

    // EMA Distance Table
    const emaTable = document.getElementById('fundEmaTable');
    if (emaTable && data.dailyMA) {
      const emaPairs = [
        ['EMA 5', data.dailyMA.ema5],
        ['EMA 10', data.dailyMA.ema10],
        ['EMA 20', data.dailyMA.ema20],
        ['EMA 50', data.dailyMA.ema50],
        ['EMA 200', data.dailyMA.ema200]
      ].filter(([, v]) => Number.isFinite(v));

      emaTable.innerHTML = emaPairs
        .map(([lbl, val]) => {
          const dist = price && val ? ((price - val) / val) * 100 : null;
          const distCls = dist !== null ? (dist >= 0 ? 'text-support' : 'text-resistance') : '';
          return `
            <div class="fund-ema-row">
              <span class="fund-ema-name">${escapeHtml(lbl)}</span>
              <span class="fund-ema-price">${escapeHtml(fmtP(val))}</span>
              <span class="fund-ema-dist ${distCls}">${dist !== null ? escapeHtml(formatSignedPct(dist)) : '--'}</span>
            </div>
          `;
        })
        .join('');
    }

    // Static S/R Display Chips
    const supEl = document.getElementById('fundSupportChips');
    const resEl = document.getElementById('fundResistChips');
    const renderLevelChips = (container, prices, type) => {
      if (!container) return;
      container.textContent = '';
      const list = Array.isArray(prices) ? prices.slice(0, 3) : [];
      if (!list.length) {
        const none = document.createElement('span');
        none.className = 'fund-sr-empty';
        none.textContent = '--';
        container.appendChild(none);
        return;
      }
      list.forEach((lv, idx) => {
        const chip = document.createElement('span');
        chip.className = `fund-sr-chip ${type === 'support' ? 'is-sup' : 'is-res'}`;
        chip.textContent = `${type === 'support' ? 'S' : 'R'}${idx + 1} ${fmtP(lv)}`;
        container.appendChild(chip);
      });
    };
    renderLevelChips(supEl, data.dailySR?.supports, 'support');
    renderLevelChips(resEl, data.dailySR?.resistances, 'resistance');
  },

  _renderCapitalFlowSection(data, prefix) {
    const sec = document.getElementById('fundCapitalFlowSection');
    if (!sec) return;
    const cf = data?.capitalFlow;
    if (!cf) {
      sec.hidden = true;
      return;
    }
    sec.hidden = false;
    const setTxt = (id, v, cls) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = v;
      if (cls !== undefined) el.className = cls;
    };

    const flowStatus = cf.flowSignal || cf.flowStatus || '--';
    const net5d = cf.net5d ?? cf.netFlow5d;
    const net10d = cf.net10d ?? cf.netFlow10d;
    const volSurge = Boolean(cf.volumeSurge ?? (Number.isFinite(cf.volumeRatio) && cf.volumeRatio >= 1.25));

    setTxt('fundFlowStatusText', flowStatus);
    const fmtFlow = (v) => {
      if (!Number.isFinite(v)) return '--';
      const sign = v > 0 ? '+' : '';
      return `${sign}${formatCompactMoney(v, prefix)}`;
    };
    setTxt('fundFlowNet5d', fmtFlow(net5d), `metric-val ${Number.isFinite(net5d) ? (net5d >= 0 ? 'text-support' : 'text-resistance') : ''}`);
    setTxt('fundFlowNet10d', fmtFlow(net10d), `metric-val ${Number.isFinite(net10d) ? (net10d >= 0 ? 'text-support' : 'text-resistance') : ''}`);
    setTxt('fundFlowCmf', Number.isFinite(cf.cmf20) ? `${cf.cmf20 >= 0 ? '+' : ''}${cf.cmf20.toFixed(3)}` : '--', `metric-val ${Number.isFinite(cf.cmf20) ? (cf.cmf20 >= 0 ? 'text-support' : 'text-resistance') : ''}`);
    setTxt('fundFlowMfi', Number.isFinite(cf.mfi14) ? cf.mfi14.toFixed(1) : '--', 'metric-val');
    setTxt('fundFlowVolTag', volSurge ? '放量异动' : '常态交投', `fund-flow-vol-tag ${volSurge ? 'is-surge' : ''}`);

    const chartEl = document.getElementById('fundCapitalFlowChart');
    if (chartEl) {
      const series = Array.isArray(cf.dailySeries) ? cf.dailySeries : [];
      if (!series.length) {
        chartEl.innerHTML = '<div class="fund-fin-empty">暂无近10日量价资金数据</div>';
      } else {
        const w = 320;
        const h = 112;
        const padL = 8;
        const padR = 8;
        const padT = 14;
        const padB = 22;
        const innerW = w - padL - padR;
        const innerH = h - padT - padB;
        const maxAbs = Math.max(1, ...series.map((d) => Math.abs(d.netFlow || 0)));
        const midY = padT + innerH * 0.5;
        const step = innerW / series.length;
        const barW = Math.max(8, Math.min(18, step * 0.56));

        const bars = series.map((d, i) => {
          const val = Number(d.netFlow || 0);
          const barH = Math.max(2, (Math.abs(val) / maxAbs) * (innerH * 0.46));
          const x = padL + i * step + (step - barW) * 0.5;
          const y = val >= 0 ? midY - barH : midY;
          const fill = val >= 0 ? '#089981' : '#f23645';
          const showLbl = i === 0 || i === series.length - 1 || i % 3 === 0;
          const dayLbl = d.label || d.date || '';
          const tip = `${dayLbl}: ${fmtFlow(val)}`;
          return `
            <g class="fin-bar-group">
              <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="2" fill="${fill}" opacity="0.88">
                <title>${escapeHtml(tip)}</title>
              </rect>
              ${showLbl ? `<text x="${(x + barW * 0.5).toFixed(1)}" y="${h - 5}" text-anchor="middle" class="fin-axis-txt">${escapeHtml(dayLbl)}</text>` : ''}
            </g>`;
        }).join('');

        chartEl.innerHTML = `
          <svg viewBox="0 0 ${w} ${h}" class="fund-fin-svg" role="img" aria-label="近10日量价净流入估算图">
            <line x1="${padL}" y1="${midY.toFixed(1)}" x2="${w - padR}" y2="${midY.toFixed(1)}" class="fin-zero-line" />
            ${bars}
          </svg>
        `;
      }
    }

    const shareBlock = document.getElementById('fundShareStructureBlock');
    if (shareBlock) {
      if (Number.isFinite(cf.freeFloatPct) && Number.isFinite(cf.lockedHoldingsPct)) {
        shareBlock.hidden = false;
        const lockedBar = document.getElementById('fundLockedBar');
        const floatBar = document.getElementById('fundFloatBar');
        if (lockedBar) lockedBar.style.width = `${Math.max(2, Math.min(98, cf.lockedHoldingsPct)).toFixed(1)}%`;
        if (floatBar) floatBar.style.width = `${Math.max(2, Math.min(98, cf.freeFloatPct)).toFixed(1)}%`;
        setTxt('fundLockedPct', `${cf.lockedHoldingsPct.toFixed(1)}%`);
        setTxt('fundFloatPct', `${cf.freeFloatPct.toFixed(1)}%`);
      } else {
        shareBlock.hidden = true;
      }
    }
  },

  _renderDividendsSection(data, prefix) {
    const sec = document.getElementById('fundDividendsSection');
    if (!sec) return;
    if (data?.crypto24h) {
      sec.hidden = true;
      return;
    }
    sec.hidden = false;
    const div = data?.dividends || {};
    const setTxt = (id, v) => {
      const el = document.getElementById(id);
      if (el) el.textContent = v;
    };

    const payout = Number.isFinite(div.payoutRatioTtm) ? Math.max(0, div.payoutRatioTtm) : 0;
    const clampedPct = Math.min(100, payout);
    const ringEl = document.getElementById('fundPayoutRing');
    if (ringEl) {
      const r = 42;
      const circ = 2 * Math.PI * r;
      const dash = (clampedPct / 100) * circ;
      ringEl.innerHTML = `
        <svg viewBox="0 0 108 108" width="108" height="108" role="img" aria-label="派息率环形图">
          <circle cx="54" cy="54" r="${r}" fill="none" stroke="var(--border)" stroke-width="11"></circle>
          ${clampedPct > 0 ? `<circle cx="54" cy="54" r="${r}" fill="none" stroke="#f23645" stroke-width="11" stroke-linecap="round" stroke-dasharray="${dash.toFixed(2)} ${circ.toFixed(2)}" transform="rotate(-90 54 54)"></circle>` : ''}
          <text x="54" y="57" text-anchor="middle" class="div-ring-pct">${payout.toFixed(2)}%</text>
        </svg>
      `;
    }

    const divYield = div.dividendYieldTtm ?? div.yieldTtm;
    setTxt('fundDivYieldTtm', Number.isFinite(divYield) ? `${divYield.toFixed(2)}%` : '--');
    setTxt('fundLastDivAmt', Number.isFinite(div.lastDividendAmount) ? `${prefix}${div.lastDividendAmount.toFixed(2)}` : '--');
    setTxt('fundLastExDate', div.lastExDate || div.lastExDateLabel || '--');
    setTxt('fundLastPayDate', div.lastPayDate || div.lastPayDateLabel || '--');
  },

  _renderAllFinancialStatements(data, prefix) {
    const fin = data?.financials;
    const isCrypto = Boolean(data?.crypto24h);
    const ids = ['fundIncomeSection', 'fundBalanceSection', 'fundCashFlowSection'];
    if (isCrypto || !fin) {
      ids.forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.hidden = true;
      });
      return;
    }

    ids.forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.hidden = false;
    });

    for (const stmt of ['income', 'balanceSheet', 'cashFlow']) {
      const curMode = this._finModes[stmt] || 'annual';
      const curList = fin[stmt]?.[curMode] || [];
      const altMode = curMode === 'annual' ? 'quarterly' : 'annual';
      const altList = fin[stmt]?.[altMode] || [];
      if (!curList.length && altList.length) {
        this._finModes[stmt] = altMode;
      }
      document.querySelectorAll(`[data-fin-stmt="${stmt}"]`).forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.finPeriod === this._finModes[stmt]);
      });
    }

    this._renderFinancialStatement('income', data, prefix);
    this._renderFinancialStatement('balanceSheet', data, prefix);
    this._renderFinancialStatement('cashFlow', data, prefix);
  },

  _renderFinancialStatement(stmt, data = this._fundamentalsData, prefixInput = null) {
    const fin = data?.financials?.[stmt];
    const mode = this._finModes[stmt] || 'annual';
    const rows = Array.isArray(fin?.[mode]) ? fin[mode] : [];
    const prefix = prefixInput ?? getCurrencyPrefix(data?.currency, data?.market);

    if (stmt === 'income') {
      this._renderComboBarLineChart({
        containerId: 'fundIncomeChart',
        rows,
        bar1Key: 'revenue',
        bar1Label: '收入',
        bar1Color: '#2962ff',
        bar2Key: 'netIncome',
        bar2Label: '净收入',
        bar2Color: '#26c6da',
        lineKey: 'netMarginPct',
        lineLabel: '净利润率',
        lineColor: '#ff7a00',
        prefix,
        emptyText: '暂无损益表数据'
      });
    } else if (stmt === 'balanceSheet') {
      this._renderComboBarLineChart({
        containerId: 'fundBalanceChart',
        rows,
        bar1Key: 'totalAssets',
        bar1Label: '总资产',
        bar1Color: '#b388ff',
        bar2Key: 'totalLiabilities',
        bar2Label: '总负债',
        bar2Color: '#ffb300',
        lineKey: 'debtToAssetsPct',
        lineLabel: '负债与资产之比',
        lineColor: '#42a5f5',
        prefix,
        emptyText: '暂无资产负债表数据'
      });
    } else if (stmt === 'cashFlow') {
      this._renderCashFlowLineChart({
        containerId: 'fundCashFlowChart',
        rows,
        prefix,
        emptyText: '暂无现金流数据'
      });
    }
  },

  _renderComboBarLineChart({
    containerId,
    rows,
    bar1Key,
    bar1Label,
    bar1Color,
    bar2Key,
    bar2Label,
    bar2Color,
    lineKey,
    lineLabel,
    lineColor,
    prefix,
    emptyText
  }) {
    const el = document.getElementById(containerId);
    if (!el) return;
    if (!rows.length) {
      el.innerHTML = `<div class="fund-fin-empty">${escapeHtml(emptyText)}</div>`;
      return;
    }

    const w = 340;
    const h = 166;
    const padL = 42;
    const padR = 46;
    const padT = 14;
    const padB = 26;
    const innerW = w - padL - padR;
    const innerH = h - padT - padB;

    const barVals = [];
    const lineVals = [];
    for (const r of rows) {
      if (Number.isFinite(r[bar1Key])) barVals.push(r[bar1Key]);
      if (Number.isFinite(r[bar2Key])) barVals.push(r[bar2Key]);
      if (Number.isFinite(r[lineKey])) lineVals.push(r[lineKey]);
    }
    const barMinRaw = Math.min(0, ...barVals);
    const barMaxRaw = Math.max(1, ...barVals);
    const barRange = Math.max(1e-6, barMaxRaw - barMinRaw);
    const barMax = barMaxRaw + barRange * 0.08;
    const barMin = barMinRaw < 0 ? barMinRaw - barRange * 0.08 : 0;

    const lineMinRaw = lineVals.length ? Math.min(...lineVals) : 0;
    const lineMaxRaw = lineVals.length ? Math.max(...lineVals) : 100;
    const linePad = Math.max(1.5, (lineMaxRaw - lineMinRaw) * 0.22);
    const lineMin = lineMinRaw - linePad;
    const lineMax = lineMaxRaw + linePad;

    const yBar = (v) => padT + ((barMax - v) / Math.max(1e-6, barMax - barMin)) * innerH;
    const yLine = (v) => padT + ((lineMax - v) / Math.max(1e-6, lineMax - lineMin)) * innerH;
    const zeroY = yBar(0);

    const gridSteps = 4;
    let gridSvg = '';
    for (let i = 0; i <= gridSteps; i++) {
      const frac = i / gridSteps;
      const y = padT + frac * innerH;
      const moneyVal = barMax - frac * (barMax - barMin);
      const pctVal = lineMax - frac * (lineMax - lineMin);
      gridSvg += `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" class="fin-grid-line" />
        <text x="${padL - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" class="fin-axis-txt">${pctVal.toFixed(1)}%</text>
        <text x="${w - padR + 5}" y="${(y + 3).toFixed(1)}" text-anchor="start" class="fin-axis-txt">${escapeHtml(formatCompactMoney(moneyVal, '').replace(/^--$/, '0'))}</text>
      `;
    }

    const slotW = innerW / rows.length;
    const bw = Math.max(5, Math.min(10, slotW * 0.20));
    const gap = 3;
    const linePts = [];
    let barsSvg = '';

    rows.forEach((r, idx) => {
      const cx = padL + idx * slotW + slotW * 0.5;
      const v1 = r[bar1Key];
      const v2 = r[bar2Key];
      const lv = r[lineKey];

      const tipLines = [
        r.label,
        `${bar1Label}: ${Number.isFinite(v1) ? formatCompactMoney(v1, prefix) : '--'}`,
        `${bar2Label}: ${Number.isFinite(v2) ? formatCompactMoney(v2, prefix) : '--'}`,
        `${lineLabel}: ${Number.isFinite(lv) ? `${lv.toFixed(2)}%` : '--'}`
      ].join(' | ');

      if (Number.isFinite(v1)) {
        const y1 = yBar(v1);
        const top = Math.min(y1, zeroY);
        const bh = Math.max(2, Math.abs(zeroY - y1));
        barsSvg += `<rect x="${(cx - bw - gap * 0.5).toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="${bar1Color}"><title>${escapeHtml(tipLines)}</title></rect>`;
      }
      if (Number.isFinite(v2)) {
        const y2 = yBar(v2);
        const top = Math.min(y2, zeroY);
        const bh = Math.max(2, Math.abs(zeroY - y2));
        barsSvg += `<rect x="${(cx + gap * 0.5).toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="${bar2Color}"><title>${escapeHtml(tipLines)}</title></rect>`;
      }
      if (Number.isFinite(lv)) {
        linePts.push({ x: cx, y: yLine(lv), tip: tipLines });
      }
      barsSvg += `<text x="${cx.toFixed(1)}" y="${h - 6}" text-anchor="middle" class="fin-axis-txt">${escapeHtml(r.label)}</text>`;
    });

    let lineSvg = '';
    if (linePts.length >= 2) {
      const pathD = linePts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      lineSvg += `<path d="${pathD}" fill="none" stroke="${lineColor}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />`;
    }
    lineSvg += linePts
      .map((p) => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.2" fill="var(--bg-surface)" stroke="${lineColor}" stroke-width="2"><title>${escapeHtml(p.tip)}</title></circle>`)
      .join('');

    el.innerHTML = `
      <svg viewBox="0 0 ${w} ${h}" class="fund-fin-svg" role="img" aria-label="${escapeHtml(bar1Label)}图表">
        ${gridSvg}
        ${barsSvg}
        ${lineSvg}
      </svg>
    `;
  },

  _renderCashFlowLineChart({ containerId, rows, prefix, emptyText }) {
    const el = document.getElementById(containerId);
    if (!el) return;
    if (!rows.length) {
      el.innerHTML = `<div class="fund-fin-empty">${escapeHtml(emptyText)}</div>`;
      return;
    }

    const w = 340;
    const h = 166;
    const padL = 12;
    const padR = 48;
    const padT = 14;
    const padB = 26;
    const innerW = w - padL - padR;
    const innerH = h - padT - padB;

    const allVals = [0];
    for (const r of rows) {
      if (Number.isFinite(r.operating)) allVals.push(r.operating);
      if (Number.isFinite(r.investing)) allVals.push(r.investing);
      if (Number.isFinite(r.financing)) allVals.push(r.financing);
    }
    const maxAbs = Math.max(1, ...allVals.map((v) => Math.abs(v))) * 1.12;
    const vMin = -maxAbs;
    const vMax = maxAbs;
    const yPos = (v) => padT + ((vMax - v) / (vMax - vMin)) * innerH;

    let gridSvg = '';
    const steps = 4;
    for (let i = 0; i <= steps; i++) {
      const frac = i / steps;
      const y = padT + frac * innerH;
      const v = vMax - frac * (vMax - vMin);
      gridSvg += `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" class="${i === 2 ? 'fin-zero-line' : 'fin-grid-line'}" />
        <text x="${w - padR + 5}" y="${(y + 3).toFixed(1)}" text-anchor="start" class="fin-axis-txt">${Math.abs(v) < 1 ? '0.00' : escapeHtml(formatCompactMoney(v, ''))}</text>
      `;
    }

    const slotW = innerW / rows.length;
    const xLabels = rows
      .map((r, i) => `<text x="${(padL + i * slotW + slotW * 0.5).toFixed(1)}" y="${h - 6}" text-anchor="middle" class="fin-axis-txt">${escapeHtml(r.label)}</text>`)
      .join('');

    const seriesDefs = [
      { key: 'operating', name: '运营现金流', color: '#e040fb' },
      { key: 'investing', name: '投资现金流', color: '#2962ff' },
      { key: 'financing', name: '融资现金流', color: '#26a69a' }
    ];

    let linesSvg = '';
    for (const s of seriesDefs) {
      const pts = [];
      rows.forEach((r, i) => {
        if (Number.isFinite(r[s.key])) {
          pts.push({
            x: padL + i * slotW + slotW * 0.5,
            y: yPos(r[s.key]),
            tip: `${r.label} ${s.name}: ${formatCompactMoney(r[s.key], prefix)}`
          });
        }
      });
      if (pts.length >= 2) {
        const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
        linesSvg += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />`;
      }
      linesSvg += pts
        .map((p) => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.2" fill="var(--bg-surface)" stroke="${s.color}" stroke-width="2"><title>${escapeHtml(p.tip)}</title></circle>`)
        .join('');
    }

    el.innerHTML = `
      <svg viewBox="0 0 ${w} ${h}" class="fund-fin-svg" role="img" aria-label="现金流趋势图">
        ${gridSvg}
        ${xLabels}
        ${linesSvg}
      </svg>
    `;
  }
};
