// Envision's own side: the client shops, what they pay, and who at Envision can sign in.
// It has separate accounts and a separate cookie. It shows whether a shop is being used, never what it earns.
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { Problem, type Db, type Tx } from './db.ts';
import { checkGuess, hashPassword, lockedPassword, makeShop, newToken, passwordLink, tokenHash } from './auth.ts';
import { cents, id, name, text } from './fields.ts';
import { SHOP_TYPES } from '../shared/presets.ts';

interface Admin { id: string; name: string }
const DAYS = 14, COOKIE = 'envision', PATH = '/api/envision';
const login = text().min(3).transform(l => l.toLowerCase());
const day = z.iso.date();
export const adminPassword = z.string().min(12, 'Use at least 12 characters.').max(200);
const digest = (s: string) => createHash('sha256').update(s).digest();
const dollars = (c: number) => `$${(c / 100).toFixed(2)}`;

export async function startAdminSession(q: Tx, adminId: string) {
  const token = newToken();
  await q('delete from admin_sessions where expires_at < now()');
  await q('insert into admin_sessions (token_hash, admin_id, expires_at) values ($1,$2, now() + make_interval(days => $3))', [tokenHash(token), adminId, DAYS]);
  return token;
}
export const setAdminCookie = (c: Context, token: string, secure: boolean) =>
  setCookie(c, COOKIE, token, { httpOnly: true, sameSite: 'Strict', secure, path: PATH, maxAge: DAYS * 86400 });

