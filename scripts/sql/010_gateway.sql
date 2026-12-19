-- 010_gateway: API Gateway tables (AK/SK merchants + API request logs)
-- Safe/idempotent; run via psql.

CREATE TABLE IF NOT EXISTS api_keys (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  access_key TEXT NOT NULL UNIQUE,
  secret TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  rate_limit_per_min INTEGER NOT NULL DEFAULT 120,
  daily_quota INTEGER,
  request_count BIGINT NOT NULL DEFAULT 0,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS api_request_logs (
  id BIGSERIAL PRIMARY KEY,
  ts TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  status INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  caller_type TEXT NOT NULL DEFAULT 'anonymous',
  caller_id TEXT,
  ip TEXT,
  user_agent TEXT,
  error TEXT
);

CREATE INDEX IF NOT EXISTS idx_api_logs_ts ON api_request_logs (ts DESC);
CREATE INDEX IF NOT EXISTS idx_api_logs_path ON api_request_logs (path);
CREATE INDEX IF NOT EXISTS idx_api_logs_caller ON api_request_logs (caller_id, ts DESC);