# 盒马商品条码生成器 Plus

门店自用的商品条码 / 二维码 / 折扣码生成与数据管理系统。前端为纯静态页面，后端为 Node.js + Express 服务，业务数据以 **SQLite**（better-sqlite3）持久化，无需额外部署数据库服务。

- 文档更新：**2026-12-13**（页面/接口版本号以 `/api/version` 返回的文件内容哈希为准，右下角实时显示）
- 前后端分离目录：`frontend/`（浏览器端）与 `backend/`（Node 服务端）

## 功能特性

- **码生成**：标准条码、重量条码、时间条码、折扣码（Z 码）；每条记录支持**条码 / 二维码**双格式切换（偏好本地记忆）。
- **扫码输入**：浏览器摄像头扫码（ZXing）。
- **商品数据管理**：普通 / 散称两套数据集，字段为 条码 / 编码 / 名称 / **部门（`deptName`，可空、手工维护）**，支持增删改查、搜索分页、导入导出（JSON / Excel / CSV）、快照回滚。
- **盒马 UMS 补录**：本地库查不到且输入为纯数字时，可在生成页一键从盒马 UMS 拉取商品并自动入库；条码框下拉与商品名称框下拉（支持名称文本检索）也提供入口，选中候选即补录入库。补录成功与失败记录在数据管理页「UMS 补录记录」中查看（该区块仅在普通商品数据集下显示）。
- **导入黑名单**：条码 / 编码精确匹配、名称模糊匹配；命中项在**增量合并**时跳过（全量替换时忽略黑名单）。
- **劳动能力管理**：按姓名 / 姓名组查询人员并勾选保存劳动能力，支持**等级能力**（如「边拣边播组包上限」）、常用能力置顶与其他能力折叠、能力组 / 快速切换规则（可配等级能力、可排序）、姓名组批量应用；修改明细写入 `labour_logs`，可在数据管理页查看。需本机授权（四位识别码）。页面顶部为「劳动能力 / 班组状态」双页签，班组状态以内嵌页方式并入（见下）。
- **班组工作状态**：展示生产看板在岗人员的**工作状态**（状态列可点「查状态」单独取上游实时状态、操作列提供「小休 / 工作中」两个按钮；另含**非生产状态**卡片：小休 / 离开人数、已持续时长、最后工种与当前工种分布，来自 data-fucker 看板 `queryStaffConfig` + `queryStaffStatus`）（作业中 / 打包中 / 派单未领取 / 派单已领取 / 空闲 / 小休）与状态时长，支持**一键切换「小休 / 工作中」**（真实调用上游 `adjustWorkerState`，二次确认弹窗 + 服务端 `[staff]` 审计日志）；每次修改成功写入 `staff_logs`（人员、状态前值 → 后值、操作设备与 IP），可在「数据管理 → 班组状态修改记录」或统计页操作日志查看；默认 **15 秒自动刷新**（页面右上角开关可关，选择本机记忆），点「刷新」强制穿透缓存；姓名可点开小弹窗查看 `GCUID`，鼠标悬停「分区 / 工种」弹出全量清单（含被 `+N` 折叠项与编码）；仅统计本次返回人员，未返回人员单独标记。需本机授权。
- **班组数据合并与长期存档**：把 `getPickOrderWorkStatusList`（工作状态）+ `getDispatchRecoverIndicators`（回收率 / 派单回收）+ `getWorkResources`（人员资源）三份名单按 `groupCompanyUserId` 去重合并（三份名单互有缺口，缺任一份都会漏人）；合并结果与状态变更持久化到 SQLite：**每次取到数据后更新**「每人最新状态」快照，状态变化记一条事件（保留 60 天）；**「以前返回过、本次没返回」的人员保留 7 天**并标记「未返回」（仍可改状态，确认框会提示状态为最后已知）；上游失败时自动回落存档并在页面提示「⚠ 上游失败，显示的是存档」；首屏先用 `?persisted=1` 读存档秒开，再拉实时数据覆盖。
- **批次单状态监控**：只读展示批次单（状态分组标签、批次/波次单号、任务组、合流情况、待拣货/拣货中分区、**拣货剩余时间 / 出库SLA剩余时间**进度条、取消时间/环节、批次作业时长），支持历史批次**合流情况筛选**与**一键补全打包人**（队列每 1~2 分钟补一条）、批次/波次号与作业时长筛选、**拣货员 / 打包人 / 对应滑道筛选与一键清空**、30 秒自动刷新；点击批次号查看「批次单 → 拣货单 → SKU」明细流程（深色底弹窗）；**所有容器号（如 `X000746`）可点击生成 CODE-128 条码**（含历史批次「对应容器」列，点容器号不会误开明细）。需本机授权。
- **按商品查批次**：批次监控页输入**商品编码**（如 `137548002`）→ 后端直接查 UMS `listPickOrderForB2C.json`（`itemCode` 过滤，按日期范围分页）→ 按 `batchOrderCode` 汇总成批次列表；命中批次若还在实时列表里，可一键套用到表格筛选，并标注「实时列表中」/拣货超时/挂起。**不扫描批次明细**；依赖拣货效率系统的 UMS 登录态（过期需重新同步 Cookie）
- **历史批次**：后端归档「刚消失」的批次（独立库 history.db，保留 3 天）。**默认只显示当天**归档，往期（昨天/前天）在批次监控页的「归档日期」下拉里手动调取；表内可按批次/波次单号、拣货员、打包人、对应滑道、**容器号**服务端筛选 + 分页（**姓名支持拼音**：首字母 `yjc`、全拼 `yangjiachen`、混合 `yangjc` 都能匹配「杨嘉晨」，多音字任一读音均可；拣货员覆盖「待拣货 / 拣货中 / 对应拣货容器」三列，打包人只看「打包人」列）；上游已查不到明细的归档批次，点开用归档快照兜底展示（概要不含 SKU）。
- **拣货状态统计条**：同源展示于三处——批次监控页（`batch.html`）顶部与油猴脚本内展示「前场 / 后场 × 待组包 / 组包中 / 待拣货 / 待拣未下 / 拣货中」（待拣货 >10 橙、>18 红、≥20 闪烁；「待拣未下」仅在 >0 时显示）；首页「版本」下方只显示「待拣货 / 拣货中」（>10 橙、>16 红、>20 红加粗）；**点击首页统计条跳转「批次单状态监控」页**（`batch.html`；末尾 ⟳ 只刷新数据、5 秒节流并转一圈反馈），批次页里可看筛选、明细与「需要注意」告警。
- **拣货效率（统计条右侧）**：在「前场 / 后场」统计条同一排显示当天拣货效率（取「拣货效率系统」`/api/latest` 的 `totals` 与前/后场 `byJobType`），形如 `[效率 前59.6 后231.5 行/时 18:01]`——与统计条同款胶囊样式、颜色克制不改原色；数字右侧按**最近一次真实变化**显示绿 ▲ / 红 ▼（数值相同不更新，箭头保留上次方向），末尾 10.5px 小字是**数据时间**（数据集覆盖时段的结束时刻）。
  **单击**只刷新快照（读 `/api/latest`，不触发上游取数）；**双击**触发上游**增量**取数（`incremental: true`，遇到整页已入库即停、`mode=merge` 只补新增），每 5 秒查进度、完成即自动刷新；失败会弹窗并写进 title，胶囊上显示红色「取数失败」（30 秒后消失）。效率上游跟随「接口地址」自动在 **IP**（`http://8.137.63.172:3001/api`）与 **域名**（`https://api.yjmc.xyz/hpe/api`）之间切换。
