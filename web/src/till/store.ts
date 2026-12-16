// The till's own memory. Everything needed to sell lives on this device, so the internet is only needed to share it.
import Dexie, { type EntityTable } from 'dexie';
import { useEffect, useState } from 'react';
import { liveQuery } from 'dexie';
import { api, onChange, onHand, type Customer, type Me, type Product, type Serial } from '../core.ts';
import { roundQty, type Payment } from '../../../shared/money.ts';

export interface OutboxRow { seq: number; id: string; type: 'open' | 'sale' | 'drawer' | 'account' | 'customer' | 'close'; payload: any; error?: string }
export interface SoldLine { variantId: string; packId: string | null; name: string; pack: string; count: number; qty: number; unitPrice: number; discount: number; total: number; serials: string[] }
export interface SoldSale { id: string; receiptNo: string; soldAt: string; user: string; customer: string | null; rate: number; gross: number; discount: number; total: number; vat: number; lines: SoldLine[]; payments: Payment[] }
export interface Shift { id: string; openedAt: string; usd: number; lbp: number; user: string; userId: string }
export interface Device { id: string; code: string; branchId: string; shopId: string; receipt: number }

const db = new Dexie('envision-till') as Dexie & { meta: EntityTable<{ key: string; value: any }, 'key'>; outbox: EntityTable<OutboxRow, 'seq'>; sales: EntityTable<SoldSale, 'id'> };
db.version(1).stores({ meta: 'key', outbox: '++seq, id', sales: 'id, soldAt' });

const get = async <T>(key: string) => (await db.meta.get(key))?.value as T | undefined;
const put = (key: string, value: unknown) => db.meta.put({ key, value });

export interface TillState { me?: Me; device?: Device; shift?: Shift; products: Product[]; customers: Customer[]; serials: Serial[]; waiting: number; failed: number; money: { usd: number; lbp: number } }
const read = async (): Promise<TillState> => {
  const [me, device, shift, products, customers, serials, waiting, failed, money] = await Promise.all([
    get<Me>('me'), get<Device>('device'), get<Shift>('shift'), get<Product[]>('products'), get<Customer[]>('customers'), get<Serial[]>('serials'),
    db.outbox.filter(o => !o.error).count(), db.outbox.filter(o => !!o.error).count(), get<{ usd: number; lbp: number }>('drawer')]);
  return { me, device, shift, products: products ?? [], customers: customers ?? [], serials: serials ?? [], waiting, failed, money: money ?? { usd: 0, lbp: 0 } };
};
export function useTill() {
  const [state, set] = useState<TillState | null>(null);
  useEffect(() => { const s = liveQuery(read).subscribe({ next: set, error: e => console.error(e) }); return () => s.unsubscribe(); }, []);
  return state;
}

// Setting up -----------------------------------------------------------------------------------------------------------
/** A till belongs to one shop. Signing in to another shop starts it fresh, but never throws away unsent sales. */
export async function rememberUser(me: Me) {
  const device = await get<Device>('device');
  if (device && device.shopId !== me.shop.id) {
    if (await db.outbox.count()) throw new Error('OTHER_SHOP');
    await db.transaction('rw', db.meta, db.sales, async () => { await db.meta.clear(); await db.sales.clear(); });
  }
  await put('me', me);
}
export async function setupDevice(me: Me, branchId: string) {
  const old = await get<Device>('device'), id = old?.id ?? crypto.randomUUID();
  const { code } = await api<{ code: string }>('POST', '/till/register', { deviceId: id, branchId });
  await put('device', { id, code, branchId, shopId: me.shop.id, receipt: old?.receipt ?? 0 } satisfies Device);
  await refresh();
}

