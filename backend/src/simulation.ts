import type { Bus, MatchEvent } from './bus.js';
import type { Pool } from './db.js';
import { log } from './log.js';
import { nextBallDueIn, simulateDueBall, type BallResult } from './matches.js';

/** What a committed ball announces, in the order it goes out. */
export function ballEvents({ ball, state, overEnded }: BallResult): MatchEvent[] {
  return [
    ball,
    { type: 'state', state },
    ...(overEnded ? [{ type: 'over_result' as const, innings: ball.innings, over: ball.over }] : []),
  ];
}

/** Bowls every running simulation, for as long as the server is up. */
export function runSimulations(pool: Pool, bus: Bus): () => Promise<void> {
  let stopped = false;
  let timer: NodeJS.Timeout;
  let running: Promise<void> = Promise.resolve();

  const tick = async () => {
    let delay = 1000;
    try {
      let result;
      while (!stopped && (result = await simulateDueBall(pool))) {
        // Only after the commit: nobody hears of a ball that isn't stored.
        await bus.publish(result.ball.matchId, ballEvents(result));
      }
      const due = await nextBallDueIn(pool);
      // Never sleeps long, so a simulation started elsewhere is picked up.
      if (due !== null) delay = Math.min(1000, Math.max(20, due));
    } catch (err) {
      log.error('Simulator tick failed', err);
    }
    if (!stopped) timer = setTimeout(run, delay);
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
