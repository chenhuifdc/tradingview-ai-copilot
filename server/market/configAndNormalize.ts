/**
 * Market service configuration constants, canonical symbol/interval/range normalization,
 * timezone metadata, and response metadata builders.
 */

import { SYMBOL_CATALOG, findCatalogItem } from '../symbolCatalog.ts';

export const PRICE_BASIS = 'split_adjusted_raw_ohlc';

// Public Eastmoney suggest query parameter (not a secret)
export const EASTMONEY_PUBLIC_SUGGEST_PARAM = 'D43BF722C8E33BDC906FB84D85E326E8';

export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface IntervalSpec {
  interval: string;
  value: number;
  unit: 'm' | 'h' | 'd' | 'w' | 'M';
  sec: number;
  isIntraday: boolean;
  binance: string;
  binanceFactor: number;
  binanceNativeWs: boolean;
  yahooInterval: string;
  yahooRange: string;
  yahooQuoteRange: string;
  yahooFactor: number;
  yahooBucketSec: number;
  binanceLimit: number;
  binanceQuoteLimit: number;
}

const BINANCE_NATIVE_INTERVALS: Record<string, number> = {
  '1m': 60,
  '3m': 180,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '2h': 7200,
  '4h': 14400,
  '6h': 21600,
  '8h': 28800,
  '12h': 43200,
  '1d': 86400,
  '3d': 259200,
  '1w': 604800,
  '1M': 2592000
};

function buildPresetSpec(
  interval: string,
  value: number,
  unit: 'm' | 'h' | 'd' | 'w' | 'M',
  sec: number,
  binance: string,
  binanceFactor: number,
  binanceNativeWs: boolean,
  yahooInterval: string,
  yahooRange: string,
  yahooQuoteRange: string,
  yahooFactor: number,
  yahooBucketSec: number,
  binanceLimit: number,
  binanceQuoteLimit: number
): IntervalSpec {
  return {
    interval,
    value,
    unit,
    sec,
    isIntraday: unit === 'm' || unit === 'h',
    binance,
    binanceFactor,
    binanceNativeWs,
    yahooInterval,
    yahooRange,
    yahooQuoteRange,
    yahooFactor,
    yahooBucketSec,
    binanceLimit,
    binanceQuoteLimit
  };
}

export const INTERVAL_CONFIG: Record<string, IntervalSpec> = {
  '1m':  buildPresetSpec('1m', 1, 'm', 60, '1m', 1, true, '1m', '5d', '1d', 1, 0, 500, 30),
  '3m':  buildPresetSpec('3m', 3, 'm', 180, '3m', 1, true, '1m', '5d', '1d', 3, 180, 500, 30),
  '5m':  buildPresetSpec('5m', 5, 'm', 300, '5m', 1, true, '5m', '1mo', '5d', 1, 0, 500, 30),
  '15m': buildPresetSpec('15m', 15, 'm', 900, '15m', 1, true, '15m', '60d', '5d', 1, 0, 500, 30),
  '30m': buildPresetSpec('30m', 30, 'm', 1800, '30m', 1, true, '30m', '60d', '5d', 1, 0, 500, 30),
  '1h':  buildPresetSpec('1h', 1, 'h', 3600, '1h', 1, true, '60m', '1y', '1mo', 1, 0, 500, 30),
  '2h':  buildPresetSpec('2h', 2, 'h', 7200, '2h', 1, true, '60m', '1y', '1mo', 2, 7200, 500, 30),
  '4h':  buildPresetSpec('4h', 4, 'h', 14400, '4h', 1, true, '60m', '1y', '1mo', 4, 14400, 500, 30),
  '1d':  buildPresetSpec('1d', 1, 'd', 86400, '1d', 1, true, '1d', '5y', '1mo', 1, 0, 1000, 30),
  '1w':  buildPresetSpec('1w', 1, 'w', 604800, '1w', 1, true, '1wk', '10y', '6mo', 1, 0, 500, 30),
  '1M':  buildPresetSpec('1M', 1, 'M', 2592000, '1M', 1, true, '1mo', 'max', '2y', 1, 0, 240, 20)
};

