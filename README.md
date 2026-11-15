# 盒马商品条码生成器 Plus

门店自用的商品条码 / 二维码 / 折扣码生成与数据管理系统。前端为纯静态页面，后端为 Node.js + Express 服务，业务数据以 **SQLite**（better-sqlite3）持久化，无需额外部署数据库服务。

- 当前版本：**V5.8**
- 前后端分离目录：`frontend/`（浏览器端）与 `backend/`（Node 服务端）

## 功能特性

- **码生成**：标准条码、重量条码、时间条码、折扣码（Z 码）；每条记录支持**条码 / 二维码**双格式切换（偏好本地记忆）。
- **扫码输入**：浏览器摄像头扫码（ZXing）。
- **商品数据管理**：普通 / 散称两套数据集，字段为 条码 / 编码 / 名称 / **部门（`deptName`，可空、手工维护）**，支持增删改查、搜索分页、导入导出（JSON / Excel / CSV）、快照回滚。
- **盒马 UMS 补录**：本地库查不到且输入为纯数字时，可在生成页一键从盒马 UMS 拉取商品并自动入库；条码框下拉与商品名称框下拉（支持名称文本检索）也提供入口，选中候选即补录入库。补录成功与失败记录在数据管理页「UMS 补录记录」中查看（该区块仅在普通商品数据集下显示）。
- **导入黑名单**：条码 / 编码精确匹配、名称模糊匹配；命中项在**增量合并**时跳过（全量替换时忽略黑名单）。
- **劳动能力管理**：按姓名 / 姓名组查询人员并勾选保存劳动能力，支持**等级能力**（如「边拣边播组包上限」）、常用能力置顶与其他能力折叠、能力组 / 快速切换规则（可配等级能力、可排序）、姓名组批量应用；修改明细写入 `labour_logs`，可在数据管理页查看。需本机授权（四位识别码）。
- **批次单状态监控**：只读展示批次单（状态分组标签、批次/波次单号、任务组、合流情况、待拣货/拣货中分区、仓内/履约剩余时间进度条、取消时间/环节、批次作业时长），支持批次/波次号与作业时长筛选、**拣货员 / 打包人 / 对应滑道筛选与一键清空**、30 秒自动刷新；点击批次号查看「批次单 → 拣货单 → SKU」明细流程（深色底弹窗）。需本机授权。
- **历史批次**：后端归档「刚消失」的批次（每天 04:00 清空），支持批次 / 波次单号、拣货员、打包人、对应滑道筛选与后端分页。
- **拣货状态统计条**：首页「版本」下方、批次监控页（`batch.html`）顶部与油猴脚本内三处同源展示「前场 / 后场 × 待组包 / 组包中 / 待拣货 / 待拣未下 / 待拣已下 / 拣货中」；待拣货数值分级告警（批次页与脚本：>10 橙、>18 红、≥20 闪烁；首页：>10 / >16 / >20 三档）；点击统计条可手动刷新（5 秒节流、无提示，刷新时显示气泡圈）。
- **拣货超时告警**：状态为「拣货中」且批次下任一拣货单作业时长 > 8 分钟时，统计条右侧显示「需要注意 N」气泡，点击只看命中批次、再次点击恢复。
- **浏览器脚本（油猴）**：`userscript/选中文本生成条码For Hema(拖拽跟随) CODE-128.js`（条码 + 拣货效率同步 + 批次单增强三合一，装它一个即可）与 `frontend/userscript/production-workbench-batch-enhance.user.js`（批次增强独立版）；支持 UMS 页面取数回传、工作台内嵌 iframe、Cookie 失效自动读取并推送后端（1 小时内最多自动重试一次）。
- **公告系统**：多公告，支持顶部横幅与强提醒弹窗，可上传图片。
- **统计与日志**：使用量看板，访问 / 操作 / 错误三类日志按天轮转并可检索。
- **版本更新推送**：SSE 实时推送 + 45 秒轮询兜底，提示用户刷新加载新版本。

## 技术栈

