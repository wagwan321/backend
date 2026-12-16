import type { Tx } from './db.ts';
import { shopRules } from './sales.ts';

/** Everything the owner's Today screen shows, in one read. "Today" follows the shop's own clock. */
export async function dashboard(q: Tx) {
  const { tz } = await shopRules(q);
  const day = `(s.sold_at at time zone $1)::date`, today = `(now() at time zone $1)::date`;
  const [now] = await q(`select coalesce(sum(total),0) as sales, coalesce(sum(total - vat - cogs),0) as profit, coalesce(sum(discount),0) as discounts,
      count(*) filter (where original_id is null) as receipts, coalesce(-sum(total) filter (where original_id is not null),0) as returns from sales s where ${day} = ${today}`, [tz]);
  const [before] = await q(`select coalesce(sum(total),0) as sales from sales s where ${day} = ${today} - 7 and s.sold_at <= now() - interval '7 days'`, [tz]);
  const hours = await q(`select extract(hour from s.sold_at at time zone $1)::int as hour, sum(total) as sales, count(*) filter (where original_id is null) as receipts
    from sales s where ${day} = ${today} group by 1 order by 1`, [tz]);
  const branches = await q(`select b.id, b.name, coalesce(sum(s.total),0) as sales, coalesce(sum(s.total - s.vat - s.cogs),0) as profit, count(s.id) filter (where s.original_id is null) as receipts,
      (select count(*) from shifts h where h.branch_id = b.id and h.closed_at is null) as open
    from branches b left join sales s on s.branch_id = b.id and ${day} = ${today} group by b.id, b.name order by 3 desc, b.name`, [tz]);
  const money = await q(`select method, currency, sum(amount) as amount, sum(cents) as cents from payments
    where kind in ('sale','refund') and (at at time zone $1)::date = ${today} group by 1, 2 order by 4 desc`, [tz]);
  const roll = await q(`select s.id, s.receipt_no as receipt, s.total, s.sold_at as at, s.original_id as "originalId", b.name as branch, u.name as "user",
      (select json_agg(json_build_object('name', l.name, 'pack', l.pack, 'count', abs(l.count), 'total', l.total) order by l.position) from sale_lines l where l.sale_id = s.id) as lines
    from sales s join branches b on b.id = s.branch_id join users u on u.id = s.user_id order by s.sold_at desc limit 12`);
  const alerts = await q(`select a.id, a.kind, a.data, a.ref, a.at, b.name as branch from alerts a left join branches b on b.id = a.branch_id where not seen order by a.at desc, a.id desc limit 50`);
  const reorder = await q(`select v.id, p.name || case when v.label = '' then '' else ' ' || v.label end as name, v.reorder_level as level, coalesce(sum(s.qty),0) as qty,
      coalesce((select -sum(m.qty) from stock_moves m where m.variant_id = v.id and m.kind in ('sale','return') and m.at > now() - interval '28 days'), 0) as "sold28"
    from variants v join products p on p.id = v.product_id left join stock_levels s on s.variant_id = v.id
    where v.reorder_level is not null and not v.archived group by v.id, p.name having coalesce(sum(s.qty),0) <= v.reorder_level
    order by coalesce(sum(s.qty),0) / greatest(v.reorder_level, 1), 2 limit 30`);
  const [stock] = await q(`select round(coalesce(sum(s.qty * v.avg_cost),0)) as value from stock_levels s join variants v on v.id = s.variant_id where s.qty > 0`);
  const tills = await q(`select d.code, b.name as branch, d.last_seen as "lastSeen" from devices d join branches b on b.id = d.branch_id
    where exists (select 1 from shifts h where h.device_id = d.id and h.closed_at is null) order by d.last_seen desc`);
  return { ...now, lastWeek: before.sales, hours, branches, money, roll, alerts, reorder, stockValue: stock.value, tills };
}