const INTERVAL_ALIASES: Record<string, string> = {
  '1m': '1m',
  '1min': '1m',
  '3m': '3m',
  '3min': '3m',
  '5m': '5m',
  '5min': '5m',
  '15m': '15m',
  '15min': '15m',
  '30m': '30m',
  '30min': '30m',
  '1h': '1h',
  '60m': '1h',
  '2h': '2h',
  '120m': '2h',
  '4h': '4h',
  '240m': '4h',
  '1d': '1d',
  'd': '1d',
  'day': '1d',
  'daily': '1d',
  '1w': '1w',
  '1wk': '1w',
  'w': '1w',
  'week': '1w',
  'weekly': '1w',
  '1mo': '1M',
  'month': '1M',
  'monthly': '1M'
};

export function normalizeInterval(rawInterval?: string): string {
  const raw = String(rawInterval || '1d').trim();
  if (!raw) return '1d';

  if (/^(\d+)M$/.test(raw)) {
    const val = parseInt(raw.slice(0, -1), 10);
    if (Number.isFinite(val) && val >= 1 && val <= 12) return `${val}M`;
    return '1M';
  }
  if (raw === 'M') return '1M';

  const lower = raw.toLowerCase();
  if (INTERVAL_ALIASES[lower]) return INTERVAL_ALIASES[lower];

  const customMatch = lower.match(/^(\d+)(min|m|hr|h|day|d|wk|w|mo)$/);
  if (customMatch) {
    const num = parseInt(customMatch[1], 10);
    const rawUnit = customMatch[2];
    if (!Number.isFinite(num) || num < 1) return '1d';
    if (rawUnit === 'm' || rawUnit === 'min') {
      const clamped = Math.min(1440, num);
      if (clamped % 60 === 0 && clamped >= 60) {
        const hrs = clamped / 60;
        return hrs === 24 ? '1d' : `${hrs}h`;
      }
      return `${clamped}m`;
    }
    if (rawUnit === 'h' || rawUnit === 'hr') {
      return `${Math.min(168, num)}h`;
    }
    if (rawUnit === 'd' || rawUnit === 'day') {
      return `${Math.min(365, num)}d`;
    }
    if (rawUnit === 'w' || rawUnit === 'wk') {
      return `${Math.min(52, num)}w`;
    }
    if (rawUnit === 'mo') {
      return `${Math.min(12, num)}M`;
    }
  }

  return '1d';
}

