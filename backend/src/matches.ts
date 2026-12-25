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
import { BUCKETS, scoreOver, voidUnfinishedOvers } from './predictions.js';
import { chooseBowler, simulateBall } from './simulator.js';

export interface Team {
  id: number;
  name: string;
  shortName: string;
  color: string;
}

export interface Match {
  id: string;
  name: string;
  venue: string;
  overs: number;
  continuous: boolean;
  status: 'upcoming' | 'live' | 'completed';
  team1: Team;
  team2: Team;
  tossWinnerId: number | null;
  battingFirstId: number | null;
  currentInnings: number;
  lastSeq: number;
  startedAt: Date | null;
}

const toTeam = (t: any): Team => ({ id: t.id, name: t.name, shortName: t.short_name, color: t.color });

const MATCH_SQL = `
  SELECT m.*, row_to_json(a) AS team1, row_to_json(b) AS team2
  FROM matches m JOIN teams a ON a.id = m.team1_id JOIN teams b ON b.id = m.team2_id`;

const toMatch = (r: any): Match => ({
  id: r.id,
  name: r.name,
  venue: r.venue,
  overs: r.overs,
  continuous: r.continuous,
  status: r.status,
  team1: toTeam(r.team1),
  team2: toTeam(r.team2),
  tossWinnerId: r.toss_winner_id,
  battingFirstId: r.batting_first_id,
  currentInnings: r.current_innings,
  lastSeq: r.last_seq,
  startedAt: r.started_at,
});

// ---- Ball events: the feed that sockets, replay and the REST API share ----

const BALL_SQL = `
  SELECT b.*, c.commentary, c.status AS commentary_status,
    bat.name AS batter, bowl.name AS bowler, o.name AS dismissed
  FROM balls b
  JOIN players bat ON bat.id = b.batter_id
  JOIN players bowl ON bowl.id = b.bowler_id
  LEFT JOIN players o ON o.id = b.dismissed_id
  LEFT JOIN ball_commentary c ON c.ball_id = b.id`;

const toDelivery = (r: any): Delivery => ({
  overNo: r.over_number,
  ballNo: r.ball_number,
  strikerId: r.batter_id,
  nonStrikerId: r.non_striker_id,
  bowlerId: r.bowler_id,
  runsBat: r.runs_bat,
  extraType: r.extra_type,
  extraRuns: r.extras,
  wicketType: r.wicket_type,
  dismissedId: r.dismissed_id,
  fielderId: r.fielder_id,
});

const toBallEvent = (r: any) => ({
  type: 'ball' as const,
  seq: r.seq as number,
  matchId: r.match_id as string,
  innings: r.innings_number as number,
  /** Counted from 0, as in "16.3". */
  over: r.over_number as number,
  ball: r.ball_number as number,
  /** Everything the ball added to the total. */
  runs: totalRuns(toDelivery(r)),
  runsOffBat: r.runs_bat as number,
  extras: r.extras as number,
  extraType: r.extra_type as string | null,
  legal: r.is_legal as boolean,
  wicket: r.wicket_type !== null,
  wicketType: r.wicket_type as string | null,
  dismissed: r.dismissed as string | null,
  batter: r.batter as string,
  bowler: r.bowler as string,
  symbol: ballSymbol(toDelivery(r)),
  commentary: r.commentary as string,
  aiCommentary: r.commentary_status === 'ai',
  timestamp: r.created_at as Date,
});
export type BallEvent = ReturnType<typeof toBallEvent>;

/** Balls after a sequence number, oldest first. */
export async function ballsAfter(db: Db, matchId: string, seq: number, limit: number) {
  const { rows } = await db.query(
    `${BALL_SQL} WHERE b.match_id = $1 AND b.seq > $2 ORDER BY b.seq LIMIT $3`,
    [matchId, seq, limit],
  );
  return rows.map(toBallEvent);
}

