import type { Db } from './db.js';

export const BUCKETS = ['0-5', '6-10', '11+'] as const;
export type Bucket = (typeof BUCKETS)[number];

export const bucketFor = (runs: number): Bucket => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');

/** 10 for the right bucket, 3 for the one next to it, otherwise nothing. */
export function pointsFor(picked: Bucket, actual: Bucket): number {
  const distance = Math.abs(BUCKETS.indexOf(picked) - BUCKETS.indexOf(actual));
  return distance === 0 ? 10 : distance === 1 ? 3 : 0;
}

/** Records a finished over and scores everyone who called it. */
export async function scoreOver(
  db: Db, matchId: string, innings: number, over: number, runs: number,
) {
  const actual = bucketFor(runs);
  await db.query(
    `INSERT INTO over_results (match_id, innings, over_number, total_runs, actual_bucket)
     VALUES ($1, $2, $3, $4, $5)`,
    [matchId, innings, over, runs, actual],
  );
  await db.query(
    `UPDATE predictions p SET status = 'scored', points = s.points
     FROM unnest($4::text[], $5::int[]) AS s (bucket, points)
     WHERE p.match_id = $1 AND p.innings = $2 AND p.over_number = $3
       AND p.status = 'open' AND p.bucket = s.bucket`,
    [matchId, innings, over, BUCKETS, BUCKETS.map((b) => pointsFor(b, actual))],
  );
}

/** An innings can end mid-over. Calls on overs it never finished don't count. */
export const voidUnfinishedOvers = (db: Db, matchId: string, innings: number) =>
  db.query(
    `UPDATE predictions SET status = 'void'
     WHERE match_id = $1 AND innings = $2 AND status = 'open'`,
    [matchId, innings],
  );

export async function myPredictions(db: Db, matchId: string, userId: string) {
  const { rows } = await db.query(
    `SELECT p.id, p.innings, p.over_number AS over, p.bucket, p.status, p.points,
       p.created_at AS "createdAt", r.total_runs AS "actualRuns", r.actual_bucket AS "actualBucket"
     FROM predictions p LEFT JOIN over_results r
       ON r.match_id = p.match_id AND r.innings = p.innings AND r.over_number = p.over_number
     WHERE p.match_id = $1 AND p.user_id = $2
     ORDER BY p.innings DESC, p.over_number DESC LIMIT 60`,
    [matchId, userId],
  );
  return rows;
}

export interface LeaderboardRow {
  userId: string;
  rank: number;
  name: string;
  totalPoints: number;
  correctPredictions: number;
  predictions: number;
}

/** Always worked out from scored predictions, never stored. */
export async function leaderboard(db: Db, matchId: string): Promise<LeaderboardRow[]> {
  const { rows } = await db.query<LeaderboardRow>(
    `SELECT u.id AS "userId", u.name, sum(p.points)::int AS "totalPoints",
       (count(*) FILTER (WHERE p.points = 10))::int AS "correctPredictions",
       count(*)::int AS predictions,
       (rank() OVER (ORDER BY sum(p.points) DESC))::int AS rank
     FROM predictions p JOIN users u ON u.id = p.user_id
     WHERE p.match_id = $1 AND p.status = 'scored'
     GROUP BY u.id ORDER BY rank, "correctPredictions" DESC, u.name LIMIT 100`,
    [matchId],
  );
  return rows;
}
