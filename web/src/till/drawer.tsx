import { useEffect, useState } from 'react';
import { lbpToCents, type Currency } from '../../../shared/money.ts';
import { api, dateTime, go, lbp, num, readCents, readNumber, t, usd, type Me, type SaleRow } from '../core.ts';
import { SaleModal } from '../pages/sales.tsx';
import { Field, Modal, onSubmit, Problem, toast, useSave } from '../ui.tsx';
import { cashLeft, closeShift, drawerOut, openShift, recentSales, takeAccountPayment, type SoldSale, type TillState } from './store.ts';

const whole = (s: string) => { const n = s.trim() ? readNumber(s) : 0; return n === null ? null : Math.round(n); };
const centsOrZero = (s: string) => (s.trim() ? readCents(s) : 0);

export function OpenDrawer({ me }: { me: Me }) {
  const [dollars, setDollars] = useState(''), [lira, setLira] = useState(''), { busy, error, save } = useSave();
  const submit = () => save(async () => {
    const a = centsOrZero(dollars), b = whole(lira);
    if (a === null || b === null || a < 0 || b < 0) throw new Error(t('One of the amounts is not a number.'));
    await openShift(me, a, b);
  });
  return <Modal title={t('Open the cash drawer')} onClose={() => go('/')} footer={<><Problem text={error} /><button form="open" className="button primary big" disabled={busy}>{t('Start selling')}</button></>}>
    <p className="lead">{t('Count what is in the drawer now, {name}. At the end of the day we compare.', { name: me.user.name })}</p>
    <form id="open" className="two keep" onSubmit={onSubmit(submit)}><Field label={t('Dollars')}>{id => <input id={id} className="huge" inputMode="decimal" placeholder="0" value={dollars} onChange={e => setDollars(e.target.value)} />}</Field><Field label={t('Lira')}>{id => <input id={id} className="huge" inputMode="numeric" placeholder="0" value={lira} onChange={e => setLira(e.target.value)} />}</Field></form></Modal>;
}

export function CloseDrawer({ till, me, cartOpen, onClose }: { till: TillState; me: Me; cartOpen: boolean; onClose: () => void }) {
  const [dollars, setDollars] = useState(''), [lira, setLira] = useState(''), [done, setDone] = useState<{ gap: number; usd: number; lbp: number } | null>(null), { busy, error, save } = useSave();
  const submit = () => save(async () => {
    const a = centsOrZero(dollars), b = whole(lira);
    if (a === null || b === null || a < 0 || b < 0 || (!dollars.trim() && !lira.trim())) throw new Error(t('Count the drawer and enter both amounts.'));
    const e = await closeShift(till.shift!, a, b);
    setDone({ usd: a - e.usd, lbp: b - e.lbp, gap: a - e.usd + lbpToCents(b - e.lbp, me.shop.rate) });
  });
  if (done) return <Modal title={Math.abs(done.gap) < 100 ? t('The drawer matches.') : done.gap < 0 ? t('The drawer is {amount} short.', { amount: usd(-done.gap) }) : t('The drawer has {amount} too much.', { amount: usd(done.gap) })} onClose={() => go('/')} footer={<button type="button" className="button primary" onClick={() => go('/')}>{t('Done')}</button>}>
    {Math.abs(done.gap) >= 100 && <p className="lead">{t('Dollars {usd}, lira {lbp}. The owner will see this.', { usd: usd(done.usd), lbp: lbp(done.lbp) })}</p>}</Modal>;
  // The cashier counts first and only then sees what was expected, so the count is an honest one.
  return <Modal title={t('Close the cash drawer')} onClose={onClose} footer={<><Problem text={error ?? (cartOpen ? t('There is a sale in progress. Finish or clear it first.') : null)} /><button form="close" className="button primary big" disabled={busy || cartOpen}>{t('Close drawer')}</button></>}>
    <p className="lead">{t('Count everything in the drawer, including what you started with.')}</p>
    <form id="close" className="two keep" onSubmit={onSubmit(submit)}><Field label={t('Dollars')}>{id => <input id={id} className="huge" inputMode="decimal" value={dollars} onChange={e => setDollars(e.target.value)} />}</Field><Field label={t('Lira')}>{id => <input id={id} className="huge" inputMode="numeric" value={lira} onChange={e => setLira(e.target.value)} />}</Field></form></Modal>;
}

