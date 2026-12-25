import type { Db } from './db.js';
import { formatOvers } from './engine.js';
import { firstInningsOf, gameOf, getState, type MatchState } from './matches.js';

/** What a question can be about. Each one maps to a database query below. */
export const INTENTS = {
  top_scorer: 'who has scored the most runs',
  best_bowler: 'who has taken the most wickets or has the best figures',
  wickets_fallen: 'how many wickets have fallen',
  last_wicket: 'how or when the last wicket fell',
  run_rate: 'the current or required run rate',
  score: 'the current score, or which team is batting',
  chase: 'the target, runs needed, or who is ahead',
  current_batters: 'who is batting now and what they have scored',
  current_bowler: 'who is bowling now and their figures',
  partnership: 'the current partnership',
  boundaries: 'how many fours or sixes there have been',
  extras: 'how many extras, wides or no-balls there have been',
  over_runs: 'how many runs came from one numbered over',
  best_over: 'the most expensive or highest scoring over',
  player: 'the runs or wickets of one named player',
  toss: 'who won the toss',
  result: 'the result of the match or of the last game',
} as const;
export type Intent = keyof typeof INTENTS;

export interface Facts {
  /** Values straight from the database. */
  data: Record<string, unknown>;
  /** The same facts as a sentence, used when AI can't write one. */
  sentence: string;
}

interface Scope {
  matchId: string;
  innings: number[];
}
const IN_GAME = 'b.match_id = $1 AND b.innings_number = ANY($2)';
const BOWLER_WICKET = `b.wicket_type IS NOT NULL AND b.wicket_type <> 'runout'`;
const BOWLER_RUNS = `b.runs_bat + CASE WHEN b.extra_type IN ('wide', 'noball') THEN b.extras ELSE 0 END`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export async function topBatters(db: Db, s: Scope, playerId: number | null = null) {
  const { rows } = await db.query(
    `SELECT p.id, p.name, sum(b.runs_bat)::int AS runs,
       (count(*) FILTER (WHERE b.extra_type IS DISTINCT FROM 'wide'))::int AS balls,
       (count(*) FILTER (WHERE b.runs_bat = 4))::int AS fours,
       (count(*) FILTER (WHERE b.runs_bat = 6))::int AS sixes
     FROM balls b JOIN players p ON p.id = b.batter_id
     WHERE ${IN_GAME} AND ($3::int IS NULL OR p.id = $3)
     GROUP BY p.id ORDER BY runs DESC, balls LIMIT 5`,
    [s.matchId, s.innings, playerId],
  );
  return rows as { id: number; name: string; runs: number; balls: number; fours: number; sixes: number }[];
}

export async function topBowlers(db: Db, s: Scope, playerId: number | null = null) {
  const { rows } = await db.query(
    `SELECT p.id, p.name, (count(*) FILTER (WHERE ${BOWLER_WICKET}))::int AS wickets,
       sum(${BOWLER_RUNS})::int AS runs, (count(*) FILTER (WHERE b.is_legal))::int AS balls
     FROM balls b JOIN players p ON p.id = b.bowler_id
     WHERE ${IN_GAME} AND ($3::int IS NULL OR p.id = $3)
     GROUP BY p.id ORDER BY wickets DESC, runs LIMIT 5`,
    [s.matchId, s.innings, playerId],
  );
  return rows.map(({ balls, ...r }) => ({ ...r, overs: formatOvers(balls) })) as {
    id: number; name: string; wickets: number; runs: number; overs: string;
  }[];
}

