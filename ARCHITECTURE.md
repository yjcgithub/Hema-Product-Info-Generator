# 盒马商品条码生成器 Plus —— 架构文档

> 同步代码现状：**V5.8**（前端页眉版本）　|　最后同步：2026-09-11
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

主要版本演进（相对 V4.0）：新增折扣码（Z 码）体系（首页内嵌编辑器 + 独立 zcode.html）、公告系统（多公告 + 图片上传）、条码/二维码输出切换、版本 SSE 实时推送、管理员鉴权哈希化、日志检索、商品接口元数据化、异步防抖持久化、手机端管理适配。

---

## 2. 技术栈与部署形态

| 层 | 选型 |
|---|---|
| 后端 | Node.js + Express，无数据库，**JSON 文件持久化** |
| 前端 | 原生 HTML/CSS/JS（ES5/ES6 混用），无框架 |
| 条码/二维码 | JsBarcode（CODE128/EAN13）+ qrcode.js（SVG） |
| 扫码 | ZXing.js（浏览器摄像头） |
| Excel | SheetJS（xlsx.full.min.js，仅浏览器端导入导出用） |
| 认证 | 服务端内存会话（crypto token），scrypt 口令哈希 |

部署形态：前端与后端**分目录、可分域名部署**。后端 `cd backend && node server.js` 只承载 API 与 `backend/` 下的静态兜底（`express.static(__dirname)`，此时 `__dirname` 即 `backend/`）；前端 `frontend/` 为纯静态资源，需由 Web 服务器（nginx / 1Panel 等）单独托管。当前线上为前后端分域名：前端 `https://tm.yjmc.xyz` → `frontend/`，API `https://api.yjmc.xyz/api` → `backend/`；版本检测经 `.env` 的 `FRONTEND_URL` 抓取远端前端文件算哈希。公告图片独立落盘于 `https://zh.yjmc.xyz/uploads/`（`ANNOUNCE_IMG_DIR`）。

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
│   ├── auth.js                      # 认证工厂：口令校验、会话管理、登录限流
│   ├── logger.js                    # 日志：三级类型写入、按天轮转、分层检索、30 天清理
│   ├── package.json                 # 依赖（express/dotenv 等），start=node server.js
│   ├── .env                         # 环境变量（哈希口令/CORS/FRONTEND_URL）
│   ├── products.json                # 普通商品数据（原子写）
│   ├── products_s.json              # 散称商品数据（原子写）
│   ├── products-blacklist.json      # 普通商品导入黑名单（原子写，运行期生成）
│   ├── products_s-blacklist.json    # 散称商品导入黑名单（原子写，运行期生成）
│   ├── barcode-records.json         # 条码生成记录（≤5000 条，原子写）
│   ├── announcement.json            # 公告数据（多公告数组，原子写，运行期生成）
│   ├── stats.json                   # 使用量统计（防抖原子写）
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
7. 路由（认证/统计/日志/公告）→ 商品双 Router → `/libs`（30d 缓存）→ `.html` 注入 `@@VERSION@@`（把页面内占位替换为当前版本，no-store）→ 版本化 js/css 长缓存（`?t=<12位版本哈希>` 命中即 `Cache-Control: public, max-age=31536000, immutable`）→ `express.static(__dirname)` 兜底（`__dirname` 现为 `backend/`，故前端页面与资源不由本服务提供）。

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

**统计/日志**

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|:---:|---|
| GET | `/api/stats` | — | 统计概览（**不回传** visitors.ids） |
| POST | `/api/stats/barcode` | — | 条码生成上报（进缓冲，2s 防抖写 records 文件） |
| POST | `/api/stats/pageview` | — | 页面访问上报 |
| POST | `/api/stats/visitor` | — | 访客上报（Set 去重） |
| GET | `/api/stats/barcode-records` | ✓ | 记录分页，`?type=standard\|weight\|time\|zcode` |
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
| POST | `/{store}/import` | ✓ | `{data, mode: full\|incremental}`（full=替换、incremental=合并） |
| GET/POST | `/{store}/blacklist`、`DELETE /:key` | ✓ | 导入黑名单管理 |
| GET | `/{store}/snapshots`、`/:file/diff`、`POST /:file/restore` | ✓ | 快照列表/差异/恢复（恢复前自动备份） |

### 5.3 数据与写一致性

- 所有业务 JSON 均走 **2 秒防抖 + 写 `.tmp` 后 rename 的异步原子写**：`products*.json`、`products*-blacklist.json`、`stats.json`、`barcode-records.json`、`announcement.json`（代码里每个 store/模块各自持 schedule/do/flush 函数，进程退出前 flush）。
- **同步写仅剩两处**：快照删除用 `fs.unlinkSync`；公告图片落盘用 `fs.writeFileSync`（外部 uploads 目录，启动时 mkdir）。日志用 stream 追加写。
- stats.json 在防抖保存前会先清理 90 天前的 daily/hourly/visitor 数据；barcode-records 独立文件上限 5000 条（历史从 stats.json 一次性迁移）。
- 快照：单条写走节流（默认 300s 内同类型不再重复拍），导入/恢复强制快照；保留最近 `SNAPSHOT_RETENTION` 条。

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

