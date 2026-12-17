// Sample shops for demos. Everything in them is invented. They are only available outside production.
import { randomBytes, randomUUID } from 'node:crypto';
import { hashPassword, type User } from './auth.ts';
import { openDb, type Db, type Tx } from './db.ts';
import { saveProduct } from './products.ts';
import { closeShift, openShift, pay, recordSale } from './sales.ts';
import { count, receive, transfer } from './stock.ts';
import { PRESETS, type ShopType, type Unit } from '../shared/presets.ts';
import { centsToLbp, priceSale } from '../shared/money.ts';

interface Sample { name: string; category: string; price: number; cost: number; stock: number; reorder?: number; labels?: string[]; serials?: boolean; unit?: Unit; pack?: [string, number, number] }
const SUPPLIER: Partial<Record<ShopType, string>> = { electronics: 'Beirut Mobile Supply', clothing: 'Atelier Wholesale', minimarket: 'Mountain Foods' };
const sizes = (colours: string[], list = ['S', 'M', 'L', 'XL']) => colours.flatMap(c => list.map(s => `${s} / ${c}`));

const SAMPLES: Partial<Record<ShopType, { shop: string; branches: [string, string]; staff: string[]; items: Sample[] }>> = {
  electronics: {
    shop: 'Sample Phones', branches: ['Hamra', 'Jounieh'], staff: ['Maya', 'Karim'],
    items: [
      { name: 'iPhone 17', category: 'Phones', price: 94900, cost: 78500, stock: 6, reorder: 3, serials: true, labels: ['Black / 256GB', 'White / 256GB'] },
      { name: 'Galaxy S26', category: 'Phones', price: 79900, cost: 64500, stock: 5, reorder: 3, serials: true, labels: ['Black / 256GB', 'Blue / 256GB'] },
      { name: 'Redmi Note 15', category: 'Phones', price: 21900, cost: 16800, stock: 9, reorder: 4, serials: true },
      { name: 'USB-C charger 25W', category: 'Accessories', price: 1800, cost: 750, stock: 42, reorder: 15 },
      { name: 'USB-C cable 1 m', category: 'Accessories', price: 700, cost: 180, stock: 85, reorder: 30 },
      { name: 'Wireless earbuds', category: 'Audio', price: 3500, cost: 1650, stock: 17, reorder: 10 },
      { name: 'Power bank 20,000 mAh', category: 'Accessories', price: 2900, cost: 1500, stock: 9, reorder: 10 },
      { name: 'Tempered glass', category: 'Accessories', price: 500, cost: 60, stock: 130, reorder: 40 },
      { name: 'Silicone case', category: 'Accessories', price: 1200, cost: 300, stock: 60, reorder: 20, labels: ['iPhone 17', 'Galaxy S26'] },
      { name: 'Bluetooth speaker', category: 'Audio', price: 4900, cost: 2700, stock: 8, reorder: 4 },
    ],
  },
  clothing: {
    shop: 'Sample Boutique', branches: ['Achrafieh', 'Zahle'], staff: ['Rita', 'Sami'],
    items: [
      { name: 'Linen shirt', category: 'Tops', price: 4500, cost: 1700, stock: 7, reorder: 3, labels: sizes(['White', 'Sage']) },
      { name: 'Cotton T-shirt', category: 'Tops', price: 1800, cost: 550, stock: 14, reorder: 6, labels: sizes(['Black', 'White', 'Navy']) },
      { name: 'Straight jeans', category: 'Trousers', price: 5900, cost: 2300, stock: 6, reorder: 3, labels: ['28', '30', '32', '34', '36'] },
      { name: 'Wool coat', category: 'Outerwear', price: 14500, cost: 6200, stock: 3, reorder: 2, labels: sizes(['Camel'], ['S', 'M', 'L']) },
      { name: 'Knit sweater', category: 'Tops', price: 5200, cost: 2100, stock: 5, reorder: 3, labels: sizes(['Cream', 'Forest'], ['S', 'M', 'L']) },
      { name: 'Leather belt', category: 'Accessories', price: 2900, cost: 1000, stock: 12, reorder: 5 },
      { name: 'Canvas tote', category: 'Accessories', price: 1500, cost: 420, stock: 24, reorder: 8 },
      { name: 'White sneakers', category: 'Shoes', price: 6900, cost: 3100, stock: 4, reorder: 2, labels: ['38', '39', '40', '41', '42', '43'] },
    ],
  },
  minimarket: {
    shop: 'Sample Market', branches: ['Dbayeh', 'Batroun'], staff: ['Nour', 'Elie'],
    items: [
      { name: 'Water 1.5 L', category: 'Drinks', price: 60, cost: 32, stock: 180, reorder: 60, pack: ['Pack of 6', 6, 330] },
      { name: 'Cola can 330 ml', category: 'Drinks', price: 75, cost: 48, stock: 220, reorder: 72, pack: ['Case of 24', 24, 1600] },
      { name: 'Tomatoes', category: 'Fruit and vegetables', price: 140, cost: 85, stock: 46.5, reorder: 15, unit: 'kg' },
      { name: 'Bananas', category: 'Fruit and vegetables', price: 130, cost: 90, stock: 38, reorder: 12, unit: 'kg' },
      { name: 'Labneh 500 g', category: 'Dairy', price: 390, cost: 290, stock: 24, reorder: 12 },
      { name: 'Eggs, tray of 30', category: 'Dairy', price: 520, cost: 430, stock: 18, reorder: 10 },
      { name: 'Arabic bread', category: 'Bakery', price: 75, cost: 55, stock: 60, reorder: 25 },
      { name: 'Basmati rice 5 kg', category: 'Pantry', price: 1150, cost: 870, stock: 14, reorder: 6 },
      { name: 'Olive oil 1 L', category: 'Pantry', price: 990, cost: 760, stock: 16, reorder: 8 },
      { name: 'Dish soap 750 ml', category: 'Household', price: 260, cost: 165, stock: 30, reorder: 10 },
      { name: 'Chocolate bar', category: 'Snacks', price: 110, cost: 68, stock: 140, reorder: 48 },
      { name: 'Potato chips', category: 'Snacks', price: 95, cost: 60, stock: 95, reorder: 36 },
    ],
  },
};
export const DEMO_TYPES = Object.keys(SAMPLES) as ShopType[];