- **拣货超时告警**：状态为「拣货中」且批次下任一拣货单作业时长 > 8 分钟时，统计条右侧显示「需要注意 N」气泡，点击只看命中批次、再次点击恢复。
- **浏览器脚本（油猴）**：`userscript/选中文本生成条码For Hema(拖拽跟随) CODE-128.js`（条码 + 拣货效率同步 + 批次单增强三合一，装它一个即可）与 `frontend/userscript/production-workbench-batch-enhance.user.js`（批次增强独立版）；支持 UMS 页面取数回传、工作台内嵌 iframe、Cookie 失效自动读取并推送后端（1 小时内最多自动重试一次）。
    历史批次面板带「归档日期：今天 / 昨天 / 前天」切换与「商品编码」查询，空列表时也会显示日期入口（保留 3 天）。
    筛选行支持**拣货员 / 打包人（中文或拼音首字母·全拼·混合）/ 批次号 / 滑道 / 容器尾号 / 商品编码**；商品编码点「查」→ 调 `/api/batch/by-item` 拿命中的批次号集合，直接筛「历史批次」列表与工作台表格（不新建视图），与其它筛选可叠加。
- **公告系统**：多公告，支持顶部横幅与强提醒弹窗，可上传图片。
- **功能开关**：管理页可分别关闭「库存查询 / 补货查询 / 移库查询 / 流水查询 / **后备任务** / **流水·同档口移库跳转** / 劳动能力 / 班组状态」，另有两个班组数据源开关（指标接口 / 资源接口）；关闭后对应入口隐藏、相关接口一律返回 `403 feature-disabled`，保存后同浏览器的其他页面即时同步（BroadcastChannel），其他设备最久 1 分钟生效。
- **统计与日志**：使用量看板，访问 / 操作 / 错误三类日志按天轮转并可检索。
- **版本更新推送**：SSE 实时推送 + 45 秒轮询兜底，提示用户刷新加载新版本。