export function getIntervalSpec(rawInterval?: string): IntervalSpec {
  const norm = normalizeInterval(rawInterval);
  if (INTERVAL_CONFIG[norm]) return INTERVAL_CONFIG[norm];

  const match = norm.match(/^(\d+)(m|h|d|w|M)$/);
  if (!match) return INTERVAL_CONFIG['1d'];

  const value = parseInt(match[1], 10);
  const unit = match[2] as 'm' | 'h' | 'd' | 'w' | 'M';
  const unitSec: Record<typeof unit, number> = {
    m: 60,
    h: 3600,
    d: 86400,
    w: 604800,
    M: 2592000
  };
  const sec = value * unitSec[unit];
  const isIntraday = unit === 'm' || unit === 'h';

  let binance = '1d';
  let binanceFactor = 1;
  let binanceNativeWs = false;
  if (BINANCE_NATIVE_INTERVALS[norm]) {
    binance = norm;
    binanceFactor = 1;
    binanceNativeWs = true;
  } else if (unit === 'm') {
    if (value % 30 === 0) { binance = '30m'; binanceFactor = value / 30; }
    else if (value % 15 === 0) { binance = '15m'; binanceFactor = value / 15; }
    else if (value % 5 === 0) { binance = '5m'; binanceFactor = value / 5; }
    else if (value % 3 === 0) { binance = '3m'; binanceFactor = value / 3; }
    else { binance = '1m'; binanceFactor = value; }
  } else if (unit === 'h') {
    if (value % 12 === 0) { binance = '12h'; binanceFactor = value / 12; }
    else if (value % 6 === 0) { binance = '6h'; binanceFactor = value / 6; }
    else if (value % 4 === 0) { binance = '4h'; binanceFactor = value / 4; }
    else if (value % 2 === 0) { binance = '2h'; binanceFactor = value / 2; }
    else { binance = '1h'; binanceFactor = value; }
  } else if (unit === 'd') {
    if (value % 3 === 0) { binance = '3d'; binanceFactor = value / 3; }
    else { binance = '1d'; binanceFactor = value; }
  } else if (unit === 'w') {
    binance = '1w';
    binanceFactor = value;
  } else {
    binance = '1M';
    binanceFactor = value;
  }

  let yahooInterval = '1d';
  let yahooRange = '5y';
  let yahooQuoteRange = '1mo';
  let yahooFactor = 1;
  let yahooBucketSec = 0;

  if (unit === 'm') {
    if (value === 2) {
      yahooInterval = '2m'; yahooRange = '5d'; yahooQuoteRange = '1d'; yahooFactor = 1;
    } else if (value === 90) {
      yahooInterval = '90m'; yahooRange = '60d'; yahooQuoteRange = '5d'; yahooFactor = 1;
    } else if (value % 30 === 0) {
      yahooInterval = '30m'; yahooRange = '60d'; yahooQuoteRange = '5d'; yahooFactor = value / 30; yahooBucketSec = sec;
    } else if (value % 15 === 0) {
      yahooInterval = '15m'; yahooRange = '60d'; yahooQuoteRange = '5d'; yahooFactor = value / 15; yahooBucketSec = sec;
    } else if (value % 5 === 0) {
      yahooInterval = '5m'; yahooRange = '1mo'; yahooQuoteRange = '5d'; yahooFactor = value / 5; yahooBucketSec = sec;
    } else if (value % 2 === 0) {
      yahooInterval = '2m'; yahooRange = '5d'; yahooQuoteRange = '1d'; yahooFactor = value / 2; yahooBucketSec = sec;
    } else {
      yahooInterval = '1m'; yahooRange = '5d'; yahooQuoteRange = '1d'; yahooFactor = value; yahooBucketSec = sec;
    }
  } else if (unit === 'h') {
    yahooInterval = '60m';
    yahooRange = '2y';
    yahooQuoteRange = '1mo';
    yahooFactor = value;
    yahooBucketSec = sec;
  } else if (unit === 'd') {
    yahooInterval = '1d';
    yahooRange = value >= 5 ? '10y' : '5y';
    yahooQuoteRange = value >= 5 ? '6mo' : '3mo';
    yahooFactor = value;
  } else if (unit === 'w') {
    yahooInterval = '1wk';
    yahooRange = 'max';
    yahooQuoteRange = '1y';
    yahooFactor = value;
  } else {
    yahooInterval = '1mo';
    yahooRange = 'max';
    yahooQuoteRange = '2y';
    yahooFactor = value;
  }

  const binanceLimit = Math.min(1000, Math.max(200, 320 * Math.min(binanceFactor, 3)));
  const binanceQuoteLimit = Math.min(200, Math.max(20, 12 * binanceFactor));

  return {
    interval: norm,
    value,
    unit,
    sec,
    isIntraday,
    binance,
    binanceFactor,
    binanceNativeWs,
    yahooInterval,
    yahooRange,
    yahooQuoteRange,
    yahooFactor,
    yahooBucketSec,
    binanceLimit,
    binanceQuoteLimit
  };
}

export const UPSTREAM_NODES = {
  yahoo: [
    { id: 'yahoo:query1', baseUrl: 'https://query1.finance.yahoo.com' },
    { id: 'yahoo:query2', baseUrl: 'https://query2.finance.yahoo.com' }
  ],
  binance: [
    { id: 'binance:data-api', baseUrl: 'https://data-api.binance.vision' },
    { id: 'binance:api', baseUrl: 'https://api.binance.com' }
  ]
};

