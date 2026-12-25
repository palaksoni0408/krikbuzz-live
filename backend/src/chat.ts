import type { Model } from './ai.js';
import type { User } from './auth.js';
import type { ChatMessage } from './bus.js';
import type { Pool } from './db.js';
import { transaction } from './db.js';
import { HttpError } from './errors.js';
import { moderate } from './moderation.js';
import type { RateLimiter } from './rateLimit.js';

const SELECT = `
  SELECT c.id, c.match_id, c.user_id, c.text, c.created_at, u.name, u.role
  FROM chat_messages c JOIN users u ON u.id = c.user_id`;

const toMessage = (r: any): ChatMessage => ({
  id: Number(r.id),
  matchId: r.match_id,
  userId: r.user_id,
  name: r.name,
  isAdmin: r.role === 'admin',
  text: r.text,
  timestamp: r.created_at,
});

export async function chatHistory(pool: Pool, matchId: string): Promise<ChatMessage[]> {
  const { rows } = await pool.query(
    `${SELECT} WHERE c.match_id = $1 AND c.moderation_status = 'allowed' ORDER BY c.id DESC LIMIT 60`,
    [matchId],
  );
  return rows.reverse().map(toMessage);
}

/** Rate limit, then moderation, then storage. The caller broadcasts last. */
export async function postChat(
  pool: Pool, limiter: RateLimiter, model: Model | null, matchId: string, user: User, text: string,
): Promise<ChatMessage> {
  if (!(await limiter.allow(`chat:${user.id}`, 5, 10_000))) {
    throw new HttpError(429, 'You can send 5 messages every 10 seconds. Wait a moment.');
  }
  const { rowCount: repeated } = await pool.query(
    `SELECT 1 FROM chat_messages WHERE match_id = $1 AND user_id = $2 AND lower(text) = lower($3)
       AND created_at > now() - interval '30 seconds' LIMIT 1`,
    [matchId, user.id, text],
  );
  if (repeated) throw new HttpError(409, 'You just sent that message.');

  const verdict = await moderate(text, model);
  return transaction(pool, async (db) => {
    let id: string | null = null;
    if (verdict.allowed) {
      const { rows } = await db.query(
        'INSERT INTO chat_messages (match_id, user_id, text) VALUES ($1, $2, $3) RETURNING id',
        [matchId, user.id, text],
      );
      id = rows[0].id;
    }
    await db.query(
      `INSERT INTO chat_moderation_logs (message_id, match_id, user_id, status, reason, model)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, matchId, user.id, verdict.allowed ? 'allowed' : 'blocked', verdict.reason, verdict.model],
    );
    return id;
  }).then(async (id) => {
    // Thrown after the commit, so the decision to block stays on record.
    if (!id) throw new HttpError(422, 'That message was blocked. Keep it friendly.');
    const { rows } = await pool.query(`${SELECT} WHERE c.id = $1`, [id]);
    return toMessage(rows[0]);
  });
}