> 文档索引：`README.md`（本文，功能/接口/部署）、`ARCHITECTURE.md`（架构与实现细节）、`使用手册.md`（面向使用者的操作步骤）、`CHANGELOG.md`（按日期记录的变更）。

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
│   ├── labour.html / labour.js / labour.css # 劳动能力查询 / 修改（含「班组状态」页签）
│   ├── staff.html / staff.js / staff.css    # 班组工作状态（可单独访问，也可被劳动页内嵌）
│   ├── batch.html / batch.js / batch.css    # 批次单状态监控（只读）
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
│   ├── hema-staff.js         # 盒马班组工作状态客户端（三源合并 + 查询 + 改状态 + SQLite 存档）
│   ├── hema-storehouse.js    # 盒马仓储查询客户端（后备任务 queryBack2BackTaskPage）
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
| `HISTORY_DB_FILE` | `history.db` | **批次历史独立库**（相对 `backend/` 或绝对路径）；历史归档写在单独的 `.db`，不占用主库 |
| `HISTORY_KEEP_DAYS` | `3` | 历史批次保留天数，按归档时间每小时滚动清理 |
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
| `UMS_BATCH_BASE` | `https://production-board.hemaos.com/production/workbench` | 批次单状态监控接口基址（「班组工作状态」模块同样复用 `UMS_BATCH_BASE` / `UMS_BATCH_ORIGIN` / `UMS_BATCH_MERCHANT_CODE` / `UMS_BATCH_SHOP_CODE`） |
| `UMS_BATCH_ORIGIN` / `UMS_BATCH_REFERER` | `https://portalpro.hemaos.com` / 其 `pages/productionSupervisorWorkbench.html` | 批次单接口的 Origin / Referer |
| `UMS_BATCH_MERCHANT_CODE` / `UMS_BATCH_SHOP_CODE` | `HM` / `20005` | 批次单查询的商户号 / 门店号 |
| `ANNOUNCE_IMG_DIR` | 1Panel 站点 uploads | 公告图片落盘目录；**支持相对路径**（相对 `backend/` 解析，便于与后端同源对外） |
| `ANNOUNCE_IMG_PUBLIC_URL` | `https://zh.yjmc.xyz/uploads` | 公告图片对外 URL 前缀；配成 `/uploads`（配合相对 `ANNOUNCE_IMG_DIR`）时图片走同源，域名 / IP 两种访问都能打开 |
| `PICKING_EFFICIENCY_API` | `https://api.yjmc.xyz/hpe/api` | 拣货效率系统**域名侧**地址（`/latest`、`/ums/fetch`、`/ums/result`、`/ums/config` 挂在该前缀下） |
| `PICKING_EFFICIENCY_API_IP` | `http://8.137.63.172:3001/api` | 拣货效率系统**IP 侧**地址；插件「接口地址」切到 IP 时自动使用 |
| `UMS_BACKUP_TASK_URL` | `https://shop-portal.hemaos.com/router/queryBack2BackTaskPage` | 后备任务查询接口（**POST**，默认已可直连） |
| `UMS_BACKUP_TASK_PARAMS` | 空 | 后备任务接口固定参数 JSON，如 `{"warehouseCode":"..."}` |
| `UMS_TASKSTAT_URL` | `https://production-board.hemaos.com/nonprodBoard/queryTaskStat` | 拣货状态统计（前场/后场 × 状态，供统计条） |
| `UMS_TASKQTY_URL` | `https://production-board.hemaos.com/production/workbench/listTaskQty` | 任务统计（按状态任务数量） |
| `UMS_ITEM_SEARCH_URL` | `https://ums.hemaos.com/base/itemManager/querySearchItemWithCargoOwner.json` | 按商品检索（编码 / 名称 / 条码，供「按商品查批次」） |
| `UMS_PICK_ORDER_URL` | `https://ums.hemaos.com/out/PickOrderManager/listPickOrderForB2C.json` | 按商品编码反查批次（拣货单接口） |
| `UMS_B2C_BATCH_URL` | `https://ums.hemaos.com/out/b2cBatchOrderManager/listB2cBatchOrder.json` | B2C 打包单补全（历史批次缺字段回查） |
| `BATCH_POLL_INTERVAL_MS` | `30000`（最小 `10000`） | 后端批次列表后台轮询间隔（`hema-batch.js`） |
| `BATCH_POLL_DISABLED` | 空（`1` 关闭） | 置 `1` 关闭后端后台轮询（仅靠前端触发） |
| `BACKFILL_WINDOW_HOURS` | `0`（关闭） | 历史批次补全窗口（小时）；`0` 表示不自动补全 |
| `STAFF_CONFIG_URL` | `https://data-fucker.hemaos.com/productionBoard/queryStaffConfig` | 班组非生产状态配置（`hema-staff.js`） |
| `STAFF_STATUS_URL` | `https://data-fucker.hemaos.com/productionBoard/queryStaffStatus` | 班组工作状态 / 非生产状态（`hema-staff.js`） |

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
| GET | `/api/stats/barcode-records` | 条码生成记录（鉴权，分页，`?type=standard\|weight\|time\|zcode` 可按类型筛选） |
| GET | `/api/stats/query-records` | 库存/补货/移库/流水查询明细（鉴权，分页，`?type=stock\|replenish\|move\|flow&keyword=`；含授权识别码 `device_code` 与备注 `device_remark`） |
| GET/PUT | `/api/features` | 功能开关：GET 公开读取，PUT 需鉴权；`{stockQuery, replenishQuery, moveQuery, flowQuery, backupQuery, flowMoveJump, labourQuery, staffQuery, staffIndicators, staffResources}`。`staffQuery` 关闭时首页与劳动页的班组入口隐藏、`/api/staff/*` 一律 403；`staffIndicators` / `staffResources` 控制班组是否额外调用指标 / 资源接口（默认关闭＝基础模式，只取工作状态） |
| POST | `/api/device-auth/claim` | 申请/获取本机四位识别码（公开，`{deviceId}`；同一设备重复调用返回同一个码） |
| GET | `/api/device-auth/status` | 查询本机授权状态（公开，`?deviceId=`，首页每 3 秒轮询） |
| GET | `/api/device-auth/list` | 本机授权列表（鉴权，含识别码 / 状态 / 备注 / 申请时间 / IP） |
| POST | `/api/device-auth/authorize` | 授权 / 取消授权 / 保存备注（鉴权，`{code, remark, authorized}`） |
| GET | `/api/logs` | 日志查询（鉴权） |
| GET | `/api/products`、`/api/products-s` | `/list` `/query` `/search` `/export` `/import` `/blacklist` `/snapshots` 等 |
| POST | `/api/products/ums-fetch` | 本地查不到时从盒马 UMS 拉取并入库（公开，`{input}` 须纯数字；IP 限流 1 次/3 秒） |
| GET | `/api/products/ums-search` | 盒马 UMS 文本检索，返回候选商品列表（公开，`?keyword=&limit=`；IP 限流 1 次/3 秒） |
| GET | `/api/products/ums-stock` | 盒马 UMS 库存查询，返回库存数据（公开，`?input=`；只读不写库；IP 限流 1 次/3 秒） |
| GET | `/api/products/ums-replenish` | 盒马补货单查询（公开，`?input=&from=&to=&status=`，日期区间与状态均为可选，缺省今天 + `100,300,900`；`status=11` 表示已下发任务状态；只读不写库；IP 限流 1 次/3 秒） |
| GET | `/api/products/ums-move-records` | 盒马同部门移库记录（公开，`?input=&from=&to=&fromLoc=&toLoc=&pageNo=&pageSize=`，日期缺省今天，库位可选；按操作时间筛选，只读不写库；IP 限流 1 次/3 秒） |
| GET | `/api/products/ums-flow-records` | 盒马库存流水（公开，`?input=&from=&to=&cabinet=&actionType=&orderType=&planOrderType=&pageNo=&pageSize=`，日期缺省今天、库位可空；`actionType`=业务活动类型（0 全部）、`orderType`=操作单类型数字码、`planOrderType`=需求单类型字符串码；只读不写库；IP 限流 1 次/3 秒） |
| GET | `/api/products/ums-records` | UMS 补录记录（鉴权，`?page=&pageSize=&keyword=`） |
| GET | `/api/labour/query` | 劳动能力人员查询（需本机授权，`?name=&pageNo=&pageSize=&includeInactive=1`；默认过滤离职人员，`includeInactive=1` 时返回并带回 `hiddenInactive` 隐藏数；按设备限流 1 次/3 秒） |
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
| GET | `/api/batch/efficiency` | 拣货效率（需本机授权）：取「拣货效率系统」`/api/latest` 的 `totals`（rows / hours / eff / persons）、前/后场 `byJobType`、`period` 数据时间；`?src=ip\|domain` 选择上游地址，服务端按 src 各缓存 60 秒，`?refresh=1` 强制刷新 |
| POST | `/api/batch/efficiency/fetch` | 触发「拣货效率系统」取数（需本机授权，转发 `POST /api/ums/fetch`）：`{startDate,endDate,incremental}`（插件传 `incremental:true` 走增量），`?src=ip\|domain`；成功 202 → 清该侧效率缓存；上游冷却/错峰 429 原样透传 |
| GET | `/api/batch/efficiency/progress` | 取数进度（需本机授权）：同时返回上游 `/ums/result`（手动任务结果）与 `/ums/config` 的 `auto`（自动任务状态 / 下次时间 / 条数） |
| GET | `/api/batch/by-item` | 按商品编码查批次（需本机授权，`?code=137548002&startDate=&endDate=`）：直接查 UMS `listPickOrderForB2C`（`itemCode` 过滤），按 `batchOrderCode` 汇总；结果缓存 60 秒 |
| GET | `/api/batch/by-sku`（备用：扫描实时批次明细） | 按商品查批次（需本机授权，`?q=商品编码或名称`；只扫当前筛选结果里的批次（`nos=` 显式指定，最多 120 个），并发 3、结果缓存 60 秒；命中后直接把返回的批次应用到列表筛选） |
| GET | `/api/batch/orders/:batchOrderNo` | 批次拣货单 / SKU 明细（需本机授权，`?refresh=1`；只读，服务端缓存 15 秒） |
| GET | `/api/batch/pick-status` | 拣货状态监控统计（需本机授权，`?refresh=1` 跳过缓存；口径与工作台「拣货状态监控」一致，服务端缓存 10 秒） |
| POST | `/api/barcode-feedback` | 扫码失败反馈提交（公开，输入/条码/编码/名称/部门/备注，同 IP 3 秒限流） |
| GET/POST/DELETE | `/api/barcode-feedback` | 反馈列表 / 编辑 / UMS 重取 / 状态维护（需管理员） |
| GET | `/api/batch/task-stat` | 非生产看板任务统计（补货 / 预留 / 后补后，待派工与作业中单数；上游 `production-board/nonprodBoard/queryTaskStat`，缓存 10 秒，需本机授权） |
| GET | `/api/batch/history` | 历史批次列表（需本机授权，`?page=&pageSize=&picker=&packer=&orderNo=&tunnel=&container=&day=`（`picker`/`packer` 支持中文或拼音首字母，如 `yjc`）；**`day` 缺省=当天**，`YYYY-MM-DD` 可调取保留期内其它天；后端归档、独立库 history.db、保留 3 天） |
| GET/POST | `/api/batch/poll/status`、`/api/batch/poll/resume` | 批次获取轮询状态 / 手动恢复（鉴权；Cookie 失效超过 1 天时自动关闭获取） |
| GET | `/api/staff/indicators` | 班组人员工作状态（需本机授权；`?refresh=1` 跳过 10 秒内存缓存，`?persisted=1` 只读本地存档秒开；上游失败自动回落存档并回 `stale=true` + `savedAt`） |
| GET | `/api/staff/non-production` | 非生产状态（需本机授权，`?refresh=1`）：转发 data-fucker 看板 `POST /productionBoard/queryStaffConfig`（全员当前状态 + 状态时长 + 最后工种）与 `GET /productionBoard/queryStaffStatus`（按工种分组），返回 `{counts:{total,working,notWorking,leave}, items[], byTask[]}`；服务端缓存 15 秒 |
| GET | `/api/staff/fuzzy-users` | 班组名单里搜不到姓名时，用 UMS `queryByFuzzyText` 模糊搜索（`?name=`，返回 name / 工号 key / GCUID，GCUID = code 去掉前缀 `acc`）；班组页会把这些人的**黄色行**直接插到列表里（带 UMS 标记、工号、GCUID），可「查状态」 |
| GET | `/api/staff/status/:id` | 单人工作状态（需本机授权，返回 `1` 工作中 / `0` 小休） |
| POST | `/api/staff/state` | 修改某人工作状态（需本机授权，`{groupCompanyUserId, userState, name?, beforeStatus?, beforeStatusText?}`；真实调用上游 `adjustWorkerState`，成功后清缓存、写 `staff_logs` 修改记录与系统操作日志） |
| GET | `/api/staff/logs` | 班组状态修改记录（鉴权，`?page=&pageSize=&keyword=&userId=`；含人员、状态前值 → 后值、操作设备与 IP） |
| GET | `/api/staff/history` | 最近的工作状态变更（需本机授权，`?limit=`；来自存档，事件保留 60 天） |
| GET | `/api/storehouse/status` | 仓储查询（后备任务）状态（公开）：接口是否已配置、参数提示 |
| GET | `/api/storehouse/:kind` | 仓储查询（`kind=backup` 后备任务，需本机授权）：`?skuCode=&drawOperatorId=&from=&to=&pageIndex=&pageSize=`（`pageSize` ≤ 100，页面固定 100、不分页）；日期缺省昨天~今天；受 `backupQuery` 开关控制（关闭 403） |