| 层 | 选型 |
|---|---|
| 后端 | Node.js + Express，**SQLite（better-sqlite3，WAL）持久化**，查询走内存索引 |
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
│   ├── labour.html / labour.js / labour.css  # 劳动能力查询 / 修改
│   ├── batch.html / batch.js / batch.css     # 批次单状态监控（只读）
│   ├── api-debug.html/.js/.css              # API 调试
│   ├── common.js / scanner.js               # 公共库 / 扫码
│   ├── style.css / index.html
│   ├── userscript/                          # 批次单增强独立油猴脚本
│   └── libs/                                # JsBarcode / qrcode / xlsx / zxing
├── userscript/               # 油猴脚本（条码 + 拣货效率同步 + 批次单增强 三合一）
├── backend/                  # Node 服务端
│   ├── server.js             # 主服务（Express）
│   ├── db.js / data.db       # SQLite 持久化层 / 数据库文件
│   ├── hema-ums.js           # 盒马 UMS 商品查询客户端（cookie 缓存 + 刷新重试）
│   ├── hema-labour.js        # 盒马劳动能力客户端（人员查询 / 能力配置 / 保存）
│   ├── hema-batch.js         # 盒马批次单监控客户端（production-board，只读）
│   ├── auth.js / logger.js   # 认证 / 日志
│   ├── package.json / .env
│   ├── products.json / products_s.json      # 首次导入源 / 回滚备份
│   ├── barcode-records.json / stats.json    # 旧记录备份 / 统计（仍为 JSON）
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

默认监听 `3000` 端口（可用 `PORT` 修改）。首次启动会自动创建 `logs/`、`snapshots/` 等目录、创建 `data.db`，并将 `backend/` 下的旧 JSON 数据导入数据库。

### 2. 访问前端

后端已同源托管 `frontend/` 目录，启动后直接访问：

```text
http://localhost:3000/tm.html
```

> 说明：`server.js` 除 API 与 `backend/` 静态兜底外，还会挂载上一级目录的 `frontend/`（本地开发/单机部署方便，同源调用 `/api` 无需跨域）。生产环境仍推荐由 Web 服务器（nginx / 1Panel 等）把前端域名指向 `frontend/` 目录，独立部署；此时若服务器上没有 `frontend/`，该挂载会自动失效。
>
> **API 地址自动推导**：各页面优先取 URL 参数 `?api=`，其次线上域名 `tm.yjmc.xyz` 走 `https://api.yjmc.xyz/api`，其余（IP / 局域网 / 反向代理）一律同源 `/api`。因此用 `http://<服务器IP>:3000/tm.html` 直接访问无需任何配置；跨域场景记得把访问来源加入 `ALLOWED_ORIGINS`。
>
> ⚠️ **本地调试注意**：版本号（缓存失效依据）由 `FRONTEND_URL` 抓取**远端**前端文件计算（见「部署要点」），因此直接修改本地 `frontend/` 下的 js/css **不会**改变版本号，页面自带的「发现新版本」提示也不会触发。调试时请在浏览器按 **Ctrl+Shift+R** 强制刷新，绕过前端资源的强缓存（`Cache-Control: immutable`）。

