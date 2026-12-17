import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createApp } from '../server/app.ts';
import { openDb, openPostgres, withSsl, type Db } from '../server/db.ts';
import { openDemo } from '../server/demo.ts';
import { centsToLbp, lineGross, priceSale, spread, tolerance } from '../shared/money.ts';

let db: Db, app: ReturnType<typeof createApp>;
// Set TEST_DATABASE_URL to an empty database to run everything against a real Postgres server.
before(async () => { db = process.env.TEST_DATABASE_URL ? await openPostgres(process.env.TEST_DATABASE_URL) : await openDb(); app = createApp(db); });
after(() => db.close());

type Call = (method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }>;
const client = (cookie = ''): Call => async (method, path, body) => {
  const res = await app.request(path, { method, headers: { 'content-type': 'application/json', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const login = async (path: string, body: object) => {
  const res = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(res.status, 200, await res.clone().text());
  return client(res.headers.get('set-cookie')!.split(';')[0]);
};
const ok = async (p: Promise<{ status: number; body: any }>) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };

let n = 0;
async function shop(vat = false) {
  const call = await login('/api/signup', { shop: `Test ${++n}`, type: 'other', branch: 'Main', name: 'Owner', login: `owner${n}@test`, password: 'test-password', vat });
  const me = await ok(call('GET', '/api/me'));
  const branch = me.branches[0].id as string, device = randomUUID(), shift = randomUUID();
  const { code } = await ok(call('POST', '/api/till/register', { deviceId: device, branchId: branch }));
  let receipt = 0;
  const send = (...events: { id?: string; type: string; payload: unknown }[]) => ok(call('POST', '/api/till/sync', { deviceId: device, events: events.map(e => ({ id: randomUUID(), ...e })) }));
  const product = async (p: object = {}, v: object = {}) => {
    const { id } = await ok(call('POST', '/api/products', { name: `Item ${randomUUID()}`, branchId: branch, ...p, variants: [{ label: '', price: 1000, openQty: 10, openCost: 400, ...v }] }));
    return (await ok(call('GET', '/api/products'))).find((x: any) => x.id === id).variants[0];
  };
  const find = async (variantId: string) => (await ok(call('GET', '/api/products'))).flatMap((p: any) => p.variants).find((v: any) => v.id === variantId);
  const sale = (lines: object[], payments: object[], more: object = {}) => ({
    id: randomUUID(), receiptNo: `${code}-${++receipt}`, shiftId: shift, customerId: null, soldAt: new Date().toISOString(), rate: 89500, discount: 0,
    lines: lines.map(l => ({ count: 1, unitPrice: 1000, discount: 0, serials: [], ...l })), payments, ...more });
  await send({ type: 'open', payload: { id: shift, usd: 5000, lbp: 1_000_000, at: new Date().toISOString() } });
  return { call, branch, device, shift, send, product, find, sale };
}
const usd = (amount: number) => ({ method: 'cash', currency: 'USD', amount });
const alerts = async (call: Call) => (await ok(call('GET', '/api/dashboard'))).alerts;

test('money: totals, discounts and VAT always add up to the cent', () => {
  assert.equal(lineGross(1005, 1.005), 1010);
  assert.deepEqual(spread(100, [1, 1, 1]), [34, 33, 33]);
  for (let i = 0; i < 500; i++) {
    const lines = Array.from({ length: 1 + (i % 7) }, (_, k) => ({ unitPrice: (i * 37 + k * 911) % 5000, count: ((i * 13 + k) % 2500 + 1) / 1000, discount: (i * k) % 90, vatExempt: k % 3 === 0 }));
    const p = priceSale(lines, (i * 29) % 4000, 1100);
    assert.equal(p.gross - p.discount, p.total);
    assert.equal(p.lines.reduce((a, l) => a + l.total, 0), p.total);
    assert.ok(p.lines.every(l => l.total >= 0 && Number.isInteger(l.total) && l.vat <= l.total));
  }
  assert.equal(priceSale([{ unitPrice: 1110, count: 1, discount: 0, vatExempt: false }], 0, 1100).vat, 110);
  const lira = centsToLbp(1234, 89500, 5000);
  assert.equal(lira % 5000, 0);
  assert.ok(Math.abs((lira * 100) / 89500 - 1234) <= tolerance([{ method: 'cash', currency: 'LBP', amount: lira }], 89500, 5000));
});

test('a sale takes stock down at once and shows on the dashboard with its real profit', async () => {
  const s = await shop(true), v = await s.product();
  await s.send({ type: 'sale', payload: s.sale([{ variantId: v.id, count: 3 }], [usd(3000)]) });
  assert.equal((await s.find(v.id)).stock[s.branch], 7);
  const d = await ok(s.call('GET', '/api/dashboard'));
  assert.equal(d.sales, 3000);
  assert.equal(d.profit, 3000 - 297 - 1200); // minus 11% VAT inside the price, minus cost
  assert.deepEqual(d.alerts, []);
  assert.equal(d.roll.length, 1);
});

test('an offline till can send the same sale twice and it counts once', async () => {
  const s = await shop(), v = await s.product();
  const event = { id: randomUUID(), type: 'sale', payload: s.sale([{ variantId: v.id }], [usd(1000)], { soldAt: new Date(Date.now() - 3 * 3600_000).toISOString() }) };
  await s.send(event);
  assert.equal((await s.send(event)).results[0].ok, true);
  assert.equal((await s.find(v.id)).stock[s.branch], 9);
  assert.equal((await ok(s.call('GET', '/api/sales'))).length, 1);
});

test('a sale that cannot be recorded is kept and reported, and the ones after it still go through', async () => {
  const s = await shop(), v = await s.product();
  const { results } = await s.send({ type: 'sale', payload: s.sale([{ variantId: randomUUID() }], [usd(1000)]) }, { type: 'sale', payload: { broken: true } }, { type: 'sale', payload: s.sale([{ variantId: v.id }], [usd(1000)]) });
  assert.deepEqual(results.map((r: any) => r.ok), [false, false, true]);
  assert.equal((await alerts(s.call)).filter((a: any) => a.kind === 'till_problem').length, 2);
  assert.equal((await s.find(v.id)).stock[s.branch], 9);
});

test('selling the last item twice is recorded and flagged, not refused', async () => {
  const s = await shop(), v = await s.product({}, { openQty: 1 });
  await s.send({ type: 'sale', payload: s.sale([{ variantId: v.id }], [usd(1000)]) }, { type: 'sale', payload: s.sale([{ variantId: v.id }], [usd(1000)]) });
  assert.equal((await s.find(v.id)).stock[s.branch], -1);
  assert.deepEqual((await alerts(s.call)).map((a: any) => a.kind), ['below_zero']);
});

test('big discounts, quietly lowered prices, short payments and below-cost sales reach the owner', async () => {
  const s = await shop(), v = await s.product();
  await s.send({ type: 'sale', payload: s.sale([{ variantId: v.id }], [usd(700)], { discount: 300 }) });
  await s.send({ type: 'sale', payload: s.sale([{ variantId: v.id, unitPrice: 600 }], [usd(600)]) });
  assert.deepEqual((await alerts(s.call)).map((a: any) => [a.kind, a.data.percent]), [['discount', 40], ['discount', 30]]);
  await s.send({ type: 'sale', payload: s.sale([{ variantId: v.id }], [usd(900)]) });
  await s.send({ type: 'sale', payload: s.sale([{ variantId: v.id, unitPrice: 300 }], [usd(300)]) });
  const kinds = (await alerts(s.call)).map((a: any) => a.kind);
  assert.ok(kinds.includes('payment_gap') && kinds.includes('below_cost'));
});

test('paying in lira, with change in lira, balances', async () => {
  const s = await shop(), v = await s.product({}, { price: 1234 });
  const due = centsToLbp(1234, 89500, 5000);
  await s.send({ type: 'sale', payload: s.sale([{ variantId: v.id, unitPrice: 1234 }], [{ method: 'cash', currency: 'LBP', amount: 2_000_000 }, { method: 'cash', currency: 'LBP', amount: due - 2_000_000 }]) });
  assert.deepEqual(await alerts(s.call), []);
  const [shift] = await ok(s.call('GET', '/api/shifts'));
  assert.deepEqual([shift.expectedUsd, shift.expectedLbp], [5000, 1_000_000 + due]);
});

test('cost of stock is the real average, with shipping shared over the delivery', async () => {
  const s = await shop(), a = await s.product({}, { openQty: 10, openCost: 400 }), b = await s.product({}, { openQty: 0, openCost: 0 });
  await ok(s.call('POST', '/api/stock/receive', { branchId: s.branch, supplier: 'Acme', extra: 600, lines: [{ variantId: a.id, qty: 10, cost: 500 }, { variantId: b.id, qty: 10, cost: 100 }] }));
  assert.equal((await s.find(a.id)).cost, (4000 + 5000 + 500) / 20);
  assert.equal((await s.find(b.id)).cost, 110);
});

test('boxes and loose pieces come out of the same stock', async () => {
  const s = await shop();
  await s.product({}, { openQty: 100, packs: [{ name: 'Case of 24', qty: 24, price: 20000, barcode: 'CASE' }] });
  const v = (await ok(s.call('GET', '/api/products')))[0].variants[0];
  await s.send({ type: 'sale', payload: s.sale([{ variantId: v.id, packId: v.packs[0].id, count: 2, unitPrice: 20000 }, { variantId: v.id, count: 3 }], [usd(43000)]) });
  assert.equal((await s.find(v.id)).stock[s.branch], 49);
  assert.deepEqual(await alerts(s.call), []);
});

test('returns in parts never give back more than was paid, and cannot be repeated', async () => {
  const s = await shop(), v = await s.product();
  const sale = s.sale([{ variantId: v.id, count: 3 }], [usd(2999)], { discount: 1 });
  await s.send({ type: 'sale', payload: sale });
  const { lines } = await ok(s.call('GET', `/api/sales/${sale.id}`));
  const back = (count: number) => s.call('POST', `/api/sales/${sale.id}/refund`, { lines: [{ lineId: lines[0].id, count }], method: 'cash', currency: 'USD', restock: true });
  let total = 0;
  for (let i = 0; i < 3; i++) total += (await ok(back(1))).total;
  assert.equal(total, 2999);
  assert.equal((await back(1)).status, 400);
  assert.equal((await s.find(v.id)).stock[s.branch], 10);
  const d = await ok(s.call('GET', '/api/dashboard'));
  assert.deepEqual([d.sales, d.profit], [0, 0]);
  assert.equal((await ok(s.call('GET', '/api/shifts')))[0].expectedUsd, 5000);
});

test('serial numbers follow the unit from delivery to sale to return', async () => {
  const s = await shop(), v = await s.product({ serials: true }, { openQty: 2, openSerials: ['A1', 'A2'] });
  const sale = s.sale([{ variantId: v.id, serials: ['A1'] }], [usd(1000)]);
  await s.send({ type: 'sale', payload: sale });
  assert.deepEqual((await ok(s.call('GET', '/api/serials'))).map((x: any) => x.serial), ['A2']);
  await s.send({ type: 'sale', payload: s.sale([{ variantId: v.id, serials: ['A1'] }], [usd(1000)]) });
  assert.ok((await alerts(s.call)).some((a: any) => a.kind === 'serial_conflict'));
  const short = await s.call('POST', '/api/stock/receive', { branchId: s.branch, lines: [{ variantId: v.id, qty: 2, cost: 1, serials: ['B1'] }] });
  assert.equal(short.status, 400);
});

test('a stock count ignores sales made after the shelf was counted, and reports what is missing', async () => {
  const s = await shop(), v = await s.product();
  const at = new Date().toISOString();
  await new Promise(r => setTimeout(r, 15));
  await s.send({ type: 'sale', payload: s.sale([{ variantId: v.id, count: 2 }], [usd(2000)]) });
  const r = await ok(s.call('POST', '/api/stock/count', { branchId: s.branch, lines: [{ variantId: v.id, counted: 9, at }] }));
  assert.deepEqual([r.lines[0].expected, r.lines[0].diff, r.value], [10, -1, -400]);
  assert.equal((await s.find(v.id)).stock[s.branch], 7);
  assert.ok((await alerts(s.call)).some((a: any) => a.kind === 'count_short'));
});

test('transfers move stock between branches and refuse more than there is', async () => {
  const s = await shop(), v = await s.product();
  await ok(s.call('POST', '/api/branches', { name: 'Second' }));
  const to = (await ok(s.call('GET', '/api/me'))).branches.find((b: any) => b.name === 'Second').id;
  await ok(s.call('POST', '/api/stock/transfer', { from: s.branch, to, lines: [{ variantId: v.id, qty: 4 }] }));
  assert.equal((await s.call('POST', '/api/stock/transfer', { from: s.branch, to, lines: [{ variantId: v.id, qty: 7 }] })).status, 400);
  const { stock } = await s.find(v.id);
  assert.deepEqual([stock[s.branch], stock[to]], [6, 4]);
});

test('closing the drawer compares counted cash with what should be there', async () => {
  const s = await shop(), v = await s.product();
  await s.send({ type: 'sale', payload: s.sale([{ variantId: v.id }], [usd(2000), usd(-1000)]) }, { type: 'drawer', payload: { shiftId: s.shift, currency: 'USD', amount: -500, note: 'Cleaning', at: new Date().toISOString() } },
    { type: 'close', payload: { id: s.shift, usd: 4500, lbp: 1_000_000, at: new Date().toISOString() } });
  const [gap] = (await alerts(s.call)).filter((a: any) => a.kind === 'cash_gap');
  assert.equal(gap.data.gap, -1000);
});

test('customer accounts: sold on account, paid back later', async () => {
  const s = await shop(), v = await s.product();
  const c = await ok(s.call('POST', '/api/customers', { name: 'Rana', owes: 500 }));
  await s.send({ type: 'sale', payload: s.sale([{ variantId: v.id }], [{ method: 'credit', currency: 'USD', amount: 1000 }], { customerId: c.id }) });
  await s.send({ type: 'account', payload: { shiftId: s.shift, customerId: c.id, method: 'cash', currency: 'USD', amount: 700, at: new Date().toISOString() } });
  assert.equal((await ok(s.call('GET', '/api/customers')))[0].balance, 800);
  assert.equal((await ok(s.call('GET', '/api/shifts')))[0].expectedUsd, 5700);
});

test('one shop can never see or change another shop', async () => {
  const a = await shop(), b = await shop(), v = await a.product();
  const sale = a.sale([{ variantId: v.id }], [usd(1000)]);
  await a.send({ type: 'sale', payload: sale });
  assert.deepEqual(await ok(b.call('GET', '/api/products')), []);
  assert.equal((await b.call('GET', `/api/sales/${sale.id}`)).status, 404);
  assert.equal((await b.call('POST', '/api/stock/adjust', { branchId: b.branch, variantId: v.id, qty: 5, note: 'x' })).status, 404);
  assert.equal((await b.call('POST', '/api/stock/receive', { branchId: a.branch, lines: [{ variantId: v.id, qty: 5, cost: 1 }] })).status, 404);
  assert.equal((await b.send({ type: 'sale', payload: b.sale([{ variantId: v.id }], [usd(1000)]) })).results[0].ok, false);
  assert.equal((await a.find(v.id)).stock[a.branch], 9);
});

test('history cannot be edited or deleted, even by the app itself', async () => {
  const s = await shop(), v = await s.product();
  await s.send({ type: 'sale', payload: s.sale([{ variantId: v.id }], [usd(1000)]) });
  const { shop: { id } } = await ok(s.call('GET', '/api/me'));
  for (const sql of ['update sales set total = 0', 'delete from sales', 'delete from stock_moves', 'update payments set amount = 0', 'delete from alerts'])
    await assert.rejects(db.shop(id, q => q(sql)), /permission denied/);
});

test('cashiers can sell but cannot see costs, profit or settings', async () => {
  const s = await shop(); await s.product();
  await ok(s.call('POST', '/api/staff', { name: 'Maya', login: `maya${n}`, password: 'test-password', role: 'cashier' }));
  const maya = await login('/api/login', { login: `maya${n}`, password: 'test-password' });
  assert.equal((await ok(maya('GET', '/api/products')))[0].variants[0].cost, undefined);
  for (const [m, p] of [['GET', '/api/dashboard'], ['GET', '/api/staff'], ['PUT', '/api/settings'], ['POST', '/api/stock/adjust'], ['GET', '/api/shifts']]) assert.equal((await maya(m, p, m === 'GET' ? undefined : {})).status, 403, p);
  const { body } = await s.call('GET', '/api/staff');
  await ok(s.call('POST', `/api/staff/${body.find((u: any) => u.name === 'Maya').id}/active`, { active: false }));
  assert.equal((await maya('GET', '/api/me')).status, 401);
});

test('signing in: wrong passwords are slowed down, and other websites cannot post', async () => {
  const call = client();
  for (let i = 0; i < 8; i++) assert.equal((await call('POST', '/api/login', { login: 'nobody', password: 'x' })).status, 401);
  assert.equal((await call('POST', '/api/login', { login: 'nobody', password: 'x' })).status, 429);
  assert.equal((await call('GET', '/api/products')).status, 401);
  const res = await app.request('/api/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example', host: 'localhost' }, body: '{}' });
  assert.equal(res.status, 403);
});

test('barcodes stay unique, and two sizes can swap theirs', async () => {
  const s = await shop();
  const { id } = await ok(s.call('POST', '/api/products', { name: 'Shirt', branchId: s.branch, options: ['Size'], variants: [{ label: 'S', price: 1, barcode: '1' }, { label: 'M', price: 1, barcode: '2' }] }));
  assert.equal((await s.call('POST', '/api/products', { name: 'Other', variants: [{ label: '', price: 1, barcode: '2' }] })).status, 409);
  const [p] = await ok(s.call('GET', '/api/products'));
  const [a, b] = p.variants;
  await ok(s.call('PUT', `/api/products/${id}`, { ...p, variants: [{ ...a, barcode: '2' }, { ...b, barcode: '1' }] }));
  assert.deepEqual((await ok(s.call('GET', '/api/products')))[0].variants.map((v: any) => v.barcode), ['2', '1']);
});

test('import groups sizes into one product and explains every row it skips', async () => {
  const s = await shop();
  const row = (r: number, name: string, more: object = {}) => ({ row: r, name, price: 500, cost: 200, qty: 4, ...more });
  const r = await ok(s.call('POST', '/api/import', { branchId: s.branch, rows: [row(2, 'Shirt', { label: 'S', barcode: 'x1' }), row(3, 'shirt', { label: 'M' }), row(4, 'Hat', { barcode: 'x1' }), row(5, 'Shirt', { label: 'm' }), row(6, 'Belt')] }));
  assert.deepEqual([r.products, r.items, r.skipped.map((x: any) => x.row)], [2, 3, [4, 5]]);
  const products = await ok(s.call('GET', '/api/products'));
  assert.deepEqual(products.map((p: any) => [p.name, p.variants.length]), [['Belt', 1], ['Shirt', 2]]);
  assert.equal(products[1].variants[0].stock[s.branch], 4);
});

test('open screens learn about every change, and only about real ones', async () => {
  const s = await shop(), v = await s.product(), now = async () => (await ok(s.call('GET', '/api/changes'))).version as number;
  const first = await now();
  assert.equal((await ok(s.call('GET', '/api/me'))).version, first);
  await s.send({ type: 'sale', payload: s.sale([{ variantId: v.id }], [usd(1000)]) });
  const second = await now();
  assert.ok(second > first);
  await s.send(); // a till checking in with nothing to say
  await ok(s.call('GET', '/api/dashboard'));
  assert.equal(await now(), second);
});

test('many tills selling at the same moment never lose a piece or count a sale twice', async () => {
  const s = await shop(), v = await s.product({}, { openQty: 100 });
  const out = { id: randomUUID(), type: 'drawer', payload: { shiftId: s.shift, currency: 'USD', amount: -100, note: 'Coffee', at: new Date().toISOString() } };
  await Promise.all([
    ...Array.from({ length: 20 }, () => s.send({ type: 'sale', payload: s.sale([{ variantId: v.id }], [usd(1000)]) })),
    ...Array.from({ length: 5 }, () => s.send(out)), // the same event, sent five times at once
    ...Array.from({ length: 5 }, () => ok(s.call('POST', '/api/stock/receive', { branchId: s.branch, lines: [{ variantId: v.id, qty: 2, cost: 400 }] }))),
  ]);
  const after = await s.find(v.id);
  assert.deepEqual([after.stock[s.branch], after.cost], [90, 400]);
  assert.equal((await ok(s.call('GET', '/api/shifts')))[0].expectedUsd, 5000 + 20_000 - 100);
});

test('without the access code nobody can make a shop or open a sample, but people with an account can sign in', async () => {
  const locked = createApp(db, { code: 'open-sesame' });
  const call = (path: string, body?: object, cookie = '') => locked.request(path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body) });
  assert.equal((await (await call('/api/hello')).json()).locked, true);
  for (const p of ['/api/signup', '/api/demo', '/api/products']) assert.equal((await call(p, {})).status, 401, p);
  assert.match((await (await call('/api/signup', {})).json()).error, /access code/);
  const mine = await shop(), { user } = await ok(mine.call('GET', '/api/me'));
  assert.equal(user.role, 'owner');
  assert.equal((await call('/api/login', { login: `owner${n}@test`, password: 'test-password' })).status, 200);
  assert.equal((await call('/api/enter', { code: 'wrong' })).status, 403);
  const gate = (await call('/api/enter', { code: 'open-sesame' })).headers.get('set-cookie')!.split(';')[0];
  assert.equal((await (await call('/api/hello', undefined, gate)).json()).locked, false);
  assert.equal((await call('/api/login', { login: 'nobody-here', password: 'x' }, gate)).status, 401);
  assert.match((await (await call('/api/login', { login: 'nobody-here', password: 'x' }, gate)).json()).error, /do not match/);
});

