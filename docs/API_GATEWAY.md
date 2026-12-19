# API 网关：鉴权、RBAC 与 AK/SK

所有 `/api/*` 路由都由 `lib/gateway.ts` 的 `withGateway(policy, handler)` 包裹，
统一走 **身份识别 → 角色鉴权 → 限流 → 接口日志** 一条链路。

```text
请求 ──▶ withGateway(policy)
          ├─ 识别身份: 管理员 Cookie / 商户 AK·SK 签名 / 匿名
          ├─ 校验角色: 按 policy 拒绝(401/403)
          ├─ 限流:    匿名 60/分·IP | 商户按 Key(默认 120/分 + 日配额) | 管理员 600/分  → 429
          ├─ 执行 handler
          └─ 写 api_request_logs + 统计
```

## 角色与策略

| 角色 | 怎么证明 | 能做什么 |
|---|---|---|
| 访客 anonymous | 无凭据 | **仅查询**（chat / catalog / parse / generate 等） |
| 管理员 admin | 登录后 HttpOnly 签名 Cookie `bf_admin_session` | 全部：查询 + 导出 + 维护设置 + 商户/监控 |
| 商户 merchant | AK/SK 签名请求头 | 查询 + 导出（访问 admin 接口 403） |

路由策略（`withGateway` 的第一个参数）：

| policy | 允许 | 路由 |
|---|---|---|
| `query` | admin / merchant / anonymous | `/api/catalog/*`、`/api/rag/parse`、`/api/rag/chat`、`/api/v1/book-list/parse`、`/api/v1/book-list/generate`、`/api/feedback`、`GET /api/rag/exclusions`、`GET /api/admin/library-categories`（主界面下拉框用） |
| `export` | admin / merchant | `POST /api/v1/book-list/export-excel` |
| `admin` | admin | `/api/admin/*` 的写接口与设置读取、`POST /api/admin/reclassify`、`POST /api/rag/test-llm`、`POST /api/rag/exclusions`、`/api/admin/api-keys`、`/api/admin/monitor` |
| （不包裹） | 公开 | `/api/health` |

> 拒绝时返回：匿名 `401 {"error":"需要登录或提供 AK/SK 凭据"}`；商户访问 admin 接口 `403`。

## 管理员登录

```text
GET    /api/auth/admin            → { authenticated, configured }
POST   /api/auth/admin {password} → 校验 ADMIN_PASSWORD，签发 Cookie
DELETE /api/auth/admin            → 退出
```

- Cookie `bf_admin_session` = `exp.signature`，`signature = HMAC-SHA256(ADMIN_SESSION_SECRET, "admin:{exp}")`，
  有效期 8 小时，`HttpOnly; SameSite=Lax; Path=/`。
- 需要的环境变量：
  ```dotenv
  ADMIN_PASSWORD=...             # 管理员登录密码
  ADMIN_SESSION_SECRET=...       # 随机 32 字节 hex，用于 Cookie 签名
  ```
- 前端入口：顶栏右侧显示身份徽章（`访客 · 仅查询` / `管理员 · 已登录`）→「管理员登录」→
  登录后出现「管理控制台」（商户接入 + 接口监控）与「退出」。
- 设置弹窗里的「馆别管理」在未登录时只显示管理员密码框；登录后即可维护。

## 商户 AK/SK

### 管理接口（管理员）

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/admin/api-keys` | 列出 Key（不返回 secret）|
| `POST` | `/api/admin/api-keys` `{ name, rateLimitPerMin?, dailyQuota? }` | 新建，返回 `access_key` + `secret`（**只返回一次**）|
| `DELETE` | `/api/admin/api-keys?access_key=...` | 吊销 |

也可以直接在「管理控制台 → 商户接入」里点「新建密钥」。

### 签名协议

请求头：

```text
X-Access-Key: bfak_xxxxxxxxxxxxxxxx
X-Timestamp:  1766070000000                 # 毫秒时间戳，允许 ±5 分钟偏差
X-Nonce:      a1b2c3d4                       # 随机串，5 分钟内不可重放
X-Signature:  <hex( HMAC-SHA256(secret, canonical) )>
```

待签串（逐行拼接，`\n` 分隔，**只包含 path 不含查询串**）：

```text
{METHOD}
{PATHNAME}
{X-TIMESTAMP}
{X-NONCE}
```

示例（Python）：

```python
import hmac, hashlib, time, uuid, urllib.request

