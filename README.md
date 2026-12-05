# ChartCopilot

面向多市场（印度 NSE/BSE、韩国 KOSPI/KOSDAQ、美股、港股、A 股、加密资产与外汇）的实时 K 线图表、确定性技术形态引擎、实时基本面看板与 BYOK AI 图表分析工作台。

## 核心功能

- **多市场实时图表**：基于 Lightweight Charts v5.2.1，支持多市场代码检索、自定义周期重采样、主/副图技术指标（EMA/BOLL/SAR/SuperTrend/KC/MACD/RSI/KDJ/ATR/CCI/OBV）与增量实时报价更新。
- **确定性形态 + AI 副驾驶**：本地计算 ZigZag 波段、多触点趋势线与支撑阻力线；结合 BYOK 大模型安全代理输出中文研判、带股票名自动标注截图及持久化技术图层叠加。
- **自选股、笔记与价格警报**：支持自选股拖拽排序、行情同步、折叠式个股笔记与多条件实时价格警报提醒。
- **实时基本面看板**：聚合估值、资金流、分红、新闻与 SVG 财务报表可视化图表。
- **印度股市批量扫描台（`/batch.html`）**：基于 Node 内置 `node:sqlite` 的本地增量日线库与 A/B/C 分层批量形态扫描。

## 技术栈与项目结构

采用 **Express + TypeScript 后端** 与 **原生 ES Modules + 纯 CSS 前端**（开发模式由 Express 挂载轻量 Vite 中间件，生产模式托管 `dist/` 静态构建产物）：

```text
├── server.ts                  # Express + Vite/静态服务入口与 /api/* 路由
├── server/
│   ├── marketService.ts       # 多源行情聚合门面（缓存/Single-Flight/熔断）
│   ├── market/                # 归一化配置、K 线重采样与指标、基本面聚合
│   ├── aiProxy.ts             # BYOK 大模型安全代理（主机校验与密钥脱敏）
│   ├── indiaMarketStore.ts    # SQLite 印度股市增量库与分层批量扫描器
│   ├── cache.ts               # LRU + TTL 缓存与请求合并
│   ├── symbolCatalog.ts       # 多市场标的目录
│   └── sectorZhMap.ts         # 行业中文映射
├── index.html                 # 主图表工作台入口
├── public/
│   ├── batch.html             # 印度股市批量扫描工作台入口
│   ├── css/                   # styles.css（主界面）、batch.css（批量扫描页）
│   ├── js/                    # app.js、图表/形态/AI 引擎、通用工具
│   │   └── controllers/       # 自选股、基本面、警报、右键/时区等领域控制器
│   └── vendor/                # Lightweight Charts v5.2.1 离线运行库
├── data/                      # 运行时 SQLite 数据目录
├── AGENTS.md                  # AI 协作行为准则、命令与避坑指南
└── AI_BRAIN.md                # 全局架构地图、数据流向与领域约定
```

## 快速启动与部署

```bash
# 1. 安装依赖（Node.js >= 22，使用内置 node:sqlite）
npm install

# 2. 开发模式启动（监听 http://0.0.0.0:3000）
npm run dev

# 3. 静态类型检查与生产构建
npm run lint
npm run build

# 4. 生产模式启动
NODE_ENV=production npm start
```

## 环境变量

复制 `.env.example` 为 `.env`（服务启动时自动通过 `dotenv` 加载，平台注入的环境变量优先）：

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | HTTP 服务监听端口 |
| `HOST` | `0.0.0.0` | HTTP 服务绑定地址 |
| `ALLOW_LOCAL_LLM` | `false` | 是否允许 AI 代理转发至本机回环地址（如本地 Ollama） |
| `GEMINI_API_KEY` | 可选 | 运行时环境变量占位（前端 BYOK 密钥在浏览器本地配置） |
| `APP_URL` | 可选 | 外部部署访问地址 |

## 主要 API 接口

- `GET /api/health`：服务健康检查
- `GET /api/search?q=&market=`：多市场标的检索
- `GET /api/klines?symbol=&interval=&range=`：历史 K 线与响应元数据
- `GET /api/quote?symbol=&interval=`：最新报价与盘中 K 线
- `GET /api/fundamentals?symbol=&refresh=`：实时估值、财务报表与新闻聚合
- `POST /api/ai/test` / `POST /api/ai/chat`：BYOK 大模型连通性测试与对话转发
- `GET /api/batch/overview`、`GET /api/batch/pool`、`POST /api/batch/pool/add`、`POST /api/batch/pool/tier`、`POST /api/batch/start`、`POST /api/batch/cancel`、`GET /api/batch/runs/:runId`：印度股市批量增量扫描接口
