import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { WebSocket } from 'ws';
import type { Model } from '../src/ai.js';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/server.js';

const SERVER = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/postgres';
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/9';

/** An empty database for one test file. */
export async function freshDatabase(name: string): Promise<string> {
  const db = new pg.Client({ connectionString: SERVER });
  await db.connect();
  await db.query(`DROP DATABASE IF EXISTS krikbuzz_test_${name} WITH (FORCE)`);
  await db.query(`CREATE DATABASE krikbuzz_test_${name}`);
  await db.end();
  const url = new URL(SERVER);
  url.pathname = `/krikbuzz_test_${name}`;
  return url.toString();
}

/** A stand-in for Gemini whose behaviour each test can change. */
export function fakeModel(json: Model['json'] = () => Promise.reject(new Error('AI is down'))) {
  return { name: 'fake-ai', json };
}

export async function startServer(
  DATABASE_URL: string,
  { env = {}, model = null }: { env?: Record<string, string>; model?: Model | null } = {},
) {
  const config = loadConfig({
    DATABASE_URL,
    JWT_SECRET: 'test-secret-test-secret-test-secret',
    ADMIN_USERNAME: 'scorer',
    ADMIN_PASSWORD: 'scorer-password',
    SIMULATOR: 'off',
    AI_COMMENTARY_GAP_MS: '250',
    ...env,
  });
  const app = await createApp(config, { commentary: model, writing: model });
  await new Promise<void>((r) => app.http.listen(0, r));
  const { port } = app.http.address() as AddressInfo;
  return { ...app, port, call: caller(`http://localhost:${port}`) };
}
export type Server = Awaited<ReturnType<typeof startServer>>;

function caller(base: string) {
  return async (method: string, path: string, token?: string | null, body?: unknown) => {
    const res = await fetch(`${base}/api${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
}

export const signup = async (s: Server, name: string) => {
  const res = await s.call('POST', '/auth/signup', null, {
    name, email: `${name}@example.com`, password: 'password-1',
  });
  if (res.status !== 201) throw new Error(`Signup failed: ${JSON.stringify(res)}`);
  return res.body.token as string;
};
export const loginAdmin = async (s: Server) =>
  (await s.call('POST', '/auth/login', null, { email: 'scorer', password: 'scorer-password' })).body.token as string;

export const until = async (check: () => unknown, what: string, ms = 5000) => {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

/** A fan's socket that keeps everything it receives. */
export class Fan {
  messages: { at: number; body: any }[] = [];
  closed = false;
  private constructor(readonly ws: WebSocket) {
    ws.on('message', (data) => this.messages.push({ at: Date.now(), body: JSON.parse(String(data)) }));
    ws.on('close', () => (this.closed = true));
    ws.on('error', () => {});
  }
  static async open(s: Server, matchId: string, since = 0) {
    const fan = new Fan(new WebSocket(`ws://localhost:${s.port}/ws?matchId=${matchId}&since=${since}`));
    await until(() => fan.of('ready').length || fan.closed, 'the socket to be ready');
    return fan;
  }
  of(type: string) {
    return this.messages.filter((m) => m.body.type === type).map((m) => m.body);
  }
  get seqs(): number[] {
    return this.of('ball').map((b) => b.seq);
  }
  leave() {
    this.ws.terminate();
  }
}
export const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** A match scored by hand, so tests decide every ball. */
export async function manualMatch(s: Server, admin: string, overs = 2) {
  const { teams } = (await s.call('GET', '/admin/teams', admin)).body;
  const [a, b] = teams;
  const { id } = (await s.call('POST', '/admin/matches', admin, {
    team1Id: a.id, team2Id: b.id, venue: 'Test Ground', overs,
  })).body;
  await s.call('POST', `/admin/matches/${id}/start`, admin, { winnerId: a.id, battingFirstId: a.id });
  let bowlers = (await s.call('GET', `/matches/${id}`)).body.nextBowlers;
  const ball = async (outcome: object = {}) => {
    const res = await s.call('POST', `/admin/matches/${id}/balls`, admin, { bowlerId: bowlers[0]?.id, ...outcome });
    if (res.status === 201) bowlers = res.body.state.nextBowlers;
    return res;
  };
  const over = async (runs: number[]) => {
    for (const runsBat of runs) await ball({ runsBat });
  };
  return { id: id as string, a, b, ball, over };
}
