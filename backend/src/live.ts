import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { Duplex } from 'node:stream';
import type { Redis } from 'ioredis';
import { WebSocket, WebSocketServer } from 'ws';
import type { Bus, MatchEvent } from './bus.js';
import type { Pool } from './db.js';
import { log } from './log.js';
import { ballsAfter, getState, type BallEvent, type MatchState } from './matches.js';

const PAGE = 500;
const HEARTBEAT_MS = 30_000;
const PRESENCE_MS = 5000;
const SELF_HEAL_MS = 2000;
/** A reader this far behind is cut off; it reconnects and replays. */
const MAX_BUFFERED = 4 * 1024 * 1024;
const RESUME_BUFFERED = 512 * 1024;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * One fan's connection. Balls reach it strictly in sequence order, each once:
 *
 *  1. It joins the room first, and balls that arrive meanwhile are buffered.
 *  2. Stored balls after `since` are read from PostgreSQL and sent.
 *  3. The buffer is drained, skipping anything already sent.
 *  4. From then on balls pass straight through.
 *
 * Joining before reading is what closes the race: a ball is either in the
 * query, or in the buffer, or in both and dropped once. If a live ball ever
 * skips a number, steps 2 and 3 run again.
 */
class Client {
  alive = true;
  private replaying = true;
  private buffer: BallEvent[] = [];

  constructor(
    readonly socket: WebSocket,
    private room: Room,
    public lastSeq: number,
  ) {}

  send(payload: string) {
    if (this.socket.readyState !== WebSocket.OPEN) return;
    if (this.socket.bufferedAmount > MAX_BUFFERED) {
      this.socket.terminate();
      return;
    }
    this.socket.send(payload);
  }

  ball(event: BallEvent, payload: string) {
    if (this.replaying) {
      this.buffer.push(event);
    } else if (event.seq === this.lastSeq + 1) {
      this.lastSeq = event.seq;
      this.send(payload);
    } else if (event.seq > this.lastSeq) {
      this.buffer.push(event);
      void this.replay();
    }
  }

  /** Messages other than balls. Skipped during a replay, which ends with the state. */
  other(payload: string) {
    if (!this.replaying) this.send(payload);
  }

  async replay() {
    this.replaying = true;
    let reads = 0;
    try {
      for (;;) {
        const page = await this.room.page(this.lastSeq);
        for (const ball of page) this.deliver(ball);
        if (page.length === PAGE) {
          while (this.socket.bufferedAmount > RESUME_BUFFERED) {
            if (this.socket.readyState !== WebSocket.OPEN) return;
            await wait(20);
          }
          continue;
        }
        await this.room.state(this.lastSeq);
        // No awaits after this point, so no ball can slip in between.
        // A number still missing after a second read belongs to an undone ball.
        if (this.drain(++reads > 2)) break;
      }
      this.replaying = false;
      this.send(JSON.stringify({ type: 'ready', seq: this.lastSeq }));
      this.send(JSON.stringify({ type: 'state', state: this.room.latest }));
    } catch (err) {
      log.error('Replay failed', err, { matchId: this.room.matchId });
      // 1013: try again later. The client comes back with its own `since`.
      this.socket.close(1013, 'Try again');
    }
  }

  /** Sends the buffered balls. False when one is missing, so the database is read again. */
  private drain(allowGaps: boolean): boolean {
    this.buffer = this.buffer.filter((b) => b.seq > this.lastSeq).sort((a, b) => a.seq - b.seq);
    while (this.buffer[0]) {
      if (!allowGaps && this.buffer[0].seq > this.lastSeq + 1) return false;
      this.deliver(this.buffer.shift()!);
    }
    return true;
  }

  private deliver(ball: BallEvent) {
    if (ball.seq <= this.lastSeq) return;
    this.lastSeq = ball.seq;
    this.send(JSON.stringify(ball));
  }
}

/** Everyone on this server watching one match, sharing its database reads. */
class Room {
  readonly clients = new Set<Client>();
  lastSeq = 0;
  watching = 0;
  latest: MatchState | null = null;
  private pages = new Map<number, Promise<BallEvent[]>>();
  private loading: Promise<MatchState> | null = null;

  constructor(
    readonly matchId: string,
    private pool: Pool,
  ) {}

  /** A crowd reconnecting at the same point shares one query. */
  page(after: number): Promise<BallEvent[]> {
    let query = this.pages.get(after);
    if (!query) {
      query = ballsAfter(this.pool, this.matchId, after, PAGE).finally(() => this.pages.delete(after));
      this.pages.set(after, query);
    }
    return query;
  }

  async state(atLeast: number): Promise<MatchState> {
    if (this.latest && this.latest.match.lastSeq >= atLeast) return this.latest;
    this.loading ??= getState(this.pool, this.matchId).finally(() => (this.loading = null));
    const state = await this.loading;
    this.remember(state);
    return state;
  }

  summarise({ innings, text, highlights, model }: Extract<MatchEvent, { type: 'summary' }>) {
    const target = this.latest?.innings.find((i) => i.number === innings);
    if (target) target.summary = { text, highlights, model };
  }

  remember(state: MatchState) {
    if (!this.latest || state.match.lastSeq >= this.latest.match.lastSeq) this.latest = state;
  }
}

