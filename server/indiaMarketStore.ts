/**
 * Server-Side Local SQLite Market Store & Tiered India Batch Scanning Engine
 *
 * Implements the complete Indian market architecture:
 * - Local SQLite persistence via Node 22 built-in `node:sqlite` (zero native rebuilds)
 * - NSE / BSE dual-listing deduplication (NSE `.NS` preferred, BSE-only `.BO` retained)
 * - Stock pool tiering (A: Primary Liquid, B: Secondary Moderate, C: Excluded/SME/T2T)
 * - 18 fixed Indian QA regression samples across 7 representative market regimes
 * - Daily incremental updater: fetches recent overlapping bars, checks split/dividend
 *   retroactive adjustment drift & >±40% unexplained jumps, randomized rate-limit delay,
 *   immediate HTTP 429 pause & checkpoint resume, stale-data fallback on error
 * - Tiered deterministic pattern scan (ZigZag + Trendlines + Parallel Channels + S/R +
 *   Strict High-Confidence Patterns) with 20-run rolling anomaly alerting
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { marketService, type Candle } from './marketService.ts';
import { runPatternRuleEngine, detectIndiaMarketAnomalies } from '../public/js/patternEngine.js';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: any };

export type PoolTier = 'A' | 'B' | 'C';

export interface StockPoolEntry {
  symbol: string;
  display_symbol: string;
  name: string;
  exchange: string;
  is_dual_listed: number;
  bse_symbol: string;
  tier: PoolTier;
  tick_size: number;
  is_sme_or_t2t: number;
  qa_category: string;
  avg_daily_turnover: number;
  history_days: number;
  last_updated_date: string;
  is_stale: number;
  split_anomaly: number;
  circuit_hit_count: number;
  notes: string;
}

interface SeedStockDef {
  symbol: string;
  displaySymbol: string;
  name: string;
  exchange: 'NSE' | 'BSE';
  isDualListed: boolean;
  bseSymbol?: string;
  tier: PoolTier;
  tickSize?: number;
  isSmeOrT2T?: boolean;
  qaCategory?: string;
  notes?: string;
}

// Curated Indian NSE/BSE stock universe including 18 fixed QA regression samples
// spanning all 7 market archetypes specified for India market quality verification
const INITIAL_INDIA_UNIVERSE: SeedStockDef[] = [
  // === 1. 大盘蓝筹 (QA Regression) ===
  { symbol: 'RELIANCE.NS', displaySymbol: 'RELIANCE', name: '信实工业', exchange: 'NSE', isDualListed: true, bseSymbol: 'RELIANCE.BO', tier: 'A', qaCategory: '大盘蓝筹' },
  { symbol: 'TCS.NS', displaySymbol: 'TCS', name: '塔塔咨询服务', exchange: 'NSE', isDualListed: true, bseSymbol: 'TCS.BO', tier: 'A', qaCategory: '大盘蓝筹' },
  { symbol: 'HDFCBANK.NS', displaySymbol: 'HDFCBANK', name: 'HDFC 银行', exchange: 'NSE', isDualListed: true, bseSymbol: 'HDFCBANK.BO', tier: 'A', qaCategory: '大盘蓝筹' },
  { symbol: 'INFY.NS', displaySymbol: 'INFY', name: '印孚瑟斯', exchange: 'NSE', isDualListed: true, bseSymbol: 'INFY.BO', tier: 'A', qaCategory: '大盘蓝筹' },

  // === 2. 中小盘高波动 (QA Regression) ===
  { symbol: 'PRAJIND.NS', displaySymbol: 'PRAJIND', name: 'Praj 工业工程', exchange: 'NSE', isDualListed: true, bseSymbol: 'PRAJIND.BO', tier: 'A', qaCategory: '中小盘高波动' },
  { symbol: 'IRFC.NS', displaySymbol: 'IRFC', name: '印度铁路金融', exchange: 'NSE', isDualListed: true, bseSymbol: 'IRFC.BO', tier: 'A', qaCategory: '中小盘高波动' },
  { symbol: 'RVNL.NS', displaySymbol: 'RVNL', name: '印度铁路发展', exchange: 'NSE', isDualListed: true, bseSymbol: 'RVNL.BO', tier: 'A', qaCategory: '中小盘高波动' },
  { symbol: 'BHEL.NS', displaySymbol: 'BHEL', name: '印度重型电气', exchange: 'NSE', isDualListed: true, bseSymbol: 'BHEL.BO', tier: 'A', qaCategory: '中小盘高波动' },

  // === 3. 近期拆股/送股样本 (QA Regression) ===
  { symbol: 'VBL.NS', displaySymbol: 'VBL', name: 'Varun 饮料', exchange: 'NSE', isDualListed: true, bseSymbol: 'VBL.BO', tier: 'A', qaCategory: '拆股送股复权' },
  { symbol: 'TRENT.NS', displaySymbol: 'TRENT', name: '塔塔零售 Trent', exchange: 'NSE', isDualListed: true, bseSymbol: 'TRENT.BO', tier: 'A', qaCategory: '拆股送股复权' },
  { symbol: 'BEL.NS', displaySymbol: 'BEL', name: '巴拉特电子', exchange: 'NSE', isDualListed: true, bseSymbol: 'BEL.BO', tier: 'A', qaCategory: '拆股送股复权' },

  // === 4. 频繁触及涨跌停/高弹性小盘 (QA Regression) ===
  { symbol: 'ALKALI.NS', displaySymbol: 'ALKALI', name: 'Alkali Metals', exchange: 'NSE', isDualListed: true, bseSymbol: 'ALKALI.BO', tier: 'B', qaCategory: '触板高弹性小盘' },
  { symbol: 'SUZLON.NS', displaySymbol: 'SUZLON', name: '苏司兰能源', exchange: 'NSE', isDualListed: true, bseSymbol: 'SUZLON.BO', tier: 'B', qaCategory: '触板高弹性小盘' },
  { symbol: 'IDEA.NS', displaySymbol: 'IDEA', name: '沃达丰印度', exchange: 'NSE', isDualListed: true, bseSymbol: 'IDEA.BO', tier: 'B', qaCategory: '触板高弹性小盘' },

  // === 5. 低波动横盘蓝筹 (QA Regression) ===
  { symbol: 'ITC.NS', displaySymbol: 'ITC', name: 'ITC 消费集团', exchange: 'NSE', isDualListed: true, bseSymbol: 'ITC.BO', tier: 'A', qaCategory: '低波动横盘' },
  { symbol: 'HINDUNILVR.NS', displaySymbol: 'HINDUNILVR', name: '印度联合利华', exchange: 'NSE', isDualListed: true, bseSymbol: 'HINDUNILVR.BO', tier: 'A', qaCategory: '低波动横盘' },

  // === 6. 次新股/上市较短 (QA Regression) ===
  { symbol: 'TATATECH.NS', displaySymbol: 'TATATECH', name: '塔塔科技', exchange: 'NSE', isDualListed: true, bseSymbol: 'TATATECH.BO', tier: 'B', qaCategory: '次新上市样本' },
  { symbol: 'IREDA.NS', displaySymbol: 'IREDA', name: '印度新能源开发', exchange: 'NSE', isDualListed: true, bseSymbol: 'IREDA.BO', tier: 'B', qaCategory: '次新上市样本' },

  // === 7. 扩展 A 主力池（核心 Nifty 活跃股） ===
  { symbol: 'ICICIBANK.NS', displaySymbol: 'ICICIBANK', name: 'ICICI 银行', exchange: 'NSE', isDualListed: true, bseSymbol: 'ICICIBANK.BO', tier: 'A' },
  { symbol: 'SBIN.NS', displaySymbol: 'SBIN', name: '印度国家银行', exchange: 'NSE', isDualListed: true, bseSymbol: 'SBIN.BO', tier: 'A' },
  { symbol: 'BHARTIARTL.NS', displaySymbol: 'BHARTIARTL', name: '巴蒂电信', exchange: 'NSE', isDualListed: true, bseSymbol: 'BHARTIARTL.BO', tier: 'A' },
  { symbol: 'LT.NS', displaySymbol: 'LT', name: '拉森特博洛', exchange: 'NSE', isDualListed: true, bseSymbol: 'LT.BO', tier: 'A' },
  { symbol: 'SUNPHARMA.NS', displaySymbol: 'SUNPHARMA', name: '太阳药业', exchange: 'NSE', isDualListed: true, bseSymbol: 'SUNPHARMA.BO', tier: 'A' },
  { symbol: 'MARUTI.NS', displaySymbol: 'MARUTI', name: '马鲁蒂铃木', exchange: 'NSE', isDualListed: true, bseSymbol: 'MARUTI.BO', tier: 'A' },
  { symbol: 'TATAMOTORS.NS', displaySymbol: 'TATAMOTORS', name: '塔塔汽车', exchange: 'NSE', isDualListed: true, bseSymbol: 'TATAMOTORS.BO', tier: 'A' },
  { symbol: 'TATASTEEL.NS', displaySymbol: 'TATASTEEL', name: '塔塔钢铁', exchange: 'NSE', isDualListed: true, bseSymbol: 'TATASTEEL.BO', tier: 'A' },
  { symbol: 'HAL.NS', displaySymbol: 'HAL', name: '印度斯坦航空', exchange: 'NSE', isDualListed: true, bseSymbol: 'HAL.BO', tier: 'A' },
  { symbol: 'ZYDUSLIFE.NS', displaySymbol: 'ZYDUSLIFE', name: 'Zydus 生命科学', exchange: 'NSE', isDualListed: true, bseSymbol: 'ZYDUSLIFE.BO', tier: 'A' },
  { symbol: 'MARICO.NS', displaySymbol: 'MARICO', name: 'Marico 日化', exchange: 'NSE', isDualListed: true, bseSymbol: 'MARICO.BO', tier: 'A' },
  { symbol: 'BLUESTARCO.NS', displaySymbol: 'BLUESTARCO', name: '蓝星机电', exchange: 'NSE', isDualListed: true, bseSymbol: 'BLUESTARCO.BO', tier: 'A' },

  // === 8. B 次级池（中等流动性） ===
  { symbol: 'KIRLOSENG.NS', displaySymbol: 'KIRLOSENG', name: 'Kirloskar 油机', exchange: 'NSE', isDualListed: true, bseSymbol: 'KIRLOSENG.BO', tier: 'B' },
  { symbol: 'EQUITASBNK.NS', displaySymbol: 'EQUITASBNK', name: 'Equitas 小微银行', exchange: 'NSE', isDualListed: true, bseSymbol: 'EQUITASBNK.BO', tier: 'B' },
  { symbol: 'FIVESTAR.NS', displaySymbol: 'FIVESTAR', name: 'Five-Star 金融', exchange: 'NSE', isDualListed: true, bseSymbol: 'FIVESTAR.BO', tier: 'B' },
  { symbol: 'SCI.NS', displaySymbol: 'SCI', name: '印度航运公司', exchange: 'NSE', isDualListed: true, bseSymbol: 'SCI.BO', tier: 'B' },

  // === 9. C 排除池（SME / T 组 / 低流动性默认不画线） ===
  { symbol: 'SME_SAMPLE.BO', displaySymbol: 'SME_T2T', name: 'BSE-SME T组低流动性示例', exchange: 'BSE', isDualListed: false, tier: 'C', isSmeOrT2T: true, notes: 'SME/T组低流动性，默认排除不画线' }
];

function getTodayIsoDate(): string {
  // Indian IST date (UTC+5:30)
  const istMs = Date.now() + 5.5 * 3600 * 1000;
  return new Date(istMs).toISOString().slice(0, 10);
}

/**
 * Deduplicate raw symbol list: if both XXX.NS and XXX.BO exist, keep only XXX.NS.
 */