test('sample shops open with a busy day, and two people opening one at once share it', async () => {
  const [a, b] = await Promise.all([openDemo(db, 'clothing'), openDemo(db, 'clothing')]);
  assert.deepEqual(a, b);
  const d = await db.shop(a.shopId, async q => ({ sales: (await q('select count(*) as n from sales'))[0].n, alerts: (await q('select count(*) as n from alerts where not seen'))[0].n }));
  assert.ok(d.sales > 100 && d.alerts === 3, JSON.stringify(d));
});

test('no table is open to other database users, such as the public web API of a host', async () => {
  const open = await db.admin(q => q(`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity`));
  assert.deepEqual(open, []);
  const others = await db.admin(q => q(`select tablename, policyname from pg_policies where schemaname = 'public' and roles <> '{app}'`));
  assert.deepEqual(others, []);
});

test('connections to Supabase are always encrypted, and other addresses are left alone', () => {
  const pooler = 'postgres://postgres.ref:p%40ss@aws-0-eu-central-1.pooler.supabase.com:6543/postgres';
  for (const url of [pooler, `${pooler}?sslmode=disable`, `${pooler}?sslmode=require&supa=base-pooler.x`]) assert.match(withSsl(url), /[?&]sslmode=require.*uselibpqcompat=true/);
  assert.equal(withSsl('postgres://a:b@ep-x.eu-central-1.aws.neon.tech/db?sslmode=require'), 'postgres://a:b@ep-x.eu-central-1.aws.neon.tech/db?sslmode=require');
});

