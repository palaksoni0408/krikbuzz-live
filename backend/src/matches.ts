import type { Db, Pool } from './db.js';
import { transaction } from './db.js';
import { describe } from './commentary.js';
import {
  ballSymbol,
  eligibleBowlers,
  formatOvers,
  isLegal,
  nextDelivery,
  replay,
  RuleError,
  scorecard,
  totalRuns,
  type BallOutcome,
  type Delivery,
  type InningsState,
  type Player,
} from './engine.js';
import { HttpError } from './errors.js';
import * as questions from './questions.js';
import { chooseBowler, simulateBall } from './simulator.js';

export interface Team {
  id: number;
  name: string;
  shortName: string;
  color: string;
}

export interface MatchSummary {
  id: string;
  title: string;
  venue: string;
  overs: number;
  source: 'simulated' | 'manual';
  status: 'upcoming' | 'live' | 'completed';
  teamA: Team;
  teamB: Team;
  tossWinnerId: number | null;
  battingFirstId: number | null;
  winnerId: number | null;
  result: string | null;
  startsAt: Date;
  completedAt: Date | null;
  scores: { teamId: number; runs: number; wickets: number; overs: string }[];
}

const MATCH_SQL = `
  SELECT m.*, row_to_json(a) AS team_a, row_to_json(b) AS team_b
  FROM matches m JOIN teams a ON a.id = m.team_a_id JOIN teams b ON b.id = m.team_b_id`;

const toTeam = (t: any): Team => ({
  id: t.id,
  name: t.name,
  shortName: t.short_name,
  color: t.color,
});

const toSummary = (r: any): MatchSummary => ({
  id: r.id,
  title: r.title,
  venue: r.venue,
  overs: r.overs,
  source: r.source,
  status: r.status,
  teamA: toTeam(r.team_a),
  teamB: toTeam(r.team_b),
  tossWinnerId: r.toss_winner_id,
  battingFirstId: r.batting_first_id,
  winnerId: r.winner_id,
  result: r.result,
  startsAt: r.starts_at,
  completedAt: r.completed_at,
  scores: r.summary,
});

const toDelivery = (r: any): Delivery => ({
  seq: r.seq,
  overNo: r.over_no,
  ballNo: r.ball_no,
  strikerId: r.striker_id,
  nonStrikerId: r.non_striker_id,
  bowlerId: r.bowler_id,
  runsBat: r.runs_bat,
  extraType: r.extra_type,
  extraRuns: r.extra_runs,
  wicketType: r.wicket_type,
  dismissedId: r.dismissed_id,
  fielderId: r.fielder_id,
});

const toComment = (r: any) => ({
  id: Number(r.id),
  innings: r.innings as number,
  over: `${r.over_no}.${r.ball_no}`,
  symbol: ballSymbol(toDelivery(r)),
  isWicket: r.wicket_type !== null,
  isBoundary: r.runs_bat === 4 || r.runs_bat === 6,
  runs: totalRuns(toDelivery(r)),
  text: r.commentary as string,
  at: r.created_at as Date,
});
export type Comment = ReturnType<typeof toComment>;

export async function listMatches(db: Db): Promise<MatchSummary[]> {
  const { rows } = await db.query(
    `(${MATCH_SQL} WHERE m.status = 'live' ORDER BY m.starts_at DESC LIMIT 20)
     UNION ALL
     (${MATCH_SQL} WHERE m.status = 'upcoming' ORDER BY m.starts_at LIMIT 20)
     UNION ALL
     (${MATCH_SQL} WHERE m.status = 'completed' ORDER BY m.completed_at DESC LIMIT 20)`,
  );
  return rows.map(toSummary);
}

interface Side {
  number: 1 | 2;
  batting: Team;
  bowling: Team;
  order: Player[];
  fielding: Player[];
  balls: Delivery[];
  state: InningsState;
  target: number | null;
}

interface Loaded {
  match: MatchSummary;
  sides: Side[];
  rows: any[];
}

async function load(db: Db, id: string, lock = false): Promise<Loaded> {
  const found = await db.query(`${MATCH_SQL} WHERE m.id = $1 ${lock ? 'FOR UPDATE OF m' : ''}`, [id]);
  if (!found.rows[0]) throw new HttpError(404, 'That match does not exist.');
  const match = toSummary(found.rows[0]);
  // One query at a time: a transaction client can't run them in parallel.
  const players = await db.query(
    'SELECT id, team_id, name, role FROM players WHERE team_id = ANY($1) ORDER BY batting_order',
    [[match.teamA.id, match.teamB.id]],
  );
  const { rows } = await db.query(
    'SELECT * FROM deliveries WHERE match_id = $1 ORDER BY innings, seq',
    [id],
  );
  return { match, rows, sides: buildSides(match, players.rows, rows) };
}

