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

// Slows password guessing: after 8 misses a login waits 10 minutes. Kept in the database, so it holds on every copy of the server.
const decoy = hashPassword(randomBytes(12).toString('hex'));

export async function signIn(db: Db, loginRaw: string, password: string) {
  const login = loginRaw.trim().toLowerCase();
  const { blocked, u } = await db.admin(async q => ({
    blocked: (await q('select 1 from login_misses where login = $1 and n >= 8 and until > now()', [login])).length > 0,
    u: (await q('select id, shop_id, pass_hash from users where login = $1 and active', [login]))[0],
  }));
  if (blocked) throw new Problem('Too many attempts. Wait 10 minutes, then try again.', 429);
  const ok = await matches(password, u?.pass_hash ?? (await decoy));
  if (!u || !ok) {
    await db.admin(async q => {
      await q('delete from login_misses where until < now()');
      await q(`insert into login_misses (login, n, until) values ($1, 1, now() + interval '10 minutes')
        on conflict (login) do update set n = login_misses.n + 1, until = excluded.until`, [login]);
    });
    throw new Problem('That login and password do not match.', 401);
  }
  return db.admin(async q => {
    await q('delete from login_misses where login = $1', [login]);
    return startSession(q, u.id, u.shop_id);
  });
}

/** Who this is, and the shop's change counter. */
export async function userFor(db: Db, token: string | undefined): Promise<{ user: User; version: number } | null> {
  if (!token) return null;
  const [u] = await db.admin(q => q(`select u.id, u.shop_id as "shopId", u.name, u.role, h.version from sessions s join users u on u.id = s.user_id join shops h on h.id = u.shop_id
    where s.token_hash = $1 and s.expires_at > now() and u.active`, [tokenHash(token)]));
  if (!u) return null;
  const { version, ...user } = u;
  return { user, version };
}
export const endSession = (db: Db, token: string) => db.admin(q => q('delete from sessions where token_hash = $1', [tokenHash(token)]));
