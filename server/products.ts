import { z } from 'zod';
import { Problem, type Tx } from './db.ts';
import type { User } from './auth.ts';
import { needBranch, receive } from './stock.ts';
import { barcode, cents, id, name, qty, serialList, text } from './fields.ts';
import { UNITS } from '../shared/presets.ts';

const variantInput = z.object({
  id: id.nullish(), label: text(), sku: text(60).default(''), barcode, price: cents, reorder: z.number().min(0).max(1_000_000).nullish(),
  openQty: z.number().min(0).max(1_000_000).nullish(), openCost: z.number().min(0).nullish(), openSerials: serialList.default([]),
  packs: z.array(z.object({ name, qty, barcode, price: cents })).max(10).default([]),
});
export const productInput = z.object({
  name, category: text(60).default(''), unit: z.enum(UNITS).default('piece'), serials: z.boolean().default(false), options: z.array(name).max(3).default([]),
  vatExempt: z.boolean().default(false), branchId: id.nullish(), variants: z.array(variantInput).min(1).max(300),
});
export const importInput = z.object({
  branchId: id,
  rows: z.array(z.object({
    row: z.number(), name, label: text().default(''), category: text(60).default(''), unit: z.enum(UNITS).catch('piece'), barcode: text(60).default(''), sku: text(60).default(''),
    price: cents, cost: z.number().min(0).default(0), qty: z.number().min(0).max(1_000_000).default(0), reorder: z.number().min(0).nullish(),
  })).min(1).max(20_000),
});
type ProductInput = z.infer<typeof productInput>;
type VariantInput = z.infer<typeof variantInput>;

export async function listProducts(q: Tx, user: User) {
  const rows = await q(`select p.id, p.name, p.category, p.unit, p.serials, p.options, p.vat_exempt as "vatExempt",
      coalesce((select json_agg(json_build_object('id', v.id, 'label', v.label, 'sku', v.sku, 'barcode', v.barcode, 'price', v.price, 'cost', v.avg_cost, 'reorder', v.reorder_level,
        'stock', coalesce((select json_object_agg(s.branch_id, s.qty) from stock_levels s where s.variant_id = v.id), '{}'),
        'packs', coalesce((select json_agg(json_build_object('id', k.id, 'name', k.name, 'qty', k.qty, 'barcode', k.barcode, 'price', k.price) order by k.qty) from packs k where k.variant_id = v.id), '[]')
      ) order by v.position, v.label) from variants v where v.product_id = p.id and not v.archived), '[]') as variants
    from products p where not p.archived order by p.name`);
  // Cashiers see prices, never what the shop paid.
  if (user.role === 'cashier') for (const p of rows) for (const v of p.variants) delete v.cost;
  return rows;
}

async function checkBarcodes(q: Tx, variants: VariantInput[]) {
  const codes = variants.flatMap(v => [v.barcode, ...v.packs.map(p => p.barcode)]).filter((b): b is string => !!b);
  const twice = codes.find((b, i) => codes.indexOf(b) !== i);
  if (twice) throw new Problem(`Barcode ${twice} is used twice on this product.`);
  if (!codes.length) return;
  const own = variants.flatMap(v => (v.id ? [v.id] : []));
  const [clash] = await q(`select p.name, x.barcode from (select id as variant_id, barcode from variants union all select variant_id, barcode from packs) x
    join variants v on v.id = x.variant_id join products p on p.id = v.product_id
    where not v.archived and x.barcode = any($1::text[]) and not (x.variant_id = any($2::uuid[])) limit 1`, [codes, own]);
  if (clash) throw new Problem(`Barcode ${clash.barcode} already belongs to ${clash.name}.`, 409);
}

async function savePacks(q: Tx, variantId: string, packs: VariantInput['packs']) {
  const old = await q('select id, name, qty from packs where variant_id = $1', [variantId]);
  const keep: string[] = [];
  for (const p of packs) {
    const same = old.find(o => o.name === p.name && o.qty === p.qty && !keep.includes(o.id));
    if (same) await q('update packs set price = $2, barcode = $3 where id = $1', [same.id, p.price, p.barcode]);
    keep.push(same?.id ?? (await q('insert into packs (variant_id, name, qty, barcode, price) values ($1,$2,$3,$4,$5) returning id', [variantId, p.name, p.qty, p.barcode, p.price]))[0].id);
  }
  await q('delete from packs where variant_id = $1 and not (id = any($2::uuid[]))', [variantId, keep]);
}

