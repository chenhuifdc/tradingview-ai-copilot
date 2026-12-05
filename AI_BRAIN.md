# AI_BRAIN.md — 全局架构地图、状态与领域知识

> 职责分工：本文件仅记录**真实模块地图、核心数据流、持久化状态与金融业务约定**；操作规范、命令与红线见 `AGENTS.md`。

## 真实目录与模块地图

### 后端（Express + TypeScript，`server.ts` + `server/`）
- `server.ts`：Express 入口、路由注册、入参边界校验、`/api` 404 JSON 兜底、全局 JSON 错误中间件及 Vite/静态资源挂载。
- `server/marketService.ts`：多源行情门面（整合缓存、Single-Flight 请求合并、上游熔断降级与 K 线抓取）。
- `server/market/configAndNormalize.ts`：周期配置（`INTERVAL_CONFIG`）、标的代码归一化、市场路由推断、时区格式化与响应元信息构建。
- `server/market/candleAnalytics.ts`：自定义周期 OHLCV 重采样与服务端技术指标计算（EMA/SMA/RSI/ATR/MACD/波动率/关键价位）。
- `server/market/fundamentalsProvider.ts`：实时估值、资金流、分红与财务报表/新闻聚合加载器（Yahoo Finance + TradingView Scanner + Binance + Google News）。
- `server/cache.ts`：内存 LRU + TTL 缓存与并发 Single-Flight 去重器。
- `server/aiProxy.ts`：BYOK 大模型统一转发代理（兼容 OpenAI/Anthropic/Gemini/国产模型及可选本地 Ollama），含主机白名单校验与密钥脱敏。
- `server/indiaMarketStore.ts`：基于 `node:sqlite` 的印度股市增量存储与 A/B/C 分层批量形态扫描引擎（数据文件位于 `data/india_market_store.sqlite`）。
- `server/symbolCatalog.ts` / `server/sectorZhMap.ts`：预置多市场标的目录、多源搜索辅助与行业中文映射。

### 前端核心与控制器（原生 ESM，`public/js/`）
- `public/js/app.js`：主应用协调器（`ChartCopilotApp`），负责生命周期、标的/周期切换、图层偏好持久化与控制器挂载。
- `public/js/controllers/watchlistController.js`：自选股增删、实时报价同步、拖拽排序与个股笔记面板。
- `public/js/controllers/fundamentalsController.js`：实时基本面面板渲染与 SVG 财务图表（含切股防竞态保护）。
- `public/js/controllers/alertsController.js`：价格警报 CRUD、音频提示、强提醒弹窗与触发日志。
- `public/js/controllers/chartExtrasController.js`：底部时间跨度栏、实时时区时钟、图表右键菜单（含 AI 图层子菜单）、警报弹窗与标的卡片。
- `public/js/controllers/formatHelpers.js`：货币符号、金额缩写、涨跌幅、中文笔记时间与标的头像样式格式化。
- `public/js/clientUtils.js` / `sanitize.js` / `i18n.js`：安全存储封装、现代剪贴板工具、XSS 转义与中英双语字典。

### 图表、指标、形态与 AI 引擎（`public/js/`）
- `public/js/lwcChartEngine.js` + `lwcAdapter.js` + `lwcAnnotationPrimitive.js`：基于 Lightweight Charts v5.2.1 的主副图引擎与 Canvas 叠加原语（趋势线/支撑阻力/波段/标注）。
- `public/js/indicators.js`：前端主副图技术指标计算（EMA/BOLL/SAR/SuperTrend/KC/MACD/RSI/KDJ/ATR/CCI/OBV）。
- `public/js/zigzagCore.js` + `patternEngine.js`：确定性 ZigZag 波段、多触点支撑/阻力与趋势线/经典形态识别。
- `public/js/localAnalyzer.js` + `m4Pipeline.js` + `screenshotAnnotator.js`：图表上下文提取、M4 图文分析管线与带标的名称的自动标注截图导出。
- `public/js/aiCopilot.js`：BYOK AI 副驾驶面板、多提供商配置、对话流与图表标注回写。
- `public/js/realtimeStream.js` + `symbolSearch.js`：实时报价轮询增量刷新与跨市场搜索下拉框。
- `public/js/batchApp.js`（搭配 `public/batch.html` + `public/css/batch.css`）：印度股市批量增量更新与分层形态扫描工作台前端。

