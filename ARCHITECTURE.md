# 盒马商品条码生成器 Plus —— 架构文档

> 同步代码现状：**V5.8**（前端页眉版本）　|　最后同步：2026-09-12
> 面向对象：本项目维护者、部署者。使用说明见同目录《使用手册.md》。

## 目录

- [1. 项目概览](#1-项目概览)
- [2. 技术栈与部署形态](#2-技术栈与部署形态)
- [3. 目录结构](#3-目录结构)
- [4. 前端架构](#4-前端架构)
- [5. 后端架构（server.js）](#5-后端架构serverjs)
- [6. 数据存储与文件格式](#6-数据存储与文件格式)
- [7. 环境变量配置](#7-环境变量配置)
- [8. 关键时序与数据流](#8-关键时序与数据流)
- [9. 安全设计](#9-安全设计)
- [10. 已知限制与改进项](#10-已知限制与改进项)

---

## 1. 项目概览

门店自用的商品条码/折扣码生成与数据管理系统，按**前后端分离**维护在同一仓库下：`frontend/`（浏览器端，纯静态）+ `backend/`（Node 服务端）。

- 生成能力：**标准条码、重量条码、时间条码、折扣码（Z 码）**，且每条生成记录同时支持**条码 / 二维码**双格式输出（前端本地渲染，偏好存 localStorage）。
- 管理能力：商品数据两套数据集（普通 / 散称）、导入导出、导入黑名单、快照回滚、公告、日志、统计看板。
- 实时能力：前端文件改动后向在线用户**推送“发现新版本”**（SSE + 轮询双通道）；公告横幅/弹窗即时分发。

主要版本演进（相对 V4.0）：新增折扣码（Z 码）体系（首页内嵌编辑器 + 独立 zcode.html）、公告系统（多公告 + 图片上传）、条码/二维码输出切换、版本 SSE 实时推送、管理员鉴权哈希化、日志检索、商品接口元数据化、持久化层迁移至 SQLite（better-sqlite3，读路径仍为内存索引）、手机端管理适配。

---

## 2. 技术栈与部署形态

| 层 | 选型 |
|---|---|
| 后端 | Node.js + Express，**SQLite 持久化**（better-sqlite3，WAL） |
| 前端 | 原生 HTML/CSS/JS（ES5/ES6 混用），无框架 |
| 条码/二维码 | JsBarcode（CODE128/EAN13）+ qrcode.js（SVG） |
| 扫码 | ZXing.js（浏览器摄像头） |
| Excel | SheetJS（xlsx.full.min.js，仅浏览器端导入导出用） |
| 认证 | 服务端内存会话（crypto token），scrypt 口令哈希 |

部署形态：前端与后端**分目录，同源或分域名均可**。后端 `cd backend && node server.js` 承载 API、`backend/` 静态兜底（`express.static(__dirname)`）以及**上一级 `frontend/` 目录的同源挂载**（`FRONTEND_DIR = ../frontend`，用于本地开发/单机部署，同源调用 `/api` 免跨域；生产环境该目录不存在时挂载自动失效）。前端 `frontend/` 也可由 Web 服务器（nginx / 1Panel 等）单独托管。当前线上为前后端分域名：前端 `https://tm.yjmc.xyz` → `frontend/`，API `https://api.yjmc.xyz/api` → `backend/`；版本检测经 `.env` 的 `FRONTEND_URL` 抓取远端前端文件算哈希。公告图片独立落盘于 `https://zh.yjmc.xyz/uploads/`（`ANNOUNCE_IMG_DIR`）。

---

## 3. 目录结构

```
Hema-Product-Info-Generator/
├── frontend/                        # 浏览器端（纯静态，可独立托管）
│   ├── common.js                    # 前端公共库：版本SSE/轮询、公告分发、偏好、toast、上报
│   ├── scanner.js                   # 前端摄像头扫码（ZXing 封装）
│   ├── zcode-lib.js                 # Z 码纯函数库（app.js 与 zcode.js 共用）
│   ├── tm.html / app.js             # 首页：标准条码/商品编码、Z 码查看编辑弹窗
│   ├── weight-barcode.html/.js      # 重量条码页（散称商品，products-s）
│   ├── time-barcode.html/.js        # 时间条码页（普通商品，products）
│   ├── zcode.html / zcode.js        # 折扣码（Z 码）生成页（仅管理员）
│   ├── data-management.html/.js/.css# 数据管理后台（含公告管理、黑名单）
│   ├── stats.html / stats.js / stats.css   # 使用量看板
│   ├── api-debug.html / api-debug.js / api-debug.css  # API 调试（不加载 common.js）
│   ├── index.html                   # 占位页：meta refresh + location.replace → tm.html
│   ├── style.css                    # 首页及各生成页共用样式
│   └── libs/                        # 静态第三方
│       ├── JsBarcode.all.min.js     # 条码绘制
│       ├── qrcode.js                # 二维码 SVG
│       ├── xlsx.full.min.js         # 仅 data-management 页使用
│       └── zxing.min.js             # 扫码
│
├── backend/                         # Node 服务端（静态兜底根 = 本目录）
│   ├── server.js                    # 后端主服务（Express，约 2700 行）
│   ├── db.js                        # SQLite 持久化层：建库建表、meta 读写、首次 JSON 导入
│   ├── hema-ums.js                  # 盒马 UMS 商品查询客户端：cookie 缓存 + 失效刷新重试
│   ├── data.db                      # SQLite 数据库（商品/黑名单/条码记录/公告），WAL 模式
│   ├── auth.js                      # 认证工厂：口令校验、会话管理、登录限流
│   ├── logger.js                    # 日志：三级类型写入、按天轮转、分层检索、30 天清理
│   ├── package.json                 # 依赖（express/dotenv/better-sqlite3 等），start=node server.js
│   ├── .env                         # 环境变量（哈希口令/CORS/FRONTEND_URL）
│   ├── products.json                # 普通商品数据（**仅首次启动的导入源/回滚备份**）
│   ├── products_s.json              # 散称商品数据（**仅首次启动的导入源/回滚备份**）
│   ├── products-blacklist.json      # 普通商品导入黑名单（同上，旧格式备份）
│   ├── products_s-blacklist.json    # 散称商品导入黑名单（同上，旧格式备份）
│   ├── barcode-records.json         # 条码生成记录（同上，旧格式备份）
│   ├── announcement.json            # 公告数据（同上，旧格式备份）
│   ├── stats.json                   # 使用量统计（**仍为 JSON**，2s 防抖原子写）
│   ├── snapshots/                   # 商品快照目录（403 拦截）
│   │   └── {store}-snapshot-YYYYMMDD-HHMMSS.json
│   ├── logs/                        # 日志目录：{access|action|error}-{date}.log
│   ├── uploads/                     # 本地上传目录（配置为本地公告图片目录时使用）
│   └── node_modules/
│
├── old/                             # 历史数据与脚本（Excel→JSON、CDN 刷新、旧版文档）
├── README.md                        # 项目说明
├── ARCHITECTURE.md                  # 本文档
└── 使用手册.md                       # 使用说明
```

---

## 4. 前端架构

### 4.1 页面矩阵

| 页面 | 页面脚本 | 数据源 | 登录要求 | 备注 |
|------|----------|--------|:---:|------|
| tm.html | app.js | products | 生成免登；“管理”跳转需登录 | Z 码编辑弹窗（动态创建，`.zcode-modal-overlay`，无固定 id） |
| weight-barcode.html | weight-barcode.js | products-s | 免 | 扫码可拆 13 位重量码 |
| time-barcode.html | time-barcode.js | products | 免 | 日期/随机码默认生成 |
| zcode.html | zcode.js | products（商品名查询） | **必须** | 独立折扣码表单工具；无扫码 |
| data-management.html | data-management.js | products / products-s | **必须** | 纵向 section：列表/导入/黑名单/公告/导出/快照 |
| stats.html | stats.js | /api/stats 等 | 看板公开，记录/日志/折扣码入口需登录 | 60s 自动刷新 |
| api-debug.html | api-debug.js | — | 管理页进入 | **不加载 common.js**；无版本/公告机制 |
| index.html | — | — | — | 跳 tm.html |

脚本加载关系（示例 tm.html）：`style.css` → `JsBarcode` → `qrcode.js` → `zxing`（body 尾部）→ `common.js` → `zcode-lib.js` → `scanner.js` → `app.js`。其中 `common.js / zcode-lib.js / scanner.js` 因版本缓存用 `document.write` 注入 `?v=版本号`。

### 4.2 公共层 common.js（自动任务与通用件）

加载 common.js 的页面会**自动执行** `__autostartCommonTasks__()`（DOMContentLoaded 后）：

1. `checkAnnouncement()` —— 拉 `GET /api/announcement`，分发 banner（顶部堆叠）/ modal（强提醒、每次弹一条未读）；已读状态存 `__DISMISSED_ANNOUNCEMENTS__`（id→签名 `id:updatedAt`），图片仅允许 http(s) 外链或 `/uploads/` 开头。
2. `startVersionPolling(45000)` —— 45 秒轮询 `/api/version`（失效兜底）。
3. `startVersionSSE()` —— `EventSource('/api/version/stream')`，15 秒未 open/断线自动退化为纯轮询，断线 5 秒重连。

其余对外能力：`showToast`、`showConfirmModal`、`highlightKeyword`、`formatDataTime`、`showVersionInfo`（页面/JS/数据更新时间）、`reportPageView`、`reportVisitor`（keepalive）、`computeSelfHtmlHash`（前端自算本页 HTML 哈希填充版本信息）、版本弹窗（跳过=存 `__DISMISSED_VERSION__`，更新=写入 `__APP_VERSION__` 后 reload）、storage 跨标签同步、`getCodeFormatDefault/setCodeFormatDefault/initCodeFormatCheck/refreshCodeFormatCheck/drawQrCode`。

> 注意：登录相关（弹窗/会话/token）**不在** common.js，而是 app.js / zcode.js / stats.js / data-management.js 各自实现（存在重复，见 §10）。

### 4.3 生成链路：条码 ↔ 二维码

```
各页生成/历史恢复/扫码回填 ──> drawCode(content)
        │
        ├─ getCodeFormatDefault()==='qrcode' 且 #qrcodeArea 存在
        │      └─ drawQrCode() 成功 → showQrAreaOnly()（条码 svg 隐藏）
        │      └─ 失败 → 置回 barcode + refreshCodeFormatCheck() + toast 回退提示
        └─ 否则 showBarcodeAreaOnly() + drawBarcode(content)（JsBarcode）
```

- 页内切换：`#codeFormatCheck` 复选框（initCodeFormatCheck 绑定 change），勾选写入 `__CODE_FORMAT__`（跨 tm/weight/time/zcode 共享），并回调 `window.__codeFormatChanged__(mode)` 用最近一次内容（`#barcodeCaption` 文本）重绘。
- 首页额外有 `用商品编码生成 / 用商品条码生成` 来源切换（偏好 `__BARCODE_SOURCE__`），与二维码复选框相互独立。
- Z 码相关：zcode-lib.js 提供 `Z_CODE_REGEX = /^[zZ]\d{19,27}$/`（20–28 位）与三格式解析/生成；tm 首页输入 Z 码或点击历史 Z 条目弹编辑窗；zcode.html 为登录表单版。两者历史共享 `barcode_history_v2`（上限 20）。

### 4.4 本地存储键

| 键 | 用途 | 页面 |
|---|---|---|
| `__APP_VERSION__` / `__DISMISSED_VERSION__` | 缓存版本号 / 跳过的版本 | 各页（含版本机制者） |
| `__DISMISSED_ANNOUNCEMENTS__` | 公告已读签名 map | 各页 |
| `__CODE_FORMAT__` | 条码(barcode)/二维码(qrcode) 偏好 | tm / weight / time / zcode |
| `__BARCODE_SOURCE__` | 商品条码↔编码来源 | tm |
| `adminToken` / `adminTokenExpiresAt` | 登录会话 | 管理相关页 |
| `barcode_history_v2` | 主页+Z 码页共享历史（20） | tm / zcode |
| `weight_barcode_history_v1` / `time_barcode_history_v1` | 各自历史（20） | weight / time |
| `visitorId` | 访客指纹 | 各页 |

---

## 5. 后端架构（server.js）

### 5.1 中间件链（注册顺序）

1. **body 解析**：`express.json / urlencoded`，limit 50MB（大 Excel 导入）。
2. **CORS**：按 `ALLOWED_ORIGINS`（hostname 级比对）白名单回写头；允许 `Content-Type, X-Admin-Password, X-Admin-Token`；任意 OPTIONS 直接 204。
3. **快照目录拦截**：`/snapshots` 一律 403（不 next）。
4. `/api` 前缀响应加 `Cache-Control: no-cache`。
5. **日志清理**定时器（启动 + 每 24h，配合 logger.js）。
6. **统计中间件**：先于路由注册；命中 `SKIP_STATS_PATHS` 仅存盘 + 记 access log，否则累计各维度。
7. 路由（认证/统计/日志/公告）→ 商品双 Router → `/libs`（30d 缓存，指向 `frontend/libs`）→ `.html` 处理（优先 `frontend/`，注入 `@@VERSION@@` 占位并设 no-store）→ 版本化 js/css 长缓存（`?t=<12位版本哈希>` 命中即 `Cache-Control: public, max-age=31536000, immutable`）→ `express.static(__dirname)` 兜底（`backend/` 自身文件）→ `express.static(FRONTEND_DIR)`（同源托管 `frontend/`，本地开发直接访问 `http://localhost:3000/tm.html`）。

### 5.2 路由总表

**系统/主路由**

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|:---:|---|
| GET | `/api/health` | — | 健康检查 + 两类商品数 |
| GET | `/api/version` | — | `{version, files{}, data{...}}` 内容哈希 |
| GET | `/api/version/stream` | — | SSE 版本推送（心跳 20s，含 `X-Accel-Buffering:no`） |
| POST | `/api/auth/login` | — | 口令换 token（或 `X-Admin-Password` 头） |
| POST | `/api/auth/logout` | — | 登出 |
| GET | `/api/auth/session` | — | 会话查询 |
| POST | `/api/auth/verify` | ✓ | 口令/会话校验（兼容旧版） |
| GET | `/api/features` | — | 功能开关状态 `{stockQuery, replenishQuery}`（meta 持久化，默认开启） |
| PUT | `/api/features` | ✓ | 保存功能开关 `{stockQuery, replenishQuery}`；关闭后对应查询接口返回 403 |

**统计/日志**

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|:---:|---|
| GET | `/api/stats` | — | 统计概览（**不回传** visitors.ids） |
| POST | `/api/stats/barcode` | — | 条码生成上报（写 SQLite `barcode_records`，同步落库） |
| POST | `/api/stats/pageview` | — | 页面访问上报 |
| POST | `/api/stats/visitor` | — | 访客上报（Set 去重） |
| GET | `/api/stats/barcode-records` | ✓ | 记录分页，`?type=standard\|weight\|time\|zcode` |
| GET | `/api/stats/query-records` | ✓ | 库存/补货查询明细分页，`?type=stock\|replenish&page=&pageSize=&keyword=` |
| POST | `/api/stats/reset` | ✓ | 重置统计，`items` 白名单可单项 |
| GET | `/api/logs/dates` | ✓ | 某类型日志可用日期 |
| GET | `/api/logs` | ✓ | `?type=&date=&page=&pageSize=&keyword=` |

**公告**

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|:---:|---|
| GET | `/api/announcement` | — | 公开：启用的公告数组（含旧版单条兼容字段） |
| GET/POST | `/api/announcements`、`/api/announcements/:id`(PUT/DELETE) | ✓ | 公告 CRUD |
| POST | `/api/announcements/reorder` | ✓ | `{orders:{id:order}}` 排序 |
| POST | `/api/announcement` | ✓ | 旧版单条兼容 |
| POST | `/api/announcement/upload` | ✓ | 图片上传：base64 dataURL，png/jpg/gif/webp，≤5MB |

**商品（/api/products 与 /api/products-s 同构，`{store}` 表示两者）**

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|:---:|---|
| GET | `/{store}` | — | **默认只回元数据**（count/lastUpdated…），`?all=1` 才全量 |
| GET | `/{store}/count`、`/barcode/:barcode`、`/code/:code` | — | 数量 / 按条码（含 relatedBarcodes）/ 按编码 |
| GET | `/{store}/search` | — | 名称搜索（相关度→生成量权重） |
| GET | `/{store}/search-barcode`、`/query` | — | 条码/编码子串、综合查询（barcode→code→尾码） |
| GET | `/{store}/list` | — | 分页 + 关键字 + 排序 |
| GET | `/{store}/export` | — | 全量 JSON 附件（无鉴权，见 §10） |
| POST | `/{store}/reload` | — | 重新从磁盘加载（无鉴权，见 §10） |
| POST | `/{store}`、`PUT/DELETE /:barcode` | ✓ | 新增/更新/删除（写前节流快照） |
| POST | `/api/products/ums-fetch` | — | **仅普通商品**：本地查不到时从盒马 UMS 拉取并入库 `{input}`（公开，输入须纯数字，IP 限流 1 次/5 秒，见 §5.8） |
| GET | `/api/products/ums-search` | — | 盒马 UMS 文本/条码检索，返回候选列表 `{items}`（公开，仅读不写库，IP 限流 1 次/5 秒，见 §5.8） |
| GET | `/api/products/ums-records` | ✓ | UMS 补录记录（分页 + 关键词，见 §5.8） |
| POST | `/{store}/import` | ✓ | `{data, mode: full\|incremental}`（full=替换、incremental=合并） |
| GET/POST | `/{store}/blacklist`、`DELETE /:key` | ✓ | 导入黑名单管理 |
| GET | `/{store}/snapshots`、`/:file/diff`、`POST /:file/restore` | ✓ | 快照列表/差异/恢复（恢复前自动备份） |

### 5.3 数据与写一致性

- **持久化层**：`db.js` 打开 `backend/data.db`（可用 `DB_FILE` 换库，便于测试隔离），启动即 `journal_mode=WAL` + `synchronous=NORMAL` 并幂等建表；导出 `db / getMeta / setMeta`。
- **表结构**（六张业务表 + 一张 meta）：

  | 表 | 主键 | 说明 |
  |---|---|---|
  | `products` | 自增 `id` | 商品，含 `store` 区分普通/散称；**条码不唯一**，以 `id` 升序维持原始行序与重复行语义；`deptName`（部门名称，可空）由用户在数据管理页维护，UMS/库存接口均不提供 |
  | `blacklist` | 自增 `id` | 导入黑名单，按 `id` 维持加入顺序 |
  | `barcode_records` | 自增 `id` | 条码生成记录，`id` 越大越新，读取 `ORDER BY id DESC`，上限 5000 |
  | `announcements` | `id` 文本 | 公告，`images` 以 JSON 字符串存储，`order_index` 排序 |
  | `ums_records` | 自增 `id` | 盒马 UMS 补录记录（`status` = success/failed），仅追加不清理，见 §5.8 |
  | `query_logs` | 自增 `id` | 库存/补货查询明细（`type` = stock/replenish），每 50 次写入后裁剪到最近 5000 条；重置对应统计项时按类型清空 |
  | `meta` | `k` | 键值：各 store 的 `lastUpdated`、`barcodeRecords:total` 等 |

- **写路径**：所有业务写操作直接调用 better-sqlite3 预编译语句**同步落库**（`db.transaction()` 包裹批量或全量替换），**不再有防抖写文件**；改内存索引与写库在同一段同步代码内完成，因此响应返回时数据已持久化。
- **读路径**：**仍走内存索引**（`barcodeIndex / codeIndex / suffixIndex / normCache`），SQLite 只负责持久化与首次导入，查询性能不受影响。
- **首次导入与回滚**：各 store 的 `load()` 会先检查库内该 `store` 是否为空，为空且对应 JSON 存在时导入（`products.json` / `products_s.json` / `products*-blacklist.json` / `barcode-records.json` / `announcement.json`），并写入 `meta[<store>:lastUpdated]`（取 JSON 的 mtime）。导入后 JSON 文件**保留为回滚备份**，不再被写入。
- **字段迁移**：`products.deptName` 为后加字段，`db.js` 启动时用 `PRAGMA table_info(products)` 探测、缺列则 `ALTER TABLE products ADD COLUMN deptName TEXT NOT NULL DEFAULT ''`（老库自动补齐，幂等）。写入规则：新增/编辑按表单值；**增量合并仅在导入行带非空 `deptName` 时覆盖**（避免导入清空手工维护值）；全量替换与快照恢复按数据整体覆盖。
- **仍为 JSON 的文件**：`stats.json`（2s 防抖 + `.tmp` rename 原子写，保存前清理 90 天前的 daily/hourly/visitor 数据）、`snapshots/*.json`（异步写）。
- **同步写仅剩两处**：快照删除用 `fs.unlinkSync`；公告图片落盘用 `fs.writeFileSync`（外部 uploads 目录，启动时 mkdir）。日志用 stream 追加写。
- 快照仍为 JSON 文件：单条写走节流（默认 300s 内同类型不再重复拍），导入/恢复强制快照；保留最近 `SNAPSHOT_RETENTION` 条。

### 5.4 版本检测与推送

- `WATCHED_FILES` 共 18 项：common.js、scanner.js、app.js、style.css、重量/时间/管理/统计相关 js/css、8 个 html（**不含** libs/*、zcode.js、zcode-lib.js、api-debug.*，见 §10）。
- 版本 = 各文件 sha256 前 12 位再次整体哈希前 12 位（`computeContentVersion`）。
- 检测两种模式：配置了 `FRONTEND_URL` → 每 5 分钟抓远端比对（.env 已配置，走此分支）；否则本地 `fs.watch`（1s 防抖）。
- 变更后 `broadcastVersionUpdate()` 推给 SSE 客户端（`event:version`，id=updatedAt）；新客户端连上立即推送当前版本；心跳 `event:ping` 20s，socket 生命周期（close/finish/aborted）都做清理。**服务端 SSE 只推送、不做强制刷新**，刷新动作由前端弹窗交给用户。

### 5.5 认证与会话（auth.js）

- 口令：`ADMIN_PASSWORD_HASH`（scrypt，N=16384,r=8,p=1，格式 `scrypt$salt$hash`）优先；无哈希才用 `ADMIN_PASSWORD` 明文常量时间比较。
- 登录成功签发 `crypto.randomBytes(32).hex` token，会话上限 100，`SESSION_TTL` 秒过期，60s 定时清理。
- 鉴权 `requireAdmin`：`X-Admin-Token` 查 Map，未过期**滑动续期**；`X-Admin-Password` 走口令校验并参与失败限流（`LOGIN_MAX_FAILS` 次内错锁 `LOGIN_LOCK_SECONDS`，429 + Retry-After）。

### 5.6 日志（logger.js）

- 文件：`logs/{access|action|error}-{date}.log`（北京时区），非今日流自动 end 关闭；保留 `LOG_RETENTION_DAYS`（默认 30）天，启动与每 24h 清理。
- 写入跳过：`/logs*` 与 `.ico/.css/.js/.png/.jpg/.svg` 结尾的访问（避免噪音）。
- 检索 `readLogs(type,date,{page,pageSize,keyword})`：pageSize≤200、扫描上限 20000 行、非法行计入 skipped、按行倒序。**三层匹配**：① 基础字段（type/method/path/action/message/status/ip…）② `detail` 白名单约 20 字段（mode/file/barcode/code/snapshotFile/…）③ 兜底整条 JSON 包含匹配——避免高频对整行做 stringify。

### 5.7 公告

- 数据：SQLite `announcements` 表（`announcement.json` 仅在首次启动时作为导入源），项含 `{id, enabled, mode:'modal'|'banner', title(≤40字), content(≤2000字), images(≤6), order, createdAt, updatedAt}`。
- 公开接口只回 enabled 项；SSE/轮询无（前端靠 `checkAnnouncement` + storage 跨标签同步已读）。
- 图片：base64 解码后 `fs.writeFileSync` 落 `ANNOUNCE_IMG_DIR/uploads`，返回 `ANNOUNCE_IMG_PUBLIC_URL/<file>`；文件名随机防遍历；非图片/超 5MB 拒绝。
- 部署注意：若服务跑在容器内，`ANNOUNCE_IMG_DIR` 必须绑定宿主机目录（否则写入容器层、对外域名 404）。

### 5.8 盒马 UMS 商品补录（hema-ums.js）

**用途**：本地商品库查不到时，按条码/编码去盒马 UMS 拉取商品并写入 `products` 表，避免手工录入。

- **触发条件**：前端在两种场景下提供入口（均在 `tm.html`）：① 条码输入框下拉在**本地无匹配且输入为纯数字**时追加「本地未找到，尝试从盒马UMS获取」入口（`fetchProductFromUmsDropdown`），点击直接补录并回填、生成；② 商品名称输入框下拉在**本地无匹配且有关键词**时追加同类入口（`renderProductUmsEntry`），点击后调用 `GET /api/products/ums-search` 做**名称文本检索**，把候选商品（最多 20 条，带 `UMS` 标识）列在同一下拉中，选中某条（`importAndSelectUms`）再走 `ums-fetch` 补录入库并选中生成。原先「未找到匹配的商品信息」下方的「尝试从盒马UMS获取」按钮已移除（`tm.html` app.js 与 `zcode.html` zcode.js 一并删除，CSS `.ums-fetch-btn/.ums-fetch-wrap` 同步清除），`renderProductNotFound()` 现只渲染提示文案；`POST /api/products/ums-fetch` 接口保留，供上述下拉入口调用。
- **接口**：`POST /api/products/ums-fetch`，body `{input}`（纯数字，否则 400），命中则写库；`GET /api/products/ums-search?keyword=&limit=`，只读检索、不写库，返回 `{success, found, items}`；`GET /api/products/ums-stock?input=`，只读查库存、不写库，返回 `{success, found, deptName, stock}`（`deptName` 优先取商品库部门，缺失时按接口 `departmentCode` 反查映射表；前端不再展示部门编码）。均为公开接口（生成页无需登录）。
- **IP 限流**：上述接口各自限流（`umsRateLimited` 按 `接口:IP` 分桶，`umsRateMap` 记录时间戳，>5000 条时清理过期项），同一 IP 对**每个接口**每 5 秒最多 1 次，超出返回 `429 {message}`。分桶可避免「先 ums-search 再 ums-fetch」的正常补录流程被互相挤掉。
- **流程**：先查本地 → 命中直接返回（`saved:false`，不打外部接口）→ 未命中则调 UMS → 拿到 `{barcode, code, name, deptName}`（条码缺失时回查补全）→ 节流快照 + 写入 SQLite → 再查本地返回统一结构 `{success, found, saved, product, relatedBarcodes, type}`（与 `/query` 同构，前端可直接复用渲染逻辑）。
- **cookie**：`UMS_COOKIE_URL` 返回 `{cookie:"..."}`；**必须原样（URL 编码形式）放入 Cookie 头，不能 `decodeURIComponent`**，否则 UMS 返回登录页 HTML。cookie 内存缓存，请求失败或返回非 JSON 时判定失效，清缓存并强制刷新重试一次。
- **上游**：`UMS_ITEM_URL`（默认 `fresh-board.hemaos.com/portalSkuInfo/listSkuInfo`），固定参数 `pageSize=50&searchType=1&sortField=4&deptNo=&desc=true&pageIndex=1`，检索值放在 `UMS_ITEM_PARAM`（默认 `skuName`）里；`setParam()` 会在 URL 已带同名参数时**覆盖**其值（因此可直接把完整示例 URL 配进 `UMS_ITEM_URL`，检索值仍按本次输入生效）。检索值支持条码、编码与**名称文本**，可返回多条（供商品名称下拉选择）。响应结构不固定，`extractSkuList()` 依次尝试 `data.dataList / data.list / data.records / data.rows / data.items / data.data / dataList / list / records / rows / items / info / result.list`；单条字段由 `toSkuItem()` 多候选名兜底——条码 `barcode|barCode|skuBarcode|itemBarcode`、编码 `skuCode|itemCode|code|goodsCode`、名称 `skuName|itemName|name|goodsName`、部门 `deptName|departmentName|deptNm|dept`（只有 `deptNo|deptCode|departmentCode` 时按库存映射表反查）。过滤规则：`requestItems()` 只要求**编码+名称**（新接口不返回条码，`barcode` 可能为空）；若返回了数据但字段全部未识别，错误信息会带上首条的 `keys` 便于排查。**条码补全**：`queryItem()` 在 `barcode` 为空时调用 `fetchBarcode(item.code)`（`UMS_BARCODE_URL`，默认旧接口 `querySearchItemWithCargoOwner.json`）按 skuCode 回查一次条码，仍查不到且输入本身形如条码（8–14 位数字且不等于 skuCode）则直接采用输入值；最终仍无条码时返回 `reason:'barcode'`（商品库要求 `barcode` 非空）。`searchItems()` 返回的候选可无条码，前端用 `barcode || code` 展示并以 `code` 发起补录。
- **已有商品名可能与 UMS 不同**：本地已有该条码时不覆盖（走 `saved:false` 分支），仅在本地缺失时补录。
- **库存查询（首页条码区按钮）**：按钮位于 `tm.html` 条码区的 `.barcode-source-row`（与「用商品编码/条码生成」`.barcode-source-btn` 并排，`#stockQueryBtn`，默认隐藏）；`displayProductInfo()` 命中商品时由 `setProductActionButtons(result)` 显示并按当前商品绑定点击（未命中商品 / 走折扣码编辑器时由 `hideProductActionButtons()` 隐藏；按钮实例常驻，不在 `productInfo` 内动态重建）。点击弹窗（容器 id `__stockModal__`，关闭按钮 / 点遮罩 / `Esc` 三种关闭方式），调用 `GET /api/products/ums-stock?input=<优先商品编码，其次条码>`。后端 `hema-ums.queryStock(input, deptName)` 请求 `UMS_STOCK_URL`（默认 `fresh-board.hemaos.com/stockoutOrder/findCurrentStocks`），参数 `skuCode`（`UMS_STOCK_PARAM`）、`warehouseCode`（`UMS_STOCK_WAREHOUSE`，默认 20005）、`deptNo`（见下）；`withParam()` 对 URL 中已存在的同名参数不重复追加（允许直接粘贴完整示例 URL）。
- **deptNo 由商品部门映射**：`resolveStockDeptNo(deptName)` 三级取值——① `UMS_STOCK_DEPT` 非空则**强制**用它；② 命中 `STOCK_DEPT_MAP`；③ 兜底「其他部门」`540104`。`deptName` 由路由用 `productsStore.query(input)` 查本地库取得（商品库「部门」字段，可空）。映射表：蔬菜部 107、标准品部 114、中餐部 024、肉类禽蛋部 110、水果部 108、其他部门 540104、餐饮联营商部 025、海鲜水产部 111、日配部 112、海鲜岛 113、烘焙部 102、卡部 031、行政部 198、物流部 199。**实测（2026-10-17）：deptNo 必须与商品实际所属部门一致，否则接口返回 0 条**——同一 sku 用 107 返回 3 条可售 / 1 条不可售，用 108、113、540104 或不传 deptNo 均为空。
- **库存 cookie**：`getStockCookie()` 三级取值——① `UMS_STOCK_COOKIE` 明文（优先，不缓存不刷新）；② `UMS_STOCK_COOKIE_URL`（内存缓存 `cachedStockCookie`，失败清缓存重取）；③ 两者都未配置时回退商品接口的共用 cookie（当前线上走这一级）。历史上 `UMS_COOKIE_URL` 返回的是 `ums.hemaos.com` 自己的会话（`JSESSIONID` / `tmp_ums0`），请求 fresh-board 一律 `401`（两套系统登录态不同，且仅加 `WDK_HM_SESSION=true;` 前缀无效——缺的是 `WDKSESSID`）；2026-10-17 该接口改为返回含 `WDKSESSID` / `WDK_UA` / `WDK_SECRET` 的 cookie 后，**同一份 cookie 对 fresh-board 与 `ums.hemaos.com` 均返回 200**，故默认无需再单独配置库存 cookie，① ② 仅作覆盖/兜底。`302` 跳 portal 或 `401/403` 一律返回 `reason:'auth'`，前端提示「库存接口未登录（登录态缺失或已过期）」。
- **库存响应结构**：`{requestTime, success, message, errMsg, errCode, data:{version, merchantCode, shopCode, skuCode, departmentCode, isSaleList[], noSaleList[]}, ...}`；库位行为 `{locType, locCode, realStockQty, allocateStockQty, realAvailableStock}`，`isSaleList` 含 `locType:'汇总'` 的合计行（接口置于数组首位，前端 `stockTable()` 渲染时挪到该表最后一行）。前端 `renderStockResult()` 按此渲染「可售库位 / 不可售库位」两张表（列：库位类型 / 库位 / 实物库存 / 占用 / 可用库存，内容居中）+ 门店/部门一行（字段统一经 `escapeHtml`），两表皆空时提示「该商品暂无库存数据」；不再做通用解包。
- 限流分桶 `stock`（同一 IP 每 5 秒 1 次）；只读、不写商品库、不记 `ums_records`，但每次查询会写入 `query_logs`（时间/商品/部门/结果/IP）；`zcode.html` 不提供该按钮。
- **补货查询（嵌入库存查询弹窗底部）**：条码区不再提供独立的补货按钮；`openStockQueryModal()` 在库存结果下方渲染 `.replenish-embed`（标题 + 筛选区 + 默认 `display:none` 的 `.replenish-result`），由 `initReplenishQuery(root, product)` 绑定「查询」，**点击查询后才展开结果**。调用 `GET /api/products/ums-replenish?input=&from=&to=&status=&pageSize=&pageIndex=`，**`from` / `to` / `status` 均为可选**：缺省 `from=to=今天`（北京时间），缺省状态为 `100,300,900`（前端默认勾选 `11,100,300,900`）；`status` 为逗号分隔的数字串，`11`=已下发（任务状态），其余为操作状态，非法值忽略。后端先查本地库取 `code` 作为 `skuCode`（未命中则直接用输入值），再调 `hema-ums.queryReplenish()`。
- **补货上游**：`UMS_REPLENISH_URL`（默认 `shop.hemaos.com/replenish/listPageOfPost`），**POST JSON**，body `{pageSize, pageIndex, demandTimeFrom, demandTimeTo, statusList, umsTaskDetailStatusList, skuCode}`；请求头需 `Cookie`、`Origin` / `Referer`（`UMS_REPLENISH_ORIGIN`，默认 `https://portalpro.hemaos.com`），以及 `xsrf-token`——**其值取自 Cookie 中的 `X-XSRF-TOKEN`**（后端 `cookieValue()` 解析，缺失则不发送）。`pageSize` 限制 1–200（默认 50）。返回 `{success, data:{dataList, totalCount}}`，路由只回传白名单字段：`skuCode / skuName / skuBarcode / deptName / demandTime / drawTime / demandStatus / taskStatus / umsTaskDetailStatus / type / planQuantity / actualQuantity / fromCabinetCode / toCabinetCode / drawOperatorName / finishTime / outOfStock / umsClosedReason`。**实测（2026-10-17）：真正生效的筛选字段是 `umsTaskDetailStatusList`**——`statusList` 传任意值都不影响结果，故两字段同时传同一组状态。操作状态码：`100` 创建 / `300` 下架完成 / `900` 上架完成 / `999` 关闭。任务状态另走 `taskStatus` 字段：`1` 已创建 / **`11` 已下发** / `20` 执行中 / `30` 已完成 / `31` 已忽略 / `32` 超时关闭 / `33` 已关闭 / `34` 已取消（已下发记录的操作状态为空）。两者是不同维度且为 AND 关系，因此 `queryReplenish()` 在同时勾选时**分两次请求再合并去重**（按 `taskId`/`optOrderNo` 去重，按 `demandTime` 倒序）。`skuCode` 可为空（空则查全店当日约 1700+ 条），路由不做该校验。
- 前端 `replenishFiltersHtml()` 生成筛选区（开始/结束日期 `input[type=date]`、五个状态复选、查询按钮），`initReplenishQuery(root, product)` 绑定查询逻辑；筛选区默认当天 + `11,100,300,900`（已下发 / 创建 / 下架完成 / 上架完成），校验「开始日期不得晚于结束日期」「至少勾选一个状态」，**点击查询后才把结果区从 `display:none` 展开**。结果以**卡片**展示（`replenishCards()`）：首行为三栏 **补出库位 / 数量 / 补入库位**（`taskStatus === '已下发'` 时数量取 `planQuantity`、标签显示「应补数量」，其余状态取 `actualQuantity`、标签「数量」；统一由 `replenishQty()` 去掉无意义的 `.0`，如 `22.0` → `22`，数值居中放大）；下方依次为操作人、任务领取时间（`drawTime`）/ 任务结束时间（`finishTime`）、任务状态 / 明细状态。**默认只显示第一张**，其余通过 `.rp-toggle` 按钮切换 `.replenish-result.rp-expanded` 展开/收起。
- 限流分桶 `replenish`（同一 IP 每 5 秒 1 次）；只读、不写商品库、不记 `ums_records`，但每次查询会写入 `query_logs`（时间/商品/状态条件/结果/IP）。
- **补录记录**：每次「获取成功」与「获取失败」都写入 `ums_records` 表（`time / input / status / barcode / code / name / message / ip`）；本地已存在、未请求 UMS 的情况**不记录**。读取接口 `GET /api/products/ums-records`（鉴权，`?page=&pageSize=&keyword=`，关键词对 输入值/条码/编码/名称/说明 做 LIKE 匹配并对 `%` `_` 转义），按 `id DESC` 返回。数据管理页 `data-management.html` 底部「UMS 补录记录」区块展示，登录后自动加载；该区块**仅在「普通商品（products）」数据集下显示**，切换到「散称商品（products-s）」时由 `applyUmsVisibility()` 隐藏并跳过加载（UMS 补录只写入 `products`）。

---

## 6. 数据存储与文件格式

**SQLite 数据库 `data.db`（业务数据的唯一持久化层）**

```
products          id, store, barcode, code, name, deptName         商品（store=products | products_s；deptName=部门名称，可选）
blacklist         id, store, key, note, added_at                    导入黑名单（key=条码/编码，或商品名称关键词）
barcode_records   id, time, barcode, name, type                     生成记录（≤5000，id 降序即最新在前）
announcements     id, enabled, mode, title, content, images(JSON), order_index, created_at, updated_at
ums_records       id, time, input, status, barcode, code, name, message, ip     UMS 补录记录（id 降序）
query_logs        id, time, type, input, sku_code, sku_name, dept_name, detail, result, ip   库存/补货查询明细（≤5000）
meta              k, v                                               lastUpdated / barcodeRecords:total 等
```

**JSON 文件（首次导入源 / 回滚备份 / 仍在使用）**

```
products.json / products_s.json      [{barcode, code, name, deptName?}, ...]   首次启动导入源；导入后保留为备份
products*-blacklist.json             [{key(条码/编码/名称), note, time, operator}, ...]   同上
barcode-records.json                 [{time, barcode, name, type}, ...]   同上
announcement.json                    [公告对象, ...]（见 5.7）        同上
stats.json { startTime, lastActiveTime,                              ★ 仍在使用的 JSON（2s 防抖原子写）
             totalRequests, apiRequests, barcodeQueries, stockQueries, replenishQueries, barcodeGenerated,
             pageViews{}, apiEndpoints{}, httpMethods{}, dataOps{},
             dailyStats{日期:{...}}, hourlyStats[24], errors{client,server},
             visitors{ ids[], total, today, daily{日期:{visitors[]}} } }
snapshots/ {store}-snapshot-YYYYMMDD-HHMMSS.json   完整商品数组     ★ 仍在使用的 JSON
logs/      {access|action|error}-YYYY-MM-DD.log
```

> `data.db-wal` / `data.db-shm` 为 SQLite 运行时临时文件，已加入 `.gitignore`，无需手工维护。

`SKIP_STATS_PATHS`（统计中间件不累计、仅存盘/记访问日志）：`/api/stats*`、`/api/stats/pageview|visitor`、`/api/logs*`、`/api/version*`、`/api/auth/session`、`/api/announcement*`、`/api/announcement/upload`、`/stats`、`/favicon.ico`、`/stats.html/.css/.js`。SSE `/api/version/stream` 已含（防长连接刷量）。

---

## 7. 环境变量配置

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `PORT` | `3000` | 服务端口 |
| `ALLOWED_ORIGINS` | `''`（仅同源） | CORS 白名单，逗号分隔（当前 .env：`https://tm.yjmc.xyz`） |
| `ADMIN_PASSWORD` | 内置兜底明文（`030209`） | 明文口令（`||` 兜底写法致空值无法关闭，见 §10） |
| `ADMIN_PASSWORD_HASH` | `''` | scrypt 哈希 `scrypt$salt$hash`，优先于明文（.env 已配） |
| `SESSION_TTL` | `7200` | 会话有效期（秒），滑动续期 |
| `LOGIN_MAX_FAILS` / `LOGIN_LOCK_SECONDS` | `5` / `300` | 登录失败锁定 |
| `SNAPSHOT_RETENTION` | `20` | 每数据集快照保留数 |
| `SNAPSHOT_THROTTLE_SECONDS` | `300` | 单条增删改快照节流 |
| `FRONTEND_URL` | `''` | 版本检测远端源；配置后改 5 分钟 HTTP 轮询（.env 已配） |
| `ANNOUNCE_IMG_DIR` | `/1Panel/1panel/www/sites/zhy.yjmc.xyz/index/uploads` | 公告图片落盘目录 |
| `ANNOUNCE_IMG_PUBLIC_URL` | `https://zh.yjmc.xyz/uploads` | 图片对外 URL 前缀 |
| `LOG_RETENTION_DAYS` | `30` | 日志保留天数（logger.js） |
| `DB_FILE` | `data.db`（相对 `backend/`） | SQLite 数据库文件名，测试时可用它指向副本隔离 |
| `UMS_COOKIE_URL` | `api.yjmc.xyz/hpe/api/ums/cookie` | 盒马 UMS cookie 接口（返回 `{cookie}`） |
| `UMS_ITEM_URL` | `fresh-board.hemaos.com/portalSkuInfo/listSkuInfo` | 盒马 UMS 商品查询接口（门户 SKU 列表） |
| `UMS_ITEM_PARAM` | `skuName` | 商品查询接口的关键词参数名 |
| `UMS_BARCODE_URL` | `ums.hemaos.com/.../querySearchItemWithCargoOwner.json` | 条码补全接口（新门户接口不返回条码，缺失时按 skuCode 回查） |

---

## 8. 关键时序与数据流

**8.1 前端文件更新 → 用户刷新**

```
部署更新 frontend/ 下的 .html/.js/.css（前端域名指向 frontend/）
  →（配 FRONTEND_URL）server 每 5min 抓远端比对哈希变化
  → broadcastVersionUpdate() 推 SSE(event:version)
  → 浏览器 common.js 收到 → showUpdateModal
  → 用户「立即更新」→ 写 __APP_VERSION__ + reload
  → 兜底：断线/未收到时 45s 轮询 /api/version 比对

缓存说明：应用自身 js/css 以 `?t=<版本哈希>` 请求，服务端对该 URL 返回 immutable 长缓存；
用户未点「立即更新」时版本号不变、URL 不变，浏览器直接命中旧缓存（不会静默切到新版本）。
```

**8.2 条码生成（主页）**

```
输入/扫码/点选商品 → 校验（Z 码则开编辑弹窗）
  → drawCode()（按 __CODE_FORMAT__ 出条码或二维码）
  → caption + 商品信息 + addToHistory(localStorage)
  → reportBarcodeGenerated(type) → POST /stats/barcode
  → server：直接写入 SQLite barcode_records（同步事务）
```

**8.3 数据管理写操作（防丢数据）**

```
新增/更新/删除/导入/恢复
  → requireAdmin（token 滑动续期 / 口令）
  → throttledSnapshot 或强制 snapshot（写 snapshots/*.json）
  → 改内存索引 + 同步写入 SQLite products 表
```

**8.4 公告分发**

```
管理员保存公告（data-management → /api/announcements）
  → 用户端 checkAnnouncement（页面加载/每次会话）拉 GET /api/announcement
  → banner 堆叠顶部 / modal 弹未读首条 → 关闭写 __DISMISSED_ANNOUNCEMENTS__
  → 跨标签页 storage 事件同步已读
```

---

## 9. 安全设计

| 项 | 实现 |
|---|---|
| 口令存储 | 优先 scrypt 哈希（`.env`），HMAC 常量时间比较兜底 |
| 会话 | 32B 随机 token + 内存 Map + 滑动续期 + 60s 清理 + 会话上限 |
| 登录爆破 | 失败计数锁定（429 + Retry-After） |
| 快照目录 | 中间件 `/snapshots` 一律 403 |
| 快照文件名 | 恢复/对比前正则白名单，防路径穿越 |
| 原子写 | SQLite 事务 + WAL 保证写入完整性；`stats.json` 仍用 `.tmp` + rename |
| 上传 | base64 白名单扩展名 + ≤5MB + 随机文件名 |
| CORS | 白名单比对（hostname），显式 Allow-Headers |
| 请求体 | 50MB 上限 |
| 公告图片渲染 | 前端仅放行 http(s) 外链或 `/uploads/` 开头 |

---

## 10. 已知限制与改进项

以下为代码现状中值得维护者留意的事项（不含主观偏好）：

1. **`WATCHED_FILES` 未覆盖 zcode.js / zcode-lib.js / api-debug.* / libs/***：改动这些文件不触发“发现新版本”推送（zcode.html 只在 html 被改时推送）。建议把页面脚本纳入哈希（历史做法是把 html 纳入 watch，脚本同此办理），或整体改为对目录扫描。
2. **`GET /{store}/export` 与 `POST /{store}/reload` 无鉴权**：前者可下载全量商品数据，后者可触发重读文件（DoS 风险低但建议加 requireAdmin 或低频限流）。
3. **`express.static(__dirname)` 兜底暴露后端文件（迁移后风险升高）**：`__dirname` 现为 `backend/`，故 `/data.db`（**全量业务数据**）、`/db.js`、`/products.json`、`/stats.json`、`/logs/*.log`、`/node_modules` 等均可直接访问（`.env` 因 dotfile 规则不可下载）。仅 `/snapshots` 被拦截。**建议优先处理**：改为白名单静态目录，或对 `.db/.db-wal/.db-shm/.json/.log/.js` 追加拦截。
4. **登录实现重复**：app.js / zcode.js / stats.js / data-management.js 各自实现登录弹窗与 token 存取，建议下沉到 common.js 统一。
5. **stats.json 仍持久化全量 `visitors.ids` 与按日 visitors 数组**：虽 API 已不回传 ids，体积仍随用户增长；建议改为计数 + 低频抽样或按日 Set 落地即淘汰。
6. **`POST /api/products/ums-fetch`（及 `GET /api/products/ums-search`）无鉴权**：为让生成页（未登录）可用而设计为公开接口，写入内容受限于盒马 UMS 返回值（不可注入任意数据）。已对两者加**同 IP 每 5 秒 1 次**的限流（超出 429），可缓解外部反复调用；如需更强保护，可改为登录后可用或叠加更细粒度的配额。
7. **`ADMIN_PASSWORD` 默认兜底生效**：`|| '030209'` 写法导致即使 env 显式置空，明文兜底仍启用；建议默认改空字符串并依赖哈希。
8. **公告图片同步写** `fs.writeFileSync`：单张 ≤5MB 同步写会短暂阻塞事件循环；可改异步写 + 上传限速。
9. **版本号仍有残留不一致**：前端各页（tm 页眉、weight/time 页脚）已统一为 **V5.8**；但 `backend/package.json` 的 `version` 仍为 1.0.0、`main` 指向浏览器脚本 api-debug.js（已随前端移入 `frontend/`），建议一并对齐。
10. **server.js 首行残留大量 BOM 字符**（无文件头注释），建议清理并补充模块说明。
11. **api-debug 页硬编码 API 地址**（输入框不生效）且未接版本/公告机制，需在文档或 UI 中说明（本手册已在《使用手册》注明）。

---

*本文档应与《使用手册.md》、代码保持同步；业务功能与操作细节以《使用手册.md》为准。*