export function deduplicateIndiaSymbols(rawList: string[]): { canonical: string[]; deduplicatedBse: string[] } {
  const cleaned = rawList
    .map((s) => String(s || '').trim().toUpperCase())
    .filter(Boolean);
  const nseBases = new Set<string>();
  for (const sym of cleaned) {
    if (sym.endsWith('.NS')) nseBases.add(sym.slice(0, -3));
  }
  const canonical: string[] = [];
  const deduplicatedBse: string[] = [];
  const seen = new Set<string>();
  for (const sym of cleaned) {
    if (sym.endsWith('.BO') && nseBases.has(sym.slice(0, -3))) {
      deduplicatedBse.push(sym);
      continue;
    }
    if (!seen.has(sym)) {
      seen.add(sym);
      canonical.push(sym);
    }
  }
  return { canonical, deduplicatedBse };
}

class IndiaMarketStore {
  private db: any;
  private dbPath: string;
  private activeJob: {
    runId: string;
    mode: 'incremental' | 'scan' | 'regression';
    status: 'running' | 'paused_429' | 'completed' | 'cancelled';
    total: number;
    processed: number;
    currentSymbol: string;
    message: string;
    cancelled: boolean;
  } | null = null;

  constructor() {
    const dataDir = path.join(process.cwd(), 'data');
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    this.dbPath = path.join(dataDir, 'india_market_store.sqlite');
    this.db = new DatabaseSync(this.dbPath);
    this._initSchema();
    this._seedPoolIfEmpty();
  }