// Envision's own page ---------------------------------------------------------------------------------------------------
const SETUP = 'setup-code-for-tests';
let team: Call | undefined;
const cookieOf = (res: Response) => res.headers.get('set-cookie')!.split(';')[0];
const post = (path: string, body: object, cookie = '') => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
/** The first person at Envision, signed in. */
async function envision() {
  if (team) return team;
  app = createApp(db, { setup: SETUP });
  const me = { name: 'Admin', login: 'admin@envision', password: 'a-long-test-password' };
  assert.equal((await post('/api/envision/setup', { ...me, code: 'wrong' })).status, 403);
  assert.equal((await post('/api/envision/setup', { ...me, code: SETUP, password: 'short' })).status, 400);
  const res = await post('/api/envision/setup', { ...me, code: SETUP });
  assert.equal(res.status, 200, await res.clone().text());
  return (team = client(cookieOf(res)));
}
let made = 0;
const newClient = async (admin: Call) => {
  const login = `client${++made}@shop`;
  return { login, ...(await ok(admin('POST', '/api/envision/shops', { shop: `Client ${made}`, type: 'clothing', branch: 'Hamra', name: 'Rima', login: login.toUpperCase(), vat: false, phone: '', price: 3900, paidUntil: '2030-01-31' }))) as { id: string; link: string } };
};

