# Product CSV Feed Worker

Cloudflare Worker，提供两个核心能力：

1. **产品 CSV Feed** — 从上游 JSON 接口拉取产品数据，转换成 CSV 供 Emarsys 等营销平台导入
2. **Shopify 客户同步** — 接收 Shopify 客户 webhook，实时同步客户字段到 Emarsys 联系人

## 端点

| 端点 | 方法 | 说明 |
|------|------|------|
| `/health` | GET | 健康检查，检查上游数据源和 Emarsys OAuth 连通性 |
| `/products.csv` | GET | 产品 CSV 数据导出 |
| `/webhooks/shopify/customers` | POST | Shopify 客户 webhook → Emarsys 联系人同步 |

## 项目结构

```
src/
  index.ts                 # Worker 入口 + 路由表 + handler
  lib/
    logger.ts               # 结构化 JSON 日志
    crypto.ts                # 编码 / Base64 / HMAC 工具
    csv.ts                   # CSV 转义、列构建、序列化
    http.ts                  # jsonResponse / fetchJson 工具
    shopify.ts               # Shopify webhook HMAC 验签 + 多店铺 secret 解析
    emarsys.ts               # Emarsys OAuth2 + 联系人 upsert（POST→PUT）
    customer.ts              # Shopify 客户字段提取 + Emarsys contact 构建
test/
  index.spec.ts              # Worker 集成测试
  lib/
    crypto.spec.ts            # 加密工具测试
    csv.spec.ts               # CSV 工具测试
    customer.spec.ts          # 客户字段提取 + contact 构建测试
    shopify.spec.ts           # 多店铺 secret 解析测试
```

## 数据流

```
Shopify 客户变更
  │
  ├─ POST /webhooks/shopify/customers
  │     │
  │     ├─ 1. HMAC-SHA256 验签（x-shopify-hmac-sha256 header）
  │     │     按 shop_domain 匹配对应 secret（SHOPIFY_WEBHOOK_SECRETS > SHOPIFY_WEBHOOK_SECRET）
  │     │
  │     ├─ 2. 提取客户字段（email / first_name / last_name / phone / default_address / marketing_consent …）
  │     │
  │     ├─ 3. 构建 Emarsys contact 对象（Shopify 字段 → Emarsys 字段 ID 映射）
  │     │
  │     └─ 4. Emarsys OAuth2 → POST 创建（若已存在则 PUT 更新）
  │
  └─ /products.csv
        └─ fetch JSON → build columns → to CSV → 返回
```

## `/products.csv` — 产品 CSV 导出

从 `PRODUCTS_SOURCE_URL` 拉取 JSON 数组，转换为 CSV。

### 可选参数

| 参数 | 示例 | 说明 |
|------|------|------|
| `?columns=` | `?columns=item,title,price` | 指定 CSV 列及顺序 |
| `?download=1` | `?download=1` | 浏览器直接下载为 `products.csv` 文件 |

### 上游数据格式要求

`PRODUCTS_SOURCE_URL` 必须返回 JSON 数组：

```json
[
  { "item": "10002", "title": "产品名称", "price": 69, "link": "https://..." }
]
```

### CSV 转换规则

- 列顺序：第一条记录的字段按原顺序在前，后续新增字段按字母排序追加
- `null` / `undefined` → 空
- 对象类型 → JSON 字符串
- 布尔值 → `TRUE` / `FALSE`
- 含逗号、引号、换行的值自动用双引号包裹并转义

## `/webhooks/shopify/customers` — Shopify 客户同步

接收 Shopify `customers/create` 和 `customers/update` webhook，将客户信息同步到 Emarsys。

### 模式

| URL 参数 | 验签 | 调用 Emarsys | 返回内容 | 用途 |
|----------|------|-------------|---------|------|
| `?mode=inspect` | ✅ | ❌ | raw_payload + extracted + emarsys_contact | 调试字段映射 |
| `?mode=test` 或 `?dry_run=1` | ✅ | ❌ | extracted + emarsys_contact | 确认提取结果 |
| 不加参数 | ✅ | ✅ | `{"ok":true,"action":"created","email":"...","contact_id":1025...}` | 正式同步 |

> **Topic 白名单**：仅接受 `customers/create` 和 `customers/update`，其他 topic 返回 `{"ok":true,"skipped":true,"reason":"unsupported topic"}`。

### 同步的客户字段

