import { Printer } from 'lucide-react';
import { useState } from 'react';
import { centsToLbp, toCents, tolerance, type Payment } from '../../../shared/money.ts';
import { dateTime, lbp, money, num, readCents, readNumber, t, usd, type Customer, type Me } from '../core.ts';
import { methodName } from '../pages/sales.tsx';
import { Field, Modal, onSubmit, Problem, useSave } from '../ui.tsx';
import type { SoldSale } from './store.ts';

const clean = (n: number) => String(Math.round(n) / 100);

/** Any mix of dollars, lira, card and account. Change comes back in whole dollars plus lira, or all in lira. */
export function Pay({ total, me, customer, onDone, onClose }: { total: number; me: Me; customer: Customer | null; onDone: (p: Payment[]) => Promise<void>; onClose: () => void }) {
  const { rate, lbpStep } = me.shop, { busy, error, save } = useSave();
  const [dollars, setDollars] = useState(''), [lira, setLira] = useState(''), [card, setCard] = useState(''), [account, setAccount] = useState(''), [allLira, setAllLira] = useState(false);
  const read = { usd: dollars ? readCents(dollars) : 0, lbp: lira ? readNumber(lira) : 0, card: card ? readCents(card) : 0, account: account ? readCents(account) : 0 };
  const valid = Object.values(read).every(n => n !== null && n >= 0);
  const given: Payment[] = valid ? ([{ method: 'cash', currency: 'USD', amount: read.usd! }, { method: 'cash', currency: 'LBP', amount: Math.round(read.lbp!) }, { method: 'card', currency: 'USD', amount: read.card! }, { method: 'credit', currency: 'USD', amount: read.account! }] as Payment[]).filter(p => p.amount > 0) : [];
  const paid = given.reduce((a, p) => a + toCents(p, rate), 0), close = tolerance(given, rate, lbpStep);
  const left = total - paid, settled = valid && left <= close, over = settled && left < -close ? -left : 0;
  const cash = given.filter(p => p.method === 'cash').reduce((a, p) => a + toCents(p, rate), 0), tooMuch = over > cash; // change can only come from cash
  const backUsd = allLira ? 0 : Math.floor(over / 100) * 100, backLbp = centsToLbp(over - backUsd, rate, lbpStep);
  const change: Payment[] = over ? ([{ method: 'cash', currency: 'USD', amount: -backUsd }, { method: 'cash', currency: 'LBP', amount: -backLbp }] as Payment[]).filter(p => p.amount < 0) : [];
  const ok = settled && !tooMuch && (total === 0 || given.length > 0);
  const rest = Math.max(0, left);
  const submit = () => { if (ok) void save(() => onDone([...given, ...change])); else if (!given.length) setDollars(clean(total)); };

  return (
    <Modal wide title={t('Take payment')} onClose={onClose} footer={<><Problem text={error ?? (valid ? null : t('One of the amounts is not a number.')) ?? (tooMuch ? t('Card and account cannot be more than the total.') : null)} /><button form="pay" className="button primary big" disabled={busy || (!ok && given.length > 0)}>{ok ? t('Finish the sale') : given.length ? t('Finish the sale') : t('Paid in exact dollars')}</button></>}>
      <div className="pay-due"><div><span>{t('To pay')}</span><b>{usd(total)}</b><span>{lbp(centsToLbp(total, rate, lbpStep))}</span></div>
        <div data-state={ok ? 'ok' : 'due'} aria-live="polite">{!ok && left > 0 ? <><span>{t('Still to pay')}</span><b>{usd(left)}</b><span>{lbp(centsToLbp(left, rate, lbpStep))}</span></> : over && !tooMuch ? <><span>{t('Give back')}</span><b>{change.map(c => money(-c.amount, c.currency)).join(' + ')}</b><label className="mini"><input type="checkbox" checked={allLira} onChange={e => setAllLira(e.target.checked)} />{t('All in lira')}</label></> : ok ? <><span>{t('Change')}</span><b>{t('None')}</b></> : null}</div></div>
      <form id="pay" className="pay-ways" onSubmit={onSubmit(submit)}>
        <Field label={t('Cash, dollars')}>{id => <><input id={id} className="huge" inputMode="decimal" value={dollars} onChange={e => setDollars(e.target.value)} /><span className="chips">{[...new Set([5, 10, 20, 50, 100].filter(n => n * 100 >= rest).slice(0, 4))].map(n => <button type="button" className="button small" key={n} onClick={() => setDollars(clean((read.usd ?? 0) + n * 100))}>${n}</button>)}<button type="button" className="button small" onClick={() => setDollars(clean((read.usd ?? 0) + rest))}>{t('Exact')}</button></span></>}</Field>
        <Field label={t('Cash, lira')}>{id => <><input id={id} className="huge" inputMode="numeric" value={lira} onChange={e => setLira(e.target.value)} /><span className="chips">{[500_000, 1_000_000].map(n => <button type="button" className="button small" key={n} onClick={() => setLira(String((read.lbp ?? 0) + n))}><bdi dir="ltr">+{num(n)}</bdi></button>)}<button type="button" className="button small" onClick={() => setLira(String((read.lbp ?? 0) + centsToLbp(rest, rate, lbpStep)))}>{t('Exact')}</button></span></>}</Field>
        <Field label={t('Card')}>{id => <span className="with-button"><input id={id} inputMode="decimal" value={card} onChange={e => setCard(e.target.value)} /><button type="button" className="button small" onClick={() => setCard(clean((read.card ?? 0) + rest))}>{t('The rest')}</button></span>}</Field>
        {me.shop.features.credit && <Field label={t('On account')} hint={customer ? t('{name} already owes {amount}.', { name: customer.name, amount: usd(customer.balance) }) : t('Add a customer to the sale first.')}>{id => <span className="with-button"><input id={id} inputMode="decimal" disabled={!customer} value={customer ? account : ''} onChange={e => setAccount(e.target.value)} /><button type="button" className="button small" disabled={!customer} onClick={() => setAccount(clean((read.account ?? 0) + rest))}>{t('The rest')}</button></span>}</Field>}
      </form>
    </Modal>
  );
}