export const CACHE_CONFIG = {
  maxEntries: {
    klines: 160,
    quotes: 240,
    fundamentals: 120,
    simulated: 140
  },
  sweepIntervalMs: 60 * 1000,
  ttlMs: {
    klines: {
      '1m':  5 * 1000,
      '3m':  8 * 1000,
      '5m':  10 * 1000,
      '15m': 15 * 1000,
      '30m': 15 * 1000,
      '1h':  15 * 1000,
      '2h':  20 * 1000,
      '4h':  20 * 1000,
      '1d':  15 * 1000,
      '1w':  30 * 1000,
      '1M':  60 * 1000
    } as Record<string, number>,
    quote: {
      '1m':  5 * 1000,
      '3m':  5 * 1000,
      '5m':  5 * 1000,
      '15m': 5 * 1000,
      '30m': 5 * 1000,
      '1h':  5 * 1000,
      '2h':  5 * 1000,
      '4h':  5 * 1000,
      '1d':  5 * 1000,
      '1w':  10 * 1000,
      '1M':  10 * 1000
    } as Record<string, number>,
    fundamentals: 90 * 1000,
    simulated: 30 * 60 * 1000
  },
  maxStaleMs: {
    '1m':  2 * 60 * 1000,
    '3m':  4 * 60 * 1000,
    '5m':  5 * 60 * 1000,
    '15m': 15 * 60 * 1000,
    '30m': 30 * 60 * 1000,
    '1h':  60 * 60 * 1000,
    '2h':  2 * 60 * 60 * 1000,
    '4h':  4 * 60 * 60 * 1000,
    '1d':  4 * 24 * 60 * 60 * 1000,
    '1w':  7 * 24 * 60 * 60 * 1000,
    '1M':  14 * 24 * 60 * 60 * 1000
  } as Record<string, number>
};

export const RESILIENCE_CONFIG = {
  timeoutMs: {
    yahoo: 4800,
    binance: 4200,
    search: 3200,
    fundamentals: 4200
  },
  retry: {
    maxRetriesPerNode: 1,
    baseDelayMs: 120,
    maxDelayMs: 1200,
    backoffFactor: 2
  },
  circuitBreaker: {
    failureThreshold: 3,
    cooldownMs: 30 * 1000
  }
};

const UNIQUE_ALIAS_MAP = (() => {
  const counts = new Map<string, number>();
  const mapping = new Map<string, string>();

  for (const item of SYMBOL_CATALOG) {
    const perItemKeys = new Set<string>();
    const candidates = [
      ...(Array.isArray(item.aliases) ? item.aliases : []),
      item.koName || ''
    ];
    for (const raw of candidates) {
      const k = String(raw || '').trim().toLowerCase();
      if (k) perItemKeys.add(k);
    }
    for (const k of perItemKeys) {
      counts.set(k, (counts.get(k) || 0) + 1);
      mapping.set(k, item.symbol);
    }
  }

  const unique = new Map<string, string>();
  for (const [k, count] of counts.entries()) {
    if (count === 1) {
      unique.set(k, mapping.get(k)!);
    }
  }
  return unique;
})();

export function normalizeSymbol(rawSymbol?: string): string {
  const trimmed = String(rawSymbol || '').trim().replace(/\s+/g, ' ');
  if (!trimmed) return 'ALKALI.NS';

  const exactCatalog = findCatalogItem(trimmed);
  if (exactCatalog) return exactCatalog.symbol;

  const cryptoMatch = trimmed.match(/^([A-Za-z0-9]{2,12})[/\-_\s]+(USDT|BUSD|USDC)$/i);
  if (cryptoMatch) {
    const joined = `${cryptoMatch[1]}${cryptoMatch[2]}`.toUpperCase();
    const cryptoCatalog = findCatalogItem(joined);
    return cryptoCatalog ? cryptoCatalog.symbol : joined;
  }

  const aliasHit = UNIQUE_ALIAS_MAP.get(trimmed.toLowerCase());
  if (aliasHit) return aliasHit;

  return trimmed.toUpperCase();
}

export function inferProvider(symbol: string): string {
  const norm = normalizeSymbol(symbol);
  const catalog = findCatalogItem(norm);
  if (catalog) return catalog.provider;
  if (/^[A-Z0-9]{2,12}(USDT|BUSD|USDC)$/.test(norm)) return 'binance';
  return 'yahoo';
}