- 数据：`announcement.json` 多公告数组，项含 `{id, enabled, mode:'modal'|'banner', title(≤40字), content(≤2000字), images(≤6), order, createdAt, updatedAt}`。
- 公开接口只回 enabled 项；SSE/轮询无（前端靠 `checkAnnouncement` + storage 跨标签同步已读）。
- 图片：base64 解码后 `fs.writeFileSync` 落 `ANNOUNCE_IMG_DIR/uploads`，返回 `ANNOUNCE_IMG_PUBLIC_URL/<file>`；文件名随机防遍历；非图片/超 5MB 拒绝。
- 部署注意：若服务跑在容器内，`ANNOUNCE_IMG_DIR` 必须绑定宿主机目录（否则写入容器层、对外域名 404）。

---

## 6. 数据存储与文件格式

```
products.json / products_s.json      [{barcode, code, name}, ...]  ← 内存同构数组 + 索引
products*-blacklist.json             [{key(条码或编码), note, time, operator}, ...]
barcode-records.json                 [{time, barcode, name, type}, ...]  ≤5000
announcement.json                    [公告对象, ...]（见 5.7）
stats.json { startTime, lastActiveTime,
             totalRequests, apiRequests, barcodeQueries, barcodeGenerated,
             pageViews{}, apiEndpoints{}, httpMethods{}, dataOps{},
             dailyStats{日期:{...}}, hourlyStats[24], errors{client,server},
             visitors{ ids[], total, today, daily{日期:{visitors[]}} } }
snapshots/ {store}-snapshot-YYYYMMDD-HHMMSS.json   完整商品数组
logs/      {access|action|error}-YYYY-MM-DD.log
```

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
  → server：内存缓冲 → 2s 防抖写 barcode-records.json
```

**8.3 数据管理写操作（防丢数据）**

```
新增/更新/删除/导入/恢复
  → requireAdmin（token 滑动续期 / 口令）
  → throttledSnapshot 或强制 snapshot（写 snapshots/*.json）
  → 改内存 → scheduleSaveStore（2s 防抖 tmp→rename 写 products*.json）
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
| 原子写 | `.tmp` + rename 防写入中断损坏 |
| 上传 | base64 白名单扩展名 + ≤5MB + 随机文件名 |
| CORS | 白名单比对（hostname），显式 Allow-Headers |
| 请求体 | 50MB 上限 |
| 公告图片渲染 | 前端仅放行 http(s) 外链或 `/uploads/` 开头 |

---

## 10. 已知限制与改进项

以下为代码现状中值得维护者留意的事项（不含主观偏好）：

1. **`WATCHED_FILES` 未覆盖 zcode.js / zcode-lib.js / api-debug.* / libs/***：改动这些文件不触发“发现新版本”推送（zcode.html 只在 html 被改时推送）。建议把页面脚本纳入哈希（历史做法是把 html 纳入 watch，脚本同此办理），或整体改为对目录扫描。
2. **`GET /{store}/export` 与 `POST /{store}/reload` 无鉴权**：前者可下载全量商品数据，后者可触发重读文件（DoS 风险低但建议加 requireAdmin 或低频限流）。
3. **`express.static(__dirname)` 兜底暴露后端文件**：`__dirname` 现为 `backend/`，故 `/products.json`、`/stats.json`、`/logs/*.log`、`/node_modules` 等可直接访问（`.env` 因 dotfile 规则不可下载）。仅 `/snapshots` 被拦截。若服务直接暴露公网，建议改为白名单静态目录或对 `.json/.log` 追加拦截。
4. **登录实现重复**：app.js / zcode.js / stats.js / data-management.js 各自实现登录弹窗与 token 存取，建议下沉到 common.js 统一。
5. **stats.json 仍持久化全量 `visitors.ids` 与按日 visitors 数组**：虽 API 已不回传 ids，体积仍随用户增长；建议改为计数 + 低频抽样或按日 Set 落地即淘汰。
6. **`ADMIN_PASSWORD` 默认兜底生效**：`|| '030209'` 写法导致即使 env 显式置空，明文兜底仍启用；建议默认改空字符串并依赖哈希。
7. **公告图片同步写** `fs.writeFileSync`：单张 ≤5MB 同步写会短暂阻塞事件循环；可改异步写 + 上传限速。
8. **版本号仍有残留不一致**：前端各页（tm 页眉、weight/time 页脚）已统一为 **V5.8**；但 `backend/package.json` 的 `version` 仍为 1.0.0、`main` 指向浏览器脚本 api-debug.js（已随前端移入 `frontend/`），建议一并对齐。
9. **server.js 首行残留大量 BOM 字符**（无文件头注释），建议清理并补充模块说明。
10. **api-debug 页硬编码 API 地址**（输入框不生效）且未接版本/公告机制，需在文档或 UI 中说明（本手册已在《使用手册》注明）。

---

*本文档应与《使用手册.md》、代码保持同步；业务功能与操作细节以《使用手册.md》为准。*
