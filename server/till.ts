import { z } from 'zod';
import { Problem, touch, type Db, type Tx } from './db.ts';
import type { User } from './auth.ts';
import { alert, needBranch } from './stock.ts';
import { closeShift, openShift, pay, recordSale, shopRules } from './sales.ts';
import { cents, currency, id, lira, method, name, qty, serialList, text, time } from './fields.ts';

const money = z.number().int().min(-1e14).max(1e14);
const payloads = {
  open: z.object({ id, usd: cents, lbp: lira, at: time }),
  sale: z.object({
    id, receiptNo: text(40).min(1), shiftId: id.nullish(), customerId: id.nullish(), soldAt: time, rate: z.number().positive().max(1e9), discount: cents,
    lines: z.array(z.object({ variantId: id, packId: id.nullish(), count: qty, unitPrice: cents, discount: cents, serials: serialList.default([]) })).min(1).max(500),
    payments: z.array(z.object({ method, currency, amount: money })).max(20),
  }),
  drawer: z.object({ shiftId: id, currency, amount: money, note: name, at: time }),
  account: z.object({ shiftId: id.nullish(), customerId: id, method: z.enum(['cash', 'card']), currency, amount: money.positive(), at: time }),
  customer: z.object({ id, name, phone: text(40).default('') }),
  close: z.object({ id, usd: cents, lbp: lira, at: time }),
};
export const syncInput = z.object({
  deviceId: id,
  events: z.array(z.object({ id, type: z.enum(['open', 'sale', 'drawer', 'account', 'customer', 'close']), payload: z.unknown() })).max(100),
});
type TillEvent = z.infer<typeof syncInput>['events'][number];

export async function registerTill(q: Tx, deviceId: string, branchId: string): Promise<{ code: string }> {
  await needBranch(q, branchId);
  const [old] = await q('update devices set branch_id = $2 where id = $1 returning code', [deviceId, branchId]);
  if (old) return old;
  const [{ n }] = await q('update shops set next_device = next_device + 1 returning next_device - 1 as n');
  return (await q('insert into devices (id, branch_id, code) values ($1,$2,$3) returning code', [deviceId, branchId, `T${n}`]))[0];
}

async function apply(q: Tx, user: User, e: TillEvent, till: { deviceId: string; branchId: string }) {
  const shift = async (s?: string | null) => (s ? ((await q('select id from shifts where id = $1', [s]))[0]?.id ?? null) : null);
  switch (e.type) {
    case 'open': return openShift(q, user, { ...payloads.open.parse(e.payload), ...till });
    case 'close': return closeShift(q, user, payloads.close.parse(e.payload));
    case 'sale': { const s = payloads.sale.parse(e.payload); return recordSale(q, user, { ...s, ...till, shiftId: await shift(s.shiftId) }); }
    case 'customer': { const s = payloads.customer.parse(e.payload); return q('insert into customers (id, name, phone) values ($1,$2,$3)', [s.id, s.name, s.phone]); }
    case 'drawer': {
      const s = payloads.drawer.parse(e.payload);
      return pay(q, user, { kind: 'drawer', method: 'cash', currency: s.currency, amount: s.amount, note: s.note, shift: s.shiftId, rate: (await shopRules(q)).rate, at: s.at });
    }
    case 'account': {
      const s = payloads.account.parse(e.payload);
      return pay(q, user, { kind: 'account', method: s.method, currency: s.currency, amount: s.amount, customer: s.customerId, shift: await shift(s.shiftId), rate: (await shopRules(q)).rate, at: s.at });
    }
  }
}

/** Takes everything a till saved while it was offline, in order. Sending the same thing twice is safe. */
export async function syncTill(db: Db, user: User, b: z.infer<typeof syncInput>) {
  const [device] = await db.shop(user.shopId, q => q('update devices set last_seen = now() where id = $1 returning branch_id', [b.deviceId]));
  if (!device) throw new Problem('This till is not set up yet. Reload the till to set it up.', 404);
  const till = { deviceId: b.deviceId, branchId: device.branch_id as string };
  const results: { id: string; ok: boolean; error?: string }[] = [];
  for (const e of b.events) {
    try {
      await db.shop(user.shopId, async q => {
        if ((await q('select 1 from till_events where id = $1 and error is null', [e.id])).length) return;
        await apply(q, user, e, till);
        await q('insert into till_events (id, device_id, type, payload) values ($1,$2,$3,$4) on conflict (id) do update set error = null', [e.id, b.deviceId, e.type, JSON.stringify(e.payload)]);
        await touch(q);
      });
      results.push({ id: e.id, ok: true });
    } catch (err) {
      const known = err instanceof Problem || err instanceof z.ZodError;
      // Codes starting with 22 or 23 mean the sale itself does not fit. Anything else is the server in trouble: the till keeps the sale and tries again.
      if (!known && !/^2[23]/.test((err as { code?: string }).code ?? '')) throw err;
      if (!known) console.error(err);
      const why = err instanceof Problem ? err.message : err instanceof z.ZodError ? `Unreadable value: ${err.issues[0].path.join('.')}` : 'The server could not record it.';
      // Keep what was sent even when it cannot be recorded, and tell the owner, so no sale ever disappears.
      await db.shop(user.shopId, async q => {
        const seen = (await q('select 1 from till_events where id = $1', [e.id])).length;
        await q('insert into till_events (id, device_id, type, payload, error) values ($1,$2,$3,$4,$5) on conflict (id) do update set error = excluded.error', [e.id, b.deviceId, e.type, JSON.stringify(e.payload ?? null), why]);
        if (!seen) await alert(q, 'till_problem', till.branchId, { type: e.type, why, user: user.name }, e.id);
        await touch(q);
      });
      results.push({ id: e.id, ok: false, error: why });
    }
  }
  return results;
}