export function normalizeRange(
  rawRange: string | undefined,
  interval: string,
  { provider = 'yahoo', mode = 'klines' } = {}
): string {
  const cfg = getIntervalSpec(interval);
  const cleaned = rawRange === undefined || rawRange === null ? '' : String(rawRange).trim().toLowerCase();

  if (provider === 'binance') {
    const defaultLimit = mode === 'quote' ? cfg.binanceQuoteLimit : cfg.binanceLimit;
    if (!cleaned) return `limit=${defaultLimit}`;
    const limMatch = cleaned.match(/^(?:limit=)?(\d+)$/);
    if (limMatch) {
      const n = Math.max(5, Math.min(1000, parseInt(limMatch[1], 10)));
      return `limit=${n}`;
    }
    return cleaned;
  }

  if (cleaned) return cleaned;
  return mode === 'quote' ? cfg.yahooQuoteRange : cfg.yahooRange;
}

export function buildMarketCacheKey({
  type = 'klines',
  symbol,
  interval = '1d',
  range
}: {
  type?: string;
  symbol?: string;
  interval?: string;
  range?: string;
} = {}) {
  const normType = type === 'quote' ? 'quote' : 'klines';
  const normSymbol = normalizeSymbol(symbol);
  const normInterval = normalizeInterval(interval);
  const provider = inferProvider(normSymbol);
  const normRange = normalizeRange(range, normInterval, { provider, mode: normType });
  return {
    key: `${normType}::${normSymbol}::${normInterval}::${normRange}`,
    type: normType,
    symbol: normSymbol,
    interval: normInterval,
    range: normRange,
    provider
  };
}

export function inferMarket(exchange = '', symbol = ''): string {
  const ex = (exchange || '').toUpperCase();
  const sym = (symbol || '').toUpperCase();
  if (sym.endsWith('USDT') || ex.includes('BINANCE')) return 'crypto';
  if (
    sym.endsWith('.NS') ||
    sym.endsWith('.BO') ||
    sym === '^NSEI' ||
    sym === '^BSESN' ||
    sym === '^NSEBANK' ||
    ex.includes('NSI') ||
    ex.includes('NSE') ||
    ex.includes('BSE') ||
    ex.includes('BOMBAY')
  ) {
    return 'in';
  }
  if (
    sym.endsWith('.KS') ||
    sym.endsWith('.KQ') ||
    sym === '^KS11' ||
    sym === '^KQ11' ||
    ex.includes('KSC') ||
    ex.includes('KOE') ||
    ex.includes('KOSPI') ||
    ex.includes('KOSDAQ') ||
    ex.includes('KOREA') ||
    ex.includes('KRX')
  ) {
    return 'kr';
  }
  if (sym.endsWith('.HK') || ex.includes('HKG') || ex.includes('HKEX')) return 'hk';
  if (sym.endsWith('.SS') || sym.endsWith('.SZ') || ex.includes('SHH') || ex.includes('SHZ')) return 'cn';
  if (sym.endsWith('=X') || sym.endsWith('=F') || ex.includes('CCY') || ex.includes('CMX') || ex.includes('NYM')) return 'forex';
  return 'us';
}

export function normalizeExchangeName(exchange = '', symbol = ''): string {
  const ex = (exchange || '').toUpperCase();
  const sym = (symbol || '').toUpperCase();
  if (sym.endsWith('.KS') || sym === '^KS11' || ex === 'KSC' || ex.includes('KOSPI')) return 'KOSPI';
  if (sym.endsWith('.KQ') || sym === '^KQ11' || ex === 'KOE' || ex.includes('KOSDAQ')) return 'KOSDAQ';
  if (sym.endsWith('.NS') || sym === '^NSEI' || sym === '^NSEBANK' || ex === 'NSI' || ex === 'NSE') return 'NSE';
  if (sym.endsWith('.BO') || sym === '^BSESN' || ex === 'BSE' || ex === 'BOM' || ex.includes('BOMBAY')) return 'BSE';
  return exchange || inferMarket(exchange, symbol).toUpperCase();
}

export function cleanDisplaySymbol(symbol = ''): string {
  return String(symbol || '').replace(/\.(NS|BO|KS|KQ)$/i, '');
}

export function formatDateInTimezone(timestampMs: number, timeZone = 'Asia/Kolkata'): string {
  try {
    const ts = Number.isFinite(timestampMs) && timestampMs > 0 ? timestampMs : Date.now();
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date(ts));
  } catch {
    return new Date(timestampMs || Date.now()).toISOString().slice(0, 10);
  }
}