export class LiveHub {
  private wss = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });
  private rooms = new Map<string, Room>();
  private timers: NodeJS.Timeout[] = [];
  private readonly id = randomUUID();

  constructor(
    http: HttpServer,
    private pool: Pool,
    private redis: Redis | null,
    bus: Bus,
  ) {
    bus.onEvents((matchId, events) => this.receive(matchId, events));
    http.on('upgrade', (req, socket, head) => {
      this.upgrade(req, socket, head).catch((err) => {
        log.error('WebSocket upgrade failed', err);
        refuse(socket, 500, 'Internal Server Error');
      });
    });
    const every = (ms: number, fn: () => unknown) => this.timers.push(setInterval(fn, ms));
    every(HEARTBEAT_MS, () => this.heartbeat());
    every(PRESENCE_MS, () => this.presence().catch((err) => log.error('Presence failed', err)));
    every(SELF_HEAL_MS, () => this.selfHeal().catch((err) => log.error('Self-heal failed', err)));
  }

  /** People watching a match, across all servers when Redis is there. */
  watching(matchId: string) {
    const room = this.rooms.get(matchId);
    return room ? Math.max(room.watching, room.clients.size) : 0;
  }

  get connections() {
    let n = 0;
    for (const room of this.rooms.values()) n += room.clients.size;
    return n;
  }

  /** /ws?matchId=demo&since=0 */
  private async upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    socket.on('error', () => socket.destroy());
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') return refuse(socket, 404, 'Not Found');
    const matchId = url.searchParams.get('matchId') ?? '';
    const since = Number(url.searchParams.get('since') || 0);
    if (!matchId || !Number.isSafeInteger(since) || since < 0 || since > 2 ** 31 - 1) {
      return refuse(socket, 400, 'Bad Request');
    }
    const { rows } = await this.pool.query<{ last_seq: number }>(
      'SELECT last_seq FROM matches WHERE id = $1',
      [matchId],
    );
    if (!rows[0]) return refuse(socket, 404, 'Not Found');
    const { last_seq } = rows[0];

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      let room = this.rooms.get(matchId);
      if (!room) {
        room = new Room(matchId, this.pool);
        room.lastSeq = last_seq;
        this.rooms.set(matchId, room);
      }
      // A `since` from the future would silence the feed until it caught up.
      const client = new Client(ws, room, Math.min(since, last_seq));
      room.clients.add(client);
      ws.on('pong', () => (client.alive = true));
      ws.on('message', () => {
        // Clients only ever send a ping, which proves the line is open both ways.
        client.alive = true;
        client.send('{"type":"pong"}');
      });
      ws.on('error', () => ws.terminate());
      ws.on('close', () => {
        room.clients.delete(client);
        if (!room.clients.size) this.rooms.delete(matchId);
      });
      void client.replay();
    });
  }

  private receive(matchId: string, events: MatchEvent[]) {
    const room = this.rooms.get(matchId);
    if (!room) return;
    for (const event of events) {
      if (event.type === 'state') room.remember(event.state);
      if (event.type === 'summary') room.summarise(event);
      // Written once, however many people are watching.
      const payload = JSON.stringify(event);
      if (event.type === 'ball') {
        room.lastSeq = Math.max(room.lastSeq, event.seq);
        for (const client of room.clients) client.ball(event, payload);
      } else {
        for (const client of room.clients) client.other(payload);
      }
    }
  }

  /** Delivers balls whose announcement never arrived, from the database. */
  private async selfHeal() {
    const ids = [...this.rooms.keys()];
    if (!ids.length) return;
    const { rows } = await this.pool.query<{ id: string; last_seq: number }>(
      'SELECT id, last_seq FROM matches WHERE id = ANY($1)',
      [ids],
    );
    // Balls committed a moment ago may simply still be on their way.
    await wait(500);
    for (const { id, last_seq } of rows) {
      const room = this.rooms.get(id);
      if (!room || room.lastSeq >= last_seq) continue;
      log.warn('Missed a live event, reading from the database', { matchId: id, from: room.lastSeq });
      const missed = await room.page(room.lastSeq);
      const state = await room.state(last_seq);
      this.receive(id, [...missed, { type: 'state', state }]);
      room.lastSeq = Math.max(room.lastSeq, last_seq);
    }
  }

  private heartbeat() {
    for (const room of this.rooms.values()) {
      for (const client of room.clients) {
        if (!client.alive) {
          client.socket.terminate();
          continue;
        }
        client.alive = false;
        client.socket.ping();
      }
    }
  }

  private async presence() {
    for (const [matchId, room] of this.rooms) {
      let watching = room.clients.size;
      if (this.redis?.status === 'ready') {
        const key = `match:${matchId}:subscribers`;
        const now = Date.now();
        await this.redis.hset(key, this.id, `${watching}:${now}`);
        await this.redis.pexpire(key, PRESENCE_MS * 3);
        const counts = await this.redis.hvals(key);
        // A server that stopped reporting no longer counts.
        watching = counts
          .map((c) => c.split(':').map(Number))
          .filter(([, at]) => now - at! < PRESENCE_MS * 3)
          .reduce((sum, [n]) => sum + n!, 0);
      }
      if (watching === room.watching) continue;
      room.watching = watching;
      this.receive(matchId, [{ type: 'presence', watching }]);
    }
  }

  close() {
    this.timers.forEach(clearInterval);
    // 1012: the service is restarting, so clients reconnect.
    for (const ws of this.wss.clients) ws.close(1012, 'Restarting');
    this.wss.close();
  }
}

function refuse(socket: Duplex, status: number, reason: string) {
  socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}