function buildSides(match: MatchSummary, players: any[], rows: any[]): Side[] {
  if (match.status === 'upcoming' || !match.battingFirstId) return [];
  const { teamA, teamB } = match;
  const first = match.battingFirstId === teamA.id ? teamA : teamB;
  const second = first === teamA ? teamB : teamA;
  const squad = (team: Team): Player[] =>
    players.filter((p) => p.team_id === team.id).map(({ id, name, role }) => ({ id, name, role }));

  const side = (number: 1 | 2, batting: Team, bowling: Team, target: number | null): Side => {
    const balls = rows.filter((r) => r.innings === number).map(toDelivery);
    const order = squad(batting);
    return {
      number,
      batting,
      bowling,
      order,
      fielding: squad(bowling),
      balls,
      target,
      state: replay(order, balls, match.overs, target),
    };
  };
  const one = side(1, first, second, null);
  return one.state.complete ? [one, side(2, second, first, one.state.runs + 1)] : [one];
}

function present({ match, sides, rows }: Loaded) {
  const innings = sides.map((s) => ({
    number: s.number,
    team: s.batting,
    bowlingTeam: s.bowling,
    runs: s.state.runs,
    wickets: s.state.wickets,
    overs: formatOvers(s.state.legalBalls),
    complete: s.state.complete,
    target: s.target,
    runRate: s.state.legalBalls
      ? Number(((s.state.runs / s.state.legalBalls) * 6).toFixed(2))
      : 0,
    ...scorecard(s.order, s.fielding, s.balls, s.state),
  }));

  const side = sides.at(-1);
  const card = innings.at(-1);
  let current = null;
  if (side && card && match.status === 'live') {
    const { state } = side;
    const lastBall = side.balls.at(-1);
    // Between overs the strip keeps showing the over that just ended.
    const overNo = state.bowlerId === null && lastBall ? lastBall.overNo : Math.floor(state.legalBalls / 6);
    const thisOver = side.balls.filter((b) => b.overNo === overNo);
    const ballsLeft = match.overs * 6 - state.legalBalls;
    const needed = side.target !== null ? Math.max(side.target - state.runs, 0) : null;
    const bowlerId = state.bowlerId ?? state.lastOverBowlerId;
    current = {
      innings: side.number,
      striker: card.batting.find((b) => b.playerId === state.strikerId) ?? null,
      nonStriker: card.batting.find((b) => b.playerId === state.nonStrikerId) ?? null,
      bowler: card.bowling.find((b) => b.playerId === bowlerId) ?? null,
      freeHit: state.freeHit,
      overNumber: overNo + 1,
      overRuns: thisOver.reduce((sum, b) => sum + totalRuns(b), 0),
      thisOver: thisOver.map((b) => ({
        symbol: ballSymbol(b),
        legal: isLegal(b),
      })),
      ballsLeft,
      runsNeeded: needed,
      requiredRate:
        needed !== null && ballsLeft > 0 ? Number(((needed / ballsLeft) * 6).toFixed(2)) : null,
      /** Who may bowl the next ball; the scoring panel picks from these. */
      nextBowlers: eligibleBowlers(side.fielding, side.balls, state, match.overs).map((p) => ({
        id: p.id,
        name: p.name,
      })),
    };
  }
  return { match, innings, current, commentary: rows.slice(-30).reverse().map(toComment) };
}
export type Snapshot = ReturnType<typeof present>;

export async function getSnapshot(db: Db, id: string): Promise<Snapshot> {
  return present(await load(db, id));
}

export async function getCommentary(db: Db, id: string, before: number | null, limit: number) {
  const { rows } = await db.query(
    `SELECT * FROM deliveries WHERE match_id = $1 AND ($2::bigint IS NULL OR id < $2)
     ORDER BY id DESC LIMIT $3`,
    [id, before, limit],
  );
  return rows.map(toComment);
}

export interface BallEvent {
  matchId: string;
  snapshot: Snapshot;
  ball: Comment | null;
  questionsChanged: boolean;
  settled: boolean;
  completed: boolean;
}

export interface BallInput {
  outcome: BallOutcome;
  bowlerId?: number;
  commentary?: string;
}

/**
 * Bowls one ball. Passing no input lets the simulator decide.
 * The match row is locked throughout, so balls, predictions and settlement
 * always happen in order, whichever server instance they arrive at.
 */