test('the Envision page: one setup, its own accounts, and closed to every shop', async () => {
  const admin = await envision();
  assert.equal((await post('/api/envision/setup', { code: SETUP, name: 'Thief', login: 'thief', password: 'a-long-test-password' })).status, 409);
  const s = await shop();
  for (const [m, p] of [['GET', '/me'], ['GET', '/shops'], ['GET', '/team'], ['POST', '/shops'], ['POST', '/team'], ['GET', `/shops/${randomUUID()}`], ['POST', `/owners/${randomUUID()}/link`], ['POST', `/payments/${randomUUID()}/remove`]])
    for (const who of [s.call, client()]) assert.equal((await who(m, `/api/envision${p}`, m === 'POST' ? {} : undefined)).status, 401, p);
  // An Envision account is not a shop account, and the other way round.
  assert.equal((await post('/api/login', { login: 'admin@envision', password: 'a-long-test-password' })).status, 401);
  assert.equal((await post('/api/envision/login', { login: `owner${n}@test`, password: 'test-password' })).status, 401);
  assert.equal((await admin('GET', '/api/products')).status, 401);
  for (let i = 0; i < 8; i++) await post('/api/envision/login', { login: 'nobody@envision', password: 'guess' });
  assert.equal((await post('/api/envision/login', { login: 'nobody@envision', password: 'guess' })).status, 429);
  // The database itself refuses: the role that shops work as has no rights here at all.
  const { user } = await ok(s.call('GET', '/api/me'));
  for (const t of ['admins', 'admin_sessions', 'password_links', 'clients', 'client_payments', 'admin_log', 'sessions'])
    await assert.rejects(db.shop(user.shopId, q => q(`select * from ${t}`)), /permission denied/, t);
});