export function DrawerOut({ till, me, onClose }: { till: TillState; me: Me; onClose: () => void }) {
  const [kind, setKind] = useState<'out' | 'in' | 'account'>('out'), [amount, setAmount] = useState(''), [currency, setCurrency] = useState<Currency>('USD'), [note, setNote] = useState(''), [customer, setCustomer] = useState('');
  const { busy, error, save } = useSave(), owing = till.customers.filter(c => c.balance > 0);
  const submit = () => save(async () => {
    const n = currency === 'USD' ? readCents(amount) : whole(amount);
    if (!n || n <= 0) throw new Error(t('Enter an amount.'));
    if (kind === 'account') { await takeAccountPayment(till.shift!, customer, currency, n, currency === 'USD' ? n : lbpToCents(n, me.shop.rate)); toast(t('Payment recorded')); }
    else { await drawerOut(till.shift!, currency, kind === 'out' ? -n : n, note); toast(t('Saved')); }
    onClose();
  });
  return <Modal title={t('Cash in or out')} onClose={onClose} footer={<><Problem text={error} /><button form="out" className="button primary" disabled={busy}>{t('Save')}</button></>}>
    <form id="out" onSubmit={onSubmit(submit)}>
      <fieldset className="chips"><legend>{t('What happened?')}</legend>{([['out', 'Took money out'], ['in', 'Put money in'], ...(me.shop.features.credit ? [['account', 'A customer paid their balance']] : [])] as [typeof kind, string][]).map(([k, l]) => <label key={k}><input type="radio" name="kind" checked={kind === k} onChange={() => setKind(k)} /><span>{t(l)}</span></label>)}</fieldset>
      <div className="two"><Field label={t('Amount')}>{id => <input id={id} className="huge" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} />}</Field><Field label={t('In')}>{id => <select id={id} value={currency} onChange={e => setCurrency(e.target.value as Currency)}><option value="USD">{t('Dollars')}</option><option value="LBP">{t('Lira')}</option></select>}</Field></div>
      {kind === 'account' ? <Field label={t('Customer')}>{id => <select id={id} required value={customer} onChange={e => setCustomer(e.target.value)}><option value="">{t('Choose a customer')}</option>{owing.map(c => <option key={c.id} value={c.id}>{c.name}, {usd(c.balance)}</option>)}</select>}</Field>
        : <Field label={t('What for?')}>{id => <input id={id} required value={note} placeholder={kind === 'out' ? t('Paid the water delivery') : t('More change from the safe')} onChange={e => setNote(e.target.value)} />}</Field>}
    </form></Modal>;
}

/** Receipts made on this till work offline. Finding any other receipt, or returning items, needs a connection. */
export function Recent({ me, till, onShow, onClose }: { me: Me; till: TillState; onShow: (s: SoldSale) => void; onClose: () => void }) {
  const [mine, setMine] = useState<SoldSale[]>([]), [search, setSearch] = useState(''), [found, setFound] = useState<SaleRow[] | null>(null), [open, setOpen] = useState<string | null>(null);
  const { busy, error, save } = useSave();
  useEffect(() => { void recentSales().then(setMine); }, []);
  // A cash return leaves this drawer, so the cash expected at closing goes down too.
  if (open) return <SaleModal id={open} me={me} shiftId={till.shift?.id} onClose={onClose} onRefund={async r => { if (r.method === 'cash') await cashLeft(r.currency, r.amount); }} />;
  return <Modal title={t('Receipts')} onClose={onClose}>
    <form className="inline-form" onSubmit={onSubmit(() => save(async () => setFound(await api<SaleRow[]>('GET', `/sales?search=${encodeURIComponent(search.trim())}`))))}><Field label={t('Find a receipt to return items')}>{id => <input id={id} type="search" value={search} placeholder={t('Receipt, product, serial or customer')} onChange={e => { setSearch(e.target.value); if (!e.target.value) setFound(null); }} />}</Field><button className="button" disabled={busy || !search.trim()}>{t('Search')}</button></form>
    <Problem text={error} />
    <ul className="choices">{found ? found.slice(0, 40).map(s => <li key={s.id}><button type="button" onClick={() => setOpen(s.id)}><b>{s.receipt}</b><span>{usd(s.total)}</span><small>{dateTime(s.at)}, {s.items}</small></button></li>)
      : mine.map(s => <li key={s.id}><button type="button" onClick={() => onShow(s)}><b>{s.receiptNo}</b><span>{usd(s.total)}</span><small>{dateTime(s.soldAt)}, {s.lines.map(l => `${num(l.count)} × ${l.name}`).join(', ')}</small></button></li>)}</ul>
    {found?.length === 0 && <p className="calm">{t('Nothing matches. Try fewer words.')}</p>}</Modal>;
}