/** Balls before a sequence number, newest first. */
export async function ballsBefore(db: Db, matchId: string, seq: number | null, limit: number) {
  const { rows } = await db.query(
    `${BALL_SQL} WHERE b.match_id = $1 AND ($2::int IS NULL OR b.seq < $2)
     ORDER BY b.seq DESC LIMIT $3`,
    [matchId, seq, limit],
  );
  return rows.map(toBallEvent);
}

// ---- Loading a game and working out where it stands ----

/** Innings 1 and 2 are a match's first game, 3 and 4 its second, and so on. */
export const gameOf = (innings: number) => Math.max(1, Math.ceil(innings / 2));
export const firstInningsOf = (game: number) => game * 2 - 1;

interface Side {
  number: number;
  /** Null until its first ball is bowled. */
  id: number | null;
  batting: Team;
  bowling: Team;
  order: Player[];
  fielding: Player[];
  balls: Delivery[];
  state: InningsState;
  target: number | null;
  result: string | null;
  winnerId: number | null;
  summary: { text: string; highlights: string[]; model: string | null } | null;
}

interface Loaded {
  match: Match;
  /** Innings of the current game that have started. */
  sides: Side[];
  /** The innings the next ball belongs to; null once the match is over. */
  next: Side | null;
  squads: Map<number, Player[]>;
}

async function load(db: Db, id: string, lock: '' | 'FOR UPDATE OF m' | 'FOR SHARE OF m' = ''): Promise<Loaded> {
  const found = await db.query(`${MATCH_SQL} WHERE m.id = $1 ${lock}`, [id]);
  if (!found.rows[0]) throw new HttpError(404, 'That match does not exist.');
  const match = toMatch(found.rows[0]);
  // One query at a time: a transaction client can't run them in parallel.
  const players = await db.query(
    'SELECT id, team_id, name, role FROM players WHERE team_id = ANY($1) ORDER BY batting_order',
    [[match.team1.id, match.team2.id]],
  );
  const from = firstInningsOf(gameOf(match.currentInnings));
  const innings = await db.query(
    `SELECT i.*, s.summary, s.highlights, s.model AS summary_model
     FROM innings i LEFT JOIN innings_summaries s ON s.innings_id = i.id
     WHERE i.match_id = $1 AND i.innings_number >= $2 ORDER BY i.innings_number`,
    [id, from],
  );
  const balls = await db.query(
    'SELECT * FROM balls WHERE innings_id = ANY($1::bigint[]) ORDER BY seq',
    [innings.rows.map((r) => r.id)],
  );

  const squads = new Map<number, Player[]>();
  for (const { team_id, id: pid, name, role } of players.rows) {
    squads.set(team_id, [...(squads.get(team_id) ?? []), { id: pid, name, role }]);
  }
  const team = (tid: number) => (tid === match.team1.id ? match.team1 : match.team2);
  const sides = innings.rows.map((r): Side => {
    const order = squads.get(r.batting_team_id)!;
    const own = balls.rows.filter((b) => b.innings_id === r.id).map(toDelivery);
    return {
      number: r.innings_number,
      id: Number(r.id),
      batting: team(r.batting_team_id),
      bowling: team(r.bowling_team_id),
      order,
      fielding: squads.get(r.bowling_team_id)!,
      balls: own,
      state: replay(order, own, match.overs, r.target),
      target: r.target,
      result: r.result,
      winnerId: r.winner_id,
      summary: r.summary
        ? { text: r.summary, highlights: r.highlights, model: r.summary_model }
        : null,
    };
  });
  return { match, sides, next: nextSide(match, sides, squads), squads };
}

