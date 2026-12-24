import type { Config } from './config.js';
import type { Pool } from './db.js';
import { transaction } from './db.js';
import { createMatch, simulateDueBall, startMatch, type BallEvent } from './matches.js';
import { VENUES } from './seed.js';

const UPCOMING = 2;
const KEEP_COMPLETED = 12;
const pick = <T>(items: T[]): T => items[Math.floor(Math.random() * items.length)]!;

type SimConfig = Pick<Config, 'SIM_OVERS' | 'SIM_BALL_INTERVAL_MS'>;

/**
 * Keeps one simulated match live and the next ones listed. Returns true when
 * the fixture list changed. Safe to run on several instances at once.
 */
export function maintainSchedule(pool: Pool, config: SimConfig): Promise<boolean> {
  return transaction(pool, async (db) => {
    const { rows: got } = await db.query<{ ok: boolean }>(
      `SELECT pg_try_advisory_xact_lock(hashtext('krikbuzz:schedule')) AS ok`,
    );
    if (!got[0]!.ok) return false;
    let changed = false;

    const { rows: matches } = await db.query(
      `SELECT id, status, starts_at <= now() AS due, starts_at, team_a_id, team_b_id FROM matches
       WHERE source = 'simulated' AND status <> 'completed' ORDER BY starts_at`,
    );
    const upcoming = matches.filter((m) => m.status === 'upcoming');
    if (!matches.some((m) => m.status === 'live')) {
      const next = upcoming[0];
      if (next?.due) {
        upcoming.shift();
        // Time to get the first predictions in.
        await startMatch(db, next.id, null, Math.max(config.SIM_BALL_INTERVAL_MS * 3, 1));
        changed = true;
      }
    }

    const { rows: teams } = await db.query<{ id: number }>('SELECT id FROM teams');
    const matchLength = config.SIM_OVERS * 12 * config.SIM_BALL_INTERVAL_MS + 180_000;
    while (upcoming.length < UPCOMING) {
      const busy = new Set(upcoming.flatMap((m) => [m.team_a_id, m.team_b_id]));
      const free = teams.map((t) => t.id).filter((id) => !busy.has(id));
      const teamAId = pick(free);
      const teamBId = pick(free.filter((id) => id !== teamAId));
      const last = upcoming.at(-1)?.starts_at ?? (matches.length || changed ? new Date() : null);
      const startsAt = last
        ? new Date(Math.max(last.getTime(), Date.now()) + matchLength)
        : new Date();
      await createMatch(db, {
        teamAId, teamBId, venue: pick(VENUES), overs: config.SIM_OVERS, startsAt, source: 'simulated',
      });
      upcoming.push({ starts_at: startsAt, team_a_id: teamAId, team_b_id: teamBId });
      changed = true;
    }
    return changed;
  });
}

/** After a simulated match ends, brings the next one forward and drops the oldest. */
export async function afterMatch(pool: Pool, config: SimConfig) {
  await pool.query(
    `UPDATE matches SET starts_at = now() + $1 * interval '1 millisecond' WHERE id = (
       SELECT id FROM matches WHERE source = 'simulated' AND status = 'upcoming'
       ORDER BY starts_at LIMIT 1)`,
    [Math.min(config.SIM_BALL_INTERVAL_MS * 8, 60_000)],
  );
  await pool.query(
    `DELETE FROM matches WHERE id IN (
       SELECT id FROM matches WHERE source = 'simulated' AND status = 'completed'
       ORDER BY completed_at DESC OFFSET $1)`,
    [KEEP_COMPLETED],
  );
}

export function startSimulator(
  pool: Pool,
  config: SimConfig,
  on: { ball: (e: BallEvent) => void; fixtures: () => void },
): () => Promise<void> {
  let stopped = false;
  let timer: NodeJS.Timeout;
  let running: Promise<void> = Promise.resolve();
  const pollMs = Math.min(1000, config.SIM_BALL_INTERVAL_MS);

  const tick = async () => {
    try {
      const event = await simulateDueBall(pool, config.SIM_BALL_INTERVAL_MS);
      if (event) on.ball(event);
      if (event?.completed) await afterMatch(pool, config);
      if (await maintainSchedule(pool, config)) on.fixtures();
    } catch (err) {
      console.error('Simulator tick failed:', err);
    }
    if (!stopped) timer = setTimeout(run, pollMs);
  };
  const run = () => {
    running = tick();
  };
  run();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}
