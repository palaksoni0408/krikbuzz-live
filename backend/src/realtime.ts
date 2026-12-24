import type { Server as HttpServer } from 'node:http';
import { createAdapter } from '@socket.io/redis-adapter';
import type { Redis } from 'ioredis';
import { Server } from 'socket.io';
import { z } from 'zod';
import type { Auth, User } from './auth.js';
import type { Pool } from './db.js';
import { getSnapshot, type BallEvent } from './matches.js';
import type { RateLimiter } from './rateLimit.js';

const room = (matchId: string) => `match:${matchId}`;
const matchId = z.uuid();
const chatInput = z.object({ matchId: z.uuid(), body: z.string().trim().min(1).max(280) });

export interface ChatMessage {
  id: number;
  matchId: string;
  username: string;
  isAdmin: boolean;
  body: string;
  at: Date;
}

export async function recentChat(pool: Pool, id: string): Promise<ChatMessage[]> {
  const { rows } = await pool.query(
    `SELECT c.id, c.match_id, c.body, c.created_at, u.username, u.role
     FROM chat_messages c JOIN users u ON u.id = c.user_id
     WHERE c.match_id = $1 ORDER BY c.id DESC LIMIT 60`,
    [id],
  );
  return rows.reverse().map((r) => ({
    id: Number(r.id),
    matchId: r.match_id,
    username: r.username,
    isAdmin: r.role === 'admin',
    body: r.body,
    at: r.created_at,
  }));
}

type Ack = (reply: { ok: boolean; error?: string }) => void;

export class Realtime {
  readonly io: Server;
  private presenceTimers = new Map<string, NodeJS.Timeout>();

  constructor(
    http: HttpServer,
    private pool: Pool,
    auth: Auth,
    private limiter: RateLimiter,
    options: { origins: string[]; redis: Redis | null },
  ) {
    this.io = new Server(http, {
      cors: { origin: options.origins },
      maxHttpBufferSize: 10_000,
    });
    if (options.redis) {
      const subscriber = options.redis.duplicate();
      subscriber.on('error', (err) => console.error('Redis subscriber:', err.message));
      this.io.adapter(createAdapter(options.redis, subscriber));
    }

    this.io.use(async (socket, next) => {
      try {
        socket.data.user = await auth.userFromToken(socket.handshake.auth.token);
        next();
      } catch (err) {
        console.error('Socket sign-in failed:', err);
        next(new Error('The server is not ready yet.'));
      }
    });

    this.io.on('connection', (socket) => {
      const joined = () => [...socket.rooms].filter((r) => r.startsWith('match:'));

      socket.on('match:join', async (input: unknown) => {
        const id = matchId.safeParse(input);
        if (!id.success) return;
        for (const r of joined()) {
          await socket.leave(r);
          this.announcePresence(r);
        }
        await socket.join(room(id.data));
        this.announcePresence(room(id.data));
        // Fills in whatever was missed while disconnected.
        await getSnapshot(pool, id.data)
          .then((s) => socket.emit('match:update', { snapshot: s, ball: null }))
          .catch(() => {});
      });

      socket.on('match:leave', async () => {
        for (const r of joined()) {
          await socket.leave(r);
          this.announcePresence(r);
        }
      });

      socket.on('chat:send', async (input: unknown, ack?: Ack) => {
        const reply: Ack = typeof ack === 'function' ? ack : () => {};
        try {
          reply(await this.chat(socket.data.user, input));
        } catch (err) {
          console.error('Chat failed:', err);
          reply({ ok: false, error: 'Your message was not sent. Try again.' });
        }
      });

      socket.on('disconnecting', () => joined().forEach((r) => this.announcePresence(r)));
    });
  }

  private async chat(user: User | null, input: unknown) {
    if (!user) return { ok: false, error: 'Log in to chat.' };
    const parsed = chatInput.safeParse(input);
    if (!parsed.success) return { ok: false, error: 'Messages can be up to 280 characters.' };
    if (!(await this.limiter.allow(`chat:${user.id}`, 6, 15))) {
      return { ok: false, error: 'You are sending messages too fast. Wait a few seconds.' };
    }
    const { matchId, body } = parsed.data;
    const { rows } = await this.pool.query(
      `INSERT INTO chat_messages (match_id, user_id, body)
       SELECT id, $2, $3 FROM matches WHERE id = $1 RETURNING id, created_at`,
      [matchId, user.id, body],
    );
    if (!rows[0]) return { ok: false, error: 'That match does not exist.' };
    const message: ChatMessage = {
      id: Number(rows[0].id),
      matchId,
      username: user.username,
      isAdmin: user.role === 'admin',
      body,
      at: rows[0].created_at,
    };
    this.io.to(room(matchId)).emit('chat:new', message);
    return { ok: true };
  }

  /** Joins and leaves come in bursts, so counts go out at most once a second. */
  private announcePresence(r: string) {
    if (this.presenceTimers.has(r)) return;
    this.presenceTimers.set(
      r,
      setTimeout(async () => {
        this.presenceTimers.delete(r);
        try {
          const watching = (await this.io.in(r).fetchSockets()).length;
          this.io.to(r).emit('presence', { watching });
        } catch (err) {
          console.error('Presence count failed:', (err as Error).message);
        }
      }, 1000),
    );
  }

  ball(e: BallEvent) {
    this.io.to(room(e.matchId)).emit('match:update', { snapshot: e.snapshot, ball: e.ball });
    if (e.questionsChanged) this.questions(e.matchId, e.settled);
    this.io.emit('matches:score', e.snapshot.match);
    if (e.completed) this.fixtures();
  }

  questions(id: string, settled: boolean) {
    this.io.to(room(id)).emit('questions:changed', { settled });
  }

  fixtures() {
    this.io.emit('matches:changed');
  }

  chatDeleted(matchId: string, id: number) {
    this.io.to(room(matchId)).emit('chat:deleted', { id });
  }

  async close() {
    for (const t of this.presenceTimers.values()) clearTimeout(t);
    this.presenceTimers.clear();
    await this.io.close();
  }
}