效率上游跟随「接口地址」切换：`?src=ip` → `http://8.137.63.172:3001/api`，`?src=domain`（默认）→ `https://api.yjmc.xyz/hpe/api`；可用环境变量 `PICKING_EFFICIENCY_API`（域名侧）与 `PICKING_EFFICIENCY_API_IP`（IP 侧）覆盖。

完整接口清单可在运行后查看服务启动日志，或打开 `frontend/api-debug.html` 调试。

## 数据与持久化

- 业务数据的唯一持久化层是 `backend/data.db`（SQLite，WAL 模式），包含 `products`（商品）、`blacklist`（导入黑名单）、`barcode_records`（生成记录，上限 5000）、`announcements`（公告）、`ums_records`（盒马 UMS 补录记录）、`query_logs`（库存/补货/移库/流水查询明细，含识别码与备注，上限 5000）、`device_auth`（本机授权，四位识别码 + 备注）、`labour_groups`（劳动能力分组：姓名组 / 能力组 / 快速切换规则）、`labour_logs`（劳动能力修改记录，上限 5000）、`staff_snapshot`（班组人员最新工作状态，含首次出现 / 最后同步时间）、`staff_status_event`（班组工作状态变更事件，保留 60 天）、`staff_logs`（班组状态修改记录，上限 5000）、`meta`（元数据）十三张表。
- **班组存档**：每次从上游取到数据后按 `groupCompanyUserId` upsert `staff_snapshot`（「指标接口」关闭时指标列用 `COALESCE` 保留历史值，重开即恢复），状态变化写入 `staff_status_event`；60 天前的事件与 30 天未再出现的存档人员自动清理，单店百余号人时数据量约几 MB 量级。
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
- 「班组工作状态」有两种入口：单独访问 `staff.html`（带完整页头与返回主页链接），或被 `labour.html` 以 `iframe` 内嵌为「班组状态」页签（`staff.html?embed=1`，此时隐藏页头、标题与页脚说明，并跳过 `common.js` 的公告弹窗，避免与父页面重复）；`WATCHED_FILES` 已包含 `staff.html/.js/.css`，改完自动参与版本哈希与刷新提示




