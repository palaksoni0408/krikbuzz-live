import type { Redis } from 'ioredis';

/** Fixed-window limiter, shared through Redis when it is there. */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();

  constructor(private redis: Redis | null) {}

  /** Returns true while the caller is within the limit. */
  async allow(key: string, max: number, windowSeconds: number): Promise<boolean> {
    if (this.redis) {
      const slot = Math.floor(Date.now() / (windowSeconds * 1000));
      const redisKey = `rl:${key}:${slot}`;
      try {
        const result = await this.redis.multi().incr(redisKey).expire(redisKey, windowSeconds).exec();
        const count = result?.[0]?.[1];
        if (typeof count === 'number') return count <= max;
      } catch (err) {
        console.error('Redis rate limit failed, counting in memory:', (err as Error).message);
      }
    }
    const now = Date.now();
    if (this.hits.size > 10_000) {
      for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
    }
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
      return max >= 1;
    }
    entry.count += 1;
    return entry.count <= max;
  }
}
