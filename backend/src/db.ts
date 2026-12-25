import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';
import { log } from './log.js';

export type Pool = pg.Pool;
export type Db = Pick<pg.PoolClient, 'query'>;

export function createPool(connectionString: string, caCert?: string): Pool {
  const url = new URL(connectionString);
  const local = ['localhost', '127.0.0.1', '::1', ''].includes(url.hostname);
  // sslmode in the URL would override the ssl object below.
  url.searchParams.delete('sslmode');
  if (!local && !caCert) {
    log.warn('DATABASE_CA_CERT is not set: the database connection is encrypted but the server is not verified.');
  }
  const pool = new pg.Pool({
    connectionString: url.toString(),
    max: 8,
    connectionTimeoutMillis: 10_000,
    ssl: local ? false : caCert ? { ca: caCert } : { rejectUnauthorized: false },
  });
  // An idle connection dropped by the server must not take the process down.
  pool.on('error', (err) => log.error('Idle database connection failed', err));
  return pool;
}

export async function transaction<T>(pool: Pool, fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch((e: Error) => {
      broken = e;
    });
    throw err;
  } finally {
    client.release(broken);
  }
}

const MIGRATIONS = new URL('../migrations/', import.meta.url);

export async function migrate(pool: Pool) {
  await transaction(pool, async (db) => {
    await db.query(`SELECT pg_advisory_xact_lock(hashtext('krikbuzz:migrate'))`);
    await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)');
    await db.query('ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY');
    const { rows } = await db.query<{ name: string }>('SELECT name FROM schema_migrations');
    const done = new Set(rows.map((r) => r.name));
    const files = (await readdir(MIGRATIONS)).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      await db.query(await readFile(new URL(file, MIGRATIONS), 'utf8'));
      await db.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
    }
  });
}
