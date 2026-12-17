import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { Problem, touch, type Db, type Tx } from './db.ts';
import { changePassword, endSession, freeLogin, hashPassword, readLink, resetStaff, SESSION_DAYS, signIn, signUp, startSession, useLink, userFor, type User } from './auth.ts';
import { adminPassword, envisionRoutes, setAdminCookie, startAdminSession } from './envision.ts';
import { adjust, count, needBranch, receive, transfer } from './stock.ts';
import { pay, refund, shopRules } from './sales.ts';
import { importProducts, importInput, listProducts, productInput, saveProduct, archiveProduct } from './products.ts';
import { registerTill, syncInput, syncTill } from './till.ts';
import { dashboard } from './dashboard.ts';
import { FEATURES, SHOP_TYPES } from '../shared/presets.ts';
import { cents, currency, id, method, name, qty, serialList, text, time } from './fields.ts';

type Env = { Variables: { user: User; version: number; paused: boolean } };
const password = z.string().min(8, 'Use at least 8 characters.').max(200);
/** `code`: when set, only people who have it can make a shop or open a sample. For test versions on the open internet.
 *  `setup`: lets the first person at Envision make their account, see envision.ts. */
export interface AppOptions { secure?: boolean; code?: string; setup?: string; demo?: (type: string) => Promise<{ userId: string; shopId: string }> }