export async function saveProduct(q: Tx, user: User, p: ProductInput, existing?: string): Promise<string> {
  await checkBarcodes(q, p.variants);
  let productId = existing;
  if (existing) {
    const [old] = await q('select serials from products where id = $1', [existing]);
    if (!old) throw new Problem('That product no longer exists.', 404);
    const stocked = async (where: string, params: unknown[]) => (await q(`select 1 from stock_levels s join variants v on v.id = s.variant_id where v.product_id = $1 and s.qty <> 0 ${where} limit 1`, [existing, ...params])).length > 0;
    if (old.serials !== p.serials && (await stocked('', []))) throw new Problem('Serial tracking can only be switched while the stock is zero.');
    const kept = p.variants.flatMap(v => (v.id ? [v.id] : []));
    if (await stocked('and not v.archived and not (v.id = any($2::uuid[]))', [kept])) throw new Problem('You removed an option that still has stock. Sell it or write it off first.');
    await q('update products set name=$2, category=$3, unit=$4, serials=$5, options=$6, vat_exempt=$7 where id=$1', [existing, p.name, p.category, p.unit, p.serials, JSON.stringify(p.options), p.vatExempt]);
    // Let go of the barcodes first, so two sizes can swap theirs in one save.
    await q('update variants set barcode = null, archived = not (id = any($2::uuid[])) where product_id = $1', [existing, kept]);
  } else {
    [{ id: productId }] = await q('insert into products (name, category, unit, serials, options, vat_exempt) values ($1,$2,$3,$4,$5,$6) returning id', [p.name, p.category, p.unit, p.serials, JSON.stringify(p.options), p.vatExempt]);
  }
  const opening: { variantId: string; qty: number; cost: number; serials: string[] }[] = [];
  for (const [i, v] of p.variants.entries()) {
    let variantId: string;
    if (v.id) {
      variantId = v.id;
      const done = await q('update variants set label=$2, sku=$3, barcode=$4, price=$5, reorder_level=$6, position=$7 where id=$1 and product_id=$8 returning id', [variantId, v.label, v.sku, v.barcode, v.price, v.reorder ?? null, i, productId]);
      if (!done.length) throw new Problem('One of these options no longer exists. Refresh and try again.', 404);
    } else {
      [{ id: variantId }] = await q('insert into variants (product_id, label, sku, barcode, price, reorder_level, position, avg_cost) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id', [productId, v.label, v.sku, v.barcode, v.price, v.reorder ?? null, i, v.openCost ?? 0]);
      if (v.openQty) opening.push({ variantId, qty: v.openQty, cost: v.openCost ?? 0, serials: v.openSerials });
    }
    await savePacks(q, variantId, v.packs);
  }
  if (opening.length) {
    if (!p.branchId) throw new Problem('Choose which branch holds the opening stock.');
    await receive(q, user.id, { branchId: p.branchId, lines: opening, kind: 'opening' });
  }
  return productId!;
}

export async function archiveProduct(q: Tx, productId: string) {
  if ((await q('select 1 from stock_levels s join variants v on v.id = s.variant_id where v.product_id = $1 and s.qty > 0 limit 1', [productId])).length)
    throw new Problem('There is still stock of this product. Sell it or write it off first.');
  await q('update products set archived = true where id = $1', [productId]);
  await q('update variants set archived = true where product_id = $1', [productId]);
}

/** Rows that share a name become one product with options. Rows that cannot be added are listed with the reason, never dropped silently. */
export async function importProducts(q: Tx, user: User, b: z.infer<typeof importInput>) {
  await needBranch(q, b.branchId);
  const names = new Set((await q('select lower(name) as n from products where not archived')).map(r => r.n as string));
  const codes = new Set((await q('select barcode from variants where barcode is not null and not archived union select barcode from packs where barcode is not null')).map(r => r.barcode as string));
  const skipped: { row: number; why: string }[] = [];
  const groups = new Map<string, typeof b.rows>();
  for (const r of b.rows) {
    const key = r.name.toLowerCase(), group = groups.get(key) ?? [];
    const why = names.has(key) ? `${r.name} is already in your products`
      : r.barcode && codes.has(r.barcode) ? `Barcode ${r.barcode} is used more than once`
      : group.some(x => x.label.toLowerCase() === r.label.toLowerCase()) ? `${`${r.name} ${r.label}`.trim()} is listed twice` : null;
    if (why) { skipped.push({ row: r.row, why }); continue; }
    if (r.barcode) codes.add(r.barcode);
    groups.set(key, [...group, r]);
  }
  for (const g of groups.values()) {
    await saveProduct(q, user, {
      name: g[0].name, category: g[0].category, unit: g[0].unit, serials: false, options: g.length > 1 || g[0].label ? ['Option'] : [], vatExempt: false, branchId: b.branchId,
      variants: g.map(r => ({ label: r.label, sku: r.sku, barcode: r.barcode || null, price: r.price, reorder: r.reorder, openQty: r.qty || null, openCost: r.cost, openSerials: [], packs: [] })),
    });
  }
  return { products: groups.size, items: b.rows.length - skipped.length, skipped };
}
