import { ArrowLeft, Minus, Plus, Search, Trash2, UserRound, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { centsToLbp, lineGross, priceSale, roundQty } from '../../../shared/money.ts';
import { api, fullName, go, lbp, num, onHand, readCents, readNumber, t, unitName, usd, useLive, type Customer, type Me, type Pack, type Product, type Variant } from '../core.ts';
import { LangButton } from '../main.tsx';
import { allItems, Empty, Field, findItems, Logo, Modal, onSubmit, Problem, toast, useSave, type Item } from '../ui.tsx';
import { addCustomer, keepSyncing, rememberUser, retryFailed, saveSale, setupDevice, unsent, useTill, type SoldSale, type TillState } from './store.ts';
import { CloseDrawer, DrawerOut, OpenDrawer, Recent } from './drawer.tsx';
import { Pay, ReceiptModal } from './pay.tsx';

export interface CartLine { key: string; product: Product; variant: Variant; pack: Pack | null; count: number; price: number; discount: number; serials: string[] }
export const lineQty = (l: CartLine) => roundQty(l.count * (l.pack?.qty ?? 1));

export function Till({ me, signIn }: { me: Me | null; signIn?: ReactNode }) {
  const till = useTill();
  const [blocked, setBlocked] = useState(false);
  const signedIn = me?.user.id, shopId = me?.shop.id;
  useEffect(() => { if (me) rememberUser(me).then(() => setBlocked(false), () => setBlocked(true)); }, [me]);
  useEffect(() => (signedIn ? keepSyncing() : undefined), [signedIn, shopId]);
  if (!till) return null;
  if (blocked) return <div className="splash"><Empty title={t('This till still has unsent sales from another shop.')}><p>{t('Sign in to that shop on this device first, so they can be sent.')}</p><button type="button" className="button" onClick={() => go('/')}>{t('Back')}</button></Empty></div>;
  const who = me ?? till.me;
  // `signIn` is only passed when the server says nobody is signed in. When it cannot be reached, carry on as the last person here.
  if (signIn) return <>{signIn}</>;
  if (!who) return <div className="splash"><Empty title={t('Connect to the internet once to set up this till.')}><button type="button" className="button" onClick={() => location.reload()}>{t('Try again')}</button></Empty></div>;
  if (!till.device) return <Setup me={who} />;
  return <Counter me={who} till={till} />;
}

function Setup({ me }: { me: Me }) {
  const [branch, setBranch] = useState(me.branches[0].id), { busy, error, save } = useSave();
  return <div className="splash"><form className="sheet" onSubmit={onSubmit(() => save(() => setupDevice(me, branch)))}><Logo height={26} /><h2>{t('Use this device as a till')}</h2>
    <Field label={t('Which branch is it in?')}>{id => <select id={id} value={branch} onChange={e => setBranch(e.target.value)}>{me.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}</Field>
    <p className="hint">{t('After this, the till keeps selling even with no internet.')}</p><Problem text={error} /><button className="button primary big" disabled={busy}>{t('Set up this till')}</button><button type="button" className="quiet center" onClick={() => go('/')}>{t('Back')}</button></form></div>;
}

const CART = 'till-cart';
type SavedCart = { lines: { variant: string; pack: string | null; count: number; price: number; discount: number; serials: string[] }[]; discount: number; customer: string | null };

function Counter({ me, till }: { me: Me; till: TillState }) {
  const live = useLive(), device = till.device!, branch = device.branchId, { shop } = me;
  const [search, setSearch] = useState(''), [category, setCategory] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]), [discount, setDiscount] = useState(0), [customer, setCustomer] = useState<Customer | null>(null);
  const [choose, setChoose] = useState<Product | null>(null), [edit, setEdit] = useState<string | null>(null), [unweighed, setUnweighed] = useState<string | null>(null);
  const [open, setOpen] = useState<'pay' | 'customer' | 'out' | 'close' | 'recent' | 'discount' | null>(null), [receipt, setReceipt] = useState<SoldSale | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const items = useMemo(() => allItems(till.products), [till.products]);
  const categories = useMemo(() => [...new Set(till.products.map(p => p.category).filter(Boolean))].sort(), [till.products]);

  // A refresh or a power cut never empties the sale in progress.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !items.length) return;
    restored.current = true;
    try {
      const s = JSON.parse(localStorage.getItem(CART) ?? 'null') as SavedCart | null;
      if (!s) return;
      const lines = s.lines.flatMap(l => { const i = items.find(x => x.variant.id === l.variant); return i ? [{ ...i, key: crypto.randomUUID(), pack: i.variant.packs.find(p => p.id === l.pack) ?? null, count: l.count, price: l.price, discount: l.discount, serials: l.serials }] : []; });
      if (!lines.length) return;
      setCart(lines); setDiscount(s.discount); setCustomer(till.customers.find(c => c.id === s.customer) ?? null);
    } catch { localStorage.removeItem(CART); }
  }, [items, till.customers]);
  useEffect(() => {
    if (!restored.current) return;
    localStorage.setItem(CART, JSON.stringify({ lines: cart.map(l => ({ variant: l.variant.id, pack: l.pack?.id ?? null, count: l.count, price: l.price, discount: l.discount, serials: l.serials })), discount, customer: customer?.id ?? null } satisfies SavedCart));
  }, [cart, discount, customer]);

  const priced = priceSale(cart.map(l => ({ unitPrice: l.price, count: l.count, discount: l.discount, vatExempt: l.product.vatExempt })), discount, shop.vatBps);
  const add = (i: Item, pack: Pack | null = null, serial?: string) => {
    const same = cart.find(l => l.variant.id === i.variant.id && l.pack?.id === pack?.id);
    setChoose(null); setSearch('');
    if (same) {
      if (i.product.serials) { if (serial && !same.serials.includes(serial)) setCart(cart.map(l => (l === same ? { ...l, serials: [...l.serials, serial], count: l.serials.length + 1 } : l))); else setEdit(same.key); }
      else if (i.product.unit !== 'piece' && !pack) setEdit(same.key);
      else setCart(cart.map(l => (l === same ? { ...l, count: roundQty(l.count + 1) } : l)));
    } else {
      const line: CartLine = { ...i, key: crypto.randomUUID(), pack, count: 1, price: pack?.price ?? i.variant.price, discount: 0, serials: serial ? [serial] : [] };
      setCart([...cart, line]);
      if ((i.product.serials && !serial) || (i.product.unit !== 'piece' && !pack)) { setEdit(line.key); if (!i.product.serials) setUnweighed(line.key); } // needs a serial or a weight
    }
  };
  const tap = (p: Product) => (p.variants.length === 1 && !p.variants[0].packs.length ? add({ product: p, variant: p.variants[0] }) : setChoose(p));
  /** Scanners type the code and press Enter. A code can be a product, a box of it, or one unit's serial number. */
  const enter = () => {
    const code = search.trim();
    if (!code) return;
    for (const i of items) {
      if (i.variant.barcode === code) return add(i);
      const pack = i.variant.packs.find(p => p.barcode === code);
      if (pack) return add(i, pack);
    }
    const unit = till.serials.find(s => s.serial === code && s.branchId === branch), of = unit && items.find(i => i.variant.id === unit.variantId);
    if (of) return add(of, null, code);
    const hits = findItems(items, code, 2);
    if (hits.length === 1) return add(hits[0]);
    if (!hits.length) { toast(t('{code} is not in your products', { code })); setSearch(''); }
  };
  // Back to the search box whenever a window closes. Not on touch screens, where it would bring up the keyboard.
  const windowOpen = !!(open || edit || choose || receipt || !till.shift);
  useEffect(() => { if (!windowOpen && matchMedia('(pointer: fine)').matches) box.current?.focus(); }, [windowOpen, cart.length]);
  // Typing or scanning anywhere on the till lands in the search box.
  useEffect(() => {
    const f = (e: KeyboardEvent) => { if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && !document.querySelector('dialog[open]') && !/^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName)) box.current?.focus(); };
    window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f);
  }, []);

  const shown = useMemo(() => {
    if (search.trim()) { const ids = new Set(findItems(items, search, 200).map(i => i.product.id)); return till.products.filter(p => ids.has(p.id)).slice(0, 60); }
    return till.products.filter(p => !category || p.category === category).slice(0, 120);
  }, [till.products, items, search, category]);
  const clear = () => { setCart([]); setDiscount(0); setCustomer(null); setOpen(null); };
  const leave = async () => {
    if (await unsent()) return toast(t('Wait until every sale is sent before signing out.'));
    await api('POST', '/logout').catch(() => {}); window.dispatchEvent(new Event('signed-out')); go('/');
  };
  const missing = cart.find(l => (l.product.serials ? l.serials.length !== l.count || !l.count : l.count <= 0));
  const editing = cart.find(l => l.key === edit), online = live === 'live';

  return (
    <div className="till">
      <header className="till-top">
        <button type="button" className="icon" aria-label={t('Back to the office')} onClick={() => go('/')}><ArrowLeft size={20} className="flip" /></button>
        <Logo /><b>{me.branches.find(b => b.id === branch)?.name}</b>
        <p className="live" data-state={online ? 'live' : 'offline'}><i />{online ? (till.waiting ? t('Sending {n}', { n: till.waiting }) : t('Live')) : till.waiting ? t('Offline. {n} saved here, will send later', { n: till.waiting }) : t('Offline. You can keep selling')}</p>
        {till.failed > 0 && <button type="button" className="button small danger" onClick={() => retryFailed().catch(() => toast(t('No connection. Check the internet and try again.')))}>{t('{n} not accepted, try again', { n: till.failed })}</button>}
        <nav><button type="button" className="quiet" onClick={() => setOpen('recent')}>{t('Receipts')}</button>{till.shift && <><button type="button" className="quiet" onClick={() => setOpen('out')}>{t('Cash in or out')}</button><button type="button" className="quiet" onClick={() => setOpen('close')}>{t('Close drawer')}</button></>}
          <LangButton />{!till.shift && <button type="button" className="quiet" onClick={leave}>{t('Sign out')}</button>}</nav>
      </header>

      <section className="shelf" aria-label={t('Products')}>
        <div className="scan"><Search size={20} aria-hidden /><input ref={box} type="search" autoFocus autoComplete="off" aria-label={t('Scan or search')} placeholder={t('Scan or search')} value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); enter(); } if (e.key === 'Escape') setSearch(''); }} /></div>
        {categories.length > 1 && !search && <div className="cats" role="group" aria-label={t('Category')}><button type="button" aria-pressed={!category} onClick={() => setCategory('')}>{t('All')}</button>{categories.map(c => <button type="button" key={c} aria-pressed={c === category} onClick={() => setCategory(c)}>{c}</button>)}</div>}
        {shown.length ? <ul className="goods">{shown.map(p => {
          const left = p.variants.reduce((a, v) => a + onHand(v, branch), 0), low = Math.min(...p.variants.map(v => v.price)), high = Math.max(...p.variants.map(v => v.price));
          return <li key={p.id}><button type="button" onClick={() => tap(p)}><b>{p.name}</b><span className="goods-foot"><span>{low !== high && `${t('from')} `}{usd(low)}{p.unit !== 'piece' && ` / ${unitName(p.unit)}`}</span><small data-low={left <= 0}>{left > 0 ? t('{n} left', { n: num(left) }) : t('None left')}</small></span></button></li>;
        })}</ul> : <Empty title={till.products.length ? t('Nothing matches. Try fewer words.') : t('No products yet. Add them in the office.')} />}
      </section>

      <section className="ticket" aria-label={t('This sale')}>
        <div className="ticket-who"><button type="button" className="quiet" onClick={() => setOpen('customer')}><UserRound size={17} aria-hidden />{customer ? customer.name : t('Add customer')}</button>{customer && <button type="button" className="icon" aria-label={t('Remove customer')} onClick={() => setCustomer(null)}><X size={17} /></button>}{cart.length > 0 && <button type="button" className="quiet end" onClick={clear}>{t('Clear')}</button>}</div>
        {cart.length ? <ul className="lines">{cart.map((l, i) => <li key={l.key}>
          <button type="button" className="line-name" onClick={() => setEdit(l.key)}><b>{fullName(l.product, l.variant)}</b>{l.pack && <small>{l.pack.name}</small>}
            {l.product.serials && <small data-low={l.serials.length !== l.count}>{l.serials.length ? l.serials.join(', ') : t('Choose a serial number')}</small>}<small>{usd(l.price)}{l.product.unit !== 'piece' && !l.pack && ` / ${unitName(l.product.unit)}`}{l.discount > 0 && `, ${t('{amount} off', { amount: usd(l.discount) })}`}</small></button>
          {l.product.serials || (l.product.unit !== 'piece' && !l.pack) ? <button type="button" className="button small" onClick={() => setEdit(l.key)}>{num(l.count)}{l.product.unit !== 'piece' && ` ${unitName(l.product.unit)}`}</button>
            : <span className="stepper"><button type="button" aria-label={t('One less')} onClick={() => setCart(l.count <= 1 ? cart.filter(x => x !== l) : cart.map(x => (x === l ? { ...l, count: l.count - 1, discount: Math.min(l.discount, lineGross(l.price, l.count - 1)) } : x)))}>{l.count <= 1 ? <Trash2 size={16} /> : <Minus size={16} />}</button><span>{num(l.count)}</span><button type="button" aria-label={t('One more')} onClick={() => setCart(cart.map(x => (x === l ? { ...l, count: l.count + 1 } : x)))}><Plus size={16} /></button></span>}
          <b className="line-total">{usd(priced.lines[i].gross - l.discount)}</b></li>)}</ul> : <Empty title={t('Scan something to start.')} />}
        <div className="ticket-foot">
          {cart.length > 0 && <button type="button" className="quiet" onClick={() => setOpen('discount')}>{discount > 0 ? t('Discount {amount}', { amount: usd(discount) }) : t('Add a discount')}</button>}
          {priced.vat > 0 && <p><span>{t('VAT inside the total')}</span><span>{usd(priced.vat)}</span></p>}
          <p className="due"><span>{t('Total')}</span><span><b>{usd(priced.total)}</b><small>{lbp(centsToLbp(priced.total, shop.rate, shop.lbpStep))}</small></span></p>
          <button type="button" className="button primary pay" disabled={!cart.length} onClick={() => (missing ? setEdit(missing.key) : setOpen('pay'))}>{t('Take payment')}</button>
        </div>
      </section>

      {!till.shift && open !== 'close' && <OpenDrawer me={me} />}
      {choose && <Modal title={choose.name} onClose={() => setChoose(null)}><ul className="choices">{choose.variants.flatMap(v => [
        <li key={v.id}><button type="button" onClick={() => add({ product: choose, variant: v })}><b>{v.label || t('Single')}</b><span>{usd(v.price)}</span><small data-low={onHand(v, branch) <= 0}>{t('{n} left', { n: num(onHand(v, branch)) })}</small></button></li>,
        ...v.packs.map(k => <li key={k.id}><button type="button" onClick={() => add({ product: choose, variant: v }, k)}><b>{k.name}</b><span>{usd(k.price)}</span><small>{t('{n} inside', { n: num(k.qty) })}</small></button></li>)])}</ul></Modal>}
      {editing && <EditLine line={editing} serials={till.serials.filter(s => s.variantId === editing.variant.id && s.branchId === branch).map(s => s.serial)} onClose={() => { if (unweighed === editing.key) setCart(cart.filter(l => l !== editing)); setUnweighed(null); setEdit(null); }}
        onSave={l => { setUnweighed(null); setCart(l.count > 0 ? cart.map(x => (x.key === l.key ? l : x)) : cart.filter(x => x.key !== l.key)); setEdit(null); }} />}
      {open === 'discount' && <Discount total={priced.gross - cart.reduce((a, l) => a + l.discount, 0)} value={discount} onClose={() => setOpen(null)} onSave={d => { setDiscount(d); setOpen(null); }} />}
      {open === 'customer' && <PickCustomer till={till} me={me} onClose={() => setOpen(null)} onPick={c => { setCustomer(c); setOpen(null); }} />}
      {open === 'pay' && till.shift && <Pay total={priced.total} me={me} customer={customer} onClose={() => setOpen(null)} onDone={async payments => {
        const lines = cart.map((l, i) => ({ variantId: l.variant.id, packId: l.pack?.id ?? null, name: fullName(l.product, l.variant), pack: l.pack?.name ?? '', count: l.count, qty: lineQty(l), unitPrice: l.price, discount: priced.lines[i].discount, total: priced.lines[i].total, serials: l.serials }));
        const sold = await saveSale(me, till.shift!, { customer: customer?.name ?? null, customerId: customer?.id ?? null, rate: shop.rate, gross: priced.gross, discount: priced.discount, total: priced.total, vat: priced.vat, lines, payments, saleDiscount: discount, lineDiscounts: cart.map(l => l.discount) });
        clear(); setReceipt(sold);
      }} />}
      {receipt && <ReceiptModal sale={receipt} me={me} branch={branch} onClose={() => setReceipt(null)} />}
      {open === 'recent' && <Recent me={me} till={till} onClose={() => setOpen(null)} onShow={s => { setOpen(null); setReceipt(s); }} />}
      {open === 'out' && till.shift && <DrawerOut till={till} me={me} onClose={() => setOpen(null)} />}
      {open === 'close' && <CloseDrawer till={till} me={me} cartOpen={cart.length > 0} onClose={() => setOpen(null)} />}
    </div>
  );
}

