# AGENTS.md — AI 协作行为准则与避坑清单

> 职责分工：本文件仅定义**工作流、构建命令、强制规范与避坑红线**；全局架构地图、状态键与业务流向见 `AI_BRAIN.md`。

## 核心入口速查
- 后端入口：`server.ts`（端口 `3000`，开发挂载 Vite 中间件，生产托管 `dist/`）
- 主前端入口：`index.html` -> `public/js/app.js` + `public/css/styles.css`
- 批量扫描页：`public/batch.html` -> `public/js/batchApp.js` + `public/css/batch.css`
- 配置文件：`package.json`、`vite.config.ts`、`tsconfig.json`、`.env.example`

## 常用构建与验证命令
- 启动开发服务：`npm run dev`（`tsx server.ts`）
- 静态类型检查：`npm run lint`（`tsc --noEmit`）
- 生产构建：`npm run build`（`vite build` -> 输出 `dist/`）
- 生产启动：`NODE_ENV=production npm start`（`node server.ts`）
- 前端语法快检：`for f in public/js/*.js public/js/controllers/*.js; do node --check "$f" || exit 1; done`
- 接口冒烟验证：验证 `GET /api/health`、`GET /api/klines?symbol=ALKALI.NS&interval=1d`、`GET /api/fundamentals?symbol=TCS.NS`、`GET /api/nonexistent`（须返回 404 JSON）。

## 强制编码规范与架构红线
1. **技术栈边界**：前端为纯原生 ES Modules + 原生 CSS（无 React/Tailwind/前端打包器源码目录），切勿重新引入 React/Tailwind 或新建 `src/` 模板代码。
2. **模块化约束**：
   - 前端新领域交互优先拆至 `public/js/controllers/*.js` 并通过 `Object.assign(ChartCopilotApp.prototype, ...)` 挂载，避免回膨 `public/js/app.js`。
   - 后端行情能力拆在 `server/market/*`，`server/marketService.ts` 作为统一门面，严禁破坏其现有公开导出名与类型签名。
3. **安全与容错底线**：
   - 浏览器存储读写一律通过 `public/js/clientUtils.js` 的 `safeStorage*`，剪贴板使用 `copyTextToClipboard`；禁止裸调 `localStorage`/`JSON.parse` 或废弃的 `document.execCommand`。
   - 动态 HTML 渲染一律使用 `public/js/sanitize.js`（`escapeHtml` / `renderMarkdownSafe`），禁止未转义拼接 `innerHTML`。
   - 切股加载与基本面请求必须保留 `AbortController` + 递增序号（`_loadSymbolSeq` / `_fundReqId`）防止慢请求覆盖当前标的。
   - 新增 `/api/*` 路由必须注册在 `server.ts` 中 `app.use('/api', ...)` 404 兜底之前；严格校验入参边界，错误响应禁止泄露密钥（须经 `aiProxy.redactSecrets` 脱敏）。
4. **平台配置保护**：
   - 严禁删除 `vite.config.ts` 中的 `DISABLE_HMR` 开关及 `copy-unbundled-src-assets` 钩子。
   - 严禁修改 `metadata.json` 中的应用名称；严禁将 API Key 写入代码或暴露至前端。

## 高频避坑指南
- **Lightweight Charts 版本**：前端加载 `public/vendor/lightweight-charts.standalone.production.js`（v5.2.1）并读取全局 `window.LightweightCharts`，勿从 npm 混装或使用 v4 废弃 API。
- **SQLite 驱动**：`server/indiaMarketStore.ts` 使用 Node 内置 `node:sqlite`（`DatabaseSync`），勿引入第三方 C++ SQLite 包；批量写股池须走事务并校验代码格式。
- **`public/` 污染风险**：`vite build` 会将 `public/` 全量拷贝到 `dist/`，严禁在 `public/` 下遗留截图、历史快照或临时测试脚本。
- **本地大模型代理**：`server/aiProxy.ts` 默认拦截私网/回环主机；仅当 `ALLOW_LOCAL_LLM=true` 或服务绑定回环地址时允许本地 Ollama/LM Studio。
- **锁文件管理**：根目录 `bun.lock` 由容器依赖安装器自动维护，无需手动修改。
- **验证闭环**：任何代码改动完成后，必须同时通过 `npm run lint` 与 `npm run build`，后端改动须重启服务后复测关键接口。
