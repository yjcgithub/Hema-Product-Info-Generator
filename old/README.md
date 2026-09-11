# 条码生成器 - 前后端分离版本

## 项目结构

```
h:\code\
├── server.js          # 后端服务 (Node.js + Express)
├── package.json       # 后端依赖配置
├── tm.html            # 前端页面
├── app.js             # 前端逻辑
├── style.css          # 前端样式
├── products.json      # 商品数据
├── code.xlsx          # Excel 源文件
├── convert-xlsx.ps1   # Excel 转 JSON 脚本
├── convert-xlsx.bat   # 转换脚本启动器
└── start-server.bat   # 后端服务启动器
```

## 后端 API 接口

| 方法 | 路径 | 说明 |
|------|------|------|
| GET  | /api/health | 健康检查 |
| GET  | /api/products | 获取所有商品 |
| GET  | /api/products/count | 获取商品数量 |
| GET  | /api/products/barcode/:barcode | 按条码查询 |
| GET  | /api/products/code/:code | 按编码查询 |
| GET  | /api/products/search?keyword=xxx | 按名称搜索 |
| GET  | /api/products/query?input=xxx | 综合查询(条码/编码) |
| POST | /api/products/reload | 重新加载 products.json |

## 启动方式

### 1. 安装 Node.js
下载并安装 Node.js: https://nodejs.org/

### 2. 安装依赖
```bash
cd h:\code
npm install
```

### 3. 启动服务
```bash
node server.js
```

或者双击 `start-server.bat`

### 4. 访问页面
打开浏览器访问: http://localhost:3000/tm.html

## 前后端分离说明

### 前端改动
- 新增 `API_BASE` 常量配置接口路径
- 商品查询优先调用后端 API，失败则使用本地缓存兜底
- 商品名称搜索优先调用后端 API，失败则使用本地缓存兜底
- 数据更新先调用后端 reload 接口刷新服务端数据，再拉取最新数据

### 后端功能
- 提供 RESTful API 接口
- 支持 CORS 跨域
- 静态文件服务（HTML/CSS/JS）
- 数据热加载（POST /api/products/reload）