## 油猴脚本（生产工作台增强）

| 脚本 | 说明 |
|---|---|
| `userscript/选中文本生成条码For Hema(拖拽跟随) CODE-128.js` | **三合一**：条码（拖拽/选中生成）+ 拣货效率同步 + 批次单增强，**装它一个即可** |
| `frontend/userscript/production-workbench-batch-enhance.user.js` | 批次单增强**独立版**（不含条码模块，容器号条码用页面自带 JsBarcode 兜底渲染） |

- 当前版本：三合一 **V6.00**、独立版 **1.10.46**；更新方式仍是「复制脚本内容 → Tampermonkey 里覆盖粘贴 → 保存」，保存后刷新工作台页面生效。
- 设置入口：工作台右下角「批次增强」按钮 / 油猴菜单，设置卡内 11 个开关：

  `历史批次` · `秒级走时` · `拣货统计条` · `拣货效率` · `效率涨跌箭头` · `双击效率取数` · `容器号条码` · `人员/滑道筛选` · `明细显示容器号` · `深色主题跟随` · `超时告警`

- **拣货效率**：统计条右侧同款胶囊 `[效率 前59.6 后231.5 行/时 18:01]`；数字右侧按**最近一次真实增减**显示绿 ▲ / 红 ▼（数值相同不更新、箭头保留上次方向），末尾小字为数据时间；**单击**刷新快照、**双击**增量取数（见下）；失败会弹窗并在胶囊上显示红色「取数失败」。
- **取数（双击效率）**：调用 `/api/batch/efficiency/fetch`，固定 `incremental: true`（增量：遇到整页已入库即停、`mode=merge` 只补新增，不替换当天数据），每 5 秒查进度、完成自动刷新，失败原因写进 title。
- **接口地址**：设置卡可一键在 **IP**（`http://8.137.63.172:40042/api`，默认）与 **域名**（`https://api.yjmc.xyz/api`）间切换；效率上游会跟着切（IP → `http://8.137.63.172:3001/api`）。
- **深色主题**：表格、筛选框、统计条、设置卡、容器号条码都跟随工作台深色；「清空筛选 / 查」在深色下不再照搬原生浅色按钮——按**页面实际底色**判定（不依赖主题类，也不依赖能否找到原生「查询」按钮），只继承原生尺寸，深色只改背景与边框（`#1f1f1f`/`#434343`），**文字颜色不复制原生按钮**（浅色 `#4e7ef5` / 深色 `#7fa4ff`，与「查」一致），有筛选时的红色高亮仍然优先；设置卡自身带 `hep-dark`，浮层面板（ShadowRoot）/ 跨文档挂载也生效。
- **容器号条码**：插件接管区域内的容器号（`X000746` 这类）可点击生成 CODE-128——含实时/历史表格容器单元格、批次明细弹窗「拣货」下方容器号；**颜色字号完全继承原单元格**（不改色），仅悬停时提示；关闭「容器号条码」开关会立即还原成纯文字。