function nextSide(match: Match, sides: Side[], squads: Map<number, Player[]>): Side | null {
  if (match.status !== 'live' || !match.battingFirstId) return null;
  const last = sides.at(-1);
  if (last && !last.state.complete) return last;

  const number = (last?.number ?? 0) + 1;
  const { team1, team2 } = match;
  const opener = match.battingFirstId === team1.id ? team1 : team2;
  // Teams take turns to bat first from game to game.
  const first = gameOf(number) % 2 === 1 ? opener : opener === team1 ? team2 : team1;
  const chasing = number % 2 === 0;
  const batting = chasing ? (first === team1 ? team2 : team1) : first;
  const bowling = batting === team1 ? team2 : team1;
  const target = chasing ? last!.state.runs + 1 : null;
  const order = squads.get(batting.id)!;
  return {
    number, id: null, batting, bowling, order, fielding: squads.get(bowling.id)!,
    balls: [], state: replay(order, [], match.overs, target), target,
    result: null, winnerId: null, summary: null,
  };
}

/** The one over that can be called right now: the next one to start. */
function openOver({ match, next }: Loaded) {
  if (!next) return null;
  const { state, balls } = next;
  const started = balls.at(-1)?.overNo ?? -1;
  if (started + 1 < match.overs) {
    return { innings: next.number, over: started + 1, team: next.batting.name };
  }
  // The last over is under way, so the next over belongs to the next innings.
  if (!match.continuous && next.number === 2) return null;
  const lastOfGame = next.number % 2 === 0;
  // The same side bats twice in a row across games, because openers alternate.
  return {
    innings: next.number + 1,
    over: 0,
    team: lastOfGame ? next.batting.name : next.bowling.name,
  };
}

const runRate = (runs: number, legalBalls: number) =>
  legalBalls ? Number(((runs / legalBalls) * 6).toFixed(2)) : 0;

function present(loaded: Loaded) {
  const { match, sides, next } = loaded;
  const innings = sides.map((s) => ({
    number: s.number,
    team: s.batting,
    bowlingTeam: s.bowling,
    status: s.state.complete ? ('completed' as const) : ('live' as const),
    runs: s.state.runs,
    wickets: s.state.wickets,
    overs: formatOvers(s.state.legalBalls),
    legalBalls: s.state.legalBalls,
    runRate: runRate(s.state.runs, s.state.legalBalls),
    target: s.target,
    result: s.result,
    winnerId: s.winnerId,
    summary: s.summary,
    ...scorecard(s.order, s.fielding, s.balls, s.state),
  }));

  const side = sides.at(-1);
  const card = innings.at(-1);
  let current = null;
  if (side && card && !side.state.complete) {
    const { state } = side;
    const lastBall = side.balls.at(-1);
    // Between overs the strip keeps showing the over that just ended.
    const over = state.bowlerId === null && lastBall ? lastBall.overNo : Math.floor(state.legalBalls / 6);
    const thisOver = side.balls.filter((b) => b.overNo === over);
    const ballsLeft = match.overs * 6 - state.legalBalls;
    const needed = side.target !== null ? Math.max(side.target - state.runs, 0) : null;
    const bowlerId = state.bowlerId ?? state.lastOverBowlerId;
    current = {
      innings: side.number,
      striker: card.batting.find((b) => b.playerId === state.strikerId) ?? null,
      nonStriker: card.batting.find((b) => b.playerId === state.nonStrikerId) ?? null,
      bowler: card.bowling.find((b) => b.playerId === bowlerId) ?? null,
      partnership: state.partnership,
      freeHit: state.freeHit,
      over,
      overRuns: thisOver.reduce((sum, b) => sum + totalRuns(b), 0),
      thisOver: thisOver.map((b) => ({ symbol: ballSymbol(b), legal: isLegal(b) })),
      ballsLeft,
      runsNeeded: needed,
      requiredRate: needed !== null && ballsLeft > 0 ? runRate(needed, ballsLeft) : null,
    };
  }

  const open = openOver(loaded);
  const inOver = next && next.state.bowlerId !== null;
  return {
    match: { ...match, game: gameOf(match.currentInnings) },
    innings,
    current,
    prediction: open && {
      ...open,
      buckets: BUCKETS,
      /** Fair balls left before it locks: it locks when its over starts. */
      ballsToLock: inOver ? 6 - (next.state.legalBalls % 6) : 0,
    },
    /** Who may bowl the next ball; the scoring panel picks from these. */
    nextBowlers: next
      ? eligibleBowlers(next.fielding, next.balls, next.state, match.overs).map(({ id, name }) => ({ id, name }))
      : [],
  };
}
type Presented = ReturnType<typeof present>;

