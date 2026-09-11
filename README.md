# 盒马商品条码生成器 Plus

门店自用的商品条码 / 二维码 / 折扣码生成与数据管理系统。前端为纯静态页面，后端为 Node.js + Express 服务，数据以 JSON 文件持久化，无需数据库。

- 当前版本：**V5.8**
- 前后端分离目录：`frontend/`（浏览器端）与 `backend/`（Node 服务端）

## 功能特性

- **码生成**：标准条码、重量条码、时间条码、折扣码（Z 码）；每条记录支持**条码 / 二维码**双格式切换（偏好本地记忆）。
- **扫码输入**：浏览器摄像头扫码（ZXing）。
- **商品数据管理**：普通 / 散称两套数据集，支持增删改查、搜索分页、导入导出（JSON / Excel / CSV）、快照回滚。
- **导入黑名单**：条码 / 编码精确匹配、名称模糊匹配；命中项在**增量合并**时跳过（全量替换时忽略黑名单）。
- **公告系统**：多公告，支持顶部横幅与强提醒弹窗，可上传图片。
- **统计与日志**：使用量看板，访问 / 操作 / 错误三类日志按天轮转并可检索。
- **版本更新推送**：SSE 实时推送 + 45 秒轮询兜底，提示用户刷新加载新版本。

## 技术栈

| 层 | 选型 |
|---|---|
| 后端 | Node.js + Express，JSON 文件持久化，无数据库 |
| 前端 | 原生 HTML / CSS / JS，无框架 |
| 条码 / 二维码 | JsBarcode、qrcode.js（SVG） |
| 扫码 | ZXing.js |
| Excel | SheetJS（仅浏览器端导入导出） |
| 认证 | 服务端内存会话（crypto token）+ scrypt 口令哈希 |

## 目录结构

```text
Hema-Product-Info-Generator/
├── frontend/                 # 浏览器端（纯静态）
│   ├── tm.html / app.js                     # 首页：标准条码 / 商品编码
│   ├── weight-barcode.html/.js              # 重量条码（散称商品）
│   ├── time-barcode.html/.js                # 时间条码
│   ├── zcode.html / zcode.js / zcode-lib.js # 折扣码（Z 码）
│   ├── data-management.html/.js/.css        # 数据管理后台
│   ├── stats.html / stats.js / stats.css    # 使用量看板
│   ├── api-debug.html/.js/.css              # API 调试
│   ├── common.js / scanner.js               # 公共库 / 扫码
│   ├── style.css / index.html
│   └── libs/                                # JsBarcode / qrcode / xlsx / zxing
├── backend/                  # Node 服务端
│   ├── server.js             # 主服务（Express）
│   ├── auth.js / logger.js   # 认证 / 日志
│   ├── package.json / .env
│   ├── products.json / products_s.json      # 商品数据
│   ├── barcode-records.json / stats.json    # 生成记录 / 统计
│   ├── logs/ snapshots/ uploads/            # 运行期数据（自动创建）
│   └── node_modules/
├── old/                      # 历史数据与脚本
├── codeplus.code-workspace
└── README.md
```

## 快速开始

前置：安装 [Node.js](https://nodejs.org/)。

### 1. 启动后端

```bash
cd backend
npm install
npm start        # 等价于 node server.js
```

默认监听 `3000` 端口（可用 `PORT` 修改）。首次启动会自动创建 `logs/`、`snapshots/` 等目录并加载商品数据。

### 2. 访问前端

`frontend/` 为纯静态资源，可由任意静态服务器托管。本地示例：

```bash
cd frontend
npx serve -l 5500
# 浏览器打开 http://localhost:5500/tm.html
```

> 说明：`server.js` 的静态根是其所在目录（`backend/`），**不再托管 `frontend/`**。生产环境请让前端域名指向 `frontend/` 目录（nginx / 1Panel 等）。

## 环境变量（`backend/.env`）

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `3000` | 服务端口 |
| `ADMIN_PASSWORD` | — | 管理口令（明文，建议改用哈希） |
| `ADMIN_PASSWORD_HASH` | — | scrypt 口令哈希（优先于明文） |
| `ALLOWED_ORIGINS` | 仅同源 | CORS 白名单，逗号分隔 |
| `FRONTEND_URL` | — | 版本检测的远端前端地址 |
| `LOGIN_MAX_FAILS` | `5` | 登录失败上限 |
| `LOGIN_LOCK_SECONDS` | `300` | 触发限流后锁定时长（秒） |
| `SESSION_TTL` | `7200` | 会话有效期（秒） |
| `SNAPSHOT_RETENTION` | `20` | 快照保留条数 |
| `SNAPSHOT_THROTTLE_SECONDS` | `300` | 单条增删改快照节流（秒） |
| `LOG_RETENTION_DAYS` | `30` | 日志保留天数 |
| `ANNOUNCE_IMG_DIR` | 1Panel 站点 uploads | 公告图片落盘目录 |
| `ANNOUNCE_IMG_PUBLIC_URL` | `https://zh.yjmc.xyz/uploads` | 公告图片对外 URL 前缀 |

生成 scrypt 哈希示例：

```bash
node -e "const c=require('crypto');const s=c.randomBytes(16);const h=c.scryptSync(process.argv[1],s,32);console.log('scrypt$'+s.toString('hex')+'$'+h.toString('hex'))" 你的口令
```

## API 概览

鉴权：写操作需管理权限，请求头使用 `X-Admin-Token`（推荐）或 `X-Admin-Password`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查 + 商品数量 |
| GET | `/api/version` | 版本号（文件内容哈希） |
| GET | `/api/version/stream` | 版本更新 SSE 推送 |
| POST | `/api/auth/login`、`/logout` | 登录 / 登出 |
| GET | `/api/auth/session` | 会话查询 |
| GET | `/api/announcement` | 获取启用公告（公开） |
| GET/POST/PUT/DELETE | `/api/announcements*` | 公告管理（鉴权） |
| GET | `/api/stats` | 统计总览 |
| GET | `/api/logs` | 日志查询（鉴权） |
| GET | `/api/products`、`/api/products-s` | `/list` `/query` `/search` `/export` `/import` `/blacklist` `/snapshots` 等 |

完整接口清单可在运行后查看服务启动日志，或打开 `frontend/api-debug.html` 调试。

## 数据与持久化

- 业务数据均为 `backend/` 下的 JSON 文件：`products.json`、`products_s.json`、`*-blacklist.json`、`barcode-records.json`、`stats.json`、`announcement.json`。
- 统一采用 **2 秒防抖 + 写 `.tmp` 后 rename** 的异步原子写，避免写坏文件。
- 商品快照保存在 `backend/snapshots/`（保留最近 20 条，路由已拦截禁止直接访问）。
- 日志保存在 `backend/logs/`，按天轮转，默认保留 30 天。

## 部署要点

线上为前后端分域名形态，示例：

- 前端：`https://tm.yjmc.xyz` → 指向 `frontend/` 目录
- 后端：`https://api.yjmc.xyz/api` → `cd backend && node server.js`
- 版本检测通过 `FRONTEND_URL` 抓取远端前端文件计算哈希，变更后经 SSE 推送给在线用户