// A small repeatable random source, so the same sample shop is built each time.
function dice(seed: number) {
  return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
}
const ean = (n: number) => { const s = `200${String(n).padStart(9, '0')}`; const sum = [...s].reduce((a, d, i) => a + Number(d) * (i % 2 ? 3 : 1), 0); return s + ((10 - (sum % 10)) % 10); };

interface Who { userId: string; shopId: string }
const building = new Map<string, Promise<Who>>();
/** Everyone shares one sample shop per type. A new one is made each day, so "today" always has sales in it. */
export function openDemo(db: Db, type: string) {
  const key = (type in SAMPLES ? type : 'electronics') as ShopType;
  if (!building.has(key)) building.set(key, find(db, key).finally(() => building.delete(key)));
  return building.get(key)!;
}
const todays = async (q: Tx, type: ShopType): Promise<Who | null> => {
  const [old] = await q(`select u.id, u.shop_id from users u join shops s on s.id = u.shop_id where u.login = $1 and s.sample
    and (s.created_at at time zone s.tz)::date = (now() at time zone s.tz)::date`, [`sample-${type}@demo`]);
  return old ? { userId: old.id, shopId: old.shop_id } : null;
};
async function find(db: Db, type: ShopType) {
  const old = await db.admin(q => todays(q, type));
  if (old) return old;
  // Two weeks of trading is thousands of small steps. Doing them in memory and copying the result over takes seconds instead of minutes.
  const memory = await openDb();
  try {
    const made = await build(memory, type);
    const tables = await memory.admin(async q => {
      const all: [string, object[]][] = [];
      for (const name of TABLES) all.push([name, (await q(`select json_agg(to_json(t)) as rows from ${name} t`))[0].rows ?? []]);
      return all;
    });
    return await db.admin(async q => {
      await q('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`sample-${type}`]);
      const other = await todays(q, type); // someone else was quicker
      if (other) return other;
      await q(`update users set login = login || '-' || shop_id where login like $1 and shop_id in (select id from shops where sample)`, [`sample-${type}%@demo`]);
      for (const [name, rows] of tables) {
        if (!rows.length) continue;
        const columns = Object.keys(rows[0]).filter(c => !(c === 'id' && NUMBERED.has(name))).map(c => `"${c}"`).join(', ');
        await q(`insert into ${name} (${columns}) select ${columns} from json_populate_recordset(null::${name}, $1::json)${NUMBERED.has(name) ? ' order by id' : ''}`, [JSON.stringify(rows)]);
      }
      return made;
    });
  } finally { await memory.close(); }
}
// Parents before children. The numbered ones give out their own ids.
const TABLES = ['shops', 'users', 'branches', 'devices', 'products', 'variants', 'packs', 'stock_levels', 'stock_moves', 'serials', 'suppliers', 'deliveries', 'customers', 'shifts', 'sales', 'sale_lines', 'payments', 'counts', 'alerts'];
const NUMBERED = new Set(['stock_moves', 'alerts']);

async function build(db: Db, type: ShopType) {
  const s = SAMPLES[type]!, random = dice(type.length * 7919), pick = <T>(a: T[]) => a[Math.floor(random() * a.length)];
  const locked = await hashPassword(randomBytes(24).toString('hex')); // nobody can sign in with a password here
  const ids = await db.admin(async q => {
    const [shop] = await q('insert into shops (name, type, features, vat_bps, sample) values ($1,$2,$3,1100,true) returning id', [s.shop, type, PRESETS[type].features]);
    const branches = [];
    for (const [i, b] of s.branches.entries()) branches.push((await q(`insert into branches (shop_id, name, created_at) values ($1,$2, now() + make_interval(secs => $3)) returning id`, [shop.id, b, i]))[0].id as string);
    const add = async (name: string, login: string, role: string) => (await q('insert into users (shop_id, name, login, pass_hash, role) values ($1,$2,$3,$4,$5) returning id', [shop.id, name, login, locked, role]))[0].id as string;
    const owner = await add('Owner', `building-${type}@demo`, 'owner');
    const staff = [];
    for (const n of s.staff) staff.push({ id: await add(n, `sample-${type}-${n.toLowerCase()}@demo`, 'cashier'), name: n });
    return { shop: shop.id as string, branches, owner, staff };
  });
  const owner: User = { id: ids.owner, shopId: ids.shop, name: 'Owner', role: 'owner' };

  await db.shop(ids.shop, async q => {
    let code = 1000 + type.length * 1000;
    for (const p of s.items) {
      const serials = (n: number) => Array.from({ length: n }, () => `35${String(Math.floor(random() * 1e13)).padStart(13, '0')}`);
      await saveProduct(q, owner, {
        name: p.name, category: p.category, unit: p.unit ?? 'piece', serials: !!p.serials, options: p.labels ? PRESETS[type].options : [], vatExempt: false, branchId: ids.branches[0],
        variants: (p.labels ?? ['']).map(label => ({ label, sku: '', barcode: ean(code++), price: p.price, reorder: p.reorder, openQty: p.stock * 2, openCost: p.cost, openSerials: p.serials ? serials(p.stock * 2) : [],
          packs: p.pack ? [{ name: p.pack[0], qty: p.pack[1], price: p.pack[2], barcode: ean(code++) }] : [] })),
      });
    }
    const stock = await q('select l.variant_id as id, l.qty, p.serials from stock_levels l join variants v on v.id = l.variant_id join products p on p.id = v.product_id');
    const lines = [];
    for (const v of stock) {
      const qty = Math.floor(v.qty / 2);
      lines.push({ variantId: v.id, qty, serials: v.serials ? (await q('select serial from serials where variant_id = $1 order by serial limit $2', [v.id, qty])).map(r => r.serial) : undefined });
    }
    await transfer(q, owner.id, { from: ids.branches[0], to: ids.branches[1], lines });
    for (const [n, phone] of [['Georges Khoury', '03 000 001'], ['Rana Haddad', '70 000 002'], ['Ahmad Saleh', '71 000 003']]) await q('insert into customers (name, phone) values ($1,$2)', [n, phone]);
  });

  // Two weeks of trading, ending a few minutes ago.
  const rate = 89500, now = Date.now(), dayMs = 86_400_000;
  const beirutHour = Number(new Intl.DateTimeFormat('en', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Asia/Beirut' }).format(now));
  const tills = ids.branches.map((branchId, i) => ({ branchId, deviceId: randomUUID(), code: `T${i + 1}`, n: 0, who: ids.staff[i] }));
  await db.shop(ids.shop, async q => {
    for (const t of tills) await q('insert into devices (id, branch_id, code) values ($1,$2,$3)', [t.deviceId, t.branchId, t.code]);
    await q('update shops set next_device = 3');
    const items = await q(`select v.id, v.price, p.unit, p.serials, p.vat_exempt, (select json_build_object('id', k.id, 'price', k.price, 'qty', k.qty) from packs k where k.variant_id = v.id limit 1) as pack
      from variants v join products p on p.id = v.product_id order by p.name, v.position`);
    const customers = await q('select id from customers order by name');
    for (let d = 13; d >= 0; d--) for (const t of tills) {
      const user: User = { ...t.who, shopId: ids.shop, role: 'cashier' };
      const openHour = 9, endHour = d === 0 ? Math.max(openHour + 1, Math.min(beirutHour, 20)) : 20;
      const at = (hour: number) => new Date(Math.min(now - 60_000, now - d * dayMs + (hour - beirutHour) * 3_600_000 + Math.floor(random() * 3_000_000) - (now % 3_600_000))).toISOString();
      const shift = randomUUID();
      await openShift(q, user, { id: shift, ...t, usd: 10000, lbp: 2_000_000, at: at(openHour - 1) });
      // The shelves are refilled every morning.
      const low = await q('select v.id, v.reorder_level as reorder, v.avg_cost, p.serials from stock_levels l join variants v on v.id = l.variant_id join products p on p.id = v.product_id where l.branch_id = $1 and l.qty <= v.reorder_level', [t.branchId]);
      if (low.length) await receive(q, owner.id, { branchId: t.branchId, supplier: SUPPLIER[type] ?? 'Supplier', at: at(openHour - 1), lines: low.map(v => ({ variantId: v.id, qty: v.reorder * 4, cost: Math.round(v.avg_cost), serials: v.serials ? Array.from({ length: v.reorder * 4 }, () => `35${String(Math.floor(random() * 1e13)).padStart(13, '0')}`) : undefined })) });
      const sales = Math.round((type === 'minimarket' ? 26 : 10) * ((endHour - openHour) / 11) * (0.7 + random() * 0.6)) + 1;
      const hours = Array.from({ length: sales }, () => openHour + Math.floor(random() * (endHour - openHour))).sort((a, b) => a - b);
      const times = hours.map(at).sort();
      for (const soldAt of times) {
        const lines: { variantId: string; packId: string | null; count: number; unitPrice: number; discount: number; serials: string[] }[] = [];
        for (let k = 1 + Math.floor(random() * (type === 'minimarket' ? 7 : 3)); k > 0; k--) {
          const item = pick(items);
          if (lines.some(l => l.variantId === item.id)) continue;
          const [level] = await q('select qty from stock_levels where branch_id = $1 and variant_id = $2', [t.branchId, item.id]);
          const boxed = item.pack && random() < 0.25;
          const n = item.unit === 'kg' ? Math.round((0.4 + random() * 2) * 1000) / 1000 : 1 + Math.floor(random() * (item.price < 1000 ? 3 : 1));
          const count = boxed ? 1 : n;
          if (level.qty < count * (boxed ? item.pack.qty : 1) + 1) continue;
          const serials = item.serials ? (await q(`select serial from serials where variant_id = $1 and branch_id = $2 and status = 'in_stock' order by serial limit 1`, [item.id, t.branchId])).map(r => r.serial) : [];
          lines.push({ variantId: item.id as string, packId: boxed ? item.pack.id : null, count: item.serials ? 1 : count, unitPrice: boxed ? item.pack.price : item.price, discount: 0, serials });
        }
        if (!lines.length) continue;
        const gross = priceSale(lines.map(l => ({ ...l, vatExempt: false })), 0, 1100).total;
        const discount = random() < 0.1 ? Math.round(gross / 10) : 0, total = gross - discount, roll = random();
        const customer = PRESETS[type].features.credit && roll > 0.94 ? pick(customers).id : null;
        await recordSale(q, user, {
          id: randomUUID(), receiptNo: `${t.code}-${String(++t.n).padStart(5, '0')}`, ...t, shiftId: shift, customerId: customer, soldAt, rate, discount, lines,
          payments: [customer ? { method: 'credit', currency: 'USD', amount: total } : roll < 0.55 ? { method: 'cash', currency: 'USD', amount: total }
            : roll < 0.8 ? { method: 'cash', currency: 'LBP', amount: centsToLbp(total, rate, 5000) } : { method: 'card', currency: 'USD', amount: total }],
        });
      }
      if (d > 0) {
        const [cash] = await q(`select coalesce(sum(amount) filter (where currency='USD'),0) as usd, coalesce(sum(amount) filter (where currency='LBP'),0) as lbp from payments where shift_id = $1 and method = 'cash'`, [shift]);
        await closeShift(q, user, { id: shift, usd: 10000 + cash.usd - (d === 1 && t.code === 'T2' ? 2500 : 0), lbp: 2_000_000 + cash.lbp, at: new Date(now - d * dayMs + (21 - beirutHour) * 3_600_000).toISOString() });
      }
    }
    // One thing of each kind the owner would want to hear about, starting with three products that are running low.
    await q(`update variants v set reorder_level = ceil(s.qty) + 4 from (select l.variant_id, sum(l.qty) as qty from stock_levels l join variants v on v.id = l.variant_id join products p on p.id = v.product_id
      where not p.serials group by l.variant_id order by sum(l.qty) limit 3) s where v.id = s.variant_id`);
    await q(`update alerts set seen = true where kind <> 'cash_gap'`);
    await q(`update alerts a set at = s.closed_at from shifts s where a.kind = 'cash_gap' and a.ref::text = s.id::text`);
    const t = tills[0], who: User = { ...t.who, shopId: ids.shop, role: 'cashier' }, plain = items.find(i => !i.serials && i.price >= 500) ?? items[0];
    const [shift] = await q('select id from shifts where branch_id = $1 and closed_at is null', [t.branchId]);
    const recent = new Date(now - 4 * 60_000).toISOString();
    await recordSale(q, who, { id: randomUUID(), receiptNo: `${t.code}-${String(++t.n).padStart(5, '0')}`, ...t, shiftId: shift.id, customerId: null, soldAt: recent, rate, discount: Math.round(plain.price * 0.35),
      lines: [{ variantId: plain.id, packId: null, count: 1, unitPrice: plain.price, discount: 0, serials: [] }], payments: [{ method: 'cash', currency: 'USD', amount: plain.price - Math.round(plain.price * 0.35) }] });
    await pay(q, who, { kind: 'drawer', method: 'cash', currency: 'USD', amount: -1500, shift: shift.id, rate, note: 'Coffee and cleaning', at: recent });
    const counted = items.find(i => !i.serials && i.id !== plain.id && i.unit === 'piece')!;
    const [level] = await q('select qty from stock_levels where branch_id = $1 and variant_id = $2', [tills[1].branchId, counted.id]);
    if (level.qty > 3) await count(q, owner.id, tills[1].branchId, [{ variantId: counted.id, counted: level.qty - 3, at: new Date().toISOString() }]);
  });
  await db.admin(q => q(`update stock_moves set at = now() - interval '15 days' where shop_id = $1 and kind in ('opening', 'transfer_in', 'transfer_out')`, [ids.shop]));
  await db.admin(q => q('update users set login = $2 where id = $1', [ids.owner, `sample-${type}@demo`])); // only now is it complete
  return { userId: ids.owner, shopId: ids.shop };
}
