import { NextRequest, NextResponse } from 'next/server';

import { sql } from '@/lib/db-adapter';
import { withGateway } from '@/lib/gateway';

/**
 * API monitoring — admin only.
 *
 *   GET /api/admin/monitor?hours=24
 *     → summary (total / 2xx / 4xx / 5xx / avg & p95 latency), top paths,
 *       top callers, hourly timeline, recent errors, rate-limit hits.
 */
export const GET = withGateway('admin', async (req: NextRequest) => {
  const hoursRaw = Number(req.nextUrl.searchParams.get('hours') || 24);
  const hours = Number.isFinite(hoursRaw) && hoursRaw > 0 && hoursRaw <= 168 ? Math.floor(hoursRaw) : 24;

  const windowSql = `ts >= NOW() - ($1::int * interval '1 hour')`;

  const [summary, topPaths, topCallers, timeline, recentErrors] = await Promise.all([
    sql.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE status BETWEEN 200 AND 299)::int AS s2xx,
              COUNT(*) FILTER (WHERE status BETWEEN 400 AND 499)::int AS s4xx,
              COUNT(*) FILTER (WHERE status >= 500)::int AS s5xx,
              COUNT(*) FILTER (WHERE status = 429)::int AS s429,
              COALESCE(ROUND(AVG(duration_ms))::int, 0) AS avg_ms,
              COALESCE(ROUND(percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms))::int, 0) AS p95_ms
         FROM api_request_logs WHERE ${windowSql}`,
      [hours],
    ),
    sql.query(
      `SELECT path,
              COUNT(*)::int AS count,
              COALESCE(ROUND(AVG(duration_ms))::int, 0) AS avg_ms,
              COUNT(*) FILTER (WHERE status >= 400)::int AS errors
         FROM api_request_logs WHERE ${windowSql}
        GROUP BY path ORDER BY count DESC LIMIT 10`,
      [hours],
    ),
    sql.query(
      `SELECT caller_type, COALESCE(caller_id, '-') AS caller_id, COUNT(*)::int AS count
         FROM api_request_logs WHERE ${windowSql}
        GROUP BY caller_type, caller_id ORDER BY count DESC LIMIT 10`,
      [hours],
    ),
    sql.query(
      `SELECT date_trunc('hour', ts) AS bucket,
              COUNT(*)::int AS count,
              COUNT(*) FILTER (WHERE status >= 400)::int AS errors
         FROM api_request_logs WHERE ${windowSql}
        GROUP BY 1 ORDER BY 1`,
      [hours],
    ),
    sql.query(
      `SELECT ts, method, path, status, duration_ms, caller_type, error
         FROM api_request_logs WHERE status >= 400
        ORDER BY ts DESC LIMIT 20`,
    ),
  ]);

  return NextResponse.json({
    window_hours: hours,
    summary: summary.rows[0] || null,
    top_paths: topPaths.rows,
    top_callers: topCallers.rows,
    timeline: timeline.rows,
    recent_errors: recentErrors.rows,
  });
});