/** `setup`: the code that lets the very first person at Envision make their account. It stops working once somebody has. */
export function envisionRoutes(app: Hono<any>, db: Db, opts: { secure: boolean; setup?: string }) {
  app.post(`${PATH}/setup`, async c => {
    const b = z.object({ code: text(200), name, login, password: adminPassword }).parse(await c.req.json());
    if (!opts.setup || !timingSafeEqual(digest(b.code), digest(opts.setup))) throw new Problem('This setup link is not right.', 403);
    const hash = await hashPassword(b.password);
    const token = await db.admin(async q => {
      await q(`select pg_advisory_xact_lock(hashtextextended('first-admin', 0))`);
      if ((await q('select 1 from admins limit 1')).length) throw new Problem('This page is already set up. Sign in instead.', 409);
      const [a] = await q('insert into admins (name, login, pass_hash) values ($1,$2,$3) returning id', [b.name, b.login, hash]);
      return startAdminSession(q, a.id);
    });
    setAdminCookie(c, token, opts.secure);
    return c.json({ ok: true });
  });

  app.post(`${PATH}/login`, async c => {
    const b = z.object({ login: text(), password: z.string().max(200) }).parse(await c.req.json());
    const who = b.login.toLowerCase();
    const [a] = await db.admin(q => q('select id, pass_hash from admins where login = $1 and active', [who]));
    await checkGuess(db, `envision:${who}`, b.password, a?.pass_hash);
    setAdminCookie(c, await db.admin(q => startAdminSession(q, a.id)), opts.secure);
    return c.json({ ok: true });
  });

  // Everything below needs somebody from Envision.
  const signedIn: MiddlewareHandler = async (c, next) => {
    const token = getCookie(c, COOKIE);
    const [who] = token ? await db.admin(q => q('select a.id, a.name from admin_sessions s join admins a on a.id = s.admin_id where s.token_hash = $1 and s.expires_at > now() and a.active', [tokenHash(token)])) : [];
    if (!who) return c.json({ error: 'Sign in to continue.' }, 401);
    c.set('admin', who);
    await next();
  };
  app.use(`${PATH}/*`, signedIn);
  const admin = (c: Context) => c.get('admin') as Admin;
  const param = (c: Context) => id.parse(c.req.param('id'));
  const log = (q: Tx, c: Context, what: string, shop?: string) => q('insert into admin_log (admin, shop_id, what) values ($1,$2,$3)', [admin(c).name, shop ?? null, what]);
  /** The client shop in the address. Samples do not count. Shops that signed up on their own get their record here. */
  const client = async (q: Tx, c: Context) => {
    const shop = param(c);
    if (!(await q('select 1 from shops where id = $1 and not sample', [shop])).length) throw new Problem('That shop does not exist.', 404);
    await q('insert into clients (shop_id) values ($1) on conflict do nothing', [shop]);
    return shop;
  };

  app.get(`${PATH}/me`, c => c.json(admin(c)));
  app.post(`${PATH}/logout`, async c => {
    await db.admin(q => q('delete from admin_sessions where token_hash = $1', [tokenHash(getCookie(c, COOKIE)!)]));
    deleteCookie(c, COOKIE, { path: PATH });
    return c.json({ ok: true });
  });

  app.get(`${PATH}/shops`, async c => c.json(await db.admin(q => q(`select s.id, s.name, s.type, s.created_at as "createdAt", coalesce(k.phone, '') as phone, coalesce(k.price, 3900) as price, k.paid_until::text as "paidUntil",
      coalesce(k.paused, false) as paused, (select u.name from users u where u.shop_id = s.id and u.role = 'owner' limit 1) as owner,
      (select max(sold_at) from sales x where x.shop_id = s.id) as "lastSale", exists (select 1 from client_payments p where p.shop_id = s.id) as "hasPaid"
    from shops s left join clients k on k.shop_id = s.id where not s.sample order by s.name`))));
  app.post(`${PATH}/shops`, async c => {
    const b = z.object({ shop: name, type: z.enum(SHOP_TYPES), branch: name, name, login, vat: z.boolean(), phone: text(40).default(''), price: cents, paidUntil: day }).parse(await c.req.json());
    const locked = await lockedPassword();
    return c.json(await db.admin(async q => {
      const made = await makeShop(q, b, locked);
      await q('insert into clients (shop_id, phone, price, paid_until) values ($1,$2,$3,$4)', [made.shopId, b.phone, b.price, b.paidUntil]);
      await log(q, c, `Created the shop, free until ${b.paidUntil}`, made.shopId);
      return { id: made.shopId, link: await passwordLink(q, { user: made.userId }) };
    }));
  });
  app.get(`${PATH}/shops/:id`, async c => c.json(await db.admin(async q => {
    const shop = await client(q, c);
    const [s] = await q(`select s.id, s.name, s.type, s.created_at as "createdAt", k.phone, k.price, k.paid_until::text as "paidUntil", k.paused, k.note,
      (select count(*) from products p where p.shop_id = s.id)::int as products, (select count(*) from branches b where b.shop_id = s.id)::int as branches,
      (select count(*) from sales x where x.shop_id = s.id and x.sold_at > now() - interval '7 days')::int as week
      from shops s join clients k on k.shop_id = s.id where s.id = $1`, [shop]);
    return { ...s,
      owners: await q(`select id, name, login from users where shop_id = $1 and role = 'owner' and active order by name`, [shop]),
      payments: await q(`select id, amount, paid_on::text as "paidOn", covers_until::text as until, admin from client_payments where shop_id = $1 order by paid_on desc, at desc`, [shop]),
      log: await q('select id, admin, what, at from admin_log where shop_id = $1 order by id desc limit 50', [shop]) };
  })));
  app.put(`${PATH}/shops/:id`, async c => {
    const b = z.object({ phone: text(40), price: cents, paidUntil: day.nullable(), note: text(2000) }).parse(await c.req.json());
    await db.admin(async q => {
      const shop = await client(q, c);
      const [old] = await q('select price, paid_until::text as until from clients where shop_id = $1 for update', [shop]);
      await q('update clients set phone = $2, price = $3, paid_until = $4, note = $5 where shop_id = $1', [shop, b.phone, b.price, b.paidUntil, b.note]);
      if (old.price !== b.price) await log(q, c, `Changed the price from ${dollars(old.price)} to ${dollars(b.price)} a month`, shop);
      if (old.until !== b.paidUntil) await log(q, c, b.paidUntil ? `Changed the paid-until date to ${b.paidUntil}` : 'Removed the paid-until date', shop);
    });
    return c.json({ ok: true });
  });
  app.post(`${PATH}/shops/:id/payments`, async c => {
    const b = z.object({ amount: cents.min(1), paidOn: day, until: day }).parse(await c.req.json());
    await db.admin(async q => {
      const shop = await client(q, c);
      await q('insert into client_payments (shop_id, amount, paid_on, covers_until, admin) values ($1,$2,$3,$4,$5)', [shop, b.amount, b.paidOn, b.until, admin(c).name]);
      await q('update clients set paid_until = $2 where shop_id = $1', [shop, b.until]);
      await log(q, c, `Recorded ${dollars(b.amount)}, paid until ${b.until}`, shop);
    });
    return c.json({ ok: true });
  });
  app.post(`${PATH}/payments/:id/remove`, async c => {
    await db.admin(async q => {
      const [p] = await q('delete from client_payments where id = $1 returning shop_id, amount, paid_on::text as day', [param(c)]);
      if (!p) throw new Problem('That payment does not exist.', 404);
      await log(q, c, `Removed the ${dollars(p.amount)} payment of ${p.day}`, p.shop_id);
    });
    return c.json({ ok: true });
  });
  app.post(`${PATH}/shops/:id/pause`, async c => {
    const { paused } = z.object({ paused: z.boolean() }).parse(await c.req.json());
    await db.admin(async q => {
      const shop = await client(q, c);
      await q('update clients set paused = $2 where shop_id = $1', [shop, paused]);
      await q('update shops set version = version + 1 where id = $1', [shop]); // open screens notice within seconds
      await log(q, c, paused ? 'Paused the shop' : 'Switched the shop back on', shop);
    });
    return c.json({ ok: true });
  });
  // Owners reset the passwords of their own staff. Envision only helps the owner.
  app.post(`${PATH}/owners/:id/link`, async c => c.json(await db.admin(async q => {
    const [u] = await q(`select u.id, u.name, u.shop_id from users u join shops s on s.id = u.shop_id where u.id = $1 and u.role = 'owner' and u.active and not s.sample`, [param(c)]);
    if (!u) throw new Problem('That person does not exist.', 404);
    await log(q, c, `Made a password link for ${u.name}`, u.shop_id);
    return { link: await passwordLink(q, { user: u.id }) };
  })));

  app.get(`${PATH}/team`, async c => c.json(await db.admin(q => q('select id, name, login, active from admins order by active desc, name'))));
  app.post(`${PATH}/team`, async c => {
    const b = z.object({ name, login }).parse(await c.req.json());
    const locked = await lockedPassword();
    return c.json(await db.admin(async q => {
      if ((await q('select 1 from admins where login = $1', [b.login])).length) throw new Problem('That username is already used. Choose another.', 409);
      const [a] = await q('insert into admins (name, login, pass_hash) values ($1,$2,$3) returning id', [b.name, b.login, locked]);
      await log(q, c, `Added ${b.name} to the team`);
      return { link: await passwordLink(q, { admin: a.id }) };
    }));
  });
  app.post(`${PATH}/team/:id/link`, async c => c.json(await db.admin(async q => {
    const [a] = await q('select id, name from admins where id = $1 and active', [param(c)]);
    if (!a) throw new Problem('That person does not exist.', 404);
    await log(q, c, `Made a password link for ${a.name}`);
    return { link: await passwordLink(q, { admin: a.id }) };
  })));
  app.post(`${PATH}/team/:id/active`, async c => {
    const { active } = z.object({ active: z.boolean() }).parse(await c.req.json()), who = param(c);
    if (who === admin(c).id) throw new Problem('You cannot switch off your own account.');
    await db.admin(async q => {
      const [a] = await q('update admins set active = $2 where id = $1 returning name', [who, active]);
      if (!a) throw new Problem('That person does not exist.', 404);
      await q('delete from admin_sessions where admin_id = $1', [who]);
      await q('delete from password_links where admin_id = $1', [who]);
      await log(q, c, `${active ? 'Switched on' : 'Switched off'} ${a.name}`);
    });
    return c.json({ ok: true });
  });
}