| Shopify 字段 | Emarsys 字段 | 系统 ID | 说明 |
|-------------|-------------|--------|------|
| `email` | Email | `3`（固定，作为 key_id） | 必填 |
| `first_name` | First Name | `1` | 系统字段 |
| `last_name` | Last Name | `2` | 系统字段 |
| `phone` (优先客户级，兜底 `default_address.phone`) | Phone | `15` | 系统字段，限 24 字符 |
| `default_address.address1` + `address2` | Address | `10` | 系统字段 |
| `default_address.city` | City | `11` | 系统字段 |
| `default_address.province` | State | `12` | 系统字段 |
| `default_address.zip` | ZIP Code | `13` | 系统字段 |
| `default_address.country_name` | Country | `14` | 系统字段，单选 |
| `email_marketing_consent.state` | Opt-in | `31`（可配置） | 1=subscribed, 2=unsubscribed |
| `shop_domain` → 映射 | Locale | `8062`（可配置） | 由 `EMARSYS_REGION_BY_SHOP_DOMAIN` 映射 |

> **Emarsys 系统字段 ID（1–15）在所有账号中固定不变，不需要额外配置。**

### Shopify 后台配置

1. 进入 Shopify Admin → **Settings** → **Notifications** → **Webhooks**
2. 创建 webhook，Event 选择 **Customer creation** 和 **Customer update**
3. URL 填入 `https://<your-worker>.workers.dev/webhooks/shopify/customers`
4. 记录 **Webhook signing secret**，用于下面的密钥配置

## 配置

配置分为两类：**非敏感配置**写入 `wrangler.jsonc` 的 `vars`，**密钥类配置**通过 `wrangler secret put` 设置。修改 `wrangler.jsonc` 后运行 `npm run cf-typegen` 更新类型定义。

### 一、写入 wrangler.jsonc（非敏感配置）

`wrangler.jsonc` 的 `vars` 中已预置默认值，部署前按需调整。

**基础配置：**

| 变量 | 说明 |
|------|------|
| `PRODUCTS_SOURCE_URL` | 产品 CSV 上游 JSON 数据源地址 |

**Emarsys 系统字段映射**（ID 在所有 Emarsys 账号中固定，一般不需修改）：

| 变量 | 默认值 | 对应 Emarsys 字段 |
|------|--------|-------------------|
| `EMARSYS_FIELD_FIRST_NAME_ID` | `"1"` | First Name |
| `EMARSYS_FIELD_LAST_NAME_ID` | `"2"` | Last Name |
| `EMARSYS_FIELD_PHONE_ID` | `"15"` | Phone |
| `EMARSYS_FIELD_ADDRESS_ID` | `"10"` | Address |
| `EMARSYS_FIELD_CITY_ID` | `"11"` | City |
| `EMARSYS_FIELD_STATE_ID` | `"12"` | State |
| `EMARSYS_FIELD_ZIP_ID` | `"13"` | ZIP Code |
| `EMARSYS_FIELD_COUNTRY_ID` | `"14"` | Country |

**Emarsys 自定义字段**（按实际账号的字段 ID 调整）：

| 变量 | 默认值 | 对应 Emarsys 字段 |
|------|--------|-------------------|
| `EMARSYS_FIELD_OPTIN_ID` | `"31"` | Opt-in（1=订阅, 2=退订） |
| `EMARSYS_FIELD_REGION_ID` | `"8062"` | Locale（店铺域名映射） |
| `EMARSYS_REGION_BY_SHOP_DOMAIN` | `"{}"` | 店铺域名→Locale 值 JSON 映射 |

**店铺-Locale 映射示例**（`EMARSYS_REGION_BY_SHOP_DOMAIN`）：

```json
{
  "snapmaker-eu.myshopify.com": "European Union",
  "snapmaker-us.myshopify.com": "United States",
  "snapmaker.myshopify.com": "Global"
}
```

### 二、通过命令设置（密钥类）

以下变量包含敏感凭据，*不要写在 `wrangler.jsonc` 中*：

```bash
# ── Shopify Webhook 验签 ──
# 多店铺模式（推荐）：JSON 映射
npx wrangler secret put SHOPIFY_WEBHOOK_SECRETS
# 输入: {"store1.myshopify.com":"secret1","store2.myshopify.com":"secret2"}

# 单店铺兜底
npx wrangler secret put SHOPIFY_WEBHOOK_SECRET

# ── Emarsys API 凭据 ──
npx wrangler secret put EMARSYS_CLIENT_ID
npx wrangler secret put EMARSYS_CLIENT_SECRET
```

