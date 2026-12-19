import { NextRequest, NextResponse } from 'next/server';

import {
  ADMIN_COOKIE_NAME,
  ADMIN_SESSION_TTL_MS,
  checkAdminPassword,
  createAdminSessionValue,
  isAdminAuthConfigured,
  logApiRequest,
  verifyAdminSession,
} from '@/lib/gateway';

/**
 * Admin login / logout / session probe.
 *   GET    → { authenticated, configured }
 *   POST   { password } → sets HttpOnly session cookie
 *   DELETE → clears cookie
 *
 * This route itself is NOT wrapped by withGateway (needs to be reachable
 * anonymously to log in).
 */

export async function GET(req: NextRequest) {
  const cookie = req.cookies.get(ADMIN_COOKIE_NAME)?.value;
  return NextResponse.json({
    authenticated: verifyAdminSession(cookie),
    configured: isAdminAuthConfigured(),
  });
}

export async function POST(req: NextRequest) {
  const started = Date.now();
  if (!isAdminAuthConfigured()) {
    return NextResponse.json(
      { error: '管理员登录未启用：请配置 ADMIN_PASSWORD 与 ADMIN_SESSION_SECRET' },
      { status: 503 },
    );
  }

  let password = '';
  try {
    const body = (await req.json()) as { password?: string };
    password = typeof body.password === 'string' ? body.password : '';
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }

  if (!checkAdminPassword(password)) {
    await logApiRequest({ req, status: 401, durationMs: Date.now() - started, error: 'admin login failed' }).catch(() => {});
    return NextResponse.json({ error: '密码错误' }, { status: 401 });
  }

  const value = createAdminSessionValue();
  const res = NextResponse.json({ ok: true });
  res.cookies.set(ADMIN_COOKIE_NAME, value, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: Math.floor(ADMIN_SESSION_TTL_MS / 1000),
  });
  await logApiRequest({ req, status: 200, durationMs: Date.now() - started, error: undefined }).catch(() => {});
  return res;
}

export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(ADMIN_COOKIE_NAME, '', { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 0 });
  return res;
}