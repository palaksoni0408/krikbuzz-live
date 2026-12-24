import { describe, expect, it } from 'vitest';
import {
  ballSymbol, eligibleBowlers, nextDelivery, replay, RuleError, scorecard,
  type BallOutcome, type Delivery, type Player,
} from '../src/engine.js';
import { chooseBowler, simulateBall } from '../src/simulator.js';

const squad = (base: number): Player[] =>
  Array.from({ length: 11 }, (_, i) => ({
    id: base + i,
    name: `P${base + i}`,
    role: i < 4 ? 'batter' : i === 4 ? 'keeper' : i < 7 ? 'allrounder' : 'bowler',
  }));
const batting = squad(1);
const fielding = squad(101);

const run = (runsBat: number): BallOutcome => ({ runsBat, extraType: null, extraRuns: 0, wicketType: null });
const extra = (extraType: BallOutcome['extraType'], extraRuns = 1, runsBat = 0): BallOutcome => ({
  runsBat, extraType, extraRuns, wicketType: null,
});
const out = (wicketType: BallOutcome['wicketType'], more: Partial<BallOutcome> = {}): BallOutcome => ({
  ...run(0), wicketType, ...more,
});

/** Bowls outcomes in order; 107 and 108 take alternate overs. */
function play(outcomes: BallOutcome[], overs = 20, target: number | null = null) {
  const balls: Delivery[] = [];
  for (const o of outcomes) {
    const state = replay(batting, balls, overs, target);
    const bowler = state.bowlerId ?? (state.lastOverBowlerId === 108 ? 109 : 108);
    balls.push(nextDelivery(state, balls, bowler, o));
  }
  const state = replay(batting, balls, overs, target);
  return { balls, state, card: scorecard(batting, fielding, balls, state) };
}

describe('strike rotation', () => {
  it('swaps on odd runs and at the end of an over', () => {
    expect(play([run(1)]).state.strikerId).toBe(2);
    expect(play([run(2)]).state.strikerId).toBe(1);
    expect(play(Array(6).fill(run(0))).state.strikerId).toBe(2);
    expect(play([...Array(5).fill(run(0)), run(1)]).state.strikerId).toBe(1);
  });
  it('ignores the penalty run on wides and no-balls', () => {
    expect(play([extra('wide')]).state.strikerId).toBe(1);
    expect(play([extra('wide', 2)]).state.strikerId).toBe(2);
    expect(play([extra('noball', 1, 1)]).state.strikerId).toBe(2);
    expect(play([extra('legbye')]).state.strikerId).toBe(2);
  });
  it('puts the new batter at the end where the wicket fell', () => {
    expect(play([out('bowled')]).state).toMatchObject({ strikerId: 3, nonStrikerId: 2 });
    expect(play([out('runout', { nonStrikerOut: true })]).state).toMatchObject({ strikerId: 1, nonStrikerId: 3 });
  });
});

describe('scoring', () => {
  it('credits runs, balls and extras to the right people', () => {
    const { state, card } = play([
      run(4), run(6), extra('wide'), extra('noball', 1, 2), run(1), extra('legbye'), run(0), run(0),
    ]);
    expect(state).toMatchObject({ runs: 16, legalBalls: 6, extras: 3, wickets: 0 });
    expect(card.batting[0]).toMatchObject({ runs: 13, fours: 1, sixes: 1, balls: 6 });
    expect(card.batting[1]).toMatchObject({ runs: 0, balls: 1 });
    expect(card.bowling[0]).toMatchObject({ overs: '1.0', runs: 15, maidens: 0 });
    expect(card.extras).toEqual({ wide: 1, noball: 1, bye: 0, legbye: 1, total: 3 });
  });
  it('counts maidens, and leaves run outs off the bowler', () => {
    const { card } = play([out('runout'), ...Array(5).fill(run(0))]);
    expect(card.bowling[0]).toMatchObject({ maidens: 1, wickets: 0 });
    expect(card.fallOfWickets).toEqual([{ wicket: 1, runs: 0, over: '0.1', name: 'P1' }]);
  });
  it('labels balls for the over strip', () => {
    expect([run(4), extra('wide', 5), extra('noball', 1, 4), out('caught'), out('runout', { runsBat: 1 })].map(ballSymbol))
      .toEqual(['4', '5wd', '5nb', 'W', 'W+1']);
  });
});

describe('laws', () => {
  it('allows only a run out on a no-ball or free hit, and carries the free hit over a wide', () => {
    expect(() => play([extra('noball'), out('bowled')])).toThrow(RuleError);
    expect(() => play([extra('noball'), extra('wide'), out('caught')])).toThrow(RuleError);
    expect(play([extra('noball'), out('runout')]).state.wickets).toBe(1);
    expect(play([extra('noball'), run(0), out('bowled')]).state.wickets).toBe(1);
  });
  it('ends an innings on overs, wickets or target', () => {
    expect(play(Array(6).fill(run(0)), 1).state.complete).toBe(true);
    expect(play(Array(10).fill(out('bowled'))).state.complete).toBe(true);
    expect(play([run(4)], 20, 4).state.complete).toBe(true);
    expect(() => play(Array(7).fill(run(0)), 1)).toThrow('over');
  });
  it('stops consecutive overs and overlong spells', () => {
    const { balls, state } = play(Array(12).fill(run(0)), 10);
    const ids = eligibleBowlers(fielding, balls, state, 10).map((p) => p.id);
    expect(ids).toContain(108);
    expect(ids).not.toContain(109);
    const long = play(Array(24).fill(run(0)), 10);
    expect(eligibleBowlers(fielding, long.balls, long.state, 10).map((p) => p.id)).not.toContain(108);
  });
});

it('simulates 300 legal innings that always finish', () => {
  let total = 0;
  for (let n = 0; n < 300; n++) {
    const balls: Delivery[] = [];
    let state = replay(batting, balls, 20, null);
    while (!state.complete) {
      const bowler = chooseBowler(fielding, balls, state, 20);
      const striker = batting.find((p) => p.id === state.strikerId)!;
      const outcome = simulateBall({ striker, bowler, fielding, state, overs: 20, target: null });
      balls.push(nextDelivery(state, balls, bowler.id, outcome));
      state = replay(batting, balls, 20, null);
    }
    const card = scorecard(batting, fielding, balls, state);
    const batRuns = card.batting.reduce((s, b) => s + b.runs, 0);
    expect(batRuns + card.extras.total).toBe(state.runs);
    expect(card.bowling.every((b) => b.balls <= 24)).toBe(true);
    total += state.runs;
  }
  // Believable Twenty20 totals on average.
  expect(total / 300).toBeGreaterThan(130);
  expect(total / 300).toBeLessThan(200);
});
