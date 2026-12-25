import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, loginAdmin, manualMatch, signup, startServer, type Server } from './helpers.js';

let s: Server;
let admin: string;
let asha: string;
let ben: string;

beforeAll(async () => {
  s = await startServer(await freshDatabase('api'), { env: { SIMULATOR: 'on' } });
  admin = await loginAdmin(s);
  asha = await signup(s, 'asha');
  ben = await signup(s, 'ben');
});
afterAll(() => s?.close());

describe('accounts', () => {
  it('signs up, logs in and says who you are', async () => {
    const made = await s.call('POST', '/auth/signup', null, { name: 'Cara', email: 'Cara@Example.com', password: 'password-1' });
    expect(made.status).toBe(201);
    expect(made.body.user).toMatchObject({ name: 'Cara', role: 'fan' });
    const back = await s.call('POST', '/auth/login', null, { email: 'cara@example.com', password: 'password-1' });
    expect(back.status).toBe(200);
    expect((await s.call('GET', '/auth/me', back.body.token)).body.user.id).toBe(made.body.user.id);
  });
  it('answers 401 to a wrong password or an unknown email', async () => {
    for (const email of ['asha@example.com', 'nobody@example.com']) {
      expect((await s.call('POST', '/auth/login', null, { email, password: 'wrong' })).status).toBe(401);
    }
  });
  it('rejects a taken email and weak input', async () => {
    const good = { name: 'Asha', email: 'ASHA@example.com', password: 'password-1' };
    expect((await s.call('POST', '/auth/signup', null, good)).status).toBe(409);
    expect((await s.call('POST', '/auth/signup', null, { ...good, email: 'not-an-email' })).status).toBe(400);
    expect((await s.call('POST', '/auth/signup', null, { ...good, email: 'd@example.com', password: 'short' })).status).toBe(400);
  });
  it('never makes an admin from signup', async () => {
    const res = await s.call('POST', '/auth/signup', null, {
      name: 'Eve', email: 'eve@example.com', password: 'password-1', role: 'admin',
    });
    expect(res.body.user.role).toBe('fan');
  });
  it('stores only a bcrypt hash', async () => {
    const { rows } = await s.pool.query(`SELECT password_hash FROM users WHERE email = 'asha@example.com'`);
    expect(rows[0].password_hash).toMatch(/^\$2[aby]\$/);
  });
  it('refreshes a login until it is logged out', async () => {
    const { refreshToken } = (await s.call('POST', '/auth/login', null, { email: 'ben@example.com', password: 'password-1' })).body;
    expect((await s.call('POST', '/auth/refresh', null, { refreshToken })).body.token).toBeTruthy();
    await s.call('POST', '/auth/logout', null, { refreshToken });
    expect((await s.call('POST', '/auth/refresh', null, { refreshToken })).status).toBe(401);
  });
});

describe('the simulator', () => {
  it('is only for admins', async () => {
    expect((await s.call('POST', '/matches/demo/simulate')).status).toBe(401);
    expect((await s.call('POST', '/matches/demo/simulate', 'forged.token.here')).status).toBe(401);
    expect((await s.call('POST', '/matches/demo/simulate', asha)).status).toBe(403);
    expect((await s.call('GET', '/admin/simulation/status', asha)).status).toBe(403);
    expect((await s.call('POST', '/matches/demo/simulate', admin, { intervalMs: 60_000 })).status).toBe(400);
    const started = await s.call('POST', '/matches/demo/simulate', admin);
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({ matchId: 'demo', running: true });
    expect(started.body.intervalMs).toBeLessThanOrEqual(3000);
  });
});

describe('the REST contract', () => {
  it('serves every read endpoint for the demo match', async () => {
    expect((await s.call('GET', '/health')).body).toMatchObject({ status: 'ok', database: 'ok' });
    expect((await s.call('GET', '/matches')).body.matches[0]).toMatchObject({ id: 'demo', status: 'live' });
    for (const path of ['', '/balls?since=0', '/scorecard', '/innings', '/stats', '/commentary', '/leaderboard', '/chat']) {
      expect([path, (await s.call('GET', `/matches/demo${path}`)).status]).toEqual([path, 200]);
      expect([path, (await s.call('GET', `/matches/nope${path}`)).status]).toEqual([path, 404]);
    }
    expect((await s.call('GET', '/matches/demo/balls?since=-1')).status).toBe(400);
    expect((await s.call('GET', '/nope')).status).toBe(404);
  });
  it('pages through balls after a sequence number', async () => {
    const m = await manualMatch(s, admin);
    await m.over([1, 2, 3, 4, 6]);
    const first = (await s.call('GET', `/matches/${m.id}/balls?since=1&limit=2`)).body;
    expect(first).toMatchObject({ lastSeq: 3, hasMore: true });
    expect(first.balls[0]).toMatchObject({
      type: 'ball', seq: 2, matchId: m.id, innings: 1, over: 0, ball: 2, runs: 2, wicket: false,
    });
    expect((await s.call('GET', `/matches/${m.id}/balls?since=5`)).body).toEqual({ balls: [], lastSeq: 5, hasMore: false });
  });
});

