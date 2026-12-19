import { randomBytes } from 'crypto';

import { NextRequest, NextResponse } from 'next/server';

import { sql } from '@/lib/db-adapter';
import { withGateway } from '@/lib/gateway';

/**
 * Merchant AK/SK management — admin only.
 *
 *   GET    → list keys (secret never returned)
 *   POST   { name, rateLimitPerMin?, dailyQuota? } → create, returns AK + SK once
 *   DELETE ?access_key=... → revoke
 */
export const GET = withGateway('admin', async () => {
  const { rows } = await sql.query(
    `SELECT id, name, access_key, enabled, rate_limit_per_min, daily_quota,
            request_count, last_used_at, created_at
       FROM api_keys ORDER BY created_at DESC`,
  );
  return NextResponse.json({ keys: rows });
});

export const POST = withGateway('admin', async (req: NextRequest) => {
  const body = (await req.json().catch(() => ({}))) as {
    name?: string;
    rateLimitPerMin?: number;
    dailyQuota?: number | null;
  };
  const name = (body.name || '').trim();
  if (!name) {
    return NextResponse.json({ error: '请填写商户名称' }, { status: 400 });
  }
  const rate = Number.isFinite(Number(body.rateLimitPerMin)) && Number(body.rateLimitPerMin) > 0
    ? Math.floor(Number(body.rateLimitPerMin))
    : 120;
  const quota =
    body.dailyQuota === null || body.dailyQuota === undefined || Number(body.dailyQuota) <= 0
      ? null
      : Math.floor(Number(body.dailyQuota));

  const accessKey = `bfak_${randomBytes(8).toString('hex')}`;
  const secret = `bfsk_${randomBytes(24).toString('hex')}`;

  const { rows } = await sql.query(
    `INSERT INTO api_keys (name, access_key, secret, rate_limit_per_min, daily_quota)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, name, access_key, enabled, rate_limit_per_min, daily_quota, created_at`,
    [name, accessKey, secret, rate, quota],
  );

  // Secret is returned ONCE — store it client-side; it cannot be recovered later.
  return NextResponse.json({ key: rows[0], secret });
});

export const DELETE = withGateway('admin', async (req: NextRequest) => {
  const accessKey = req.nextUrl.searchParams.get('access_key') || '';
  if (!accessKey) {
    return NextResponse.json({ error: '缺少 access_key 参数' }, { status: 400 });
  }
  await sql.query('DELETE FROM api_keys WHERE access_key = $1', [accessKey]);
  return NextResponse.json({ ok: true });
});