## 环境变量（`backend/.env`）

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `3000` | 服务端口 |
| `ADMIN_PASSWORD` | — | 管理口令（明文，建议改用哈希） |
| `ADMIN_PASSWORD_HASH` | — | scrypt 口令哈希（优先于明文） |
| `ALLOWED_ORIGINS` | 仅同源 | CORS 白名单，逗号分隔（IP / 局域网访问时需把来源一并加入，如 `http://8.137.63.172:40042`） |
| `FRONTEND_URL` | — | 版本检测的远端前端地址 |
| `LOGIN_MAX_FAILS` | `5` | 登录失败上限 |
| `LOGIN_LOCK_SECONDS` | `300` | 触发限流后锁定时长（秒） |
| `SESSION_TTL` | `7200` | 会话有效期（秒） |
| `SNAPSHOT_RETENTION` | `20` | 快照保留条数 |
| `SNAPSHOT_THROTTLE_SECONDS` | `300` | 单条增删改快照节流（秒） |
| `LOG_RETENTION_DAYS` | `30` | 日志保留天数 |
| `DB_FILE` | `data.db` | SQLite 数据库文件名（相对 `backend/`），可用它指向副本以隔离测试 |
| `UMS_COOKIE_URL` | `https://api.yjmc.xyz/hpe/api/ums/cookie` | 盒马 UMS cookie 接口（返回 `{cookie}`） |
| `UMS_ITEM_URL` | `https://fresh-board.hemaos.com/portalSkuInfo/listSkuInfo` | 盒马 UMS 商品查询接口（门户 SKU 列表） |
| `UMS_ITEM_PARAM` | `skuName` | 商品查询接口的关键词参数名 |
| `UMS_BARCODE_URL` | `https://ums.hemaos.com/base/itemManager/querySearchItemWithCargoOwner.json` | 条码补全接口（新门户接口不返回条码，缺失时按 skuCode 回查） |
| `UMS_REPLENISH_URL` | `https://shop.hemaos.com/replenish/listPageOfPost` | 补货单查询接口（POST JSON） |
| `UMS_REPLENISH_ORIGIN` | `https://portalpro.hemaos.com` | 补货接口的 Origin / Referer |
| `UMS_MOVE_URL` | `https://soc.hemaos.com/sameDeptMoveRecord/list` | 同部门移库记录查询接口（GET） |
| `UMS_MOVE_ORIGIN` | `https://soc.hemaos.com` | 移库接口的 Origin / Referer |
| `UMS_FLOW_URL` | `https://rest-hm.hemaos.com/bundle/http.json` | 库存流水查询接口（WDK 异步：asynRun + getAsynResult） |
| `UMS_FLOW_ORIGIN` | `https://portalpro.hemaos.com` | 流水接口的 Origin / Referer |
| `UMS_FLOW_WAREHOUSE_ID` | `24442432` | 流水查询的门店 `warehouseId` |
| `UMS_FLOW_WAREHOUSE_NAME` | `昆明盒马鲜生顺城购物中心店` | 流水查询的门店名称 |
| `UMS_FLOW_USER_ID` | `519860016` | 流水查询的用户 ID（上游必填） |
| `UMS_FLOW_MERCHANT_CODE` | `HM` | 流水查询的商户码 |
| `UMS_STOCK_URL` | `https://fresh-board.hemaos.com/stockoutOrder/findCurrentStocks` | 库存查询接口（`skuCode`+`warehouseCode`+`deptNo`） |
| `UMS_STOCK_PARAM` | `skuCode` | 库存接口的 sku 参数名 |
| `UMS_STOCK_WAREHOUSE` | `20005` | 库存接口的 `warehouseCode` |
| `UMS_STOCK_DEPT` | —（空） | **强制**指定库存接口 `deptNo`；留空则按商品的「部门」字段映射（未维护/未命中 → `540104` 其他部门）。**部门必须与商品实际所属部门一致，否则接口返回 0 条** |
| `UMS_STOCK_COOKIE` | — | 库存接口 cookie 明文（**可选覆盖**；默认回退 `UMS_COOKIE_URL` 的 cookie，该接口现已返回同时适用于 fresh-board 的会话） |
| `UMS_STOCK_COOKIE_URL` | — | 库存 cookie 接口（返回 `{cookie,backup}`；**可选**，未配 `UMS_STOCK_COOKIE` 时使用；两者都不配则回退共用 UMS cookie） |
| `UMS_LABOUR_BASE` | `https://atp-middleware.hemaos.com/portalApi` | 劳动能力接口基址 |
| `UMS_LABOUR_ORIGIN` | `https://portalpro.hemaos.com` | 劳动能力接口的 Origin / Referer |
| `UMS_USER_BASE` | `https://ums.hemaos.com` | UMS 用户中心基址（仅姓名搜索 `queryByFuzzyText`） |
| `UMS_USER_ORIGIN` | 同 `UMS_USER_BASE` | UMS 用户中心的 Origin / Referer |
| `UMS_BATCH_BASE` | `https://production-board.hemaos.com/production/workbench` | 批次单状态监控接口基址 |
| `UMS_BATCH_ORIGIN` / `UMS_BATCH_REFERER` | `https://portalpro.hemaos.com` / 其 `pages/productionSupervisorWorkbench.html` | 批次单接口的 Origin / Referer |
| `UMS_BATCH_MERCHANT_CODE` / `UMS_BATCH_SHOP_CODE` | `HM` / `20005` | 批次单查询的商户号 / 门店号 |
| `ANNOUNCE_IMG_DIR` | 1Panel 站点 uploads | 公告图片落盘目录；**支持相对路径**（相对 `backend/` 解析，便于与后端同源对外） |
| `ANNOUNCE_IMG_PUBLIC_URL` | `https://zh.yjmc.xyz/uploads` | 公告图片对外 URL 前缀；配成 `/uploads`（配合相对 `ANNOUNCE_IMG_DIR`）时图片走同源，域名 / IP 两种访问都能打开 |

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
| GET | `/api/stats/barcode-records` | 条码生成记录（鉴权，分页，`?type=standard|weight|time|zcode` 可按类型筛选） |
| GET | `/api/stats/query-records` | 库存/补货/移库/流水查询明细（鉴权，分页，`?type=stock|replenish|move|flow&keyword=`；含授权识别码 `device_code` 与备注 `device_remark`） |
| GET/PUT | `/api/features` | 功能开关：GET 公开读取，PUT 需鉴权；`{stockQuery, replenishQuery, moveQuery, flowQuery, labourQuery}` |
| POST | `/api/device-auth/claim` | 申请/获取本机四位识别码（公开，`{deviceId}`；同一设备重复调用返回同一个码） |
| GET | `/api/device-auth/status` | 查询本机授权状态（公开，`?deviceId=`，首页每 3 秒轮询） |
| GET | `/api/device-auth/list` | 本机授权列表（鉴权，含识别码 / 状态 / 备注 / 申请时间 / IP） |
| POST | `/api/device-auth/authorize` | 授权 / 取消授权 / 保存备注（鉴权，`{code, remark, authorized}`） |
| GET | `/api/logs` | 日志查询（鉴权） |
| GET | `/api/products`、`/api/products-s` | `/list` `/query` `/search` `/export` `/import` `/blacklist` `/snapshots` 等 |
| POST | `/api/products/ums-fetch` | 本地查不到时从盒马 UMS 拉取并入库（公开，`{input}` 须纯数字；IP 限流 1 次/5 秒） |
| GET | `/api/products/ums-search` | 盒马 UMS 文本检索，返回候选商品列表（公开，`?keyword=&limit=`；IP 限流 1 次/5 秒） |
| GET | `/api/products/ums-stock` | 盒马 UMS 库存查询，返回库存数据（公开，`?input=`；只读不写库；IP 限流 1 次/5 秒） |
| GET | `/api/products/ums-replenish` | 盒马补货单查询（公开，`?input=&from=&to=&status=`，日期区间与状态均为可选，缺省今天 + `100,300,900`；`status=11` 表示已下发任务状态；只读不写库；IP 限流 1 次/5 秒） |
| GET | `/api/products/ums-move-records` | 盒马同部门移库记录（公开，`?input=&from=&to=&fromLoc=&toLoc=&pageNo=&pageSize=`，日期缺省今天，库位可选；按操作时间筛选，只读不写库；IP 限流 1 次/5 秒） |
| GET | `/api/products/ums-flow-records` | 盒马库存流水（公开，`?input=&from=&to=&cabinet=&actionType=&orderType=&planOrderType=&pageNo=&pageSize=`，日期缺省今天、库位可空；`actionType`=业务活动类型（0 全部）、`orderType`=操作单类型数字码、`planOrderType`=需求单类型字符串码；只读不写库；IP 限流 1 次/5 秒） |
| GET | `/api/products/ums-records` | UMS 补录记录（鉴权，`?page=&pageSize=&keyword=`） |
| GET | `/api/labour/query` | 劳动能力人员查询（需本机授权，`?name=&pageNo=&pageSize=&includeInactive=1`；默认过滤离职人员，`includeInactive=1` 时返回并带回 `hiddenInactive` 隐藏数；按设备限流 1 次/5 秒） |
| GET | `/api/labour/groups` | 分组列表（需本机授权，返回姓名组 / 能力组 / 快速切换规则） |
| POST | `/api/labour/groups` | 新增分组（需本机授权，`{type:'name'\|'cap'\|'switch', name, data}`） |
| PUT | `/api/labour/groups/:id` | 修改分组（需本机授权，`{name, data}`；`data` 可含等级能力 `levels`） |
| POST | `/api/labour/groups/reorder` | 分组排序（需本机授权，`{type:'switch', ids:[...]}`，按数组顺序重写 `sort`；快速切换选项上移/下移使用） |
| DELETE | `/api/labour/groups/:id` | 删除分组（需本机授权） |
| POST | `/api/labour/group-query` | 姓名组批量查询（需本机授权，`{names:[...], includeInactive?}`，最多 30 人；服务端串行查询并按姓名缓存 3 分钟） |
| GET | `/api/labour/fuzzy-users` | 姓名搜索（需本机授权，`?name=`；转发 UMS 用户中心 `queryByFuzzyText`，输入时返回同名下拉候选，点选后查劳动能力；服务端缓存 3 分钟） |
| GET | `/api/labour/configs` | 一级能力配置（需本机授权，**当天缓存**：每天首次请求时获取，`?refresh=1` 强制刷新；配置类加载不限流） |
| POST | `/api/labour/sub-capacities` | 批量查询子能力（需本机授权，`{codes:[...]}`；当天缓存，不限流） |
| POST | `/api/labour/capacity/:laborId` | 保存某人的劳动能力（需本机授权，`{capacities:[...]}`；同一设备 3 秒 1 次） |
| POST | `/api/labour/capacity-batch` | 批量保存劳动能力（需本机授权，`{items:[{laborId,capacities}]}`，最多 30 人/次；姓名组快速切换使用；独立限流桶 600ms，与单人限流互不影响） |
| GET | `/api/labour/level-configs` | 等级能力配置（需本机授权，如「边拣边播组包上限」及可选值；**当天缓存**，`?refresh=1` 强制刷新；不限流） |
| POST | `/api/labour/level-capacity/:laborId` | 保存某人的等级能力（需本机授权，`{levelCapacities:[{code,value:{name,value}}]}`；服务端按配置自动补齐 `name`；批量应用加 `?batch=1` 使用独立限流桶） |
| GET | `/api/labour/logs` | 劳动能力修改记录（鉴权，`?page=&pageSize=&keyword=`；含能力增删与等级变更明细） |
| GET | `/api/batch/orders` | 批次单状态监控（需本机授权，`?refresh=1` 跳过缓存；只读，服务端缓存 15 秒） |
| GET | `/api/batch/orders/:batchOrderNo` | 批次拣货单 / SKU 明细（需本机授权，`?refresh=1`；只读，服务端缓存 15 秒） |
| GET | `/api/batch/pick-status` | 拣货状态监控统计（需本机授权，`?refresh=1` 跳过缓存；口径与工作台「拣货状态监控」一致，服务端缓存 10 秒） |
| GET | `/api/batch/history` | 历史批次列表（需本机授权，`?page=&pageSize=&picker=&packer=&orderNo=&tunnel=`；后端归档、每天 04:00 清空） |
| GET/POST | `/api/batch/poll/status`、`/api/batch/poll/resume` | 批次获取轮询状态 / 手动恢复（鉴权；Cookie 失效超过 1 天时自动关闭获取） |

