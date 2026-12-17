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
export const newToken = () => randomBytes(32).toString('base64url');
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
/** A password nobody knows, for an account whose owner has yet to choose one. */
export const lockedPassword = () => hashPassword(newToken());

export async function startSession(q: Tx, userId: string, shopId: string) {
  const token = newToken();
  await q('delete from sessions where expires_at < now()');
  await q(`insert into sessions (token_hash, shop_id, user_id, expires_at) values ($1,$2,$3, now() + make_interval(days => $4))`,
    [tokenHash(token), shopId, userId, SESSION_DAYS]);
  return token;
}

// New shops ------------------------------------------------------------------------------------------------------------
export interface NewShop { shop: string; type: ShopType; branch: string; name: string; login: string; vat: boolean }

/** Stops here when somebody already has this login. Names ending in @demo belong to the sample shops. */
export async function freeLogin(q: Tx, login: string, message = 'That username is already used. Choose another.') {
  if (/@demo\b/.test(login) || (await q('select 1 from users where login = $1', [login])).length) throw new Problem(message, 409);
}
export async function makeShop(q: Tx, s: NewShop, passHash: string) {
  const login = s.login.trim().toLowerCase();
  await freeLogin(q, login, 'That email or username is already used. Sign in instead.');
  const [shop] = await q('insert into shops (name, type, features, vat_bps) values ($1,$2,$3,$4) returning id',
    [s.shop, s.type, PRESETS[s.type].features, s.vat ? 1100 : 0]);
  await q('insert into branches (shop_id, name) values ($1,$2)', [shop.id, s.branch]);
  const [user] = await q(`insert into users (shop_id, name, login, pass_hash, role) values ($1,$2,$3,$4,'owner') returning id`, [shop.id, s.name, login, passHash]);
  return { shopId: shop.id as string, userId: user.id as string };
}
export async function signUp(db: Db, s: NewShop & { password: string }) {
  const hash = await hashPassword(s.password);
  return db.admin(async q => { const made = await makeShop(q, s, hash); return startSession(q, made.userId, made.shopId); });
}

// Signing in -----------------------------------------------------------------------------------------------------------
// Slows password guessing: after 8 misses a login waits 10 minutes. Kept in the database, so it holds on every copy of the server.
const decoy = hashPassword(randomBytes(12).toString('hex'));

/** Checks a typed password. `key` is what misses are counted against. Leave `stored` out when there is no such account. */
export async function checkGuess(db: Db, key: string, password: string, stored: string | undefined) {
  const blocked = (await db.admin(q => q('select 1 from login_misses where login = $1 and n >= 8 and until > now()', [key]))).length > 0;
  if (blocked) throw new Problem('Too many attempts. Wait 10 minutes, then try again.', 429);
  const ok = await matches(password, stored ?? (await decoy));
  if (stored && ok) { await db.admin(q => q('delete from login_misses where login = $1', [key])); return; }
  await db.admin(async q => {
    await q('delete from login_misses where until < now()');
    await q(`insert into login_misses (login, n, until) values ($1, 1, now() + interval '10 minutes')
      on conflict (login) do update set n = login_misses.n + 1, until = excluded.until`, [key]);
  });
  throw new Problem('That login and password do not match.', 401);
}

export async function signIn(db: Db, loginRaw: string, password: string) {
  const login = loginRaw.trim().toLowerCase();
  const [u] = await db.admin(q => q('select id, shop_id, pass_hash from users where login = $1 and active', [login]));
  await checkGuess(db, login, password, u?.pass_hash);
  return db.admin(q => startSession(q, u.id, u.shop_id));
}

/** Who this is, the shop's change counter, and whether Envision paused the shop. */
export async function userFor(db: Db, token: string | undefined): Promise<{ user: User; version: number; paused: boolean } | null> {
  if (!token) return null;
  const [u] = await db.admin(q => q(`select u.id, u.shop_id as "shopId", u.name, u.role, h.version, coalesce(k.paused, false) as paused
    from sessions s join users u on u.id = s.user_id join shops h on h.id = u.shop_id left join clients k on k.shop_id = h.id
    where s.token_hash = $1 and s.expires_at > now() and u.active`, [tokenHash(token)]));
  if (!u) return null;
  const { version, paused, ...user } = u;
  return { user, version, paused };
}
export const endSession = (db: Db, token: string) => db.admin(q => q('delete from sessions where token_hash = $1', [tokenHash(token)]));

