import { Problem, type Tx } from './db.ts';
import { roundQty, spread } from '../shared/money.ts';

export type MoveKind = 'opening' | 'delivery' | 'sale' | 'return' | 'transfer_out' | 'transfer_in' | 'count' | 'adjust';
export interface Move { branch: string; variant: string; qty: number; kind: MoveKind; ref?: string | null; cost: number; user: string; note?: string; at?: string }

/** The only way stock changes: write the movement, then the running quantity, in the same transaction. */
export async function move(q: Tx, m: Move): Promise<number> {
  await q(`insert into stock_moves (branch_id, variant_id, qty, kind, ref, unit_cost, user_id, note, at) values ($1,$2,$3,$4,$5,$6,$7,$8,coalesce($9, now()))`,
    [m.branch, m.variant, m.qty, m.kind, m.ref ?? null, m.cost, m.user, m.note ?? '', m.at ?? null]);
  const [level] = await q(`insert into stock_levels (branch_id, variant_id, qty) values ($1,$2,$3)
    on conflict (branch_id, variant_id) do update set qty = stock_levels.qty + excluded.qty returning qty`, [m.branch, m.variant, m.qty]);
  return level.qty;
}

export interface Item { id: string; name: string; label: string; serials: boolean; vat_exempt: boolean; price: number; avg_cost: number; full: string }

/** Locks the items for this transaction, and refuses anything that is not in this shop. */
export async function items(q: Tx, ids: string[]): Promise<Map<string, Item>> {
  const unique = [...new Set(ids)].sort();
  const rows = await q<Item>(`select v.id, p.name, v.label, p.serials, p.vat_exempt, v.price, v.avg_cost,
      p.name || case when v.label = '' then '' else ' ' || v.label end as full
    from variants v join products p on p.id = v.product_id where v.id = any($1::uuid[]) order by v.id for update of v`, [unique]);
  if (rows.length !== unique.length) throw new Problem('One of these products no longer exists. Refresh and try again.', 404);
  return new Map(rows.map(r => [r.id, r]));
}
export async function needBranch(q: Tx, id: string) {
  const [b] = await q('select id, name from branches where id = $1', [id]);
  if (!b) throw new Problem('That branch does not exist.', 404);
  return b as { id: string; name: string };
}

const cleanSerials = (list: string[] | undefined) => [...new Set((list ?? []).map(s => s.trim()).filter(Boolean))];

export interface DeliveryLine { variantId: string; qty: number; cost: number; serials?: string[] }
export interface Delivery { branchId: string; supplier?: string; reference?: string; extra?: number; lines: DeliveryLine[]; kind?: 'delivery' | 'opening'; at?: string }

/** Goods in. Shipping and customs are shared over the lines by value, so the cost of each item is its real cost. */
export async function receive(q: Tx, user: string, d: Delivery) {
  await needBranch(q, d.branchId);
  const known = await items(q, d.lines.map(l => l.variantId));
  const values = d.lines.map(l => Math.round(l.qty * l.cost));
  const extra = spread(d.extra ?? 0, values.some(v => v > 0) ? values : d.lines.map(l => Math.round(l.qty * 1000)));
  let supplier: string | null = null;
  if (d.supplier?.trim()) {
    [{ id: supplier }] = await q(`insert into suppliers (name) values ($1) on conflict (shop_id, name) do update set name = excluded.name returning id`, [d.supplier.trim()]);
  }
  const total = values.reduce((a, b) => a + b, 0) + (d.extra ?? 0);
  const [row] = await q('insert into deliveries (branch_id, supplier_id, reference, total, user_id) values ($1,$2,$3,$4,$5) returning id',
    [d.branchId, supplier, d.reference ?? '', total, user]);
  for (const [i, l] of d.lines.entries()) {
    const item = known.get(l.variantId)!;
    const serials = cleanSerials(l.serials);
    if (item.serials && serials.length !== l.qty) throw new Problem(`${item.full}: you are receiving ${l.qty} but entered ${serials.length} different serial numbers.`);
    const unit = (values[i] + extra[i]) / l.qty;
    await q(`update variants v set avg_cost = case when s.qty <= 0 then $2::numeric else (s.qty * v.avg_cost + $3::numeric * $2::numeric) / (s.qty + $3::numeric) end
      from (select coalesce(sum(qty), 0) as qty from stock_levels where variant_id = $1) s where v.id = $1`, [l.variantId, unit, l.qty]);
    await move(q, { branch: d.branchId, variant: l.variantId, qty: l.qty, kind: d.kind ?? 'delivery', ref: row.id, cost: unit, user, at: d.at });
    if (item.serials) {
      for (const s of serials) {
        const [had] = await q('select status from serials where variant_id = $1 and serial = $2', [l.variantId, s]);
        if (had?.status === 'in_stock') throw new Problem(`Serial ${s} is already in stock for ${item.full}.`);
        await q(`insert into serials (variant_id, branch_id, serial) values ($1,$2,$3)
          on conflict (shop_id, variant_id, serial) do update set status = 'in_stock', branch_id = excluded.branch_id, sale_id = null`, [l.variantId, d.branchId, s]);
      }
    }
  }
  return { id: row.id as string, total };
}

