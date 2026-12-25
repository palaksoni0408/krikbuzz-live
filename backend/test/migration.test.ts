import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, expect, it } from 'vitest';
import { freshDatabase, loginAdmin, startServer, type Server } from './helpers.js';

let s: Server | undefined;
afterAll(() => s?.close());

it('upgrades a version 1 database, keeping accounts and archiving old matches', async () => {
  const url = await freshDatabase('migration');
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  await db.query(await readFile(new URL('../migrations/001_init.sql', import.meta.url), 'utf8'));
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)`);
  await db.query(`INSERT INTO schema_migrations (name) VALUES ('001_init.sql')`);
  const { default: bcrypt } = await import('bcryptjs');
  await db.query(`INSERT INTO users (username, password_hash) VALUES ('oldfan', $1)`, [await bcrypt.hash('password-1', 4)]);
  await db.query(`INSERT INTO teams (name, short_name, color) VALUES ('X', 'X', '#000000'), ('Y', 'Y', '#111111')`);
  await db.query(`INSERT INTO matches (title, team_a_id, team_b_id, venue, overs, source, starts_at)
    SELECT 'X v Y', min(id), max(id), 'Old Ground', 5, 'manual', now() FROM teams`);
  await db.end();

  s = await startServer(url, { env: { SIMULATOR: 'on' } });
  expect((await s.call('POST', '/auth/login', null, { email: 'oldfan', password: 'password-1' })).status).toBe(200);
  expect(await loginAdmin(s)).toBeTruthy();
  const { rows } = await s.pool.query('SELECT venue FROM archive.matches');
  expect(rows).toEqual([{ venue: 'Old Ground' }]);
  expect((await s.call('GET', '/matches')).body.matches.map((m: any) => m.id)).toEqual(['demo']);
  const { rows: open } = await s.pool.query(
    `SELECT tablename FROM pg_tables WHERE schemaname IN ('public', 'archive') AND NOT rowsecurity`,
  );
  expect(open).toEqual([]);
});
