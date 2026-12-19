# 自建部署（腾讯云轻量 / 任意 Linux）

不依赖 Vercel：单台 4C4G 轻量服务器即可跑起完整 stack。

```text
nginx (:80/443) ──▶ next start (:3000, book-ferry.service)
                        ├─ PostgreSQL 16 + pgvector + pg_trgm
                        ├─ local-embed (:8100, ONNX bge-small-zh-v1.5, 512 维)   ← 免费，本地 CPU
                        └─ OpenRouter（需求解析 LLM，可换任意 OpenAI 兼容 API）
```

## 依赖

| 组件 | 版本 | 说明 |
|---|---|---|
| Node.js | 22 | `next start` |
| PostgreSQL | 16 + `pgvector` + `pg_trgm` | `vector(512)` 列 + HNSW 索引 |
| Python venv | `onnxruntime` + `tokenizers` | 本地 embedding 服务（可选，替代 API embedding）|
| nginx | 1.24+ | 反向代理 |

本仓库已把 `@vercel/postgres` 替换成自带的 **pg 适配层**：

- `lib/db-adapter.ts` —— 兼容 `sql\`...\`` / `sql.query()` 的运行时适配器（node-postgres）
- `scripts/lib/local-pg.mjs` —— 维护脚本用的同款适配器

## 1. 环境变量

参考 `.env.local.example`，最小集：

```dotenv
# 数据库（两个变量任一即可，适配层两个都认）
DATABASE_URL=postgresql://bookferry:***@127.0.0.1:5432/bookferry
POSTGRES_URL=postgresql://bookferry:***@127.0.0.1:5432/bookferry

# LLM（OpenRouter，任意 OpenAI 兼容网关）
OPENROUTER_API_KEY=sk-or-...
OPENROUTER_BASE_URL=https://openrouter.ai/api/v1
OPENROUTER_MODEL=deepseek/deepseek-v4.1-flash

# Embedding：本地服务（见第 4 节）
EMBEDDING_BASE_URL=http://127.0.0.1:8100/v1
EMBEDDING_MODEL=bge-small-zh-v1.5
EMBEDDING_DIMENSIONS=512

# 网关 / RBAC
ADMIN_PASSWORD=...              # 管理员登录密码
ADMIN_SESSION_SECRET=...        # 32 字节 hex，Cookie 签名

# 站点
NEXT_PUBLIC_APP_URL=http://<公网IP>
ALLOWED_ORIGINS=http://<公网IP>
```

## 2. 安装与构建

```bash
git clone https://github.com/sky-jiangcheng/book-ferry.git ~/book-ferry
cd ~/book-ferry
npm ci
cp .env.local.example .env.local      # 填上面的变量
npm run typecheck && npm run test:unit && npm run build
```

## 3. 数据库

1) 建库 / 建角色（示例）：

```bash
sudo -u postgres psql -c "CREATE ROLE bookferry LOGIN PASSWORD '***';"
sudo -u postgres psql -c "CREATE DATABASE bookferry OWNER bookferry;"
sudo -u postgres psql -d bookferry -c "CREATE EXTENSION IF NOT EXISTS vector; CREATE EXTENSION IF NOT EXISTS pg_trgm;"
```

2) 建表 + 索引：

```bash
node scripts/vercel/init-db.mjs        # books / descriptions / book_edges / 索引 / vector(512)
psql "$DATABASE_URL" -f scripts/sql/002_init_filter_keywords.sql
psql "$DATABASE_URL" -f scripts/sql/004_library_categories.sql
psql "$DATABASE_URL" -f scripts/sql/006_rename_library_fields.sql
psql "$DATABASE_URL" -f scripts/sql/007_publication_year.sql
psql "$DATABASE_URL" -f scripts/sql/008_clc_age_fields.sql
psql "$DATABASE_URL" -f scripts/sql/010_gateway.sql   # api_keys / api_request_logs
```

> `EMBEDDING_DIMENSIONS=512` 必须与 `books.embedding` 列一致；
> 重设维度：`node scripts/vercel/init-db.mjs --fix-dimension` 后会清空向量，再跑第 5 步回填。

3) 导入数据（从原库导出）：

```bash
# 源库导出（示例）
pg_dump "$NEON_URL" -t books -t book_descriptions -t library_categories -t filter_keywords -t category_library_mapping --data-only -f data.sql
psql "$DATABASE_URL" -f data.sql
```