// Sharing with the server ------------------------------------------------------------------------------------------------
let again = false;
/** Sends what is waiting, oldest first, then brings down fresh prices and stock. Only one window does this at a time. */
export async function sync(): Promise<void> {
  if (!navigator.onLine) return;
  const ran = await navigator.locks.request('till-sync', { ifAvailable: true }, async lock => {
    if (!lock) return false;
    const device = await get<Device>('device');
    if (!device) return true;
    for (;;) {
      const batch = (await db.outbox.orderBy('seq').filter(o => !o.error).limit(50).toArray());
      if (!batch.length) break;
      const { results } = await api<{ results: { id: string; ok: boolean; error?: string }[] }>('POST', '/till/sync', { deviceId: device.id, events: batch.map(({ id, type, payload }) => ({ id, type, payload })) });
      await db.transaction('rw', db.outbox, async () => {
        for (const r of results) { const row = batch.find(b => b.id === r.id)!; if (r.ok) await db.outbox.delete(row.seq); else await db.outbox.update(row.seq, { error: r.error ?? 'error' }); }
      });
      if (!results.length) break;
    }
    await refresh();
    return true;
  });
  if (!ran) again = true;
  else if (again) { again = false; await sync(); }
}
export async function retryFailed() { await db.outbox.filter(o => !!o.error).modify(o => { delete o.error; }); await sync(); }

async function refresh() {
  const [products, customers, serials] = await Promise.all([api<Product[]>('GET', '/products'), api<Customer[]>('GET', '/customers'), api<Serial[]>('GET', '/serials')]);
  // If something was sold while this was loading, the copy on this till is newer. The next sync brings both together.
  await db.transaction('rw', db.meta, db.outbox, async () => {
    if (await db.outbox.filter(o => !o.error).count()) return;
    await put('products', products); await put('customers', customers); await put('serials', serials);
  });
}
const quietly = () => void sync().catch(() => {}); // stays in the outbox and goes out next time
export function keepSyncing() {
  quietly();
  let wait: ReturnType<typeof setTimeout>;
  const timer = setInterval(quietly, 15_000), off = onChange(() => { clearTimeout(wait); wait = setTimeout(quietly, 250); });
  window.addEventListener('online', quietly);
  return () => { clearInterval(timer); clearTimeout(wait); off(); window.removeEventListener('online', quietly); };
}

// What happens at the counter: saved here first, sent after -----------------------------------------------------------------
const queue = (type: OutboxRow['type'], payload: object) => db.outbox.add({ id: crypto.randomUUID(), type, payload } as OutboxRow);
const addCash = async (usd: number, lbp: number) => { const d = (await get<{ usd: number; lbp: number }>('drawer')) ?? { usd: 0, lbp: 0 }; await put('drawer', { usd: d.usd + usd, lbp: d.lbp + lbp }); };
const cashIn = (payments: Payment[], c: 'USD' | 'LBP') => payments.filter(p => p.method === 'cash' && p.currency === c).reduce((a, p) => a + p.amount, 0);

export async function openShift(me: Me, usd: number, lbp: number) {
  const id = crypto.randomUUID(), at = new Date().toISOString();
  await db.transaction('rw', db.meta, db.outbox, async () => {
    await put('shift', { id, openedAt: at, usd, lbp, user: me.user.name, userId: me.user.id } satisfies Shift);
    await put('drawer', { usd, lbp });
    await queue('open', { id, usd, lbp, at });
  });
  quietly();
}
export async function closeShift(shift: Shift, usd: number, lbp: number) {
  const expected = await get<{ usd: number; lbp: number }>('drawer');
  await db.transaction('rw', db.meta, db.outbox, async () => { await queue('close', { id: shift.id, usd, lbp, at: new Date().toISOString() }); await db.meta.delete('shift'); await db.meta.delete('drawer'); });
  quietly();
  return expected ?? { usd: 0, lbp: 0 };
}
export async function drawerOut(shift: Shift, currency: 'USD' | 'LBP', amount: number, note: string) {
  await db.transaction('rw', db.meta, db.outbox, async () => { await queue('drawer', { shiftId: shift.id, currency, amount, note, at: new Date().toISOString() }); await addCash(currency === 'USD' ? amount : 0, currency === 'LBP' ? amount : 0); });
  quietly();
}
/** A return is paid out of this drawer too. */
export const cashLeft = (currency: 'USD' | 'LBP', amount: number) => db.transaction('rw', db.meta, () => addCash(currency === 'USD' ? -amount : 0, currency === 'LBP' ? -amount : 0));
export async function addCustomer(name: string, phone: string) {
  const c: Customer = { id: crypto.randomUUID(), name, phone, balance: 0, lastSale: null };
  await db.transaction('rw', db.meta, db.outbox, async () => { await queue('customer', { id: c.id, name, phone }); await put('customers', [...((await get<Customer[]>('customers')) ?? []), c]); });
  quietly();
  return c;
}
export async function takeAccountPayment(shift: Shift, customerId: string, currency: 'USD' | 'LBP', amount: number, cents: number) {
  await db.transaction('rw', db.meta, db.outbox, async () => {
    await queue('account', { shiftId: shift.id, customerId, method: 'cash', currency, amount, at: new Date().toISOString() });
    await addCash(currency === 'USD' ? amount : 0, currency === 'LBP' ? amount : 0);
    await put('customers', ((await get<Customer[]>('customers')) ?? []).map(c => (c.id === customerId ? { ...c, balance: c.balance - cents } : c)));
  });
  quietly();
}

