import 'server-only';

import { createHmac, timingSafeEqual } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';

import { sql } from '@/lib/db-adapter';

/**
 * API Gateway: identity resolution (admin session / AK·SK merchant keys /
 * anonymous), role-based authorization, rate limiting and request logging.
 *
 * Every `/api/*` route handler is wrapped with `withGateway(policy, handler)`.
 * Policies:
 *   - public : anyone (health check etc.)
 *   - query  : anonymous / merchant / admin — read & recommendation endpoints
 *   - export : merchant or admin only — exports
 *   - admin  : admin only — settings / maintenance
 */

export type Role = 'admin' | 'merchant' | 'anonymous';
export type Policy = 'public' | 'query' | 'export' | 'admin';

export interface Identity {
  role: Role;
  id: string;
  name?: string;
  ip: string;
  rateLimitPerMin?: number;
  dailyQuota?: number | null;
}

// ── Admin session (signed cookie) ────────────────────────────────────────────

export const ADMIN_COOKIE_NAME = 'bf_admin_session';
export const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000;

function adminSessionSecret(): string {
  return process.env.ADMIN_SESSION_SECRET || '';
}

function hmacHex(secret: string, data: string): string {
  return createHmac('sha256', secret).update(data).digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a), Buffer.from(b));
  } catch {
    return false;
  }
}

export function createAdminSessionValue(now: number = Date.now()): string {
  const secret = adminSessionSecret();
  if (!secret) throw new Error('ADMIN_SESSION_SECRET is not configured');
  const exp = now + ADMIN_SESSION_TTL_MS;
  return `${exp}.${hmacHex(secret, `admin:${exp}`)}`;
}

export function verifyAdminSession(value: string | undefined): boolean {
  const secret = adminSessionSecret();
  if (!secret || !value) return false;
  const dot = value.indexOf('.');
  if (dot <= 0) return false;
  const exp = Number(value.slice(0, dot));
  const sig = value.slice(dot + 1);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  return safeEqualHex(sig, hmacHex(secret, `admin:${exp}`));
}