async function bowl(db: Db, id: string, input: BallInput | null, nextBallMs: number | null) {
  const loaded = await load(db, id, true);
  const { match, sides } = loaded;
  if (match.status !== 'live') throw new HttpError(409, 'That match is not live.');
  const side = sides.at(-1)!;
  const { state, balls, order, fielding } = side;
  const player = (pid: number | null) => [...order, ...fielding].find((p) => p.id === pid);

  let bowlerId: number;
  let outcome: BallOutcome;
  if (input) {
    const eligible = eligibleBowlers(fielding, balls, state, match.overs);
    const chosen = input.bowlerId ?? state.bowlerId;
    if (!chosen) throw new RuleError('Choose a bowler for the new over.');
    if (!eligible.some((p) => p.id === chosen)) {
      throw new RuleError('That player can\'t bowl this ball.');
    }
    if (input.outcome.fielderId && !fielding.some((p) => p.id === input.outcome.fielderId)) {
      throw new RuleError('The fielder has to be on the fielding side.');
    }
    bowlerId = chosen;
    outcome = input.outcome;
  } else {
    const bowler = chooseBowler(fielding, balls, state, match.overs);
    bowlerId = bowler.id;
    outcome = simulateBall({
      striker: player(state.strikerId)!,
      bowler,
      fielding,
      state,
      overs: match.overs,
      target: side.target,
    });
  }

  const ball = nextDelivery(state, balls, bowlerId, outcome);
  const text =
    input?.commentary ??
    describe(
      ball,
      {
        striker: player(ball.strikerId)!.name,
        bowler: player(ball.bowlerId)!.name,
        dismissed: player(ball.dismissedId)?.name,
        fielder: player(ball.fielderId ?? null)?.name,
      },
      state.freeHit,
    );
  await db.query(
    `INSERT INTO deliveries (match_id, innings, seq, over_no, ball_no, striker_id, non_striker_id,
       bowler_id, runs_bat, extra_type, extra_runs, wicket_type, dismissed_id, fielder_id, commentary)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [
      id, side.number, ball.seq, ball.overNo, ball.ballNo, ball.strikerId, ball.nonStrikerId,
      ball.bowlerId, ball.runsBat, ball.extraType, ball.extraRuns, ball.wicketType,
      ball.dismissedId, ball.fielderId, text,
    ],
  );

  const after = [...balls, ball];
  const newState = replay(order, after, match.overs, side.target);
  let questionsChanged = false;
  let settled = false;

  if (!balls.some((b) => b.overNo === ball.overNo)) {
    await questions.overStarted(db, match, side.number, ball.overNo, side.batting);
    questionsChanged = true;
  }
  if (newState.complete || (isLegal(ball) && newState.legalBalls % 6 === 0)) {
    const overRuns = after
      .filter((b) => b.overNo === ball.overNo)
      .reduce((sum, b) => sum + totalRuns(b), 0);
    await questions.overEnded(db, id, side.number, ball.overNo, overRuns);
    questionsChanged = settled = true;
  }

  let completed = false;
  if (newState.complete && side.number === 1) {
    await questions.firstInningsEnded(db, match, newState.runs, side.bowling);
  } else if (newState.complete) {
    completed = true;
    const { winner, result } = decide(side, newState);
    await questions.matchEnded(db, id, winner?.id ?? null);
    await db.query(
      `UPDATE matches SET status = 'completed', winner_id = $2, result = $3, completed_at = now()
       WHERE id = $1`,
      [id, winner?.id ?? null, result],
    );
  }
  await saveSummary(db, id, sides.map((s) => (s === side ? { ...s, state: newState } : s)));

  // Give people a moment between innings.
  const pause = newState.complete ? 4 : 1;
  await db.query(
    `UPDATE matches SET next_ball_at = now() + $2 * interval '1 millisecond' WHERE id = $1`,
    [id, completed || nextBallMs === null ? null : nextBallMs * pause],
  );

  const snapshot = present(await load(db, id));
  return {
    matchId: id,
    snapshot,
    ball: snapshot.commentary[0] ?? null,
    questionsChanged,
    settled,
    completed,
  } satisfies BallEvent;
}

function decide(chase: Side, state: InningsState) {
  const target = chase.target!;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (state.runs >= target) {
    const left = chase.order.length - 1 - state.wickets;
    return { winner: chase.batting, result: `${chase.batting.name} won by ${plural(left, 'wicket')}` };
  }
  if (state.runs === target - 1) return { winner: null, result: 'Match tied' };
  return {
    winner: chase.bowling,
    result: `${chase.bowling.name} won by ${plural(target - 1 - state.runs, 'run')}`,
  };
}

function saveSummary(db: Db, id: string, sides: Side[]) {
  const summary = sides
    .filter((s) => s.number === 1 || s.state.legalBalls > 0 || s.state.runs > 0)
    .map((s) => ({
      teamId: s.batting.id,
      runs: s.state.runs,
      wickets: s.state.wickets,
      overs: formatOvers(s.state.legalBalls),
    }));
  return db.query('UPDATE matches SET summary = $2 WHERE id = $1', [id, JSON.stringify(summary)]);
}

export function recordBall(pool: Pool, id: string, input: BallInput) {
  return transaction(pool, async (db) => {
    await assertManual(db, id);
    return bowl(db, id, input, null);
  });
}

async function assertManual(db: Db, id: string) {
  const { rows } = await db.query('SELECT source FROM matches WHERE id = $1', [id]);
  if (!rows[0]) throw new HttpError(404, 'That match does not exist.');
  if (rows[0].source !== 'manual') throw new HttpError(409, 'The simulator scores that match.');
}

/** Bowls the next ball of one simulated match that is due, or returns null. */
export function simulateDueBall(pool: Pool, intervalMs: number) {
  return transaction(pool, async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `SELECT id FROM matches
       WHERE source = 'simulated' AND status = 'live' AND next_ball_at <= now()
       ORDER BY next_ball_at LIMIT 1 FOR UPDATE SKIP LOCKED`,
    );
    return rows[0] ? bowl(db, rows[0].id, null, intervalMs) : null;
  });
}

/** Removes the last ball, as long as nothing was settled because of it. */
export function undoBall(pool: Pool, id: string): Promise<BallEvent> {
  return transaction(pool, async (db) => {
    await assertManual(db, id);
    const { match, sides } = await load(db, id, true);
    if (match.status !== 'live') throw new HttpError(409, 'That match is not live.');
    const side = sides.at(-1)!;
    const last = side.balls.at(-1);
    if (!last || side.state.bowlerId === null) {
      throw new HttpError(409, 'The last ball ended an over, and its predictions are settled.');
    }
    await db.query('DELETE FROM deliveries WHERE match_id = $1 AND innings = $2 AND seq = $3', [
      id, side.number, last.seq,
    ]);
    const state = replay(side.order, side.balls.slice(0, -1), match.overs, side.target);
    await saveSummary(db, id, sides.map((s) => (s === side ? { ...s, state } : s)));
    return {
      matchId: id,
      snapshot: present(await load(db, id)),
      ball: null,
      questionsChanged: false,
      settled: false,
      completed: false,
    };
  });
}

export interface NewMatch {
  teamAId: number;
  teamBId: number;
  venue: string;
  overs: number;
  startsAt: Date;
  source: 'simulated' | 'manual';
}

export async function createMatch(db: Db, m: NewMatch): Promise<string> {
  const { rows: teams } = await db.query<{ id: number; name: string }>(
    'SELECT id, name FROM teams WHERE id = ANY($1)',
    [[m.teamAId, m.teamBId]],
  );
  const a = teams.find((t) => t.id === m.teamAId);
  const b = teams.find((t) => t.id === m.teamBId);
  if (!a || !b || a === b) throw new HttpError(400, 'Pick two different teams.');
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO matches (title, venue, team_a_id, team_b_id, overs, source, starts_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [`${a.name} v ${b.name}`, m.venue, a.id, b.id, m.overs, m.source, m.startsAt],
  );
  return rows[0]!.id;
}

export async function startMatch(
  db: Db,
  id: string,
  toss: { winnerId: number; battingFirstId: number } | null,
  firstBallMs: number | null,
): Promise<void> {
  const { match } = await load(db, id, true);
  if (match.status !== 'upcoming') throw new HttpError(409, 'That match has already started.');
  const teams = [match.teamA.id, match.teamB.id];
  const coin = () => teams[Math.random() < 0.5 ? 0 : 1]!;
  const { winnerId, battingFirstId } = toss ?? { winnerId: coin(), battingFirstId: coin() };
  if (!teams.includes(winnerId) || !teams.includes(battingFirstId)) {
    throw new HttpError(400, 'The toss has to name one of the two teams.');
  }
  await db.query(
    `UPDATE matches SET status = 'live', toss_winner_id = $2, batting_first_id = $3,
       starts_at = now(), next_ball_at = now() + $4 * interval '1 millisecond'
     WHERE id = $1`,
    [id, winnerId, battingFirstId, firstBallMs],
  );
  const batting = battingFirstId === match.teamA.id ? match.teamA : match.teamB;
  await questions.matchStarted(db, match, batting);
}
