import type { Redis } from 'ioredis';
import { log } from './log.js';
import type { BallEvent, MatchState } from './matches.js';

export interface ChatMessage {
  id: number;
  matchId: string;
  userId: string;
  name: string;
  isAdmin: boolean;
  text: string;
  timestamp: Date;
}

/** Everything a socket can receive about a match. */
export type MatchEvent =
  | BallEvent
  | { type: 'state'; state: MatchState }
  | { type: 'undo'; seq: number }
  | { type: 'commentary'; items: { seq: number; text: string }[] }
  | { type: 'summary'; innings: number; text: string; highlights: string[]; model: string | null }
  | { type: 'over_result'; innings: number; over: number }
  | { type: 'chat'; message: ChatMessage }
  | { type: 'chat_deleted'; id: number }
  | { type: 'presence'; watching: number };

type Handler = (matchId: string, events: MatchEvent[]) => void;

const channel = (matchId: string) => `match:${matchId}:events`;

/**
 * Carries events to every server. Redis Pub/Sub can lose messages, and that is
 * fine here: the hub notices gaps in the sequence and reads PostgreSQL instead.
 */
export class Bus {
  private handler: Handler = () => {};
  private subscriber: Redis | null = null;

  constructor(private redis: Redis | null) {
    if (!redis) return;
    this.subscriber = redis.duplicate();
    this.subscriber.on('error', (err) => log.error('Redis subscriber', err));
    this.subscriber.on('pmessage', (_pattern, name: string, body: string) => {
      this.handler(name.slice('match:'.length, -':events'.length), JSON.parse(body));
    });
    this.subscriber.psubscribe(channel('*')).catch((err) => log.error('Redis subscribe failed', err));
  }

  onEvents(handler: Handler) {
    this.handler = handler;
  }

  async publish(matchId: string, events: MatchEvent[]) {
    if (this.redis && this.subscriber?.status === 'ready') {
      try {
        await this.redis.publish(channel(matchId), JSON.stringify(events));
        return;
      } catch (err) {
        log.error('Redis publish failed, delivering on this server only', err);
      }
    }
    this.handler(matchId, events);
  }

  close() {
    this.subscriber?.disconnect();
  }
}
