import { AlertTriangle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Currency, Method } from '../../../shared/money.ts';
import { api, clock, dateTime, go, longDay, money, num, t, usd, useData, weekday, type Me } from '../core.ts';
import { Empty, Link, Problem } from '../ui.tsx';
import { SaleModal } from './sales.tsx';

interface Alert { id: number; kind: string; data: Record<string, any>; ref: string | null; at: string; branch: string | null }
interface Dashboard {
  sales: number; profit: number; discounts: number; receipts: number; returns: number; lastWeek: number; stockValue: number;
  hours: { hour: number; sales: number; receipts: number }[];
  branches: { id: string; name: string; sales: number; profit: number; receipts: number; open: number }[];
  money: { method: Method; currency: Currency; amount: number; cents: number }[];
  roll: { id: string; receipt: string; total: number; at: string; originalId: string | null; branch: string; user: string; lines: { name: string; pack: string; count: number; total: number }[] }[];
  alerts: Alert[];
  reorder: { id: string; name: string; level: number; qty: number; sold28: number }[];
  tills: { code: string; branch: string; lastSeen: string }[];
}

/** Says what happened in one plain sentence. */
function explain({ kind, data: d }: Alert): string {
  switch (kind) {
    case 'discount': return t('{user} gave {percent}% off ({amount}) on receipt {receipt}.', { ...d, amount: usd(d.off) });
    case 'cash_gap': return d.gap < 0 ? t('The drawer {user} closed is {amount} short.', { ...d, amount: usd(-d.gap) }) : t('The drawer {user} closed has {amount} too much.', { ...d, amount: usd(d.gap) });
    case 'count_short': return d.items > 1 ? t('A stock count found {items} products short, worth {amount}. The first is {name}.', { ...d, amount: usd(-d.value) }) : t('A stock count found {name} short, worth {amount}.', { ...d, amount: usd(-d.value) });
    case 'below_zero': return t('{name} was sold when none were left. The stock now says {left}.', d);
    case 'below_cost': return t('{name} was sold for {sold}, less than its cost of {cost}.', { name: d.name, sold: usd(d.sold), cost: usd(d.cost) });
    case 'serial_missing': return t('{user} sold {name} without its serial number, on receipt {receipt}.', d);
    case 'serial_conflict': return t('{name} with serial {serial} was sold, but that serial was not in stock here.', d);
    case 'payment_gap': return t('Receipt {receipt} by {user} does not add up: it is out by {amount}.', { ...d, amount: usd(Math.abs(d.gap)) });
    case 'refund': return t('{user} returned {amount} from receipt {receipt}.', { ...d, amount: usd(d.value) });
    case 'written_off': return t('{qty} × {name} taken out of stock, worth {amount}: {note}', { ...d, amount: usd(d.value) });
    case 'till_problem': return t('The till could not record something {user} did: {why}', { ...d, why: t(d.why) });
    default: return kind;
  }
}
const SERIOUS = new Set(['cash_gap', 'count_short', 'till_problem', 'serial_conflict', 'payment_gap']);