test('a new client gets a private link that works once, and only they know the password', async () => {
  const admin = await envision(), c = await newClient(admin);
  assert.equal((await post('/api/login', { login: c.login, password: c.link })).status, 401);
  const about = await (await post('/api/password/check', { token: c.link })).json();
  assert.deepEqual(about, { name: 'Rima', login: c.login, shop: `Client ${made}` });
  assert.equal((await post('/api/password/set', { token: c.link, password: 'short' })).status, 400);
  const [a, b] = await Promise.all([post('/api/password/set', { token: c.link, password: 'rimas-password' }), post('/api/password/set', { token: c.link, password: 'thief-password' })]);
  assert.deepEqual([a.status, b.status].sort(), [200, 410]); // two at once: one wins
  assert.equal((await post('/api/password/check', { token: c.link })).status, 410);
  const winner = a.status === 200 ? a : b, right = a.status === 200 ? 'rimas-password' : 'thief-password', rima = client(cookieOf(winner));
  assert.equal((await ok(rima('GET', '/api/me'))).shop.id, c.id);
  assert.equal((await post('/api/login', { login: c.login, password: right })).status, 200);

  // Forgotten: a new link switches the older one off and signs everything out.
  const { owners } = await ok(admin('GET', `/api/envision/shops/${c.id}`));
  const one = (await ok(admin('POST', `/api/envision/owners/${owners[0].id}/link`))).link, two = (await ok(admin('POST', `/api/envision/owners/${owners[0].id}/link`))).link;
  assert.equal((await post('/api/password/set', { token: one, password: 'another-password' })).status, 410);
  assert.equal((await rima('GET', '/api/me')).status, 200); // making a link changes nothing until it is used
  assert.equal((await post('/api/password/set', { token: two, password: 'another-password' })).status, 200);
  assert.equal((await rima('GET', '/api/me')).status, 401);
  // Links run out.
  const late = (await ok(admin('POST', `/api/envision/owners/${owners[0].id}/link`))).link;
  await db.admin(q => q(`update password_links set expires_at = now() - interval '1 minute'`));
  assert.equal((await post('/api/password/set', { token: late, password: 'another-password' })).status, 410);
});