export function checkAdminPassword(input: string): boolean {
  const expected = process.env.ADMIN_PASSWORD || '';
  if (!expected || !input) return false;
  const a = Buffer.from(input);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function isAdminAuthConfigured(): boolean {
  return Boolean(process.env.ADMIN_PASSWORD && adminSessionSecret());
}

// ── Client IP ────────────────────────────────────────────────────────────────

function cleanIp(value: string): string {
  const v = value.trim();
  // [::1]:8080 → ::1 ; 1.2.3.4:80 → 1.2.3.4
  if (v.startsWith('[')) {
    const end = v.indexOf(']');
    return end > 0 ? v.slice(1, end).toLowerCase() : v.toLowerCase();
  }
  const lastColon = v.lastIndexOf(':');
  if (lastColon > 0 && /^\d{1,3}(\.\d{1,3}){3}$/.test(v.slice(0, lastColon))) {
    return v.slice(0, lastColon).toLowerCase();
  }
  return v.toLowerCase();
}

export function clientIp(req: NextRequest): string {
  const xff = req.headers.get('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return cleanIp(first);
  }
  const real = req.headers.get('x-real-ip');
  if (real) return cleanIp(real);
  return 'unknown';
}

// ── AK/SK (merchant keys) ────────────────────────────────────────────────────

const AK_MAX_SKEW_MS = 5 * 60 * 1000;
const nonceCache = new Map<string, number>(); // nonce → expiry

function pruneNonces(now: number) {
  for (const [n, exp] of nonceCache) {
    if (exp <= now) nonceCache.delete(n);
  }
}

interface ApiKeyRow {
  access_key: string;
  secret: string;
  name: string;
  enabled: boolean;
  rate_limit_per_min: number;
  daily_quota: number | null;
}

/**
 * AK/SK signature protocol:
 *   headers : X-Access-Key, X-Timestamp (epoch ms), X-Nonce, X-Signature
 *   string  : `${METHOD}\n${PATHNAME}\n${TIMESTAMP}\n${NONCE}`
 *   sig     : hex( HMAC-SHA256( secret, string ) )
 */
async function verifyAksk(
  req: NextRequest,
  ip: string,
): Promise<{ status: 'none' | 'ok' | 'invalid'; identity?: Identity; reason?: string }> {
  const accessKey = req.headers.get('x-access-key');
  if (!accessKey) return { status: 'none' };

  const ts = req.headers.get('x-timestamp');
  const nonce = req.headers.get('x-nonce');
  const signature = req.headers.get('x-signature');
  if (!ts || !nonce || !signature) {
    return { status: 'invalid', reason: '缺少 X-Timestamp / X-Nonce / X-Signature' };
  }

  const tsMs = Number(ts);
  const now = Date.now();
  if (!Number.isFinite(tsMs) || Math.abs(now - tsMs) > AK_MAX_SKEW_MS) {
    return { status: 'invalid', reason: 'X-Timestamp 超出有效时间窗' };
  }
  pruneNonces(now);
  if (nonceCache.has(nonce)) {
    return { status: 'invalid', reason: 'X-Nonce 重复使用' };
  }

  try {
    const { rows } = await sql.query<ApiKeyRow>(
      'SELECT access_key, secret, name, enabled, rate_limit_per_min, daily_quota FROM api_keys WHERE access_key = $1',
      [accessKey],
    );
    const key = rows[0];
    if (!key || !key.enabled) {
      return { status: 'invalid', reason: 'Access Key 不存在或已停用' };
    }

    const canonical = `${req.method}\n${req.nextUrl.pathname}\n${ts}\n${nonce}`;
    const expected = hmacHex(key.secret, canonical);
    if (!safeEqualHex(signature.toLowerCase(), expected)) {
      return { status: 'invalid', reason: '签名校验失败' };
    }

    nonceCache.set(nonce, now + AK_MAX_SKEW_MS);
    // fire-and-forget usage stats
    sql
      .query(
        'UPDATE api_keys SET last_used_at = NOW(), request_count = request_count + 1 WHERE access_key = $1',
        [accessKey],
      )
      .catch(() => {});

    return {
      status: 'ok',
      identity: {
        role: 'merchant',
        id: accessKey,
        name: key.name,
        ip,
        rateLimitPerMin: key.rate_limit_per_min || 120,
        dailyQuota: key.daily_quota ?? null,
      },
    };
  } catch (error) {
    console.warn('[gateway] AK/SK lookup failed:', error);
    return { status: 'invalid', reason: 'API Key 校验服务不可用' };
  }
}

// ── Identity ─────────────────────────────────────────────────────────────────

export async function resolveIdentity(
  req: NextRequest,
): Promise<{ identity: Identity; invalidReason?: string }> {
  const ip = clientIp(req);

  const cookie = req.cookies.get(ADMIN_COOKIE_NAME)?.value;
  if (verifyAdminSession(cookie)) {
    return {
      identity: { role: 'admin', id: 'admin', name: 'admin', ip, rateLimitPerMin: 600 },
    };
  }

  const aksk = await verifyAksk(req, ip);
  if (aksk.status === 'ok' && aksk.identity) {
    return { identity: aksk.identity };
  }
  if (aksk.status === 'invalid') {
    // Do NOT silently downgrade a bad credential to anonymous.
    return {
      identity: { role: 'anonymous', id: `ip:${ip}`, ip },
      invalidReason: aksk.reason || 'AK/SK 无效',
    };
  }

  return { identity: { role: 'anonymous', id: `ip:${ip}`, ip } };
}

const POLICY_ROLES: Record<Policy, Role[]> = {
  public: ['admin', 'merchant', 'anonymous'],
  query: ['admin', 'merchant', 'anonymous'],
  export: ['admin', 'merchant'],
  admin: ['admin'],
};

// ── Rate limiting (in-process fixed window) ──────────────────────────────────

interface Bucket {
  count: number;
  windowStart: number;
}

const buckets = new Map<string, Bucket>();
let lastPrune = 0;

const ANON_LIMIT_PER_MIN = 60;
const WINDOW_MS = 60_000;

function pruneBuckets(now: number) {
  if (now - lastPrune < WINDOW_MS) return;
  lastPrune = now;
  for (const [k, b] of buckets) {
    if (now - b.windowStart > WINDOW_MS * 2) buckets.delete(k);
  }
}

function takeToken(key: string, limitPerMin: number): {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
} {
  const now = Date.now();
  pruneBuckets(now);
  const b = buckets.get(key);
  if (!b || now - b.windowStart > WINDOW_MS) {
    buckets.set(key, { count: 1, windowStart: now });
    return { allowed: true, remaining: Math.max(0, limitPerMin - 1), retryAfterSec: 0 };
  }
  if (b.count >= limitPerMin) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSec: Math.max(1, Math.ceil((b.windowStart + WINDOW_MS - now) / 1000)),
    };
  }
  b.count += 1;
  return { allowed: true, remaining: Math.max(0, limitPerMin - b.count), retryAfterSec: 0 };
}