export interface Transfer { from: string; to: string; lines: { variantId: string; qty: number; serials?: string[] }[] }
export async function transfer(q: Tx, user: string, t: Transfer) {
  if (t.from === t.to) throw new Problem('Choose two different branches.');
  const [from, to] = [await needBranch(q, t.from), await needBranch(q, t.to)];
  const known = await items(q, t.lines.map(l => l.variantId));
  const ref = crypto.randomUUID();
  for (const l of t.lines) {
    const item = known.get(l.variantId)!;
    if (item.serials) {
      const serials = cleanSerials(l.serials);
      if (serials.length !== l.qty) throw new Problem(`${item.full}: choose ${l.qty} serial numbers to move.`);
      const moved = await q(`update serials set branch_id = $1 where variant_id = $2 and branch_id = $3 and status = 'in_stock' and serial = any($4::text[]) returning id`,
        [t.to, l.variantId, t.from, serials]);
      if (moved.length !== serials.length) throw new Problem(`${item.full}: one of those serial numbers is not in ${from.name}.`);
    }
    const left = await move(q, { branch: t.from, variant: l.variantId, qty: -l.qty, kind: 'transfer_out', ref, cost: item.avg_cost, user, note: to.name });
    if (left < 0) throw new Problem(`${item.full}: ${from.name} only has ${roundQty(left + l.qty)}.`);
    await move(q, { branch: t.to, variant: l.variantId, qty: l.qty, kind: 'transfer_in', ref, cost: item.avg_cost, user, note: from.name });
  }
  return { id: ref };
}

export interface CountLine { variantId: string; counted?: number; serials?: string[]; at: string }
/** Compares what was counted with what should have been there at the moment it was counted, so sales made during the count do not distort it. */
export async function count(q: Tx, user: string, branchId: string, lines: CountLine[]) {
  await needBranch(q, branchId);
  const known = await items(q, lines.map(l => l.variantId));
  const id = crypto.randomUUID();
  const result = [];
  let value = 0;
  for (const l of lines) {
    const item = known.get(l.variantId)!;
    let expected: number, counted: number, missing: string[] = [];
    if (item.serials) {
      const found = cleanSerials(l.serials);
      const inStock = (await q(`select serial from serials where variant_id = $1 and branch_id = $2 and status = 'in_stock'`, [l.variantId, branchId])).map(r => r.serial as string);
      missing = inStock.filter(s => !found.includes(s));
      const extra = found.filter(s => !inStock.includes(s));
      if (missing.length) await q(`update serials set status = 'removed' where variant_id = $1 and branch_id = $2 and serial = any($3::text[])`, [l.variantId, branchId, missing]);
      for (const s of extra) await q(`insert into serials (variant_id, branch_id, serial) values ($1,$2,$3)
        on conflict (shop_id, variant_id, serial) do update set status = 'in_stock', branch_id = excluded.branch_id, sale_id = null`, [l.variantId, branchId, s]);
      [expected, counted] = [inStock.length, found.length];
    } else {
      const [now] = await q(`select coalesce((select qty from stock_levels where branch_id = $1 and variant_id = $2), 0) -
        coalesce((select sum(qty) from stock_moves where branch_id = $1 and variant_id = $2 and at > least($3::timestamptz, now())), 0) as qty`, [branchId, l.variantId, l.at]);
      [expected, counted] = [now.qty, l.counted ?? 0];
    }
    const diff = roundQty(counted - expected);
    const diffValue = Math.round(diff * item.avg_cost);
    value += diffValue;
    if (diff !== 0) await move(q, { branch: branchId, variant: l.variantId, qty: diff, kind: 'count', ref: id, cost: item.avg_cost, user });
    result.push({ variantId: l.variantId, name: item.full, expected, counted, diff, value: diffValue, missing });
  }
  await q('insert into counts (id, branch_id, user_id, lines, diff_value) values ($1,$2,$3,$4,$5)', [id, branchId, user, JSON.stringify(result), value]);
  const short = result.filter(r => r.diff < 0);
  if (short.length) await alert(q, 'count_short', branchId, { items: short.length, name: short[0].name, value: short.reduce((a, r) => a + r.value, 0) }, id);
  return { id, value, lines: result };
}

export async function adjust(q: Tx, user: string, a: { branchId: string; variantId: string; qty: number; note: string; serials?: string[] }) {
  await needBranch(q, a.branchId);
  const item = (await items(q, [a.variantId])).get(a.variantId)!;
  if (item.serials) {
    const serials = cleanSerials(a.serials);
    if (a.qty > 0) throw new Problem('Add phones and other serial-numbered items with a delivery, so each serial is recorded.');
    if (serials.length !== -a.qty) throw new Problem('Choose the serial numbers to take out.');
    const out = await q(`update serials set status = 'removed' where variant_id = $1 and branch_id = $2 and status = 'in_stock' and serial = any($3::text[]) returning id`, [a.variantId, a.branchId, serials]);
    if (out.length !== serials.length) throw new Problem('One of those serial numbers is not in this branch.');
  }
  const left = await move(q, { branch: a.branchId, variant: a.variantId, qty: a.qty, kind: 'adjust', cost: item.avg_cost, user, note: a.note });
  if (a.qty < 0) await alert(q, 'written_off', a.branchId, { name: item.full, qty: -a.qty, value: Math.round(-a.qty * item.avg_cost), note: a.note });
  return { left };
}

export const alert = (q: Tx, kind: string, branch: string | null, data: object, ref: string | null = null) =>
  q('insert into alerts (kind, branch_id, data, ref) values ($1,$2,$3,$4)', [kind, branch, data, ref]);
