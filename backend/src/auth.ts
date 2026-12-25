import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { HttpError } from './errors.js';
import { log } from './log.js';

export interface User {
  id: string;
  name: string;
  email: string | null;
  role: 'fan' | 'admin';
}

declare global {
  namespace Express {
    interface Request {
      user?: User;
    }
  }
}

const COLUMNS = 'id, name, email, role';
const HASH_ROUNDS = 11;
const ACCESS_TTL = '1h';
const REFRESH_DAYS = 30;
// Compared against when the account is unknown, so both cases take as long.
const DUMMY_HASH = bcrypt.hashSync('no such user', HASH_ROUNDS);
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export class Auth {
  constructor(
    private db: Db,
    private secret: string,
  ) {}

  private sign(user: User) {
    return jwt.sign({ role: user.role }, this.secret, {
      subject: user.id,
      expiresIn: ACCESS_TTL,
      algorithm: 'HS256',
    });
  }

  private async session(user: User) {
    const refreshToken = randomBytes(32).toString('base64url');
    await this.db.query(
      `INSERT INTO refresh_tokens (user_id, token_hash, expires_at)
       VALUES ($1, $2, now() + $3 * interval '1 day')`,
      [user.id, sha256(refreshToken), REFRESH_DAYS],
    );
    return { token: this.sign(user), refreshToken, user };
  }

  /** Always creates a fan. Admins come only from the server's environment. */
  async signup(name: string, email: string, password: string) {
    const hash = await bcrypt.hash(password, HASH_ROUNDS);
    const { rows } = await this.db.query<User>(
      `INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING RETURNING ${COLUMNS}`,
      [name, email, hash],
    );
    if (!rows[0]) throw new HttpError(409, 'An account with that email already exists.');
    return this.session(rows[0]);
  }

  /** Accounts without an email, such as the admin, log in with their name. */
  async login(identifier: string, password: string) {
    const { rows } = await this.db.query<User & { password_hash: string }>(
      `SELECT ${COLUMNS}, password_hash FROM users
       WHERE lower(email) = lower($1) OR (email IS NULL AND lower(name) = lower($1))`,
      [identifier],
    );
    const row = rows[0];
    const ok = await bcrypt.compare(password, row?.password_hash ?? DUMMY_HASH);
    if (!row || !ok) throw new HttpError(401, 'Wrong email or password.');
    const { password_hash: _, ...user } = row;
    return this.session(user);
  }

  async refresh(refreshToken: string) {
    const { rows } = await this.db.query<User>(
      `SELECT u.id, u.name, u.email, u.role FROM refresh_tokens r JOIN users u ON u.id = r.user_id
       WHERE r.token_hash = $1 AND r.revoked_at IS NULL AND r.expires_at > now()`,
      [sha256(refreshToken)],
    );
    if (!rows[0]) throw new HttpError(401, 'Your login has expired. Log in again.');
    return { token: this.sign(rows[0]), user: rows[0] };
  }

  async logout(refreshToken: string) {
    await this.db.query(
      'UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL',
      [sha256(refreshToken)],
    );
  }

  /** The role is read from the database, so a demotion applies at once. */
  private async userFromToken(token: string): Promise<User | null> {
    let id: string | undefined;
    try {
      id = (jwt.verify(token, this.secret, { algorithms: ['HS256'] }) as jwt.JwtPayload).sub;
    } catch {
      return null;
    }
    const { rows } = await this.db.query<User>(`SELECT ${COLUMNS} FROM users WHERE id = $1`, [id]);
    return rows[0] ?? null;
  }

  /** Attaches the user when a valid token is sent. */
  identify = async (req: Request, _res: Response, next: NextFunction) => {
    const [scheme, token] = (req.headers.authorization ?? '').split(' ');
    if (scheme === 'Bearer' && token) req.user = (await this.userFromToken(token)) ?? undefined;
    next();
  };
}

export function requireUser(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) throw new HttpError(401, 'Log in to do that.');
  next();
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) throw new HttpError(401, 'Log in to do that.');
  if (req.user.role !== 'admin') throw new HttpError(403, 'Only an admin can do that.');
  next();
}

/** Creates the admin account from the environment, or updates its password. */
export async function ensureAdmin(db: Db, config: Config) {
  const { ADMIN_USERNAME: name, ADMIN_PASSWORD: password } = config;
  if (!name || !password) return;
  const { rows } = await db.query<User & { password_hash: string }>(
    'SELECT role, password_hash FROM users WHERE email IS NULL AND lower(name) = lower($1)',
    [name],
  );
  const existing = rows[0];
  if (existing && existing.role !== 'admin') {
    // Promoting it would hand admin rights to whoever signed up with the name.
    log.error(`ADMIN_USERNAME "${name}" already belongs to a fan account. Choose another name.`);
    return;
  }
  if (existing && (await bcrypt.compare(password, existing.password_hash))) return;
  await db.query(
    `INSERT INTO users (name, password_hash, role) VALUES ($1, $2, 'admin')
     ON CONFLICT ((lower(name))) WHERE email IS NULL
     DO UPDATE SET password_hash = EXCLUDED.password_hash`,
    [name, await bcrypt.hash(password, HASH_ROUNDS)],
  );
}
