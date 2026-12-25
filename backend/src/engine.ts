// Cricket rules as pure functions. An innings is never stored as totals: it is
// replayed from its ball log, so a scorecard can't drift from the commentary.

export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye';
export type WicketType = 'bowled' | 'caught' | 'lbw' | 'runout' | 'stumped';

export interface Player {
  id: number;
  name: string;
  role: 'batter' | 'keeper' | 'allrounder' | 'bowler';
}

export interface BallOutcome {
  runsBat: number;
  extraType: ExtraType | null;
  /** All extras on the ball, including the one-run penalty for a wide or no-ball. */
  extraRuns: number;
  wicketType: WicketType | null;
  /** Only a run out can dismiss the non-striker. */
  nonStrikerOut?: boolean;
  fielderId?: number | null;
}

export interface Delivery extends BallOutcome {
  overNo: number;
  ballNo: number;
  strikerId: number;
  nonStrikerId: number;
  bowlerId: number;
  dismissedId: number | null;
}

export interface InningsState {
  runs: number;
  wickets: number;
  legalBalls: number;
  extras: number;
  strikerId: number | null;
  nonStrikerId: number | null;
  /** Bowler of the over in progress; null between overs. */
  bowlerId: number | null;
  lastOverBowlerId: number | null;
  freeHit: boolean;
  /** Runs and legal balls since the last wicket. */
  partnership: { runs: number; balls: number };
  complete: boolean;
}

export interface BatterLine {
  playerId: number;
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  status: 'batting' | 'out' | 'yet to bat' | 'not out';
  dismissal: string | null;
}

export interface BowlerLine {
  playerId: number;
  name: string;
  overs: string;
  balls: number;
  maidens: number;
  runs: number;
  wickets: number;
  economy: number;
}

export interface FallOfWicket {
  wicket: number;
  runs: number;
  over: string;
  name: string;
}

export class RuleError extends Error {}

export const isLegal = (b: { extraType: ExtraType | null }) =>
  b.extraType !== 'wide' && b.extraType !== 'noball';

export const totalRuns = (b: BallOutcome) => b.runsBat + b.extraRuns;

/** Runs conceded by the bowler: byes and leg byes are not theirs. */
const bowlerRuns = (b: BallOutcome) =>
  b.extraType === 'bye' || b.extraType === 'legbye' ? b.runsBat : totalRuns(b);

export const formatOvers = (balls: number) => `${Math.floor(balls / 6)}.${balls % 6}`;

export const maxOversPerBowler = (overs: number) => Math.ceil(overs / 5);

const round = (n: number, places = 2) => Number(n.toFixed(places));

export function replay(
  order: Player[],
  balls: Delivery[],
  overs: number,
  target: number | null,
): InningsState {
  const s: InningsState = {
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    extras: 0,
    strikerId: order[0]?.id ?? null,
    nonStrikerId: order[1]?.id ?? null,
    bowlerId: null,
    lastOverBowlerId: null,
    freeHit: false,
    partnership: { runs: 0, balls: 0 },
    complete: false,
  };
  let nextBatter = 2;

  for (const b of balls) {
    s.runs += totalRuns(b);
    s.extras += b.extraRuns;
    s.bowlerId = b.bowlerId;
    s.partnership.runs += totalRuns(b);
    if (isLegal(b)) s.partnership.balls += 1;

    // The penalty run for a wide or no-ball isn't run, so it doesn't swap ends.
    const penalty = isLegal(b) ? 0 : 1;
    if ((totalRuns(b) - penalty) % 2 === 1) swapEnds(s);

    if (b.wicketType) {
      s.wickets += 1;
      s.partnership = { runs: 0, balls: 0 };
      const incoming = order[nextBatter++]?.id ?? null;
      if (s.strikerId === b.dismissedId) s.strikerId = incoming;
      else s.nonStrikerId = incoming;
    }

    // A free hit carries over a wide or another no-ball.
    if (b.extraType === 'noball') s.freeHit = true;
    else if (isLegal(b)) s.freeHit = false;

    if (isLegal(b)) {
      s.legalBalls += 1;
      if (s.legalBalls % 6 === 0) {
        swapEnds(s);
        s.lastOverBowlerId = b.bowlerId;
        s.bowlerId = null;
      }
    }
  }

  s.complete =
    s.wickets >= order.length - 1 ||
    s.legalBalls >= overs * 6 ||
    (target !== null && s.runs >= target);
  return s;
}

