import { createServer } from 'node:http';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { Redis } from 'ioredis';
import { ZodError } from 'zod';
import { geminiGenerator, type Generate } from './ai.js';
import { Auth, ensureAdmin } from './auth.js';
import type { Config } from './config.js';
import { createPool, migrate } from './db.js';
import { RuleError } from './engine.js';
import { HttpError } from './errors.js';
import { RateLimiter } from './rateLimit.js';
import { Realtime } from './realtime.js';
import { apiRoutes } from './routes.js';
import { startSimulator } from './schedule.js';
import { seedTeams } from './seed.js';

/** Builds the whole service. `generate` replaces Gemini in tests. */
export async function createApp(config: Config, generate?: Generate) {
  const pool = createPool(config.DATABASE_URL, config.DATABASE_CA_CERT);
  await migrate(pool);
  await seedTeams(pool);
  await ensureAdmin(pool, config);

  const redis = config.REDIS_URL ? new Redis(config.REDIS_URL, { maxRetriesPerRequest: 2 }) : null;
  redis?.on('error', (err) => console.error('Redis:', err.message));

  const app = express();
  // Render puts exactly one proxy in front, so req.ip is the visitor's address.
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(cors({ origin: config.corsOrigins }));
  app.use(express.json({ limit: '10kb' }));

  const http = createServer(app);
  const auth = new Auth(pool, config.JWT_SECRET);
  const limiter = new RateLimiter(redis);
  const realtime = new Realtime(http, pool, auth, limiter, { origins: config.corsOrigins, redis });
  const ai =
    generate ??
    (config.GEMINI_API_KEY ? geminiGenerator(config.GEMINI_API_KEY, config.GEMINI_MODEL) : null);

  app.get('/health', async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({
      ok: true,
      redis: redis ? redis.status === 'ready' : 'not configured',
      ai: ai ? 'gemini' : 'scorecard only',
    });
  });
  app.use('/api', apiRoutes({ pool, auth, limiter, realtime, generate: ai }));
  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const { status, message } = toResponse(err);
    if (status >= 500) console.error(err);
    res.status(status).json({ error: message });
  });

  const stopSimulator =
    config.SIMULATOR === 'on'
      ? startSimulator(pool, config, {
          ball: (e) => realtime.ball(e),
          fixtures: () => realtime.fixtures(),
        })
      : async () => {};

  return {
    http,
    pool,
    async close() {
      await stopSimulator();
      await realtime.close();
      redis?.disconnect();
      await pool.end();
    },
  };
}

function toResponse(err: unknown): { status: number; message: string } {
  if (err instanceof HttpError) return err;
  if (err instanceof RuleError) return { status: 422, message: err.message };
  if (err instanceof ZodError) {
    return { status: 400, message: err.issues[0]?.message ?? 'That request is not valid.' };
  }
  // body-parser errors, such as malformed JSON, carry their own 4xx status.
  const status = (err as { status?: unknown })?.status;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return { status, message: 'That request is not valid.' };
  }
  return { status: 500, message: 'Something went wrong on our side. Try again.' };
}
