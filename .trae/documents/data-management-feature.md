# 数据管理功能实现计划

## Context

当前项目（h:\code）是一个基于 Express 的条码生成器，后端 `server.js` 通过 `createProductStore(fileName)` 工厂管理两个数据集：`products`（普通商品，products.json）和 `products-s`（散称商品，products_s.json）。数据格式为 `[{barcode, code, name}]`，barcode 是唯一键，code 可重复（一个编码对应多个条码）。

目前后端**只有读取接口**（GET 系列 + POST `/reload` 仅重读文件），没有任何写操作和持久化回写逻辑。用户需要完整的数据管理能力：新增、删除、导出、导入（全量/增量更新），并且数据变动时自动保存快照以便回滚。涉及危险操作，需后端口令鉴权。

## 关键设计决策

1. **唯一键 = barcode**：所有去重/合并/更新以 barcode 为准（code 可重复，一对多）。
2. **持久化**：`save()` 用 temp 文件 + `fs.renameSync` 原子写，格式 `JSON.stringify(data, null, 2)`（2 空格缩进，从 PowerShell 4 空格规范为 Node 标准，`JSON.parse` 完全兼容）。
3. **快照**：mutations 前自动保存到 `snapshots/{baseName}-snapshot-{ts}.json`，每 store 独立保留最近 20 条（可 `SNAPSHOT_RETENTION` 配置）；快照失败仅记日志不阻塞业务。
4. **鉴权**：环境变量 `ADMIN_PASSWORD` 配置口令（不落盘）；请求头 `X-Admin-Password` 传递；`crypto.timingSafeEqual` 常量时间比较防时序攻击；未配置时写操作返回 503 拒绝裸奔；前端口令存 sessionStorage。
5. **Excel/CSV 解析放前端**：用 SheetJS CDN，后端零新增依赖。Sheet 名 'data'，A=code, B=name, C=barcode（C 列逗号分隔多 barcode 时拆分为多条）。
6. **静态服务拦截**：`/snapshots` 路径 403，防止商品数据快照被公开下载。

## 文件清单