export function Today({ me }: { me: Me }) {
  const { data: d, error } = useData<Dashboard>('/dashboard');
  const [sale, setSale] = useState<string | null>(null);
  if (!d) return <Problem text={error} />;
  const change = d.lastWeek > 0 ? Math.round(((d.sales - d.lastWeek) * 100) / d.lastWeek) : null;
  const day = weekday(Date.now());
  const seen = (ids: number[]) => void api('POST', '/alerts/seen', { ids });

  return (
    <div className="today">
      <div className="today-main">
        <header className="today-head">
          <p className="date">{longDay(Date.now())}</p>
          <h1>{d.receipts ? t('{sales} sold today. {profit} of it is profit.', { sales: usd(d.sales), profit: usd(d.profit) }) : t('No sales yet today.')}</h1>
          <p className="compare">
            {change !== null && (change === 0 ? t('The same as last {day} by this time.', { day }) : change > 0 ? t('{n}% more than last {day} by this time.', { n: change, day }) : t('{n}% less than last {day} by this time.', { n: -change, day }))}{' '}
            {d.receipts > 0 && t('{n} receipts, {average} on average.', { n: num(d.receipts), average: usd(Math.round((d.sales + d.returns) / d.receipts)) })}
          </p>
        </header>

        {!d.roll.length && !d.stockValue && <section className="start"><h2>{t('Start here')}</h2><p className="calm">{t('Add your products, then open the till and sell. Everything on this page fills itself in.')}</p><div className="row"><Link to="/products" className="button primary">{t('Add products')}</Link>{me.user.role === 'owner' && <Link to="/settings" className="button">{t('Add staff and branches')}</Link>}</div></section>}

        <section aria-labelledby="attention">
          <div className="section-head"><h2 id="attention">{t('Needs your attention')}</h2>{d.alerts.length > 1 && <button type="button" className="quiet" onClick={() => seen(d.alerts.map(a => a.id))}>{t('Clear all')}</button>}</div>
          {d.alerts.length ? <ul className="alerts">{d.alerts.map(a => (
            <li key={a.id} data-serious={SERIOUS.has(a.kind)}>
              <AlertTriangle size={18} aria-hidden />
              <div><p>{explain(a)}</p><small>{[a.branch, dateTime(a.at)].filter(Boolean).join(', ')}</small></div>
              {a.ref && !['cash_gap', 'count_short', 'till_problem'].includes(a.kind) && <button type="button" className="button small" onClick={() => setSale(a.ref)}>{t('See receipt')}</button>}
              {a.kind === 'cash_gap' && <button type="button" className="button small" onClick={() => go('/cash')}>{t('See drawer')}</button>}
              <button type="button" className="quiet" onClick={() => seen([a.id])}>{t('Done')}</button>
            </li>))}</ul>
            : <p className="calm">{t('Nothing right now. Big discounts, missing cash and missing stock show up here.')}</p>}
        </section>

        <section aria-labelledby="hours"><h2 id="hours">{t('Sales by hour')}</h2><Hours hours={d.hours} /></section>

        <section aria-labelledby="branches"><h2 id="branches">{t('Branches')}</h2>
          <table><thead><tr><th>{t('Branch')}</th><th className="n">{t('Sold')}</th><th className="n">{t('Profit')}</th><th className="n wide-only">{t('Receipts')}</th><th>{t('Till')}</th></tr></thead>
            <tbody>{d.branches.map(b => { const till = d.tills.find(x => x.branch === b.name); return <tr key={b.id}><td><b>{b.name}</b></td><td className="n">{usd(b.sales)}</td><td className="n">{usd(b.profit)}</td><td className="n wide-only">{num(b.receipts)}</td><td>{b.open ? t('Open, last heard {time}', { time: till ? clock(till.lastSeen) : '' }) : t('Closed')}</td></tr>; })}</tbody></table>
          {d.money.length > 0 && <p className="paid">{t('Taken today:')} {d.money.map(m => `${money(m.amount, m.currency)} ${t(m.method === 'cash' ? 'in cash' : m.method === 'card' ? 'by card' : 'on account')}`).join(', ')}.</p>}
        </section>

        <section aria-labelledby="order"><div className="section-head"><h2 id="order">{t('Time to reorder')}</h2><Link to="/stock" className="quiet">{t('Receive stock')}</Link></div>
          {d.reorder.length ? <table><thead><tr><th>{t('Product')}</th><th className="n">{t('Left')}</th><th className="n wide-only">{t('Reorder at')}</th><th className="n">{t('Sold in 4 weeks')}</th></tr></thead>
            <tbody>{d.reorder.map(r => <tr key={r.id}><td>{r.name}</td><td className="n"><b>{num(r.qty)}</b></td><td className="n wide-only">{num(r.level)}</td><td className="n">{num(r.sold28)}</td></tr>)}</tbody></table>
            : <p className="calm">{t('Nothing is low. Set a reorder level on a product to hear about it here.')}</p>}
          <p className="paid">{t('Your stock is worth {amount} at what you paid for it.', { amount: usd(d.stockValue) })}</p>
        </section>
      </div>
      <Roll sales={d.roll} shop={me.shop.name} onOpen={setSale} />
      {sale && <SaleModal id={sale} me={me} onClose={() => setSale(null)} />}
    </div>
  );
}