test('a paused shop is locked out, but keeps what its tills had already sold', async () => {
  const admin = await envision(), s = await shop(), v = await s.product(), { shop: mine, version } = await ok(s.call('GET', '/api/me'));
  await ok(admin('POST', `/api/envision/shops/${mine.id}/pause`, { paused: true }));
  const me = await ok(s.call('GET', '/api/me'));
  assert.equal(me.paused, true);
  assert.ok(me.version > version); // open screens notice
  for (const p of ['/api/products', '/api/dashboard', '/api/staff', '/api/sales', '/api/nothing']) assert.equal((await s.call('GET', p)).status, 402, p);
  assert.equal((await s.call('POST', '/api/branches', { name: 'Sneaky' })).status, 402);
  const { results } = await s.send({ type: 'sale', payload: s.sale([{ variantId: v.id, count: 2 }], [usd(2000)]) });
  assert.equal(results[0].ok, true);
  const other = await shop(); // nobody else notices
  assert.equal((await ok(other.call('GET', '/api/me'))).paused, false);
  await ok(admin('POST', `/api/envision/shops/${mine.id}/pause`, { paused: false }));
  assert.equal((await s.find(v.id)).stock[s.branch], 8);
});

test('payments move the paid-until date, every change is written down, and sales figures stay private', async () => {
  const admin = await envision(), c = await newClient(admin), at = `/api/envision/shops/${c.id}`;
  await ok(admin('POST', `${at}/payments`, { amount: 3900, paidOn: '2030-01-30', until: '2030-02-28' }));
  let d = await ok(admin('GET', at));
  assert.equal(d.paidUntil, '2030-02-28');
  assert.deepEqual(d.payments.map((p: any) => [p.amount, p.paidOn, p.until, p.admin]), [[3900, '2030-01-30', '2030-02-28', 'Admin']]);
  await ok(admin('PUT', at, { phone: '03 000 000', price: 4500, paidUntil: '2030-03-31', note: 'Pays by card' }));
  await ok(admin('POST', `/api/envision/payments/${d.payments[0].id}/remove`));
  d = await ok(admin('GET', at));
  assert.deepEqual([d.price, d.paidUntil, d.note, d.payments.length], [4500, '2030-03-31', 'Pays by card', 0]);
  assert.equal(d.log.length, 5);
  for (const bad of [{ amount: 0, paidOn: '2030-01-30', until: '2030-02-28' }, { amount: 3900, paidOn: 'today', until: '2030-02-28' }]) assert.equal((await admin('POST', `${at}/payments`, bad)).status, 400);
  const list = await ok(admin('GET', '/api/envision/shops'));
  assert.ok(list.some((x: any) => x.id === c.id));
  assert.ok(!/total|profit|cogs|stockValue/.test(JSON.stringify([d, list])));
  // Samples are not clients.
  const demo = await openDemo(db, 'clothing');
  assert.ok(!(await ok(admin('GET', '/api/envision/shops'))).some((x: any) => x.id === demo.shopId));
  assert.equal((await admin('POST', `/api/envision/shops/${demo.shopId}/pause`, { paused: true })).status, 404);
  assert.equal((await admin('POST', `/api/envision/owners/${demo.userId}/link`)).status, 404);
});

