import { z } from 'zod';

const blankAsUnset = (v: unknown) => (v === '' ? undefined : v);
const optional = z.preprocess(blankAsUnset, z.string().optional());

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().min(1),
  /** PEM text of the database CA. Without it, remote connections are encrypted but not verified. */
  DATABASE_CA_CERT: optional,
  REDIS_URL: optional,
  JWT_SECRET: z.string().min(32, 'JWT_SECRET needs at least 32 characters'),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  GEMINI_API_KEY: optional,
  GEMINI_MODEL: z.preprocess(blankAsUnset, z.string().default('gemini-3.8-flash')),
  ADMIN_USERNAME: optional,
  ADMIN_PASSWORD: z.preprocess(blankAsUnset, z.string().min(10).optional()),
  SIMULATOR: z.enum(['on', 'off']).default('on'),
  SIM_OVERS: z.coerce.number().int().min(1).max(20).default(10),
  SIM_BALL_INTERVAL_MS: z.coerce.number().int().min(50).default(7000),
});

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment:\n${problems.join('\n')}`);
  }
  const c = parsed.data;
  return {
    ...c,
    corsOrigins: c.CORS_ORIGIN.split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean),
  };
}

export type Config = ReturnType<typeof loadConfig>;