function Hours({ hours }: { hours: Dashboard['hours'] }) {
  const [on, setOn] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  if (!hours.length) return <p className="calm">{t('The first sale of the day starts this chart.')}</p>;
  const from = Math.min(8, hours[0].hour), to = Math.max(20, hours.at(-1)!.hour);
  const all = Array.from({ length: to - from + 1 }, (_, i) => hours.find(h => h.hour === from + i) ?? { hour: from + i, sales: 0, receipts: 0 });
  const peak = Math.max(...all.map(h => h.sales), 1), best = all.find(h => h.sales === peak);
  const span = (h: number) => `${String(h).padStart(2, '0')}:00`;
  if (table) return <><table><thead><tr><th>{t('Hour')}</th><th className="n">{t('Sold')}</th><th className="n">{t('Receipts')}</th></tr></thead><tbody>{all.map(h => <tr key={h.hour}><td>{span(h.hour)}</td><td className="n">{usd(h.sales)}</td><td className="n">{h.receipts}</td></tr>)}</tbody></table><button type="button" className="quiet" onClick={() => setTable(false)}>{t('Show as chart')}</button></>;
  return (
    <>
      <div className="hours" role="img" aria-label={t('Sales by hour. The best hour was {hour} with {amount}.', { hour: span(best!.hour), amount: usd(peak) })} onPointerLeave={() => setOn(null)}>
        {all.map(h => (
          <div key={h.hour} className="hour" onPointerEnter={() => setOn(h.hour)} onPointerDown={() => setOn(h.hour)}>
            {(on === h.hour || (on === null && h === best)) && <span className="tip" data-on={on === h.hour}>{usd(h.sales)}{on === h.hour && <small>{t('{n} receipts', { n: h.receipts })}</small>}</span>}
            <i style={{ height: `${Math.max(0, (h.sales / peak) * 100)}%` }} data-dim={on !== null && on !== h.hour} />
            <small>{h.hour}</small>
          </div>))}
      </div>
      <button type="button" className="quiet" onClick={() => setTable(true)}>{t('Show as table')}</button>
    </>
  );
}

/** The day's receipts on one strip of paper. A new sale prints in at the top. */
function Roll({ sales, shop, onOpen }: { sales: Dashboard['roll']; shop: string; onOpen: (id: string) => void }) {
  const known = useRef<Set<string> | null>(null);
  const fresh = known.current ? sales.filter(s => !known.current!.has(s.id)).map(s => s.id) : [];
  useEffect(() => { known.current = new Set(sales.map(s => s.id)); }, [sales]);
  return (
    <aside className="roll-wrap" aria-label={t('Latest sales')}>
      <div className="roll-slot" aria-hidden />
      <div className="roll">
        <p className="roll-shop">{shop}</p>
        {sales.length ? <ol aria-live="polite">{sales.map(s => (
          <li key={s.id} data-fresh={fresh.includes(s.id)}>
            <button type="button" onClick={() => onOpen(s.id)}>
              <span className="roll-top"><span>{longDay(s.at) === longDay(Date.now()) ? clock(s.at) : dateTime(s.at)}</span><span>{s.branch}</span></span>
              {s.originalId && <span className="roll-return">{t('Return')}</span>}
              {s.lines.slice(0, 4).map((l, i) => <span className="roll-line" key={i}><span>{l.count !== 1 && <>{num(l.count)} × </>}{l.name}{l.pack && `, ${l.pack}`}</span><span>{usd(l.total)}</span></span>)}
              {s.lines.length > 4 && <span className="roll-line"><span>{t('and {n} more', { n: s.lines.length - 4 })}</span></span>}
              <span className="roll-total"><span>{s.user}</span><b>{usd(s.total)}</b></span>
            </button>
          </li>))}</ol> : <Empty title={t('Sales print here as they happen.')} />}
      </div>
    </aside>
  );
}
