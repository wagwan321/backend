import { Plus } from 'lucide-react';
import { useState } from 'react';
import type { Currency } from '../../../shared/money.ts';
import { api, dateTime, money, num, readCents, readNumber, sum, t, usd, useData, type Customer, type Me } from '../core.ts';
import { Empty, Field, Modal, onSubmit, Problem, toast, useSave } from '../ui.tsx';

export function Customers({ me }: { me: Me }) {
  const { data, error } = useData<Customer[]>('/customers');
  const [search, setSearch] = useState(''), [adding, setAdding] = useState(false), [open, setOpen] = useState<string | null>(null);
  const shown = (data ?? []).filter(c => `${c.name} ${c.phone}`.toLowerCase().includes(search.toLowerCase()));
  const owed = sum((data ?? []).map(c => Math.max(0, c.balance))), who = data?.find(c => c.id === open);
  return (
    <>
      <header className="page-head"><h1>{t('Customers')}</h1><button type="button" className="button primary" onClick={() => setAdding(true)}><Plus size={18} aria-hidden />{t('Add customer')}</button></header>
      <Problem text={error} />
      {data && !data.length ? <Empty title={t('No customers yet')}><p>{t('Add the people who buy on account, or add them at the till.')}</p></Empty> : data && <>
        <div className="filters"><input type="search" aria-label={t('Search customers')} placeholder={t('Name or phone')} value={search} onChange={e => setSearch(e.target.value)} /><p className="count">{t('{amount} owed to you', { amount: usd(owed) })}</p></div>
        <table className="rows"><thead><tr><th>{t('Name')}</th><th>{t('Phone')}</th><th className="wide-only">{t('Last sale')}</th><th className="n">{t('Owes')}</th></tr></thead>
          <tbody>{shown.map(c => <tr key={c.id}><td><button type="button" className="name" onClick={() => setOpen(c.id)}>{c.name}</button></td><td><bdi>{c.phone}</bdi></td><td className="wide-only">{c.lastSale && dateTime(c.lastSale)}</td><td className="n"><b data-low={c.balance > 0}>{usd(c.balance)}</b></td></tr>)}</tbody></table>
      </>}
      {adding && <Add onClose={() => setAdding(false)} />}
      {who && <Account who={who} rate={me.shop.rate} onClose={() => setOpen(null)} />}
    </>
  );
}

function Add({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState(''), [phone, setPhone] = useState(''), [owes, setOwes] = useState('');
  const { busy, error, save } = useSave();
  const submit = () => save(async () => { await api('POST', '/customers', { name, phone, owes: readCents(owes) ?? 0 }); toast(t('{name} added', { name })); onClose(); });
  return <Modal title={t('Add customer')} onClose={onClose} footer={<><Problem text={error} /><button form="customer" className="button primary" disabled={busy}>{t('Add customer')}</button></>}>
    <form id="customer" onSubmit={onSubmit(submit)}><Field label={t('Name')}>{id => <input id={id} required value={name} onChange={e => setName(e.target.value)} />}</Field><Field label={t('Phone')}>{id => <input id={id} type="tel" value={phone} onChange={e => setPhone(e.target.value)} />}</Field>
      <Field label={`${t('Already owes you')} ($)`} hint={t('From your old book or system. Leave empty if nothing.')}>{id => <input id={id} inputMode="decimal" value={owes} onChange={e => setOwes(e.target.value)} />}</Field></form></Modal>;
}

interface Entry { kind: string; method: string; currency: Currency; amount: number; cents: number; note: string; at: string; receipt: string | null }
function Account({ who, rate, onClose }: { who: Customer; rate: number; onClose: () => void }) {
  const { data } = useData<Entry[]>(`/customers/${who.id}`);
  const [amount, setAmount] = useState(''), [currency, setCurrency] = useState<Currency>('USD');
  const { busy, error, save } = useSave();
  const submit = () => save(async () => {
    const n = currency === 'USD' ? readCents(amount) : readNumber(amount);
    if (!n || n <= 0) throw new Error(t('Enter the amount you received.'));
    await api('POST', `/customers/${who.id}/pay`, { method: 'cash', currency, amount: Math.round(n) }); setAmount(''); toast(t('Payment recorded'));
  });
  return <Modal wide title={who.name} onClose={onClose}>
    <p className="lead">{who.balance > 0 ? t('Owes {amount}', { amount: usd(who.balance) }) : who.balance < 0 ? t('You owe {amount}', { amount: usd(-who.balance) }) : t('Nothing owed')}</p>
    <form className="inline-form" onSubmit={onSubmit(submit)}><Field label={t('Received in the office')}>{id => <input id={id} inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} />}</Field>
      <Field label={t('In')}>{id => <select id={id} value={currency} onChange={e => setCurrency(e.target.value as Currency)}><option value="USD">{t('Dollars')}</option><option value="LBP">{t('Lira at {rate}', { rate: num(rate) })}</option></select>}</Field><button className="button primary" disabled={busy}>{t('Record payment')}</button></form>
    <Problem text={error} />
    {data && data.length > 0 && <table><thead><tr><th>{t('When')}</th><th>{t('What')}</th><th className="n">{t('Amount')}</th></tr></thead><tbody>{data.map((e, i) => { const adds = e.method === 'credit';
      return <tr key={i}><td>{dateTime(e.at)}</td><td>{e.kind === 'refund' ? t('Return') : adds ? (e.receipt ? t('Bought on account, {receipt}', { receipt: e.receipt }) : t(e.note)) : t('Paid')}</td><td className="n">{adds ? usd(e.cents) : `-${money(e.amount, e.currency)}`}</td></tr>; })}</tbody></table>}
  </Modal>;
}
