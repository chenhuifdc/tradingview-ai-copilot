/**
 * Web Batch Scanning Center Controller
 * Connects /batch.html to the server-side SQLite India Market Store (/api/batch/*).
 */

import { escapeHtml } from './sanitize.js';
import { safeStorageGet, safeStorageSet } from './clientUtils.js';

function fmtPrice(val) {
  if (val == null || !Number.isFinite(Number(val))) return '--';
  return Number(val).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtTurnover(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return '--';
  if (num >= 1e7) return `₹${(num / 1e7).toFixed(2)} Cr`;
  if (num >= 1e5) return `₹${(num / 1e5).toFixed(2)} L`;
  return `₹${num.toFixed(0)}`;
}

function fmtModeLabel(mode) {
  if (mode === 'incremental') return '日线增量同步';
  if (mode === 'regression') return '18股回归质检';
  return '分层批量扫描';
}

function fmtStatusLabel(status) {
  const map = {
    success: '已扫描',
    synced: '已同步',
    stale_scanned: '过期回退扫描',
    stale_kept: '保留历史数据',
    excluded: 'C池已排除',
    insufficient_data: '数据不足',
    running: '运行中',
    paused_429: '429限流暂停',
    completed: '已完成',
    cancelled: '已中止'
  };
  return map[status] || status || '--';
}

class BatchCenterApp {
  constructor() {
    this.activeTab = 'results';
    this.resFilter = 'ALL';
    this.poolFilter = 'ALL';
    this.poolSearch = '';
    this.overview = null;
    this.poolList = [];
    this.selectedRunId = '';
    this.selectedRunDetail = null;
    this.pollTimer = null;

    this._initTheme();
    this._bindEvents();
    this.refreshAll();
  }

  _initTheme() {
    const saved = safeStorageGet('chartcopilot_theme', 'light') || 'light';
    document.documentElement.setAttribute('data-theme', saved);
    this._updateThemeBtn(saved);
  }

  _updateThemeBtn(theme) {
    const btn = document.getElementById('btnBatchTheme');
    if (btn) btn.textContent = theme === 'dark' ? '☀ 亮色' : '☾ 暗色';
  }

  _setActionMsg(msg, isError = false) {
    const el = document.getElementById('batchActionMsg');
    if (!el) return;
    el.textContent = msg;
    el.style.color = isError ? '#f23645' : '';
  }

  _bindEvents() {
    document.getElementById('btnBatchTheme')?.addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme') || 'light';
      const next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      safeStorageSet('chartcopilot_theme', next);
      this._updateThemeBtn(next);
    });

    document.getElementById('btnBatchRefresh')?.addEventListener('click', () => this.refreshAll());

    // Job triggers
    document.getElementById('btnRunIncremental')?.addEventListener('click', () =>
      this.startJob({ mode: 'incremental', tierFilter: '' })
    );
    document.getElementById('btnRunScanA')?.addEventListener('click', () =>
      this.startJob({ mode: 'scan', tierFilter: 'A' })
    );
    document.getElementById('btnRunScanAll')?.addEventListener('click', () =>
      this.startJob({ mode: 'scan', tierFilter: '' })
    );
    document.getElementById('btnRunQaRegression')?.addEventListener('click', () =>
      this.startJob({ mode: 'regression' })
    );
    document.getElementById('btnRunQaFromTab')?.addEventListener('click', () =>
      this.startJob({ mode: 'regression' })
    );
    document.getElementById('btnCancelJob')?.addEventListener('click', () => this.cancelJob());

    // Add symbols form
    document.getElementById('poolAddForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.addSymbols();
    });

    // Tabs
    document.querySelectorAll('[data-batch-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.getAttribute('data-batch-tab') || 'results';
        this.switchTab(tab);
      });
    });

    // Run history select
    document.getElementById('runHistorySelect')?.addEventListener('change', (e) => {
      const runId = e.target.value;
      if (runId) this.loadRunDetail(runId);
    });

    // Result filters
    document.querySelectorAll('[data-res-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.resFilter = btn.getAttribute('data-res-filter') || 'ALL';
        document.querySelectorAll('[data-res-filter]').forEach((b) =>
          b.classList.toggle('active', b === btn)
        );
        this.renderScanResults();
      });
    });

    // Pool filters
    document.querySelectorAll('[data-pool-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.poolFilter = btn.getAttribute('data-pool-filter') || 'ALL';
        document.querySelectorAll('[data-pool-filter]').forEach((b) =>
          b.classList.toggle('active', b === btn)
        );
        this.renderPoolTable();
      });
    });

    document.getElementById('poolSearchInput')?.addEventListener('input', (e) => {
      this.poolSearch = String(e.target.value || '').trim().toUpperCase();
      this.renderPoolTable();
    });

    // Tier dropdown delegation
    document.getElementById('poolTableBody')?.addEventListener('change', async (e) => {
      const sel = e.target.closest('select[data-tier-symbol]');
      if (!sel) return;
      const symbol = sel.getAttribute('data-tier-symbol');
      const tier = sel.value;
      await this.updateSymbolTier(symbol, tier);
    });
  }

  switchTab(tab) {
    this.activeTab = tab;
    document.querySelectorAll('[data-batch-tab]').forEach((b) =>
      b.classList.toggle('active', b.getAttribute('data-batch-tab') === tab)
    );
    document.getElementById('tabPaneResults').hidden = tab !== 'results';
    document.getElementById('tabPanePool').hidden = tab !== 'pool';
    document.getElementById('tabPaneRegression').hidden = tab !== 'regression';
  }

  async refreshAll() {
    await Promise.all([this.loadOverview(), this.loadPool()]);
  }

  async loadOverview() {
    try {
      const res = await fetch('/api/batch/overview', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      this.overview = data;
      this.renderOverview(data);

      const runs = Array.isArray(data.recentRuns) ? data.recentRuns : [];
      if (runs.length > 0) {
        const targetId =
          (data.activeJob?.runId && runs.some((r) => r.run_id === data.activeJob.runId) && data.activeJob.runId) ||
          (this.selectedRunId && runs.some((r) => r.run_id === this.selectedRunId) && this.selectedRunId) ||
          runs[0].run_id;
        this.selectedRunId = targetId;
        await this.loadRunDetail(targetId);
      }

      if (data.activeJob && data.activeJob.status === 'running') {
        this._startPolling();
      } else {
        this._stopPolling();
      }
    } catch (err) {
      this._setActionMsg(`加载概览失败：${err.message}`, true);
    }
  }

  renderOverview(data) {
    const setText = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(val ?? '--');
    };
    setText('kpiTotalPool', data.totalPool ?? 0);
    setText('kpiDualDedup', `双上市优先 NSE: ${data.dualListedDedupCount ?? 0}`);
    setText('kpiTierA', data.tiers?.A ?? 0);
    setText('kpiTierB', data.tiers?.B ?? 0);
    setText('kpiTierC', data.tiers?.C ?? 0);
    setText('kpiSyncFresh', `${data.freshTodayCount ?? 0} / ${data.staleCount ?? 0}`);
    setText('kpiTodayDate', `IST 日期: ${data.todayIst || '--'}`);
    setText('kpiCandles', Number(data.totalStoredCandles || 0).toLocaleString('en-US'));
    setText('kpiQaCount', `固定回归样本: ${data.qaSampleCount ?? 0} 只`);

    // Active job UI
    const job = data.activeJob;
    const isRunning = Boolean(job && job.status === 'running');
    const progBox = document.getElementById('batchProgressBox');
    const btnCancel = document.getElementById('btnCancelJob');
    const jobBtns = ['btnRunIncremental', 'btnRunScanA', 'btnRunScanAll', 'btnRunQaRegression', 'btnRunQaFromTab'];
    jobBtns.forEach((id) => {
      const b = document.getElementById(id);
      if (b) b.disabled = isRunning;
    });
    if (btnCancel) btnCancel.disabled = !isRunning;

    if (job && progBox) {
      progBox.hidden = false;
      progBox.classList.toggle('is-paused', job.status === 'paused_429');
      const pct = job.total > 0 ? Math.min(100, Math.round((job.processed / job.total) * 100)) : 0;
      setText('batchProgressText', job.message || fmtStatusLabel(job.status));
      setText('batchProgressCount', `${job.processed} / ${job.total} (${pct}%)`);
      const fill = document.getElementById('batchProgressFill');
      if (fill) fill.style.width = `${pct}%`;
    } else if (progBox) {
      progBox.hidden = true;
    }

    // Run history dropdown
    const sel = document.getElementById('runHistorySelect');
    if (sel) {
      const runs = Array.isArray(data.recentRuns) ? data.recentRuns : [];
      if (!runs.length) {
        sel.innerHTML = '<option value="">暂无历史批次</option>';
      } else {
        sel.innerHTML = runs
          .map((r) => {
            const dt = String(r.started_at || '').slice(5, 16).replace('T', ' ');
            const label = `${dt} · ${fmtModeLabel(r.mode)} · 信号 ${r.signal_count}/${r.processed_count} (${fmtStatusLabel(r.status)})`;
            const selected = r.run_id === this.selectedRunId ? ' selected' : '';
            return `<option value="${escapeHtml(r.run_id)}"${selected}>${escapeHtml(label)}</option>`;
          })
          .join('');
      }
    }
  }

  async loadPool() {
    try {
      const res = await fetch('/api/batch/pool', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      this.poolList = Array.isArray(data.pool) ? data.pool : [];
      this.renderPoolTable();
    } catch (err) {
      this._setActionMsg(`加载股票池失败：${err.message}`, true);
    }
  }

  renderPoolTable() {
    const tbody = document.getElementById('poolTableBody');
    if (!tbody) return;

    const filtered = this.poolList.filter((item) => {
      if (this.poolFilter === 'QA' && !item.qa_category) return false;
      if (['A', 'B', 'C'].includes(this.poolFilter) && item.tier !== this.poolFilter) return false;
      if (this.poolSearch) {
        const hay = `${item.symbol} ${item.display_symbol} ${item.name} ${item.qa_category}`.toUpperCase();
        if (!hay.includes(this.poolSearch)) return false;
      }
      return true;
    });

    if (!filtered.length) {
      tbody.innerHTML = '<tr class="batch-empty-row"><td colspan="9">当前筛选条件下无匹配标的。</td></tr>';
      return;
    }

    tbody.innerHTML = filtered
      .map((item) => {
        const dualText = item.is_dual_listed && item.bse_symbol
          ? `保留 NSE（已去重 ${escapeHtml(item.bse_symbol)}）`
          : (item.exchange === 'BSE' ? 'BSE 独有' : 'NSE 独有');
        const flags = [];
        if (item.qa_category) flags.push(`回归：${item.qa_category}`);
        if (item.is_sme_or_t2t) flags.push('SME/T组');
        if (item.is_stale) flags.push('数据过期');
        if (item.split_anomaly) flags.push('复权异常');
        if (item.circuit_hit_count > 0) flags.push(`触板${item.circuit_hit_count}次`);
        const chartHref = `/?symbol=${encodeURIComponent(item.symbol)}&interval=1d`;

        return `
          <tr>
            <td>
              <div class="sym-main">${escapeHtml(item.display_symbol)}</div>
              <div class="sym-sub">${escapeHtml(item.symbol)} · ${escapeHtml(item.exchange)}</div>
            </td>
            <td>${escapeHtml(item.name)}</td>
            <td style="font-size:11.5px;color:var(--text-secondary);">${dualText}</td>
            <td>
              <select class="tier-select-inline tier-label-${escapeHtml(item.tier)}" data-tier-symbol="${escapeHtml(item.symbol)}">
                <option value="A"${item.tier === 'A' ? ' selected' : ''}>A 主力池</option>
                <option value="B"${item.tier === 'B' ? ' selected' : ''}>B 次级池</option>
                <option value="C"${item.tier === 'C' ? ' selected' : ''}>C 排除池</option>
              </select>
            </td>
            <td>${item.history_days ? `${item.history_days} 根` : '待同步'}</td>
            <td>${escapeHtml(fmtTurnover(item.avg_daily_turnover))}</td>
            <td>${escapeHtml(item.last_updated_date || '未同步')}</td>
            <td style="font-size:11.5px;">${flags.length ? escapeHtml(flags.join(' · ')) : '<span style="color:var(--text-muted)">常规</span>'}</td>
            <td><a href="${chartHref}" class="batch-link-btn">主图查看</a></td>
          </tr>
        `;
      })
      .join('');
  }

  async loadRunDetail(runId) {
    if (!runId) return;
    try {
      const res = await fetch(`/api/batch/runs/${encodeURIComponent(runId)}`, { cache: 'no-store' });
      if (!res.ok) return;
      const detail = await res.json();
      this.selectedRunId = runId;
      this.selectedRunDetail = detail;
      this.renderAnomalyBanner(detail.run?.anomalyAlerts || []);
      this.renderScanResults();
      this.renderRegressionDiff();
    } catch {
      // ignore transient poll error
    }
  }

  renderAnomalyBanner(alerts) {
    const banner = document.getElementById('batchAnomalyBanner');
    const list = document.getElementById('batchAnomalyList');
    if (!banner || !list) return;
    if (!Array.isArray(alerts) || !alerts.length) {
      banner.hidden = true;
      list.innerHTML = '';
      return;
    }
    banner.hidden = false;
    list.innerHTML = alerts.map((a) => `<li>${escapeHtml(a)}</li>`).join('');
  }

  renderScanResults() {
    const tbody = document.getElementById('scanResultsBody');
    const summaryEl = document.getElementById('runSummaryText');
    if (!tbody) return;

    const detail = this.selectedRunDetail;
    if (!detail || !detail.run) {
      tbody.innerHTML = '<tr class="batch-empty-row"><td colspan="10">尚未执行批量扫描，请点击「A 主力池全量扫描」或「18 股回归质检」。</td></tr>';
      return;
    }

    const r = detail.run;
    if (summaryEl) {
      summaryEl.textContent = `${fmtModeLabel(r.mode)} · ${fmtStatusLabel(r.status)} · 已处理 ${r.processed_count}/${r.total_count} · 成功 ${r.success_count} · 高分信号 ${r.signal_count} · 过期 ${r.stale_count} · 排除 ${r.excluded_count}`;
    }

    const rows = (detail.results || []).filter((item) => {
      if (this.resFilter === 'SIGNAL') return Boolean(item.has_signal);
      if (this.resFilter === 'ANOMALY') return Boolean(item.circuit_hits > 0 || item.split_anomaly);
      if (this.resFilter === 'STALE_EXCLUDED') {
        return Boolean(item.is_stale || item.status === 'excluded' || item.status === 'insufficient_data');
      }
      return true;
    });

    if (!rows.length) {
      tbody.innerHTML = '<tr class="batch-empty-row"><td colspan="10">当前筛选条件下暂无扫描记录。</td></tr>';
      return;
    }

    const poolMap = new Map(this.poolList.map((p) => [p.symbol, p]));

    tbody.innerHTML = rows
      .map((item) => {
        const meta = poolMap.get(item.symbol);
        const disp = meta?.display_symbol || item.symbol.replace(/\.(NS|BO)$/i, '');
        const name = meta?.name || '';
        const st = item.structure || {};
        const scorePct = item.top_score > 0 ? `${Math.round(item.top_score * 100)}%` : '--';
        const biasCls = item.trend_bias === 'bullish' ? 'sig-bull' : (item.trend_bias === 'bearish' ? 'sig-bear' : 'sig-neutral');
        const structText = st.bars
          ? `波段 ${st.zigzagCount ?? 0} · 趋势 ${st.trendlineCount ?? 0} · 通道 ${st.channelCount ?? 0}`
          : '--';

        const notes = [];
        if (item.ai_summary) notes.push(item.ai_summary);
        if (item.error_msg) notes.push(item.error_msg);
        if (item.split_anomaly) notes.push('⚠ 检测到>40%复权跳变');
        if (item.circuit_hits >= 3) notes.push(`⚠ 近期触板${item.circuit_hits}次`);
        if (item.is_stale) notes.push('使用本地历史缓存');

        const chartHref = `/?symbol=${encodeURIComponent(item.symbol)}&interval=1d&autoAnalyze=1`;
        return `
          <tr>
            <td>
              <div class="sym-main">${escapeHtml(disp)}</div>
              <div class="sym-sub">${escapeHtml(name || item.symbol)}</div>
            </td>
            <td><span class="tier-label-${escapeHtml(item.tier)}">${escapeHtml(item.tier)} 池</span></td>
            <td>${escapeHtml(fmtStatusLabel(item.status))}</td>
            <td class="${biasCls}">${escapeHtml(item.top_pattern || (item.has_signal ? '关键位临界' : '--'))}</td>
            <td>${escapeHtml(scorePct)}</td>
            <td>${escapeHtml(fmtPrice(item.support_price))}</td>
            <td>${escapeHtml(fmtPrice(item.resistance_price))}</td>
            <td style="font-size:11.5px;color:var(--text-secondary);">${escapeHtml(structText)}</td>
            <td style="font-size:11.5px;max-width:260px;">${escapeHtml(notes.join('；') || '--')}</td>
            <td><a href="${chartHref}" class="batch-link-btn">主图画线</a></td>
          </tr>
        `;
      })
      .join('');
  }

  renderRegressionDiff() {
    const tbody = document.getElementById('qaDiffBody');
    if (!tbody) return;
    const detail = this.selectedRunDetail;
    const diff = detail?.regressionDiff || [];

    if (!diff.length) {
      if (detail?.run?.mode === 'regression' && detail.results?.length) {
        tbody.innerHTML = detail.results
          .map((item) => {
            const chartHref = `/?symbol=${encodeURIComponent(item.symbol)}&interval=1d&autoAnalyze=1`;
            return `
              <tr>
                <td class="sym-main">${escapeHtml(item.symbol)}</td>
                <td style="color:var(--text-muted)">首次基准</td>
                <td>${escapeHtml(item.top_pattern || '无')}</td>
                <td>--</td>
                <td>${item.top_score > 0 ? `${Math.round(item.top_score * 100)}%` : '--'}</td>
                <td class="sig-bull">已建立基线</td>
                <td><a href="${chartHref}" class="batch-link-btn">主图复核</a></td>
              </tr>
            `;
          })
          .join('');
      } else {
        tbody.innerHTML = '<tr class="batch-empty-row"><td colspan="7">执行「18 股回归质检」后在此查看逐股基准与漂移对比。</td></tr>';
      }
      return;
    }

    tbody.innerHTML = diff
      .map((row) => {
        const chartHref = `/?symbol=${encodeURIComponent(row.symbol)}&interval=1d&autoAnalyze=1`;
        const prevPct = row.prevScore > 0 ? `${Math.round(row.prevScore * 100)}%` : '--';
        const curPct = row.curScore > 0 ? `${Math.round(row.curScore * 100)}%` : '--';
        const statusHtml = row.changed
          ? '<span class="warn-txt">形态或得分漂移，需人工复核</span>'
          : '<span class="sig-bull">结构稳定一致</span>';
        return `
          <tr>
            <td class="sym-main">${escapeHtml(row.symbol)}</td>
            <td>${escapeHtml(row.prevPattern)}</td>
            <td>${escapeHtml(row.curPattern)}</td>
            <td>${escapeHtml(prevPct)}</td>
            <td>${escapeHtml(curPct)}</td>
            <td>${statusHtml}</td>
            <td><a href="${chartHref}" class="batch-link-btn">主图复核</a></td>
          </tr>
        `;
      })
      .join('');
  }

  async startJob(payload) {
    try {
      this._setActionMsg('正在启动后台批量任务...');
      const res = await fetch('/api/batch/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok || !data.started) {
        this._setActionMsg(data.reason || data.error || '无法启动任务（可能有任务正在运行）', true);
        return;
      }
      this.selectedRunId = data.runId;
      this._setActionMsg(`任务已启动（批次 ${data.runId}）`);
      if (payload.mode === 'regression') {
        this.switchTab('regression');
      } else {
        this.switchTab('results');
      }
      await this.loadOverview();
      this._startPolling();
    } catch (err) {
      this._setActionMsg(`启动失败：${err.message}`, true);
    }
  }

  async cancelJob() {
    try {
      await fetch('/api/batch/cancel', { method: 'POST' });
      this._setActionMsg('已发送安全中止指令，等待当前标的完成...');
      await this.loadOverview();
    } catch (err) {
      this._setActionMsg(`中止失败：${err.message}`, true);
    }
  }

  async addSymbols() {
    const input = document.getElementById('poolAddInput');
    const tierSel = document.getElementById('poolAddTier');
    const raw = String(input?.value || '').trim();
    if (!raw) {
      this._setActionMsg('请输入至少一个股票代码', true);
      return;
    }
    const symbols = raw.split(/[\s,，;；\n]+/).map((s) => s.trim()).filter(Boolean);
    const tier = tierSel?.value || 'A';

    try {
      const res = await fetch('/api/batch/pool/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbols, tier })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (input) input.value = '';
      const parts = [];
      if (data.added?.length) parts.push(`已加入 ${data.added.length} 只（${data.added.join(', ')}）`);
      if (data.deduplicatedBse?.length) parts.push(`已自动去重 BSE 双上市 ${data.deduplicatedBse.join(', ')}`);
      if (!parts.length) parts.push('所输入标的已在股票池中');
      this._setActionMsg(parts.join('；'));
      await this.refreshAll();
    } catch (err) {
      this._setActionMsg(`加入股票池失败：${err.message}`, true);
    }
  }

  async updateSymbolTier(symbol, tier) {
    try {
      const res = await fetch('/api/batch/pool/tier', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol, tier })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '更新失败');
      this._setActionMsg(`已将 ${symbol} 调整至 ${tier} 池`);
      await this.refreshAll();
    } catch (err) {
      this._setActionMsg(`更新层级失败：${err.message}`, true);
    }
  }

  _startPolling() {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(async () => {
      await this.loadOverview();
      if (!this.overview?.activeJob || this.overview.activeJob.status !== 'running') {
        this._stopPolling();
        await this.loadPool();
      }
    }, 1800);
  }

  _stopPolling() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}

window.__batchCenter = new BatchCenterApp();