完整接口清单可在运行后查看服务启动日志，或打开 `frontend/api-debug.html` 调试。

## 数据与持久化

- 业务数据的唯一持久化层是 `backend/data.db`（SQLite，WAL 模式），包含 `products`（商品）、`blacklist`（导入黑名单）、`barcode_records`（生成记录，上限 5000）、`announcements`（公告）、`ums_records`（盒马 UMS 补录记录）、`query_logs`（库存/补货/移库/流水查询明细，含识别码与备注，上限 5000）、`device_auth`（本机授权，四位识别码 + 备注）、`labour_groups`（劳动能力分组：姓名组 / 能力组 / 快速切换规则）、`labour_logs`（劳动能力修改记录，上限 5000）、`meta`（元数据）十张表。
- **首次启动**时若库中对应数据为空，会自动从 `backend/` 下的旧 JSON 导入（`products.json`、`products_s.json`、`*-blacklist.json`、`barcode-records.json`、`announcement.json`）；导入后这些 JSON 保留作为**回滚备份**，不再被写入。
- 写操作同步落库（事务保证），查询仍走内存索引，因此响应速度不受数据库影响。
- `stats.json`（使用量统计）与 `snapshots/*.json`（商品快照）仍为 JSON 文件；统计沿用 2 秒防抖 + `.tmp` rename 原子写。
- 商品快照保存在 `backend/snapshots/`（保留最近 20 条，路由已拦截禁止直接访问）。
- 日志保存在 `backend/logs/`，按天轮转，默认保留 30 天。
- `data.db-wal` / `data.db-shm` 是 SQLite 运行时临时文件，已加入 `.gitignore`；备份/迁移直接拷贝 `data.db` 即可（建议先停服或执行 WAL checkpoint）。

## 部署要点

线上为前后端分域名形态，示例：

- 前端：`https://tm.yjmc.xyz` → 指向 `frontend/` 目录
- 后端：`https://api.yjmc.xyz/api` → `cd backend && node server.js`
- 版本检测通过 `FRONTEND_URL` 抓取远端前端文件计算哈希（未配置或抓取失败时回退本地 `frontend/` 文件），变更后经 SSE 推送给在线用户；本地开发改前端时版本号不变，需手动强刷（见「快速开始」）
- 同源形态同样可用：后端直接托管 `frontend/`，用 `http://<服务器IP>:<PORT>/tm.html` 访问即可（前端自动推导为同源 `/api`，记得把来源加入 `ALLOWED_ORIGINS`）
- 页面 HTML 版本哈希在 HTTP 明文（非安全上下文，无 `crypto.subtle`）下由内置的纯 JS SHA-256 计算，IP 访问也能正常显示页面版本；「发现新版本」弹窗样式由 `common.js` 内联注入，不依赖 `style.css`