test('the Envision team: a partner joins by link, and is out the moment they are switched off', async () => {
  const admin = await envision(), { link } = await ok(admin('POST', '/api/envision/team', { name: 'Partner', login: 'partner@envision' }));
  assert.equal((await post('/api/password/set', { token: link, password: 'only-eight' })).status, 400); // at least 12 here
  const res = await post('/api/password/set', { token: link, password: 'a-partners-password' }), partner = client(cookieOf(res));
  assert.deepEqual(await res.json(), { to: '/envision' });
  const { id: partnerId } = await ok(partner('GET', '/api/envision/me')), { id: adminId } = await ok(admin('GET', '/api/envision/me'));
  assert.equal((await partner('POST', `/api/envision/team/${partnerId}/active`, { active: false })).status, 400);
  const unused = (await ok(admin('POST', `/api/envision/team/${partnerId}/link`))).link;
  await ok(admin('POST', `/api/envision/team/${partnerId}/active`, { active: false }));
  assert.equal((await partner('GET', '/api/envision/shops')).status, 401);
  assert.equal((await post('/api/envision/login', { login: 'partner@envision', password: 'a-partners-password' })).status, 401);
  assert.equal((await post('/api/password/set', { token: unused, password: 'a-partners-password' })).status, 410);
  assert.equal((await ok(admin('GET', '/api/envision/me'))).id, adminId);
});