async function extras(db: Db, matchId: string, game: number) {
  const { rows } = await db.query(
    `SELECT
       (SELECT json_build_object('running', is_running, 'intervalMs', interval_ms)
        FROM simulation_state WHERE match_id = $1) AS simulation,
       (SELECT result FROM innings WHERE match_id = $1 AND innings_number = $2) AS previous`,
    [matchId, firstInningsOf(game) - 1],
  );
  return {
    simulation: rows[0].simulation as { running: boolean; intervalMs: number } | null,
    previousResult: rows[0].previous as string | null,
  };
}
export type MatchState = Presented & Awaited<ReturnType<typeof extras>>;

export async function getState(db: Db, id: string): Promise<MatchState> {
  return withExtras(db, await load(db, id));
}

async function withExtras(db: Db, loaded: Loaded): Promise<MatchState> {
  const state = present(loaded);
  const id = loaded.match.id;
  return { ...state, ...(await extras(db, id, state.match.game)) };
}

// ---- Lists ----

export async function listMatches(db: Db) {
  const { rows } = await db.query(
    `${MATCH_SQL} ORDER BY m.continuous DESC, (m.status = 'live') DESC, m.created_at DESC LIMIT 50`,
  );
  const scores = await db.query(
    `SELECT i.match_id, i.batting_team_id, i.runs, i.wickets, i.legal_balls, i.result, i.winner_id
     FROM innings i JOIN matches m ON m.id = i.match_id
     WHERE i.match_id = ANY($1)
       AND i.innings_number >= greatest(1, ceil(m.current_innings / 2.0)::int) * 2 - 1
     ORDER BY i.innings_number`,
    [rows.map((r) => r.id)],
  );
  return rows.map((r) => {
    const own = scores.rows.filter((s) => s.match_id === r.id);
    return {
      ...toMatch(r),
      game: gameOf(r.current_innings),
      result: (own.at(-1)?.result ?? null) as string | null,
      winnerId: (own.at(-1)?.winner_id ?? null) as number | null,
      scores: own.map((s) => ({
        teamId: s.batting_team_id as number,
        runs: s.runs as number,
        wickets: s.wickets as number,
        overs: formatOvers(s.legal_balls),
      })),
    };
  });
}

export async function listInnings(db: Db, matchId: string) {
  await assertMatch(db, matchId);
  const { rows } = await db.query(
    `SELECT i.*, a.name AS batting, b.name AS bowling, s.summary, s.highlights
     FROM innings i JOIN teams a ON a.id = i.batting_team_id JOIN teams b ON b.id = i.bowling_team_id
     LEFT JOIN innings_summaries s ON s.innings_id = i.id
     WHERE i.match_id = $1 ORDER BY i.innings_number DESC LIMIT 40`,
    [matchId],
  );
  return rows.map((r) => ({
    number: r.innings_number as number,
    game: gameOf(r.innings_number),
    status: r.status as string,
    battingTeam: r.batting as string,
    bowlingTeam: r.bowling as string,
    runs: r.runs as number,
    wickets: r.wickets as number,
    overs: formatOvers(r.legal_balls),
    target: r.target as number | null,
    result: r.result as string | null,
    summary: r.summary as string | null,
    highlights: r.highlights as string[] | null,
  }));
}

export async function assertMatch(db: Db, id: string) {
  const { rowCount } = await db.query('SELECT 1 FROM matches WHERE id = $1', [id]);
  if (!rowCount) throw new HttpError(404, 'That match does not exist.');
}

// ---- Bowling ----

export interface BallResult {
  ball: BallEvent;
  state: MatchState;
  overEnded: boolean;
  inningsEnded: number | null;
}

export interface BallInput {
  outcome: BallOutcome;
  bowlerId?: number;
  commentary?: string;
}