function swapEnds(s: InningsState) {
  [s.strikerId, s.nonStrikerId] = [s.nonStrikerId, s.strikerId];
}

/** Legal balls bowled per bowler. */
export function ballsByBowler(balls: Delivery[]): Map<number, number> {
  const counts = new Map<number, number>();
  for (const b of balls) {
    counts.set(b.bowlerId, (counts.get(b.bowlerId) ?? 0) + (isLegal(b) ? 1 : 0));
  }
  return counts;
}

/** Bowlers allowed to bowl the next ball. */
export function eligibleBowlers(
  fielding: Player[],
  balls: Delivery[],
  state: InningsState,
  overs: number,
): Player[] {
  if (state.bowlerId !== null) return fielding.filter((p) => p.id === state.bowlerId);
  const used = ballsByBowler(balls);
  const cap = maxOversPerBowler(overs) * 6;
  return fielding.filter(
    (p) => p.id !== state.lastOverBowlerId && (used.get(p.id) ?? 0) < cap,
  );
}

/** Validates an outcome against the laws and turns it into a ball-log entry. */
export function nextDelivery(
  state: InningsState,
  bowlerId: number,
  outcome: BallOutcome,
): Delivery {
  if (state.complete) throw new RuleError('This innings is over.');
  if (state.strikerId === null || state.nonStrikerId === null) {
    throw new RuleError('There are no batters left.');
  }
  const { extraType, extraRuns, runsBat, wicketType } = outcome;

  if (extraType === null && extraRuns !== 0) {
    throw new RuleError('Extra runs need an extra type.');
  }
  if (extraType !== null && extraRuns < 1) throw new RuleError('An extra scores at least one run.');
  if (extraType !== null && extraType !== 'noball' && runsBat !== 0) {
    throw new RuleError('Runs off the bat only count on a fair ball or a no-ball.');
  }
  if (extraType === 'noball' && extraRuns !== 1) {
    throw new RuleError('A no-ball is one extra; add other runs off the bat.');
  }
  if (wicketType) {
    if ((extraType === 'noball' || state.freeHit) && wicketType !== 'runout') {
      throw new RuleError('Only a run out counts on a no-ball or a free hit.');
    }
    if (extraType === 'wide' && wicketType !== 'runout' && wicketType !== 'stumped') {
      throw new RuleError('Only a run out or a stumping counts on a wide.');
    }
    if ((extraType === 'bye' || extraType === 'legbye') && wicketType !== 'runout') {
      throw new RuleError('Only a run out can happen while running byes.');
    }
    const ran = totalRuns(outcome) - (isLegal(outcome) ? 0 : 1);
    if (wicketType !== 'runout' && ran !== 0) {
      throw new RuleError('Runs only count with a run out.');
    }
  }
  if (outcome.nonStrikerOut && wicketType !== 'runout') {
    throw new RuleError('Only a run out can dismiss the non-striker.');
  }

  return {
    ...outcome,
    overNo: Math.floor(state.legalBalls / 6),
    // Wides and no-balls share the number of the ball that has to be re-bowled.
    ballNo: (state.legalBalls % 6) + 1,
    strikerId: state.strikerId,
    nonStrikerId: state.nonStrikerId,
    bowlerId,
    dismissedId: wicketType
      ? outcome.nonStrikerOut
        ? state.nonStrikerId
        : state.strikerId
      : null,
    fielderId: outcome.fielderId ?? null,
  };
}

function dismissalText(b: Delivery, name: (id: number) => string): string {
  const bowler = name(b.bowlerId);
  const fielder = b.fielderId ? name(b.fielderId) : null;
  switch (b.wicketType) {
    case 'bowled':
      return `b ${bowler}`;
    case 'lbw':
      return `lbw b ${bowler}`;
    case 'caught':
      if (b.fielderId === b.bowlerId) return `c & b ${bowler}`;
      return fielder ? `c ${fielder} b ${bowler}` : `c sub b ${bowler}`;
    case 'stumped':
      return fielder ? `st ${fielder} b ${bowler}` : `st b ${bowler}`;
    default:
      return fielder ? `run out (${fielder})` : 'run out';
  }
}

