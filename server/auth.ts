import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Problem, type Db, type Tx } from './db.ts';
import { PRESETS, type ShopType } from '../shared/presets.ts';

const derive = promisify(scrypt) as (p: string, s: Buffer, n: number) => Promise<Buffer>;
export const SESSION_DAYS = 30;

export interface User { id: string; shopId: string; name: string; role: 'owner' | 'manager' | 'cashier' }

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString('base64')}.${(await derive(password, salt, 32)).toString('base64')}`;
}
async function matches(password: string, stored: string) {
  const [salt, hash] = stored.split('.').map(x => Buffer.from(x, 'base64'));
  return timingSafeEqual(await derive(password, salt, 32), hash);
}
const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

export async function startSession(q: Tx, userId: string, shopId: string) {
  const token = randomBytes(32).toString('base64url');
  await q('delete from sessions where expires_at < now()');
  await q(`insert into sessions (token_hash, shop_id, user_id, expires_at) values ($1,$2,$3, now() + make_interval(days => $4))`,
    [tokenHash(token), shopId, userId, SESSION_DAYS]);
  return token;
}

export interface SignUp { shop: string; type: ShopType; branch: string; name: string; login: string; password: string; vat: boolean }

export async function signUp(db: Db, s: SignUp) {
  const hash = await hashPassword(s.password);
  return db.admin(async q => {
    const login = s.login.trim().toLowerCase();
    if ((await q('select 1 from users where login = $1', [login])).length) throw new Problem('That email or username is already used. Sign in instead.', 409);
    const [shop] = await q('insert into shops (name, type, features, vat_bps) values ($1,$2,$3,$4) returning id',
      [s.shop, s.type, PRESETS[s.type].features, s.vat ? 1100 : 0]);
    await q('insert into branches (shop_id, name) values ($1,$2)', [shop.id, s.branch]);
    const [user] = await q(`insert into users (shop_id, name, login, pass_hash, role) values ($1,$2,$3,$4,'owner') returning id`, [shop.id, s.name, login, hash]);
    return { token: await startSession(q, user.id, shop.id), shopId: shop.id as string, userId: user.id as string };
  });
}

// Slows password guessing: after 8 misses a login waits 10 minutes.
const misses = new Map<string, { n: number; until: number }>();
const decoy = hashPassword(randomBytes(12).toString('hex'));

export async function signIn(db: Db, loginRaw: string, password: string) {
  const login = loginRaw.trim().toLowerCase();
  const m = misses.get(login);
  if (m && m.n >= 8 && m.until > Date.now()) throw new Problem('Too many attempts. Wait 10 minutes, then try again.', 429);
  const [u] = await db.admin(q => q('select id, shop_id, pass_hash from users where login = $1 and active', [login]));
  const ok = await matches(password, u?.pass_hash ?? (await decoy));
  if (!u || !ok) {
    if (misses.size > 10_000) misses.clear();
    misses.set(login, { n: (m && m.until > Date.now() ? m.n : 0) + 1, until: Date.now() + 600_000 });
    throw new Problem('That login and password do not match.', 401);
  }
  misses.delete(login);
  return db.admin(q => startSession(q, u.id, u.shop_id));
}

export async function userFor(db: Db, token: string | undefined): Promise<User | null> {
  if (!token) return null;
  const [u] = await db.admin(q => q(`select u.id, u.shop_id as "shopId", u.name, u.role from sessions s join users u on u.id = s.user_id
    where s.token_hash = $1 and s.expires_at > now() and u.active`, [tokenHash(token)]));
  return u ?? null;
}
export const endSession = (db: Db, token: string) => db.admin(q => q('delete from sessions where token_hash = $1', [tokenHash(token)]));