export function getMarketTimezoneInfo(market: string, yahooTimezoneName = '') {
  if (market === 'in') {
    return { exchangeTimezone: 'Asia/Kolkata', timezone: 'IST', utcOffset: '+05:30' };
  }
  if (market === 'kr') {
    return { exchangeTimezone: 'Asia/Seoul', timezone: 'KST', utcOffset: '+09:00' };
  }
  if (market === 'hk') {
    return { exchangeTimezone: 'Asia/Hong_Kong', timezone: 'HKT', utcOffset: '+08:00' };
  }
  if (market === 'cn') {
    return { exchangeTimezone: 'Asia/Shanghai', timezone: 'CST', utcOffset: '+08:00' };
  }
  if (market === 'crypto') {
    return { exchangeTimezone: 'UTC', timezone: 'UTC', utcOffset: '+00:00' };
  }
  return {
    exchangeTimezone: yahooTimezoneName || 'America/New_York',
    timezone: 'ET',
    utcOffset: '-05:00'
  };
}

export function buildResponseMeta({
  source,
  fetchedAt,
  now,
  stale = false,
  provider,
  priceBasis = PRICE_BASIS,
  latestBarTime = null,
  market = 'in',
  yahooTimezoneName = '',
  resolvedSymbol = '',
  exchange = '',
  requestedSymbol = ''
}: {
  source: string;
  fetchedAt: number;
  now: number;
  stale?: boolean;
  provider?: string;
  priceBasis?: string;
  latestBarTime?: number | null;
  market?: string;
  yahooTimezoneName?: string;
  resolvedSymbol?: string;
  exchange?: string;
  requestedSymbol?: string;
}) {
  const safeFetchedAt = Number.isFinite(fetchedAt) ? fetchedAt : now;
  const ageMs = source === 'live' || source === 'simulated' ? 0 : Math.max(0, now - safeFetchedAt);
  const tzInfo = getMarketTimezoneInfo(market, yahooTimezoneName);
  const hasBarTime = latestBarTime !== null && Number.isFinite(latestBarTime) && latestBarTime > 0;
  const finalResolvedSymbol = resolvedSymbol || requestedSymbol || '';
  const finalExchange = exchange || (finalResolvedSymbol ? normalizeExchangeName('', finalResolvedSymbol) : '');
  const exchangeFallback = Boolean(
    requestedSymbol &&
    finalResolvedSymbol &&
    requestedSymbol.toUpperCase() !== finalResolvedSymbol.toUpperCase()
  );

  return {
    source,
    fetchedAt: safeFetchedAt,
    ageMs,
    stale: source === 'cache' ? Boolean(stale) : false,
    provider: provider || (source === 'simulated' ? 'simulated' : 'unknown'),
    priceBasis,
    resolvedSymbol: finalResolvedSymbol || null,
    exchange: finalExchange || null,
    exchangeFallback,
    latestBarTime: hasBarTime ? latestBarTime : null,
    exchangeTimezone: tzInfo.exchangeTimezone,
    timezone: tzInfo.timezone,
    utcOffset: tzInfo.utcOffset,
    latestTradingDay: hasBarTime ? formatDateInTimezone((latestBarTime as number) * 1000, tzInfo.exchangeTimezone) : null
  };
}

export function getIntervalTtl(map: Record<string, number>, interval: string, fallbackKey = '1d') {
  if (map[interval]) return map[interval];
  const spec = getIntervalSpec(interval);
  if (spec.sec <= 180) return map['1m'] || 15000;
  if (spec.sec <= 600) return map['5m'] || 30000;
  if (spec.sec <= 1800) return map['15m'] || 60000;
  if (spec.sec <= 7200) return map['1h'] || 120000;
  if (spec.sec < 86400) return map['4h'] || 300000;
  if (spec.sec < 604800) return map['1d'] || 600000;
  return map[fallbackKey] || 1800000;
}

export function getPricePrecision(price: number): number {
  if (price >= 1000) return 2;
  if (price >= 10) return 2;
  if (price >= 1) return 3;
  return 4;
}

export function roundPrice(val: number, precision: number): number {
  const factor = Math.pow(10, precision);
  return Math.round(val * factor) / factor;
}

export function decodeXmlEntities(str = ''): string {
  return String(str)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/<[^>]*>/g, '')
    .trim();
}
