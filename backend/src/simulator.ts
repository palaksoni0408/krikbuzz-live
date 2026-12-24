import {
  ballsByBowler,
  eligibleBowlers,
  type BallOutcome,
  type Delivery,
  type InningsState,
  type Player,
  type WicketType,
} from './engine.js';

type Rand = () => number;

const BATTING: Record<Player['role'], number> = {
  batter: 1.1,
  keeper: 1.05,
  allrounder: 1,
  bowler: 0.7,
};

function weighted<T>(entries: readonly (readonly [T, number])[], rand: Rand): T {
  let roll = rand() * entries.reduce((sum, [, w]) => sum + w, 0);
  for (const [value, weight] of entries) {
    roll -= weight;
    if (roll < 0) return value;
  }
  return entries[entries.length - 1]![0];
}

/** Regular bowlers rotate by fewest balls bowled, so nobody runs out of overs. */
export function chooseBowler(
  fielding: Player[],
  balls: Delivery[],
  state: InningsState,
  overs: number,
  rand: Rand = Math.random,
): Player {
  const eligible = eligibleBowlers(fielding, balls, state, overs);
  const regular = eligible.filter((p) => p.role === 'bowler' || p.role === 'allrounder');
  const pool = regular.length ? regular : eligible;
  const used = ballsByBowler(balls);
  const fewest = Math.min(...pool.map((p) => used.get(p.id) ?? 0));
  const rested = pool.filter((p) => (used.get(p.id) ?? 0) === fewest);
  return rested[Math.floor(rand() * rested.length)]!;
}

export function simulateBall(
  ctx: {
    striker: Player;
    bowler: Player;
    fielding: Player[];
    state: InningsState;
    overs: number;
    target: number | null;
  },
  rand: Rand = Math.random,
): BallOutcome {
  const { state, overs, target } = ctx;
  const skill = BATTING[ctx.striker.role];
  const ballsLeft = overs * 6 - state.legalBalls;
  const progress = state.legalBalls / (overs * 6);

  // Batters take more risks late on, and when the asking rate climbs.
  let aggression = 0.95 + progress * 0.5;
  if (target !== null) {
    const required = ((target - state.runs) / Math.max(ballsLeft, 1)) * 6;
    aggression *= Math.min(1.5, Math.max(0.75, required / 8.5));
  }

  const extra = rand();
  if (extra < 0.035) {
    return { runsBat: 0, extraType: 'wide', extraRuns: rand() < 0.06 ? 5 : 1, wicketType: null };
  }
  if (extra < 0.041) {
    return {
      runsBat: weighted([[0, 4], [1, 4], [4, 1.5], [6, 1]] as const, rand),
      extraType: 'noball',
      extraRuns: 1,
      wicketType: null,
    };
  }
  if (extra < 0.055) {
    return { runsBat: 0, extraType: rand() < 0.35 ? 'bye' : 'legbye', extraRuns: 1, wicketType: null };
  }

  const result = weighted<number | 'W'>(
    [
      [0, 33 / (skill * aggression)],
      [1, 36],
      [2, 7],
      [3, 0.5],
      [4, 11.5 * skill * aggression],
      [6, 5 * skill * aggression * aggression],
      ['W', (4.8 * aggression) / skill],
    ],
    rand,
  );
  if (result !== 'W') {
    return { runsBat: result, extraType: null, extraRuns: 0, wicketType: null };
  }

  const wicketType: WicketType = state.freeHit
    ? 'runout'
    : weighted([['caught', 60], ['bowled', 20], ['lbw', 9], ['runout', 7], ['stumped', 4]] as const, rand);
  // On a free hit most mistimed shots are simply survived.
  if (state.freeHit && rand() < 0.9) {
    return { runsBat: 0, extraType: null, extraRuns: 0, wicketType: null };
  }
  const keeper = ctx.fielding.find((p) => p.role === 'keeper');
  const fielder = ctx.fielding[Math.floor(rand() * ctx.fielding.length)]!;
  const fielderId =
    wicketType === 'stumped'
      ? (keeper?.id ?? null)
      : wicketType === 'caught' || wicketType === 'runout'
        ? fielder.id
        : null;
  return { runsBat: 0, extraType: null, extraRuns: 0, wicketType, fielderId };
}
