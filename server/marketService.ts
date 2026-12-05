/**
 * Multi-market real-time data service facade.
 * Coordinates resilient upstream fetching (Yahoo Finance, Binance, Naver, Eastmoney),
 * LRU+TTL & Single-Flight caching, OHLCV resampling, simulated fallback, and fundamentals loading.
 */

import { findCatalogItem, searchCatalog, type CatalogItem } from './symbolCatalog.ts';
import { LruTtlCache, CoalescingLruCache, NodeCircuitBreaker } from './cache.ts';
import {
  PRICE_BASIS,
  EASTMONEY_PUBLIC_SUGGEST_PARAM,
  USER_AGENT,
  INTERVAL_CONFIG,
  UPSTREAM_NODES,
  CACHE_CONFIG,
  RESILIENCE_CONFIG,
  normalizeInterval,
  getIntervalSpec,
  normalizeSymbol,
  inferProvider,
  normalizeRange,
  buildMarketCacheKey,
  inferMarket,
  normalizeExchangeName,
  cleanDisplaySymbol,
  formatDateInTimezone,
  buildResponseMeta,
  getIntervalTtl,
  getPricePrecision,
  roundPrice,
  type Candle,
  type IntervalSpec
} from './market/configAndNormalize.ts';
import {
  aggregateCandles,
  aggregateCandlesByBucket,
  aggregateCandlesByMonth,
  seededRandom
} from './market/candleAnalytics.ts';
import { createFundamentalsLoader } from './market/fundamentalsProvider.ts';

export {
  PRICE_BASIS,
  EASTMONEY_PUBLIC_SUGGEST_PARAM,
  INTERVAL_CONFIG,
  UPSTREAM_NODES,
  CACHE_CONFIG,
  RESILIENCE_CONFIG,
  normalizeInterval,
  getIntervalSpec,
  normalizeSymbol,
  inferProvider,
  normalizeRange,
  buildMarketCacheKey,
  formatDateInTimezone,
  buildResponseMeta,
  type Candle,
  type IntervalSpec
};

