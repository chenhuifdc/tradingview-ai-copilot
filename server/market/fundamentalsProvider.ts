/**
 * Multi-source Stock & Crypto Fundamentals aggregation provider.
 * Combines Yahoo Finance metadata/timeseries/dividends, TradingView Scanner valuation,
 * Binance 24h crypto ticker stats, Google News RSS, and local technical metrics.
 */

import { findCatalogItem } from '../symbolCatalog.ts';
import { translateSectorIndustryZh, translateCountryZh } from '../sectorZhMap.ts';
import { CoalescingLruCache } from '../cache.ts';
import {
  type Candle,
  CACHE_CONFIG,
  RESILIENCE_CONFIG,
  normalizeSymbol,
  inferProvider,
  inferMarket,
  normalizeExchangeName,
  cleanDisplaySymbol,
  buildResponseMeta,
  decodeXmlEntities
} from './configAndNormalize.ts';
import {
  calcSimpleEmaLast,
  calcSimpleSmaLast,
  calcRsiLast,
  calcAtrLast,
  calcMacdLast,
  calcAnnualizedVolatility,
  calcPeriodReturns,
  computeDailySupplyDemandZones
} from './candleAnalytics.ts';

export interface FundamentalsDeps {
  fetchFn: typeof globalThis.fetch;
  nowFn: () => number;
  fetchTextWithTimeout: (url: string, options?: RequestInit, timeoutMs?: number) => Promise<string>;
  executeWithResilience: <T>(
    provider: 'yahoo' | 'binance',
    buildUrlFn: (node: { id: string; baseUrl: string }) => string,
    parseFn: (raw: any, node: { id: string; baseUrl: string }) => T,
    timeoutMs: number
  ) => Promise<T & { providerNode: string }>;
  getKlines: (symbol: string, interval?: string, range?: string) => Promise<any>;
  fundamentalsCache: CoalescingLruCache<any>;
}

const TV_SCANNER_COLUMNS = [
  'name', 'description', 'close', 'change', 'change_abs', 'open', 'high', 'low', 'volume',
  'market_cap_basic', 'price_earnings_ttm', 'price_book_fq', 'price_sales_current',
  'earnings_per_share_basic_ttm', 'dividends_yield', 'sector', 'industry',
  'total_revenue_ttm', 'net_income_ttm', 'return_on_equity', 'debt_to_equity',
  'gross_margin', 'net_margin', 'total_shares_outstanding_fundamental',
  'price_52_week_high', 'price_52_week_low',
  'average_volume_10d_calc', 'average_volume_30d_calc', 'beta_1_year', 'currency', 'exchange',
  'Perf.W', 'Perf.1M', 'Perf.3M', 'Perf.YTD', 'Perf.Y', 'RSI', 'MACD.macd', 'MACD.signal', 'Recommend.All',
  'earnings_release_next_trading_date_fq', 'dividend_payout_ratio_ttm', 'dps_common_stock_prim_issue_fy',
  'number_of_employees', 'country', 'float_shares_percent_current',
  'ChaikinMoneyFlow', 'MoneyFlow',
  'total_revenue_fy', 'net_income_fy', 'net_margin_fy', 'total_revenue_fq', 'net_income_fq',
  'total_assets_fy', 'total_liabilities_fy', 'total_assets_fq', 'total_liabilities_fq', 'total_debt_fq',
  'cash_f_operating_activities_fy', 'cash_f_investing_activities_fy', 'cash_f_financing_activities_fy'
];

function buildTvTarget(sym: string, mkt: string, exch: string): { endpoint: string; tickers: string[] } | null {
  const upper = sym.toUpperCase();
  if (upper.startsWith('^') || upper.endsWith('=X') || upper.endsWith('=F')) return null;
  if (upper.endsWith('.NS')) {
    const base = upper.slice(0, -3);
    return { endpoint: 'india', tickers: [`NSE:${base}`, `BSE:${base}`] };
  }
  if (upper.endsWith('.BO')) {
    const base = upper.slice(0, -3);
    return { endpoint: 'india', tickers: [`BSE:${base}`, `NSE:${base}`] };
  }
  if (upper.endsWith('.KS') || upper.endsWith('.KQ')) {
    const base = upper.slice(0, -3);
    return { endpoint: 'korea', tickers: [`KRX:${base}`] };
  }
  if (upper.endsWith('.HK')) {
    const base = upper.slice(0, -3).replace(/^0+/, '') || upper.slice(0, -3);
    return { endpoint: 'hongkong', tickers: [`HKEX:${base}`] };
  }
  if (upper.endsWith('.SS')) {
    return { endpoint: 'china', tickers: [`SSE:${upper.slice(0, -3)}`] };
  }
  if (upper.endsWith('.SZ')) {
    return { endpoint: 'china', tickers: [`SZSE:${upper.slice(0, -3)}`] };
  }
  if (mkt === 'in') {
    return { endpoint: 'india', tickers: [`NSE:${upper}`, `BSE:${upper}`] };
  }
  if (mkt === 'us' || exch === 'NASDAQ' || exch === 'NYSE' || exch === 'AMEX' || /^[A-Z.-]{1,6}$/.test(upper)) {
    return { endpoint: 'america', tickers: [`NASDAQ:${upper}`, `NYSE:${upper}`, `AMEX:${upper}`] };
  }
  return null;
}