// Choosing a password --------------------------------------------------------------------------------------------------
/** Somebody changes their own password. They stay signed in here, and are signed out everywhere else. */
export async function changePassword(db: Db, user: User, token: string, current: string, password: string) {
  const [u] = await db.admin(q => q('select login, pass_hash from users where id = $1', [user.id]));
  try { await checkGuess(db, u.login, current, u.pass_hash); } catch (err) {
    throw err instanceof Problem && err.status === 401 ? new Problem('Your current password is not right.', 403) : err;
  }
  const hash = await hashPassword(password);
  await db.admin(async q => {
    await q('update users set pass_hash = $2 where id = $1', [user.id, hash]);
    await q('delete from sessions where user_id = $1 and token_hash <> $2', [user.id, tokenHash(token)]);
    await q('delete from password_links where user_id = $1', [user.id]);
  });
}

/** An owner gives one of their staff a new password. */
export async function resetStaff(db: Db, owner: User, staffId: string, password: string) {
  const hash = await hashPassword(password);
  await db.admin(async q => {
    const [u] = await q(`update users set pass_hash = $3 where id = $1 and shop_id = $2 and role <> 'owner' returning login`, [staffId, owner.shopId, hash]);
    if (!u) throw new Problem('That person does not exist.', 404);
    await q('delete from sessions where user_id = $1', [staffId]);
    await q('delete from login_misses where login = $1', [u.login]);
  });
}

type Whose = { user: string } | { admin: string };
/** A private link that lets one person choose their password, once, within three days. A newer link replaces the older one. */
export async function passwordLink(q: Tx, who: Whose) {
  const token = newToken(), user = 'user' in who ? who.user : null, admin = 'admin' in who ? who.admin : null;
  await q('delete from password_links where user_id = $1 or admin_id = $2 or expires_at < now()', [user, admin]);
  await q(`insert into password_links (token_hash, user_id, admin_id, expires_at) values ($1,$2,$3, now() + interval '3 days')`, [tokenHash(token), user, admin]);
  return token;
}
interface LinkFor { userId: string | null; adminId: string | null; name: string; login: string; shop: string | null; shopId: string | null }
const gone = () => new Problem('This link has expired or was already used. Ask for a new one.', 410);
export async function readLink(q: Tx, token: string): Promise<LinkFor> {
  const [l] = await q<LinkFor>(`select l.user_id as "userId", l.admin_id as "adminId", coalesce(u.name, a.name) as name, coalesce(u.login, a.login) as login, s.name as shop, s.id as "shopId"
    from password_links l left join users u on u.id = l.user_id left join shops s on s.id = u.shop_id left join admins a on a.id = l.admin_id
    where l.token_hash = $1 and l.expires_at > now() and coalesce(u.active, a.active)`, [tokenHash(token)]);
  if (!l) throw gone();
  return l;
}
/** Uses the link up, and signs the person out everywhere. */
export async function useLink(db: Db, token: string, password: string) {
  const hash = await hashPassword(password);
  return db.admin(async q => {
    const l = await readLink(q, token);
    if (!(await q('delete from password_links where token_hash = $1 returning 1', [tokenHash(token)])).length) throw gone(); // two at once: only one counts
    if (l.userId) {
      await q('update users set pass_hash = $2 where id = $1', [l.userId, hash]);
      await q('delete from sessions where user_id = $1', [l.userId]);
    } else {
      await q('update admins set pass_hash = $2 where id = $1', [l.adminId, hash]);
      await q('delete from admin_sessions where admin_id = $1', [l.adminId]);
    }
    await q('delete from login_misses where login = $1', [l.userId ? l.login : `envision:${l.login}`]);
    return l;
  });
}
