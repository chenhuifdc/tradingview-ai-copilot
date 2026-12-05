/**
 * ChartCopilot — Express + Vite Full-Stack Server on Port 3000
 * Serves real-time multi-market APIs (/api/search, /api/klines, /api/quote, /api/fundamentals, /api/ai/*)
 * and mounts Vite dev middleware in development or serves static dist/ in production.
 */

import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { marketService } from './server/marketService.ts';
import { indiaMarketStore } from './server/indiaMarketStore.ts';
import * as aiProxy from './server/aiProxy.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '0.0.0.0';

function resolveAllowLocalLlm(env = process.env): boolean {
  if (env.ALLOW_LOCAL_LLM !== undefined && String(env.ALLOW_LOCAL_LLM).trim() !== '') {
    const raw = String(env.ALLOW_LOCAL_LLM).trim().toLowerCase();
    return raw === 'true' || raw === '1' || raw === 'yes';
  }
  return aiProxy.isLoopbackHost(HOST);
}

async function startServer() {
  const app = express();
  const serverAllowLocal = resolveAllowLocalLlm(process.env);

  app.disable('x-powered-by');
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, time: Date.now() });
  });

  app.get('/api/search', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const q = String(req.query.q || '');
      const market = String(req.query.market || 'all');
      const data = await marketService.searchSymbols(q, market);
      res.json(data);
    } catch (err: any) {
      res.status(500).json({ error: aiProxy.redactSecrets(err?.message || 'Search failed') });
    }
  });

  app.get('/api/klines', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const symbol = String(req.query.symbol || 'ALKALI.NS');
      const interval = String(req.query.interval || '1d');
      const range = req.query.range ? String(req.query.range) : undefined;
      const data = await marketService.getKlines(symbol, interval, range);
      res.json(data);
    } catch (err: any) {
      res.status(500).json({ error: aiProxy.redactSecrets(err?.message || 'Failed to load klines') });
    }
  });

  app.get('/api/quote', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const symbol = String(req.query.symbol || 'ALKALI.NS');
      const interval = String(req.query.interval || '1d');
      const range = req.query.range ? String(req.query.range) : undefined;
      const data = await marketService.getLatestTick(symbol, interval, range);
      res.json(data);
    } catch (err: any) {
      res.status(500).json({ error: aiProxy.redactSecrets(err?.message || 'Failed to load quote') });
    }
  });

  app.get('/api/fundamentals', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const symbol = String(req.query.symbol || 'ALKALI.NS');
      const forceRefresh = String(req.query.refresh || '') === '1';
      const data = await marketService.getStockFundamentals(symbol, forceRefresh);
      res.json(data);
    } catch (err: any) {
      res.status(500).json({ error: aiProxy.redactSecrets(err?.message || 'Failed to load fundamentals') });
    }
  });

  app.post('/api/ai/test', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const body = req.body || {};
    try {
      const result = await aiProxy.testConnection({
        apiKey: body.apiKey,
        baseUrl: body.baseUrl,
        model: body.model,
        allowLocal: Boolean(body.allowLocal),
        serverAllowLocal
      });
      res.json(result);
    } catch (err: any) {
      const msg = aiProxy.redactSecrets(err?.message || '连接测试失败', body.apiKey);
      const isClientErr = /(禁止访问|仅支持 https|出于安全限制|Base URL|未开启本地模型|域名解析失败|重定向)/i.test(msg);
      res.status(isClientErr ? 400 : 502).json({ error: msg });
    }
  });

  app.post('/api/ai/chat', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const body = req.body || {};
    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      res.status(400).json({ error: 'messages 不能为空' });
      return;
    }
    try {
      const result = await aiProxy.callChatCompletion({
        apiKey: body.apiKey,
        baseUrl: body.baseUrl,
        model: body.model,
        messages: body.messages,
        temperature: body.temperature,
        maxTokens: body.maxTokens,
        allowLocal: Boolean(body.allowLocal),
        serverAllowLocal
      });
      res.json(result);
    } catch (err: any) {
      const msg = aiProxy.redactSecrets(err?.message || 'AI 请求失败', body.apiKey);
      const isClientErr = /(禁止访问|仅支持 https|出于安全限制|Base URL|未开启本地模型|域名解析失败|重定向)/i.test(msg);
      res.status(isClientErr ? 400 : 502).json({ error: msg });
    }
  });

  // ================= LOCAL SQLITE INDIA BATCH SCANNER APIs =================
  app.get('/api/batch/overview', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      res.json(indiaMarketStore.getOverview());
    } catch (err: any) {
      res.status(500).json({ error: aiProxy.redactSecrets(err?.message || 'Overview failed') });
    }
  });

  app.get('/api/batch/pool', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const tier = req.query.tier ? String(req.query.tier) : undefined;
      res.json({ pool: indiaMarketStore.getPool(tier) });
    } catch (err: any) {
      res.status(500).json({ error: aiProxy.redactSecrets(err?.message || 'Pool query failed') });
    }
  });

  app.post('/api/batch/pool/add', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const rawSymbols = req.body?.symbols;
      if (!Array.isArray(rawSymbols) || rawSymbols.length === 0) {
        res.status(400).json({ error: 'symbols 必须为非空数组' });
        return;
      }
      if (rawSymbols.length > 200) {
        res.status(400).json({ error: '单次最多添加 200 个股票代码' });
        return;
      }
      const rawTier = req.body?.tier === undefined ? 'A' : String(req.body.tier);
      if (!['A', 'B', 'C'].includes(rawTier)) {
        res.status(400).json({ error: 'tier 仅支持 A / B / C' });
        return;
      }
      const out = indiaMarketStore.addSymbolsToPool(rawSymbols, rawTier as 'A' | 'B' | 'C');
      res.json(out);
    } catch (err: any) {
      res.status(500).json({ error: aiProxy.redactSecrets(err?.message || 'Add symbols failed') });
    }
  });

  app.post('/api/batch/pool/tier', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const sym = typeof req.body?.symbol === 'string' ? req.body.symbol.trim() : '';
      const tier = typeof req.body?.tier === 'string' ? req.body.tier.trim().toUpperCase() : '';
      if (!sym || !/^[A-Z0-9._&-]{1,24}$/i.test(sym) || !['A', 'B', 'C'].includes(tier)) {
        res.status(400).json({ error: '请提供有效的股票代码与分级 (A / B / C)' });
        return;
      }
      const ok = indiaMarketStore.updateSymbolTier(sym, tier as 'A' | 'B' | 'C', req.body?.isSmeOrT2T);
      res.json({ ok });
    } catch (err: any) {
      res.status(500).json({ error: aiProxy.redactSecrets(err?.message || 'Update tier failed') });
    }
  });

  app.post('/api/batch/start', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const mode = req.body?.mode === undefined ? 'scan' : String(req.body.mode);
      if (!['incremental', 'scan', 'regression'].includes(mode)) {
        res.status(400).json({ error: 'mode 仅支持 incremental / scan / regression' });
        return;
      }
      const tierFilter = req.body?.tierFilter === undefined ? '' : String(req.body.tierFilter);
      if (!['', 'A', 'B', 'C', 'QA'].includes(tierFilter)) {
        res.status(400).json({ error: 'tierFilter 仅支持空值或 A / B / C / QA' });
        return;
      }
      let delayMs: number | undefined;
      if (req.body?.delayMs !== undefined && req.body?.delayMs !== null && req.body?.delayMs !== '') {
        const parsedDelay = Number(req.body.delayMs);
        if (!Number.isFinite(parsedDelay) || parsedDelay < 150 || parsedDelay > 10000) {
          res.status(400).json({ error: 'delayMs 必须在 150 ~ 10000 毫秒之间' });
          return;
        }
        delayMs = Math.round(parsedDelay);
      }
      let maxSymbols: number | undefined;
      if (req.body?.maxSymbols !== undefined && req.body?.maxSymbols !== null && req.body?.maxSymbols !== '') {
        const parsedMax = Number(req.body.maxSymbols);
        if (!Number.isInteger(parsedMax) || parsedMax < 1 || parsedMax > 500) {
          res.status(400).json({ error: 'maxSymbols 必须为 1 ~ 500 之间的整数' });
          return;
        }
        maxSymbols = parsedMax;
      }
      const out = indiaMarketStore.startBatchJob({
        mode: mode as 'incremental' | 'scan' | 'regression',
        tierFilter,
        delayMs,
        maxSymbols
      });
      res.status(out.started ? 200 : 409).json(out);
    } catch (err: any) {
      res.status(500).json({ error: aiProxy.redactSecrets(err?.message || 'Start batch failed') });
    }
  });

  app.post('/api/batch/cancel', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ cancelled: indiaMarketStore.cancelActiveJob() });
  });

  app.get('/api/batch/runs/:runId', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const detail = indiaMarketStore.getRunDetails(String(req.params.runId || ''));
      if (!detail) {
        res.status(404).json({ error: 'Batch run not found' });
        return;
      }
      res.json(detail);
    } catch (err: any) {
      res.status(500).json({ error: aiProxy.redactSecrets(err?.message || 'Run detail failed') });
    }
  });

  // Catch-all JSON 404 for unknown /api/* paths before SPA/Vite fallback
  app.use('/api', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(404).json({ error: 'API endpoint not found' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'mpa'
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(__dirname, 'dist');
    app.use(express.static(distDir, { etag: true, maxAge: 0 }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Global JSON error handler (malformed JSON, payload too large, unexpected server errors)
  app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && (err as any).status === 400)) {
      res.status(400).json({ error: '请求体不是有效的 JSON 格式' });
      return;
    }
    if (err?.type === 'entity.too.large' || err?.status === 413) {
      res.status(413).json({ error: '请求体超出最大大小限制' });
      return;
    }
    const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
    res.status(status).json({ error: aiProxy.redactSecrets(err?.message || 'Internal server error') });
  });

  const server = app.listen(PORT, HOST, () => {
    console.log(`[ChartCopilot] Running on http://${HOST}:${PORT} (ALLOW_LOCAL_LLM=${serverAllowLocal})`);
  });

  const shutdown = (signal: string) => {
    console.log(`[ChartCopilot] Received ${signal}, shutting down...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('[ChartCopilot] Fatal startup error:', err);
  process.exit(1);
});