/**
 * Bowls one ball. Passing no input lets the simulator decide. The match row is
 * locked throughout, so sequence numbers have no races, and a prediction either
 * lands before the over starts or is refused.
 */
async function bowl(db: Db, id: string, input: BallInput | null): Promise<BallResult> {
  const loaded = await load(db, id, 'FOR UPDATE OF m');
  const { match, next: side } = loaded;
  if (!side) throw new HttpError(409, 'That match is not live.');
  const { state, balls, order, fielding } = side;
  const player = (pid: number | null | undefined) =>
    [...order, ...fielding].find((p) => p.id === pid);

  let bowlerId: number;
  let outcome: BallOutcome;
  if (input) {
    const chosen = input.bowlerId ?? state.bowlerId;
    if (!chosen) throw new RuleError('Choose a bowler for the new over.');
    if (!eligibleBowlers(fielding, balls, state, match.overs).some((p) => p.id === chosen)) {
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
      striker: player(state.strikerId)!, bowler, fielding, state, overs: match.overs, target: side.target,
    });
  }
  const ball = nextDelivery(state, bowlerId, outcome);

  if (side.id === null) {
    const { rows } = await db.query(
      `INSERT INTO innings (match_id, innings_number, batting_team_id, bowling_team_id, target)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [id, side.number, side.batting.id, side.bowling.id, side.target],
    );
    side.id = Number(rows[0].id);
  }

  const seq = match.lastSeq + 1;
  const inserted = await db.query(
    `INSERT INTO balls (match_id, innings_id, innings_number, seq, over_number, ball_number, is_legal,
       batter_id, non_striker_id, bowler_id, runs_bat, extras, extra_type, wicket_type, dismissed_id, fielder_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id, created_at`,
    [
      id, side.id, side.number, seq, ball.overNo, ball.ballNo, isLegal(ball), ball.strikerId,
      ball.nonStrikerId, ball.bowlerId, ball.runsBat, ball.extraRuns, ball.extraType,
      ball.wicketType, ball.dismissedId, ball.fielderId,
    ],
  );
  const ballId = inserted.rows[0].id;
  const text =
    input?.commentary ??
    describe(
      ball,
      {
        striker: player(ball.strikerId)!.name,
        bowler: player(ball.bowlerId)!.name,
        dismissed: player(ball.dismissedId)?.name,
        fielder: player(ball.fielderId)?.name,
      },
      state.freeHit,
    );
  await db.query(
    'INSERT INTO ball_commentary (ball_id, commentary, status) VALUES ($1, $2, $3)',
    // A scorer's own words are kept as they are.
    [ballId, text, input?.commentary ? 'fallback' : 'pending'],
  );

  const after = [...balls, ball];
  const newState = replay(order, after, match.overs, side.target);
  const overEnded = isLegal(ball) && newState.legalBalls % 6 === 0;
  if (overEnded) {
    const runs = after.filter((b) => b.overNo === ball.overNo).reduce((n, b) => n + totalRuns(b), 0);
    await scoreOver(db, id, side.number, ball.overNo, runs);
  }

  let decided: { winner: Team | null; result: string } | null = null;
  if (newState.complete) {
    await voidUnfinishedOvers(db, id, side.number);
    if (side.number % 2 === 0) decided = decide(side, newState);
  }
  await db.query(
    `UPDATE innings SET runs = $2, wickets = $3, legal_balls = $4, result = $5, winner_id = $6,
       status = CASE WHEN $7 THEN 'completed' ELSE 'live' END,
       completed_at = CASE WHEN $7 THEN now() END
     WHERE id = $1`,
    [
      side.id, newState.runs, newState.wickets, newState.legalBalls,
      decided?.result ?? null, decided?.winner?.id ?? null, newState.complete,
    ],
  );
  const finished = decided !== null && !match.continuous;
  await db.query(
    `UPDATE matches SET last_seq = $2, current_innings = $3,
       status = CASE WHEN $4 THEN 'completed' ELSE status END,
       completed_at = CASE WHEN $4 THEN now() END
     WHERE id = $1`,
    [id, seq, side.number, finished],
  );
  if (finished) {
    await db.query('UPDATE simulation_state SET is_running = false WHERE match_id = $1', [id]);
  }

  // Worked out in memory: reading it all back would delay every ball.
  match.lastSeq = seq;
  match.currentInnings = side.number;
  if (finished) match.status = 'completed';
  Object.assign(side, {
    balls: after, state: newState, result: decided?.result ?? null, winnerId: decided?.winner?.id ?? null,
  });
  if (!loaded.sides.includes(side)) {
    // A new game leaves the old one's innings behind.
    loaded.sides = [...loaded.sides.filter((s) => gameOf(s.number) === gameOf(side.number)), side];
  }
  loaded.next = nextSide(match, loaded.sides, loaded.squads);
  const stateAfter = await withExtras(db, loaded);
  if (newState.complete) {
    const summary = plainSummary(stateAfter);
    await db.query(
      'INSERT INTO innings_summaries (innings_id, summary, highlights) VALUES ($1, $2, $3)',
      [side.id, summary.text, JSON.stringify(summary.highlights)],
    );
    stateAfter.innings.at(-1)!.summary = { ...summary, model: null };
  }
  return {
    ball: {
      type: 'ball',
      seq,
      matchId: id,
      innings: side.number,
      over: ball.overNo,
      ball: ball.ballNo,
      runs: totalRuns(ball),
      runsOffBat: ball.runsBat,
      extras: ball.extraRuns,
      extraType: ball.extraType,
      legal: isLegal(ball),
      wicket: ball.wicketType !== null,
      wicketType: ball.wicketType,
      dismissed: player(ball.dismissedId)?.name ?? null,
      batter: player(ball.strikerId)!.name,
      bowler: player(ball.bowlerId)!.name,
      symbol: ballSymbol(ball),
      commentary: text,
      aiCommentary: false,
      timestamp: inserted.rows[0].created_at,
    },
    state: stateAfter,
    overEnded,
    inningsEnded: newState.complete ? side.id : null,
  };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function decide(chase: Side, state: InningsState) {
  const target = chase.target!;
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

/** A summary made from the numbers alone, used until AI writes a better one. */
export function plainSummary(state: Pick<MatchState, 'innings'>) {
  const inn = state.innings.at(-1)!;
  const bat = [...inn.batting].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0]!;
  const bowl = [...inn.bowling].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0]!;
  const fours = inn.batting.reduce((n, b) => n + b.fours, 0);
  const sixes = inn.batting.reduce((n, b) => n + b.sixes, 0);
  return {
    text: `${inn.team.name} finished on ${inn.runs}/${inn.wickets} in ${inn.overs} overs.${
      inn.result ? ` ${inn.result}.` : ` ${inn.bowlingTeam.name} need ${inn.runs + 1} to win.`
    }`,
    highlights: [
      `${bat.name} top scored with ${bat.runs} off ${plural(bat.balls, 'ball')}.`,
      `${bowl.name} had the best figures: ${bowl.wickets} for ${bowl.runs} in ${bowl.overs} overs.`,
      `The innings had ${plural(fours, 'four')} and ${sixes} ${sixes === 1 ? 'six' : 'sixes'}.`,
    ],
  };
}

export function recordBall(pool: Pool, id: string, input: BallInput) {
  return transaction(pool, async (db) => {
    await assertScoredByHand(db, id);
    return bowl(db, id, input);
  });
}

async function assertScoredByHand(db: Db, id: string) {
  await assertMatch(db, id);
  // Locked, so a simulation can't start between this check and the ball.
  const { rows } = await db.query(
    `SELECT m.continuous OR coalesce(s.is_running, false) AS simulated
     FROM matches m LEFT JOIN simulation_state s ON s.match_id = m.id WHERE m.id = $1 FOR UPDATE OF m`,
    [id],
  );
  if (rows[0].simulated) throw new HttpError(409, 'The simulator scores that match.');
}

/**
 * Removes the last ball, unless something was settled because of it. Its
 * sequence number is not used again, so nobody mistakes the next ball for it.
 */
export function undoBall(pool: Pool, id: string) {
  return transaction(pool, async (db) => {
    await assertScoredByHand(db, id);
    const { match, next: side } = await load(db, id);
    if (!side) throw new HttpError(409, 'That match is not live.');
    if (side.state.bowlerId === null) {
      throw new HttpError(409, 'The last ball ended an over, and its predictions are scored.');
    }
    const { rows } = await db.query(
      `DELETE FROM balls WHERE id = (SELECT id FROM balls WHERE innings_id = $1 ORDER BY seq DESC LIMIT 1)
       RETURNING seq`,
      [side.id],
    );
    const s = replay(side.order, side.balls.slice(0, -1), match.overs, side.target);
    await db.query('UPDATE innings SET runs = $2, wickets = $3, legal_balls = $4 WHERE id = $1', [
      side.id, s.runs, s.wickets, s.legalBalls,
    ]);
    return { seq: rows[0].seq as number, state: await getState(db, id) };
  });
}

// ---- Predictions ----

/** Takes a call on the next over. The lock makes it wait for any ball in progress. */
export function predict(
  pool: Pool,
  matchId: string,
  userId: string,
  pick: { bucket: string; over?: number; innings?: number },
) {
  return transaction(pool, async (db) => {
    const loaded = await load(db, matchId, 'FOR SHARE OF m');
    const open = openOver(loaded);
    if (!open) throw new HttpError(409, 'Predictions for this match are closed.');
    const innings = pick.innings ?? open.innings;
    const over = pick.over ?? open.over;
    if (innings !== open.innings || over !== open.over) {
      const past = innings < open.innings || (innings === open.innings && over < open.over);
      throw new HttpError(
        409,
        past ? 'That over has started, so predictions are locked.' : 'Predictions for that over are not open yet.',
      );
    }
    const { rows } = await db.query(
      `INSERT INTO predictions (match_id, user_id, innings, over_number, bucket)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING
       RETURNING id, innings, over_number AS over, bucket, status, points, created_at AS "createdAt"`,
      [matchId, userId, innings, over, pick.bucket],
    );
    if (!rows[0]) throw new HttpError(409, 'You have already predicted this over.');
    return rows[0];
  });
}

// ---- Creating and starting ----

export interface NewMatch {
  id?: string;
  team1Id: number;
  team2Id: number;
  venue: string;
  overs: number;
  continuous?: boolean;
}

export async function createMatch(db: Db, m: NewMatch): Promise<string | null> {
  const { rows: teams } = await db.query<{ id: number; name: string }>(
    'SELECT id, name FROM teams WHERE id = ANY($1)',
    [[m.team1Id, m.team2Id]],
  );
  const a = teams.find((t) => t.id === m.team1Id);
  const b = teams.find((t) => t.id === m.team2Id);
  if (!a || !b || a === b) throw new HttpError(400, 'Pick two different teams.');
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO matches (id, name, venue, team1_id, team2_id, overs, continuous)
     VALUES (coalesce($1, gen_random_uuid()::text), $2, $3, $4, $5, $6, $7)
     ON CONFLICT DO NOTHING RETURNING id`,
    [m.id ?? null, `${a.name} v ${b.name}`, m.venue, a.id, b.id, m.overs, m.continuous ?? false],
  );
  return rows[0]?.id ?? null;
}

export async function startMatch(
  db: Db, id: string, toss: { winnerId: number; battingFirstId: number } | null,
) {
  const { match } = await load(db, id, 'FOR UPDATE OF m');
  if (match.status !== 'upcoming') throw new HttpError(409, 'That match has already started.');
  const teams = [match.team1.id, match.team2.id];
  const coin = () => teams[Math.random() < 0.5 ? 0 : 1]!;
  const { winnerId, battingFirstId } = toss ?? { winnerId: coin(), battingFirstId: coin() };
  if (!teams.includes(winnerId) || !teams.includes(battingFirstId)) {
    throw new HttpError(400, 'The toss has to name one of the two teams.');
  }
  await db.query(
    `UPDATE matches SET status = 'live', toss_winner_id = $2, batting_first_id = $3, started_at = now()
     WHERE id = $1`,
    [id, winnerId, battingFirstId],
  );
}

// ---- Simulation ----

export function startSimulation(pool: Pool, id: string, intervalMs: number) {
  return transaction(pool, async (db) => {
    // Same lock order as the simulator, so the two can't deadlock.
    await db.query('SELECT 1 FROM simulation_state WHERE match_id = $1 FOR UPDATE', [id]);
    const { match } = await load(db, id, 'FOR UPDATE OF m');
    if (match.status === 'completed') throw new HttpError(409, 'That match is over.');
    if (match.status === 'upcoming') await startMatch(db, id, null);
    await db.query(
      `INSERT INTO simulation_state (match_id, is_running, interval_ms) VALUES ($1, true, $2)
       ON CONFLICT (match_id) DO UPDATE SET is_running = true, interval_ms = $2,
         next_ball_at = CASE WHEN simulation_state.is_running
           THEN simulation_state.next_ball_at ELSE now() END`,
      [id, intervalMs],
    );
    return { matchId: id, running: true, intervalMs, lastSeq: match.lastSeq };
  });
}

export async function stopSimulation(db: Db, id: string) {
  await assertMatch(db, id);
  await db.query('UPDATE simulation_state SET is_running = false WHERE match_id = $1', [id]);
  return { matchId: id, running: false };
}

export async function simulationStatus(db: Db) {
  const { rows } = await db.query(
    `SELECT s.match_id AS "matchId", m.name, s.is_running AS running, s.interval_ms AS "intervalMs",
       m.last_seq AS "currentSeq", s.last_ball_at AS "lastBallAt"
     FROM simulation_state s JOIN matches m ON m.id = s.match_id ORDER BY m.continuous DESC, m.created_at DESC`,
  );
  return rows;
}

/** Creates the demo match on first start. If an admin stopped it, it stays stopped. */
export function ensureDemo(pool: Pool, overs: number, intervalMs: number) {
  return transaction(pool, async (db) => {
    const { rows: teams } = await db.query<{ id: number }>('SELECT id FROM teams ORDER BY id LIMIT 2');
    const id = await createMatch(db, {
      id: 'demo', team1Id: teams[0]!.id, team2Id: teams[1]!.id, venue: 'Lantern Park', overs, continuous: true,
    });
    if (id) {
      await startMatch(db, id, null);
      await db.query(
        'INSERT INTO simulation_state (match_id, is_running, interval_ms) VALUES ($1, true, $2)',
        [id, intervalMs],
      );
    }
  });
}

/** Bowls the next simulated ball that is due, or returns null. */
export function simulateDueBall(pool: Pool): Promise<BallResult | null> {
  return transaction(pool, async (db) => {
    const { rows } = await db.query<{ match_id: string }>(
      `SELECT match_id FROM simulation_state WHERE is_running AND next_ball_at <= now()
       ORDER BY next_ball_at LIMIT 1 FOR UPDATE SKIP LOCKED`,
    );
    if (!rows[0]) return null;
    await db.query(
      `UPDATE simulation_state SET last_ball_at = now(),
         next_ball_at = now() + interval_ms * interval '1 millisecond' WHERE match_id = $1`,
      [rows[0].match_id],
    );
    return bowl(db, rows[0].match_id, null);
  });
}

/** Milliseconds until a simulated ball is due, or null when nothing is running. */
export async function nextBallDueIn(db: Db): Promise<number | null> {
  const { rows } = await db.query<{ ms: string | null }>(
    `SELECT extract(epoch FROM min(next_ball_at) - clock_timestamp()) * 1000 AS ms
     FROM simulation_state WHERE is_running`,
  );
  return rows[0]!.ms === null ? null : Number(rows[0]!.ms);
}
