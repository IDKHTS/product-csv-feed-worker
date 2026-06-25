# Product CSV Feed Worker

一个 Cloudflare Worker，从上游 JSON 接口拉取产品数据，转换成 CSV 格式提供给 Emarsys 等营销平台导入使用。

## 功能

| 端点 | 方法 | 说明 |
|------|------|------|
| `/products.csv` | GET | 返回产品 CSV 数据 |
| `/health` | GET | 健康检查，返回 `{"ok": true}` |

### 可选参数

- `?columns=col1,col2,col3` — 指定 CSV 列及顺序
- `?download=1` — 浏览器直接下载为 `products.csv` 文件

## 上游数据格式要求

`PRODUCTS_SOURCE_URL` 必须返回一个 **JSON 数组**，每个元素是一个产品对象。CSV 的列名会自动从第一条记录的 key 生成。

```json
[
  {
    "item": "10002",
    "title": "产品名称",
    "price": 69,
    "link": "https://..."
  }
]
```

- CSV 列顺序：第一条记录的字段按原顺序在前，后续记录新增字段按字母排序追加
- `null` / `undefined` → 空
- 对象类型 → JSON 字符串
- 布尔值 → `TRUE` / `FALSE`
- 含逗号、引号、换行的值会自动用双引号包裹并转义

## 配置

只有一个环境变量，在 `wrangler.jsonc` 的 `vars` 中配置：

```jsonc
"vars": {
  "PRODUCTS_SOURCE_URL": "https://你的上游数据接口地址"
}
```

修改后运行 `npm run cf-typegen` 更新类型定义。

## 部署

### 前置条件

1. 注册 [Cloudflare](https://cloudflare.com) 账号
2. 安装 Node.js（18+）

### 步骤

```bash
# 1. 安装依赖
npm install

# 2. 修改 wrangler.jsonc 中的 PRODUCTS_SOURCE_URL 指向你的数据源

# 3. （可选）修改 wrangler.jsonc 中的 name 为你自己的 Worker 名称

# 4. 登录 Cloudflare
npx wrangler login

# 5. 部署
npm run deploy
```

### 本地开发

```bash
npm run dev
```

启动后访问 `http://localhost:8787/products.csv` 查看效果。

## 项目脚本

| 命令 | 用途 |
|------|------|
| `npm run dev` | 本地开发服务器 |
| `npm run deploy` | 部署到 Cloudflare |
| `npm test` | 运行测试 |
| `npm run cf-typegen` | 修改 `wrangler.jsonc` 后重新生成类型 |

## 技术栈

- [Cloudflare Workers](https://developers.cloudflare.com/workers/)
- TypeScript
- Vitest（测试）