export function scorecard(
  order: Player[],
  fielding: Player[],
  balls: Delivery[],
  state: InningsState,
) {
  const names = new Map([...order, ...fielding].map((p) => [p.id, p.name]));
  const name = (id: number) => names.get(id) ?? 'Unknown';

  const batting = new Map<number, BatterLine>(
    order.map((p) => [
      p.id,
      {
        playerId: p.id,
        name: p.name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        strikeRate: 0,
        status: 'yet to bat',
        dismissal: null,
      },
    ]),
  );
  const bowling = new Map<number, BowlerLine & { overRuns: Map<number, number[]> }>();
  const fallOfWickets: FallOfWicket[] = [];
  const extras = { wide: 0, noball: 0, bye: 0, legbye: 0, total: 0 };
  let runs = 0;
  let legal = 0;

  for (const b of balls) {
    runs += totalRuns(b);
    if (isLegal(b)) legal += 1;
    if (b.extraType) {
      extras[b.extraType] += b.extraRuns;
      extras.total += b.extraRuns;
    }

    const bat = batting.get(b.strikerId);
    if (bat) {
      bat.runs += b.runsBat;
      if (b.extraType !== 'wide') bat.balls += 1;
      if (b.runsBat === 4) bat.fours += 1;
      if (b.runsBat === 6) bat.sixes += 1;
    }

    let bowl = bowling.get(b.bowlerId);
    if (!bowl) {
      bowl = {
        playerId: b.bowlerId,
        name: name(b.bowlerId),
        overs: '0.0',
        balls: 0,
        maidens: 0,
        runs: 0,
        wickets: 0,
        economy: 0,
        overRuns: new Map(),
      };
      bowling.set(b.bowlerId, bowl);
    }
    bowl.runs += bowlerRuns(b);
    if (isLegal(b)) bowl.balls += 1;
    if (b.wicketType && b.wicketType !== 'runout') bowl.wickets += 1;
    const over = bowl.overRuns.get(b.overNo) ?? [0, 0];
    bowl.overRuns.set(b.overNo, [over[0]! + bowlerRuns(b), over[1]! + (isLegal(b) ? 1 : 0)]);

    if (b.wicketType && b.dismissedId) {
      const out = batting.get(b.dismissedId);
      if (out) {
        out.status = 'out';
        out.dismissal = dismissalText(b, name);
      }
      fallOfWickets.push({
        wicket: fallOfWickets.length + 1,
        runs,
        over: formatOvers(legal),
        name: name(b.dismissedId),
      });
    }
  }

  for (const id of [state.strikerId, state.nonStrikerId]) {
    const line = id !== null ? batting.get(id) : undefined;
    if (line && line.status !== 'out') line.status = state.complete ? 'not out' : 'batting';
  }
  for (const line of batting.values()) {
    line.strikeRate = line.balls ? round((line.runs / line.balls) * 100, 1) : 0;
  }

  return {
    batting: [...batting.values()],
    bowling: [...bowling.values()].map(({ overRuns, ...line }) => ({
      ...line,
      overs: formatOvers(line.balls),
      maidens: [...overRuns.values()].filter(([r, n]) => r === 0 && n === 6).length,
      economy: line.balls ? round((line.runs / line.balls) * 6) : 0,
    })),
    fallOfWickets,
    extras,
  };
}

/** Short symbol for the over strip: 0, 4, W, 1wd, 2nb... */
export function ballSymbol(b: BallOutcome): string {
  const total = totalRuns(b);
  const suffix = { wide: 'wd', noball: 'nb', bye: 'b', legbye: 'lb' } as const;
  if (b.wicketType) return total > 0 ? `W+${total}` : 'W';
  if (b.extraType) return `${total}${suffix[b.extraType]}`;
  return String(total);
}