function EditLine({ line, serials, onSave, onClose }: { line: CartLine; serials: string[]; onSave: (l: CartLine) => void; onClose: () => void }) {
  const weighed = line.product.unit !== 'piece' && !line.pack;
  const [count, setCount] = useState(weighed && line.count === 1 ? '' : String(line.count)), [picked, setPicked] = useState(line.serials), [off, setOff] = useState(line.discount ? String(line.discount / 100) : ''), [find, setFind] = useState('');
  const [error, setError] = useState<string | null>(null);
  const n = line.product.serials ? picked.length : (readNumber(count) ?? 0);
  const save = () => {
    const discount = off ? readCents(off) : 0;
    if (n <= 0 || roundQty(n) !== n) return setError(line.product.serials ? t('Choose the unit you are selling.') : t('Enter how many.'));
    if (discount === null || discount < 0 || discount > lineGross(line.price, n)) return setError(t('The discount cannot be more than the price.'));
    onSave({ ...line, count: n, serials: picked, discount });
  };
  const options = [...new Set([...picked, ...serials])].filter(s => s.toLowerCase().includes(find.toLowerCase()));
  return <Modal title={fullName(line.product, line.variant)} onClose={onClose} footer={<><Problem text={error} /><button type="button" className="button danger" onClick={() => onSave({ ...line, count: 0 })}>{t('Remove')}</button><button form="line" className="button primary">{t('Done')}</button></>}>
    <form id="line" onSubmit={onSubmit(save)}>
      {line.product.serials ? <>
        <Field label={t('Scan or choose the serial number')}>{id => <input id={id} autoComplete="off" value={find} onChange={e => setFind(e.target.value)} onKeyDown={e => { if (e.key !== 'Enter' || !find.trim()) return; e.preventDefault(); const s = find.trim(); if (serials.includes(s) && !picked.includes(s)) setPicked([...picked, s]); else if (!serials.includes(s)) return setError(t('{serial} is not in stock here.', { serial: s })); setFind(''); setError(null); }} />}</Field>
        <div className="ticks">{options.slice(0, 60).map(s => <label key={s}><input type="checkbox" checked={picked.includes(s)} onChange={e => setPicked(e.target.checked ? [...picked, s] : picked.filter(x => x !== s))} /><span>{s}</span></label>)}</div>
        {!options.length && <p className="hint">{t('No units in stock here. Receive them in Stock first.')}</p>}
      </> : <Field label={weighed ? t('How much, in {unit}', { unit: unitName(line.product.unit) }) : t('How many')}>{id => <input id={id} className="huge" inputMode="decimal" value={count} onChange={e => setCount(e.target.value)} />}</Field>}
      <Field label={`${t('Discount on this line')} ($)`}>{id => <input id={id} inputMode="decimal" value={off} onChange={e => setOff(e.target.value)} />}</Field>
      <p className="lead">{usd(Math.max(0, lineGross(line.price, n) - (readCents(off) ?? 0)))}</p>
    </form></Modal>;
}