密钥优先级：`SHOPIFY_WEBHOOK_SECRETS` 精确匹配 > `SHOPIFY_WEBHOOK_SECRET` 兜底。

### 本地开发

```bash
# 1. 复制密钥模板
cp .dev.vars.example .dev.vars

# 2. 编辑 .dev.vars 填入真实密钥

# 3. 启动
npm run dev
```

访问 `http://localhost:8787/products.csv` 查看效果。

## 部署

### 前置条件

- Cloudflare 账号
- Node.js 18+

### 首次部署

```bash
# 1. 安装依赖
npm install

# 2. 编辑 wrangler.jsonc（PRODUCTS_SOURCE_URL、Worker 名称等）

# 3. 设置密钥
npx wrangler secret put SHOPIFY_WEBHOOK_SECRETS
npx wrangler secret put EMARSYS_CLIENT_ID
npx wrangler secret put EMARSYS_CLIENT_SECRET

# 4. 登录
npx wrangler login

# 5. 部署
npm run deploy
```

### 后续更新

```bash
npm run deploy                           # 部署代码
npm run cf-typegen                        # 更新类型（修改 vars 后）
npx wrangler secret put <变量名>           # 新增/修改密钥
npx wrangler secret list                  # 查看已设置的密钥
```

## Emarsys API 权限

在 SAP Emarsys 后台 **Admin → Security Settings → API Users** 中，为对应的 API 用户开启以下权限：

| 权限 | 级别 | 用途 |
|------|------|------|
| Contacts | Read + Write | 联系人增删改查 |
| Contact API | Read + Write | 通过 API 访问联系人 |

## 监控与日志

### 实时日志

```bash
npx wrangler tail
```

所有日志为结构化 JSON，关键事件：

| 事件 | 说明 |
|------|------|
| `route_match` | 请求命中的路由 |
| `shopify_webhook_received` | 验签通过，含 `webhook_id` 可关联 Shopify 后台 |
| `shopify_webhook_skip` | 跳过（缺少 email / 不支持的 topic） |
| `shopify_webhook_verify` | 验签失败（warn） |
| `shopify_inspect` | inspect 模式下完整数据（raw/extracted/contact） |
| `emarsys_oauth` | OAuth 获取 token（含缓存命中） |
| `emarsys_upsert` | 联系人创建/更新（含 action + contact_id + API 返回） |
| `emarsys_token_expired` | Token 提前失效，自动刷新重试 |
| `unhandled_error` | 未捕获异常 |

### Cloudflare 控制台

Worker 的 **Observability** 面板提供请求量、错误率、CPU 耗时等指标（已在 `wrangler.jsonc` 中启用）。

## 测试

```bash
npm test          # 运行全部 53 个测试
npm test -- --run # 单次运行（不 watch）
```

## 排查

| 问题 | 可能原因 | 检查 |
|------|---------|------|
| Webhook 返回 401 | secret 不匹配 | `SHOPIFY_WEBHOOK_SECRETS` 中对应域名的 secret 是否与 Shopify webhook signing secret 一致 |
| Webhook 返回 500，日志 emarsys_config | 密钥未部署 | `npx wrangler secret list` 确认三项密钥已设置 |
| OAuth 成功但 upsert 403 | API 权限不足 | Emarsys Admin → API Users → 确认 Contacts 权限为 Read + Write |
| emarsys_upsert 成功但后台搜不到 | 索引延迟 | 等 5–15 分钟后重新搜索；检查 `api_reply` 中是否有 2008 等错误码 |
| 字段未写入 Emarsys | 字段 ID 未配置 | 检查 `wrangler.jsonc` 中对应字段 ID 是否已填 |
| wrangler tail 无输出 | tail 未连接 | 重新执行 `npx wrangler tail` |
| 服务健康状态未知 | — | `curl /health`，检查 upstream/emarsys 两项状态 |

## 项目脚本

| 命令 | 用途 |
|------|------|
| `npm run dev` | 本地开发服务器 |
| `npm run deploy` | 部署到 Cloudflare Workers |
| `npm test` | 运行测试 |
| `npm run cf-typegen` | 修改 `wrangler.jsonc` 后重新生成类型 |

## 技术栈

- [Cloudflare Workers](https://developers.cloudflare.com/workers/)
- TypeScript
- Vitest