describe('predictions', () => {
  const pick = (id: string, token: string | null, bucket: string, more = {}) =>
    s.call('POST', `/matches/${id}/predictions`, token, { bucket, ...more });
  const mine = async (id: string, token: string) =>
    (await s.call('GET', `/matches/${id}/predictions/me`, token)).body.predictions;

  it('scores 10 for exact, 3 for the next bucket and 0 otherwise', async () => {
    const m = await manualMatch(s, admin);
    const cat = await signup(s, 'cat');
    expect((await pick(m.id, asha, '6-10', { innings: 1, over: 0 })).status).toBe(201);
    await pick(m.id, ben, '11+');
    await pick(m.id, cat, '0-5');
    await m.over([1, 1, 1, 1, 1]);
    // An over that isn't finished is never scored.
    expect((await mine(m.id, asha))[0]).toMatchObject({ status: 'open', points: null });
    await m.ball({ runsBat: 2 });
    expect((await mine(m.id, asha))[0]).toMatchObject({ status: 'scored', points: 10 });
    const { leaderboard } = (await s.call('GET', `/matches/${m.id}/leaderboard`)).body;
    expect(leaderboard.map((r: any) => [r.name, r.totalPoints, r.correctPredictions]))
      .toEqual([['asha', 10, 1], ['ben', 3, 0], ['cat', 3, 0]]);

    await pick(m.id, asha, '0-5');
    await m.over([6, 6, 0, 0, 0, 0]);
    expect((await mine(m.id, asha))[0]).toMatchObject({ points: 0 });
  });
  it('refuses a second call, a late call, an early call and a bad bucket', async () => {
    const m = await manualMatch(s, admin);
    expect((await pick(m.id, null, '0-5')).status).toBe(401);
    expect((await pick(m.id, asha, '7-9')).status).toBe(400);
    expect((await pick(m.id, asha, '0-5')).status).toBe(201);
    expect((await pick(m.id, asha, '11+')).status).toBe(409);
    expect((await pick(m.id, ben, '0-5', { over: 1 })).status).toBe(409);
    await m.ball();
    expect((await pick(m.id, ben, '0-5', { innings: 1, over: 0 })).status).toBe(409);
  });
  it('keeps one of many identical requests sent together', async () => {
    const m = await manualMatch(s, admin);
    const all = await Promise.all(Array.from({ length: 8 }, () => pick(m.id, asha, '0-5')));
    expect(all.map((r) => r.status).sort()).toEqual([201, ...Array(7).fill(409)]);
  });
  it('voids calls on an over that never finishes', async () => {
    const m = await manualMatch(s, admin, 2);
    await m.over([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    await m.ball(); // innings 2 begins, chasing 1
    await pick(m.id, asha, '0-5');
    await m.ball({ runsBat: 4 });
    expect((await s.call('GET', `/matches/${m.id}`)).body.match.status).toBe('completed');
    expect((await mine(m.id, asha))[0]).toMatchObject({ status: 'void', points: null });
  });
});

describe('scoring by hand', () => {
  it('undoes a ball without reusing its number, and refuses to touch the demo', async () => {
    const m = await manualMatch(s, admin);
    await m.over([4, 6]);
    const undone = await s.call('DELETE', `/admin/matches/${m.id}/balls/last`, admin);
    expect(undone.body.state.innings[0].runs).toBe(4);
    expect((await m.ball({ runsBat: 1 })).body.ball).toMatchObject({ seq: 3, over: 0, ball: 2 });
    expect((await s.call('POST', '/admin/matches/demo/balls', admin, {})).status).toBe(409);
  });
});

describe('chat', () => {
  const say = (token: string | null, text: string, id = 'demo') =>
    s.call('POST', `/matches/${id}/chat`, token, { text });

  it('blocks abuse with 422 and never stores it', async () => {
    const fan = await signup(s, 'dev');
    expect((await say(null, 'hello')).status).toBe(401);
    expect((await say(fan, 'you are an idiot')).status).toBe(422);
    expect((await say(fan, 'What a shot!')).status).toBe(201);
    expect((await say(fan, 'x'.repeat(281))).status).toBe(400);
    const { messages } = (await s.call('GET', '/matches/demo/chat')).body;
    expect(messages.map((m: any) => m.text)).toEqual(['What a shot!']);
    expect(messages[0]).toMatchObject({ name: 'dev', isAdmin: false });
    const { rows } = await s.pool.query('SELECT status FROM chat_moderation_logs ORDER BY id');
    expect(rows.map((r) => r.status)).toEqual(['blocked', 'allowed']);
  });
  it('allows five messages in ten seconds, and no repeats', async () => {
    const fan = await signup(s, 'finn');
    const m = await manualMatch(s, admin);
    const sent = [];
    for (let i = 1; i <= 6; i++) sent.push((await say(fan, `message ${i}`, m.id)).status);
    expect(sent).toEqual([201, 201, 201, 201, 201, 429]);
    const other = await signup(s, 'gia');
    await say(other, 'Come on!', m.id);
    expect((await say(other, 'come on!', m.id)).status).toBe(409);
  });
  it('lets an admin remove a message', async () => {
    const { id } = (await say(ben, 'Off topic')).body.message;
    expect((await s.call('DELETE', `/admin/chat/${id}`, asha)).status).toBe(403);
    expect((await s.call('DELETE', `/admin/chat/${id}`, admin)).status).toBe(200);
    const { messages } = (await s.call('GET', '/matches/demo/chat')).body;
    expect(messages.some((m: any) => m.id === id)).toBe(false);
  });
});