BASE = "http://<host>"
AK, SK = "bfak_...", "bfsk_..."

path = "/api/catalog/search"
q = "?q=历史&limit=5"
ts = str(int(time.time() * 1000))
nonce = uuid.uuid4().hex
canonical = f"GET\n{path}\n{ts}\n{nonce}"
sig = hmac.new(SK.encode(), canonical.encode(), hashlib.sha256).hexdigest()

req = urllib.request.Request(BASE + path + q, headers={
    "X-Access-Key": AK, "X-Timestamp": ts, "X-Nonce": nonce, "X-Signature": sig,
})
print(urllib.request.urlopen(req).read()[:200])
```

失败会得到 `401 {"error":"AK/SK 鉴权失败：..."}`：签名错误、时间窗超限、nonce 重放、Key 停用/不存在。
带上有问题的 AK 头不会被悄悄降级为匿名访问。

### 商户可用接口

- 查询：`/api/catalog/*`、`/api/rag/parse`、`/api/rag/chat`、`/api/v1/book-list/parse`、`/api/v1/book-list/generate` 等（`query` 策略）
- 导出：`POST /api/v1/book-list/export-excel`（`export` 策略）

## 限流与配额

| 身份 | 限额 | 说明 |
|---|---|---|
| 匿名 | 60 次/分钟 / 每 IP | 进程内固定窗口 |
| 商户 | `api_keys.rate_limit_per_min`（默认 120）+ `daily_quota`（可选，按当日 `api_request_logs` 计数）| 超出返回 429 |
| 管理员 | 600 次/分钟 | |

429 响应：`{"error":"请求过于频繁，请稍后再试","retry_after":N}`，带 `Retry-After` 头。

> 原 middleware 的按 IP 限流已移除；`middleware.ts` 只保留安全响应头 + CORS。

## 接口日志与监控

请求结束后写入 `api_request_logs`：

```sql
id, ts, method, path, status, duration_ms,
caller_type (admin|merchant|anonymous), caller_id (admin / access_key / ip),
ip, user_agent, error
```

监控接口（管理员）：

```text
GET /api/admin/monitor?hours=24        # 1..168，默认 24
```

返回：`summary`（total / s2xx / s4xx / s5xx / s429 / avg_ms / p95_ms）、
`top_paths`、`top_callers`、`timeline`（按小时）、`recent_errors`。
前端在「管理控制台 → 接口监控」里有同一份数据的可视化。

## 数据库

```bash
psql "$DATABASE_URL" -f scripts/sql/010_gateway.sql
```

包含 `api_keys` 与 `api_request_logs` 两张表（幂等，可重复执行）。

## 环境变量一览

```dotenv
ADMIN_PASSWORD=            # 管理员登录密码（设置了才能登录）
ADMIN_SESSION_SECRET=      # Cookie 签名密钥（随机 32 字节 hex）
```

## 排错

| 现象 | 原因 |
|---|---|
| 登录返回 503「管理员登录未启用」 | 没配 `ADMIN_PASSWORD` / `ADMIN_SESSION_SECRET` |
| 匿名导出 401 | 设计如此：导出需要管理员登录或商户 AK/SK |
| 商户访问 `/api/admin/*` 403 | merchant 不在 `admin` 策略的允许角色里 |
| AK 校验 401 且提示「X-Timestamp 超出有效时间窗」 | 服务器与客户端时钟差 > 5 分钟 |
| 429 但刚发请求 | 触发每分钟限额或（商户）每日配额 |