test('passwords in a shop: people change their own, and the owner resets only their own staff', async () => {
  const s = await shop(), other = await shop(), login = `cashier${n}@test`, owner = `owner${n - 1}@test`;
  await ok(s.call('POST', '/api/staff', { name: 'Sami', login, password: 'first-password', role: 'cashier' }));
  const signIn = async (password: string, who = login) => { const r = await post('/api/login', { login: who, password }); return r.status === 200 ? client(cookieOf(r)) : r.status; };
  const phone = (await signIn('first-password')) as Call, till = (await signIn('first-password')) as Call;
  assert.equal((await phone('POST', '/api/password', { current: 'wrong', password: 'second-password' })).status, 403);
  await ok(phone('POST', '/api/password', { current: 'first-password', password: 'second-password' }));
  assert.equal((await phone('GET', '/api/me')).status, 200);
  assert.equal((await till('GET', '/api/me')).status, 401);
  assert.equal(await signIn('first-password'), 401);

  const sami = (await ok(s.call('GET', '/api/staff'))).find((p: any) => p.login === login).id, { user } = await ok(s.call('GET', '/api/me'));
  assert.equal((await other.call('POST', `/api/staff/${sami}/password`, { password: 'stolen-password' })).status, 404);
  assert.equal((await phone('POST', `/api/staff/${sami}/password`, { password: 'stolen-password' })).status, 403);
  assert.equal((await s.call('POST', `/api/staff/${user.id}/password`, { password: 'without-the-old' })).status, 404); // an owner needs the current one
  await ok(s.call('POST', `/api/staff/${sami}/password`, { password: 'third-password' }));
  assert.equal((await phone('GET', '/api/me')).status, 401);
  assert.equal(typeof (await signIn('third-password')), 'function');
  // Guessing the current password from a stolen screen is slowed down like signing in.
  for (let i = 0; i < 8; i++) await s.call('POST', '/api/password', { current: `guess ${i}`, password: 'stolen-password' });
  assert.equal((await s.call('POST', '/api/password', { current: 'test-password', password: 'stolen-password' })).status, 429);
  assert.equal(await signIn('test-password', owner), 429);
  assert.equal((await s.call('POST', '/api/staff', { name: 'X', login: 'sample-clothing@demo', password: 'some-password', role: 'cashier' })).status, 409);
});