/** Reusable header set for responses */
export function rateLimitHeaders(limit: number, remaining: number): Record<string, string> {
  return {
    'X-RateLimit-Limit': String(limit),
    'X-RateLimit-Remaining': String(remaining),
  };
}

// ── API request logging ──────────────────────────────────────────────────────

export interface ApiLogEntry {
  req: NextRequest;
  status: number;
  durationMs: number;
  identity?: Identity;
  error?: string;
}

export async function logApiRequest(entry: ApiLogEntry): Promise<void> {
  const { req, status, durationMs, identity } = entry;
  try {
    const ua = (req.headers.get('user-agent') || '').slice(0, 300);
    await sql.query(
      `INSERT INTO api_request_logs
         (method, path, status, duration_ms, caller_type, caller_id, ip, user_agent, error)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        req.method,
        req.nextUrl.pathname.slice(0, 200),
        status,
        Math.round(durationMs),
        identity?.role || 'anonymous',
        identity ? identity.id.slice(0, 128) : null,
        clientIp(req),
        ua,
        entry.error ? entry.error.slice(0, 500) : null,
      ],
    );
  } catch (error) {
    console.warn('[gateway] api_request_logs insert failed:', error);
  }
}

// ── Daily quota for merchants ────────────────────────────────────────────────

async function dailyQuotaExceeded(identity: Identity): Promise<boolean> {
  if (identity.role !== 'merchant' || identity.dailyQuota == null) return false;
  try {
    const { rows } = await sql.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM api_request_logs
        WHERE caller_id = $1 AND ts >= date_trunc('day', NOW())`,
      [identity.id],
    );
    return (rows[0]?.n ?? 0) >= identity.dailyQuota;
  } catch {
    return false;
  }
}

// ── The gateway wrapper ──────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handler = (req: NextRequest, ctx?: any) => Promise<Response> | Response;

const SKIP_LOG_PATHS = ['/api/health'];

export function withGateway(policy: Policy, handler: Handler): Handler {
  return async (req: NextRequest, ctx?: unknown): Promise<Response> => {
    const started = Date.now();

    const { identity, invalidReason } = await resolveIdentity(req);

    if (invalidReason) {
      const res = NextResponse.json(
        { error: `AK/SK 鉴权失败：${invalidReason}` },
        { status: 401 },
      );
      await logApiRequest({ req, status: 401, durationMs: Date.now() - started, identity, error: invalidReason });
      return res;
    }

    const allowedRoles = POLICY_ROLES[policy];
    if (!allowedRoles.includes(identity.role)) {
      const status = identity.role === 'anonymous' ? 401 : 403;
      const message =
        status === 401
          ? '需要登录或提供 AK/SK 凭据'
          : '当前身份无权访问该接口';
      const res = NextResponse.json({ error: message }, { status });
      await logApiRequest({ req, status, durationMs: Date.now() - started, identity, error: message });
      return res;
    }

    // Rate limiting — anonymous per IP, merchant per key, admin generous.
    const limit =
      identity.role === 'merchant'
        ? identity.rateLimitPerMin ?? 120
        : identity.role === 'admin'
          ? 600
          : ANON_LIMIT_PER_MIN;
    const bucketKey = `${identity.role}:${identity.role === 'anonymous' ? identity.ip : identity.id}`;
    const token = takeToken(bucketKey, limit);
    if (!token.allowed) {
      const res = NextResponse.json(
        { error: '请求过于频繁，请稍后再试', retry_after: token.retryAfterSec },
        {
          status: 429,
          headers: { 'Retry-After': String(token.retryAfterSec), ...rateLimitHeaders(limit, 0) },
        },
      );
      await logApiRequest({ req, status: 429, durationMs: Date.now() - started, identity, error: 'rate limited' });
      return res;
    }

    if (await dailyQuotaExceeded(identity)) {
      const res = NextResponse.json(
        { error: '已达到每日调用配额上限' },
        { status: 429 },
      );
      await logApiRequest({ req, status: 429, durationMs: Date.now() - started, identity, error: 'daily quota' });
      return res;
    }

    try {
      const res = await handler(req, ctx);
      if (!SKIP_LOG_PATHS.includes(req.nextUrl.pathname)) {
        await logApiRequest({ req, status: res.status, durationMs: Date.now() - started, identity });
      }
      return res;
    } catch (error) {
      await logApiRequest({
        req,
        status: 500,
        durationMs: Date.now() - started,
        identity,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  };
}

export { NextResponse as _gwNextResponse };