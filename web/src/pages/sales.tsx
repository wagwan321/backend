import { useState } from 'react';
import { toCents, type Currency, type Method } from '../../../shared/money.ts';
import { api, clock, dateTime, money, num, readNumber, sum, t, today, usd, useData, type Me, type SaleDetail, type SaleRow } from '../core.ts';
import { Modal, onSubmit, Problem, Switch, toast, useSave } from '../ui.tsx';

export const methodName = (m: { method: Method; currency: Currency }) => t(m.method === 'card' ? 'Card' : m.method === 'credit' ? 'On account' : m.currency === 'USD' ? 'Cash, dollars' : 'Cash, lira');

export function Sales({ me }: { me: Me }) {
  const [day, setDay] = useState(today()), [search, setSearch] = useState(''), [branch, setBranch] = useState(''), [open, setOpen] = useState<string | null>(null);
  const query = new URLSearchParams({ ...(day && { day }), ...(search.trim() && { search: search.trim() }), ...(branch && { branch }) });
  const { data, error } = useData<SaleRow[]>(`/sales?${query}`);
  return (
    <>
      <header className="page-head"><h1>{t('Sales')}</h1></header>
      <div className="filters">
        <input type="search" aria-label={t('Search sales')} placeholder={t('Receipt, product, serial or customer')} value={search} onChange={e => setSearch(e.target.value)} />
        <input type="date" aria-label={t('Day')} value={day} max={today()} onChange={e => setDay(e.target.value)} />
        <button type="button" className="button small" onClick={() => setDay(day ? '' : today())}>{day ? t('All days') : t('Today')}</button>
        {me.branches.length > 1 && <select aria-label={t('Branch')} value={branch} onChange={e => setBranch(e.target.value)}><option value="">{t('All branches')}</option>{me.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}
        {data && <p className="count">{t('{n} receipts, {amount}', { n: num(data.length), amount: usd(sum(data.map(s => s.total))) })}</p>}
      </div>
      <Problem text={error} />
      {data && (data.length ? <table className="rows"><thead><tr><th>{t('Receipt')}</th><th>{t('When')}</th><th className="wide-only">{t('What')}</th><th className="wide-only">{t('Branch')}</th><th className="wide-only">{t('Who')}</th><th className="n">{t('Total')}</th>{data[0].cogs !== undefined && <th className="n wide-only">{t('Profit')}</th>}</tr></thead>
        <tbody>{data.map(s => <tr key={s.id}><td><button type="button" className="name" onClick={() => setOpen(s.id)}>{s.receipt}</button>{s.originalId && <small className="low">{t('Return')}</small>}</td><td>{day ? clock(s.at) : dateTime(s.at)}</td><td className="wide-only clip">{s.items}</td><td className="wide-only">{s.branch}</td><td className="wide-only">{s.user}</td><td className="n"><b>{usd(s.total)}</b></td>{s.cogs !== undefined && <td className="n wide-only">{usd(s.total - s.vat - s.cogs)}</td>}</tr>)}</tbody></table>
        : <p className="calm">{search ? t('Nothing matches. Try all days, or fewer words.') : t('No sales on this day.')}</p>)}
      {open && <SaleModal id={open} me={me} onClose={() => setOpen(null)} />}
    </>
  );
}

export interface Refunded { amount: number; currency: Currency; method: Method }
interface ReturnProps { me: Me; onClose: () => void; shiftId?: string | null; onRefund?: (r: Refunded) => Promise<unknown> }

export function SaleModal({ id, ...props }: ReturnProps & { id: string }) {
  const { onClose } = props;
  const { data: s, error } = useData<SaleDetail>(`/sales/${id}`);
  const [returning, setReturning] = useState(false);
  if (!s) return <Modal title={t('Receipt')} onClose={onClose}><Problem text={error} /></Modal>;
  const canReturn = !s.originalId && s.lines.some(l => l.count > l.returned);
  if (returning) return <Return sale={s} {...props} />;
  return (
    <Modal title={s.originalId ? t('Return {receipt}', { receipt: s.receipt }) : t('Receipt {receipt}', { receipt: s.receipt })} onClose={onClose} footer={canReturn ? <button type="button" className="button" onClick={() => setReturning(true)}>{t('Return items')}</button> : undefined}>
      <p className="lead">{[dateTime(s.at), s.branch, s.user, s.customer].filter(Boolean).join(', ')}</p>
      <table><tbody>{s.lines.map(l => <tr key={l.id}><td>{num(Math.abs(l.count))} × {l.name}{l.pack && `, ${l.pack}`}{l.serials.length > 0 && <small>{l.serials.join(', ')}</small>}{l.discount > 0 && <small>{t('{amount} off', { amount: usd(l.discount) })}</small>}{l.returned > 0 && <small className="low">{t('{n} returned', { n: num(l.returned) })}</small>}</td><td className="n">{usd(l.total)}</td></tr>)}</tbody></table>
      <dl className="totals">
        {s.discount > 0 && <><dt>{t('Discount')}</dt><dd>{usd(s.discount)}</dd></>}
        <dt><b>{t('Total')}</b></dt><dd><b>{usd(s.total)}</b></dd>
        {s.vat !== 0 && <><dt>{t('VAT inside the total')}</dt><dd>{usd(s.vat)}</dd></>}
        {s.cogs !== undefined && <><dt>{t('Profit')}</dt><dd>{usd(s.total - s.vat - s.cogs)}</dd></>}
        {s.payments.map((p, i) => <div key={i}><dt>{p.amount < 0 && !s.originalId ? t('Change') : methodName(p)}</dt><dd>{money(p.amount, p.currency)}</dd></div>)}
      </dl>
      {Date.parse(s.syncedAt) - Date.parse(s.at) > 120_000 && <p className="hint">{t('Sold offline, and sent in at {time}.', { time: dateTime(s.syncedAt) })}</p>}
    </Modal>
  );
}

function Return({ sale, me, shiftId, onClose, onRefund }: ReturnProps & { sale: SaleDetail }) {
  const left = sale.lines.filter(l => l.count > l.returned);
  const [counts, setCounts] = useState<Record<string, string>>({}), [serials, setSerials] = useState<Record<string, string[]>>({});
  const main = sale.payments.filter(p => p.amount > 0).sort((a, b) => toCents(b, sale.rate) - toCents(a, sale.rate))[0];
  const ways = [{ method: 'cash', currency: 'USD' }, { method: 'cash', currency: 'LBP' }, { method: 'card', currency: 'USD' }, ...(sale.customerId && me.shop.features.credit ? [{ method: 'credit', currency: 'USD' }] : [])] as { method: Method; currency: Currency }[];
  const [way, setWay] = useState(() => Math.max(0, ways.findIndex(w => main && w.method === main.method && w.currency === main.currency)));
  const [restock, setRestock] = useState(true);
  const { busy, error, save } = useSave();
  const submit = () => save(async () => {
    const lines = left.flatMap(l => {
      const count = l.serials.length ? (serials[l.id]?.length ?? 0) : (readNumber(counts[l.id] ?? '') ?? 0);
      return count > 0 ? [{ lineId: l.id, count, serials: serials[l.id] }] : [];
    });
    if (!lines.length) throw new Error(t('Enter how many came back.'));
    const r = await api('POST', `/sales/${sale.id}/refund`, { lines, ...ways[way], restock, shiftId: shiftId ?? null });
    await onRefund?.({ amount: r.amount, currency: r.currency, method: ways[way].method });
    toast(t('Give back {amount}', { amount: money(r.amount, r.currency) })); onClose();
  });
  return (
    <Modal title={t('Return from {receipt}', { receipt: sale.receipt })} onClose={onClose} footer={<><Problem text={error} /><button form="return" className="button primary" disabled={busy}>{t('Take back and refund')}</button></>}>
      <form id="return" onSubmit={onSubmit(submit)}>
        <table className="edit-rows"><thead><tr><th>{t('Product')}</th><th>{t('Came back')}</th></tr></thead><tbody>{left.map(l => <tr key={l.id}><td>{l.name}<small>{t('{n} can be returned', { n: num(l.count - l.returned) })}</small></td>
          <td>{l.serials.length ? <div className="ticks">{l.serials.filter(x => !l.returnedSerials.includes(x)).map(x => <label key={x}><input type="checkbox" checked={serials[l.id]?.includes(x) ?? false} onChange={e => setSerials({ ...serials, [l.id]: e.target.checked ? [...(serials[l.id] ?? []), x] : serials[l.id].filter(y => y !== x) })} /><span>{x}</span></label>)}</div>
            : <span className="with-button"><input aria-label={`${t('Came back')} ${l.name}`} inputMode="decimal" value={counts[l.id] ?? ''} onChange={e => setCounts({ ...counts, [l.id]: e.target.value })} /><button type="button" className="button small" onClick={() => setCounts({ ...counts, [l.id]: String(l.count - l.returned) })}>{t('All')}</button></span>}</td></tr>)}</tbody></table>
        <fieldset className="chips"><legend>{t('Give the money back by')}</legend>{ways.map((w, i) => <label key={i}><input type="radio" name="way" checked={way === i} onChange={() => setWay(i)} /><span>{methodName(w)}</span></label>)}</fieldset>
        <Switch label={t('Put it back on the shelf')} hint={t('Switch off if it is damaged. It then counts as a loss.')} checked={restock} onChange={setRestock} />
      </form>
    </Modal>
  );
}
