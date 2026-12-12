# 盒马商品条码生成器 Plus —— 架构文档

> 同步代码现状：以 `/api/version` 返回的文件哈希为准（插件：三合一 V6.00 / 增强版 1.10.46）　|　最后同步：2026-12-13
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
│   ├── data-management.html/.js/.css# 数据管理后台（含公告管理、黑名单、功能开关、本机授权、劳动能力修改记录、班组状态修改记录）
│   ├── stats.html / stats.js / stats.css   # 使用量看板
│   ├── labour.html / labour.js / labour.css # 劳动能力查询/修改（管理员；顶部「劳动能力 / 班组状态」双页签）
│   ├── staff.html / staff.js / staff.css    # 班组工作状态 / 非生产状态（可单访，也被 labour.html iframe 内嵌；需本机授权）
│   ├── batch.html / batch.js / batch.css    # 批次单状态监控（统计条 / 拣货效率 / 超时告警 / 容器号条码 / 历史批次补全；需本机授权）
│   ├── api-debug.html / api-debug.js / api-debug.css  # API 调试（不加载 common.js）
│   ├── index.html                   # 占位页：meta refresh + location.replace → tm.html
│   ├── style.css                    # 首页及各生成页共用样式
│   ├── userscript/                  # 油猴脚本（批次单增强独立版）
│   │   └── production-workbench-batch-enhance.user.js
│   └── libs/                        # 静态第三方
│       ├── JsBarcode.all.min.js     # 条码绘制
│       ├── qrcode.js                # 二维码 SVG
│       ├── xlsx.full.min.js         # 仅 data-management 页使用
│       └── zxing.min.js             # 扫码
│
├── backend/                         # Node 服务端（静态兜底根 = 本目录）
│   ├── server.js                    # 后端主服务（Express，约 5100 行；含拣货效率代理）
│   ├── db.js                        # SQLite 持久化层：建库建表、meta 读写、首次 JSON 导入
│   ├── history-db.js                # 批次历史独立库（history.db）：归档 upsert / 归档日筛选 / 清理
│   ├── hema-ums.js                  # 盒马 UMS 商品查询客户端：cookie 缓存 + 失效刷新重试
│   ├── hema-labour.js               # 盒马劳动能力客户端：人员查询 / 能力配置 / 保存
│   ├── hema-batch.js                # 盒马批次单状态监控客户端（production-board，只读）+ 历史归档 / 补全队列
│   ├── hema-staff.js                # 盒马班组工作状态 / 非生产状态（data-fucker 看板）
│   ├── hema-storehouse.js           # 仓内作业单据查询（后备任务，shop-portal）
│   ├── pinyin.js                    # 汉字拼音库（姓名首字母 / 全拼 / 多音字匹配）
│   ├── data.db                      # SQLite 数据库（商品/黑名单/条码记录/公告/授权/反馈/班组），WAL 模式
│   ├── history.db                   # 批次历史独立 SQLite 库（保留 HISTORY_KEEP_DAYS 天）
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
├── userscript/                      # 油猴脚本
│   ├── 选中文本生成条码For Hema(拖拽跟随) CODE-128.js   # 三合一：条码 + 拣货效率同步 + 批次单增强
│   └── arrival-notice-capture.user.js                   # 商品信息捕获器（拦截 queryArrivalNoticeDetailNew.json）
├── README.md                        # 项目说明
├── ARCHITECTURE.md                  # 本文档
├── CHANGELOG.md                     # 按日期记录的变更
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
| data-management.html | data-management.js | products / products-s | **必须** | 纵向 section：列表/导入/黑名单/公告/导出/快照/功能开关/授权管理/UMS 补录记录/劳动能力修改记录/班组状态修改记录 |
| stats.html | stats.js | /api/stats 等 | 看板公开，记录/日志/折扣码入口需登录 | 60s 自动刷新 |
| labour.html | labour.js | /api/labour/* | **需本机授权**（无需管理员登录） | 按姓名查询人员、勾选/保存劳动能力；顶部「劳动能力 / 班组状态」双页签，班组状态用 iframe 内嵌 `staff.html` |
| staff.html | staff.js | /api/staff/* | **需本机授权** | 班组工作状态（小休 / 工作中切换）+ 非生产状态；可单访问，也被 labour.html 内嵌 |
| batch.html | batch.js | /api/batch/* | **需本机授权** | 批次单监控、拣货统计条、拣货超时告警、容器号条码、历史批次 + 补全弹窗 |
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
2. **CORS**：按 `ALLOWED_ORIGINS`（hostname 级比对）白名单回写头；允许 `Content-Type, X-Admin-Password, X-Admin-Token, X-Device-Id`；任意 OPTIONS 直接 204。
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
| GET | `/api/features` | — | 功能开关状态 `{stockQuery, replenishQuery, moveQuery, flowQuery, backupQuery, flowMoveJump, labourQuery, staffQuery, staffIndicators, staffResources}`（meta 持久化，默认开启） |
| PUT | `/api/features` | ✓ | 保存功能开关（同上键名）；关闭后对应查询接口返回 403 `feature-disabled`（`backupQuery` 拦截 `/api/storehouse/backup`，`flowMoveJump` 只影响前端流水「同档口移库」是否可点） |
| POST | `/api/device-auth/claim` | — | 申请/获取本机四位识别码 `{deviceId}`（重复调用返回同一个码） |
| GET | `/api/device-auth/status` | — | 查询本机授权状态 `?deviceId=`（首页每 3 秒轮询） |
| GET | `/api/device-auth/list` | ✓ | 授权列表（识别码 / 状态 / 备注 / 申请时间 / IP） |
| POST | `/api/device-auth/authorize` | ✓ | 授权 / 取消授权 / 保存备注 `{code, remark, authorized}` |

**统计/日志**

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|:---:|---|
| GET | `/api/stats` | — | 统计概览（**不回传** visitors.ids） |
| POST | `/api/stats/barcode` | — | 条码生成上报（写 SQLite `barcode_records`，同步落库） |
| POST | `/api/stats/pageview` | — | 页面访问上报 |
| POST | `/api/stats/visitor` | — | 访客上报（Set 去重） |
| GET | `/api/stats/barcode-records` | ✓ | 记录分页，`?type=standard\|weight\|time\|zcode` |
| GET | `/api/stats/query-records` | ✓ | 四类查询明细分页，`?type=stock\|replenish\|move\|flow&page=&pageSize=&keyword=`（含 `device_code` / `device_remark`） |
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
| POST | `/api/products/ums-fetch` | — | **仅普通商品**：本地查不到时从盒马 UMS 拉取并入库 `{input}`（公开，输入须纯数字，IP 限流 1 次/3 秒，见 §5.8） |
| GET | `/api/products/ums-search` | — | 盒马 UMS 文本/条码检索，返回候选列表 `{items}`（公开，仅读不写库，IP 限流 1 次/3 秒，见 §5.8） |
| GET | `/api/products/ums-records` | ✓ | UMS 补录记录（分页 + 关键词，见 §5.8） |
| POST | `/{store}/import` | ✓ | `{data, mode: full\|incremental}`（full=替换、incremental=合并） |
| GET/POST | `/{store}/blacklist`、`DELETE /:key` | ✓ | 导入黑名单管理 |
| GET | `/{store}/snapshots`、`/:file/diff`、`POST /:file/restore` | ✓ | 快照列表/差异/恢复（恢复前自动备份） |

**盒马劳动能力（需本机授权或管理员会话，见 §5.9）**

| 方法 | 路径 | 限流桶 | 说明 |
|---|---|---|:---:|
| GET | `/api/labour/query` | `labour-query` | `?name=&pageNo=&pageSize=`，按姓名模糊查询人员及能力 |
| GET | `/api/labour/groups` | — | 分组列表（姓名组 / 能力组 / 快速切换规则，首次启动自动初始化默认能力组与切换规则） |
| POST | `/api/labour/groups` | — | 新增分组 `{type:name\|cap\|switch, name, data}` |
| PUT | `/api/labour/groups/:id` | — | 修改分组 `{name, data}`（类型不可改；`data` 可含等级能力 `levels`） |
| POST | `/api/labour/groups/reorder` | — | 分组排序 `{type:'switch', ids:[...]}`，事务内按数组顺序重写 `sort`（快速切换选项上移/下移） |
| DELETE | `/api/labour/groups/:id` | — | 删除分组 |
| POST | `/api/labour/group-query` | `labour-group` | `{names:[...]}` 姓名组批量查询（最多 30 人，串行 + 3 分钟姓名缓存） |
| GET | `/api/labour/configs` | —（不限流） | 一级能力配置（**当天缓存**：每天首次请求时获取，`?refresh=1` 强制刷新） |
| POST | `/api/labour/sub-capacities` | —（不限流） | `{codes:[...]}` 批量查询子能力（**当天缓存**） |
| POST | `/api/labour/capacity/:laborId` | `labour-save`（3s） | `{capacities:[...]}` 保存某人能力 |
| POST | `/api/labour/capacity-batch` | `labour-save-batch`（600ms） | `{items:[{laborId,capacities}]}` 批量保存（≤30 人，串行 + 每人随机 800–1600ms 间隔；姓名组快速切换使用） |
| GET | `/api/labour/level-configs` | —（不限流） | 等级能力配置（如「边拣边播组包上限」+ `valueList`，**当天缓存**，`?refresh=1` 强制刷新） |
| POST | `/api/labour/level-capacity/:laborId` | `labour-level-save`（3s）/ `?batch=1` → `labour-level-save-batch`（600ms） | `{levelCapacities:[{code,value:{name,value}}]}` 保存等级能力，服务端按配置补齐 `name` |
| GET | `/api/labour/logs` | ✓（管理员） | 劳动能力修改记录分页，`?page=&pageSize=&keyword=&laborId=`，含能力增删与等级变更明细 |
| GET | `/api/labour/fuzzy-users` | `requireLabourAccess`（**不限流**） | 姓名模糊搜索，转发 UMS `queryByFuzzyText`（服务端按关键词缓存 3 分钟），见 §5.9 |

**扫码失败反馈**

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|:---:|---|
| POST | `/api/barcode-feedback` | — | 生成页「无法扫码」提交 `{input,barcode,productCode,productName,deptName,note,reason}`（公开，同 IP 3 秒 1 次；同 `input+barcode` 且待处理时合并累加 `dup_count`），见 §5.14 |
| GET | `/api/barcode-feedback` | ✓ | 反馈分页列表 `?status=new\|fixed\|ignored&keyword=&page=&pageSize=` |
| POST | `/api/barcode-feedback/:id` | ✓ | 处理 `{action:refetch\|fix\|ignore\|pending\|update,…}`（`refetch` 走 UMS 回填并置 `fixed`） |
| DELETE | `/api/barcode-feedback/:id` | ✓ | 删除 |

**批次 / 班组 / 后备（明细见各专章）**

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/batch/orders`、`/api/batch/orders/:batchOrderNo` | 实时批次列表 / 批次拣货明细（§5.10） |
| GET | `/api/batch/pick-status`、`/api/batch/poll/status`、`POST /api/batch/poll/resume` | 拣货统计条数据 / 后台轮询状态与续跑 |
| GET | `/api/batch/task-stat`、`/api/batch/search-item`、`/api/batch/by-item`、`/api/batch/by-sku` | 任务统计 / 商品名搜索 / 按商品或 SKU 反查批次（§5.10） |
| GET | `/api/batch/history`、`/api/batch/history/backfill`、`/api/batch/history/backfill/rows`；`POST /api/batch/history/backfill` | 历史批次归档 / 补全队列（§5.10） |
| GET | `/api/batch/efficiency`、`/api/batch/efficiency/progress`；`POST /api/batch/efficiency/fetch` | 拣货效率代理（§5.11） |
| GET | `/api/staff/indicators`、`/api/staff/non-production`、`/api/staff/fuzzy-users`、`/api/staff/status/:id`、`/api/staff/history`；`POST /api/staff/state` | 班组工作状态 / 非生产状态 / 单人状态与记录（§5.13） |
| GET | `/api/staff/logs` | ✓（管理员） | 班组状态修改记录分页（§5.13） |
| GET | `/api/storehouse/status`、`/api/storehouse/:kind` | 仓内作业单据（后备任务）查询，`kind=backup`（§5.15） |

### 5.3 数据与写一致性

- **持久化层**：`db.js` 打开 `backend/data.db`（可用 `DB_FILE` 换库，便于测试隔离），启动即 `journal_mode=WAL` + `synchronous=NORMAL` 并幂等建表；导出 `db / getMeta / setMeta`。
- **表结构**（十三张业务表 + 一张 meta；`batch_history` 已迁至独立库 `history.db`，见 §6）：

  | 表 | 主键 | 说明 |
  |---|---|---|
  | `products` | 自增 `id` | 商品，含 `store` 区分普通/散称；**条码不唯一**，以 `id` 升序维持原始行序与重复行语义；`deptName`（部门名称，可空）由用户在数据管理页维护，UMS/库存接口均不提供 |
  | `blacklist` | 自增 `id` | 导入黑名单，按 `id` 维持加入顺序 |
  | `barcode_records` | 自增 `id` | 条码生成记录，`id` 越大越新，读取 `ORDER BY id DESC`，上限 5000 |
  | `announcements` | `id` 文本 | 公告，`images` 以 JSON 字符串存储，`order_index` 排序 |
  | `ums_records` | 自增 `id` | 盒马 UMS 补录记录（`status` = success/failed），仅追加不清理，见 §5.8 |
  | `query_logs` | 自增 `id` | 库存/补货/移库/流水查询明细（`type` = stock/replenish/move/flow，含 `device_code` / `device_remark`），每 50 次写入后裁剪到最近 5000 条；重置对应统计项时按类型清空 |
  | `device_auth` | `device_id` | 本机授权（`code` 唯一四位识别码、`remark`、`status` 0/1、`ip`、申请/授权时间），见 §5.8 |
  | `labour_groups` | 自增 `id` | 劳动能力分组（`type` = name/cap/switch，`data` 为 JSON：姓名组 `{names,members}`、能力组 `{codes,subs,levels}`、快速切换 `{on,off,onSubs,offSubs,levels}`；`sort` 控制快速切换选项顺序），见 §5.9 |
  | `labour_logs` | 自增 `id` | 劳动能力修改记录（`before_count/after_count`、`added/removed/added_subs/removed_subs`、`level_changes` 均存 JSON，含 `operator` / `ip` / `batch_id`），上限 5000，见 §5.9 |
  | `staff_logs` | 自增 `id` | 班组状态修改记录（`from_status/from_text` → `to_status/to_text`，含 `operator` / `ip`），上限 5000，见 §5.13 |
  | `staff_snapshot` / `staff_status_event` | `user_id` / 自增 `id` | 班组人员最新状态快照（三源合并结果）与状态变更事件（保留 60 天），由 `hema-staff.js` 建表，见 §5.13 |
  | `barcode_feedback` | 自增 `id` | 扫码失败反馈（`status` = new/fixed/ignored、`reason`、`dup_count` 合并计数、`resolution` / `resolved_at`），见 §5.14 |
  | `meta` | `k` | 键值：各 store 的 `lastUpdated`、`barcodeRecords:total` 等 |

- **写路径**：所有业务写操作直接调用 better-sqlite3 预编译语句**同步落库**（`db.transaction()` 包裹批量或全量替换），**不再有防抖写文件**；改内存索引与写库在同一段同步代码内完成，因此响应返回时数据已持久化。
- **读路径**：**仍走内存索引**（`barcodeIndex / codeIndex / suffixIndex / normCache`），SQLite 只负责持久化与首次导入，查询性能不受影响。
- **首次导入与回滚**：各 store 的 `load()` 会先检查库内该 `store` 是否为空，为空且对应 JSON 存在时导入（`products.json` / `products_s.json` / `products*-blacklist.json` / `barcode-records.json` / `announcement.json`），并写入 `meta[<store>:lastUpdated]`（取 JSON 的 mtime）。导入后 JSON 文件**保留为回滚备份**，不再被写入。
- **字段迁移**：`products.deptName` 为后加字段，`db.js` 启动时用 `PRAGMA table_info(products)` 探测、缺列则 `ALTER TABLE products ADD COLUMN deptName TEXT NOT NULL DEFAULT ''`（老库自动补齐，幂等）。写入规则：新增/编辑按表单值；**增量合并仅在导入行带非空 `deptName` 时覆盖**（避免导入清空手工维护值）；全量替换与快照恢复按数据整体覆盖。
- **仍为 JSON 的文件**：`stats.json`（2s 防抖 + `.tmp` rename 原子写，保存前清理 90 天前的 daily/hourly/visitor 数据）、`snapshots/*.json`（异步写）。
- **同步写仅剩两处**：快照删除用 `fs.unlinkSync`；公告图片落盘用 `fs.writeFileSync`（外部 uploads 目录，启动时 mkdir）。日志用 stream 追加写。
- 快照仍为 JSON 文件：单条写走节流（默认 300s 内同类型不再重复拍），导入/恢复强制快照；保留最近 `SNAPSHOT_RETENTION` 条。

### 5.4 版本检测与推送

- `WATCHED_FILES` 共 27 项：common.js、scanner.js、app.js、style.css、重量/时间/管理/统计/劳动能力/班组相关 js/css、11 个 html（**不含** libs/*、zcode.js、zcode-lib.js、api-debug.*，见 §10）。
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
- **IP 限流**：上述接口各自限流（`umsRateLimited` 按 `接口:IP` 分桶，`umsRateMap` 记录时间戳，>5000 条时清理过期项），同一 IP 对**每个接口**每 3 秒最多 1 次（`UMS_RATE_WINDOW_MS`，移库/库存/补货/流水/UMS 补录一致），超出返回 `429 {message}`。分桶可避免「先 ums-search 再 ums-fetch」的正常补录流程被互相挤掉。
- **流程**：先查本地 → 命中直接返回（`saved:false`，不打外部接口）→ 未命中则调 UMS → 拿到 `{barcode, code, name, deptName}`（条码缺失时回查补全）→ 节流快照 + 写入 SQLite → 再查本地返回统一结构 `{success, found, saved, product, relatedBarcodes, type}`（与 `/query` 同构，前端可直接复用渲染逻辑）。
- **cookie**：`UMS_COOKIE_URL` 返回 `{cookie:"..."}`；**必须原样（URL 编码形式）放入 Cookie 头，不能 `decodeURIComponent`**，否则 UMS 返回登录页 HTML。cookie 内存缓存，请求失败或返回非 JSON 时判定失效，清缓存并强制刷新重试一次。
- **上游**：`UMS_ITEM_URL`（默认 `fresh-board.hemaos.com/portalSkuInfo/listSkuInfo`），固定参数 `pageSize=50&searchType=1&sortField=4&deptNo=&desc=true&pageIndex=1`，检索值放在 `UMS_ITEM_PARAM`（默认 `skuName`）里；`setParam()` 会在 URL 已带同名参数时**覆盖**其值（因此可直接把完整示例 URL 配进 `UMS_ITEM_URL`，检索值仍按本次输入生效）。检索值支持条码、编码与**名称文本**，可返回多条（供商品名称下拉选择）。响应结构不固定，`extractSkuList()` 依次尝试 `data.dataList / data.list / data.records / data.rows / data.items / data.data / dataList / list / records / rows / items / info / result.list`；单条字段由 `toSkuItem()` 多候选名兜底——条码 `barcode|barCode|skuBarcode|itemBarcode`、编码 `skuCode|itemCode|code|goodsCode`、名称 `skuName|itemName|name|goodsName`、部门 `deptName|departmentName|deptNm|dept`（只有 `deptNo|deptCode|departmentCode` 时按库存映射表反查）。过滤规则：`requestItems()` 只要求**编码+名称**（新接口不返回条码，`barcode` 可能为空）；若返回了数据但字段全部未识别，错误信息会带上首条的 `keys` 便于排查。**条码补全**：`queryItem()` 在 `barcode` 为空时调用 `fetchBarcode(item.code)`（`UMS_BARCODE_URL`，默认旧接口 `querySearchItemWithCargoOwner.json`）按 skuCode 回查一次条码，仍查不到且输入本身形如条码（8–14 位数字且不等于 skuCode）则直接采用输入值；最终仍无条码时返回 `reason:'barcode'`（商品库要求 `barcode` 非空）。`searchItems()` 返回的候选可无条码，前端用 `barcode || code` 展示并以 `code` 发起补录。
- **已有商品名可能与 UMS 不同**：本地已有该条码时不覆盖（走 `saved:false` 分支），仅在本地缺失时补录。
- **库存查询（首页条码区按钮）**：按钮位于 `tm.html` 条码区的 `.barcode-source-row`（与「用商品编码/条码生成」`.barcode-source-btn` 并排，`#stockQueryBtn`，默认隐藏）；`displayProductInfo()` 命中商品时由 `setProductActionButtons(result)` 显示并按当前商品绑定点击（未命中商品 / 走折扣码编辑器时由 `hideProductActionButtons()` 隐藏；按钮实例常驻，不在 `productInfo` 内动态重建）。点击弹窗（容器 id `__stockModal__`，仅「关闭」按钮 / `Esc` 可关闭，点击遮罩不关闭），调用 `GET /api/products/ums-stock?input=<优先商品编码，其次条码>`。后端 `hema-ums.queryStock(input, deptName)` 请求 `UMS_STOCK_URL`（默认 `fresh-board.hemaos.com/stockoutOrder/findCurrentStocks`），参数 `skuCode`（`UMS_STOCK_PARAM`）、`warehouseCode`（`UMS_STOCK_WAREHOUSE`，默认 20005）、`deptNo`（见下）；`withParam()` 对 URL 中已存在的同名参数不重复追加（允许直接粘贴完整示例 URL）。
- **deptNo 由商品部门映射**：`resolveStockDeptNo(deptName)` 三级取值——① `UMS_STOCK_DEPT` 非空则**强制**用它；② 命中 `STOCK_DEPT_MAP`；③ 兜底「其他部门」`540104`。`deptName` 由路由用 `productsStore.query(input)` 查本地库取得（商品库「部门」字段，可空）。映射表：蔬菜部 107、标准品部 114、中餐部 024、肉类禽蛋部 110、水果部 108、其他部门 540104、餐饮联营商部 025、海鲜水产部 111、日配部 112、海鲜岛 113、烘焙部 102、卡部 031、行政部 198、物流部 199。**实测（2026-10-17）：deptNo 必须与商品实际所属部门一致，否则接口返回 0 条**——同一 sku 用 107 返回 3 条可售 / 1 条不可售，用 108、113、540104 或不传 deptNo 均为空。
- **库存 cookie**：`getStockCookie()` 三级取值——① `UMS_STOCK_COOKIE` 明文（优先，不缓存不刷新）；② `UMS_STOCK_COOKIE_URL`（内存缓存 `cachedStockCookie`，失败清缓存重取）；③ 两者都未配置时回退商品接口的共用 cookie（当前线上走这一级）。历史上 `UMS_COOKIE_URL` 返回的是 `ums.hemaos.com` 自己的会话（`JSESSIONID` / `tmp_ums0`），请求 fresh-board 一律 `401`（两套系统登录态不同，且仅加 `WDK_HM_SESSION=true;` 前缀无效——缺的是 `WDKSESSID`）；2026-10-17 该接口改为返回含 `WDKSESSID` / `WDK_UA` / `WDK_SECRET` 的 cookie 后，**同一份 cookie 对 fresh-board 与 `ums.hemaos.com` 均返回 200**，故默认无需再单独配置库存 cookie，① ② 仅作覆盖/兜底。`302` 跳 portal 或 `401/403` 一律返回 `reason:'auth'`，前端提示「库存接口未登录（登录态缺失或已过期）」。
- **库存响应结构**：`{requestTime, success, message, errMsg, errCode, data:{version, merchantCode, shopCode, skuCode, departmentCode, isSaleList[], noSaleList[]}, ...}`；库位行为 `{locType, locCode, realStockQty, allocateStockQty, realAvailableStock}`，`isSaleList` 含 `locType:'汇总'` 的合计行（接口置于数组首位，前端 `stockTable()` 渲染时挪到该表最后一行）。前端 `renderStockResult()` 按此渲染「可售库位 / 不可售库位」两张表（列：库位类型 / 库位 / 实物库存 / 占用 / 可用库存，内容居中）+ 门店/部门一行（字段统一经 `escapeHtml`），两表皆空时提示「该商品暂无库存数据」；不再做通用解包。
- 限流分桶 `stock`（同一 IP 每 3 秒 1 次）；只读、不写商品库、不记 `ums_records`，但每次查询会写入 `query_logs`（时间/商品/部门/结果/IP/识别码/备注）；`zcode.html` 不提供该按钮。
- **补货查询（条码区独立按钮）**：条码区的「补货查询」按钮与库存/移库/流水并列，各自打开独立弹窗；`openReplenishQueryModal()` 通过公共弹窗骨架 `openProductQueryModal()` 渲染 `.replenish-embed`（商品信息 + 筛选区 + 默认 `display:none` 的 `.replenish-result`），由 `initReplenishQuery(root, product)` 绑定「查询」，**点击查询后才展开结果**。调用 `GET /api/products/ums-replenish?input=&from=&to=&status=&pageSize=&pageIndex=`，**`from` / `to` / `status` 均为可选**：缺省 `from=to=今天`（北京时间），缺省状态为 `100,300,900`（前端默认勾选 `11,100,300,900`）；`status` 为逗号分隔的数字串，`11`=已下发（任务状态），其余为操作状态，非法值忽略。后端先查本地库取 `code` 作为 `skuCode`（未命中则直接用输入值），再调 `hema-ums.queryReplenish()`。
- **补货上游**：`UMS_REPLENISH_URL`（默认 `shop.hemaos.com/replenish/listPageOfPost`），**POST JSON**，body `{pageSize, pageIndex, demandTimeFrom, demandTimeTo, statusList, umsTaskDetailStatusList, skuCode}`；请求头需 `Cookie`、`Origin` / `Referer`（`UMS_REPLENISH_ORIGIN`，默认 `https://portalpro.hemaos.com`），以及 `xsrf-token`——**其值取自 Cookie 中的 `X-XSRF-TOKEN`**（后端 `cookieValue()` 解析，缺失则不发送）。`pageSize` 限制 1–200（默认 50）。返回 `{success, data:{dataList, totalCount}}`，路由只回传白名单字段：`skuCode / skuName / skuBarcode / deptName / demandTime / drawTime / demandStatus / taskStatus / umsTaskDetailStatus / type / planQuantity / actualQuantity / fromCabinetCode / toCabinetCode / drawOperatorName / finishTime / outOfStock / umsClosedReason`。**实测（2026-10-17）：真正生效的筛选字段是 `umsTaskDetailStatusList`**——`statusList` 传任意值都不影响结果，故两字段同时传同一组状态。操作状态码：`100` 创建 / `300` 下架完成 / `900` 上架完成 / `999` 关闭。任务状态另走 `taskStatus` 字段：`1` 已创建 / **`11` 已下发** / `20` 执行中 / `30` 已完成 / `31` 已忽略 / `32` 超时关闭 / `33` 已关闭 / `34` 已取消（已下发记录的操作状态为空）。两者是不同维度且为 AND 关系，因此 `queryReplenish()` 在同时勾选时**分两次请求再合并去重**（按 `taskId`/`optOrderNo` 去重，按 `demandTime` 倒序）。`skuCode` 可为空（空则查全店当日约 1700+ 条），路由不做该校验。
- 前端 `replenishFiltersHtml()` 生成筛选区（开始/结束日期 `input[type=date]`、五个状态复选、查询按钮），`initReplenishQuery(root, product)` 绑定查询逻辑；筛选区默认当天 + `11,100,300,900`（已下发 / 创建 / 下架完成 / 上架完成），校验「开始日期不得晚于结束日期」「至少勾选一个状态」，**点击查询后才把结果区从 `display:none` 展开**。结果以**卡片**展示（`replenishCards()`）：首行为三栏 **补出库位 / 数量 / 补入库位**（`taskStatus === '已下发'` 时数量取 `planQuantity`、标签显示「应补数量」，其余状态取 `actualQuantity`、标签「数量」；统一由 `replenishQty()` 去掉无意义的 `.0`，如 `22.0` → `22`，数值居中放大）；下方依次为操作人、任务领取时间（`drawTime`）/ 任务结束时间（`finishTime`）、任务状态 / 明细状态。**默认只显示第一张**，其余通过 `.rp-toggle` 按钮切换 `.replenish-result.rp-expanded` 展开/收起。
- 限流分桶 `replenish`（同一 IP 每 3 秒 1 次）；只读、不写商品库、不记 `ums_records`，但每次查询会写入 `query_logs`（时间/商品/状态条件/结果/IP/识别码/备注）。
- **移库查询（条码区独立按钮）**：`openMoveQueryModal()` 通过公共弹窗骨架渲染 `.move-embed`（操作日期筛选 + 默认 `display:none` 的 `.move-result`），**默认最近 3 天（含今天），且两个日期联动保持 3 天区间**（改开始 → 结束 = 开始 + 2；改结束 → 开始 = 结束 - 2）；`initMoveQuery()` 在点击「查询」后才展开结果。调用 `GET /api/products/ums-move-records?input=&from=&to=&fromLoc=&toLoc=&pageNo=&pageSize=`；`fromLoc` / `toLoc` 为可选的移出/移入库位，后端分别映射到上游原生参数 `fromStorageLocationCode` / `toStorageLocationCode`（实测有效：`skuCode=146736035`、`2026-10-15~2026-10-19` 时无筛选 4 条，`fromStorageLocationCode=AB05003` 3 条、`toStorageLocationCode=DA11111` 1 条）；后端默认同样取最近 3 天（仅传 `to` 时 `from = to - 2`），先用本地库把条码转成商品编码（上游只接受 `skuCode`，传条码返回空数组），再调 `hema-ums.queryMoveRecords()`。上游 `UMS_MOVE_URL`（默认 `soc.hemaos.com/sameDeptMoveRecord/list`）为 **GET**，复用共享 cookie，并把 Cookie 中的 `X-XSRF-TOKEN` 同步到 `xsrf-token` 头；日期按操作时间筛选（含首尾）。返回 `{code:"200", message, success:true, data:[...]}`，**data 是数组、没有 total**，只能用「返回条数 === pageSize」判断是否还有下一页。白名单字段：`recordCode / deptName / barCode / skuCode / skuName / inventoryUnit / fromStorageLocationCode / toStorageLocationCode / toStorageLocationType / quantity / operatorName / operateTime / moveInFunctionArea / removeFunctionArea`。前端以**列表（表格）**展示：列为 **移出库位 / 移入库位 / 数量 / 操作人 / 操作时间**，库位下方用灰色小字标注对应功能区（`moveTable()`）；窄屏可横向滚动（`.move-table` 最小宽度 460px）。限流分桶 `move`；开关 `feature:move_query`（`/api/features` 的 `moveQuery`），每次查询写入 `query_logs`（`type=move`，含识别码/备注）。
- **流水查询（条码区独立按钮）**：`openFlowQueryModal()` 通过公共弹窗骨架渲染 `.flow-embed`（操作日期默认今天 + 可选库位输入 + 三类枚举筛选 + 查询按钮），点击「查询」后才展开结果，调用 `GET /api/products/ums-flow-records?input=&from=&to=&cabinet=&actionType=&orderType=&planOrderType=&pageNo=&pageSize=`；后端用本地库把条码转成商品编码、并按商品部门映射 `deptCodes`，再调 `hema-ums.queryFlowRecords()`。上游为 **rest-hm WDK 异步接口**（`UMS_FLOW_URL`，默认 `rest-hm.hemaos.com/bundle/http.json`）：① `method=asynRun&paramTypes=com.wdk.olap.dsl.api.RequestParam&params=<JSON>` 提交查询，返回 `taskId` 缓存键字符串；② `method=getAsynResult&paramTypes=java.lang.String&params={"taskId":"..."}` 轮询（最多 8 次、间隔 600ms），结果位于 `result.resultMap.sqlScript.result = {queryResult[], totalCount, fieldList}`。`params` 内固定带上 `nodeKey=GPILogDetailWithoutGroupBy.query`、`warehouseCode`（`UMS_STOCK_WAREHOUSE`）、`merchantCode`、`warehouseId` / `warehouseName` / `userId`（对应 `UMS_FLOW_*` 环境变量）；`cabinetCode` 可空（空=全部库位）。筛选参数（实测）：**业务活动类型 → `inventoryBizType`**（0=全部，11=销售出库，9=移库，…）、**操作单类型 → `orderType`**（数字码，1=收货装箱单、4=拣货单明细、11=移库单…）、**需求单类型 → `planOrderType`**（字符串码，如 `STALL`=同档口移库、`COMMON`=一般补货）。三类枚举前端静态维护（`FLOW_ACTION_OPTIONS` / `FLOW_ORDER_TYPE_OPTIONS` / `FLOW_PLAN_TYPE_OPTIONS`）。前端以列表展示：**时间 / 库位 / 变动 / 结存 / 操作 / 单据类型 / 来源单号**（正数绿色、负数红色），窄屏横向滚动（`.flow-table` 最小宽度 620px）；`total` 超过当前页时提示「显示前 N 条」。限流分桶 `flow`；开关 `feature:flow_query`（`/api/features` 的 `flowQuery`），每次查询写入 `query_logs`（`type=flow`，含识别码/备注）。
- **查询弹窗通用行为**：`openProductQueryModal()` 为四个查询弹窗的公共骨架，**不再响应遮罩点击**（仅「关闭」按钮 / `Esc` 关闭）。查询结果按「商品 + 查询类型」缓存在 `queryCache`（每类只保存**最近一次查询成功的商品** `{key, ...}`，仅内存、刷新页面清空）：打开弹窗时先 `cacheClearIfOther(kind, key)`——不是同一商品就立即作废旧缓存，因此 A → B → A 会重新请求；同一商品关闭后再打开命中缓存，直接渲染、**不自动请求**，并通过 `addQueryRefreshButton()` 在 `.modal-footer` 插入共用「刷新」按钮（`.query-refresh-btn`，点击后置为「刷新中…」+ `.query-loading-mask` 遮罩，重新请求并 `cacheSet()` 覆盖）。四个弹窗共用该逻辑：库存走 `loadStock()`，补货 / 移库 / 流水复用各自抽出的 `runQuery()`（弹窗内「查询」按钮也绑定同一函数，可按当前筛选条件手动查询）。
- **本机授权（补货 / 移库 / 流水查询）**：三个查询默认隐藏。首页启动时用 localStorage 的 `__DEVICE_ID__`（随机 UUID）调用 `POST /api/device-auth/claim`，后端在 `device_auth` 表中分配唯一四位识别码（1000–9999，`code` 唯一）。未授权时首页不再显示授权按钮，改为**连续点击页头 5 次**（1 秒内连续点击，忽略导航/输入控件）打开「更多功能」弹窗，弹窗展示识别码并每 3 秒调用 `GET /api/device-auth/status` 轮询；管理员在数据管理页「授权管理」按识别码授权并填写备注（`POST /api/device-auth/authorize`，鉴权）。授权后 `setProductActionButtons()` 才显示三个按钮，页头「By YJC（前后端分离版）」后显示「已授权」；库存查询不受本机授权限制。授权按浏览器区分，清除浏览器数据视为新设备。
- **补录记录**：每次「获取成功」与「获取失败」都写入 `ums_records` 表（`time / input / status / barcode / code / name / message / ip`）；本地已存在、未请求 UMS 的情况**不记录**。读取接口 `GET /api/products/ums-records`（鉴权，`?page=&pageSize=&keyword=`，关键词对 输入值/条码/编码/名称/说明 做 LIKE 匹配并对 `%` `_` 转义），按 `id DESC` 返回。数据管理页 `data-management.html` 底部「UMS 补录记录」区块展示，登录后自动加载；该区块**仅在「普通商品（products）」数据集下显示**，切换到「散称商品（products-s）」时由 `applyUmsVisibility()` 隐藏并跳过加载（UMS 补录只写入 `products`）。

### 5.9 盒马劳动能力（hema-labour.js）

**用途**：`labour.html` 提供「按姓名查人 → 查看/修改劳动能力」，解决上游 `portalpro.hemaos.com/@labour-manage` 页面不方便按姓名筛选的问题。

- **上游与鉴权**：基址 `UMS_LABOUR_BASE`（默认 `atp-middleware.hemaos.com/portalApi`），Origin/Referer 取 `UMS_LABOUR_ORIGIN`（默认 `portalpro.hemaos.com`）。与 §5.8 共用同一份 UMS cookie（`UMS_COOKIE_URL`），并读取其中的 `X-XSRF-TOKEN` 同步到 `xsrf-token` 头；请求 `redirect:'manual'`，遇 `302/401/403` 或非 JSON 响应即清缓存重试一次（共 2 次尝试），仍失败返回 `reason:'auth'` / `'parse'`。
- **缓存**：cookie 内存缓存（401/403/302 或非 JSON 时清空重取）；**配置类数据每天只获取一次**——`getAllConfigs`、`getAllLevelConfigs` 与子能力（按父能力 code 的 `Map`）都按「本地日期相同」判断缓存有效（`isSameLocalDay()`），跨天后首次请求再拉取上游，`?refresh=1` 可强制刷新；前端另有 `state.subFetched` 去重，避免重复请求。
- **接口契约（实测）**：
  - `POST /laborBasic/queryByCondition`，body `{pageNo,pageSize,nameLike}` → `{success,data:{page:{pageNo,pageSize,totalCount,totalPage},data:[{laborId,name,workNo,locationCode,workStatus,capacities[]}]}}`；`capacities[].subCapacities` 为该人已配置的子能力。
  - `GET /laborCapacity/getAllConfigs` → `{success,data:[{code,name,source,prodType,allowSubCap,groupCode,taskType,remark,canConfig}]}`，实测 99 项、其中 98 项 `canConfig:true`；模块内只保留 `canConfig === true` 的项并输出 `{code,name,allowSubCap}`（`allowSubCap` 兼容 `1 / true`）。
  - `POST /laborCapacity/getSubCapacityByParent`，body 为**父能力 code 数组**（如 `["pick_back"]`）→ `{success,data:{pick_back:[{code,name,extras,isBackAreaInExtras,isStrategyAreaInExtras,umsPartitionId}]}}`。
  - `POST /laborCapacity/saveCapacities/{laborId}`，body 为能力数组；字段需按上游改名：前端 `label→name`、`value→code`、`allowSubCapacity→allowSubCap`（`0/1`），子能力项补 `disabled:false`。返回 `{success, message}`。
  - **等级能力**：`queryByCondition` 额外返回 `levelCapacities[]`（`{code,name,value:{value,name},suggestValue}`，注意此处 `name` 是**已选值**如「2单」而非配置标题）与 `levelCapacitySelectLists[]`（`{code,valueList:[{value,name}]}`）；配置标题需走 `GET /laborCapacity/getAllLevelConfigs`（`[{code,name,valueList}]`，模块内**当天缓存**并按 `value` 去重）。保存走 `POST /laborCapacity/saveLevelCapacities/{laborId}`，body `[{code,name,value:{name,value}}]`，其中 `name` 必须是配置标题（服务端从 `getAllLevelConfigs` 的 `nameMap` 自动补齐）。
- **后端路由**：所有 labour 上游接口（人员查询、能力配置、子能力、能力保存、等级能力配置 / 保存）、`group-query` 与 groups CRUD 均使用 `requireLabourAccess`（管理员会话或已授权设备）；限流按**操作者**分键（优先 `X-Device-Id`，其次 `X-Admin-Token` 哈希，最后 IP），同一门店出口 IP 下多台设备互不影响。查询类（`labour-query` / `labour-group`）默认每 3 秒 1 次；**配置类加载不限流**（`/configs`、`/level-configs`、`/sub-capacities`，均按天缓存，页面初始化会并发预取）；**单人保存**（`labour-save` / `labour-level-save`）3 秒 1 次；**批量保存**逐人请求走独立桶 `labour-save-batch` / `labour-level-save-batch`（`POST /capacity-batch`、`POST /level-capacity/:laborId?batch=1`），窗口 600ms（小于前端 800–1600ms 的逐人节奏），与单人限流互不挤占。保存前对 `capacities` 做白名单规范化（`name/code/source/prodType/allowSubCap/groupCode/taskType/remark/subCapacities[]`），成功后 `logAction(..., 'save_labour_capacities', 'labour', {laborId,count})`。姓名组查询由 `queryByNames()` 逐个姓名串行调用上游（间隔 250ms、最多 30 人），同名优先、无同名时退回模糊结果，按 `laborId` 去重，并缓存每个姓名的查询结果 3 分钟；返回 `{items, missing, errors}`。
- **修改记录**：能力保存（单人 / 批量）与等级能力保存都会写入 `labour_logs`（`recordLabourLog()`，上限 5000），记录保存前后能力数、`added/removed`（一级能力）、`added_subs/removed_subs`（子能力）、`level_changes`（如「边拣边播组包上限: 2单 → 3单」）、操作者（`#识别码 备注` 或 `admin`）与 IP。查询接口 `GET /api/labour/logs` 需管理员会话，数据管理页「劳动能力修改记录」面板与统计页操作日志均可查看。
- **分组管理**：姓名组 / 能力组 / 快速切换规则统一存 SQLite `labour_groups`（`type` + `name` + `data` JSON），由 `/api/labour/groups` CRUD 维护，所有已授权设备共用。首次启动且整表为空时写入默认值：6 个能力组（拣货/补货/上架收货/盘点巡检/品质处置/移库）与 2 条快速切换规则（后场模式：关闭前场合流拣货、开启后场合流拣货+拣打一体；前场模式反向）。`name` 同类型内唯一，`data` 按类型做白名单规范化（姓名组最多 30 人）。能力组与快速切换规则的 `data` 均可携带 `levels:{code:{value,name}}` 配置等级能力；快速切换规则的 `levels` 在应用规则时生效（单人写入编辑器选择、姓名组批量逐人调用等级能力保存接口），能力组的 `levels` 仅随组保存/回显、由快速切换规则引用。快速切换选项顺序由 `sort` 控制，`POST /api/labour/groups/reorder` 按提交的 `ids` 顺序事务内重写。
- **访问控制**：所有 labour 接口使用 `requireLabourAccess`——管理员 `X-Admin-Token` 会话有效，或请求头 `X-Device-Id` 对应的 `device_auth` 记录 `status=1` 时放行；否则返回 401 `device-required` / 403 `device-unauthorized`。`labour.html` 不再要求管理员登录，页面展示本机四位识别码并每 3 秒轮询授权状态，授权后自动进入。
- **前端 `labour.js`**：`state` 持有人员列表、分页、`catalog`（可配置能力 + 该人已有但不可配置的能力合并，后者 `configurable:false` 只读）、`selected`（code→子能力选择）、`subOptions / subFetched`、`levelConfigs / levelSelected`（等级能力）、筛选词；所有请求自动携带 `X-Device-Id`。`searchPeople()` 与 `queryNameGroup()` 成功后都会调用 `closeEditor()` 关闭编辑器并清空 `editing/selected/levelSelected` 等编辑态，避免查询新人员后误改上一位。`openEditor()` 渲染两列能力卡片；分区优先级：常用能力（`COMMON_CAP_CODES`，按预设顺序）→ 等级能力（下拉，紧跟常用能力）→ 服务端能力组（`capGroups`，仅分组展示、不自动勾选）→ 其他能力（**默认折叠**，点击标题展开，筛选时自动展开并显示为「匹配结果」）；每个分区内已勾选（已打开）的能力自动前置；能力组始终完整展示组内能力（可与常用能力重复），同一能力在多个组中只出现在第一个命中的组；勾选且 `allowSubCap` 的能力：子能力超过 5 项时默认折叠，点击「展开二级能力」后才显示；5 项及以下直接展示；**子能力允许不选**（按空数组提交）；保存成功后同步本地 `capacities` 并刷新列表中的能力数；等级能力只提交有变化的项，成功后同步本地 `levelCapacities`。保存成功后**不关闭编辑器**，成功提示改用 `showToast`（不再写 `#editorMsg`），并通过 `markSavedChanges()` 给本次变更的一级能力卡片（`.cap-item.changed`）与等级能力行（`.level-cap-row.changed`）加橙色高亮，3 秒后自动清除（切换编辑对象或重新保存会重置）。
- **快速切换**：编辑器「快速切换」栏按服务端规则渲染按钮（顺序即 `sort`，管理面板可用 ↑/↓ 调整；按钮为压缩样式）。点击后只处理规则中的 `off`（取消勾选）与 `on`（勾选），其余已选能力及已选子能力保持不变；`offSubs` 指定子能力时仅移除这些子能力、保留父能力，`onSubs` 指定子能力时连同父能力一起勾选；规则带 `levels` 时同时把等级能力写入当前编辑对象（保存时提交）。新开启且支持子能力的能力会按需批量拉取子选项。规则在「分组设置 → 快速切换」标签页维护（规则名 + 关闭/开启能力 + 等级能力，勾选父能力后可继续勾选子能力，禁止同一能力同时出现在开启和关闭中）。
- **姓名组批量切换**：姓名组查询成功后，表格上方渲染「组内快速切换」；点击规则会对组内每人按其现有能力应用同一规则，前端**逐人**调用 `POST /api/labour/capacity-batch`（每人 1 条，两次之间随机等待 800–1600ms，替代原先整批提交），并在组内切换栏展示进度条与「正在应用能力（姓名）x / y（百分比）」；仅规则涉及的能力被改动；规则带 `levels` 时再逐人调用 `POST /api/labour/level-capacity/:laborId?batch=1`（同样随机间隔 800–1600ms，走批量限流桶），结束后状态栏汇总能力与等级能力的成功/失败人数。
- **确认弹窗**：页面内所有删除/批量应用确认改用 `confirmLabour()` 自建弹窗（返回 Promise，支持危险操作红色按钮、点遮罩 / Esc 取消、Enter 确认），不再使用 `window.confirm`。
- **子能力缓存**：前端 `subOptionCache`（页面级）与服务端 `subCapacityCache`（**当天缓存**，跨天重新拉取）双层缓存；能力配置加载后一次性预取所有支持子能力的一级能力，后续个人编辑、能力组与快速切换配置均复用缓存，不重复请求上游。
- **姓名组**：分组保存在服务端 `labour_groups`（`type=name`，`data={names,members}`），支持在「管理分组 → 姓名组」中新增/编辑/删除，每组最多 30 人、姓名可用逗号/顿号/分号/换行分隔。点击组标签调用 `POST /api/labour/group-query`，结果合并为一张不分页的人员表；状态栏汇总「组内命中人数 / 未找到姓名 / 查询失败姓名」。查询成功后会把组内成员的 `{name, workNo, laborId}` 写回 `members`；每行「移出分组」按工号（无工号时按 `laborId`，再回退姓名）定位，避免同名误删；组内清空后自动删除分组。**同名不同工号**：首次查询返回全部同名匹配并写入 `members`；之后查询先用 `members` 的工号过滤结果（`filterGroupPeople`），因此移出的人不会再次出现，未返回的姓名则保留原工号记录。
- **显示离职人员**：`queryLabours()` 默认过滤 `workStatus=INACTIVE`（离职/停用），入参 `includeInactive` 为 `true` 时保留；`GET /api/labour/query` 用 `?includeInactive=1` 开启，并把本页被过滤的条数作为 `hiddenInactive` 返回，前端在状态栏提示「（已隐藏 N 名离职人员）」。`POST /api/labour/group-query` 支持 `{names, includeInactive}`，姓名缓存按「姓名 + 是否含离职」分键。页面搜索行的「显示离职人员」为开关型按钮（`.btn-outline.active`），状态存于 `state.includeInactive`，切换后按当前姓名或当前姓名组重新查询，列表状态列对 `INACTIVE` 显示「离职」。
- **姓名搜索**：`GET /api/labour/fuzzy-users?name=`（`requireLabourAccess`，**不做 3 秒限流**）转发 UMS 用户中心 `GET {UMS_USER_BASE}/base/userManager/queryByFuzzyText.json?fuzzyText=`（默认 `https://ums.hemaos.com`，Origin/Referer 取 `UMS_USER_ORIGIN`，复用同一份 cookie，`reason` 判定与 labour 接口一致）。返回 `{success,items:[{code,key,name,disable}]}`（上游 `code/key/value/disable` 映射而来），服务端按关键词缓存 3 分钟（上限 200 条）。前端在输入框 `input` 事件后防抖 250ms 调该接口（带请求序号丢弃过期结果）：在输入框下方渲染 `.name-picker` 下拉菜单（同名合并并标注「同名 N 人」），点选后以该姓名调用 `runLabourQuery()`，点击菜单外或 `Esc` 收起；直接点「查询」/回车则按输入内容查询，并把已获取到的同名人数附加到状态栏「（UMS 同名 N 人）」；接口失败或返回空时静默隐藏菜单，不影响查询。翻页（`searchPeople(false)`）不再重复姓名搜索。**该接口只用于姓名搜索，人员与能力仍来自 `/api/labour/query`（`queryByCondition`）**。
- **页面加载**：`labour.html` 与其他页面一致，用 `document.write` 注入带版本号的 `common.js` / `labour.js` / `labour.css`；`common.js` 的 `PAGE_JS_MAP` 登记 `'labour.html': 'labour.js'`。该页未引入 `style.css`，因此 `labour.css` 内单独定义了 `.toast`（`showToast` 依赖）样式，避免保存成功等提示不可见。

### 5.10 批次单状态监控（hema-batch.js）

- **上游**：`POST {UMS_BATCH_BASE}/getPackageOrderBatchList`（默认 `https://production-board.hemaos.com/production/workbench`），body 固定 `{merchantCode, shopCode}`（默认 `HM` / `20005`，可用 `UMS_BATCH_MERCHANT_CODE` / `UMS_BATCH_SHOP_CODE` 覆盖）。只读接口，无写操作。
- **登录态**：与劳动能力共用 cookie 接口（`UMS_COOKIE_URL` 返回 `{cookie, backup}`），Cookie 内 `X-XSRF-TOKEN` 同步到 `xsrf-token` 请求头；Origin / Referer 默认 `https://portalpro.hemaos.com` 的 `productionSupervisorWorkbench.html`（`UMS_BATCH_ORIGIN` / `UMS_BATCH_REFERER` 可覆盖）。主账号失败自动切换备用账号，302/401/403 时刷新 cookie 重试一次。
- **接口**：`GET /api/batch/orders`（`requireLabourAccess`，`?refresh=1` 跳过缓存）。返回 `{success,items,total,fetchedAt,cached}`；服务端缓存 15 秒（页面 30 秒轮询 + 多设备共用），不做 3 秒限流。
- **历史批次**：`GET /api/batch/history`（`requireLabourAccess`）：归档库独立 `history.db`（`HISTORY_DB_FILE`，保留 `HISTORY_KEEP_DAYS` 天），`queryHistory()` 在**归档日范围内**做服务端筛选 + 分页；筛选参数 `picker / packer / orderNo / tunnel / **container**`（容器号：`containers[].containerCode` + `pickPartitionDesc / pickArea / pickDetail` 文案，输入尾号即可，开头 X 可省），传 `nos=` 时跨全部保留天数按批次号取数；`merge=back|hang|front` 按合流情况筛选（`mergeInfoOf()`，缺失 `mergeType` 时按容器分区名推断）。另有补全队列：`GET/POST /api/batch/history/backfill`（start / stop / once）、`GET /api/batch/history/backfill/rows?kind=pending|filled`（弹出页明细），前端页内弹窗（批次页 `batch.html` / 插件历史工具栏「补全」），每 1~2 分钟取一条缺打包人的归档（**纯后场 `mergeType=back` 的批次不走接口**，改用 `pickerOf()` 取容器拣货人直接写，`backfillSource=picker`），用 **UMS 打包单接口**（`hema-ums.queryB2cBatchOrder` → `listB2cBatchOrder.json`，`externalBatchCode` + 归档日 `startDate/endDate`）取 `operatorName` / `slideway` 回写空字段（不改状态、不改 `archived_at`），每条最多尝试 2 次。
- **批次明细**：`GET /api/batch/orders/:batchOrderNo`（`requireLabourAccess`，`?refresh=1`）转发 `POST {UMS_BATCH_BASE}/getPickOrderBatchRelationship`（body 追加 `batchOrderNo`），返回 `{success,data:{batchOrderNo,status(statusText),optTime,partCancel,tags,pickOrders:[{pickOrderNo,status(statusText),areaCode,areaName,total,finish,taskGroupNo,tags,hangUp,pickDuration,skus:[{code,name,status,statusText,need,actual,location,unit,cancel,tags}]}]},fetchedAt,cached}`；按批次号缓存 15 秒（Map，上限 500 条），仅点击展开时请求。
- **字段规范化**：`batchOrderNo / waveOrderNo / status(statusText) / beforeStatus(beforeStatusText) / cancelTime / optTime / taskType / mergeType / urgency / taskGrouped / pick|warehouse|delivery|sla {remain,threshold,percentage} / containers[{partitionName,containerCode,recognitionDesc,recognition,virtualContainer,pickerName,pickFinishTimedOut,pickTaskGroupNo}]`。`remain` 为剩余秒数（负数=已超时），`percentage` 为 0–1 的进度值。上游状态码已收录 `toPick / picking / toPackage / packaging / outStoreWaiting / cancel`，其余原样展示。
- **前端**：`batch.html` + `batch.js` + `batch.css`，复用本机授权流程（未授权显示四位识别码，每 3 秒轮询）；顶部筛选（批次/波次单号、批次作业时长 > N 分钟、查询）与右上角「刷新」（`?refresh=1` 跳过缓存）；状态标签页固定五类并显示数量：`toPick`+`picking` → 「待拣货与拣货中」、`toPackage` → 「待打包」、`packaging` → 「打包中」、`outStoreWaiting` → 「未过机」、`cancel` → 「已取消」；未收录的码会自动追加独立标签；两类表格列不同——**在途批次**：状态圆点（`toPick` 橙、`picking` 蓝、其他灰）、批次/波次单号（批次号蓝色链接、波次号灰色、任务组由 `pickTaskGroupNo` 末 3 位生成「组NNN」）、合流情况（按 `pickContainerVOS[].partitionName` 是否含前场/后场推出「纯后场 / 合流 / 纯前场」）、待拣货（未派人的分区）、拣货中（已派人分区·拣货人）、拣货挂起（`hangUp`）、对应滑道（`packageTunnelNo`）、对应拣货容器（`containerCode`）、批次作业时长（`batchOptTime` 秒 → `1416'58"`）、拣货剩余（`pick` ← `pickOdd`）/ 出库SLA剩余（`sla` ← `slaWhseOdd`）进度条（`warehouse` ← `warehouseOdd`、`delivery` ← `deliveryOdd` 仍保留在接口里，旧表头时使用）（宽度取 `percentage`，文字取 `remain`）；**已取消批次**：当前作业人（拣货人 → 打包人）、取消时间（`cancelTime`）、取消环节（`beforeCancelSatatusText`）、批次作业时长。默认 30 秒自动刷新（后台标签页不轮询）。点击批次号弹出「批次单拣货明细」：按「批次单卡片（时长 + 全部/部分取消）→ 状态 → 拣货单卡片（分区 / 任务组 / 标签）→ SKU 列表（编码、库位、数量单位、名称、标签）」纵向流程展示，底部为状态颜色图例，支持 × / 遮罩 / `Esc` 关闭，明细前端缓存 30 秒。入口为 `tm.html` 导航「批次监控」（本机授权后显示）。
- **拣货统计条 / 超时告警**：`GET /api/batch/pick-status`（`requireLabourAccess`）返回前 / 后场 × 待组包 / 组包中 / 待拣货 / 待拣未下 / 拣货中（后端另含 `toPickPushed` 字段，UI 暂未展示）；批次页 15 秒轮询（`STAT_POLL_MS`），待拣货按 >10 橙 / >18 红 / ≥20 闪烁分级。「拣货中」批次下任一拣货单 `pickDuration > PICK_ALERT_SEC`（**8 分钟**）时统计条右侧显示「需要注意 N」气泡，点击只看命中批次、再次点击恢复——**时长只在明细接口里有**，故先按「拣货中」批次预热明细（30 秒 `DETAIL_TTL_MS` 缓存 + 并发上限 `DETAIL_MAX_CONCURRENT=3` + 200ms 防抖合并刷新）。
- **任务统计 / 按商品（SKU）反查批次**：`GET /api/batch/task-stat`（接 `nonprodBoard/queryTaskStat` + `listTaskQty`，`itemTasks[].overtime` 标超时；「补货」只算后补前 `replenish_back_to_front`）、`GET /api/batch/search-item`、`GET /api/batch/by-item`、`GET /api/batch/by-sku`（商品编码 / SKU 反查命中批次号集合，**不扫描批次明细**）。
- **姓名拼音匹配**：历史批次 / 人员搜索支持首字母（`yjc`）/ 全拼（`yangjiachen`）/ 混合（`yangjc`）与多音字，由 `pinyin.js`（`initials` / `spell` / `match`）提供；`hema-batch.js` 在归档行上预生成 `pickerPy / packerPy / pickerSpell / packerSpell` 供筛选比对。
- **后台轮询与续跑**：除页内轮询外，后端另有批次快照后台轮询（`BATCH_POLL_INTERVAL_MS`，默认 30 秒、最小 10 秒；`BATCH_POLL_DISABLED=1` 关闭），`GET /api/batch/poll/status`、`POST /api/batch/poll/resume`（管理员）查看 / 续跑。

### 5.11 拣货效率代理（efficiency，server.js 内联）

对接「拣货效率系统」（Hema-Picking-Efficiency），**只读快照 + 手动触发取数**两种能力，全部走 `/api/batch/efficiency*`：

- **上游双地址**：`EFF_BASE_DOMAIN`（`PICKING_EFFICIENCY_API`，默认 `https://api.yjmc.xyz/hpe/api`）与 `EFF_BASE_IP`（`PICKING_EFFICIENCY_API_IP`，默认 `http://8.137.63.172:3001/api`）；`?src=ip|domain` 选择，两条地址**各自独立缓存**（`Map` 按 src 分桶，60 秒）。插件「接口地址」切换时自动带对应 src，保证与页面数据同源。
- **`GET /api/batch/efficiency`**：取上游 `/latest`，只映射出 `totals`（rows / hours / eff / persons）、`byJobType` 里前/后场的 `{rows, hours, eff}`、`period` 起止（`dataTime`）与 `recordCount`；`?refresh=1` 穿透本机缓存。
- **`POST /api/batch/efficiency/fetch`**：转发上游 `POST /ums/fetch`，body `{startDate, endDate, incremental}`（日期缺省今天，东八区）；`incremental:true` 走增量（上游遇到整页已入库即停、`merge` 入库），插件双击效率固定传增量；上游 202 视为成功并清该 src 的快照缓存，429（冷却 / 与自动任务错峰）/400 原样透传 `error`、`waitSec`、`nextAutoAt`。
- **`GET /api/batch/efficiency/progress`**：并发取上游 `/ums/result`（手动任务结果）与 `/ums/config`（`auto` 自动任务状态精简为 `enabled/ok/at/records/added/nextAt/intervalMin`），插件据此每 5 秒轮询直到完成。
- **前端**：插件统计条 `effHtml` 渲染 `[效率 前59.6 后231.5 行/时 18:01]`，样式复用统计条 `.hep-stat-seg`；涨跌标记保存在 `state.effDelta`（只在 |Δ|≥0.05 时更新，数值相同保留上次方向）；自动刷新 10 分钟、单击强制刷新、双击触发取数；失败走 `setEffFetchError()`（弹窗 + 胶囊红色「取数失败」+ title，30 秒自动清除）。

### 5.12 容器号点击生成条码（前端，batch.js / 插件批次模块）

- **批次页（`batch.js`）**：容器号识别正则 `[A-Za-z]{1,3}\d{4,12}`；`containerListHtml/containerDescHtml` 把容器号包成 `.container-code`（`data-barcode` 存原文），`wrapContainerCodes` 处理上游文案里的容器号；点击用**捕获阶段委托** `openBarcode()`，`stopPropagation` 避免触发行点击（明细弹窗）；条码弹窗复用 `batch.css` 的 `.modal` 体系，`JsBarcode` 画 CODE-128（`libs/JsBarcode.all.min.js` 由 `batch.html` 引入），支持 × / 遮罩 / `Esc` 关闭。
- **工作台插件**：`wrapContainerCells(root)` 在 `sync()` 时把表格单元格文本里的容器号包成 `.hep-barcode-code`（递归文本节点、跳过 `#hep-detail-modal` 等自有区域），历史批次的 `containerHtml()` 直接输出可点 span；点击走 `showHepBarcode()` → 有条码模块时调 `window.__TM_SHOW_BARCODE__`（悬浮条码，临时强制 `config.enabled`），否则用内置 `.hep-bc-mask` 小弹窗 + 页面 `JsBarcode`；**颜色/字号 `inherit`**，仅悬停提示；「容器号条码」开关关闭时 `unwrapBarcodeCodes()` 立即还原成纯文字。

### 5.13 班组工作状态 / 非生产状态（hema-staff.js）

- **主流程** `GET /api/staff/indicators`：并集三个上游来源（`getDispatchRecoverIndicators` + `getWorkResources` + `getPickOrderWorkStatusList`），按 `groupCompanyUserId` 去重；写操作 `POST /api/staff/state` 走 `adjustWorkerState`（1 工作中 / 0 小休），成功后清缓存并落 `staff_logs` / `staff_status_event`。
- **非生产状态** `GET /api/staff/non-production?refresh=1`：
  - 上游 A：`POST https://data-fucker.hemaos.com/productionBoard/queryStaffConfig`，body 固定 `{groupCompanyUserIdList:[], statusList:[], taskTypeList:[]}`（空数组=不限），返回全员 `currentStatus`（working / not_working / leave）、`currentStatusText`、`statusLast`（**秒**）、`statusBeginDate`、`lastTaskType`、班次 `arrangementBegin/End`；
  - 上游 B：`GET https://data-fucker.hemaos.com/productionBoard/queryStaffStatus`，返回 `{ taskType: [person...] }`，用于补「当前工种」与工种分布（`byTask`）；
  - 归一化：`counts {total, working, notWorking, leave}`；`items[]` 按「离开 → 小休 → 作业中」、同状态按持续时长倒序；工种码兜底文案见 `TASK_TYPE_TEXT`；
  - 两个地址可用 `STAFF_CONFIG_URL` / `STAFF_STATUS_URL` 覆盖；与批次/劳动能力共用同一套 cookie / xsrf（`requestUrl`），缓存 15 秒；
  - 前端 `staff.html` 在摘要下方渲染「非生产状态」卡片（汇总 chips + 工种分布 + 可展开明细表），随主表 15 秒轮询一起刷新。
- **存档与记录**：每次取数把三源合并结果 upsert 到 `staff_snapshot`（每人最新状态），状态变化记一条 `staff_status_event`（保留 60 天）；`GET /api/staff/logs`（管理员，分页读 `staff_logs`）、`GET /api/staff/history`（状态变更事件）、`GET /api/staff/status/:id`（单查，`?refresh=1` 实取）、`GET /api/staff/fuzzy-users`（姓名模糊，转 UMS `queryByFuzzyText`）。「以前返回过、本次没返回」的人保留 7 天并标记「未返回」。
- **访问控制**：staff 读取接口走 `requireLabaccessGate`（本机授权 + 功能开关 `staffQuery` / `staffIndicators` / `staffResources`），`/api/staff/logs` 走 `requireAdmin`。

### 5.14 扫码失败反馈（barcode-feedback）

- **数据**：SQLite `barcode_feedback`（见 §6）；`status` = `new`（待处理）/ `fixed`（已修复）/ `ignored`（已忽略）。
- **提交**：`POST /api/barcode-feedback`（公开，同 IP 3 秒 1 次）body `{input, barcode, productCode, productName, deptName, note, reason:'task'|'other'}`；同一 `input + barcode` 且仍为 `new` 时**合并**为一条（`note` / `reason` 取最新、`dup_count` 累加、`created_at` 刷新），`db.js` 启动时也会合并历史重复的待处理记录。
- **管理端**：`GET /api/barcode-feedback`（分页 + `status` / `keyword`）、`POST /api/barcode-feedback/:id`（`action` = refetch / fix / ignore / pending / update；`refetch` 走 `ums.queryItem` 回填编码 / 条码 / 名称 / 部门并置 `fixed`）、`DELETE /api/barcode-feedback/:id`。
- **前端**：生成页生成条码后出现「无法扫码」按钮（原因二选一 + 单行备注），提交后提示「已提交反馈」；数据管理页「扫码失败反馈」区块（状态 / 关键字筛选，编辑商品、UMS 重取、标记已修复 / 忽略 / 重新处理、删除），操作确认统一用站点自建确认弹窗（非 `window.confirm`）。

### 5.15 后备任务（hema-storehouse.js）

- **上游**：`POST {UMS_BACKUP_TASK_URL|https://shop-portal.hemaos.com/router/queryBack2BackTaskPage}`，body `{pageIndex, pageSize, skuCode?, drawOperatorId?, demandTimeStart?, demandTimeEnd?}`（需求时间默认昨天~今天，`pageSize` 上限 100）；复用 `hema-batch` 的 `requestUrl`（主/备 cookie、xsrf、超时、重试）。固定参数可用 `UMS_BACKUP_TASK_PARAMS`（JSON）注入。
- **归一化**：`BACKUP_FIELDS`（`taskStatus / skuCode / skuName / skuBarcode / planQuantity / actualQuantity / outOfStock / fromCabinetCode / toCabinetCode / recommendToCabinetCode / drawOperatorName / demandTime / createTime / offShelfTime / onShelfTime / finishTime / groupPackageCode / taskScene / cancelReason`）；返回 `{ok, kind:'backup', label, url, params, rows, total, fetchedAt}`。
- **接口**：`GET /api/storehouse/status`（各类单据配置状态）、`GET /api/storehouse/:kind`（`kind=backup`，`requireLabourAccess`，受功能开关 `backupQuery` 控制，关闭时返回 403 `feature-disabled`）。
- **前端**：首页「库存查询」区最右「后备任务」按钮；卡片式结果、不分页（一次 100）、同条件内存缓存 + 「刷新」。操作说明见《使用手册》5.11。

---

## 6. 数据存储与文件格式

**SQLite 数据库 `data.db`（业务数据的唯一持久化层）**

```
products          id, store, barcode, code, name, deptName         商品（store=products | products_s；deptName=部门名称，可选）
blacklist         id, store, key, note, added_at                    导入黑名单（key=条码/编码，或商品名称关键词）
barcode_records   id, time, barcode, name, type                     生成记录（≤5000，id 降序即最新在前）
announcements     id, enabled, mode, title, content, images(JSON), order_index, created_at, updated_at
ums_records       id, time, input, status, barcode, code, name, message, ip     UMS 补录记录（id 降序）
query_logs        id, time, type, input, sku_code, sku_name, dept_name, detail, result, ip, device_code, device_remark   四类查询明细（≤5000）
device_auth       device_id, code, remark, status, ip, created_at, authorized_at    本机授权（code 唯一）
labour_groups     id, type, name, data(JSON), sort, created_at, updated_at          姓名组/能力组/快速切换规则（data 含 subs/onSubs/offSubs/levels；sort 控制快速切换顺序）
labour_logs       id, time, labor_id, person_name, work_no, batch_id, before_count, after_count, added, removed, added_subs, removed_subs, level_changes, operator, ip    劳动能力修改记录（≤5000）
staff_logs        id, time, user_id, person_name, from_status, from_text, to_status, to_text, operator, ip    班组状态修改记录（≤5000）
staff_snapshot    user_id, name, status_code, status_desc, status_duration, origins, areas, capacities, labor_id, pick_pack_max_group, recover_rate, dispatch_cnt, recover_cnt, consecutive_recover_cnt, effective_from, effective_to, first_seen_at, updated_at, last_sync_at    班组人员最新工作状态（三源合并结果，首次出现 / 最后同步时间）
staff_status_event id, user_id, name, from_status, to_status, at    班组工作状态变更事件（保留 60 天）
barcode_feedback  id, created_at, input, barcode, product_code, product_name, dept_name, note, status, resolution, resolved_at, device_id, ip   扫码失败反馈（status=new|fixed|ignored；reason / dup_count 由迁移补齐）
meta              k, v                                               lastUpdated / barcodeRecords:total 等
```

**SQLite 数据库 `history.db`（批次历史归档，独立库）**

```
batch_history     batch_order_no(PK), data(JSON 快照), archived_at    归档批次（保留 HISTORY_KEEP_DAYS 天，默认 3；`history-db.js` 提供 upsertMany / listRange / prune / migrateFrom）
```

> `batch_history` 原先在主库 `data.db`，因归档量大、保留期独立而迁到 `history.db`（`HISTORY_DB_FILE` 可换库），便于单独备份 / 清理。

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
| `PICKING_EFFICIENCY_API` | `https://api.yjmc.xyz/hpe/api` | 拣货效率系统**域名侧**基址（`/latest`、`/ums/fetch`、`/ums/result`、`/ums/config`） |
| `PICKING_EFFICIENCY_API_IP` | `http://8.137.63.172:3001/api` | 拣货效率系统**IP 侧**基址（插件切 IP 接口地址时使用） |
| `UMS_BACKUP_TASK_URL` | `https://shop-portal.hemaos.com/router/queryBack2BackTaskPage` | 后备任务（`/api/storehouse/backup`）上游（POST） |
| `UMS_BACKUP_TASK_PARAMS` | 空 | 后备任务固定参数 JSON |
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
| `UMS_LABOUR_BASE` | `atp-middleware.hemaos.com/portalApi` | 劳动能力接口基址（hema-labour.js） |
| `UMS_LABOUR_ORIGIN` | `portalpro.hemaos.com` | 劳动能力接口的 Origin / Referer |
| `UMS_USER_BASE` | `ums.hemaos.com` | UMS 用户中心基址（仅姓名搜索 `queryByFuzzyText`） |
| `UMS_USER_ORIGIN` | 同 `UMS_USER_BASE` | UMS 用户中心的 Origin / Referer |
| `UMS_BATCH_BASE` | `production-board.hemaos.com/production/workbench` | 批次单监控接口基址（hema-batch.js） |
| `UMS_BATCH_ORIGIN` / `UMS_BATCH_REFERER` | `portalpro.hemaos.com` / 其 `pages/productionSupervisorWorkbench.html` | 批次单接口的 Origin / Referer |
| `UMS_BATCH_MERCHANT_CODE` / `UMS_BATCH_SHOP_CODE` | `HM` / `20005` | 批次单查询的商户号 / 门店号 |
| `UMS_TASKSTAT_URL` | `production-board.hemaos.com/nonprodBoard/queryTaskStat` | 拣货状态统计（前场/后场 × 状态，供统计条） |
| `UMS_TASKQTY_URL` | `production-board.hemaos.com/production/workbench/listTaskQty` | 任务统计（按状态任务数量） |
| `UMS_ITEM_SEARCH_URL` | `ums.hemaos.com/base/itemManager/querySearchItemWithCargoOwner.json` | 按商品检索（编码 / 名称 / 条码，供「按商品查批次」） |
| `UMS_PICK_ORDER_URL` | `ums.hemaos.com/out/PickOrderManager/listPickOrderForB2C.json` | 按商品编码反查批次（拣货单接口） |
| `UMS_B2C_BATCH_URL` | `ums.hemaos.com/out/b2cBatchOrderManager/listB2cBatchOrder.json` | B2C 打包单补全（历史批次缺字段回查） |
| `BATCH_POLL_INTERVAL_MS` | `30000`（最小 10000） | 后端批次列表后台轮询间隔（hema-batch.js） |
| `BATCH_POLL_DISABLED` | 空（`1` 关闭） | 置 `1` 关闭后端后台轮询（仅靠前端触发） |
| `BACKFILL_WINDOW_HOURS` | `0`（关闭） | 历史批次补全窗口（小时）；`0` 表示不自动补全 |
| `STAFF_CONFIG_URL` | `data-fucker.hemaos.com/productionBoard/queryStaffConfig` | 班组非生产状态配置（hema-staff.js） |
| `STAFF_STATUS_URL` | `data-fucker.hemaos.com/productionBoard/queryStaffStatus` | 班组工作状态 / 非生产状态（hema-staff.js） |
| `HISTORY_DB_FILE` | `history.db`（相对 `backend/`） | 批次历史独立库文件名 |
| `HISTORY_KEEP_DAYS` | `3`（最小 1） | 批次历史归档保留天数（history-db.js） |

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

**8.5 批次单监控 → 历史归档 → 补全**

```
后端后台轮询（BATCH_POLL_INTERVAL_MS，默认 30s）拉取 getPackageOrderBatchList
  → 内存缓存 15s（多设备共用）→ GET /api/batch/orders
  → 逐条 upsert 到 history.db（batch_history，保留 HISTORY_KEEP_DAYS 天）
页面：batch.html / 插件批次模块 30s 刷新列表 + 15s 刷新拣货统计条
  → 点击批次号 → GET /api/batch/orders/:batchOrderNo（明细缓存 15s）
  → 「拣货中」批次按 DETAIL_TTL_MS=30s 预热明细，pickDuration > 480s 计入超时气泡
历史批次：GET /api/batch/history（归档日范围服务端筛选 + 分页，容器号/合流/拼音姓名筛选）
  → 缺打包人 → 补全队列 GET/POST /api/batch/history/backfill
  → 每 1~2 分钟取一条 → UMS 打包单（listB2cBatchOrder.json）回写 operatorName / slideway
  → 纯后场批次直接用容器拣货人（backfillSource=picker）
```

**8.6 班组状态取数**

```
前端 staff.html 每 15s 轮询 GET /api/staff/indicators（三源并集，按人去重）
  → 同步 GET /api/staff/non-production（queryStaffConfig + queryStaffStatus 归一化）
  → 结果 upsert staff_snapshot，状态变化追加 staff_status_event（保留 60 天）
修改状态：POST /api/staff/state（1 工作中 / 0 小休）→ 清缓存并落 logs / event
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
3. **`express.static(__dirname)` 兜底暴露后端文件（迁移后风险升高）**：`__dirname` 现为 `backend/`，故 `/data.db`（**全量业务数据**）、`/history.db`（**批次历史**）、`/db.js`、`/products.json`、`/stats.json`、`/logs/*.log`、`/node_modules` 等均可直接访问（`.env` 因 dotfile 规则不可下载）。仅 `/snapshots` 被拦截。**建议优先处理**：改为白名单静态目录，或对 `.db/.db-wal/.db-shm/.json/.log/.js` 追加拦截。
4. **登录实现重复**：app.js / zcode.js / stats.js / data-management.js 各自实现登录弹窗与 token 存取，建议下沉到 common.js 统一。
5. **stats.json 仍持久化全量 `visitors.ids` 与按日 visitors 数组**：虽 API 已不回传 ids，体积仍随用户增长；建议改为计数 + 低频抽样或按日 Set 落地即淘汰。
6. **`POST /api/products/ums-fetch`（及 `GET /api/products/ums-search`）无鉴权**：为让生成页（未登录）可用而设计为公开接口，写入内容受限于盒马 UMS 返回值（不可注入任意数据）。已对两者加**同 IP 每 3 秒 1 次**的限流（超出 429），可缓解外部反复调用；如需更强保护，可改为登录后可用或叠加更细粒度的配额。
7. **`ADMIN_PASSWORD` 默认兜底生效**：`|| '030209'` 写法导致即使 env 显式置空，明文兜底仍启用；建议默认改空字符串并依赖哈希。
8. **公告图片同步写** `fs.writeFileSync`：单张 ≤5MB 同步写会短暂阻塞事件循环；可改异步写 + 上传限速。
9. **版本号仍有残留不一致**：前端页眉/页脚版本不统一——`tm.html` 已为 **V6.0**，但 `weight-barcode.html` / `time-barcode.html` 页脚仍为 **V5.8**；另 `backend/package.json` 的 `version` 仍为 1.0.0、`main` 指向浏览器脚本 api-debug.js（已随前端移入 `frontend/`），建议一并对齐。
10. **server.js 首行残留大量 BOM 字符**（无文件头注释），建议清理并补充模块说明。
11. **api-debug 页硬编码 API 地址**（输入框不生效）且未接版本/公告机制，需在文档或 UI 中说明（本手册已在《使用手册》注明）。
12. **拣货超时告警依赖明细预热**：`pickDuration` 只在明细接口返回，为在统计条上标超时，前端会对「拣货中」批次批量拉明细（受 `DETAIL_MAX_CONCURRENT=3` + 200ms 防抖限制），批次多时仍会对上游产生额外请求；如上游限流，可调大 `DETAIL_TTL_MS` 或缩小预热范围。
13. **`/api/barcode-feedback` 提交为公开接口**：仅同 IP 3 秒限流，无鉴权（属设计取舍，生成页未登录也可反馈）；如需更强保护可加图形码或登录后可用。

---

*本文档应与《使用手册.md》、代码保持同步；业务功能与操作细节以《使用手册.md》为准。*