## 后备任务（仓储查询）

首页「库存查询」区域新增「后备任务」按钮（与库存 / 补货 / 移库 / 流水同排），点开后再点「查询」才请求上游（与补货查询一致的手动查询 + 缓存行为）。

| 参数 | 说明 |
|---|---|
| `skuCode` | 商品编码，可选 |
| `drawOperatorId` | 领取人 ID，可选 |
| `from` / `to` | 需求日期区间，缺省「昨天 ~ 今天」 |
| `pageIndex` / `pageSize` | `pageSize` 最大 100；页面固定 `pageSize=100`、**不分页** |

- 上游：`POST https://shop-portal.hemaos.com/router/queryBack2BackTaskPage`（可用 `UMS_BACKUP_TASK_URL` / `UMS_BACKUP_TASK_PARAMS` 覆盖）
- 后台接口：`GET /api/storehouse/backup`（需本机授权，受功能开关 `backupQuery` 控制，关闭返回 403）；`GET /api/storehouse/status` 查看是否已配置
- 页面行为：同一商品 + 同一日期区间再次打开直接复用内存缓存（命中缓存时底部出现「刷新」按钮）；结果按「补出柜位 → 数量 / 应补数量 → 补入柜位」卡片展示，其余字段折叠为「展开其余 N 条」