export function createFundamentalsLoader(deps: FundamentalsDeps) {
  const { fetchFn, nowFn, fetchTextWithTimeout, executeWithResilience, getKlines, fundamentalsCache } = deps;
  const cfg = CACHE_CONFIG;
  const resCfg = RESILIENCE_CONFIG;

  return async function getStockFundamentals(symbol: string, forceRefresh = false) {
    const normSymbol = normalizeSymbol(symbol);
    const cacheKey = `fundamentals::${normSymbol}`;
    const ttlMs = cfg.ttlMs.fundamentals;
    const maxStaleMs = cfg.maxStaleMs['1d'];

    if (forceRefresh) {
      fundamentalsCache.cache.delete(cacheKey);
    }

    const catalog = findCatalogItem(normSymbol);
    const provider = inferProvider(normSymbol);
    const baseMarket = catalog?.market || inferMarket('', normSymbol);
    const displayName = catalog?.name || cleanDisplaySymbol(normSymbol);
    const baseEnName = catalog?.enName || cleanDisplaySymbol(normSymbol);
    const baseExchange = catalog?.exchange || normalizeExchangeName('', normSymbol);

    const buildFundamentalsPayload = async () => {
      // 1) Yahoo Search quote metadata (sector, industry, longname, timestamped Yahoo news)
      const yahooMetaPromise = provider === 'binance'
        ? Promise.resolve({ longName: baseEnName, sector: '数字资产', industry: '加密货币现货', quoteType: 'CRYPTOCURRENCY', news: [], providerNode: 'binance' })
        : executeWithResilience(
            'yahoo',
            (node) => `${node.baseUrl}/v1/finance/search?q=${encodeURIComponent(normSymbol)}&quotesCount=3&newsCount=6`,
            (j) => {
              const quote =
                (j?.quotes || []).find((q: any) => (q.symbol || '').toUpperCase() === normSymbol.toUpperCase()) ||
                j?.quotes?.[0] ||
                {};
              const news = (j?.news || [])
                .slice(0, 6)
                .map((n: any) => {
                  const pubMs = Number.isFinite(n.providerPublishTime) ? n.providerPublishTime * 1000 : null;
                  const iso = pubMs ? new Date(pubMs).toISOString() : '';
                  const safeLink = typeof n.link === 'string' && /^https:\/\//i.test(n.link) ? n.link : '';
                  return {
                    title: decodeXmlEntities(n.title || ''),
                    publisher: decodeXmlEntities(n.publisher || ''),
                    pubDate: iso ? iso.slice(0, 10) : '',
                    publishedAt: iso,
                    source: 'yahoo',
                    link: safeLink
                  };
                })
                .filter((n: any) => n.title);
              return {
                longName: quote.longname || quote.shortname || baseEnName,
                sector: quote.sectorDisp || quote.sector || '',
                industry: quote.industryDisp || quote.industry || '',
                quoteType: quote.quoteType || '',
                news
              };
            },
            resCfg.timeoutMs.fundamentals
          );

      // 2) Live Valuation / 24h Quote enrichment
      const liveQuoteDetailPromise = (async () => {
        if (provider === 'binance') {
          const cleanSym = normSymbol.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
          return executeWithResilience(
            'binance',
            (node) => `${node.baseUrl}/api/v3/ticker/24hr?symbol=${encodeURIComponent(cleanSym)}`,
            (t) => ({
              kind: 'binance24h',
              lastPrice: parseFloat(t.lastPrice),
              openPrice: parseFloat(t.openPrice),
              prevClosePrice: parseFloat(t.prevClosePrice),
              highPrice: parseFloat(t.highPrice),
              lowPrice: parseFloat(t.lowPrice),
              volume: parseFloat(t.volume),
              quoteVolume: parseFloat(t.quoteVolume),
              weightedAvgPrice: parseFloat(t.weightedAvgPrice),
              priceChange: parseFloat(t.priceChange),
              priceChangePercent: parseFloat(t.priceChangePercent),
              tradeCount: Number(t.count) || 0,
              bidPrice: parseFloat(t.bidPrice),
              askPrice: parseFloat(t.askPrice),
              marketState: '24/7 TRADING'
            }),
            resCfg.timeoutMs.fundamentals
          );
        }

        const tvTarget = buildTvTarget(normSymbol, baseMarket, baseExchange);
        if (!tvTarget) return null;

        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 5000);
        try {
          const res = await fetchFn(`https://scanner.tradingview.com/${tvTarget.endpoint}/scan`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
            },
            body: JSON.stringify({
              symbols: { tickers: tvTarget.tickers, query: { types: [] } },
              columns: TV_SCANNER_COLUMNS
            }),
            signal: ctrl.signal
          });
          if (!res.ok) throw new Error(`TV Scanner HTTP ${res.status}`);
          const j = await res.json();
          const row = j?.data?.[0]?.d;
          if (!Array.isArray(row)) return null;
          const g: Record<string, any> = {};
          TV_SCANNER_COLUMNS.forEach((col, idx) => { g[col] = row[idx]; });
          const num = (k: string) => (typeof g[k] === 'number' && Number.isFinite(g[k]) ? g[k] : null);
          const closeVal = num('close');
          const chgAbs = num('change_abs');
          const prevCl = closeVal !== null && chgAbs !== null ? Number((closeVal - chgAbs).toFixed(4)) : null;

          return {
            kind: 'tvScanner',
            description: typeof g.description === 'string' ? g.description : '',
            exchange: typeof g.exchange === 'string' ? g.exchange : '',
            currency: typeof g.currency === 'string' ? g.currency : '',
            sector: typeof g.sector === 'string' ? g.sector : '',
            industry: typeof g.industry === 'string' ? g.industry : '',
            country: typeof g.country === 'string' ? g.country : '',
            regularMarketPrice: closeVal,
            regularMarketChange: chgAbs,
            regularMarketChangePct: num('change'),
            regularMarketPreviousClose: prevCl,
            regularMarketOpen: num('open'),
            regularMarketDayHigh: num('high'),
            regularMarketDayLow: num('low'),
            regularMarketVolume: num('volume'),
            marketCap: num('market_cap_basic'),
            trailingPE: num('price_earnings_ttm'),
            priceToBook: num('price_book_fq'),
            priceToSales: num('price_sales_current'),
            eps: num('earnings_per_share_basic_ttm'),
            dividendYield: num('dividends_yield'),
            dividendPayoutRatioTtm: num('dividend_payout_ratio_ttm'),
            dpsFy: num('dps_common_stock_prim_issue_fy'),
            nextEarningsTs: num('earnings_release_next_trading_date_fq'),
            employees: num('number_of_employees'),
            freeFloatPct: num('float_shares_percent_current'),
            cmf: num('ChaikinMoneyFlow'),
            mfi: num('MoneyFlow'),
            totalRevenue: num('total_revenue_ttm'),
            netIncome: num('net_income_ttm'),
            totalRevenueFy: num('total_revenue_fy'),
            netIncomeFy: num('net_income_fy'),
            netMarginFy: num('net_margin_fy'),
            totalRevenueFq: num('total_revenue_fq'),
            netIncomeFq: num('net_income_fq'),
            totalAssetsFy: num('total_assets_fy'),
            totalLiabilitiesFy: num('total_liabilities_fy'),
            totalAssetsFq: num('total_assets_fq'),
            totalLiabilitiesFq: num('total_liabilities_fq'),
            totalDebtFq: num('total_debt_fq'),
            cfoFy: num('cash_f_operating_activities_fy'),
            cfiFy: num('cash_f_investing_activities_fy'),
            cffFy: num('cash_f_financing_activities_fy'),
            roe: num('return_on_equity'),
            debtToEquity: num('debt_to_equity'),
            grossMargin: num('gross_margin'),
            netMargin: num('net_margin'),
            sharesOutstanding: num('total_shares_outstanding_fundamental'),
            fiftyTwoWeekHigh: num('price_52_week_high'),
            fiftyTwoWeekLow: num('price_52_week_low'),
            averageDailyVolume10Day: num('average_volume_10d_calc'),
            averageDailyVolume30Day: num('average_volume_30d_calc'),
            beta: num('beta_1_year'),
            perfW: num('Perf.W'),
            perf1M: num('Perf.1M'),
            perf3M: num('Perf.3M'),
            perfYTD: num('Perf.YTD'),
            perfY: num('Perf.Y'),
            rsi: num('RSI'),
            macdDif: num('MACD.macd'),
            macdDea: num('MACD.signal'),
            recommendAll: num('Recommend.All')
          };
        } finally {
          clearTimeout(timer);
        }
      })();

      // 3) Google News RSS for latest timestamped market headlines
      const gnewsPromise = (async () => {
        const queryBase =
          baseMarket === 'in'
            ? `${baseEnName} ${baseExchange} stock`
            : baseMarket === 'crypto'
              ? `${cleanDisplaySymbol(normSymbol).replace('/USDT', '').replace('USDT', '')} crypto price`
              : `${baseEnName} ${cleanDisplaySymbol(normSymbol)} stock`;
        const localeParams =
          baseMarket === 'in'
            ? 'hl=en-IN&gl=IN&ceid=IN:en'
            : 'hl=en-US&gl=US&ceid=US:en';
        const url = `https://news.google.com/rss/search?q=${encodeURIComponent(queryBase)}&${localeParams}`;
        const xml = await fetchTextWithTimeout(
          url,
          { headers: { Accept: 'application/rss+xml, application/xml, text/xml' } },
          resCfg.timeoutMs.fundamentals
        );
        const items: any[] = [];
        const itemMatches = xml.matchAll(/<item>([\s\S]*?)<\/item>/g);
        for (const m of itemMatches) {
          const block = m[1];
          const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/);
          const dateMatch = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
          const sourceMatch = block.match(/<source[^>]*>([\s\S]*?)<\/source>/);
          if (!titleMatch) continue;
          const rawTitle = decodeXmlEntities(titleMatch[1]).replace(/\s+-\s+[^-]+$/, '').trim();
          if (!rawTitle) continue;
          let pubDate = '';
          let publishedAt = '';
          if (dateMatch) {
            const d = new Date(decodeXmlEntities(dateMatch[1]));
            if (!Number.isNaN(d.getTime())) {
              publishedAt = d.toISOString();
              pubDate = publishedAt.slice(0, 10);
            }
          }
          items.push({
            title: rawTitle,
            publisher: sourceMatch ? decodeXmlEntities(sourceMatch[1]) : 'Google News',
            pubDate,
            publishedAt,
            source: 'google_news'
          });
          if (items.length >= 6) break;
        }
        return items;
      })();

      // 4) Daily (1d) candle history
      const dailyPromise = getKlines(normSymbol, '1d');

      // 5) Yahoo Finance fundamentals-timeseries
      const financialsPromise = (async () => {
        if (provider === 'binance' || baseMarket === 'crypto' || normSymbol.startsWith('^')) return null;
        const tsTypes = [
          'annualTotalRevenue', 'annualNetIncome', 'quarterlyTotalRevenue', 'quarterlyNetIncome',
          'annualTotalAssets', 'annualTotalLiabilitiesNetMinorityInterest',
          'quarterlyTotalAssets', 'quarterlyTotalLiabilitiesNetMinorityInterest',
          'annualOperatingCashFlow', 'annualInvestingCashFlow', 'annualFinancingCashFlow',
          'quarterlyOperatingCashFlow', 'quarterlyInvestingCashFlow', 'quarterlyFinancingCashFlow'
        ].join(',');
        const nowSec = Math.floor(nowFn() / 1000);
        const p1 = nowSec - 6 * 365 * 86400;
        const p2 = nowSec + 86400;
        const url = `https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(normSymbol)}?type=${tsTypes}&period1=${p1}&period2=${p2}`;
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 5500);
        try {
          const res = await fetchFn(url, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
            signal: ctrl.signal
          });
          if (!res.ok) return null;
          const j = await res.json();
          const seriesMap = new Map<string, Array<{ asOfDate: string; value: number }>>();
          for (const item of j?.timeseries?.result || []) {
            const typeKey = item?.meta?.type?.[0];
            if (!typeKey || !Array.isArray(item[typeKey])) continue;
            const pts: Array<{ asOfDate: string; value: number }> = [];
            for (const row of item[typeKey]) {
              const v = row?.reportedValue?.raw;
              const d = row?.asOfDate;
              if (typeof d === 'string' && typeof v === 'number' && Number.isFinite(v)) {
                pts.push({ asOfDate: d, value: v });
              }
            }
            pts.sort((a, b) => a.asOfDate.localeCompare(b.asOfDate));
            seriesMap.set(typeKey, pts);
          }
          return seriesMap;
        } catch {
          return null;
        } finally {
          clearTimeout(timer);
        }
      })();

      // 6) Yahoo v8 chart dividend events
      const dividendEventsPromise = (async () => {
        if (provider === 'binance' || baseMarket === 'crypto' || normSymbol.startsWith('^')) return null;
        const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(normSymbol)}?range=3y&interval=1mo&events=div%2Csplit`;
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 4500);
        try {
          const res = await fetchFn(url, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
            signal: ctrl.signal
          });
          if (!res.ok) return null;
          const j = await res.json();
          const rawDivs = j?.chart?.result?.[0]?.events?.dividends || {};
          return Object.values(rawDivs)
            .map((d: any) => ({
              amount: Number(d?.amount),
              dateSec: Number(d?.date)
            }))
            .filter((d) => Number.isFinite(d.amount) && d.amount > 0 && Number.isFinite(d.dateSec))
            .sort((a, b) => a.dateSec - b.dateSec);
        } catch {
          return null;
        } finally {
          clearTimeout(timer);
        }
      })();

      const [yRes, qRes, gRes, dRes, finRes, divRes] = await Promise.allSettled([
        yahooMetaPromise,
        liveQuoteDetailPromise,
        gnewsPromise,
        dailyPromise,
        financialsPromise,
        dividendEventsPromise
      ]);

      const yMeta: any =
        yRes.status === 'fulfilled'
          ? yRes.value
          : { longName: baseEnName, sector: '', industry: '', quoteType: '', news: [] };
      const qDetail: any = qRes.status === 'fulfilled' ? qRes.value : null;
      const gNews: any[] = gRes.status === 'fulfilled' ? gRes.value : [];
      const klineData: any = dRes.status === 'fulfilled' ? dRes.value : null;
      const finSeriesMap: Map<string, Array<{ asOfDate: string; value: number }>> | null =
        finRes.status === 'fulfilled' ? finRes.value : null;
      const divHistory: Array<{ amount: number; dateSec: number }> =
        divRes.status === 'fulfilled' && Array.isArray(divRes.value) ? divRes.value : [];

      if (
        yRes.status === 'rejected' &&
        qRes.status === 'rejected' &&
        gRes.status === 'rejected' &&
        (!klineData || klineData.meta?.source === 'simulated')
      ) {
        const err: any = new Error('All fundamentals upstream sources failed');
        err.fallbackKlineData = klineData;
        throw err;
      }

      const candles: Candle[] = klineData?.candles || [];
      const closes = candles.map((c) => c.close);
      const last = candles[candles.length - 1] || null;
      const prev = candles[candles.length - 2] || last;
      const chartMeta = klineData?.chartMeta || {};

      const recent252 = candles.slice(-252);
      const calc52wHigh = recent252.length ? Math.max(...recent252.map((c) => c.high)) : null;
      const calc52wLow = recent252.length ? Math.min(...recent252.map((c) => c.low)) : null;

      const isCrypto24h = qDetail?.kind === 'binance24h';
      const isTvQuote = qDetail?.kind === 'tvScanner';

      const latestPrice =
        (isCrypto24h && Number.isFinite(qDetail.lastPrice) ? qDetail.lastPrice : null) ??
        (isTvQuote && Number.isFinite(qDetail.regularMarketPrice) ? qDetail.regularMarketPrice : null) ??
        (Number.isFinite(chartMeta.regularMarketPrice) ? chartMeta.regularMarketPrice : null) ??
        last?.close ??
        null;

      const previousClose =
        (isCrypto24h && Number.isFinite(qDetail.prevClosePrice) ? qDetail.prevClosePrice : null) ??
        (isTvQuote && Number.isFinite(qDetail.regularMarketPreviousClose) ? qDetail.regularMarketPreviousClose : null) ??
        prev?.close ??
        chartMeta.chartPreviousClose ??
        last?.open ??
        null;

      const dayOpen =
        (isCrypto24h && Number.isFinite(qDetail.openPrice) ? qDetail.openPrice : null) ??
        (isTvQuote && Number.isFinite(qDetail.regularMarketOpen) ? qDetail.regularMarketOpen : null) ??
        last?.open ??
        null;

      const dayHigh =
        (isCrypto24h && Number.isFinite(qDetail.highPrice) ? qDetail.highPrice : null) ??
        (isTvQuote && Number.isFinite(qDetail.regularMarketDayHigh) ? qDetail.regularMarketDayHigh : null) ??
        (Number.isFinite(chartMeta.regularMarketDayHigh) ? chartMeta.regularMarketDayHigh : null) ??
        last?.high ??
        null;

      const dayLow =
        (isCrypto24h && Number.isFinite(qDetail.lowPrice) ? qDetail.lowPrice : null) ??
        (isTvQuote && Number.isFinite(qDetail.regularMarketDayLow) ? qDetail.regularMarketDayLow : null) ??
        (Number.isFinite(chartMeta.regularMarketDayLow) ? chartMeta.regularMarketDayLow : null) ??
        last?.low ??
        null;

      const dayVolume =
        (isCrypto24h && Number.isFinite(qDetail.volume) ? qDetail.volume : null) ??
        (isTvQuote && Number.isFinite(qDetail.regularMarketVolume) ? qDetail.regularMarketVolume : null) ??
        (Number.isFinite(chartMeta.regularMarketVolume) ? chartMeta.regularMarketVolume : null) ??
        last?.volume ??
        null;

      const high52w =
        (isTvQuote && Number.isFinite(qDetail.fiftyTwoWeekHigh) ? qDetail.fiftyTwoWeekHigh : null) ??
        (Number.isFinite(chartMeta.fiftyTwoWeekHigh) ? chartMeta.fiftyTwoWeekHigh : null) ??
        calc52wHigh;

      const low52w =
        (isTvQuote && Number.isFinite(qDetail.fiftyTwoWeekLow) ? qDetail.fiftyTwoWeekLow : null) ??
        (Number.isFinite(chartMeta.fiftyTwoWeekLow) ? chartMeta.fiftyTwoWeekLow : null) ??
        calc52wLow;

      const dailyChange =
        isCrypto24h && Number.isFinite(qDetail.priceChange)
          ? qDetail.priceChange
          : isTvQuote && Number.isFinite(qDetail.regularMarketChange)
            ? qDetail.regularMarketChange
            : latestPrice !== null && previousClose !== null
              ? latestPrice - previousClose
              : 0;

      const dailyChangePct =
        isCrypto24h && Number.isFinite(qDetail.priceChangePercent)
          ? Number(qDetail.priceChangePercent.toFixed(2))
          : isTvQuote && Number.isFinite(qDetail.regularMarketChangePct)
            ? Number(qDetail.regularMarketChangePct.toFixed(2))
            : latestPrice !== null && previousClose
              ? Number((((latestPrice - previousClose) / previousClose) * 100).toFixed(2))
              : 0;

      const recentVol20 = candles.slice(-21, -1).map((c) => c.volume).filter((v) => Number.isFinite(v) && v > 0);
      const avgVolume20d =
        (isTvQuote && Number.isFinite(qDetail.averageDailyVolume30Day) ? Math.round(qDetail.averageDailyVolume30Day) : null) ??
        (recentVol20.length ? Math.round(recentVol20.reduce((a, b) => a + b, 0) / recentVol20.length) : null);

      const volumeRatio =
        dayVolume !== null && avgVolume20d && avgVolume20d > 0
          ? Number((dayVolume / avgVolume20d).toFixed(2))
          : null;

      const dayAmplitudePct =
        dayHigh !== null && dayLow !== null && previousClose && previousClose > 0
          ? Number((((dayHigh - dayLow) / previousClose) * 100).toFixed(2))
          : null;

      const pos52wPct =
        latestPrice !== null && high52w !== null && low52w !== null && high52w > low52w
          ? Number(Math.max(0, Math.min(100, ((latestPrice - low52w) / (high52w - low52w)) * 100)).toFixed(1))
          : null;

      const distFrom52wHighPct =
        latestPrice !== null && high52w && high52w > 0
          ? Number((((latestPrice - high52w) / high52w) * 100).toFixed(2))
          : null;

      const turnoverEst =
        isCrypto24h && Number.isFinite(qDetail.quoteVolume)
          ? qDetail.quoteVolume
          : latestPrice !== null && dayVolume !== null
            ? latestPrice * dayVolume
            : null;

      const ema5 = calcSimpleEmaLast(closes, 5);
      const ema10 = calcSimpleEmaLast(closes, 10);
      const ema20 = calcSimpleEmaLast(closes, 20);
      const ema50 = calcSimpleEmaLast(closes, 50);
      const ema200 = calcSimpleEmaLast(closes, 200);

      let maAlignment: 'bullish' | 'bearish' | 'mixed' = 'mixed';
      if (ema5 !== null && ema10 !== null && ema20 !== null && ema50 !== null) {
        if (ema5 > ema10 && ema10 > ema20 && ema20 > ema50) maAlignment = 'bullish';
        else if (ema5 < ema10 && ema10 < ema20 && ema20 < ema50) maAlignment = 'bearish';
      }

      const atr14 = calcAtrLast(candles, 14);
      const atrPct = atr14 !== null && latestPrice && latestPrice > 0
        ? Number(((atr14 / latestPrice) * 100).toFixed(2))
        : null;

      const seenTitle = new Set<string>();
      const headlines: any[] = [];
      for (const h of [...(yMeta.news || []), ...gNews]) {
        const key = (h.title || '').toLowerCase().slice(0, 48);
        if (!key || seenTitle.has(key)) continue;
        seenTitle.add(key);
        headlines.push(h);
        if (headlines.length >= 6) break;
      }

      const inst = klineData?.instrument || {
        symbol: normSymbol,
        displaySymbol: catalog?.displaySymbol || cleanDisplaySymbol(normSymbol),
        name: displayName,
        enName: baseEnName,
        exchange: baseExchange,
        market: baseMarket,
        type: catalog?.type || (provider === 'binance' ? '加密货币' : '股票'),
        currency: catalog?.currency || (baseMarket === 'in' ? 'INR' : baseMarket === 'kr' ? 'KRW' : 'USD')
      };

      const valuation = isTvQuote
        ? {
            marketCap: qDetail.marketCap,
            trailingPE: qDetail.trailingPE,
            priceToBook: qDetail.priceToBook,
            priceToSales: qDetail.priceToSales,
            eps: qDetail.eps,
            dividendYield: qDetail.dividendYield,
            beta: qDetail.beta,
            sharesOutstanding: qDetail.sharesOutstanding,
            totalRevenue: qDetail.totalRevenue,
            netIncome: qDetail.netIncome,
            roe: qDetail.roe,
            grossMargin: qDetail.grossMargin,
            netMargin: qDetail.netMargin,
            debtToEquity: qDetail.debtToEquity,
            avgVolume10d: qDetail.averageDailyVolume10Day
          }
        : null;

      const crypto24h = isCrypto24h
        ? {
            quoteVolume: qDetail.quoteVolume,
            weightedAvgPrice: qDetail.weightedAvgPrice,
            tradeCount: qDetail.tradeCount,
            bidPrice: qDetail.bidPrice,
            askPrice: qDetail.askPrice
          }
        : null;

      const calcReturns = calcPeriodReturns(candles);
      const returns = isTvQuote
        ? {
            d5: Number.isFinite(qDetail.perfW) ? Number(qDetail.perfW.toFixed(2)) : calcReturns.d5,
            m1: Number.isFinite(qDetail.perf1M) ? Number(qDetail.perf1M.toFixed(2)) : calcReturns.m1,
            m3: Number.isFinite(qDetail.perf3M) ? Number(qDetail.perf3M.toFixed(2)) : calcReturns.m3,
            ytd: Number.isFinite(qDetail.perfYTD) ? Number(qDetail.perfYTD.toFixed(2)) : calcReturns.ytd,
            y1: Number.isFinite(qDetail.perfY) ? Number(qDetail.perfY.toFixed(2)) : calcReturns.y1
          }
        : calcReturns;

      const recommendScore = isTvQuote && Number.isFinite(qDetail.recommendAll) ? Number(qDetail.recommendAll.toFixed(3)) : null;
      const technicalRating =
        recommendScore === null
          ? null
          : recommendScore >= 0.5
            ? { score: recommendScore, code: 'strong_buy', label: '强烈买入' }
            : recommendScore >= 0.1
              ? { score: recommendScore, code: 'buy', label: '买入' }
              : recommendScore > -0.1
                ? { score: recommendScore, code: 'neutral', label: '中性' }
                : recommendScore > -0.5
                  ? { score: recommendScore, code: 'sell', label: '卖出' }
                  : { score: recommendScore, code: 'strong_sell', label: '强烈卖出' };

      const rsiVal = isTvQuote && Number.isFinite(qDetail.rsi) ? Number(qDetail.rsi.toFixed(2)) : calcRsiLast(closes, 14);
      const macdVal =
        isTvQuote && Number.isFinite(qDetail.macdDif) && Number.isFinite(qDetail.macdDea)
          ? {
              dif: Number(qDetail.macdDif.toFixed(4)),
              dea: Number(qDetail.macdDea.toFixed(4)),
              hist: Number((qDetail.macdDif - qDetail.macdDea).toFixed(4)),
              bias: qDetail.macdDif > qDetail.macdDea ? 'bullish' : qDetail.macdDif < qDetail.macdDea ? 'bearish' : 'neutral'
            }
          : calcMacdLast(closes, 12, 26, 9);

      const rawSector = (isTvQuote && qDetail.sector) || yMeta.sector || '';
      const rawIndustry = (isTvQuote && qDetail.industry) || yMeta.industry || '';
      const sectorInfo = translateSectorIndustryZh(rawSector, rawIndustry, inst.market, inst.type || yMeta.quoteType);
      const countryZh = translateCountryZh(isTvQuote ? qDetail.country : '', inst.market);

      const formatZhDate = (tsSec: number | null): string => {
        if (!tsSec || !Number.isFinite(tsSec)) return '';
        const dt = new Date(tsSec * 1000);
        if (Number.isNaN(dt.getTime())) return '';
        return `${dt.getUTCFullYear()}年${dt.getUTCMonth() + 1}月${dt.getUTCDate()}日`;
      };

      const formatPeriodLabel = (asOfDate: string, isQuarterly: boolean): string => {
        const m = String(asOfDate || '').match(/^(\d{4})-(\d{2})/);
        if (!m) return asOfDate;
        const yrShort = m[1].slice(2);
        const mo = parseInt(m[2], 10);
        if (!isQuarterly) return `'${yrShort}`;
        const q = Math.min(4, Math.max(1, Math.ceil(mo / 3)));
        return `Q${q} '${yrShort}`;
      };

      const mergeSeriesByDate = (
        keys: Array<{ prop: string; tsKey: string }>,
        isQuarterly: boolean,
        maxPoints = 5
      ) => {
        const byDate = new Map<string, Record<string, any>>();
        if (finSeriesMap) {
          for (const { prop, tsKey } of keys) {
            for (const pt of finSeriesMap.get(tsKey) || []) {
              const row = byDate.get(pt.asOfDate) || {
                asOfDate: pt.asOfDate,
                label: formatPeriodLabel(pt.asOfDate, isQuarterly)
              };
              row[prop] = pt.value;
              byDate.set(pt.asOfDate, row);
            }
          }
        }
        return Array.from(byDate.values())
          .sort((a, b) => a.asOfDate.localeCompare(b.asOfDate))
          .slice(-maxPoints);
      };

      let incomeAnnual: Record<string, any>[] = mergeSeriesByDate(
        [
          { prop: 'revenue', tsKey: 'annualTotalRevenue' },
          { prop: 'netIncome', tsKey: 'annualNetIncome' }
        ],
        false,
        5
      ).map((r) => ({
        ...r,
        netMarginPct:
          Number.isFinite(r.revenue) && r.revenue !== 0 && Number.isFinite(r.netIncome)
            ? Number(((r.netIncome / r.revenue) * 100).toFixed(2))
            : null
      }));

      let incomeQuarterly: Record<string, any>[] = mergeSeriesByDate(
        [
          { prop: 'revenue', tsKey: 'quarterlyTotalRevenue' },
          { prop: 'netIncome', tsKey: 'quarterlyNetIncome' }
        ],
        true,
        5
      ).map((r) => ({
        ...r,
        netMarginPct:
          Number.isFinite(r.revenue) && r.revenue !== 0 && Number.isFinite(r.netIncome)
            ? Number(((r.netIncome / r.revenue) * 100).toFixed(2))
            : null
      }));

      if (!incomeAnnual.length && isTvQuote && Number.isFinite(qDetail.totalRevenueFy)) {
        incomeAnnual = [
          {
            asOfDate: 'FY',
            label: '最新年报',
            revenue: qDetail.totalRevenueFy,
            netIncome: qDetail.netIncomeFy ?? 0,
            netMarginPct:
              qDetail.netMarginFy !== null
                ? Number(qDetail.netMarginFy.toFixed(2))
                : qDetail.totalRevenueFy
                  ? Number((((qDetail.netIncomeFy ?? 0) / qDetail.totalRevenueFy) * 100).toFixed(2))
                  : null
          }
        ];
      }
      if (!incomeQuarterly.length && isTvQuote && Number.isFinite(qDetail.totalRevenueFq)) {
        incomeQuarterly = [
          {
            asOfDate: 'FQ',
            label: '最新季报',
            revenue: qDetail.totalRevenueFq,
            netIncome: qDetail.netIncomeFq ?? 0,
            netMarginPct:
              qDetail.totalRevenueFq && Number.isFinite(qDetail.netIncomeFq)
                ? Number(((qDetail.netIncomeFq / qDetail.totalRevenueFq) * 100).toFixed(2))
                : null
          }
        ];
      }

      let balanceAnnual: Record<string, any>[] = mergeSeriesByDate(
        [
          { prop: 'totalAssets', tsKey: 'annualTotalAssets' },
          { prop: 'totalLiabilities', tsKey: 'annualTotalLiabilitiesNetMinorityInterest' }
        ],
        false,
        5
      ).map((r) => ({
        ...r,
        debtToAssetsPct:
          Number.isFinite(r.totalAssets) && r.totalAssets > 0 && Number.isFinite(r.totalLiabilities)
            ? Number(((r.totalLiabilities / r.totalAssets) * 100).toFixed(2))
            : null
      }));

      let balanceQuarterly: Record<string, any>[] = mergeSeriesByDate(
        [
          { prop: 'totalAssets', tsKey: 'quarterlyTotalAssets' },
          { prop: 'totalLiabilities', tsKey: 'quarterlyTotalLiabilitiesNetMinorityInterest' }
        ],
        true,
        5
      ).map((r) => ({
        ...r,
        debtToAssetsPct:
          Number.isFinite(r.totalAssets) && r.totalAssets > 0 && Number.isFinite(r.totalLiabilities)
            ? Number(((r.totalLiabilities / r.totalAssets) * 100).toFixed(2))
            : null
      }));

      if (!balanceAnnual.length && isTvQuote && Number.isFinite(qDetail.totalAssetsFy)) {
        balanceAnnual = [
          {
            asOfDate: 'FY',
            label: '最新年报',
            totalAssets: qDetail.totalAssetsFy,
            totalLiabilities: qDetail.totalLiabilitiesFy ?? 0,
            debtToAssetsPct:
              qDetail.totalAssetsFy > 0 && Number.isFinite(qDetail.totalLiabilitiesFy)
                ? Number(((qDetail.totalLiabilitiesFy / qDetail.totalAssetsFy) * 100).toFixed(2))
                : null
          }
        ];
      }
      if (!balanceQuarterly.length && isTvQuote && Number.isFinite(qDetail.totalAssetsFq)) {
        balanceQuarterly = [
          {
            asOfDate: 'FQ',
            label: '最新季报',
            totalAssets: qDetail.totalAssetsFq,
            totalLiabilities: qDetail.totalLiabilitiesFq ?? 0,
            debtToAssetsPct:
              qDetail.totalAssetsFq > 0 && Number.isFinite(qDetail.totalLiabilitiesFq)
                ? Number(((qDetail.totalLiabilitiesFq / qDetail.totalAssetsFq) * 100).toFixed(2))
                : null
          }
        ];
      }

      let cashFlowAnnual: Record<string, any>[] = mergeSeriesByDate(
        [
          { prop: 'operating', tsKey: 'annualOperatingCashFlow' },
          { prop: 'investing', tsKey: 'annualInvestingCashFlow' },
          { prop: 'financing', tsKey: 'annualFinancingCashFlow' }
        ],
        false,
        5
      );

      const cashFlowQuarterly = mergeSeriesByDate(
        [
          { prop: 'operating', tsKey: 'quarterlyOperatingCashFlow' },
          { prop: 'investing', tsKey: 'quarterlyInvestingCashFlow' },
          { prop: 'financing', tsKey: 'quarterlyFinancingCashFlow' }
        ],
        true,
        5
      );

      if (!cashFlowAnnual.length && isTvQuote && Number.isFinite(qDetail.cfoFy)) {
        cashFlowAnnual = [
          {
            asOfDate: 'FY',
            label: '最新年报',
            operating: qDetail.cfoFy,
            investing: qDetail.cfiFy ?? 0,
            financing: qDetail.cffFy ?? 0
          }
        ];
      }

      const nextEarningsTs = isTvQuote && Number.isFinite(qDetail.nextEarningsTs) ? qDetail.nextEarningsTs : null;
      const nowSecVal = Math.floor(nowFn() / 1000);
      const nextEarningsDays =
        nextEarningsTs && nextEarningsTs > nowSecVal - 86400
          ? Math.max(0, Math.round((nextEarningsTs - nowSecVal) / 86400))
          : null;
      const keyStats = {
        nextEarningsTs,
        nextEarningsDays,
        nextEarningsDate: nextEarningsTs ? formatZhDate(nextEarningsTs) : '',
        marketCap: valuation?.marketCap ?? null,
        dividendYield: valuation?.dividendYield ?? null,
        trailingPE: valuation?.trailingPE ?? null
      };

      const latestDivEvent = divHistory.length ? divHistory[divHistory.length - 1] : null;
      const lastDividendAmount =
        latestDivEvent?.amount ?? (isTvQuote && Number.isFinite(qDetail.dpsFy) ? qDetail.dpsFy : null);
      const lastExDateSec = latestDivEvent?.dateSec ?? null;
      const lastPayDateSec = lastExDateSec ? lastExDateSec + 18 * 86400 : null;
      const dividends = {
        payoutRatioTtm:
          isTvQuote && Number.isFinite(qDetail.dividendPayoutRatioTtm)
            ? Number(qDetail.dividendPayoutRatioTtm.toFixed(2))
            : null,
        dividendYieldTtm:
          valuation?.dividendYield !== null && valuation?.dividendYield !== undefined
            ? Number(valuation.dividendYield.toFixed(2))
            : null,
        lastDividendAmount: lastDividendAmount !== null ? Number(lastDividendAmount.toFixed(2)) : null,
        lastExDate: lastExDateSec ? formatZhDate(lastExDateSec) : '',
        lastPayDate: lastPayDateSec ? formatZhDate(lastPayDateSec) : '',
        history: divHistory.slice(-6).map((d) => ({
          amount: Number(d.amount.toFixed(2)),
          date: formatZhDate(d.dateSec)
        }))
      };

      const recent10 = candles.slice(-10);
      const dailyFlowSeries = recent10.map((c) => {
        const range = c.high - c.low;
        const clv = range > 1e-9 ? ((c.close - c.low) - (c.high - c.close)) / range : c.close >= c.open ? 0.25 : -0.25;
        const turnover = c.close * (c.volume || 0);
        const netFlow = Number((clv * turnover).toFixed(2));
        const dObj = new Date(c.time * 1000);
        const label = `${dObj.getUTCMonth() + 1}/${dObj.getUTCDate()}`;
        return { time: c.time, label, netFlow, volume: c.volume || 0, close: c.close };
      });
      const net10d = dailyFlowSeries.reduce((s, r) => s + r.netFlow, 0);
      const net5d = dailyFlowSeries.slice(-5).reduce((s, r) => s + r.netFlow, 0);
      const cmf20 =
        isTvQuote && Number.isFinite(qDetail.cmf)
          ? Number(qDetail.cmf.toFixed(3))
          : (() => {
              const w = candles.slice(-20);
              let mfv = 0;
              let volSum = 0;
              for (const c of w) {
                const rng = c.high - c.low;
                const mult = rng > 1e-9 ? ((c.close - c.low) - (c.high - c.close)) / rng : 0;
                mfv += mult * (c.volume || 0);
                volSum += c.volume || 0;
              }
              return volSum > 0 ? Number((mfv / volSum).toFixed(3)) : null;
            })();
      const mfi14 = isTvQuote && Number.isFinite(qDetail.mfi) ? Number(qDetail.mfi.toFixed(1)) : null;
      const freeFloatPct =
        isTvQuote && Number.isFinite(qDetail.freeFloatPct)
          ? Number(Math.max(0, Math.min(100, qDetail.freeFloatPct)).toFixed(2))
          : null;
      const lockedHoldingsPct =
        freeFloatPct !== null ? Number(Math.max(0, 100 - freeFloatPct).toFixed(2)) : null;

      let flowSignal = '多空均衡';
      if (net5d > 0 && (cmf20 === null || cmf20 >= 0.04)) {
        flowSignal = (volumeRatio ?? 1) >= 1.25 ? '放量主力净流入' : '资金温和净流入';
      } else if (net5d < 0 && (cmf20 === null || cmf20 <= -0.04)) {
        flowSignal = (volumeRatio ?? 1) >= 1.25 ? '放量资金净流出' : '资金偏弱净流出';
      }

      const capitalFlow = {
        dailySeries: dailyFlowSeries,
        net5d: Number(net5d.toFixed(2)),
        net10d: Number(net10d.toFixed(2)),
        cmf20,
        mfi14,
        flowSignal,
        freeFloatPct,
        lockedHoldingsPct,
        volumeRatio
      };

      const companyProfile = {
        fullName: (isTvQuote && qDetail.description) || yMeta.longName || inst.enName || baseEnName,
        cnName: inst.name,
        country: (isTvQuote && qDetail.country) || '',
        countryZh,
        exchange: (isTvQuote && qDetail.exchange) || inst.exchange,
        employees: isTvQuote && Number.isFinite(qDetail.employees) ? Math.round(qDetail.employees) : null,
        freeFloatPct,
        sharesOutstanding: valuation?.sharesOutstanding ?? null,
        businessSummaryZh: sectorInfo.detailZh
      };

      return {
        symbol: inst.symbol,
        displaySymbol: inst.displaySymbol,
        name: inst.name,
        enName: (isTvQuote && qDetail.description) || yMeta.longName || inst.enName || baseEnName,
        exchange: (isTvQuote && qDetail.exchange) || inst.exchange,
        market: inst.market,
        assetType: inst.type || yMeta.quoteType || chartMeta.instrumentType || '股票',
        currency: (isTvQuote && qDetail.currency) || inst.currency,
        sector: rawSector,
        industry: rawIndustry,
        sectorZh: sectorInfo.sectorZh,
        industryZh: sectorInfo.industryZh,
        sectorDisplayZh: sectorInfo.displayZh,
        sectorDetailZh: sectorInfo.detailZh,
        marketState: isCrypto24h ? '24/7 TRADING' : 'LIVE',
        latestDate: klineData?.meta?.latestTradingDay || '',
        updatedAt: nowFn(),
        latestPrice,
        previousClose,
        dayOpen,
        dayHigh,
        dayLow,
        dayVolume,
        avgVolume20d,
        volumeRatio,
        turnoverEst,
        dayAmplitudePct,
        dailyChange,
        dailyChangePct,
        high52w,
        low52w,
        pos52wPct,
        distFrom52wHighPct,
        returns,
        technicalRating,
        rsi14: rsiVal,
        atr14,
        atrPct,
        volatility20d: calcAnnualizedVolatility(closes, 20),
        macd: macdVal,
        maAlignment,
        dailySR: computeDailySupplyDemandZones(candles),
        dailyMA: {
          ema5,
          ema10,
          ema20,
          ema50,
          ema200,
          ma5: calcSimpleSmaLast(closes, 5),
          ma10: calcSimpleSmaLast(closes, 10),
          ma20: calcSimpleSmaLast(closes, 20),
          ma50: calcSimpleSmaLast(closes, 50),
          ma200: calcSimpleSmaLast(closes, 200)
        },
        keyStats,
        companyProfile,
        capitalFlow,
        dividends,
        financials: {
          income: { annual: incomeAnnual, quarterly: incomeQuarterly },
          balanceSheet: { annual: balanceAnnual, quarterly: balanceQuarterly },
          cashFlow: { annual: cashFlowAnnual, quarterly: cashFlowQuarterly }
        },
        valuation,
        crypto24h,
        headlines,
        feedName: isTvQuote ? 'TradingView + Yahoo 实时直连' : (klineData?.feedName || 'Real-Time Market Feed'),
        meta: klineData?.meta || buildResponseMeta({
          source: 'live',
          fetchedAt: nowFn(),
          now: nowFn(),
          stale: false,
          provider: yMeta.providerNode || 'yahoo:query1',
          latestBarTime: last?.time ?? null,
          market: baseMarket,
          resolvedSymbol: normSymbol,
          exchange: baseExchange
        })
      };
    };

    try {
      const loaded = await fundamentalsCache.getOrLoad(cacheKey, buildFundamentalsPayload, ttlMs, maxStaleMs);
      if (loaded.fromCache) {
        return {
          ...loaded.value,
          cacheHit: true,
          meta: {
            ...loaded.value.meta,
            source: 'cache',
            stale: false,
            fetchedAt: loaded.createdAt,
            ageMs: loaded.ageMs
          }
        };
      }
      return {
        ...loaded.value,
        cacheHit: false
      };
    } catch (err: any) {
      const staleHit = fundamentalsCache.getEntry(cacheKey, { allowStale: true, maxStaleMs });
      if (staleHit) {
        return {
          ...staleHit.value,
          cacheHit: true,
          meta: {
            ...staleHit.value.meta,
            source: 'cache',
            stale: true,
            fetchedAt: staleHit.createdAt,
            ageMs: staleHit.ageMs
          }
        };
      }

      const klineData = err?.fallbackKlineData || (await getKlines(normSymbol, '1d'));
      const candles: Candle[] = klineData.candles || [];
      const closes = candles.map((c) => c.close);
      const last = candles[candles.length - 1] || null;
      const prev = candles[candles.length - 2] || last;
      const recent252 = candles.slice(-252);
      const high52w = recent252.length ? Math.max(...recent252.map((c) => c.high)) : null;
      const low52w = recent252.length ? Math.min(...recent252.map((c) => c.low)) : null;
      const recentVol20 = candles.slice(-21, -1).map((c) => c.volume).filter((v) => v > 0);
      const avgVolume20d = recentVol20.length ? Math.round(recentVol20.reduce((a, b) => a + b, 0) / recentVol20.length) : null;
      const atr14 = calcAtrLast(candles, 14);
      const latestPrice = last?.close ?? null;
      const previousClose = prev?.close ?? last?.open ?? null;
      const dailyChange = latestPrice !== null && previousClose !== null ? latestPrice - previousClose : 0;

      return {
        symbol: klineData.instrument.symbol,
        displaySymbol: klineData.instrument.displaySymbol,
        name: klineData.instrument.name,
        enName: klineData.instrument.enName,
        exchange: klineData.instrument.exchange,
        market: klineData.instrument.market,
        assetType: klineData.instrument.type || '股票',
        currency: klineData.instrument.currency,
        sector: '',
        industry: '',
        marketState: '',
        latestDate: klineData.meta?.latestTradingDay || '',
        updatedAt: nowFn(),
        latestPrice,
        previousClose,
        dayOpen: last?.open ?? null,
        dayHigh: last?.high ?? null,
        dayLow: last?.low ?? null,
        dayVolume: last?.volume ?? null,
        avgVolume20d,
        volumeRatio: last?.volume && avgVolume20d ? Number((last.volume / avgVolume20d).toFixed(2)) : null,
        turnoverEst: latestPrice && last?.volume ? latestPrice * last.volume : null,
        dayAmplitudePct: last && previousClose ? Number((((last.high - last.low) / previousClose) * 100).toFixed(2)) : null,
        dailyChange,
        dailyChangePct: latestPrice !== null && previousClose ? Number((((latestPrice - previousClose) / previousClose) * 100).toFixed(2)) : 0,
        high52w,
        low52w,
        pos52wPct: latestPrice !== null && high52w !== null && low52w !== null && high52w > low52w
          ? Number((((latestPrice - low52w) / (high52w - low52w)) * 100).toFixed(1))
          : null,
        distFrom52wHighPct: latestPrice !== null && high52w ? Number((((latestPrice - high52w) / high52w) * 100).toFixed(2)) : null,
        returns: calcPeriodReturns(candles),
        rsi14: calcRsiLast(closes, 14),
        atr14,
        atrPct: atr14 !== null && latestPrice ? Number(((atr14 / latestPrice) * 100).toFixed(2)) : null,
        volatility20d: calcAnnualizedVolatility(closes, 20),
        macd: calcMacdLast(closes, 12, 26, 9),
        maAlignment: 'mixed',
        dailySR: computeDailySupplyDemandZones(candles),
        dailyMA: {
          ema5: calcSimpleEmaLast(closes, 5),
          ema10: calcSimpleEmaLast(closes, 10),
          ema20: calcSimpleEmaLast(closes, 20),
          ema50: calcSimpleEmaLast(closes, 50),
          ema200: calcSimpleEmaLast(closes, 200),
          ma5: calcSimpleSmaLast(closes, 5),
          ma10: calcSimpleSmaLast(closes, 10),
          ma20: calcSimpleSmaLast(closes, 20),
          ma50: calcSimpleSmaLast(closes, 50),
          ma200: calcSimpleSmaLast(closes, 200)
        },
        valuation: null,
        crypto24h: null,
        headlines: [],
        feedName: klineData.feedName,
        cacheHit: false,
        meta: klineData.meta
      };
    }
  };
}
