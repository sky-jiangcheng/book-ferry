#!/usr/bin/env node
/**
 * Fast embedding backfill for book-ferry (self-hosted Postgres + OpenRouter embeddings).
 *
 * - Reads books with `embedding IS NULL` in keyset-ordered chunks.
 * - Calls OpenRouter `/embeddings` with a bounded worker pool (many concurrent requests).
 * - Writes vectors back with one bulk UPDATE per sub-batch (unnest) instead of per-row updates.
 *
 * Usage:
 *   node scripts/backfill-embeddings-fast.mjs [--concurrency 8] [--batch 100] [--chunk 2000]
 *
 * Requires: OPENROUTER_API_KEY, POSTGRES_URL (or DATABASE_URL).
 */
import pg from 'pg';

const { Pool } = pg;

const connectionString = process.env.POSTGRES_URL || process.env.DATABASE_URL || '';
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY || '';
const LOCAL_EMBEDDING_BASE_URL = (process.env.EMBEDDING_BASE_URL || '').replace(/\/+$/, '');
const EMBEDDING_MODEL = process.env.EMBEDDING_MODEL || 'qwen/qwen3-embedding-8b';
const BASE_URL = LOCAL_EMBEDDING_BASE_URL || (process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
const DIMENSIONS = Number(process.env.EMBEDDING_DIMENSIONS || 768);

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  if (i >= 0 && process.argv[i + 1] !== undefined) return Number(process.argv[i + 1]);
  return fallback;
}

const CONCURRENCY = arg('--concurrency', 8);
const BATCH = arg('--batch', 100);
const CHUNK = arg('--chunk', 2000);

if (!connectionString) throw new Error('Missing POSTGRES_URL or DATABASE_URL');
if (!LOCAL_EMBEDDING_BASE_URL && !OPENROUTER_API_KEY) throw new Error('Missing EMBEDDING_BASE_URL or OPENROUTER_API_KEY');

const pool = new Pool({ connectionString, max: CONCURRENCY + 2 });

function buildText(row) {
  const parts = [row.title, row.author, row.book_category];
  return parts.filter(Boolean).join(' ').slice(0, 2000);
}

async function embedBatch(texts) {
  const body = JSON.stringify({ model: EMBEDDING_MODEL, input: texts, dimensions: DIMENSIONS });
  let lastErr;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const headers = {
        'Content-Type': 'application/json',
        'X-Title': 'book-ferry',
      };
      if (!LOCAL_EMBEDDING_BASE_URL && OPENROUTER_API_KEY) {
        headers.Authorization = `Bearer ${OPENROUTER_API_KEY}`;
      }
      const res = await fetch(`${BASE_URL}/embeddings`, {
        method: 'POST',
        headers,
        body,
      });
      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        throw new Error(`openrouter ${res.status}: ${detail.slice(0, 200)}`);
      }
      const json = await res.json();
      const data = Array.isArray(json?.data) ? json.data : [];
      if (data.length !== texts.length) {
        throw new Error(`embedding count mismatch: ${data.length} != ${texts.length}`);
      }
      const ordered = [...data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      for (const d of ordered) {
        if (!Array.isArray(d.embedding) || d.embedding.length !== DIMENSIONS) {
          throw new Error(`unexpected embedding dims: ${d.embedding?.length}`);
        }
      }
      return ordered.map((d) => d.embedding);
    } catch (err) {
      lastErr = err;
      const wait = 500 * attempt;
      console.warn(`[retry ${attempt}] ${String(err).slice(0, 200)}; waiting ${wait}ms`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw lastErr;
}

async function updateVectors(rows, vectors) {
  const ids = rows.map((r) => String(r.id));
  const vecs = vectors.map((v) => `[${v.join(',')}]`);
  await pool.query(
    `UPDATE books b
        SET embedding = u.vec::vector
       FROM unnest($1::bigint[], $2::text[]) AS u(id, vec)
      WHERE b.id = u.id`,
    [ids, vecs],
  );
}

async function main() {
  const { rows: c } = await pool.query('SELECT count(*)::int AS n FROM books WHERE embedding IS NULL');
  const total = c[0].n;
  console.log(`pending: ${total} books, model=${EMBEDDING_MODEL}, dims=${DIMENSIONS}, concurrency=${CONCURRENCY}, batch=${BATCH}`);

  let lastId = null;
  let processed = 0;
  const started = Date.now();

  while (true) {
    const { rows } = await pool.query(
      `SELECT id, title, author, book_category
         FROM books
        WHERE embedding IS NULL
          AND ($1::bigint IS NULL OR id > $1::bigint)
        ORDER BY id
        LIMIT $2`,
      [lastId, CHUNK],
    );
    if (rows.length === 0) break;
    lastId = rows[rows.length - 1].id;

    // split into embedding sub-batches and run them with bounded concurrency
    const batches = [];
    for (let i = 0; i < rows.length; i += BATCH) {
      batches.push(rows.slice(i, i + BATCH));
    }

    let cursor = 0;
    const workers = Array.from({ length: CONCURRENCY }, async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= batches.length) return;
        const b = batches[idx];
        const texts = b.map(buildText);
        const vectors = await embedBatch(texts);
        await updateVectors(b, vectors);
        processed += b.length;
        if (processed % 5000 < b.length) {
          const el = (Date.now() - started) / 1000;
          console.log(`progress: ${processed}/${total} (${(processed / el).toFixed(1)}/s, eta ${(((total - processed) / (processed / el)) / 60).toFixed(1)} min)`);
        }
      }
    });
    await Promise.all(workers);
  }

  const el = ((Date.now() - started) / 1000).toFixed(0);
  console.log(`DONE processed=${processed} in ${el}s`);
  await pool.end();
}

main().catch((err) => {
  console.error('FATAL', err);
  process.exit(1);
});