/** Totals for each innings of the game, added up from its balls. */
async function totals(db: Db, s: Scope) {
  const { rows } = await db.query(
    `SELECT i.innings_number AS innings, t.name AS team, i.target,
       coalesce(sum(b.runs_bat + b.extras), 0)::int AS runs,
       (count(b.wicket_type))::int AS wickets, (count(*) FILTER (WHERE b.is_legal))::int AS balls,
       (count(*) FILTER (WHERE b.runs_bat = 4))::int AS fours,
       (count(*) FILTER (WHERE b.runs_bat = 6))::int AS sixes,
       coalesce(sum(b.extras), 0)::int AS extras,
       coalesce(sum(b.extras) FILTER (WHERE b.extra_type = 'wide'), 0)::int AS wides,
       coalesce(sum(b.extras) FILTER (WHERE b.extra_type = 'noball'), 0)::int AS "noBalls"
     FROM innings i JOIN teams t ON t.id = i.batting_team_id JOIN balls b ON b.innings_id = i.id
     WHERE i.match_id = $1 AND i.innings_number = ANY($2)
     GROUP BY i.id, t.name ORDER BY i.innings_number`,
    [s.matchId, s.innings],
  );
  return rows.map(({ balls, ...r }) => ({
    ...r,
    overs: formatOvers(balls),
    runRate: balls ? Number(((r.runs / balls) * 6).toFixed(2)) : 0,
  })) as {
    team: string; runs: number; wickets: number; overs: string; runRate: number; target: number | null;
    fours: number; sixes: number; extras: number; wides: number; noBalls: number;
  }[];
}

async function overs(db: Db, s: Scope, over: number | null) {
  const { rows } = await db.query(
    `SELECT t.name AS team, b.over_number + 1 AS over, bowl.name AS bowler,
       sum(b.runs_bat + b.extras)::int AS runs, (count(b.wicket_type))::int AS wickets
     FROM balls b JOIN innings i ON i.id = b.innings_id JOIN teams t ON t.id = i.batting_team_id
     JOIN players bowl ON bowl.id = b.bowler_id
     WHERE ${IN_GAME} AND ($3::int IS NULL OR b.over_number = $3 - 1)
     GROUP BY i.innings_number, t.name, b.over_number, bowl.name
     ORDER BY CASE WHEN $3::int IS NULL THEN sum(b.runs_bat + b.extras) END DESC, i.innings_number
     LIMIT 2`,
    [s.matchId, s.innings, over],
  );
  return rows as { team: string; over: number; bowler: string; runs: number; wickets: number }[];
}

export const scopeOf = (state: MatchState): Scope => {
  const first = firstInningsOf(gameOf(state.match.currentInnings));
  return { matchId: state.match.id, innings: [first, first + 1] };
};

/**
 * Looks the answer up. Returns null when the stored data doesn't hold it, and
 * then nothing downstream is allowed to fill the gap.
 */
