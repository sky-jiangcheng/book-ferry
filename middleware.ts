/**
 * Next.js 中间件 — 安全响应头 + CORS（API 路由）。
 *
 * 认证、限流、接口日志统一由 API 网关处理：
 *   `lib/gateway.ts` 的 `withGateway(policy, handler)`（Node 运行时，可访问
 *   数据库做 AK/SK 验证、每日配额与 api_request_logs 写入）。
 *
 * 边界说明：Edge 中间件拿不到数据库，因此不再在此做业务限流；这里只做
 * 静态的安全头与 CORS 处理。
 */

import { NextRequest, NextResponse } from 'next/server';
import { getAllowedOrigin } from '@/lib/utils/cors';

function addCorsHeaders(response: NextResponse, request: NextRequest): NextResponse {
  const origin = getAllowedOrigin(request);
  if (origin) {
    response.headers.set('Access-Control-Allow-Origin', origin);
    response.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    response.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Access-Key, X-Timestamp, X-Nonce, X-Signature');
    response.headers.set('Access-Control-Max-Age', '3600');
  }
  return response;
}

/** 安全响应头：所有 API 响应都设置 */
const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

export function middleware(request: NextRequest) {
  const response = NextResponse.next();
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    response.headers.set(key, value);
  }
  return addCorsHeaders(response, request);
}

export const config = {
  matcher: '/api/:path*',
};