export type NewSale = Omit<SoldSale, 'id' | 'receiptNo' | 'soldAt' | 'user'> & { customerId: string | null; saleDiscount: number; lineDiscounts: number[] };
/** The sale is safe on this device before the receipt shows. Sending it is a separate step that can wait for hours. */
export async function saveSale(me: Me, shift: Shift, s: NewSale): Promise<SoldSale> {
  const sold = await db.transaction('rw', db.meta, db.outbox, db.sales, async () => {
    const device = (await get<Device>('device'))!, receipt = device.receipt + 1;
    await put('device', { ...device, receipt });
    const { customerId, saleDiscount, lineDiscounts, ...shown } = s;
    const sale: SoldSale = { ...shown, id: crypto.randomUUID(), receiptNo: `${device.code}-${String(receipt).padStart(5, '0')}`, soldAt: new Date().toISOString(), user: me.user.name };
    await db.sales.add(sale);
    await queue('sale', { id: sale.id, receiptNo: sale.receiptNo, shiftId: shift.id, customerId, soldAt: sale.soldAt, rate: s.rate, discount: saleDiscount, payments: s.payments,
      lines: s.lines.map((l, i) => ({ variantId: l.variantId, packId: l.packId, count: l.count, unitPrice: l.unitPrice, discount: lineDiscounts[i], serials: l.serials })) });
    // Show the new stock straight away, online or not.
    const products = (await get<Product[]>('products')) ?? [], taken = new Map<string, number>();
    for (const l of s.lines) taken.set(l.variantId, (taken.get(l.variantId) ?? 0) + l.qty);
    await put('products', products.map(p => (p.variants.some(v => taken.has(v.id)) ? { ...p, variants: p.variants.map(v => (taken.has(v.id) ? { ...v, stock: { ...v.stock, [device.branchId]: roundQty(onHand(v, device.branchId) - taken.get(v.id)!) } } : v)) } : p)));
    const gone = new Set(s.lines.flatMap(l => l.serials.map(x => `${l.variantId} ${x}`)));
    if (gone.size) await put('serials', ((await get<Serial[]>('serials')) ?? []).filter(x => !gone.has(`${x.variantId} ${x.serial}`)));
    const credit = s.payments.filter(p => p.method === 'credit').reduce((a, p) => a + p.amount, 0);
    if (credit) await put('customers', ((await get<Customer[]>('customers')) ?? []).map(c => (c.id === customerId ? { ...c, balance: c.balance + credit } : c)));
    await addCash(cashIn(s.payments, 'USD'), cashIn(s.payments, 'LBP'));
    return sale;
  });
  quietly();
  void db.sales.orderBy('soldAt').reverse().offset(300).primaryKeys().then(old => db.sales.bulkDelete(old));
  return sold;
}
export const recentSales = () => db.sales.orderBy('soldAt').reverse().limit(50).toArray();
export const unsent = () => db.outbox.count();