export async function lookUp(
  db: Db,
  matchId: string,
  intent: Intent,
  params: { playerId: number | null; over: number | null },
): Promise<Facts | null> {
  const state = await getState(db, matchId);
  const s = scopeOf(state);
  const { current, match } = state;
  const all = await totals(db, s);
  const now = all.at(-1);

  if (intent === 'toss') {
    const winner = [match.team1, match.team2].find((t) => t.id === match.tossWinnerId)?.name;
    const first = [match.team1, match.team2].find((t) => t.id === match.battingFirstId)?.name;
    if (!winner || !first) return null;
    return { data: { tossWinner: winner, battedFirst: first }, sentence: `${winner} won the toss, and ${first} batted first.` };
  }
  if (intent === 'result') {
    const result = state.innings.at(-1)?.result;
    if (result) return { data: { result }, sentence: `${result}.` };
    if (!state.previousResult) return null;
    return {
      data: { thisGame: 'still being played', previousGame: state.previousResult },
      sentence: `This game is still being played. In the one before it, ${state.previousResult}.`,
    };
  }
  if (!now) return null;

  switch (intent) {
    case 'top_scorer': {
      const [top] = await topBatters(db, s);
      if (!top) return null;
      const { id: _, ...data } = top;
      return { data, sentence: `${top.name} is the top scorer with ${top.runs} off ${plural(top.balls, 'ball')}.` };
    }
    case 'best_bowler': {
      const [top] = await topBowlers(db, s);
      if (!top) return null;
      const { id: _, ...data } = top;
      return top.wickets
        ? { data, sentence: `${top.name} has taken the most wickets: ${top.wickets} for ${top.runs} in ${top.overs} overs.` }
        : { data: { wicketsByBowlers: 0 }, sentence: 'No bowler has taken a wicket yet.' };
    }
    case 'player': {
      if (params.playerId === null) return null;
      const [bat] = await topBatters(db, s, params.playerId);
      const [bowl] = await topBowlers(db, s, params.playerId);
      const name = bat?.name ?? bowl?.name;
      if (!name) {
        const { rows } = await db.query('SELECT name FROM players WHERE id = $1', [params.playerId]);
        const absent = rows[0].name as string;
        // At the crease without facing a ball is still a score of 0.
        const atCrease = [current?.striker, current?.nonStriker].some((b) => b?.playerId === params.playerId);
        return atCrease
          ? { data: { name: absent, runs: 0, balls: 0 }, sentence: `${absent} is on 0 and has not faced a ball yet.` }
          : { data: { name: absent, played: 'has not batted or bowled in this game yet' }, sentence: `${absent} has not batted or bowled in this game yet.` };
      }
      const parts = [
        bat && `has scored ${bat.runs} off ${plural(bat.balls, 'ball')}`,
        bowl && `has taken ${plural(bowl.wickets, 'wicket')} for ${bowl.runs} in ${bowl.overs} overs`,
      ].filter(Boolean);
      const strip = <T extends { id: number }>(r: T | undefined) => {
        if (!r) return null;
        const { id: _, ...rest } = r;
        return rest;
      };
      return { data: { name, batting: strip(bat), bowling: strip(bowl) }, sentence: `${name} ${parts.join(' and ')}.` };
    }
    case 'wickets_fallen': {
      const data = all.map(({ team, wickets, overs: o }) => ({ team, wickets, overs: o }));
      return {
        data: { innings: data },
        sentence: data.map((i) => `${i.team} have lost ${plural(i.wickets, 'wicket')} in ${i.overs} overs`).join(', and ') + '.',
      };
    }
    case 'last_wicket': {
      const { rows } = await db.query(
        `SELECT o.name AS batter, b.wicket_type AS how, bowl.name AS bowler, f.name AS fielder,
           b.over_number || '.' || b.ball_number AS over
         FROM balls b JOIN players o ON o.id = b.dismissed_id JOIN players bowl ON bowl.id = b.bowler_id
         LEFT JOIN players f ON f.id = b.fielder_id
         WHERE ${IN_GAME} AND b.wicket_type IS NOT NULL ORDER BY b.seq DESC LIMIT 1`,
        [s.matchId, s.innings],
      );
      const w = rows[0];
      if (!w) return { data: { wicketsFallen: 0 }, sentence: 'No wicket has fallen yet.' };
      const how = w.how === 'runout' ? 'run out' : w.how;
      return {
        data: { ...w, how },
        sentence: `${w.batter} was the last to go, ${how}${w.fielder && how !== 'bowled' ? ` by ${w.fielder}` : ''} off the bowling of ${w.bowler} at ${w.over}.`,
      };
    }
    case 'run_rate': {
      const required = current?.requiredRate ?? null;
      return {
        data: { team: now.team, runRate: now.runRate, requiredRate: required },
        sentence: `${now.team} are scoring at ${now.runRate} an over${required !== null ? `, and need ${required} an over from here` : ''}.`,
      };
    }
    case 'score':
      return {
        data: { batting: now.team, runs: now.runs, wickets: now.wickets, overs: now.overs, firstInnings: all.length > 1 ? all[0] : null },
        sentence: `${now.team} are ${now.runs}/${now.wickets} after ${now.overs} overs.`,
      };
    case 'chase':
      if (current?.runsNeeded == null) {
        return {
          data: { batting: now.team, runs: now.runs, wickets: now.wickets, overs: now.overs, runRate: now.runRate, target: 'not set until this innings ends' },
          sentence: `There is no target yet. ${now.team} are ${now.runs}/${now.wickets} after ${now.overs} overs, scoring at ${now.runRate} an over.`,
        };
      }
      return {
        data: {
          chasing: now.team, target: now.target, runs: now.runs, wickets: now.wickets,
          runsNeeded: current.runsNeeded, ballsLeft: current.ballsLeft,
          runRate: now.runRate, requiredRate: current.requiredRate,
        },
        sentence: `${now.team} are chasing ${now.target}. They need ${plural(current.runsNeeded, 'run')} from ${plural(current.ballsLeft, 'ball')}, at ${current.requiredRate} an over, and have been scoring at ${now.runRate}.`,
      };
    case 'current_batters': {
      const { striker, nonStriker } = current ?? {};
      if (!striker || !nonStriker) return null;
      const pick = ({ name, runs, balls }: typeof striker) => ({ name, runs, balls });
      return {
        data: { onStrike: pick(striker), otherEnd: pick(nonStriker) },
        sentence: `${striker.name} is on strike with ${striker.runs} off ${plural(striker.balls, 'ball')}. ${nonStriker.name} has ${nonStriker.runs} off ${nonStriker.balls}.`,
      };
    }
    case 'current_bowler': {
      const b = current?.bowler;
      if (!b) return null;
      return {
        data: { name: b.name, wickets: b.wickets, runs: b.runs, overs: b.overs },
        sentence: `${b.name} is bowling, with ${b.wickets} for ${b.runs} in ${b.overs} overs.`,
      };
    }
    case 'partnership': {
      const p = current?.partnership;
      if (!p) return null;
      const pair = `${current!.striker?.name} and ${current!.nonStriker?.name}`;
      return { data: { batters: pair, ...p }, sentence: `${pair} have put on ${p.runs} off ${plural(p.balls, 'ball')}.` };
    }
    case 'boundaries': {
      const data = all.map(({ team, fours, sixes }) => ({ team, fours, sixes }));
      return {
        data: { innings: data },
        sentence: data.map((i) => `${i.team} have hit ${plural(i.fours, 'four')} and ${plural(i.sixes, 'six', 'sixes')}`).join(', and ') + '.',
      };
    }
    case 'extras': {
      const data = all.map(({ team, extras, wides, noBalls }) => ({ team, extras, wides, noBalls }));
      return {
        data: { innings: data },
        sentence: data.map((i) => `${i.team} have been given ${plural(i.extras, 'extra')}, including ${i.wides} in wides and ${i.noBalls} in no-balls`).join(', and ') + '.',
      };
    }
    case 'over_runs': {
      if (params.over === null) return null;
      const rows = await overs(db, s, params.over);
      if (!rows.length) return null;
      return {
        data: { overs: rows },
        sentence: rows.map((o) => `${o.team} scored ${plural(o.runs, 'run')} in over ${o.over}, bowled by ${o.bowler}`).join(', and ') + '.',
      };
    }
    case 'best_over': {
      const [o] = await overs(db, s, null);
      if (!o) return null;
      return { data: o, sentence: `The highest scoring over so far is over ${o.over} of the ${o.team} innings: ${plural(o.runs, 'run')} off ${o.bowler}.` };
    }
  }
}

export async function matchStats(db: Db, matchId: string) {
  const state = await getState(db, matchId);
  const s = scopeOf(state);
  return {
    matchId,
    game: state.match.game,
    innings: await totals(db, s),
    topBatters: await topBatters(db, s),
    topBowlers: await topBowlers(db, s),
    highestScoringOver: (await overs(db, s, null))[0] ?? null,
    partnership: state.current?.partnership ?? null,
  };
}
