import type { Db, Pool } from './db.js';
import { transaction } from './db.js';
import { HttpError } from './errors.js';
import type { MatchSummary, Team } from './matches.js';

export interface Option {
  key: string;
  label: string;
  min?: number;
  max?: number;
}

export const POINTS = { over_runs: 10, innings_total: 30, winner: 50 } as const;

function bands(edges: number[]): Option[] {
  // [6, 10] becomes 0-5, 6-9, 10+
  return [0, ...edges].map((min, i) => {
    const next = edges[i];
    return next === undefined
      ? { key: `${min}+`, label: `${min} or more`, min }
      : { key: `${min}-${next - 1}`, label: `${min} to ${next - 1}`, min, max: next - 1 };
  });
}

export const OVER_BANDS = bands([5, 9, 14]);
export const totalBands = (overs: number) =>
  bands([7, 8.5, 10].map((rate) => Math.round(rate * overs)));

export const bandFor = (options: Option[], value: number) =>
  options.find((o) => value >= (o.min ?? 0) && value <= (o.max ?? Infinity))?.key ?? null;

/** The innings total can be called until 30% of the overs have started. */
const totalLockOver = (overs: number) => Math.max(1, Math.ceil(overs * 0.3));

async function open(
  db: Db,
  matchId: string,
  kind: keyof typeof POINTS,
  innings: number,
  overNo: number,
  prompt: string,
  options: Option[],
) {
  await db.query(
    `INSERT INTO questions (match_id, kind, innings, over_no, prompt, options, points)
     VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
    [matchId, kind, innings, overNo, prompt, JSON.stringify(options), POINTS[kind]],
  );
}

const openOver = (db: Db, matchId: string, innings: number, overNo: number, batting: Team) =>
  open(
    db, matchId, 'over_runs', innings, overNo,
    `How many runs will ${batting.name} score in over ${overNo + 1}?`,
    OVER_BANDS,
  );

const lock = (db: Db, matchId: string, kind: string, innings: number, overNo: number) =>
  db.query(
    `UPDATE questions SET status = 'locked'
     WHERE match_id = $1 AND kind = $2 AND innings = $3 AND over_no = $4 AND status = 'open'`,
    [matchId, kind, innings, overNo],
  );

/** Pays out a question. A null answer voids it. */
async function settle(
  db: Db, matchId: string, kind: string, innings: number, overNo: number, answer: string | null,
) {
  const { rows } = await db.query<{ id: string; points: number }>(
    `UPDATE questions SET status = $5, correct_option = $6
     WHERE match_id = $1 AND kind = $2 AND innings = $3 AND over_no = $4
       AND status IN ('open', 'locked')
     RETURNING id, points`,
    [matchId, kind, innings, overNo, answer === null ? 'void' : 'settled', answer],
  );
  const q = rows[0];
  if (!q || answer === null) return;
  await db.query(
    `WITH marked AS (
       UPDATE predictions SET awarded = CASE WHEN option_key = $2 THEN $3::int ELSE 0 END
       WHERE question_id = $1 AND awarded IS NULL
       RETURNING user_id, awarded
     )
     UPDATE users u SET points = u.points + marked.awarded,
       picks_settled = u.picks_settled + 1,
       picks_correct = u.picks_correct + (marked.awarded > 0)::int
     FROM marked WHERE u.id = marked.user_id`,
    [q.id, answer, q.points],
  );
}

export async function matchStarted(db: Db, match: MatchSummary, batting: Team) {
  await open(db, match.id, 'winner', 1, 0, 'Who will win the match?', [
    { key: String(match.teamA.id), label: match.teamA.name },
    { key: String(match.teamB.id), label: match.teamB.name },
  ]);
  await open(
    db, match.id, 'innings_total', 1, 0,
    `How many runs will ${batting.name} finish on?`,
    totalBands(match.overs),
  );
  await openOver(db, match.id, 1, 0, batting);
}

export async function overStarted(
  db: Db, match: MatchSummary, innings: number, overNo: number, batting: Team,
) {
  await lock(db, match.id, 'over_runs', innings, overNo);
  if (overNo + 1 < match.overs) await openOver(db, match.id, innings, overNo + 1, batting);
  if (innings === 1 && overNo + 1 >= totalLockOver(match.overs)) {
    await lock(db, match.id, 'innings_total', 1, 0);
  }
}

export const overEnded = (db: Db, matchId: string, innings: number, overNo: number, runs: number) =>
  settle(db, matchId, 'over_runs', innings, overNo, bandFor(OVER_BANDS, runs));

const voidUnbowledOvers = (db: Db, matchId: string) =>
  db.query(
    `UPDATE questions SET status = 'void'
     WHERE match_id = $1 AND kind = 'over_runs' AND status IN ('open', 'locked')`,
    [matchId],
  );

export async function firstInningsEnded(db: Db, match: MatchSummary, runs: number, chasing: Team) {
  await voidUnbowledOvers(db, match.id);
  await settle(db, match.id, 'innings_total', 1, 0, bandFor(totalBands(match.overs), runs));
  await lock(db, match.id, 'winner', 1, 0);
  await openOver(db, match.id, 2, 0, chasing);
}

export async function matchEnded(db: Db, matchId: string, winnerId: number | null) {
  await voidUnbowledOvers(db, matchId);
  await settle(db, matchId, 'winner', 1, 0, winnerId === null ? null : String(winnerId));
}

export async function listQuestions(db: Db, matchId: string, userId: string | null) {
  const { rows } = await db.query(
    `SELECT q.*, p.option_key, p.awarded,
       (SELECT coalesce(jsonb_object_agg(v.option_key, v.n), '{}') FROM
          (SELECT option_key, count(*)::int AS n FROM predictions
           WHERE question_id = q.id GROUP BY option_key) v) AS votes
     FROM questions q LEFT JOIN predictions p ON p.question_id = q.id AND p.user_id = $2
     WHERE q.match_id = $1
     ORDER BY (q.status = 'open') DESC, (q.status = 'locked') DESC, q.innings DESC, q.over_no DESC, q.created_at`,
    [matchId, userId],
  );
  return rows.map((q) => ({
    id: q.id as string,
    kind: q.kind as keyof typeof POINTS,
    prompt: q.prompt as string,
    options: (q.options as Option[]).map(({ key, label }) => ({ key, label })),
    points: q.points as number,
    status: q.status as 'open' | 'locked' | 'settled' | 'void',
    correctOption: q.correct_option as string | null,
    votes: q.votes as Record<string, number>,
    myPick: q.option_key as string | null,
    awarded: q.awarded as number | null,
  }));
}

export function predict(pool: Pool, questionId: string, userId: string, option: string) {
  return transaction(pool, async (db) => {
    // The share lock makes a first ball that would close the question wait for us.
    const { rows } = await db.query(
      'SELECT match_id, options, status FROM questions WHERE id = $1 FOR SHARE',
      [questionId],
    );
    const q = rows[0];
    if (!q) throw new HttpError(404, 'That question does not exist.');
    if (q.status !== 'open') throw new HttpError(409, 'Predictions for this have closed.');
    if (!(q.options as Option[]).some((o) => o.key === option)) {
      throw new HttpError(400, 'That is not one of the options.');
    }
    await db.query(
      `INSERT INTO predictions (question_id, user_id, option_key) VALUES ($1, $2, $3)
       ON CONFLICT (question_id, user_id) DO UPDATE SET option_key = EXCLUDED.option_key`,
      [questionId, userId, option],
    );
    return q.match_id as string;
  });
}

/** Overall standings, or one match's when a match is given. */
export async function leaderboard(db: Db, matchId: string | null, userId: string | null) {
  const scores = matchId
    ? `SELECT u.id, u.username, coalesce(sum(p.awarded), 0)::int AS points,
         (count(*) FILTER (WHERE p.awarded > 0))::int AS correct, count(p.awarded)::int AS settled
       FROM users u JOIN predictions p ON p.user_id = u.id JOIN questions q ON q.id = p.question_id
       WHERE q.match_id = $2 GROUP BY u.id`
    : `SELECT id, username, points, picks_correct AS correct, picks_settled AS settled
       FROM users WHERE picks_settled > 0`;
  const { rows } = await db.query(
    `WITH scores AS (${scores}), ranked AS (
       SELECT *, rank() OVER (ORDER BY points DESC)::int AS rank,
         row_number() OVER (ORDER BY points DESC, username) AS place
       FROM scores)
     SELECT id, username, points, correct, settled, rank FROM ranked
     WHERE place <= 50 OR id = $1 ORDER BY place`,
    matchId ? [userId, matchId] : [userId],
  );
  return rows.map(({ id, ...row }) => ({ ...row, isMe: id === userId }));
}
