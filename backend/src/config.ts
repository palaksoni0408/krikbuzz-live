import { z } from 'zod';

const blankAsUnset = (v: unknown) => (v === '' ? undefined : v);
const optional = z.preprocess(blankAsUnset, z.string().optional());
const model = (name: string) => z.preprocess(blankAsUnset, z.string().default(name));

const schema = z.object({
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().min(1, 'is not set'),
  /** PEM text of the database CA. Without it, remote connections are encrypted but not verified. */
  DATABASE_CA_CERT: optional,
  REDIS_URL: optional,
  JWT_SECRET: z.string().min(32, 'needs at least 32 characters'),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  GEMINI_API_KEY: optional,
  // Free Gemini quota is counted per model, so commentary, which runs all the
  // time, uses a different one from the features people wait for.
  GEMINI_MODEL: model('gemini-3.5-flash-lite'),
  GEMINI_COMMENTARY_MODEL: model('gemini-3.1-flash-lite'),
  AI_COMMENTARY_GAP_MS: z.coerce.number().int().min(0).default(20_000),
  ADMIN_USERNAME: optional,
  ADMIN_PASSWORD: z.preprocess(blankAsUnset, z.string().min(10).optional()),
  SIMULATOR: z.enum(['on', 'off']).default('on'),
  SIM_OVERS: z.coerce.number().int().min(1).max(20).default(20),
  // Under 3000, so a ball lands at least every three seconds with time to spare.
  SIM_BALL_INTERVAL_MS: z.coerce.number().int().min(50).max(3000).default(2500),
});

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join('.')} ${i.message}`);
    throw new Error(`Invalid environment:\n${problems.join('\n')}`);
  }
  const c = parsed.data;
  return {
    ...c,
    corsOrigins: c.CORS_ORIGIN.split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean),
  };
}

export type Config = ReturnType<typeof loadConfig>;