export function createApp(db: Db, opts: AppOptions = {}) {
  const app = new Hono<Env>();

  app.onError((err, c) => {
    if (err instanceof Problem) return c.json({ error: err.message }, err.status as 400);
    if (err instanceof z.ZodError) return c.json({ error: `Check this value: ${err.issues[0].path.join(' ') || 'form'}. ${err.issues[0].message}` }, 400);
    if (err instanceof SyntaxError) return c.json({ error: 'That request could not be read.' }, 400);
    const pg = err as { code?: string; constraint?: string };
    if (pg.code === '23505' && pg.constraint?.includes('barcode')) return c.json({ error: 'Another product already uses that barcode.' }, 409);
    if (pg.code === '23505') return c.json({ error: 'That already exists.' }, 409);
    console.error(err);
    return c.json({ error: 'Something went wrong on the server. Nothing was saved. Try again.' }, 500);
  });

  // Writes must come from our own pages, as JSON.
  app.use('/api/*', async (c, next) => {
    if (c.req.method !== 'GET') {
      const origin = c.req.header('origin');
      if (origin && URL.parse(origin)?.host !== c.req.header('host')) return c.json({ error: 'Blocked: this request came from another site.' }, 403);
      if (!c.req.header('content-type')?.startsWith('application/json')) return c.json({ error: 'Send JSON.' }, 415);
      if (Number(c.req.header('content-length') ?? 0) > 8_000_000) return c.json({ error: 'That is too large.' }, 413);
    }
    await next();
    c.header('cache-control', 'no-store');
  });

  const setSession = (c: Context, token: string) =>
    setCookie(c, 'session', token, { httpOnly: true, sameSite: 'Lax', secure: !!opts.secure, path: '/', maxAge: SESSION_DAYS * 86400 });

  const digest = (s: string) => createHash('sha256').update(s).digest('hex');
  const gate = opts.code ? digest(opts.code) : null;
  const isGate = (s: string | undefined) => !gate || (s?.length === gate.length && timingSafeEqual(Buffer.from(s), Buffer.from(gate)));
  app.get('/api/hello', c => c.json({ demo: !!opts.demo, locked: !isGate(getCookie(c, 'gate')) }));
  app.post('/api/enter', async c => {
    const { code } = z.object({ code: text(200) }).parse(await c.req.json());
    if (!isGate(digest(code))) throw new Problem('That code is not right. Check it and try again.', 403);
    setCookie(c, 'gate', digest(code), { httpOnly: true, sameSite: 'Lax', secure: !!opts.secure, path: '/', maxAge: 180 * 86400 });
    return c.json({ ok: true });
  });
  const gated = async (c: Context, next: () => Promise<void>) => (isGate(getCookie(c, 'gate')) ? next() : c.json({ error: 'Enter the access code first.' }, 401));

  envisionRoutes(app, db, { secure: !!opts.secure, setup: opts.setup });

  // A private link from Envision, to choose a password.
  app.post('/api/password/check', async c => {
    const { token } = z.object({ token: text(100) }).parse(await c.req.json());
    const l = await db.admin(q => readLink(q, token));
    return c.json({ name: l.name, login: l.login, shop: l.shop });
  });
  app.post('/api/password/set', async c => {
    const b = z.object({ token: text(100), password }).parse(await c.req.json());
    const { adminId } = await db.admin(q => readLink(q, b.token));
    if (adminId) adminPassword.parse(b.password);
    const l = await useLink(db, b.token, b.password);
    if (l.userId) setSession(c, await db.admin(q => startSession(q, l.userId!, l.shopId!)));
    else setAdminCookie(c, await db.admin(q => startAdminSession(q, l.adminId!)), !!opts.secure);
    return c.json({ to: l.userId ? '/' : '/envision' });
  });

  app.post('/api/signup', gated, async c => {
    const s = z.object({ shop: name, type: z.enum(SHOP_TYPES), branch: name, name, login: text().min(3), password, vat: z.boolean() }).parse(await c.req.json());
    setSession(c, await signUp(db, s));
    return c.json({ ok: true });
  });
  app.post('/api/login', async c => {
    const b = z.object({ login: text(), password: z.string().max(200) }).parse(await c.req.json());
    setSession(c, await signIn(db, b.login, b.password));
    return c.json({ ok: true });
  });
  app.post('/api/demo', gated, async c => {
    if (!opts.demo) throw new Problem('Sample shops are switched off here.', 404);
    const { type } = z.object({ type: z.enum(SHOP_TYPES) }).parse(await c.req.json());
    const who = await opts.demo(type);
    setSession(c, await db.admin(q => startSession(q, who.userId, who.shopId)));
    return c.json({ ok: true });
  });

  // Everything below needs a signed-in user.
  app.use('/api/*', async (c, next) => {
    const who = await userFor(db, getCookie(c, 'session'));
    if (!who) return c.json({ error: 'Sign in to continue.' }, 401);
    c.set('user', who.user); c.set('version', who.version); c.set('paused', who.paused);
    // A paused shop can still hand over what its tills already sold, so nothing is lost.
    if (who.paused && !['/api/me', '/api/changes', '/api/logout', '/api/till/sync'].includes(c.req.path)) return c.json({ error: 'This shop is paused. Contact Envision.' }, 402);
    await next();
  });
  const rank = { cashier: 0, manager: 1, owner: 2 };
  const need = (c: Context<Env>, role: User['role']) => {
    if (rank[c.var.user.role] < rank[role]) throw new Problem('Your account cannot do this. Ask the shop owner.', 403);
  };
  const inShop = <T>(c: Context<Env>, fn: (q: Tx, user: User) => Promise<T>) => {
    const read = c.req.method === 'GET';
    return db.shop(c.var.user.shopId, async q => { const out = await fn(q, c.var.user); if (!read) await touch(q); return out; }, read);
  };
  const param = (c: Context<Env>, key: string) => id.parse(c.req.param(key));

  app.post('/api/logout', async c => { await endSession(db, getCookie(c, 'session')!); deleteCookie(c, 'session', { path: '/' }); return c.json({ ok: true }); });
  app.get('/api/me', async c => c.json(await inShop(c, async (q, user) => {
    const [shop] = await q('select id, name, type, features, rate, lbp_step as "lbpStep", vat_bps as "vatBps", discount_alert_bps as "discountAlertBps" from shops');
    return { user, version: c.var.version, paused: c.var.paused, shop, branches: await q('select id, name from branches order by created_at, name') };
  })));

  // Open screens ask this every couple of seconds and reload when the number moves.
  app.get('/api/changes', c => c.json({ version: c.var.version }));

  app.get('/api/dashboard', async c => { need(c, 'manager'); return c.json(await inShop(c, dashboard)); });

  // Products
  app.get('/api/products', async c => c.json(await inShop(c, listProducts)));
  app.post('/api/products', async c => {
    need(c, 'manager');
    const p = productInput.parse(await c.req.json());
    const productId = await inShop(c, (q, u) => saveProduct(q, u, p));
    return c.json({ id: productId });
  });
  app.put('/api/products/:id', async c => {
    need(c, 'manager');
    const p = productInput.parse(await c.req.json());
    await inShop(c, (q, u) => saveProduct(q, u, p, param(c, 'id')));
    return c.json({ ok: true });
  });
  app.post('/api/products/:id/archive', async c => {
    need(c, 'manager');
    await inShop(c, q => archiveProduct(q, param(c, 'id')));
    return c.json({ ok: true });
  });
  app.post('/api/import', async c => {
    need(c, 'manager');
    const b = importInput.parse(await c.req.json());
    const out = await inShop(c, (q, u) => importProducts(q, u, b));
    return c.json(out);
  });

  // Stock
  const stockJob = <S extends z.ZodType>(path: string, schema: S, job: (q: Tx, user: User, body: z.infer<S>) => Promise<object>) =>
    app.post(path, async c => {
      need(c, 'manager');
      const body = schema.parse(await c.req.json());
      const out = await inShop(c, (q, u) => job(q, u, body));
      return c.json(out);
    });
  const stockLine = z.object({ variantId: id, qty, serials: serialList.optional() });
  stockJob('/api/stock/receive', z.object({ branchId: id, supplier: text().optional(), reference: text().optional(), extra: cents.default(0),
    lines: z.array(stockLine.extend({ cost: z.number().min(0).max(1e9) })).min(1).max(1000) }), (q, u, b) => receive(q, u.id, b));
  stockJob('/api/stock/transfer', z.object({ from: id, to: id, lines: z.array(stockLine).min(1).max(1000) }), (q, u, b) => transfer(q, u.id, b));
  stockJob('/api/stock/count', z.object({ branchId: id, lines: z.array(z.object({ variantId: id, counted: z.number().min(0).max(1_000_000).optional(), serials: serialList.optional(), at: time })).min(1).max(5000) }),
    (q, u, b) => count(q, u.id, b.branchId, b.lines));
  stockJob('/api/stock/adjust', z.object({ branchId: id, variantId: id, qty: z.number().min(-1_000_000).max(1_000_000).refine(n => n !== 0), note: name, serials: serialList.optional() }), (q, u, b) => adjust(q, u.id, b));

  app.get('/api/stock/:variant/history', async c => {
    need(c, 'manager');
    return c.json(await inShop(c, q => q(`select m.id, m.qty, m.kind, m.note, m.at, m.unit_cost as cost, b.name as branch, u.name as "user"
      from stock_moves m join branches b on b.id = m.branch_id left join users u on u.id = m.user_id where m.variant_id = $1 order by m.at desc, m.id desc limit 200`, [param(c, 'variant')])));
  });
  app.get('/api/serials', async c => c.json(await inShop(c, q => q(`select variant_id as "variantId", branch_id as "branchId", serial from serials where status = 'in_stock' order by serial`))));
  app.get('/api/suppliers', async c => { need(c, 'manager'); return c.json(await inShop(c, q => q('select id, name from suppliers order by name'))); });

  // Till
  app.post('/api/till/register', async c => {
    const b = z.object({ deviceId: id, branchId: id }).parse(await c.req.json());
    return c.json(await inShop(c, q => registerTill(q, b.deviceId, b.branchId)));
  });
  app.post('/api/till/sync', async c => {
    const b = syncInput.parse(await c.req.json());
    const results = await syncTill(db, c.var.user, b);
    return c.json({ results });
  });

  // Sales
  app.get('/api/sales', async c => {
    const f = z.object({ search: text(60).default(''), day: z.iso.date().optional(), branch: id.optional() }).parse(c.req.query());
    return c.json(await inShop(c, async (q, user) => {
      const { tz } = await shopRules(q);
      const rows = await q(`select s.id, s.receipt_no as receipt, s.total, s.discount, s.cogs, s.vat, s.sold_at as at, s.original_id as "originalId", b.name as branch, u.name as "user", c.name as customer,
          (select string_agg(l.name || case when abs(l.count) = 1 then '' else ' × ' || trim_scale(abs(l.count)) end, ', ' order by l.position) from sale_lines l where l.sale_id = s.id) as items
        from sales s join branches b on b.id = s.branch_id join users u on u.id = s.user_id left join customers c on c.id = s.customer_id
        where ($1::text = '' or s.receipt_no ilike $1 || '%' or c.name ilike '%' || $1 || '%' or exists (select 1 from sale_lines l where l.sale_id = s.id and (l.name ilike '%' || $1 || '%' or $1 = any(l.serials))))
          and ($2::date is null or (s.sold_at at time zone $4)::date = $2::date) and ($3::uuid is null or s.branch_id = $3::uuid)
        order by s.sold_at desc limit 200`, [f.search, f.day ?? null, f.branch ?? null, tz]);
      if (user.role === 'cashier') for (const r of rows) delete r.cogs;
      return rows;
    }));
  });
  app.get('/api/sales/:id', async c => c.json(await inShop(c, async (q, user) => {
    const sid = param(c, 'id');
    const [sale] = await q(`select s.id, s.receipt_no as receipt, s.gross, s.total, s.discount, s.vat, s.cogs, s.rate, s.sold_at as at, s.synced_at as "syncedAt", s.original_id as "originalId",
        s.customer_id as "customerId", b.name as branch, u.name as "user", c.name as customer
      from sales s join branches b on b.id = s.branch_id join users u on u.id = s.user_id left join customers c on c.id = s.customer_id where s.id = $1`, [sid]);
    if (!sale) throw new Problem('That receipt was not found.', 404);
    if (user.role === 'cashier') delete sale.cogs;
    const lines = await q(`select l.id, l.name, l.pack, l.count, l.unit_price as "unitPrice", l.discount, l.total, l.serials,
        coalesce(-(select sum(b.count) from sale_lines b where b.original_line_id = l.id), 0) as returned,
        coalesce((select array_agg(x) from sale_lines b, unnest(b.serials) x where b.original_line_id = l.id), '{}') as "returnedSerials"
      from sale_lines l where l.sale_id = $1 order by l.position`, [sid]);
    return { ...sale, lines, payments: await q('select method, currency, amount from payments where sale_id = $1 order by amount desc', [sid]) };
  })));
  app.post('/api/sales/:id/refund', async c => {
    const b = z.object({ lines: z.array(z.object({ lineId: id, count: qty, serials: serialList.optional() })).min(1), method, currency, shiftId: id.nullish(), restock: z.boolean() }).parse(await c.req.json());
    const out = await inShop(c, (q, u) => refund(q, u, param(c, 'id'), b));
    return c.json(out);
  });
  app.get('/api/shifts', async c => {
    need(c, 'manager');
    const cash = (cur: string) => `coalesce((select sum(amount) from payments p where p.shift_id = s.id and method = 'cash' and currency = '${cur}'), 0)`;
    return c.json(await inShop(c, q => q(`select s.id, s.opened_at as "openedAt", s.closed_at as "closedAt", b.name as branch, d.code as till, u.name as "user",
        s.open_usd as "openUsd", s.open_lbp as "openLbp", s.count_usd as "countUsd", s.count_lbp as "countLbp",
        coalesce(s.expected_usd, s.open_usd + ${cash('USD')}) as "expectedUsd", coalesce(s.expected_lbp, s.open_lbp + ${cash('LBP')}) as "expectedLbp",
        coalesce((select sum(cents) from payments p where p.shift_id = s.id and method = 'card'), 0) as card,
        coalesce((select json_agg(json_build_object('amount', amount, 'currency', currency, 'note', note)) from payments p where p.shift_id = s.id and kind = 'drawer'), '[]') as drawer
      from shifts s join branches b on b.id = s.branch_id join devices d on d.id = s.device_id join users u on u.id = s.user_id order by s.opened_at desc limit 60`)));
  });

  // Customers
  app.get('/api/customers', async c => c.json(await inShop(c, q => q(`select c.id, c.name, c.phone,
      coalesce((select sum(case when p.method = 'credit' then p.cents when p.kind = 'account' then -p.cents else 0 end) from payments p where p.customer_id = c.id), 0) as balance,
      (select max(sold_at) from sales s where s.customer_id = c.id) as "lastSale" from customers c order by c.name`))));
  app.post('/api/customers', async c => {
    const b = z.object({ name, phone: text(40).default(''), owes: cents.default(0) }).parse(await c.req.json());
    if (b.owes) need(c, 'manager');
    const out = await inShop(c, async (q, u) => {
      const [row] = await q('insert into customers (name, phone) values ($1,$2) returning id, name, phone', [b.name, b.phone]);
      if (b.owes) await pay(q, u, { kind: 'account', method: 'credit', currency: 'USD', amount: b.owes, customer: row.id, rate: 1, note: 'Opening balance' });
      return row;
    });
    return c.json(out);
  });
  app.get('/api/customers/:id', async c => { need(c, 'manager'); return c.json(await inShop(c, q => q(`select p.kind, p.method, p.currency, p.amount, p.cents, p.note, p.at, s.receipt_no as receipt, s.id as "saleId"
    from payments p left join sales s on s.id = p.sale_id where p.customer_id = $1 and (p.method = 'credit' or p.kind = 'account') order by p.at desc limit 200`, [param(c, 'id')]))); });
  app.post('/api/customers/:id/pay', async c => {
    need(c, 'manager');
    const b = z.object({ method: z.enum(['cash', 'card']), currency, amount: z.number().int().positive().max(1e14) }).parse(await c.req.json());
    await inShop(c, async (q, u) => {
      const customer = param(c, 'id');
      if (!(await q('select 1 from customers where id = $1', [customer])).length) throw new Problem('That customer was not found.', 404);
      await pay(q, u, { kind: 'account', ...b, customer, rate: (await shopRules(q)).rate, note: 'Received in the office' });
    });
    return c.json({ ok: true });
  });

  // Owner
  app.post('/api/alerts/seen', async c => {
    need(c, 'manager');
    const { ids } = z.object({ ids: z.array(z.number().int()).max(500) }).parse(await c.req.json());
    await inShop(c, q => q('update alerts set seen = true where id = any($1::bigint[])', [ids]));
    return c.json({ ok: true });
  });
  app.put('/api/settings', async c => {
    need(c, 'owner');
    const s = z.object({ name, rate: z.number().positive().max(1e9), lbpStep: z.number().int().min(1).max(1_000_000), vatBps: z.number().int().min(0).max(5000), discountAlertBps: z.number().int().min(0).max(10_000),
      features: z.object(Object.fromEntries(FEATURES.map(f => [f, z.boolean()]))) }).parse(await c.req.json());
    await inShop(c, (q, u) => q('update shops set name=$1, rate=$2, lbp_step=$3, vat_bps=$4, discount_alert_bps=$5, features=$6 where id=$7', [s.name, s.rate, s.lbpStep, s.vatBps, s.discountAlertBps, s.features, u.shopId]));
    return c.json({ ok: true });
  });
  app.post('/api/branches', async c => {
    need(c, 'owner');
    const b = z.object({ id: id.nullish(), name }).parse(await c.req.json());
    await inShop(c, q => (b.id ? q('update branches set name = $2 where id = $1', [b.id, b.name]) : q('insert into branches (name) values ($1)', [b.name])));
    return c.json({ ok: true });
  });
  app.get('/api/staff', async c => { need(c, 'owner'); return c.json(await inShop(c, q => q('select id, name, login, role, active from users order by active desc, name'))); });
  app.post('/api/staff', async c => {
    need(c, 'owner');
    const s = z.object({ name, login: text().min(3).transform(l => l.toLowerCase()), password, role: z.enum(['manager', 'cashier']) }).parse(await c.req.json());
    const hash = await hashPassword(s.password);
    await db.admin(q => freeLogin(q, s.login));
    await inShop(c, q => q('insert into users (name, login, pass_hash, role) values ($1,$2,$3,$4)', [s.name, s.login, hash, s.role]));
    return c.json({ ok: true });
  });
  app.post('/api/staff/:id/password', async c => {
    need(c, 'owner');
    await resetStaff(db, c.var.user, param(c, 'id'), z.object({ password }).parse(await c.req.json()).password);
    return c.json({ ok: true });
  });
  app.post('/api/password', async c => {
    const b = z.object({ current: z.string().max(200), password }).parse(await c.req.json());
    await changePassword(db, c.var.user, getCookie(c, 'session')!, b.current, b.password);
    return c.json({ ok: true });
  });
  app.post('/api/staff/:id/active', async c => {
    need(c, 'owner');
    const { active } = z.object({ active: z.boolean() }).parse(await c.req.json());
    const who = param(c, 'id');
    if (who === c.var.user.id) throw new Problem('You cannot switch off your own account.');
    await inShop(c, q => q('update users set active = $2 where id = $1', [who, active]));
    return c.json({ ok: true });
  });

  app.all('/api/*', c => c.json({ error: 'Not found.' }, 404));
  return app;
}