### 修改
- [server.js](file:///h:/code/server.js) — 扩展 `createProductStore`、`registerRoutes`、CORS、鉴权中间件、快照拦截
- [tm.html](file:///h:/code/tm.html) — header 增「数据管理」入口链接
- [api-debug.html](file:///h:/code/api-debug.html) — API 列表补充新接口说明

### 新增
- `data-management.html` — 数据管理页面
- `data-management.js` — 前端逻辑
- `data-management.css` — 样式（复用 api-debug.css 类模式 + 表格/分页/鉴权样式）
- `snapshots\` — 运行时自动创建的快照目录

### 依赖
- 后端：无新增（仅用 Node 内置 `fs`/`path`/`crypto`）
- 前端：SheetJS CDN `https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js`（仅 data-management.html 引入）

## 后端实现

### `createProductStore` 新增方法

现有方法（`load/getAll/count/findByBarcode/findByCode/query/search`）保留不变，新增：

| 方法 | 签名 | 说明 |
|------|------|------|
| `save()` | `-> void` | 原子写回 JSON 文件（temp+renameSync） |
| `snapshot()` | `-> {success, file, count}` | 复制当前数据到 snapshots/，保留最近 N 条 |
| `add({barcode,code,name})` | `-> {success, item\|reason, existing?}` | 新增单条，barcode 去重 |
| `remove(barcode)` | `-> {success, removed\|reason}` | 按 barcode 删除 |
| `update(barcode, {code,name,newBarcode?})` | `-> {success, item\|reason}` | 更新单条 |
| `replaceAll(arr)` | `-> {success, count, skipped}` | 全量替换，校验跳过无效项 |
| `merge(arr)` | `-> {success, added, updated, total, skipped}` | 增量合并（Map 索引优化） |
| `list({keyword,page,pageSize})` | `-> {total, page, pageSize, data}` | 搜索+分页 |

所有写入方法对字段执行 `String(x).trim()` 规范化。

### 路由清单（每个 store 都注册）

| 方法 | 路径 | 鉴权 | 说明 |
|------|------|------|------|
| GET | `/list?page=&pageSize=&keyword=` | 否 | 新增：分页+搜索 |
| GET | `/export` | 否 | 新增：导出 JSON（attachment） |
| POST | `/` | 是 | 新增：单条新增 |
| PUT | `/:barcode` | 是 | 新增：更新 |
| DELETE | `/:barcode` | 是 | 新增：删除 |
| POST | `/import` | 是 | 新增：导入 `{data, mode:'full'\|'incremental'}` |
| POST | `/api/auth/verify` | 是 | 新增：口令校验 |

现有 GET 路由和 `/reload` 保持不变（reload 不鉴权以兼容 api-debug.js）。

### CORS 改造（server.js 第 22-23 行）
- `Access-Control-Allow-Methods`: 加 `PUT, DELETE`
- `Access-Control-Allow-Headers`: 加 `X-Admin-Password`

### 快照拦截（在 `app.use(express.static)` 之前）
```
app.use('/snapshots', (req, res) => res.status(403).end());
```

### 快照触发时机
所有 mutation 路由在调用 store 方法**之前**先 `store.snapshot()`：POST `/`、PUT `/:barcode`、DELETE `/:barcode`、POST `/import`。

### 错误处理
| 场景 | HTTP | 响应体 |
|------|------|--------|
| 未鉴权 | 401 | `{success:false, message:'口令错误或未提供'}` |
| 未配置口令 | 503 | `{success:false, message:'服务端未配置管理口令'}` |
| 字段缺失 | 400 | `{success:false, reason:'invalid'}` |
| barcode 重复 | 409 | `{success:false, reason:'duplicate', existing}` |
| barcode 不存在 | 404 | `{success:false, reason:'not_found'}` |
| 写入失败 | 500 | `{success:false, message:'持久化失败'}` |

## 前端实现

### `data-management.html` 结构
- 数据集切换（普通/散称）+ 当前数量显示
- 口令登录区（未登录显示）
- 管理面板（登录后显示）：
  - 列表区：搜索框 + 表格/卡片 + 分页（每页 50 条）
  - 新增表单：barcode/code/name 三字段
  - 导入区：模式单选（增量/全量）+ 文件上传（.json/.xlsx/.csv）+ 文本框粘贴 + 预览 + 确认导入
  - 导出按钮
- 动态版本号引入 CSS/JS（`?v=Date.now()`，clearCache 模式）

### `data-management.js` 核心模块
- `state`: `{store, password, page, pageSize:50, keyword, parsedImportData}`
- `apiFetch(path, {method, body, auth})`: 统一请求，自动附 `X-Admin-Password` 头
- `login()`: POST `/api/auth/verify`，成功后口令存 sessionStorage
- `loadList()`: GET `/list`，渲染表格+分页
- `addProduct()` / `deleteProduct(barcode)`: CRUD
- `exportData()`: GET `/export` → Blob 下载
- `parseFile(file)` / `parsePaste(text)`: 解析 JSON/Excel/CSV 为 `[{barcode,code,name}]`
  - Excel: `XLSX.read` → sheet 'data' 或第一个 sheet → `sheet_to_json({header:1})`
  - 表头检测：首行含 code/name/barcode 字样则跳过
  - C 列逗号分隔多 barcode 拆分
- `previewImport()`: 显示有效/无效条数，启用导入按钮
- `doImport()`: POST `/import`，显示 added/updated/total

### `data-management.css`
- 复用 api-debug.css 的 `.container/.section/.info-row/.btn-group/.btn-primary/.btn-success/.btn-warning/.btn-danger/.back-link`
- 新增：`.data-table`（桌面表格，移动端转卡片）、`.pagination`、`.row-actions`、`.auth-section`、`.import-preview`
- 移动端 `max-width:768px`：按钮 min-height 44px，info-row 转 column

## 实现步骤

1. **后端基础**：CORS 改造 + `/snapshots` 拦截 + `requireAdmin` 中间件 + `/api/auth/verify`
2. **扩展 store**：`save/snapshot/add/remove/update/replaceAll/merge/list` 方法
3. **扩展路由**：`registerRoutes` 内加 list/export/import/CRUD 路由（mutation 前调 snapshot）
4. **前端样式**：`data-management.css`
5. **前端页面**：`data-management.html` + 引入 SheetJS CDN
6. **前端逻辑**：`data-management.js`
7. **入口链接**：`tm.html` header 加链接
8. **API 文档**：`api-debug.html` 补充新接口

## 验证方法

### 后端（用 api-debug.html 自定义请求或 curl）
- 鉴权：无口令/错误口令 → 401；未配置 → 503；正确口令 → 200
- CRUD：新增成功 → 检查 products.json 已写入 + snapshots/ 多一个快照；重复 barcode → 409；删除后 GET barcode → found:false
- 列表：`/list?page=1&pageSize=50` total 正确；keyword 搜索过滤正确；翻页不重叠
- 导出：`/export` 响应头含 attachment，body 完整 JSON
- 导入：incremental 新增 2 条 → added:2；再 incremental 同 barcode → updated:1；full 模式 → total=导入条数
- 快照保留：连续 >20 次 mutation，文件数 ≤20
- 兼容回归：原 GET/reload 不受影响；tm.html/weight-barcode.html 功能正常

### 前端（浏览器开 data-management.html）
- 登录流：未输口令面板隐藏；输错提示；输对后面板出现；刷新仍登录（sessionStorage）
- 列表/搜索/分页正常；移动端 375px 列表变卡片、按钮 ≥44px
- 新增/删除流程正常，重复 barcode 报错
- 导入：.json/.xlsx/.csv 文件 + 文本框粘贴 均能预览和导入；C 列多 barcode 拆分正确；增量/全量切换文案变化
- 导出：下载 `products-{ts}.json`，内容可重新导入

## 兼容性保证
- 所有现有 GET 路由和 `/reload` 不变
- `app.js`/`weight-barcode.js` 零改动
- JSON 格式从 4 空格规范为 2 空格，`JSON.parse` 兼容不影响读取
- 前端口令存 sessionStorage（关闭标签即清除）
