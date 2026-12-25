import { Router } from 'express';
import { z } from 'zod';
import type { Model } from './ai.js';
import { answer } from './ask.js';
import { requireAdmin, requireUser, type Auth } from './auth.js';
import type { Bus } from './bus.js';
import { chatHistory, postChat } from './chat.js';
import type { Pool } from './db.js';
import { transaction } from './db.js';
import { HttpError } from './errors.js';
import { matchStats } from './facts.js';
import * as matches from './matches.js';
import { BUCKETS, leaderboard, myPredictions } from './predictions.js';
import type { RateLimiter } from './rateLimit.js';
import { ballEvents } from './simulation.js';

const password = z
  .string()
  .min(8, 'Use a password of at least 8 characters.')
  // bcrypt ignores everything past 72 bytes.
  .refine((p) => Buffer.byteLength(p) <= 72, 'That password is too long.');
const signup = z.object({
  name: z.string('Enter your name.').trim().min(2, 'Enter your name.').max(40, 'That name is too long.'),
  email: z.string('Enter your email.').trim().max(254).pipe(z.email('Enter a valid email address.')),
  password,
});
const login = z.object({
  email: z.string('Enter your email.').trim().min(1).max(254),
  password: z.string('Enter your password.').min(1).max(200),
});
const refreshBody = z.object({ refreshToken: z.string().min(1).max(100) });
const prediction = z.object({
  bucket: z.enum(BUCKETS, `Pick one of ${BUCKETS.join(', ')}.`),
  innings: z.number().int().min(1).optional(),
  over: z.number().int().min(0).optional(),
});
const newMatch = z.object({
  team1Id: z.number().int(),
  team2Id: z.number().int(),
  venue: z.string().trim().min(2).max(60),
  overs: z.number().int().min(1).max(20),
});
const toss = z.object({ winnerId: z.number().int(), battingFirstId: z.number().int() });
const ball = z.object({
  bowlerId: z.number().int().optional(),
  runsBat: z.number().int().min(0).max(6).default(0),
  extraType: z.enum(['wide', 'noball', 'bye', 'legbye']).nullable().default(null),
  extraRuns: z.number().int().min(0).max(7).default(0),
  wicketType: z.enum(['bowled', 'caught', 'lbw', 'runout', 'stumped']).nullable().default(null),
  nonStrikerOut: z.boolean().default(false),
  fielderId: z.number().int().nullable().default(null),
  commentary: z.string().trim().min(1).max(300).optional(),
});
const count = (max: number, fallback: number) => z.coerce.number().int().min(1).max(max).default(fallback);