## 功能开关（管理页）

`库存查询` · `补货查询` · `移库查询` · `流水查询` · **`后备任务`** · **`流水·同档口移库跳转`** · `劳动能力` · `班组状态` · `班组状态·指标接口` · `班组状态·资源接口`

- 关闭后首页隐藏对应入口，相关接口一律 403 `feature-disabled`；保存后同浏览器其它页面经 `BroadcastChannel` 立即同步（其它设备最久 1 分钟）
- `后备任务` 关闭：按钮隐藏 + `/api/storehouse/backup` 返回 403
- `流水·同档口移库跳转` 关闭：流水结果里的「同档口移库」退回普通文本（仅影响跳转，不影响流水数据）

## 变更记录（2026-12-13）

- **拣货状态统计条**：批次页 / 工作台统计条按 **前场 / 后场 × 待组包·组包中·待拣货·待拣未下·拣货中** 显示单数（15 秒刷新），「待拣货」>10 橙 / >18 红 / ≥20 红色闪烁，「待拣未下」仅在 >0 时显示。
- **拣货超时告警（8 分钟）**：批次下任一拣货单作业时长 > 8 分钟时，统计条右侧出现「需要注意 N」气泡，点击只看命中批次、再次点击恢复；详情时长只在明细接口返回，故对「拣货中」批次做预热（30 秒缓存 + 并发 3 + 200ms 防抖）。
- **历史批次归档与补全**：批次列表后端定时归档到独立库 `history.db`（保留 `HISTORY_KEEP_DAYS` 天），支持按归档日 / 批次号 / 拣货员 / 打包人（含拼音）/ 滑道 / 容器号 / 合流情况筛选；缺打包人的归档走补全队列（UMS 打包单回写，纯后场直接用容器拣货人）。
- **扫码失败反馈**：生成页生成条码后新增「无法扫码」按钮（提交写入 `barcode_feedback`，同 IP 3 秒限流、重复反馈合并）；数据管理页可筛选 / 编辑商品 / UMS 重取 / 标记修复。
- **班组状态合并非生产状态**：`queryStaffConfig` 全员状态（含「离开」）并入主表，同一人只留一行；含工种分布、小休 / 工作中切换；存档到 `staff_snapshot` / `staff_status_event`（保留 60 天）。
- **后端**：新增模块 `hema-staff.js` / `hema-storehouse.js` / `history-db.js` / `pinyin.js`；批次后台轮询（`BATCH_POLL_INTERVAL_MS`，`BATCH_POLL_DISABLED=1` 关闭）；历史补全窗口 `BACKFILL_WINDOW_HOURS`。