export function createMarketService({
  fetchFn = globalThis.fetch,
  nowFn = () => Date.now(),
  sleepFn = (ms: number) => new Promise((r) => setTimeout(r, ms))
} = {}) {
  const cfg = CACHE_CONFIG;
  const resCfg = RESILIENCE_CONFIG;

  const klineCache = new CoalescingLruCache<any>({
    maxEntries: cfg.maxEntries.klines,
    nowFn,
    sweepIntervalMs: cfg.sweepIntervalMs
  });
  const quoteCache = new CoalescingLruCache<any>({
    maxEntries: cfg.maxEntries.quotes,
    nowFn,
    sweepIntervalMs: cfg.sweepIntervalMs
  });
  const fundamentalsCache = new CoalescingLruCache<any>({
    maxEntries: cfg.maxEntries.fundamentals,
    nowFn,
    sweepIntervalMs: cfg.sweepIntervalMs
  });
  const simCache = new LruTtlCache<any>({
    maxEntries: cfg.maxEntries.simulated,
    nowFn,
    sweepIntervalMs: cfg.sweepIntervalMs
  });
  const circuitBreaker = new NodeCircuitBreaker({
    failureThreshold: resCfg.circuitBreaker.failureThreshold,
    cooldownMs: resCfg.circuitBreaker.cooldownMs,
    nowFn
  });

  async function fetchTextWithTimeout(url: string, options: RequestInit = {}, timeoutMs = 4500): Promise<string> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        const err: any = new Error(`Upstream request timed out after ${timeoutMs}ms`);
        err.name = 'AbortError';
        err.code = 'ETIMEDOUT';
        reject(err);
      }, timeoutMs);
    });

    try {
      const res = await Promise.race([
        fetchFn(url, {
          ...options,
          signal: controller.signal,
          headers: {
            'User-Agent': USER_AGENT,
            ...(options.headers || {})
          }
        }),
        timeoutPromise
      ]);
      if (!res.ok) {
        const err: any = new Error(`HTTP ${res.status}`);
        err.status = res.status;
        if (res.status === 404) err.isSymbolNotFound = true;
        throw err;
      }
      return await Promise.race([res.text(), timeoutPromise]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function fetchJsonWithTimeout(url: string, options: RequestInit = {}, timeoutMs = 4500): Promise<any> {
    const text = await fetchTextWithTimeout(
      url,
      { ...options, headers: { Accept: 'application/json', ...(options.headers || {}) } },
      timeoutMs
    );
    return JSON.parse(text);
  }

  async function executeWithResilience<T>(
    provider: 'yahoo' | 'binance',
    buildUrlFn: (node: { id: string; baseUrl: string }) => string,
    parseFn: (raw: any, node: { id: string; baseUrl: string }) => T,
    timeoutMs: number
  ): Promise<T & { providerNode: string }> {
    const nodes = UPSTREAM_NODES[provider];
    if (!Array.isArray(nodes) || !nodes.length) {
      throw new Error(`Unknown upstream provider: ${provider}`);
    }

    let lastErr: any = null;
    let attemptedNodes = 0;

    for (const node of nodes) {
      const check = circuitBreaker.canAttempt(node.id);
      if (!check.allowed) {
        continue;
      }

      attemptedNodes += 1;
      const maxAttempts = check.halfOpenProbe
        ? 1
        : 1 + Math.max(0, Number(resCfg.retry.maxRetriesPerNode) || 0);

      let nodeErr: any = null;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (attempt > 0) {
          const delayMs = Math.min(
            resCfg.retry.maxDelayMs,
            resCfg.retry.baseDelayMs * Math.pow(resCfg.retry.backoffFactor, attempt - 1)
          );
          await sleepFn(delayMs);
        }

        try {
          const url = buildUrlFn(node);
          const raw = await fetchJsonWithTimeout(url, {}, timeoutMs);
          const parsed = parseFn(raw, node);
          circuitBreaker.recordSuccess(node.id);
          return {
            ...parsed,
            providerNode: node.id
          };
        } catch (err: any) {
          if (err?.isSymbolNotFound) {
            throw err;
          }
          nodeErr = err;
        }
      }

      circuitBreaker.recordFailure(node.id, nodeErr);
      lastErr = nodeErr;
    }

    if (attemptedNodes === 0) {
      const cbErr: any = new Error(`All ${provider} upstream nodes are temporarily circuit-broken`);
      cbErr.code = 'CIRCUIT_OPEN';
      throw cbErr;
    }
    throw lastErr || new Error(`${provider} upstream API unreachable`);
  }

  async function searchSymbols(query: string, market = 'all') {
    const q = (query || '').trim();
    const localMatches = searchCatalog(q, market);
    if (!q || q.length < 1) {
      return { results: localMatches, remoteOnline: true };
    }

    const remoteResults: any[] = [];
    let remoteOnline = false;

    const hasCJK = /[\u4e00-\u9fff]/.test(q);
    const hasHangul = /[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/.test(q);
    const looksLikeCnOrKrCode = /^\d{5,6}$/.test(q);

    const mapYahooQuote = (item: any) => {
      const sym = item.symbol;
      const mkt = inferMarket(item.exchange, sym);
      const typeMap: Record<string, string> = {
        EQUITY: mkt === 'kr' ? '韩股' : mkt === 'in' ? '印股' : '股票',
        ETF: 'ETF',
        INDEX: '指数',
        CRYPTOCURRENCY: '加密货币',
        CURRENCY: '外汇',
        FUTURE: '期货'
      };
      const currencyMap: Record<string, string> = { in: 'INR', kr: 'KRW', hk: 'HKD', cn: 'CNY', us: 'USD' };
      return {
        symbol: sym,
        displaySymbol: cleanDisplaySymbol(sym),
        name: item.shortname || item.longname || sym,
        enName: item.longname || item.shortname || sym,
        exchange: normalizeExchangeName(item.exchDisp || item.exchange, sym),
        market: mkt,
        type: typeMap[item.quoteType] || '证券',
        currency: currencyMap[mkt] || '',
        provider: sym.endsWith('-USD') ? 'yahoo' : inferProvider(sym)
      };
    };

    const yahooPromise = (async () => {
      if (hasCJK || hasHangul) return [];
      const queries = [q];
      if (market === 'in' && /^[A-Za-z0-9&-]{2,15}$/.test(q) && !q.includes('.')) {
        queries.push(`${q}.NS`);
      }
      const batches = await Promise.allSettled(
        queries.map((term) =>
          executeWithResilience(
            'yahoo',
            (node) =>
              `${node.baseUrl}/v1/finance/search?q=${encodeURIComponent(term)}&quotesCount=14&newsCount=0&enableFuzzyQuery=true`,
            (data) => ({ quotes: Array.isArray(data?.quotes) ? data.quotes : [] }),
            resCfg.timeoutMs.search
          )
        )
      );
      const anyFulfilled = batches.some((b) => b.status === 'fulfilled');
      if (!anyFulfilled) {
        const firstErr = (batches.find((b) => b.status === 'rejected') as PromiseRejectedResult | undefined)?.reason;
        throw firstErr || new Error('Yahoo search unavailable');
      }
      const out: any[] = [];
      for (const res of batches) {
        if (res.status !== 'fulfilled') continue;
        for (const item of res.value.quotes) {
          if (item && item.symbol && item.quoteType !== 'OPTION') {
            out.push(mapYahooQuote(item));
          }
        }
      }
      return out;
    })();

    const naverPromise = (async () => {
      const shouldQueryNaver =
        hasHangul ||
        market === 'kr' ||
        (looksLikeCnOrKrCode && (market === 'all' || market === 'kr'));
      if (!shouldQueryNaver || hasCJK) return [];
      const url = `https://ac.stock.naver.com/ac?q=${encodeURIComponent(q)}&target=stock`;
      const data = await fetchJsonWithTimeout(url, {}, resCfg.timeoutMs.search);
      const items = Array.isArray(data?.items) ? data.items : [];
      const mapped: any[] = [];
      for (const it of items) {
        if (!it || it.nationCode !== 'KOR') continue;
        const code = String(it.code || '').trim().toUpperCase();
        const exType = String(it.typeCode || '').toUpperCase();
        if (!/^[A-Z0-9]{6}$/.test(code)) continue;
        if (exType !== 'KOSPI' && exType !== 'KOSDAQ') continue;
        const suffix = exType === 'KOSDAQ' ? '.KQ' : '.KS';
        mapped.push({
          symbol: `${code}${suffix}`,
          displaySymbol: code,
          name: it.name || code,
          enName: `${it.name} (${exType})`,
          koName: it.name || code,
          exchange: exType,
          market: 'kr',
          type: '韩股',
          currency: 'KRW',
          provider: 'yahoo'
        });
      }
      return mapped;
    })();

    const eastmoneyPromise = (async () => {
      if ((!hasCJK && !looksLikeCnOrKrCode) || market === 'in' || market === 'kr') return [];
      const url = `https://searchapi.eastmoney.com/api/suggest/get?input=${encodeURIComponent(q)}&type=14&token=${EASTMONEY_PUBLIC_SUGGEST_PARAM}&count=10`;
      const data = await fetchJsonWithTimeout(url, {}, resCfg.timeoutMs.search);
      const rows = Array.isArray(data?.QuotationCodeTable?.Data) ? data.QuotationCodeTable.Data : [];
      const mapped: any[] = [];
      for (const r of rows) {
        const code = String(r.Code || '').trim();
        if (!code) continue;
        if (r.Classify === 'AStock') {
          const isSH = String(r.MktNum) === '1' || code.startsWith('6');
          const suffix = isSH ? '.SS' : '.SZ';
          mapped.push({
            symbol: `${code}${suffix}`,
            displaySymbol: code,
            name: r.Name || code,
            enName: `${r.Name} (${r.PinYin || code})`,
            exchange: isSH ? 'SSE' : 'SZSE',
            market: 'cn',
            type: 'A股',
            currency: 'CNY',
            provider: 'yahoo'
          });
        } else if (r.Classify === 'HK' && /^\d{4,5}$/.test(code)) {
          const hk4 = code.length === 5 && code.startsWith('0') ? code.slice(1) : code.padStart(4, '0');
          mapped.push({
            symbol: `${hk4}.HK`,
            displaySymbol: `${hk4}.HK`,
            name: r.Name || hk4,
            enName: `${r.Name} (HKEX)`,
            exchange: 'HKEX',
            market: 'hk',
            type: '港股',
            currency: 'HKD',
            provider: 'yahoo'
          });
        } else if (r.Classify === 'UsStock' && /^[A-Za-z.]{1,8}$/.test(code)) {
          mapped.push({
            symbol: code.toUpperCase(),
            displaySymbol: code.toUpperCase(),
            name: r.Name || code.toUpperCase(),
            enName: r.Name || code.toUpperCase(),
            exchange: r.JYS || 'US',
            market: 'us',
            type: '美股',
            currency: 'USD',
            provider: 'yahoo'
          });
        }
      }
      return mapped;
    })();

    const [yahooRes, naverRes, emRes] = await Promise.allSettled([yahooPromise, naverPromise, eastmoneyPromise]);
    if (yahooRes.status === 'fulfilled' && yahooRes.value.length) {
      remoteOnline = true;
      remoteResults.push(...yahooRes.value);
    } else if (yahooRes.status === 'fulfilled' && !hasCJK && !hasHangul) {
      remoteOnline = true;
    }
    if (naverRes.status === 'fulfilled' && naverRes.value.length) {
      remoteOnline = true;
      remoteResults.push(...naverRes.value);
    } else if (naverRes.status === 'fulfilled' && (hasHangul || market === 'kr')) {
      remoteOnline = true;
    }
    if (emRes.status === 'fulfilled' && emRes.value.length) {
      remoteOnline = true;
      remoteResults.push(...emRes.value);
    } else if (emRes.status === 'fulfilled' && (hasCJK || looksLikeCnOrKrCode)) {
      remoteOnline = true;
    }

    const upperQ = q.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if ((market === 'all' || market === 'crypto') && upperQ.length >= 2 && upperQ.length <= 12) {
      const candidateSym = upperQ.endsWith('USDT') ? upperQ : `${upperQ}USDT`;
      const alreadyExists = localMatches.some((i) => i.symbol.toUpperCase() === candidateSym);
      if (!alreadyExists && /^[A-Z0-9]+USDT$/.test(candidateSym) && upperQ.length <= 10 && /^[a-zA-Z0-9/]+$/.test(q)) {
        remoteResults.push({
          symbol: candidateSym,
          displaySymbol: candidateSym.replace('USDT', '/USDT'),
          name: `${candidateSym.replace('USDT', '')} / TetherUS`,
          enName: `${candidateSym.replace('USDT', '')} / USDT`,
          exchange: 'BINANCE',
          market: 'crypto',
          type: '加密货币',
          currency: 'USDT',
          provider: 'binance'
        });
      }
    }

    const seen = new Set<string>();
    const merged: any[] = [];
    for (const item of [...localMatches, ...remoteResults]) {
      const key = item.symbol.toUpperCase();
      if (seen.has(key)) continue;
      if (market !== 'all' && item.market !== market) continue;
      seen.add(key);
      merged.push(item);
    }

    if (merged.length === 0 && market === 'in' && /^[A-Za-z0-9&-]{2,15}$/.test(q)) {
      const rawIn = q.toUpperCase().replace(/\.(NS|BO)$/i, '');
      merged.push(
        {
          symbol: `${rawIn}.NS`,
          displaySymbol: rawIn,
          name: `${rawIn} (NSE 印度直连)`,
          enName: `${rawIn} (NSE India)`,
          exchange: 'NSE',
          market: 'in',
          type: '印股',
          currency: 'INR',
          provider: 'yahoo'
        },
        {
          symbol: `${rawIn}.BO`,
          displaySymbol: rawIn,
          name: `${rawIn} (BSE 孟买直连)`,
          enName: `${rawIn} (BSE India)`,
          exchange: 'BSE',
          market: 'in',
          type: '印股',
          currency: 'INR',
          provider: 'yahoo'
        }
      );
    } else if (merged.length === 0 && market === 'kr' && /^\d{6}$/.test(q)) {
      merged.push(
        {
          symbol: `${q}.KS`,
          displaySymbol: q,
          name: `${q} (KOSPI 韩国主板)`,
          enName: `${q} (KOSPI)`,
          exchange: 'KOSPI',
          market: 'kr',
          type: '韩股',
          currency: 'KRW',
          provider: 'yahoo'
        },
        {
          symbol: `${q}.KQ`,
          displaySymbol: q,
          name: `${q} (KOSDAQ 韩国创业板)`,
          enName: `${q} (KOSDAQ)`,
          exchange: 'KOSDAQ',
          market: 'kr',
          type: '韩股',
          currency: 'KRW',
          provider: 'yahoo'
        }
      );
    } else if (merged.length === 0 && /^[A-Za-z0-9.^=-]{1,15}$/.test(q)) {
      const rawSym = q.toUpperCase();
      const inferredMkt = inferMarket('', rawSym);
      merged.push({
        symbol: rawSym,
        displaySymbol: cleanDisplaySymbol(rawSym),
        name: `${rawSym} (直接加载代码)`,
        enName: rawSym,
        exchange: normalizeExchangeName('', rawSym),
        market: inferredMkt,
        type: inferredMkt === 'kr' ? '韩股' : inferredMkt === 'in' ? '印股' : '股票',
        currency: inferredMkt === 'kr' ? 'KRW' : inferredMkt === 'in' ? 'INR' : 'USD',
        provider: inferProvider(rawSym)
      });
    }

    return { results: merged.slice(0, 30), remoteOnline };
  }

  async function fetchBinanceKlines(symbol: string, interval: string, limit = 1000) {
    const ivCfg = getIntervalSpec(interval);
    const cleanSym = symbol.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    const effectiveLimit = Math.min(1000, Math.max(limit, ivCfg.binanceFactor > 1 ? limit : 30));

    return executeWithResilience(
      'binance',
      (node) => `${node.baseUrl}/api/v3/klines?symbol=${encodeURIComponent(cleanSym)}&interval=${ivCfg.binance}&limit=${effectiveLimit}`,
      (raw, node) => {
        if (!Array.isArray(raw) || raw.length < 2) {
          throw new Error('Empty kline array');
        }
        let candles: Candle[] = raw.map((k: any) => ({
          time: Math.floor(k[0] / 1000),
          open: parseFloat(k[1]),
          high: parseFloat(k[2]),
          low: parseFloat(k[3]),
          close: parseFloat(k[4]),
          volume: parseFloat(k[5])
        }));

        if (ivCfg.binanceFactor > 1) {
          candles = ivCfg.isIntraday
            ? aggregateCandlesByBucket(candles, ivCfg.sec)
            : aggregateCandles(candles, ivCfg.binanceFactor);
        }

        return {
          candles,
          events: [],
          source: 'live',
          feedName: `Binance Real-Time (${node.id})`,
          priceBasis: PRICE_BASIS,
          wsSymbol: ivCfg.binanceNativeWs ? cleanSym.toLowerCase() : null,
          wsInterval: ivCfg.binanceNativeWs ? ivCfg.binance : null
        };
      },
      resCfg.timeoutMs.binance
    );
  }

  async function fetchYahooKlinesSingle(symbol: string, interval: string, customRange: string | null = null) {
    const ivCfg = getIntervalSpec(interval);
    const effectiveRange = customRange || ivCfg.yahooRange;
    const isPlainDaily = ivCfg.yahooInterval === '1d' && ivCfg.yahooFactor === 1 && ivCfg.unit === 'd';
    let recentNullTimestamps: number[] = [];

    const payload = await executeWithResilience(
      'yahoo',
      (node) =>
        `${node.baseUrl}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${ivCfg.yahooInterval}&range=${encodeURIComponent(effectiveRange)}&events=div,earn&includePrePost=false`,
      (data, node) => {
        recentNullTimestamps = [];
        const chartErr = data?.chart?.error;
        if (chartErr) {
          const err: any = new Error(chartErr.description || chartErr.code || 'Yahoo chart error');
          if (/not found|no data found|delisted/i.test(`${chartErr.code || ''} ${chartErr.description || ''}`)) {
            err.isSymbolNotFound = true;
          }
          throw err;
        }

        const result = data?.chart?.result?.[0];
        if (!result || !Array.isArray(result.timestamp) || !result.indicators?.quote?.[0]) {
          throw new Error('Malformed Yahoo Finance response');
        }

        const timestamps = result.timestamp;
        const q = result.indicators.quote[0];
        const meta = result.meta || {};
        let candles: Candle[] = [];
        for (let i = 0; i < timestamps.length; i++) {
          let o = q.open?.[i];
          let h = q.high?.[i];
          let l = q.low?.[i];
          let c = q.close?.[i];
          let v = q.volume?.[i] ?? 0;

          if (i === timestamps.length - 1 && c == null && Number.isFinite(meta.regularMarketPrice)) {
            c = Number(meta.regularMarketPrice);
            if (o == null || !Number.isFinite(o)) o = c;
            if (h == null || !Number.isFinite(h)) h = Number.isFinite(meta.regularMarketDayHigh) ? Number(meta.regularMarketDayHigh) : Math.max(o, c);
            if (l == null || !Number.isFinite(l)) l = Number.isFinite(meta.regularMarketDayLow) ? Number(meta.regularMarketDayLow) : Math.min(o, c);
            if (!v && Number.isFinite(meta.regularMarketVolume)) v = Number(meta.regularMarketVolume);
          }

          if (o == null || h == null || l == null || c == null) {
            if (isPlainDaily && i >= timestamps.length - 10 && Number.isFinite(timestamps[i])) {
              recentNullTimestamps.push(Number(timestamps[i]));
            }
            continue;
          }
          if (!Number.isFinite(o) || !Number.isFinite(c)) continue;
          const numO = Number(o);
          const numC = Number(c);
          const numH = Math.max(Number(h), numO, numC);
          const numL = Math.min(Number(l), numO, numC);
          candles.push({
            time: timestamps[i],
            open: numO,
            high: numH,
            low: numL,
            close: numC,
            volume: Number(v) || 0
          });
        }

        if (ivCfg.unit === 'M') {
          let medianDiff = 30 * 86400;
          if (candles.length >= 4) {
            const diffs: number[] = [];
            for (let i = 1; i < Math.min(candles.length, 40); i++) {
              const dt = candles[i].time - candles[i - 1].time;
              if (dt > 0) diffs.push(dt);
            }
            if (diffs.length) {
              diffs.sort((a, b) => a - b);
              medianDiff = diffs[Math.floor(diffs.length / 2)];
            }
          }
          if (medianDiff < 20 * 86400 || ivCfg.value > 1) {
            candles = aggregateCandlesByMonth(candles, ivCfg.value, meta.exchangeTimezoneName || 'UTC');
          }
        } else if (ivCfg.yahooFactor > 1) {
          candles = ivCfg.yahooBucketSec > 0
            ? aggregateCandlesByBucket(candles, ivCfg.yahooBucketSec)
            : aggregateCandles(candles, ivCfg.yahooFactor);
        }

        if (candles.length < 2) {
          const err: any = new Error('Too few candles');
          if (timestamps.length === 0) err.isSymbolNotFound = true;
          throw err;
        }

        const events: any[] = [];
        const divs = result.events?.dividends || {};
        for (const key of Object.keys(divs)) {
          const d = divs[key];
          if (d?.date) {
            events.push({ time: d.date, type: 'D', label: `分红 ${d.amount ?? ''}`.trim() });
          }
        }
        const earns = result.events?.earnings || {};
        for (const key of Object.keys(earns)) {
          const e = earns[key];
          if (e?.date) {
            events.push({ time: e.date, type: 'E', label: '财报发布' });
          }
        }

        return {
          resolvedSymbol: symbol,
          candles: candles.slice(-1250),
          events,
          meta: {
            currency: meta.currency || '',
            exchangeName: meta.exchangeName || '',
            exchangeTimezoneName: meta.exchangeTimezoneName || '',
            instrumentType: meta.instrumentType || '',
            regularMarketPrice: meta.regularMarketPrice ?? null,
            chartPreviousClose: meta.chartPreviousClose ?? meta.previousClose ?? null,
            regularMarketDayHigh: meta.regularMarketDayHigh ?? null,
            regularMarketDayLow: meta.regularMarketDayLow ?? null,
            regularMarketVolume: meta.regularMarketVolume ?? null,
            regularMarketTime: meta.regularMarketTime ?? null,
            fiftyTwoWeekHigh: meta.fiftyTwoWeekHigh ?? null,
            fiftyTwoWeekLow: meta.fiftyTwoWeekLow ?? null,
            shortName: meta.shortName || meta.longName || '',
            longName: meta.longName || meta.shortName || ''
          },
          priceBasis: PRICE_BASIS,
          source: 'live',
          feedName: `Yahoo Finance Real-Time (${node.id})`
        };
      },
      resCfg.timeoutMs.yahoo
    );

    if (isPlainDaily && recentNullTimestamps.length > 0) {
      try {
        const tz = payload.meta?.exchangeTimezoneName || (/\.(NS|BO)$/i.test(symbol) ? 'Asia/Kolkata' : 'UTC');
        const existingDates = new Set(payload.candles.map((c) => formatDateInTimezone(c.time * 1000, tz)));
        const missingDateToTs = new Map<string, number>();
        for (const ts of recentNullTimestamps) {
          const dk = formatDateInTimezone(ts * 1000, tz);
          if (!existingDates.has(dk) && !missingDateToTs.has(dk)) {
            missingDateToTs.set(dk, ts);
          }
        }

        if (missingDateToTs.size > 0) {
          const intradayRes = await executeWithResilience(
            'yahoo',
            (node) =>
              `${node.baseUrl}/v8/finance/chart/${encodeURIComponent(payload.resolvedSymbol || symbol)}?interval=15m&range=5d&includePrePost=false`,
            (data) => {
              const res0 = data?.chart?.result?.[0];
              const tsArr = Array.isArray(res0?.timestamp) ? res0.timestamp : [];
              const q0 = res0?.indicators?.quote?.[0] || {};
              const bars: Candle[] = [];
              for (let i = 0; i < tsArr.length; i++) {
                const o = q0.open?.[i];
                const h = q0.high?.[i];
                const l = q0.low?.[i];
                const c = q0.close?.[i];
                const v = q0.volume?.[i] ?? 0;
                if (o == null || h == null || l == null || c == null) continue;
                if (!Number.isFinite(o) || !Number.isFinite(c)) continue;
                const numO = Number(o);
                const numC = Number(c);
                bars.push({
                  time: Number(tsArr[i]),
                  open: numO,
                  high: Math.max(Number(h), numO, numC),
                  low: Math.min(Number(l), numO, numC),
                  close: numC,
                  volume: Number(v) || 0
                });
              }
              return { bars };
            },
            Math.min(3000, resCfg.timeoutMs.yahoo)
          );

          const dailyAgg = new Map<string, Candle>();
          for (const b of intradayRes.bars) {
            const dk = formatDateInTimezone(b.time * 1000, tz);
            const targetTs = missingDateToTs.get(dk);
            if (!targetTs) continue;
            const cur = dailyAgg.get(dk);
            if (!cur) {
              dailyAgg.set(dk, {
                time: targetTs,
                open: b.open,
                high: b.high,
                low: b.low,
                close: b.close,
                volume: b.volume
              });
            } else {
              cur.high = Math.max(cur.high, b.high);
              cur.low = Math.min(cur.low, b.low);
              cur.close = b.close;
              cur.volume += b.volume;
            }
          }

          if (dailyAgg.size > 0) {
            const byTime = new Map<number, Candle>();
            for (const c of payload.candles) byTime.set(c.time, c);
            for (const c of dailyAgg.values()) byTime.set(c.time, c);
            payload.candles = Array.from(byTime.values())
              .sort((a, b) => a.time - b.time)
              .slice(-1250);
          }
        }
      } catch {
        // 15m intraday backfill is best-effort
      }
    }

    return payload;
  }

  async function fetchYahooKlines(symbol: string, interval: string, customRange: string | null = null) {
    try {
      return await fetchYahooKlinesSingle(symbol, interval, customRange);
    } catch (err: any) {
      if (err?.isSymbolNotFound && /\.NS$/i.test(symbol)) {
        const bseSymbol = symbol.replace(/\.NS$/i, '.BO');
        return fetchYahooKlinesSingle(bseSymbol, interval, customRange);
      }
      if (
        err?.isSymbolNotFound &&
        !symbol.includes('.') &&
        !symbol.startsWith('^') &&
        !symbol.includes('=') &&
        /^[A-Z0-9&-]{2,20}$/i.test(symbol)
      ) {
        const upper = symbol.toUpperCase();
        try {
          return await fetchYahooKlinesSingle(`${upper}.NS`, interval, customRange);
        } catch (nsErr: any) {
          if (nsErr?.isSymbolNotFound) {
            return fetchYahooKlinesSingle(`${upper}.BO`, interval, customRange);
          }
          throw nsErr;
        }
      }
      throw err;
    }
  }

  function generateSimulatedSeries(symbol: string, interval: string) {
    const normSym = normalizeSymbol(symbol);
    const normIv = normalizeInterval(interval);
    const key = `${normSym}::${normIv}`;
    const ivCfg = getIntervalSpec(normIv);
    const nowSec = Math.floor(nowFn() / 1000);
    const alignedNow = Math.floor(nowSec / ivCfg.sec) * ivCfg.sec;

    const existing = simCache.get(key);
    if (existing) {
      return existing;
    }

    const catalog = findCatalogItem(normSym);
    const rng = seededRandom(`${normSym}_${normIv}_v2`);
    const count = 210;
    const basePrice = catalog?.basePrice || (35 + rng() * 240);
    const baseVol = catalog?.volatility || 0.022;
    const intervalScale = Math.max(0.14, Math.min(2.2, Math.sqrt(ivCfg.sec / 86400)));
    const stepVol = baseVol * intervalScale;
    const precision = getPricePrecision(basePrice);

    const isAlkaliDemo = catalog?.profile === 'alkali_demo' && normIv === '1d';
    const targetPath: number[] = [];

    if (isAlkaliDemo) {
      const keyframes = [
        [0, 88.5], [18, 82.0], [32, 76.2], [50, 77.8], [62, 68.5],
        [78, 66.2], [95, 47.4], [103, 68.4], [116, 65.8], [126, 62.0],
        [135, 100.8], [146, 85.4], [160, 82.0], [168, 66.8], [180, 64.5],
        [187, 78.2], [191, 104.2], [198, 92.6], [203, 78.8], [209, 76.41]
      ];
      for (let i = 0; i < count; i++) {
        let k = 0;
        while (k < keyframes.length - 2 && i > keyframes[k + 1][0]) k++;
        const [x0, y0] = keyframes[k];
        const [x1, y1] = keyframes[k + 1];
        const t = x1 === x0 ? 0 : (i - x0) / (x1 - x0);
        const st = t * t * (3 - 2 * t);
        targetPath.push(y0 + (y1 - y0) * st);
      }
    } else {
      const anchors: [number, number][] = [];
      const segments = 9;
      let level = basePrice * (0.76 + rng() * 0.22);
      for (let s = 0; s <= segments; s++) {
        const idx = Math.round((s / segments) * (count - 1));
        if (s === segments) level = basePrice;
        else if (s > 0) {
          const swing = (rng() - 0.44) * basePrice * 0.24 * intervalScale;
          level = Math.max(basePrice * 0.52, Math.min(basePrice * 1.42, level + swing));
        }
        anchors.push([idx, level]);
      }
      for (let i = 0; i < count; i++) {
        let k = 0;
        while (k < anchors.length - 2 && i > anchors[k + 1][0]) k++;
        const [x0, y0] = anchors[k];
        const [x1, y1] = anchors[k + 1];
        const t = x1 === x0 ? 0 : (i - x0) / (x1 - x0);
        const st = t * t * (3 - 2 * t);
        targetPath.push(y0 + (y1 - y0) * st);
      }
    }

    const candles: Candle[] = [];
    let prevClose = targetPath[0];
    const baseVolume = basePrice > 5000 ? 18000 : basePrice > 200 ? 450000 : 120000;

    for (let i = 0; i < count; i++) {
      const time = alignedNow - (count - 1 - i) * ivCfg.sec;
      const guide = targetPath[i];
      const noise = (rng() - 0.5) * guide * stepVol * 1.65;
      const open = i === 0 ? roundPrice(guide, precision) : prevClose;
      const rawClose = i === count - 1 ? targetPath[i] : guide + noise;
      const close = roundPrice(Math.max(basePrice * 0.25, rawClose), precision);
      const bodyMax = Math.max(open, close);
      const bodyMin = Math.min(open, close);
      const bodyRange = Math.max(bodyMax - bodyMin, guide * stepVol * 0.18);
      const high = roundPrice(bodyMax + bodyRange * (0.4 + rng() * 0.8), precision);
      const low = roundPrice(Math.max(basePrice * 0.2, bodyMin - bodyRange * (0.4 + rng() * 0.8)), precision);
      const volume = Math.round(baseVolume * (0.6 + rng() * 1.4));
      candles.push({ time, open, high, low, close, volume });
      prevClose = close;
    }

    const result: any = {
      resolvedSymbol: normSym,
      candles,
      events: [],
      priceBasis: PRICE_BASIS,
      source: 'simulated',
      feedName: '实时模拟行情 (离线回退)'
    };
    simCache.set(key, result, cfg.ttlMs.simulated);
    return result;
  }

  function formatKlineOutput(
    rawPayload: any,
    { keyInfo, fromCache = false, coalesced = false, stale = false, fetchedAt }: any
  ) {
    const now = nowFn();
    const resolvedSym = rawPayload.resolvedSymbol || keyInfo.symbol;
    const catalog = findCatalogItem(resolvedSym) || findCatalogItem(keyInfo.symbol);
    const resolvedMkt = inferMarket(rawPayload.meta?.exchangeName, resolvedSym);
    const resolvedExchange = normalizeExchangeName(rawPayload.meta?.exchangeName, resolvedSym) || catalog?.exchange || 'NSE';

    const resolvedInfo: CatalogItem = catalog
      ? {
          ...catalog,
          symbol: resolvedSym,
          exchange: resolvedExchange
        }
      : {
          symbol: resolvedSym,
          displaySymbol: cleanDisplaySymbol(resolvedSym),
          name: rawPayload.meta?.shortName || resolvedSym,
          enName: rawPayload.meta?.longName || rawPayload.meta?.shortName || resolvedSym,
          exchange: resolvedExchange,
          market: resolvedMkt,
          type: keyInfo.provider === 'binance' ? '加密货币' : resolvedMkt === 'kr' ? '韩股' : resolvedMkt === 'in' ? '印股' : '股票',
          currency:
            rawPayload.meta?.currency ||
            (keyInfo.provider === 'binance' ? 'USDT' : resolvedMkt === 'kr' ? 'KRW' : resolvedMkt === 'in' ? 'INR' : 'USD'),
          provider: keyInfo.provider
        };

    const effectiveSource = rawPayload.source === 'simulated'
      ? 'simulated'
      : (fromCache || stale)
        ? 'cache'
        : 'live';

    const lastBar = rawPayload.candles?.[rawPayload.candles.length - 1];
    const meta = buildResponseMeta({
      source: effectiveSource,
      fetchedAt: fetchedAt ?? now,
      now,
      stale,
      provider: rawPayload.source === 'simulated' ? 'simulated' : (rawPayload.providerNode || keyInfo.provider),
      priceBasis: rawPayload.priceBasis || PRICE_BASIS,
      latestBarTime: lastBar?.time ?? null,
      market: resolvedMkt,
      yahooTimezoneName: rawPayload.meta?.exchangeTimezoneName || '',
      resolvedSymbol: resolvedSym,
      exchange: resolvedExchange,
      requestedSymbol: keyInfo.symbol
    });

    return {
      instrument: resolvedInfo,
      interval: keyInfo.interval,
      candles: rawPayload.candles,
      events: rawPayload.events || [],
      source: effectiveSource,
      feedName: rawPayload.feedName,
      priceBasis: meta.priceBasis,
      wsSymbol: rawPayload.wsSymbol || null,
      wsInterval: rawPayload.wsInterval || null,
      fallbackReason: rawPayload.fallbackReason || null,
      cacheHit: Boolean(fromCache || stale),
      coalesced: Boolean(coalesced),
      chartMeta: rawPayload.meta || null,
      meta,
      serverTime: now
    };
  }

  async function getKlines(symbol: string, interval = '1d', range?: string) {
    const keyInfo = buildMarketCacheKey({ type: 'klines', symbol, interval, range });
    const ttlMs = getIntervalTtl(cfg.ttlMs.klines, keyInfo.interval, '1d');
    const maxStaleMs = getIntervalTtl(cfg.maxStaleMs, keyInfo.interval, '1d');

    try {
      const loaded = await klineCache.getOrLoad(
        keyInfo.key,
        async () => {
          if (keyInfo.provider === 'binance') {
            const lim = parseInt(String(keyInfo.range).replace('limit=', ''), 10) || 500;
            return fetchBinanceKlines(keyInfo.symbol, keyInfo.interval, lim);
          }
          return fetchYahooKlines(keyInfo.symbol, keyInfo.interval, keyInfo.range);
        },
        ttlMs,
        maxStaleMs
      );

      // Warm quoteCache with the latest 2 bars when fetching default-range live klines
      const defaultKlineRange = normalizeRange(undefined, keyInfo.interval, {
        provider: keyInfo.provider,
        mode: 'klines'
      });
      if (
        !loaded.fromCache &&
        loaded.value?.source !== 'simulated' &&
        Array.isArray(loaded.value?.candles) &&
        loaded.value.candles.length >= 1 &&
        keyInfo.range === defaultKlineRange
      ) {
        const quoteTtlMs = getIntervalTtl(cfg.ttlMs.quote, keyInfo.interval, '1d');
        const reqQuoteKey = buildMarketCacheKey({
          type: 'quote',
          symbol: keyInfo.symbol,
          interval: keyInfo.interval
        }).key;
        const quotePayload = {
          ...loaded.value,
          candles: loaded.value.candles.slice(-2)
        };
        quoteCache.set(reqQuoteKey, quotePayload, quoteTtlMs, maxStaleMs);
        if (loaded.value.resolvedSymbol && loaded.value.resolvedSymbol !== keyInfo.symbol) {
          const resQuoteKey = buildMarketCacheKey({
            type: 'quote',
            symbol: loaded.value.resolvedSymbol,
            interval: keyInfo.interval
          }).key;
          if (resQuoteKey !== reqQuoteKey) {
            quoteCache.set(resQuoteKey, quotePayload, quoteTtlMs, maxStaleMs);
          }
        }
      }

      return formatKlineOutput(loaded.value, {
        keyInfo,
        fromCache: loaded.fromCache,
        coalesced: loaded.coalesced,
        stale: false,
        fetchedAt: loaded.createdAt
      });
    } catch (err: any) {
      const staleHit = klineCache.getEntry(keyInfo.key, { allowStale: true, maxStaleMs });
      if (staleHit) {
        return formatKlineOutput(staleHit.value, {
          keyInfo,
          fromCache: true,
          coalesced: false,
          stale: true,
          fetchedAt: staleHit.createdAt
        });
      }

      if (/\.(NS|BO)$/i.test(keyInfo.symbol) && (keyInfo.interval === '1d' || keyInfo.interval === '1M')) {
        try {
          const { indiaMarketStore } = await import('./indiaMarketStore.ts');
          let stored = indiaMarketStore.getStoredCandles(keyInfo.symbol, 1250);
          let resolvedFromSqlite = keyInfo.symbol;
          if ((!stored || stored.length < 15) && /\.NS$/i.test(keyInfo.symbol)) {
            const boSym = keyInfo.symbol.replace(/\.NS$/i, '.BO');
            const boStored = indiaMarketStore.getStoredCandles(boSym, 1250);
            if (boStored && boStored.length >= 15) {
              stored = boStored;
              resolvedFromSqlite = boSym;
            }
          }
          if (stored && stored.length >= 15) {
            const sqliteCandles = keyInfo.interval === '1M'
              ? aggregateCandlesByMonth(stored, 1, 'Asia/Kolkata')
              : stored;
            if (sqliteCandles.length >= 2) {
              const sqlitePayload = {
                resolvedSymbol: resolvedFromSqlite,
                candles: sqliteCandles.slice(-1250),
                events: [],
                meta: {
                  exchangeName: resolvedFromSqlite.endsWith('.BO') ? 'BSE' : 'NSE',
                  exchangeTimezoneName: 'Asia/Kolkata',
                  currency: 'INR'
                },
                priceBasis: PRICE_BASIS,
                source: 'cache',
                providerNode: 'sqlite:india_market_store',
                feedName: '本地 SQLite 历史日线缓存 (离线降级)'
              };
              return formatKlineOutput(sqlitePayload, {
                keyInfo,
                fromCache: true,
                coalesced: false,
                stale: true,
                fetchedAt: sqliteCandles[sqliteCandles.length - 1].time * 1000
              });
            }
          }
        } catch {
          // SQLite fallback best-effort
        }
      }

      const sim = generateSimulatedSeries(keyInfo.symbol, keyInfo.interval);
      sim.fallbackReason = err?.message || 'External market API unreachable';
      return formatKlineOutput(sim, {
        keyInfo,
        fromCache: false,
        coalesced: false,
        stale: false,
        fetchedAt: nowFn()
      });
    }
  }

  async function getLatestTick(symbol: string, interval = '1d', range?: string) {
    const keyInfo = buildMarketCacheKey({ type: 'quote', symbol, interval, range });
    const klineKeyInfo = buildMarketCacheKey({ type: 'klines', symbol, interval, range });
    const ttlMs = getIntervalTtl(cfg.ttlMs.quote, keyInfo.interval, '1d');
    const maxStaleMs = getIntervalTtl(cfg.maxStaleMs, keyInfo.interval, '1d');

    if (!range) {
      const freshKline = klineCache.getEntry(klineKeyInfo.key, { allowStale: false });
      if (freshKline && freshKline.ageMs <= ttlMs && Array.isArray(freshKline.value?.candles) && freshKline.value.candles.length >= 1) {
        const formatted = formatKlineOutput(freshKline.value, {
          keyInfo,
          fromCache: true,
          coalesced: false,
          stale: false,
          fetchedAt: freshKline.createdAt
        });
        const last = formatted.candles[formatted.candles.length - 1];
        const prev = formatted.candles[formatted.candles.length - 2] || last;
        return {
          symbol: formatted.instrument.symbol,
          interval: keyInfo.interval,
          candle: last,
          prevClose: prev.close,
          source: formatted.source,
          feedName: formatted.feedName,
          cacheHit: true,
          coalesced: false,
          meta: formatted.meta,
          serverTime: formatted.serverTime
        };
      }
    }

    try {
      const loaded = await quoteCache.getOrLoad(
        keyInfo.key,
        async () => {
          if (keyInfo.provider === 'binance') {
            const lim = parseInt(String(keyInfo.range).replace('limit=', ''), 10) || 30;
            return fetchBinanceKlines(keyInfo.symbol, keyInfo.interval, lim);
          }
          return fetchYahooKlines(keyInfo.symbol, keyInfo.interval, keyInfo.range);
        },
        ttlMs,
        maxStaleMs
      );

      const formatted = formatKlineOutput(loaded.value, {
        keyInfo,
        fromCache: loaded.fromCache,
        coalesced: loaded.coalesced,
        stale: false,
        fetchedAt: loaded.createdAt
      });
      const last = formatted.candles[formatted.candles.length - 1];
      const prev = formatted.candles[formatted.candles.length - 2] || last;
      return {
        symbol: formatted.instrument.symbol,
        interval: keyInfo.interval,
        candle: last,
        prevClose: prev.close,
        source: formatted.source,
        feedName: formatted.feedName,
        cacheHit: formatted.cacheHit,
        coalesced: formatted.coalesced,
        meta: formatted.meta,
        serverTime: formatted.serverTime
      };
    } catch {
      const staleQuote =
        quoteCache.getEntry(keyInfo.key, { allowStale: true, maxStaleMs }) ||
        klineCache.getEntry(klineKeyInfo.key, { allowStale: true, maxStaleMs });

      if (staleQuote) {
        const formatted = formatKlineOutput(staleQuote.value, {
          keyInfo,
          fromCache: true,
          coalesced: false,
          stale: true,
          fetchedAt: staleQuote.createdAt
        });
        const last = formatted.candles[formatted.candles.length - 1];
        const prev = formatted.candles[formatted.candles.length - 2] || last;
        return {
          symbol: formatted.instrument.symbol,
          interval: keyInfo.interval,
          candle: last,
          prevClose: prev.close,
          source: 'cache',
          feedName: formatted.feedName,
          cacheHit: true,
          coalesced: false,
          meta: formatted.meta,
          serverTime: formatted.serverTime
        };
      }

      const sim = generateSimulatedSeries(keyInfo.symbol, keyInfo.interval);
      const formatted = formatKlineOutput(sim, {
        keyInfo,
        fromCache: false,
        coalesced: false,
        stale: false,
        fetchedAt: nowFn()
      });
      const last = formatted.candles[formatted.candles.length - 1];
      const prev = formatted.candles[formatted.candles.length - 2] || last;
      return {
        symbol: formatted.instrument.symbol,
        interval: keyInfo.interval,
        candle: last,
        prevClose: prev.close,
        source: 'simulated',
        feedName: formatted.feedName,
        cacheHit: false,
        coalesced: false,
        meta: formatted.meta,
        serverTime: formatted.serverTime
      };
    }
  }

  const getStockFundamentals = createFundamentalsLoader({
    fetchFn,
    nowFn,
    fetchTextWithTimeout,
    executeWithResilience,
    getKlines,
    fundamentalsCache
  });

  return {
    searchSymbols,
    getKlines,
    getLatestTick,
    getStockFundamentals,
    klineCache,
    quoteCache,
    fundamentalsCache,
    simCache,
    circuitBreaker
  };
}

export const marketService = createMarketService();