## 核心数据流向
1. **K 线与实时报价**：`app.js` 发起 `/api/klines`（带 `AbortController`）-> `marketService.ts` 按市场后缀路由至 Yahoo/Binance/Naver/东方财富并经 `cache.ts` 缓存/降级 -> `lwcChartEngine.js` 渲染 -> `realtimeStream.js` 轮询 `/api/quote` 增量更新最新一根 K 线。
2. **基本面看板**：`fundamentalsController.js` 发起 `/api/fundamentals` -> `fundamentalsProvider.ts` 并发聚合估值/财务/新闻 -> 渲染关键指标卡片与 SVG 财务趋势图。
3. **确定性形态 + AI 副驾驶**：`patternEngine.js` 计算波段/趋势线/支撑阻力 -> `localAnalyzer.js` 汇总上下文 -> `screenshotAnnotator.js` 生成顶部含股票名标注截图 -> `aiCopilot.js` 经 `/api/ai/chat` 调用 `aiProxy.ts` -> 输出中文研判并持久化标注至 `lwcAnnotationPrimitive.js`。
4. **印度批量扫描**：`batchApp.js` 调用 `/api/batch/*` -> `indiaMarketStore.ts` 读写 `data/india_market_store.sqlite` -> 异步增量拉取与形态打标 -> 前端轮询 `/api/batch/runs/:runId` 展示进度与命中结果。

## 核心状态与持久化边界
- **服务端持久化**：`data/india_market_store.sqlite`（WAL 模式；存储印度股池、分层 Tier、历史日线与批量扫描任务记录）。
- **浏览器 `localStorage` 关键键**：
  - 图表与视图：`chartcopilot_last_symbol`、`chartcopilot_last_interval`、`chartcopilot_theme`、`chartcopilot_color_scheme_v1`、`chartcopilot_chart_lang`、`chartcopilot_tz_v1`
  - 指标与形态：`chartcopilot_ema_periods_v1`、`chartcopilot_show_ema_v1`、`chartcopilot_custom_intervals_v1`、`chartcopilot_zigzag_sensitivity_v1`、`chartcopilot_layer_visibility_v2`、`chartcopilot_persisted_ai_ann_v1`
  - 业务数据：`chartcopilot_watchlist_v1`、`chartcopilot_alerts_v1`、`chartcopilot_alert_logs_v1`、`chartcopilot_ai_settings_v1`

## 业务领域约定
- **多市场代码后缀**：`.NS`/`.BO`（印度 NSE/BSE，默认标的 `ALKALI.NS`，默认时区 `Asia/Kolkata`）、`.KS`/`.KQ`（韩国）、`.HK`（港股）、`.SS`/`.SZ`（A 股）、`USDT` 等币对（加密资产）、无后缀（美股）。
- **图表画线与标注规则**：
  - 支撑/阻力线与趋势线必须基于真实多触点极值绘制，从首个触点向右延伸至最新 K 线右侧前瞻区（严禁画满屏水平线，不强行绘制颈线）。
  - AI 分析形态开关位于顶部指标栏后方；AI 生成的技术标注随标的持久保留在 K 线图上，直至重新分析或手动清除。
  - AI 截图顶部须完整包含股票名称且不拼接 `.1日` 等周期后缀。
- **自选股笔记交互**：笔记输入框默认隐藏，仅在点击“编辑”后展示，点击保存后自动收起恢复阅读态。