export function apiRoutes(deps: {
  pool: Pool;
  auth: Auth;
  limiter: RateLimiter;
  bus: Bus;
  model: Model | null;
  intervalMs: number;
  health: () => Promise<object>;
}) {
  const { pool, auth, limiter, bus, model } = deps;
  const api = Router();

  api.get('/health', async (_req, res) => {
    res.json(await deps.health());
  });

  api.use(auth.identify);

  const limit = async (key: string, max: number, seconds: number) => {
    if (!(await limiter.allow(key, max, seconds * 1000))) {
      throw new HttpError(429, 'Too many requests. Wait a minute and try again.');
    }
  };

  // ---- Accounts ----

  api.post('/auth/signup', async (req, res) => {
    const body = signup.parse(req.body);
    await limit(`signup:${req.ip}`, 100, 3600);
    res.status(201).json(await auth.signup(body.name, body.email, body.password));
  });

  api.post('/auth/login', async (req, res) => {
    const body = login.parse(req.body);
    await limit(`login-ip:${req.ip}`, 100, 600);
    await limit(`login:${req.ip}:${body.email.toLowerCase()}`, 10, 600);
    res.json(await auth.login(body.email, body.password));
  });

  api.post('/auth/refresh', async (req, res) => {
    res.json(await auth.refresh(refreshBody.parse(req.body).refreshToken));
  });

  api.post('/auth/logout', async (req, res) => {
    await auth.logout(refreshBody.parse(req.body).refreshToken);
    res.json({ ok: true });
  });

  api.get('/auth/me', requireUser, (req, res) => {
    res.json({ user: req.user });
  });

  // ---- Matches ----

  api.get('/matches', async (_req, res) => {
    res.json({ matches: await matches.listMatches(pool) });
  });

  // Answers 404 for an unknown match on every route below.
  api.param('id', async (_req, _res, next, id: string) => {
    await matches.assertMatch(pool, id);
    next();
  });

  api.get('/matches/:id', async (req, res) => {
    res.json(await matches.getState(pool, req.params.id));
  });

  api.get('/matches/:id/balls', async (req, res) => {
    const { since, limit: max } = z
      .object({ since: z.coerce.number().int().min(0).default(0), limit: count(2000, 1000) })
      .parse(req.query);
    // One extra row tells whether there are more.
    const balls = await matches.ballsAfter(pool, req.params.id, since, max + 1);
    const page = balls.slice(0, max);
    res.json({ balls: page, lastSeq: page.at(-1)?.seq ?? since, hasMore: balls.length > max });
  });

  api.get('/matches/:id/commentary', async (req, res) => {
    const { before, limit: max } = z
      .object({ before: z.coerce.number().int().positive().optional(), limit: count(200, 30) })
      .parse(req.query);
    res.json({ commentary: await matches.ballsBefore(pool, req.params.id, before ?? null, max) });
  });

  api.get('/matches/:id/scorecard', async (req, res) => {
    const { match, innings, current } = await matches.getState(pool, req.params.id);
    res.json({ matchId: match.id, status: match.status, game: match.game, innings, current });
  });

  api.get('/matches/:id/innings', async (req, res) => {
    res.json({ innings: await matches.listInnings(pool, req.params.id) });
  });

  api.get('/matches/:id/stats', async (req, res) => {
    res.json(await matchStats(pool, req.params.id));
  });

  // ---- Predictions ----

  api.post('/matches/:id/predictions', requireUser, async (req, res) => {
    const pick = prediction.parse(req.body);
    await limit(`predict:${req.user!.id}`, 60, 60);
    res.status(201).json({ prediction: await matches.predict(pool, req.params.id as string, req.user!.id, pick) });
  });

  api.get('/matches/:id/predictions/me', requireUser, async (req, res) => {
    res.json({ predictions: await myPredictions(pool, req.params.id as string, req.user!.id) });
  });

  api.get('/matches/:id/leaderboard', async (req, res) => {
    res.json({ leaderboard: await leaderboard(pool, req.params.id) });
  });

  // ---- Chat and questions ----

  api.get('/matches/:id/chat', async (req, res) => {
    res.json({ messages: await chatHistory(pool, req.params.id) });
  });

  api.post('/matches/:id/chat', requireUser, async (req, res) => {
    const { text } = z
      .object({
        text: z.string('Write a message.').trim().min(1, 'Write a message.').max(280, 'Messages can be up to 280 characters.'),
      })
      .parse(req.body);
    const matchId = req.params.id as string;
    const message = await postChat(pool, limiter, model, matchId, req.user!, text);
    await bus.publish(matchId, [{ type: 'chat', message }]);
    res.status(201).json({ message });
  });

  api.post('/matches/:id/ask', requireUser, async (req, res) => {
    const { question } = z
      .object({ question: z.string('Write a question.').trim().min(2, 'Write a question.').max(300, 'That question is too long.') })
      .parse(req.body);
    await limit(`ask:${req.user!.id}`, 10, 60);
    res.json(await answer(pool, req.params.id as string, req.user!.id, question, model));
  });

  // ---- Admin ----

  api.post('/matches/:id/simulate', requireAdmin, async (req, res) => {
    const { intervalMs } = z
      .object({ intervalMs: z.number().int().min(500).max(3000).default(deps.intervalMs) })
      .parse(req.body ?? {});
    res.json(await matches.startSimulation(pool, req.params.id as string, intervalMs));
  });

  api.post('/matches/:id/simulate/stop', requireAdmin, async (req, res) => {
    res.json(await matches.stopSimulation(pool, req.params.id as string));
  });

  const admin = Router();
  admin.use(requireAdmin);
  admin.param('id', async (_req, _res, next, id: string) => {
    await matches.assertMatch(pool, id);
    next();
  });
  api.use('/admin', admin);

  admin.get('/simulation/status', async (_req, res) => {
    res.json({ simulations: await matches.simulationStatus(pool) });
  });

  admin.get('/teams', async (_req, res) => {
    const { rows } = await pool.query(
      'SELECT id, name, short_name AS "shortName", color FROM teams ORDER BY name',
    );
    res.json({ teams: rows });
  });

  admin.post('/matches', async (req, res) => {
    res.status(201).json({ id: await matches.createMatch(pool, newMatch.parse(req.body)) });
  });

  admin.post('/matches/:id/start', async (req, res) => {
    const call = toss.parse(req.body);
    await transaction(pool, (db) => matches.startMatch(db, req.params.id, call));
    const state = await matches.getState(pool, req.params.id);
    await bus.publish(req.params.id, [{ type: 'state', state }]);
    res.json(state);
  });

  admin.post('/matches/:id/balls', async (req, res) => {
    const { bowlerId, commentary, ...outcome } = ball.parse(req.body);
    const result = await matches.recordBall(pool, req.params.id, { outcome, bowlerId, commentary });
    await bus.publish(req.params.id, ballEvents(result));
    res.status(201).json({ ball: result.ball, state: result.state });
  });

  admin.delete('/matches/:id/balls/last', async (req, res) => {
    const { seq, state } = await matches.undoBall(pool, req.params.id);
    await bus.publish(req.params.id, [{ type: 'undo', seq }, { type: 'state', state }]);
    res.json({ state });
  });

  admin.delete('/chat/:messageId', async (req, res) => {
    const messageId = z.coerce.number().int().positive().parse(req.params.messageId);
    const { rows } = await pool.query(
      `UPDATE chat_messages SET moderation_status = 'removed'
       WHERE id = $1 AND moderation_status = 'allowed' RETURNING match_id`,
      [messageId],
    );
    if (!rows[0]) throw new HttpError(404, 'That message is already gone.');
    await bus.publish(rows[0].match_id, [{ type: 'chat_deleted', id: messageId }]);
    res.json({ ok: true });
  });

  return api;
}
