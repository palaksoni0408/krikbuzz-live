import { createServer } from 'node:http';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { Redis } from 'ioredis';
import { ZodError } from 'zod';
import { gemini, type Model } from './ai.js';
import { Auth, ensureAdmin } from './auth.js';
import { Bus } from './bus.js';
import type { Config } from './config.js';
import { createPool, migrate } from './db.js';
import { RuleError } from './engine.js';
import { HttpError } from './errors.js';
import { LiveHub } from './live.js';
import { log } from './log.js';
import { ensureDemo } from './matches.js';
import { RateLimiter } from './rateLimit.js';
import { apiRoutes } from './routes.js';
import { seedTeams } from './seed.js';
import { runSimulations } from './simulation.js';
import { AiWorker } from './worker.js';

export interface Models {
  /** Runs all the time, in the background. */
  commentary: Model | null;
  /** Questions, moderation and summaries. */
  writing: Model | null;
}

/** Builds the whole service. `models` replaces Gemini in tests. */
export async function createApp(config: Config, models?: Models) {
  const pool = createPool(config.DATABASE_URL, config.DATABASE_CA_CERT);
  await migrate(pool);
  await seedTeams(pool);
  await ensureAdmin(pool, config);

  const redis = config.REDIS_URL ? new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1 }) : null;
  redis?.on('error', (err) => log.error('Redis', err));

  const key = config.GEMINI_API_KEY;
  const ai: Models = models ?? {
    commentary: key ? gemini(key, config.GEMINI_COMMENTARY_MODEL) : null,
    writing: key ? gemini(key, config.GEMINI_MODEL) : null,
  };

  const app = express();
  // Render puts exactly one proxy in front, so req.ip is the visitor's address.
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(cors({ origin: config.corsOrigins }));
  app.use(express.json({ limit: '10kb' }));

  const http = createServer(app);
  const bus = new Bus(redis);
  const hub = new LiveHub(http, pool, redis, bus);
  const worker = new AiWorker(pool, bus, ai, (id) => hub.watching(id), config.AI_COMMENTARY_GAP_MS);
  const lag = monitorEventLoopDelay({ resolution: 20 });
  lag.enable();

  const health = async () => {
    await pool.query('SELECT 1');
    const report = {
      status: 'ok',
      database: 'ok',
      redis: redis ? (redis.status === 'ready' ? 'ok' : 'down') : 'not configured',
      ai: ai.writing?.name ?? 'not configured',
      simulator: config.SIMULATOR,
      connections: hub.connections,
      commentaryQueue: await worker.queueDepth(),
      eventLoopLagMs: Math.round(lag.percentile(99) / 1e6),
      uptimeSeconds: Math.round(process.uptime()),
    };
    lag.reset();
    return report;
  };

  // The address the first version used; a host may still be checking it.
  app.get('/health', async (_req, res) => {
    res.json(await health());
  });
  app.use('/api', apiRoutes({
    pool,
    auth: new Auth(pool, config.JWT_SECRET),
    limiter: new RateLimiter(redis),
    bus,
    model: ai.writing,
    intervalMs: config.SIM_BALL_INTERVAL_MS,
    health,
  }));
  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const { status, message } = toResponse(err);
    if (status >= 500) log.error('Request failed', err, { method: req.method, path: req.path });
    res.status(status).json({ error: message });
  });

  let stopSimulations = async () => {};
  if (config.SIMULATOR === 'on') {
    await ensureDemo(pool, config.SIM_OVERS, config.SIM_BALL_INTERVAL_MS);
    stopSimulations = runSimulations(pool, bus);
  }
  worker.start();

  return {
    http,
    pool,
    worker,
    async close() {
      await stopSimulations();
      await worker.stop();
      hub.close();
      await new Promise((resolve) => http.close(resolve));
      bus.close();
      redis?.disconnect();
      lag.disable();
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