function Discount({ total, value, onSave, onClose }: { total: number; value: number; onSave: (d: number) => void; onClose: () => void }) {
  const [amount, setAmount] = useState(value ? String(value / 100) : ''), cents = amount ? readCents(amount) : 0, ok = cents !== null && cents >= 0 && cents <= total;
  return <Modal title={t('Discount')} onClose={onClose} footer={<><Problem text={ok ? null : t('The discount cannot be more than the price.')} /><button form="discount" className="button primary" disabled={!ok}>{t('Done')}</button></>}>
    <form id="discount" onSubmit={onSubmit(() => ok && onSave(cents!))}>
      <div className="chips">{[5, 10, 15, 20].map(p => <button type="button" className="button" key={p} onClick={() => setAmount(String(Math.round((total * p) / 100) / 100))}>{p}%</button>)}</div>
      <Field label={`${t('Amount off')} ($)`}>{id => <input id={id} className="huge" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} />}</Field>
      {ok && <p className="lead">{t('New total {amount}', { amount: usd(total - cents!) })}</p>}
    </form></Modal>;
}

function PickCustomer({ till, me, onPick, onClose }: { till: TillState; me: Me; onPick: (c: Customer) => void; onClose: () => void }) {
  const [search, setSearch] = useState(''), [phone, setPhone] = useState('');
  const hits = till.customers.filter(c => `${c.name} ${c.phone}`.toLowerCase().includes(search.toLowerCase())).slice(0, 30);
  const { busy, error, save } = useSave();
  return <Modal title={t('Customer')} onClose={onClose}>
    <Field label={t('Name or phone')}>{id => <input id={id} autoComplete="off" value={search} onChange={e => setSearch(e.target.value)} />}</Field>
    <ul className="choices">{hits.map(c => <li key={c.id}><button type="button" onClick={() => onPick(c)}><b>{c.name}</b><span><bdi>{c.phone}</bdi></span>{me.shop.features.credit && c.balance > 0 && <small data-low>{t('Owes {amount}', { amount: usd(c.balance) })}</small>}</button></li>)}</ul>
    {search.trim() && !hits.some(c => c.name.toLowerCase() === search.trim().toLowerCase()) && <form className="inline-form" onSubmit={onSubmit(() => save(async () => onPick(await addCustomer(search.trim(), phone))))}><Field label={t('Phone')}>{id => <input id={id} type="tel" value={phone} onChange={e => setPhone(e.target.value)} />}</Field><button className="button primary" disabled={busy}>{t('Add {name}', { name: search.trim() })}</button></form>}
    <Problem text={error} /></Modal>;
}
