/**
 * Local Postgres adapter compatible with the `@vercel/postgres` `sql` API.
 *
 * Supports the two call styles actually used by this codebase:
 *   1. Tagged template:  sql`SELECT ... WHERE id = ${id}`
 *   2. Query method:     sql.query<T>('SELECT ... WHERE id = $1', [id])
 *
 * Under the hood it uses node-postgres (`pg`) with a small pool so it works
 * against a self-hosted PostgreSQL (e.g. Tencent Cloud Lighthouse), not just
 * Neon/Vercel. Both the tagged template and query() return { rows, rowCount }
 * and expose a `fields` array, matching what callers expect.
 */
import 'server-only';

import { Pool, type QueryResultRow } from 'pg';

const connectionString =
  process.env.POSTGRES_URL ||
  process.env.DATABASE_URL ||
  '';

// Lazily-created singleton pool. `pg` is safe to import on the server only.
let _pool: Pool | null = null;
function getPool(): Pool {
  if (!_pool) {
    if (!connectionString) {
      throw new Error(
        '[db-adapter] POSTGRES_URL / DATABASE_URL is not set. ' +
          'Configure the PostgreSQL connection string.'
      );
    }
    _pool = new Pool({
      connectionString,
      max: Number(process.env.PGPOOL_MAX) || 10,
      idleTimeoutMillis: 20000,
      connectionTimeoutMillis: 8000,
      // Self-hosted Postgres typically uses plain TCP without SSL.
      ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : undefined,
    });
  }
  return _pool;
}

type Row = QueryResultRow;

export interface QueryResultLike<T extends Row = Row> {
  rows: T[];
  rowCount: number | null;
  fields: Array<{ name: string; dataTypeID: number }>;
  command: string;
}

function normalize<T extends Row>(res: {
  rows: T[];
  rowCount?: number | null;
  fields?: Array<{ name: string; dataTypeID: number }>;
  command?: string;
}): QueryResultLike<T> {
  return {
    rows: res.rows ?? [],
    rowCount: res.rowCount ?? res.rows?.length ?? 0,
    fields: res.fields ?? [],
    command: res.command ?? '',
  };
}

/** Tagged-template + query() function, typed loosely to match @vercel/postgres. */
function sqlImpl<T extends Row = Row>(
  strings: TemplateStringsArray | string,
  ...values: unknown[]
): Promise<QueryResultLike<T>> {
  // Tagged template usage: sql`...${v}...`
  if (Array.isArray(strings) && Array.isArray((strings as TemplateStringsArray).raw)) {
    const parts = strings as TemplateStringsArray;
    let text = '';
    const params: unknown[] = [];
    for (let i = 0; i < parts.length; i++) {
      text += parts[i];
      if (i < values.length) {
        params.push(values[i]);
        text += `$${params.length}`;
      }
    }
    return getPool().query(text, params).then((r) => normalize<T>(r));
  }

  // query() usage: sql.query('...$1...', [v])
  const text = strings as string;
  const params = (values[0] as unknown[]) ?? [];
  return getPool().query(text, params).then((r) => normalize<T>(r));
}

export const sql = Object.assign(sqlImpl, {
  query: <T extends Row = Row>(text: string, params?: unknown[]) =>
    getPool().query(text, params ?? []).then((r) => normalize<T>(r)),
}) as typeof sqlImpl & {
  query: <T extends Row = Row>(text: string, params?: unknown[]) => Promise<QueryResultLike<T>>;
};

export default sql;
