import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { log } from './log.js';

// Drops entries older than the window, then adds this one if there is room.
const SCRIPT = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1] - ARGV[2])
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[3]) then return 0 end
redis.call('ZADD', KEYS[1], ARGV[1], ARGV[4])
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return 1`;

/**
 * Sliding-window limiter: never more than `max` in any window, unlike fixed
 * windows, which let a double burst through at the boundary.
 */
export class RateLimiter {
  private hits = new Map<string, { times: number[]; windowMs: number }>();

  constructor(private redis: Redis | null) {}

  async allow(key: string, max: number, windowMs: number): Promise<boolean> {
    const now = Date.now();
    if (this.redis) {
      try {
        const ok = await this.redis.eval(SCRIPT, 1, `ratelimit:${key}`, now, windowMs, max, randomUUID());
        return ok === 1;
      } catch (err) {
        log.error('Redis rate limit failed, counting in memory', err);
      }
    }
    if (this.hits.size > 10_000) {
      for (const [k, h] of this.hits) if (h.times.at(-1)! <= now - h.windowMs) this.hits.delete(k);
    }
    const times = (this.hits.get(key)?.times ?? []).filter((t) => t > now - windowMs);
    if (times.length >= max) return false;
    times.push(now);
    this.hits.set(key, { times, windowMs });
    return true;
  }
}