export function ReceiptModal({ sale, me, branch, onClose }: { sale: SoldSale; me: Me; branch: string; onClose: () => void }) {
  const back = sale.payments.filter(p => p.amount < 0);
  return (
    <Modal title={back.length ? t('Give back {amount}', { amount: back.map(p => money(-p.amount, p.currency)).join(' + ') }) : t('Sale done')} onClose={onClose} footer={<><button type="button" className="button" onClick={() => window.print()}><Printer size={17} aria-hidden />{t('Print')}</button><button type="button" className="button primary" onClick={onClose}>{t('Next customer')}</button></>}>
      <div className="paper">
        <p className="paper-shop">{me.shop.name}</p><p>{me.branches.find(b => b.id === branch)?.name}</p>
        <p className="paper-row"><span>{sale.receiptNo}</span><span>{dateTime(sale.soldAt)}</span></p>
        <ul>{sale.lines.map((l, i) => <li key={i}><p className="paper-row"><span>{num(l.count)} × {l.name}{l.pack && `, ${l.pack}`}</span><span>{usd(l.total + l.discount)}</span></p>{l.serials.map(s => <small key={s}>{s}</small>)}</li>)}</ul>
        {sale.discount > 0 && <p className="paper-row"><span>{t('Discount')}</span><span>{usd(-sale.discount)}</span></p>}
        <p className="paper-row paper-total"><span>{t('Total')}</span><span>{usd(sale.total)}</span></p>
        <p className="paper-row"><span>{t('At {rate} LL', { rate: num(sale.rate) })}</span><span>{lbp(centsToLbp(sale.total, sale.rate, me.shop.lbpStep))}</span></p>
        {sale.vat > 0 && <p className="paper-row"><span>{t('VAT inside the total')}</span><span>{usd(sale.vat)} / {lbp(Math.round((sale.vat * sale.rate) / 100))}</span></p>}
        <div className="paper-paid">{sale.payments.map((p, i) => <p key={i} className="paper-row"><span>{p.amount < 0 ? t('Change') : methodName(p)}</span><span>{money(Math.abs(p.amount), p.currency)}</span></p>)}</div>
        {sale.customer && <p className="paper-row"><span>{t('Customer')}</span><span>{sale.customer}</span></p>}
        <p className="paper-row"><span>{t('Served by')}</span><span>{sale.user}</span></p>
      </div>
    </Modal>
  );
}
