import { Router } from 'express';
import { z } from 'zod';
import { ask, type Generate } from './ai.js';
import { requireAdmin, requireUser, type Auth } from './auth.js';
import type { Pool } from './db.js';
import { transaction } from './db.js';
import { HttpError } from './errors.js';
import * as matches from './matches.js';
import * as questions from './questions.js';
import type { RateLimiter } from './rateLimit.js';
import { recentChat, type Realtime } from './realtime.js';

const id = z.uuid();
const credentials = z.object({
  username: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_]{3,20}$/, 'Use 3 to 20 letters, numbers or underscores.'),
  // bcrypt ignores everything past 72 bytes.
  password: z
    .string()
    .min(8, 'Use at least 8 characters.')
    .refine((p) => Buffer.byteLength(p) <= 72, 'That password is too long.'),
});
const newMatch = z.object({
  teamAId: z.number().int(),
  teamBId: z.number().int(),
  venue: z.string().trim().min(2).max(60),
  overs: z.number().int().min(1).max(20),
  startsAt: z.coerce.date().optional(),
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

export function apiRoutes(deps: {
  pool: Pool;
  auth: Auth;
  limiter: RateLimiter;
  realtime: Realtime;
  generate: Generate | null;
}) {
  const { pool, auth, limiter, realtime, generate } = deps;
  const api = Router();
  api.use(auth.identify);

  const limit = async (key: string, max: number, seconds: number) => {
    if (!(await limiter.allow(key, max, seconds))) {
      throw new HttpError(429, 'Too many requests. Wait a minute and try again.');
    }
  };

  api.post('/auth/register', async (req, res) => {
    await limit(`register:${req.ip}`, 10, 3600);
    const { username, password } = credentials.parse(req.body);
    res.status(201).json(await auth.register(username, password));
  });

  api.post('/auth/login', async (req, res) => {
    const body = z
      .object({ username: z.string().max(100), password: z.string().max(200) })
      .parse(req.body);
    await limit(`login-ip:${req.ip}`, 30, 600);
    await limit(`login:${req.ip}:${body.username.toLowerCase()}`, 8, 600);
    res.json(await auth.login(body.username.trim(), body.password));
  });

  api.get('/auth/me', requireUser, (req, res) => {
    res.json({ user: req.user });
  });

  api.get('/matches', async (_req, res) => {
    res.json({ matches: await matches.listMatches(pool) });
  });

  api.get('/matches/:id', async (req, res) => {
    res.json(await matches.getSnapshot(pool, id.parse(req.params.id)));
  });

  api.get('/matches/:id/commentary', async (req, res) => {
    const { before, limit } = z
      .object({
        before: z.coerce.number().int().positive().optional(),
        limit: z.coerce.number().int().min(1).max(100).default(30),
      })
      .parse(req.query);
    res.json({
      commentary: await matches.getCommentary(pool, id.parse(req.params.id), before ?? null, limit),
    });
  });

  api.get('/matches/:id/chat', async (req, res) => {
    res.json({ messages: await recentChat(pool, id.parse(req.params.id)) });
  });

  api.get('/matches/:id/questions', async (req, res) => {
    const list = await questions.listQuestions(pool, id.parse(req.params.id), req.user?.id ?? null);
    res.json({ questions: list });
  });

  api.post('/questions/:id/predict', requireUser, async (req, res) => {
    await limit(`predict:${req.user!.id}`, 60, 60);
    const { option } = z.object({ option: z.string().max(40) }).parse(req.body);
    const matchId = await questions.predict(pool, id.parse(req.params.id), req.user!.id, option);
    realtime.questions(matchId, false);
    res.json({ ok: true });
  });

  api.get('/leaderboard', async (req, res) => {
    const matchId = req.query.matchId === undefined ? null : id.parse(req.query.matchId);
    res.json({ entries: await questions.leaderboard(pool, matchId, req.user?.id ?? null) });
  });

  api.post('/matches/:id/ask', requireUser, async (req, res) => {
    const { question } = z.object({ question: z.string().trim().min(2).max(300) }).parse(req.body);
    await limit(`ask:${req.user!.id}`, 6, 60);
    const snapshot = await matches.getSnapshot(pool, id.parse(req.params.id));
    res.json(await ask(snapshot, question, generate));
  });

  const admin = Router();
  admin.use(requireAdmin);
  api.use('/admin', admin);

  admin.get('/teams', async (_req, res) => {
    const { rows } = await pool.query(
      'SELECT id, name, short_name AS "shortName", color FROM teams ORDER BY name',
    );
    res.json({ teams: rows });
  });

  admin.post('/matches', async (req, res) => {
    const input = newMatch.parse(req.body);
    const matchId = await matches.createMatch(pool, {
      ...input,
      startsAt: input.startsAt ?? new Date(),
      source: 'manual',
    });
    realtime.fixtures();
    res.status(201).json({ id: matchId });
  });

  admin.post('/matches/:id/start', async (req, res) => {
    const matchId = id.parse(req.params.id);
    const call = toss.parse(req.body);
    await transaction(pool, async (db) => {
      const { rows } = await db.query('SELECT source FROM matches WHERE id = $1', [matchId]);
      if (rows[0]?.source === 'simulated') {
        throw new HttpError(409, 'The simulator starts that match.');
      }
      await matches.startMatch(db, matchId, call, null);
    });
    realtime.fixtures();
    realtime.questions(matchId, false);
    res.json(await matches.getSnapshot(pool, matchId));
  });

  admin.post('/matches/:id/balls', async (req, res) => {
    const { bowlerId, commentary, ...outcome } = ball.parse(req.body);
    const event = await matches.recordBall(pool, id.parse(req.params.id), {
      outcome, bowlerId, commentary,
    });
    realtime.ball(event);
    res.status(201).json(event.snapshot);
  });

  admin.delete('/matches/:id/balls/last', async (req, res) => {
    const event = await matches.undoBall(pool, id.parse(req.params.id));
    realtime.ball(event);
    res.json(event.snapshot);
  });

  admin.delete('/chat/:id', async (req, res) => {
    const messageId = z.coerce.number().int().positive().parse(req.params.id);
    const { rows } = await pool.query(
      'DELETE FROM chat_messages WHERE id = $1 RETURNING match_id',
      [messageId],
    );
    if (!rows[0]) throw new HttpError(404, 'That message is already gone.');
    realtime.chatDeleted(rows[0].match_id, messageId);
    res.json({ ok: true });
  });

  return api;
}
