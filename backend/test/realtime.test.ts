import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  Fan, freshDatabase, loginAdmin, manualMatch, range, signup, startServer, TEST_REDIS_URL, until, type Server,
} from './helpers.js';

let url: string;
let running: Server[] = [];
const boot = async (env: Record<string, string> = {}) => {
  const s = await startServer(url, { env });
  running.push(s);
  return s;
};
const FAST = { SIMULATOR: 'on', SIM_BALL_INTERVAL_MS: '60' };

beforeEach(async () => {
  url = await freshDatabase('realtime');
});
afterEach(async () => {
  await Promise.all(running.map((s) => s.close()));
  running = [];
});

/** Every ball once, in order, with nothing missing. */
const expectUnbroken = (fan: Fan, from = 1) => {
  const seqs = fan.seqs;
  expect(seqs.length).toBeGreaterThan(0);
  expect(seqs).toEqual(range(from, from + seqs.length - 1));
};

describe('live balls', () => {
  it('reach 50 viewers within a second, in order and once each', async () => {
    const s = await boot({ ...FAST, SIM_BALL_INTERVAL_MS: '150' });
    const fans = await Promise.all(range(1, 50).map(() => Fan.open(s, 'demo')));
    await until(() => fans.every((f) => f.seqs.length >= 25), '25 balls each', 15_000);
    let slowest = 0;
    for (const fan of fans) {
      expectUnbroken(fan);
      const ready = fan.messages.findIndex((m) => m.body.type === 'ready');
      for (const { at, body } of fan.messages.slice(ready)) {
        if (body.type === 'ball') slowest = Math.max(slowest, at - Date.parse(body.timestamp));
      }
    }
    console.log(`slowest of ${fans.length} viewers: ${slowest} ms from database to socket`);
    expect(slowest).toBeLessThan(1000);
  }, 30_000);

  it('are replayed after a reconnect, even while new ones land', async () => {
    const s = await boot(FAST);
    let fan = await Fan.open(s, 'demo');
    const seen: number[] = [];
    for (let i = 0; i < 12; i++) {
      const target = fan.seqs.length + 2;
      await until(() => fan.seqs.length >= target, 'more balls');
      fan.leave();
      seen.push(...fan.seqs);
      await new Promise((r) => setTimeout(r, 30 * (i % 6)));
      fan = await Fan.open(s, 'demo', seen.at(-1));
    }
    seen.push(...fan.seqs);
    expect(seen).toEqual(range(1, seen.length));
  }, 30_000);

  it('carry on where they stopped after a server restart', async () => {
    const first = await boot(FAST);
    const token = await signup(first, 'asha');
    await first.call('POST', '/matches/demo/chat', token, { text: 'Still here?' });
    const before = await Fan.open(first, 'demo');
    await until(() => before.seqs.length >= 5, 'five balls');
    await first.close();
    running = [];
    const last = before.seqs.at(-1)!;

    const second = await boot(FAST);
    const after = await Fan.open(second, 'demo', last);
    await until(() => after.seqs.length >= 5, 'five more balls');
    expectUnbroken(after, last + 1);
    expect((await second.call('GET', '/matches/demo/chat')).body.messages).toHaveLength(1);
    expect((await second.call('GET', '/auth/me', token)).status).toBe(200);
  }, 20_000);

  it('are found in the database when their broadcast is lost', async () => {
    const s = await boot();
    const m = await manualMatch(s, await loginAdmin(s));
    const fan = await Fan.open(s, m.id);
    // A ball committed by a server that died before announcing it.
    const { recordBall } = await import('../src/matches.js');
    const { nextBowlers } = (await s.call('GET', `/matches/${m.id}`)).body;
    await recordBall(s.pool, m.id, {
      bowlerId: nextBowlers[0].id, outcome: { runsBat: 4, extraType: null, extraRuns: 0, wicketType: null },
    });
    await until(() => fan.seqs.length === 1, 'the lost ball');
  });

  it('skip the number of a ball that was undone', async () => {
    const s = await boot();
    const admin = await loginAdmin(s);
    const m = await manualMatch(s, admin);
    const fan = await Fan.open(s, m.id);
    await m.over([1, 2]);
    await s.call('DELETE', `/admin/matches/${m.id}/balls/last`, admin);
    await m.ball({ runsBat: 3 });
    await until(() => fan.seqs.length === 3, 'three balls');
    expect(fan.seqs).toEqual([1, 2, 3]);
    expect(fan.of('undo')).toEqual([{ type: 'undo', seq: 2 }]);
    const late = await Fan.open(s, m.id);
    expect(late.seqs).toEqual([1, 3]);
    expect(late.of('state').at(-1).state.innings[0].runs).toBe(4);
  });
});

it('announces exactly what is stored, across innings and games', async () => {
  const s = await boot();
  const { ballsAfter, ensureDemo, getState, simulateDueBall } = await import('../src/matches.js');
  await ensureDemo(s.pool, 1, 1);
  await s.pool.query('UPDATE simulation_state SET interval_ms = 0');
  const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
  for (let i = 0; i < 60; i++) {
    const { ball, state } = (await simulateDueBall(s.pool))!;
    expect(plain(state)).toEqual(plain(await getState(s.pool, 'demo')));
    expect(plain([ball])).toEqual(plain(await ballsAfter(s.pool, 'demo', ball.seq - 1, 1)));
  }
  expect((await getState(s.pool, 'demo')).match.game).toBeGreaterThan(2);
}, 20_000);

describe('two servers sharing Redis', () => {
  it('give their viewers the same balls and chat', async () => {
    const env = { ...FAST, REDIS_URL: TEST_REDIS_URL };
    const [a, b] = [await boot(env), await boot(env)];
    const [onA, onB] = [await Fan.open(a, 'demo'), await Fan.open(b, 'demo')];
    await until(() => Math.min(onA.seqs.length, onB.seqs.length) >= 20, '20 balls each', 10_000);
    expectUnbroken(onA);
    expectUnbroken(onB);
    const token = await signup(a, 'asha');
    await a.call('POST', '/matches/demo/chat', token, { text: 'Hello from the other server' });
    await until(() => onB.of('chat').length === 1, 'the chat message');
    // One limit for a person, whichever server answers.
    const sent = [];
    for (let i = 1; i <= 5; i++) {
      sent.push((await (i % 2 ? a : b).call('POST', '/matches/demo/chat', token, { text: `Hi ${i}` })).status);
    }
    expect(sent).toEqual([201, 201, 201, 201, 429]);
  }, 20_000);
});

it('refuses sockets for unknown matches and bad parameters', async () => {
  const s = await boot();
  for (const query of ['nope', 'demo&since=-1']) {
    const { WebSocket } = await import('ws');
    const ws = new WebSocket(`ws://localhost:${s.port}/ws?matchId=${query}`);
    await expect(new Promise((ok, no) => ws.on('open', ok).on('error', no))).rejects.toThrow(/40[04]/);
  }
});
