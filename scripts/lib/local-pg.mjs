/**
 * Minimal @vercel/postgres-compatible helpers for maintenance scripts, backed
 * by node-postgres (`pg`) so they work with a self-hosted PostgreSQL.
 *
 * Usage parity with the scripts:
 *   await sql`SELECT ... WHERE id = ${id}`
 *   await sql.query('SELECT ... WHERE id = $1', [id])
 * Returns pg's QueryResult directly ({ rows, rowCount, fields, command }),
 * which is what the scripts consume.
 */
import pg from 'pg';

const { Pool } = pg;

export function createPool(options = {}) {
  const connectionString =
    options.connectionString || process.env.POSTGRES_URL || process.env.DATABASE_URL || '';

  if (!connectionString) {
    console.warn('[local-pg] POSTGRES_URL / DATABASE_URL is not set');
  }

  return new Pool({
    max: 5,
    connectionTimeoutMillis: 8000,
    ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : undefined,
    ...options,
    connectionString,
  });
}

// Lazy shared pool for the `sql` template — created on first use, so scripts
// that call `loadEnvFile()` after static imports still get the right URL.
let sharedPool = null;

function getPool() {
  if (!sharedPool) {
    sharedPool = createPool();
  }
  return sharedPool;
}

function sqlImpl(strings, ...values) {
  // Tagged template
  if (Array.isArray(strings) && Array.isArray(strings.raw)) {
    let text = '';
    const params = [];
    for (let i = 0; i < strings.length; i++) {
      text += strings[i];
      if (i < values.length) {
        params.push(values[i]);
        text += `$${params.length}`;
      }
    }
    return getPool().query(text, params);
  }
  // Called as a plain function with a string (rare in scripts)
  return getPool().query(strings, values[0] ?? []);
}

export const sql = Object.assign(sqlImpl, {
  query: (text, params) => getPool().query(text, params ?? []),
  end: () => (sharedPool ? sharedPool.end() : Promise.resolve()),
});

export default sql;