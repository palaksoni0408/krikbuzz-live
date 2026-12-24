import bcrypt from 'bcryptjs';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { HttpError } from './errors.js';

export interface User {
  id: string;
  username: string;
  role: 'fan' | 'admin';
  points: number;
}

declare global {
  namespace Express {
    interface Request {
      user?: User;
    }
  }
}

const COLUMNS = 'id, username, role, points';
const HASH_ROUNDS = 11;
// Compared against when the username is unknown, so both cases take as long.
const DUMMY_HASH = bcrypt.hashSync('no such user', HASH_ROUNDS);

export class Auth {
  constructor(
    private db: Db,
    private secret: string,
  ) {}

  private sign(user: User) {
    return jwt.sign({ role: user.role }, this.secret, {
      subject: user.id,
      expiresIn: '7d',
      algorithm: 'HS256',
    });
  }

  async register(username: string, password: string) {
    const hash = await bcrypt.hash(password, HASH_ROUNDS);
    const { rows } = await this.db.query<User>(
      `INSERT INTO users (username, password_hash) VALUES ($1, $2)
       ON CONFLICT DO NOTHING RETURNING ${COLUMNS}`,
      [username, hash],
    );
    if (!rows[0]) throw new HttpError(409, 'That username is taken.');
    return { token: this.sign(rows[0]), user: rows[0] };
  }

  async login(username: string, password: string) {
    const { rows } = await this.db.query<User & { password_hash: string }>(
      `SELECT ${COLUMNS}, password_hash FROM users WHERE lower(username) = lower($1)`,
      [username],
    );
    const row = rows[0];
    const ok = await bcrypt.compare(password, row?.password_hash ?? DUMMY_HASH);
    if (!row || !ok) throw new HttpError(401, 'Wrong username or password.');
    const { password_hash: _, ...user } = row;
    return { token: this.sign(user), user };
  }

  /** The role is read from the database, so a demotion applies at once. */
  async userFromToken(token: string | undefined): Promise<User | null> {
    if (!token) return null;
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
    if (scheme === 'Bearer') req.user = (await this.userFromToken(token)) ?? undefined;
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
  const { ADMIN_USERNAME: username, ADMIN_PASSWORD: password } = config;
  if (!username || !password) return;
  const { rows } = await db.query<User & { password_hash: string }>(
    'SELECT role, password_hash FROM users WHERE lower(username) = lower($1)',
    [username],
  );
  const existing = rows[0];
  if (existing && existing.role !== 'admin') {
    // Promoting it would hand admin rights to whoever signed up with the name.
    console.error(`ADMIN_USERNAME "${username}" already belongs to a fan account. Choose another name.`);
    return;
  }
  if (existing && (await bcrypt.compare(password, existing.password_hash))) return;
  await db.query(
    `INSERT INTO users (username, password_hash, role) VALUES ($1, $2, 'admin')
     ON CONFLICT ((lower(username))) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
    [username, await bcrypt.hash(password, HASH_ROUNDS)],
  );
}
