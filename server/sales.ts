import { Problem, type Tx } from './db.ts';
import type { User } from './auth.ts';
import { alert, items, move } from './stock.ts';
import { centsToLbp, lineGross, priceSale, roundQty, toCents, tolerance, type Currency, type Method, type Payment } from '../shared/money.ts';

export interface SaleLine { variantId: string; packId?: string | null; count: number; unitPrice: number; discount: number; serials: string[] }
export interface Sale {
  id: string; receiptNo: string; branchId: string; deviceId?: string | null; shiftId?: string | null; customerId?: string | null;
  soldAt: string; rate: number; discount: number; lines: SaleLine[]; payments: Payment[];
}
export interface ShopRules { rate: number; lbp_step: number; vat_bps: number; discount_alert_bps: number; tz: string }

export const shopRules = async (q: Tx) => (await q<ShopRules>('select rate, lbp_step, vat_bps, discount_alert_bps, tz from shops'))[0];

/**
 * A sale that reached the server already happened at the counter, perhaps hours ago and offline.
 * So it is never refused for being inconvenient: it is recorded, and anything odd is raised to the owner.
 */
export async function recordSale(q: Tx, user: User, s: Sale) {
  const shop = await shopRules(q);
  const known = await items(q, s.lines.map(l => l.variantId));
  const packIds = s.lines.flatMap(l => (l.packId ? [l.packId] : []));
  const packs = new Map((await q('select id, variant_id, name, qty, price from packs where id = any($1::uuid[])', [packIds])).map(p => [p.id, p]));

  const lines = s.lines.map(l => {
    const item = known.get(l.variantId)!;
    const pack = l.packId ? packs.get(l.packId) : null;
    if (l.packId && pack?.variant_id !== l.variantId) throw new Problem(`${item.full}: that box size no longer exists.`);
    return { ...l, item, pack, qty: roundQty(l.count * (pack?.qty ?? 1)), list: pack?.price ?? item.price };
  });
  const priced = priceSale(lines.map(l => ({ unitPrice: l.unitPrice, count: l.count, discount: l.discount, vatExempt: l.item.vat_exempt })), s.discount, shop.vat_bps);
  const cogs = lines.map(l => Math.round(l.qty * l.item.avg_cost));

  await q(`insert into sales (id, branch_id, device_id, shift_id, user_id, customer_id, receipt_no, gross, discount, total, vat, cogs, rate, sold_at)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, least($14::timestamptz, now()))`,
    [s.id, s.branchId, s.deviceId ?? null, s.shiftId ?? null, user.id, s.customerId ?? null, s.receiptNo, priced.gross, priced.discount, priced.total, priced.vat,
      cogs.reduce((a, b) => a + b, 0), s.rate, s.soldAt]);

  for (const [i, l] of lines.entries()) {
    const p = priced.lines[i];
    const serials = [...new Set(l.serials.map(x => x.trim()).filter(Boolean))];
    await q(`insert into sale_lines (sale_id, variant_id, name, pack, count, qty, unit_price, discount, total, vat, cogs, serials, position)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [s.id, l.variantId, l.item.full, l.pack?.name ?? '', l.count, l.qty, l.unitPrice, p.discount, p.total, p.vat, cogs[i], serials, i]);
    const left = await move(q, { branch: s.branchId, variant: l.variantId, qty: -l.qty, kind: 'sale', ref: s.id, cost: l.item.avg_cost, user: user.id, note: s.receiptNo, at: s.soldAt });
    if (left < 0 && roundQty(left + l.qty) >= 0) await alert(q, 'below_zero', s.branchId, { name: l.item.full, left, receipt: s.receiptNo }, s.id);
    if (p.total < cogs[i]) await alert(q, 'below_cost', s.branchId, { name: l.item.full, sold: p.total, cost: cogs[i], receipt: s.receiptNo, user: user.name }, s.id);
    if (l.item.serials) {
      if (serials.length !== l.qty) await alert(q, 'serial_missing', s.branchId, { name: l.item.full, receipt: s.receiptNo, user: user.name }, s.id);
      for (const serial of serials) {
        const [had] = await q('select status, branch_id from serials where variant_id = $1 and serial = $2', [l.variantId, serial]);
        if (!had || had.status !== 'in_stock' || had.branch_id !== s.branchId) await alert(q, 'serial_conflict', s.branchId, { name: l.item.full, serial, receipt: s.receiptNo }, s.id);
        await q(`insert into serials (variant_id, branch_id, serial, status, sale_id) values ($1,$2,$3,'sold',$4)
          on conflict (shop_id, variant_id, serial) do update set status = 'sold', sale_id = excluded.sale_id`, [l.variantId, s.branchId, serial, s.id]);
      }
    }
  }

  // Compare with the shop's own price list, so a lowered unit price shows up just like a discount does.
  const list = lines.reduce((a, l) => a + Math.max(lineGross(l.list, l.count), lineGross(l.unitPrice, l.count)), 0);
  const off = list - priced.total;
  if (off > 0 && off * 10000 > list * shop.discount_alert_bps) {
    await alert(q, 'discount', s.branchId, { user: user.name, receipt: s.receiptNo, off, percent: Math.round((off * 100) / list) }, s.id);
  }

  for (const p of s.payments) {
    if (p.method === 'credit' && !s.customerId) throw new Problem('Choose the customer before selling on account.');
    await pay(q, user, { ...p, kind: 'sale', sale: s.id, shift: s.shiftId, customer: s.customerId, rate: s.rate, at: s.soldAt });
  }
  const paid = s.payments.reduce((a, p) => a + toCents(p, s.rate), 0);
  if (Math.abs(paid - priced.total) > tolerance(s.payments, s.rate, shop.lbp_step)) {
    await alert(q, 'payment_gap', s.branchId, { receipt: s.receiptNo, user: user.name, gap: paid - priced.total }, s.id);
  }
  return { total: priced.total };
}

interface Pay extends Payment { kind: 'sale' | 'refund' | 'account' | 'drawer'; sale?: string | null; shift?: string | null; customer?: string | null; rate: number; note?: string; at?: string }
export const pay = (q: Tx, user: User, p: Pay) =>
  q(`insert into payments (kind, sale_id, shift_id, customer_id, method, currency, amount, cents, note, user_id, at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,least(coalesce($11::timestamptz, now()), now()))`,
    [p.kind, p.sale ?? null, p.shift ?? null, p.customer ?? null, p.method, p.currency, p.amount, toCents(p, p.rate), p.note ?? '', user.id, p.at ?? null]);

export interface Refund { lines: { lineId: string; count: number; serials?: string[] }[]; method: Method; currency: Currency; shiftId?: string | null; restock: boolean }

export async function refund(q: Tx, user: User, saleId: string, r: Refund) {
  const [sale] = await q('select * from sales where id = $1', [saleId]);
  if (!sale || sale.original_id) throw new Problem('That receipt was not found.', 404);
  const sold = await q(`select l.*, coalesce(-(select sum(b.count) from sale_lines b where b.original_line_id = l.id), 0) as back_count,
      coalesce(-(select sum(b.total) from sale_lines b where b.original_line_id = l.id), 0) as back_total,
      coalesce(-(select sum(b.vat) from sale_lines b where b.original_line_id = l.id), 0) as back_vat,
      coalesce(-(select sum(b.cogs) from sale_lines b where b.original_line_id = l.id), 0) as back_cogs
    from sale_lines l where l.sale_id = $1`, [saleId]);
  const known = await items(q, sold.map(l => l.variant_id)); // also makes two returns of one receipt wait for each other
  const shop = await shopRules(q);

  const back = r.lines.map(x => {
    const l = sold.find(s => s.id === x.lineId);
    if (!l) throw new Problem('That line is not on this receipt.');
    const left = roundQty(l.count - l.back_count);
    if (x.count > left) throw new Problem(`${l.name}: only ${left} can still be returned.`);
    const serials = [...new Set(x.serials ?? [])];
    if (l.serials.length && (serials.length !== x.count || serials.some((s: string) => !l.serials.includes(s)))) throw new Problem(`${l.name}: choose which serial number came back.`);
    // Work from running totals so several part-returns never give back a cent more than was paid.
    const part = (whole: number, done: number) => Math.round((whole * (l.back_count + x.count)) / l.count) - done;
    return { l, count: x.count, serials, qty: roundQty((l.qty * x.count) / l.count), total: part(l.total, l.back_total), vat: part(l.vat, l.back_vat), cogs: part(l.cogs, l.back_cogs) };
  });
  const sum = (k: 'total' | 'vat' | 'cogs') => back.reduce((a, b) => a + b[k], 0);
  const [{ n }] = await q('select count(*) as n from sales where original_id = $1', [saleId]);
  const id = crypto.randomUUID(), receipt = `${sale.receipt_no}-R${n + 1}`, total = sum('total');
  // Goods that come back broken are a cost, so the cost of the sale is only reversed when they return to the shelf.
  const cogs = r.restock ? sum('cogs') : 0;

  let shift = r.shiftId ?? null;
  if (!shift && r.method === 'cash') shift = (await q('select id from shifts where branch_id = $1 and closed_at is null order by opened_at desc limit 1', [sale.branch_id]))[0]?.id ?? null;
  if (r.method === 'credit' && !sale.customer_id) throw new Problem('This sale has no customer, so it cannot go back on an account.');

  await q(`insert into sales (id, branch_id, shift_id, user_id, customer_id, original_id, receipt_no, gross, discount, total, vat, cogs, rate, sold_at)
    values ($1,$2,$3,$4,$5,$6,$7,$8,0,$8,$9,$10,$11,now())`, [id, sale.branch_id, shift, user.id, sale.customer_id, saleId, receipt, -total, -sum('vat'), -cogs, sale.rate]);
  for (const [i, b] of back.entries()) {
    await q(`insert into sale_lines (sale_id, original_line_id, variant_id, name, pack, count, qty, unit_price, discount, total, vat, cogs, serials, position)
      values ($1,$2,$3,$4,$5,$6,$7,$8,0,$9,$10,$11,$12,$13)`,
      [id, b.l.id, b.l.variant_id, b.l.name, b.l.pack, -b.count, -b.qty, b.l.unit_price, -b.total, -b.vat, r.restock ? -b.cogs : 0, b.serials, i]);
    if (r.restock) {
      await move(q, { branch: sale.branch_id, variant: b.l.variant_id, qty: b.qty, kind: 'return', ref: id, cost: known.get(b.l.variant_id)!.avg_cost, user: user.id, note: receipt });
      if (b.serials.length) await q(`update serials set status = 'in_stock', sale_id = null, branch_id = $3 where variant_id = $1 and serial = any($2::text[])`, [b.l.variant_id, b.serials, sale.branch_id]);
    }
  }
  const amount = r.currency === 'LBP' ? centsToLbp(total, sale.rate, shop.lbp_step) : total;
  await pay(q, user, { kind: 'refund', method: r.method, currency: r.currency, amount: -amount, sale: id, shift, customer: sale.customer_id, rate: sale.rate });
  if (user.role === 'cashier') await alert(q, 'refund', sale.branch_id, { user: user.name, receipt: sale.receipt_no, value: total }, saleId);
  return { id, receipt, total, amount, currency: r.currency };
}

export interface OpenShift { id: string; deviceId: string; branchId: string; usd: number; lbp: number; at: string }
export const openShift = (q: Tx, user: User, s: OpenShift) =>
  q('insert into shifts (id, branch_id, device_id, user_id, opened_at, open_usd, open_lbp) values ($1,$2,$3,$4,least($5::timestamptz, now()),$6,$7)',
    [s.id, s.branchId, s.deviceId, user.id, s.at, s.usd, s.lbp]);

export async function closeShift(q: Tx, user: User, s: { id: string; usd: number; lbp: number; at: string }) {
  const [shift] = await q('select * from shifts where id = $1 for update', [s.id]);
  if (!shift) throw new Problem('That cash drawer was never opened.', 404);
  if (shift.closed_at) throw new Problem('That cash drawer is already closed.', 409);
  const [cash] = await q(`select coalesce(sum(amount) filter (where currency = 'USD'), 0) as usd, coalesce(sum(amount) filter (where currency = 'LBP'), 0) as lbp
    from payments where shift_id = $1 and method = 'cash'`, [s.id]);
  const usd = shift.open_usd + cash.usd, lbp = shift.open_lbp + cash.lbp;
  await q('update shifts set closed_at = least($2::timestamptz, now()), count_usd = $3, count_lbp = $4, expected_usd = $5, expected_lbp = $6 where id = $1', [s.id, s.at, s.usd, s.lbp, usd, lbp]);
  const { rate } = await shopRules(q);
  const gap = s.usd - usd + toCents({ currency: 'LBP', amount: s.lbp - lbp }, rate);
  if (Math.abs(gap) >= 100) await alert(q, 'cash_gap', shift.branch_id, { user: user.name, gap, usd: s.usd - usd, lbp: s.lbp - lbp }, s.id);
  return { expectedUsd: usd, expectedLbp: lbp, gap };
}