## 4. 本地 embedding 服务（免费，CPU 即可）

用 ONNX 版 `BAAI/bge-small-zh-v1.5`（512 维，~95MB），不需要 PyTorch：

```bash
python3 -m venv ~/emb-venv
~/emb-venv/bin/pip install -i https://pypi.tuna.tsinghua.edu.cn/simple onnxruntime tokenizers

mkdir -p ~/emb-model/bge-small-zh-v1.5/onnx
# 模型文件（国内可用 hf-mirror）
B=https://hf-mirror.com/Xenova/bge-small-zh-v1.5/resolve/main
for f in config.json tokenizer.json tokenizer_config.json special_tokens_map.json vocab.txt; do
  curl -sSL "$B/$f" -o ~/emb-model/bge-small-zh-v1.5/$f
done
curl -sSL "$B/onnx/model.onnx" -o ~/emb-model/bge-small-zh-v1.5/onnx/model.onnx   # ~95MB，可 -C - 续传

mkdir -p ~/emb-server
cp scripts/local-embed/server.py ~/emb-server/server.py
~/emb-venv/bin/python ~/emb-server/server.py     # 监听 127.0.0.1:8100
```

`server.py` 提供 OpenAI 兼容的：

- `POST /v1/embeddings` `{input: string | string[], model?}` → `{data:[{embedding:[...]}]}`
- `GET /health`

systemd（`/etc/systemd/system/local-embed.service`）：

```ini
[Unit]
Description=Local BGE-small-zh embedding server (book-ferry)
After=network.target

[Service]
User=ubuntu
WorkingDirectory=/home/ubuntu/emb-server
Environment=EMB_MODEL_DIR=/home/ubuntu/emb-model/bge-small-zh-v1.5
ExecStart=/home/ubuntu/emb-venv/bin/python /home/ubuntu/emb-server/server.py
Restart=always

[Install]
WantedBy=multi-user.target
```

## 5. 向量回填 + HNSW

```bash
# 回填 books.embedding（512 维），可断点续跑
node scripts/backfill-embeddings-fast.mjs --concurrency 4 --batch 100 --chunk 2000
```

HNSW 索引（**注意内存**：`maintenance_work_mem` 是按并行 worker 各自分配的，
在 4G 机器上要单 worker 跑）：

```sql
SET maintenance_work_mem = '2GB';
SET max_parallel_maintenance_workers = 0;   -- 否则 3 个进程各吃 1~2G 直接 OOM
CREATE INDEX IF NOT EXISTS idx_books_embedding_hnsw
  ON books USING hnsw (embedding vector_cosine_ops);
ANALYZE books;
```

## 6. 进程与反代

`/etc/systemd/system/book-ferry.service`：

```ini
[Unit]
Description=BookFerry Next.js App
After=network.target postgresql.service

[Service]
User=ubuntu
WorkingDirectory=/home/ubuntu/book-ferry
EnvironmentFile=/home/ubuntu/book-ferry/.env.local
ExecStart=/home/ubuntu/.nvm/versions/node/v22.23.2/bin/node node_modules/next/dist/bin/next start -p 3000
Restart=always

[Install]
WantedBy=multi-user.target
```

nginx：

```nginx
server {
  listen 80;
  server_name _;
  client_max_body_size 20m;
  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_read_timeout 180s;          # SSE 长连接
    proxy_buffering off;
  }
}
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now local-embed book-ferry nginx
```

验收：`curl http://127.0.0.1/api/health` → `{"healthy":true,"database":true,...}`。

## 7. 提示

- **HTTPS / 域名**：大陆机器的域名走 80/443 需 ICP 备案；临时可用纯 IP 访问（应用已兼容非安全上下文：
  `lib/utils/safe-uuid.ts` 用 `crypto.getRandomValues` 降级生成 UUID）。
- **网关**：访问控制、管理员登录、商户 AK/SK、限流与接口监控见 [API_GATEWAY.md](./API_GATEWAY.md)。
- **升级**：`git pull && npm ci && npm run build && sudo systemctl restart book-ferry`
  有新的 SQL 迁移时依次 `psql -f scripts/sql/<NNN>_*.sql`。
- **Vercel 仍可用**：`.env.example.vercel` + `vercel.json` 保留；`config.vercel.enabled`
  控制 9s 超时等 serverless 特化逻辑。