## 变更记录（2026-11-26）

- **批次单状态监控页 / 工作台：容器号点击生成条码**：批次页所有容器号（含历史「对应容器」列）可点；插件接管区域同样支持；条码弹窗支持 × / 遮罩 / Esc 关闭，点容器号不会误触发「点行看明细」；**保持原单元格颜色**。
- **插件统计条新增拣货效率**：前场/后场分开显示、数据时间小字、涨跌箭头（只随数值增减更新、相同数值不更新）、单击刷新 / 双击增量取数、失败提示、60 秒→**10 分钟**自动刷新；效率上游随「接口地址」在 IP / 域名间切换。
- **新增功能开关**：`backupQuery`（后备任务）、`flowMoveJump`（流水·同档口移库跳转）。
- **移库跳转改为「单次请求 + 3 秒后可手动再查」**：从流水「同档口移库」跳进移库查询只发 1 次请求；移出侧无记录时不再自动重查（同接口 3 秒限 1 次，连发会报「操作过于频繁」），改为提示 + 倒计时 3 秒的「按「移入 X」再查」按钮，两侧都查过则只提示。
- **流水查询「同档口移库」可点击**：自动带该行日期 + 库位打开移库查询并立即查询；该行库位在移出侧无结果时自动换成移入侧重查一次。
- **后备任务查询**：库存查询区新增入口，补货查询同款卡片样式、不分页、单次缓存。
- **班组状态**：名单里搜不到的姓名改用 UMS `queryByFuzzyText` 模糊搜索，命中者以**黄色行**直接插入列表（带 UMS 标记、工号、GCUID、可查状态）。
- **插件设置页**：移除「批次明细弹窗」开关（明细弹窗始终可用），新增「拣货效率 / 效率涨跌箭头 / 双击效率取数 / 容器号条码」四个开关。