  private _initSchema() {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS stock_pool (
        symbol TEXT PRIMARY KEY,
        display_symbol TEXT NOT NULL,
        name TEXT NOT NULL,
        exchange TEXT NOT NULL DEFAULT 'NSE',
        is_dual_listed INTEGER NOT NULL DEFAULT 1,
        bse_symbol TEXT NOT NULL DEFAULT '',
        tier TEXT NOT NULL DEFAULT 'A',
        tick_size REAL NOT NULL DEFAULT 0.05,
        is_sme_or_t2t INTEGER NOT NULL DEFAULT 0,
        qa_category TEXT NOT NULL DEFAULT '',
        avg_daily_turnover REAL NOT NULL DEFAULT 0,
        history_days INTEGER NOT NULL DEFAULT 0,
        last_updated_date TEXT NOT NULL DEFAULT '',
        is_stale INTEGER NOT NULL DEFAULT 0,
        split_anomaly INTEGER NOT NULL DEFAULT 0,
        circuit_hit_count INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS daily_candles (
        symbol TEXT NOT NULL,
        time INTEGER NOT NULL,
        open REAL NOT NULL,
        high REAL NOT NULL,
        low REAL NOT NULL,
        close REAL NOT NULL,
        volume REAL NOT NULL DEFAULT 0,
        PRIMARY KEY (symbol, time)
      );
      CREATE INDEX IF NOT EXISTS idx_daily_candles_sym ON daily_candles(symbol, time);

      CREATE TABLE IF NOT EXISTS batch_runs (
        run_id TEXT PRIMARY KEY,
        started_at TEXT NOT NULL,
        finished_at TEXT NOT NULL DEFAULT '',
        mode TEXT NOT NULL,
        status TEXT NOT NULL,
        total_count INTEGER NOT NULL DEFAULT 0,
        processed_count INTEGER NOT NULL DEFAULT 0,
        success_count INTEGER NOT NULL DEFAULT 0,
        signal_count INTEGER NOT NULL DEFAULT 0,
        stale_count INTEGER NOT NULL DEFAULT 0,
        excluded_count INTEGER NOT NULL DEFAULT 0,
        failed_count INTEGER NOT NULL DEFAULT 0,
        anomaly_alerts_json TEXT NOT NULL DEFAULT '[]',
        pattern_counts_json TEXT NOT NULL DEFAULT '{}',
        checkpoint_cursor TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS batch_scan_results (
        run_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        tier TEXT NOT NULL DEFAULT 'A',
        status TEXT NOT NULL,
        is_stale INTEGER NOT NULL DEFAULT 0,
        split_anomaly INTEGER NOT NULL DEFAULT 0,
        circuit_hits INTEGER NOT NULL DEFAULT 0,
        has_signal INTEGER NOT NULL DEFAULT 0,
        top_pattern TEXT NOT NULL DEFAULT '',
        top_score REAL NOT NULL DEFAULT 0,
        support_price REAL,
        resistance_price REAL,
        trend_bias TEXT NOT NULL DEFAULT 'neutral',
        ai_summary TEXT NOT NULL DEFAULT '',
        structure_json TEXT NOT NULL DEFAULT '{}',
        error_msg TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL,
        PRIMARY KEY (run_id, symbol)
      );
    `);
  }

  private _seedPoolIfEmpty() {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM stock_pool').get();
    if (row && Number(row.cnt) > 0) return;

    const ins = this.db.prepare(`
      INSERT OR IGNORE INTO stock_pool (
        symbol, display_symbol, name, exchange, is_dual_listed, bse_symbol,
        tier, tick_size, is_sme_or_t2t, qa_category, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const s of INITIAL_INDIA_UNIVERSE) {
      ins.run(
        s.symbol,
        s.displaySymbol,
        s.name,
        s.exchange,
        s.isDualListed ? 1 : 0,
        s.bseSymbol || '',
        s.tier,
        s.tickSize ?? 0.05,
        s.isSmeOrT2T ? 1 : 0,
        s.qaCategory || '',
        s.notes || ''
      );
    }
  }

  public getPool(tierFilter?: string): StockPoolEntry[] {
    let rows: StockPoolEntry[];
    if (tierFilter && ['A', 'B', 'C'].includes(tierFilter)) {
      rows = this.db.prepare('SELECT * FROM stock_pool WHERE tier = ? ORDER BY qa_category DESC, symbol ASC').all(tierFilter);
    } else if (tierFilter === 'QA') {
      rows = this.db.prepare("SELECT * FROM stock_pool WHERE qa_category != '' ORDER BY qa_category ASC, symbol ASC").all();
    } else {
      rows = this.db.prepare('SELECT * FROM stock_pool ORDER BY tier ASC, qa_category DESC, symbol ASC').all();
    }
    return rows;
  }

  public addSymbolsToPool(rawSymbols: string[], defaultTier: PoolTier = 'A'): { added: string[]; deduplicatedBse: string[] } {
    const validSymbolRe = /^[A-Z0-9._&-]{1,24}$/;
    const normalized = rawSymbols
      .slice(0, 200)
      .map((s) => String(s || '').trim().toUpperCase())
      .filter((s) => Boolean(s) && validSymbolRe.test(s))
      .map((s) => (s.includes('.') ? s : `${s}.NS`));
    const { canonical, deduplicatedBse } = deduplicateIndiaSymbols(normalized);

    const ins = this.db.prepare(`
      INSERT OR IGNORE INTO stock_pool (
        symbol, display_symbol, name, exchange, is_dual_listed, bse_symbol, tier, tick_size
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0.05)
    `);
    const findExisting = this.db.prepare('SELECT symbol FROM stock_pool WHERE symbol = ?');
    const added: string[] = [];
    const extraDeduped: string[] = [...deduplicatedBse];

    this.db.exec('BEGIN');
    try {
      for (const sym of canonical) {
        if (sym.endsWith('.BO')) {
          const nseCounterpart = `${sym.slice(0, -3)}.NS`;
          const hasNse = findExisting.get(nseCounterpart);
          if (hasNse) {
            extraDeduped.push(sym);
            continue;
          }
        }
        const existing = findExisting.get(sym);
        if (existing) continue;
        const isBse = sym.endsWith('.BO');
        const disp = sym.replace(/\.(NS|BO)$/i, '');
        ins.run(sym, disp, disp, isBse ? 'BSE' : 'NSE', isBse ? 0 : 1, isBse ? sym : `${disp}.BO`, defaultTier);
        added.push(sym);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return { added, deduplicatedBse: extraDeduped };
  }

  public updateSymbolTier(symbol: string, tier: PoolTier, isSmeOrT2T?: boolean) {
    const sym = String(symbol || '').trim().toUpperCase();
    if (!sym || !['A', 'B', 'C'].includes(tier)) return false;
    if (typeof isSmeOrT2T === 'boolean') {
      this.db.prepare('UPDATE stock_pool SET tier = ?, is_sme_or_t2t = ? WHERE symbol = ?').run(tier, isSmeOrT2T ? 1 : 0, sym);
    } else {
      this.db.prepare('UPDATE stock_pool SET tier = ? WHERE symbol = ?').run(tier, sym);
    }
    return true;
  }

  public getStoredCandles(symbol: string, limit = 600): Candle[] {
    const rows = this.db
      .prepare('SELECT time, open, high, low, close, volume FROM daily_candles WHERE symbol = ? ORDER BY time ASC')
      .all(symbol);
    if (!rows || !rows.length) return [];
    return rows.slice(-limit);
  }

  private _upsertCandles(symbol: string, candles: Candle[], replaceAll = false) {
    this.db.exec('BEGIN');
    try {
      if (replaceAll) {
        this.db.prepare('DELETE FROM daily_candles WHERE symbol = ?').run(symbol);
      }
      const stmt = this.db.prepare(`
        INSERT OR REPLACE INTO daily_candles (symbol, time, open, high, low, close, volume)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const c of candles) {
        if (!c || !Number.isFinite(c.time) || !Number.isFinite(c.close)) continue;
        stmt.run(symbol, Math.floor(c.time), c.open, c.high, c.low, c.close, c.volume || 0);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * Auto-classify tier (A / B / C) from real historical depth, turnover, and SME flags.
   */
  private _recomputeMetricsAndTier(entry: StockPoolEntry, candles: Candle[]) {
    const recent20 = candles.slice(-20);
    const avgTurnover = recent20.length
      ? recent20.reduce((s, c) => s + (c.close || 0) * (c.volume || 0), 0) / recent20.length
      : 0;
    const historyDays = candles.length;
    const anomalies = detectIndiaMarketAnomalies(candles);

    let tier: PoolTier = entry.tier;
    if (entry.is_sme_or_t2t) {
      tier = 'C';
    } else if (historyDays < 60 || avgTurnover < 5_000_000) {
      // < 60 trading days or < ₹5M avg daily turnover -> Tier C unless explicitly QA sample
      tier = entry.qa_category ? 'B' : 'C';
    } else if (entry.exchange === 'NSE' && historyDays >= 450 && avgTurnover >= 100_000_000) {
      // NSE, ~2 years history, >= ₹10 Cr daily turnover -> Tier A
      tier = 'A';
    } else {
      tier = 'B';
    }

    this.db.prepare(`
      UPDATE stock_pool
      SET avg_daily_turnover = ?, history_days = ?, tier = ?,
          split_anomaly = ?, circuit_hit_count = ?
      WHERE symbol = ?
    `).run(
      Math.round(avgTurnover),
      historyDays,
      tier,
      anomalies.splitAnomaly ? 1 : 0,
      anomalies.circuitHits,
      entry.symbol
    );

    return { avgTurnover, historyDays, tier, anomalies };
  }

  /**
   * Incremental daily sync for a single stock:
   * - Checks if already fresh today
   * - Fetches overlapping recent bars; compares close values against SQLite for split/dividend drift
   * - If drift > 1.5% or DB has < 60 bars, performs full 5y backfill
   */
  private async _syncSingleSymbol(entry: StockPoolEntry, forceFull = false): Promise<{
    status: 'fresh' | 'updated' | 'refilled' | 'excluded' | 'stale' | 'rate_limited';
    bars: number;
    splitDrift: boolean;
    error?: string;
  }> {
    if (entry.tier === 'C' && entry.is_sme_or_t2t) {
      return { status: 'excluded', bars: entry.history_days, splitDrift: false };
    }

    const today = getTodayIsoDate();
    const existing = this.getStoredCandles(entry.symbol, 1500);
    if (!forceFull && entry.last_updated_date === today && existing.length >= 60 && !entry.is_stale) {
      return { status: 'fresh', bars: existing.length, splitDrift: false };
    }

    try {
      let splitDrift = false;
      if (existing.length >= 60 && !forceFull) {
        // Incremental fetch: pull recent 1mo (~20 bars) for 5+ bar overlap verification
        const inc = await marketService.getKlines(entry.symbol, '1d', '1mo');
        if (inc?.meta?.source === 'simulated') {
          throw new Error('UPSTREAM_FALLBACK_SIMULATED');
        }
        const recentBars: Candle[] = inc?.candles || [];
        if (recentBars.length < 3) {
          throw new Error('EMPTY_INCREMENTAL_BARS');
        }

        // Overlap check for split/bonus retroactive adjustment drift
        const existingByDay = new Map<string, number>();
        for (const c of existing.slice(-40)) {
          existingByDay.set(new Date(c.time * 1000).toISOString().slice(0, 10), c.close);
        }
        for (const b of recentBars.slice(0, -1)) {
          const dk = new Date(b.time * 1000).toISOString().slice(0, 10);
          const oldClose = existingByDay.get(dk);
          if (oldClose && oldClose > 0) {
            const driftPct = Math.abs(b.close - oldClose) / oldClose;
            if (driftPct > 0.015) {
              splitDrift = true;
              break;
            }
          }
        }

        if (!splitDrift) {
          this._upsertCandles(entry.symbol, recentBars, false);
          const merged = this.getStoredCandles(entry.symbol, 1500);
          this._recomputeMetricsAndTier(entry, merged);
          this.db.prepare('UPDATE stock_pool SET last_updated_date = ?, is_stale = 0 WHERE symbol = ?').run(today, entry.symbol);
          return { status: 'updated', bars: merged.length, splitDrift: false };
        }
      }

      // Full backfill (first time OR split/adjustment drift detected)
      const full = await marketService.getKlines(entry.symbol, '1d', '5y');
      if (full?.meta?.source === 'simulated' || !Array.isArray(full?.candles) || full.candles.length < 15) {
        throw new Error('FULL_BACKFILL_UNAVAILABLE');
      }
      this._upsertCandles(entry.symbol, full.candles, true);
      this._recomputeMetricsAndTier(entry, full.candles);
      this.db
        .prepare('UPDATE stock_pool SET last_updated_date = ?, is_stale = 0, split_anomaly = ? WHERE symbol = ?')
        .run(today, splitDrift ? 1 : 0, entry.symbol);
      return { status: 'refilled', bars: full.candles.length, splitDrift };
    } catch (err: any) {
      const msg = String(err?.message || 'Sync error');
      if (/429|rate.?limit|too many/i.test(msg)) {
        return { status: 'rate_limited', bars: existing.length, splitDrift: false, error: msg };
      }
      // Keep prior stored data intact and mark stale instead of drawing corrupt charts
      this.db.prepare('UPDATE stock_pool SET is_stale = 1 WHERE symbol = ?').run(entry.symbol);
      return { status: 'stale', bars: existing.length, splitDrift: false, error: msg };
    }
  }

  /**
   * Compute 20-run rolling anomaly alerts (e.g., W-bottom count > 3x 20-run average or empty surge).
   */
  private _evaluateBatchAnomalies(
    currentPatternCounts: Record<string, number>,
    staleCount: number,
    failedCount: number,
    totalCount: number
  ): Array<{ level: 'warn' | 'critical'; code: string; message: string }> {
    const alerts: Array<{ level: 'warn' | 'critical'; code: string; message: string }> = [];
    const pastRuns = this.db
      .prepare("SELECT pattern_counts_json, stale_count, failed_count, total_count FROM batch_runs WHERE status = 'completed' ORDER BY started_at DESC LIMIT 20")
      .all();

    if (totalCount > 0) {
      const badRatio = (staleCount + failedCount) / totalCount;
      if (badRatio >= 0.25) {
        alerts.push({
          level: 'critical',
          code: 'DATA_STALE_SURGE',
          message: `本批次异常/过期标的占比达 ${(badRatio * 100).toFixed(1)}%（${staleCount + failedCount}/${totalCount}），请检查上游行情接口限流或网络状态。`
        });
      }
    }

    if (pastRuns.length >= 3) {
      const sums: Record<string, number> = {};
      for (const r of pastRuns) {
        try {
          const parsed = JSON.parse(r.pattern_counts_json || '{}');
          for (const [k, v] of Object.entries(parsed)) {
            sums[k] = (sums[k] || 0) + Number(v || 0);
          }
        } catch { /* ignore */ }
      }
      for (const [patType, count] of Object.entries(currentPatternCounts)) {
        const avg = (sums[patType] || 0) / pastRuns.length;
        if (count >= 3 && avg > 0 && count > avg * 3) {
          alerts.push({
            level: 'warn',
            code: 'PATTERN_SPIKE_3X',
            message: `形态 ${patType} 今日检出 ${count} 次，超过近 ${pastRuns.length} 批均值（${avg.toFixed(1)}）3 倍，建议人工复核数据复权质量。`
          });
        }
      }
    }
    return alerts;
  }

  /**
   * Start background Incremental Sync + Tiered Pattern Scan (or 18-stock QA Regression).
   */
  public startBatchJob(options: {
    mode?: 'incremental' | 'scan' | 'regression';
    tierFilter?: string;
    delayMs?: number;
    maxSymbols?: number;
  } = {}): { started: boolean; runId?: string; error?: string } {
    if (this.activeJob && this.activeJob.status === 'running') {
      return { started: false, error: '当前已有批扫任务正在运行，请等待完成或先取消。' };
    }

    const mode = options.mode || 'scan';
    const tierFilter = mode === 'regression' ? 'QA' : (options.tierFilter || '');
    const pool = this.getPool(tierFilter).slice(0, options.maxSymbols || 60);
    const runId = `run_${mode}_${Date.now()}`;
    const startedAt = new Date().toISOString();

    this.db.prepare(`
      INSERT INTO batch_runs (run_id, started_at, mode, status, total_count)
      VALUES (?, ?, ?, 'running', ?)
    `).run(runId, startedAt, mode, pool.length);

    this.activeJob = {
      runId,
      mode,
      status: 'running',
      total: pool.length,
      processed: 0,
      currentSymbol: '',
      message: '正在初始化批扫任务...',
      cancelled: false
    };

    const baseDelay = Math.max(300, Math.min(4000, Number(options.delayMs ?? 1200)));

    // Execute asynchronously without blocking HTTP response
    void (async () => {
      let successCount = 0;
      let signalCount = 0;
      let staleCount = 0;
      let excludedCount = 0;
      let failedCount = 0;
      let consecutiveRateLimits = 0;
      const patternCounts: Record<string, number> = {};
      const insertResult = this.db.prepare(`
        INSERT OR REPLACE INTO batch_scan_results (
          run_id, symbol, tier, status, is_stale, split_anomaly, circuit_hits,
          has_signal, top_pattern, top_score, support_price, resistance_price,
          trend_bias, ai_summary, structure_json, error_msg, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (let i = 0; i < pool.length; i++) {
        const entry = pool[i];
        if (!this.activeJob || this.activeJob.cancelled) {
          this.db.prepare("UPDATE batch_runs SET status = 'cancelled', finished_at = ?, processed_count = ?, checkpoint_cursor = ? WHERE run_id = ?")
            .run(new Date().toISOString(), i, entry.symbol, runId);
          if (this.activeJob) this.activeJob.status = 'cancelled';
          return;
        }

        this.activeJob.currentSymbol = entry.symbol;
        this.activeJob.message = `正在处理 ${entry.display_symbol} (${entry.tier}池) [${i + 1}/${pool.length}]`;

        // Tier C Excluded Pool -> never draw lines
        if (entry.tier === 'C') {
          excludedCount++;
          insertResult.run(
            runId, entry.symbol, 'C', 'excluded', 0, entry.split_anomaly, entry.circuit_hit_count,
            0, '', 0, null, null, 'neutral', '', '{}', 'C排除池：低流动性或SME/T组，跳过画线', new Date().toISOString()
          );
          this.activeJob.processed = i + 1;
          continue;
        }

        // Step 1: Incremental sync with SQLite local store
        const syncRes = await this._syncSingleSymbol(entry, false);
        if (syncRes.status === 'rate_limited') {
          consecutiveRateLimits++;
          if (consecutiveRateLimits >= 3) {
            this.activeJob.status = 'paused_429';
            this.activeJob.message = `触发上游 429 限流，已在 ${entry.symbol} 保存断点并暂停，可稍后断点续跑。`;
            this.db.prepare(`
              UPDATE batch_runs SET status = 'paused_429', finished_at = ?, processed_count = ?,
                success_count = ?, signal_count = ?, stale_count = ?, excluded_count = ?, failed_count = ?,
                checkpoint_cursor = ?
              WHERE run_id = ?
            `).run(new Date().toISOString(), i, successCount, signalCount, staleCount, excludedCount, failedCount, entry.symbol, runId);
            return;
          }
          await new Promise((r) => setTimeout(r, 3000 * consecutiveRateLimits));
          continue;
        }
        consecutiveRateLimits = 0;

        const isStale = syncRes.status === 'stale' ? 1 : 0;
        if (isStale) staleCount++;

        const candles = this.getStoredCandles(entry.symbol, 520);
        if (candles.length < 30) {
          failedCount++;
          insertResult.run(
            runId, entry.symbol, entry.tier, 'insufficient_data', isStale, 0, 0,
            0, '', 0, null, null, 'neutral', '', '{}', syncRes.error || '数据不足（少于30根日线）', new Date().toISOString()
          );
          this.activeJob.processed = i + 1;
          continue;
        }

        // If mode is pure incremental sync, record success without full pattern scan
        if (mode === 'incremental') {
          successCount++;
          insertResult.run(
            runId, entry.symbol, entry.tier, isStale ? 'stale_kept' : 'synced', isStale, syncRes.splitDrift ? 1 : 0, 0,
            0, '', 0, null, null, 'neutral', '', JSON.stringify({ bars: candles.length, syncStatus: syncRes.status }), '', new Date().toISOString()
          );
          this.activeJob.processed = i + 1;
          if (syncRes.status !== 'fresh') {
            await new Promise((r) => setTimeout(r, baseDelay + Math.floor(Math.random() * 600)));
          }
          continue;
        }

        // Step 2: Deterministic pattern engine (Tier A vs Tier B strict score threshold)
        const refreshedRow: StockPoolEntry = this.db.prepare('SELECT * FROM stock_pool WHERE symbol = ?').get(entry.symbol) || entry;
        const effectiveTier = refreshedRow.tier;
        const minPatternScore = effectiveTier === 'B' ? 0.82 : 0.72;
        const engineOut = runPatternRuleEngine(candles, {
          interval: '1d',
          timeZone: 'Asia/Kolkata',
          tickSize: refreshedRow.tick_size || 0.05,
          skipUnclosedLastBar: true,
          minScore: minPatternScore,
          useCache: false
        });

        const topSupport = engineOut.supportResistance?.supports?.[0]?.price ?? null;
        const topResist = engineOut.supportResistance?.resistances?.[0]?.price ?? null;
        const allPatterns = [
          ...(engineOut.patterns || []),
          ...(engineOut.channels || []),
          ...(engineOut.boxRanges || []).map((b: any) => ({
            ...b,
            type: 'rectangle_box',
            label: '矩形箱体'
          }))
        ].sort((a, b) => (b.score || 0) - (a.score || 0));

        const topPat = allPatterns[0] || null;
        const lastClose = candles[candles.length - 1].close;
        const nearResist = topResist && lastClose > 0 && Math.abs(topResist - lastClose) / lastClose <= 0.025;
        const nearSupport = topSupport && lastClose > 0 && Math.abs(lastClose - topSupport) / lastClose <= 0.025;
        const hasSignal = Boolean(
          (topPat && (topPat.score || 0) >= minPatternScore) ||
          (effectiveTier === 'A' && (nearResist || nearSupport))
        );

        if (topPat) {
          patternCounts[topPat.type] = (patternCounts[topPat.type] || 0) + 1;
        }

        let trendBias = 'neutral';
        if (topPat?.bias) trendBias = topPat.bias;
        else if (engineOut.trendlines?.[0]?.role === 'support') trendBias = 'bullish';
        else if (engineOut.trendlines?.[0]?.role === 'resistance') trendBias = 'bearish';

        // Generate concise deterministic signal note only for signal stocks (<10-25% of pool)
        let aiSummary = '';
        if (hasSignal) {
          signalCount++;
          const parts: string[] = [];
          if (topPat) parts.push(`检出高分形态「${topPat.label}」(置信度 ${(topPat.score * 100).toFixed(0)}%)`);
          if (nearResist) parts.push(`现价临近关键阻力位 ${topResist}`);
          if (nearSupport) parts.push(`现价回踩关键支撑位 ${topSupport}`);
          if (engineOut.anomalies?.circuitHits >= 3) parts.push(`近期触板${engineOut.anomalies.circuitHits}次已降权`);
          aiSummary = parts.join('；');
        }

        const structureJson = JSON.stringify({
          bars: candles.length,
          zigzagCount: engineOut.zigzag?.length || 0,
          trendlineCount: engineOut.trendlines?.length || 0,
          channelCount: engineOut.channels?.length || 0,
          supportCount: engineOut.supportResistance?.supports?.length || 0,
          resistanceCount: engineOut.supportResistance?.resistances?.length || 0,
          patterns: allPatterns.slice(0, 3).map((p: any) => ({ type: p.type, label: p.label, score: p.score, bias: p.bias })),
          anomalies: engineOut.anomalies
        });

        successCount++;
        insertResult.run(
          runId,
          entry.symbol,
          effectiveTier,
          isStale ? 'stale_scanned' : 'success',
          isStale,
          engineOut.anomalies?.splitAnomaly ? 1 : 0,
          engineOut.anomalies?.circuitHits || 0,
          hasSignal ? 1 : 0,
          topPat ? topPat.label : '',
          topPat ? Number((topPat.score || 0).toFixed(4)) : 0,
          topSupport,
          topResist,
          trendBias,
          aiSummary,
          structureJson,
          '',
          new Date().toISOString()
        );

        this.activeJob.processed = i + 1;
        this.db.prepare(`
          UPDATE batch_runs SET processed_count = ?, success_count = ?, signal_count = ?, stale_count = ?, excluded_count = ?, failed_count = ?
          WHERE run_id = ?
        `).run(i + 1, successCount, signalCount, staleCount, excludedCount, failedCount, runId);

        if (syncRes.status !== 'fresh') {
          await new Promise((r) => setTimeout(r, baseDelay + Math.floor(Math.random() * 600)));
        }
      }

      const anomalyAlerts = this._evaluateBatchAnomalies(patternCounts, staleCount, failedCount, pool.length);
      this.db.prepare(`
        UPDATE batch_runs
        SET status = 'completed', finished_at = ?, processed_count = ?,
            success_count = ?, signal_count = ?, stale_count = ?, excluded_count = ?, failed_count = ?,
            anomaly_alerts_json = ?, pattern_counts_json = ?
        WHERE run_id = ?
      `).run(
        new Date().toISOString(),
        pool.length,
        successCount,
        signalCount,
        staleCount,
        excludedCount,
        failedCount,
        JSON.stringify(anomalyAlerts),
        JSON.stringify(patternCounts),
        runId
      );

      if (this.activeJob) {
        this.activeJob.status = 'completed';
        this.activeJob.currentSymbol = '';
        this.activeJob.message = `批扫完成：成功 ${successCount}，高分信号 ${signalCount}，过期 ${staleCount}，排除 ${excludedCount}`;
      }
    })();

    return { started: true, runId };
  }

  public cancelActiveJob() {
    if (this.activeJob && this.activeJob.status === 'running') {
      this.activeJob.cancelled = true;
      this.activeJob.message = '正在安全中止当前任务...';
      return true;
    }
    return false;
  }

  public getOverview() {
    const tierRows = this.db.prepare('SELECT tier, COUNT(*) AS cnt FROM stock_pool GROUP BY tier').all();
    const tiers: Record<string, number> = { A: 0, B: 0, C: 0 };
    for (const r of tierRows) tiers[r.tier] = Number(r.cnt);

    const today = getTodayIsoDate();
    const freshCnt = Number(this.db.prepare('SELECT COUNT(*) AS cnt FROM stock_pool WHERE last_updated_date = ? AND is_stale = 0').get(today)?.cnt || 0);
    const staleCnt = Number(this.db.prepare('SELECT COUNT(*) AS cnt FROM stock_pool WHERE is_stale = 1').get()?.cnt || 0);
    const qaCnt = Number(this.db.prepare("SELECT COUNT(*) AS cnt FROM stock_pool WHERE qa_category != ''").get()?.cnt || 0);
    const totalCandles = Number(this.db.prepare('SELECT COUNT(*) AS cnt FROM daily_candles').get()?.cnt || 0);
    const dualListedCnt = Number(this.db.prepare('SELECT COUNT(*) AS cnt FROM stock_pool WHERE is_dual_listed = 1').get()?.cnt || 0);

    const recentRuns = this.db.prepare('SELECT * FROM batch_runs ORDER BY started_at DESC LIMIT 10').all().map((r: any) => ({
      ...r,
      anomalyAlerts: JSON.parse(r.anomaly_alerts_json || '[]'),
      patternCounts: JSON.parse(r.pattern_counts_json || '{}')
    }));

    return {
      dbPath: path.basename(this.dbPath),
      todayIst: today,
      tiers,
      totalPool: tiers.A + tiers.B + tiers.C,
      qaSampleCount: qaCnt,
      dualListedDedupCount: dualListedCnt,
      freshTodayCount: freshCnt,
      staleCount: staleCnt,
      totalStoredCandles: totalCandles,
      activeJob: this.activeJob,
      recentRuns
    };
  }

  public getRunDetails(runId: string) {
    const run = this.db.prepare('SELECT * FROM batch_runs WHERE run_id = ?').get(runId);
    if (!run) return null;
    const results = this.db
      .prepare('SELECT * FROM batch_scan_results WHERE run_id = ? ORDER BY has_signal DESC, top_score DESC, symbol ASC')
      .all(runId)
      .map((r: any) => ({
        ...r,
        structure: JSON.parse(r.structure_json || '{}')
      }));

    // If regression run, compute JSON diff against previous completed regression run
    let regressionDiff: any[] = [];
    if (run.mode === 'regression') {
      const prevRun = this.db
        .prepare("SELECT run_id FROM batch_runs WHERE mode = 'regression' AND status = 'completed' AND run_id != ? ORDER BY started_at DESC LIMIT 1")
        .get(runId);
      if (prevRun) {
        const prevRows = this.db.prepare('SELECT * FROM batch_scan_results WHERE run_id = ?').all(prevRun.run_id);
        const prevMap = new Map<string, any>(prevRows.map((x: any) => [x.symbol, x]));
        regressionDiff = results.map((cur: any) => {
          const prev = prevMap.get(cur.symbol);
          const changed = !prev || prev.top_pattern !== cur.top_pattern || Math.abs((prev.top_score || 0) - (cur.top_score || 0)) > 0.05;
          return {
            symbol: cur.symbol,
            prevPattern: prev?.top_pattern || '无',
            curPattern: cur.top_pattern || '无',
            prevScore: prev?.top_score || 0,
            curScore: cur.top_score || 0,
            changed
          };
        });
      }
    }

    return {
      run: {
        ...run,
        anomalyAlerts: JSON.parse(run.anomaly_alerts_json || '[]'),
        patternCounts: JSON.parse(run.pattern_counts_json || '{}')
      },
      results,
      regressionDiff
    };
  }
}

export const indiaMarketStore = new IndiaMarketStore();
