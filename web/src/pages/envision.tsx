// Envision's own page: client shops, what they pay, and the team. In English only, because no client ever sees it.
import { LogOut, Plus } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { PRESETS, SHOP_TYPES, type ShopType } from '../../../shared/presets.ts';
import { api, dateTime, num, readCents, showCents, sum, today, usd, useData, type ApiError } from '../core.ts';
import { Empty, Field, Logo, Modal, onSubmit, Problem, Switch, toast, useSave } from '../ui.tsx';

interface Client { id: string; name: string; type: ShopType; createdAt: string; phone: string; price: number; paidUntil: string | null; paused: boolean; owner: string | null; lastSale: string | null; hasPaid: boolean }
interface Detail extends Omit<Client, 'owner' | 'lastSale' | 'hasPaid'> {
  note: string; products: number; branches: number; week: number;
  owners: { id: string; name: string; login: string }[];
  payments: { id: string; amount: number; paidOn: string; until: string; admin: string }[];
  log: { id: number; admin: string; what: string; at: string }[];
}
interface Teammate { id: string; name: string; login: string; active: boolean }

const DAY = 86_400_000;
const daysLeft = (d: string) => Math.round((Date.parse(d) - Date.parse(today())) / DAY);
const showDay = (d: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(d));
/** The same day next month, or the last day when that month is shorter. */
const monthLater = (d: string) => {
  const [y, m, day] = d.split('-').map(Number), last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(day, last))).toISOString().slice(0, 10);
};
const count = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

/** Where a shop stands, in words. `rank` puts the ones that need a call at the top. */
function standing(c: Pick<Client, 'paused' | 'paidUntil'> & { hasPaid: boolean }): { rank: number; text: string; bad?: boolean } {
  if (c.paused) return { rank: 4, text: 'Paused' };
  if (!c.paidUntil) return { rank: 2, text: 'No date set' };
  const left = daysLeft(c.paidUntil), kind = c.hasPaid ? 'Paid' : 'Free';
  if (left < 0) return { rank: 0, text: c.hasPaid ? `${count(-left, 'day')} late` : `Free time ended ${count(-left, 'day')} ago`, bad: true };
  if (left <= 7) return { rank: 1, text: left === 0 ? `${kind} until today` : `${kind} for ${count(left, 'more day')}` };
  return { rank: 3, text: `${kind} until ${showDay(c.paidUntil)}` };
}

export function Envision() {
  const [me, setMe] = useState<{ id: string; name: string } | null | 'loading' | 'down'>('loading');
  const load = () => api<{ id: string; name: string }>('GET', '/envision/me').then(setMe, e => setMe((e as ApiError).status === 401 ? null : 'down'));
  useEffect(() => {
    void load();
    const out = () => setMe(null);
    window.addEventListener('signed-out', out);
    return () => window.removeEventListener('signed-out', out);
  }, []);
  return <div lang="en" dir="ltr">
    {me === 'loading' ? <div className="splash"><Logo height={40} /></div>
      : me === 'down' ? <div className="splash"><Empty title="The server is not answering."><button type="button" className="button" onClick={load}>Try again</button></Empty></div>
      : me ? <Desk me={me} /> : <Door onDone={load} />}
  </div>;
}

/** Signing in. With a setup link, the first person makes their account here instead. */
function Door({ onDone }: { onDone: () => void }) {
  const [setup] = useState(() => new URLSearchParams(location.hash.slice(1)).get('setup') ?? '');
  const [first, setFirst] = useState(!!setup);
  const [f, setF] = useState({ name: '', login: '', password: '' }), { busy, error, setError, save } = useSave();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const send = () => save(async () => {
    await api('POST', first ? '/envision/setup' : '/envision/login', first ? { ...f, code: setup } : f);
    history.replaceState(null, '', location.pathname);
    onDone();
  });
  return <div className="splash"><form className="sheet" onSubmit={onSubmit(send)}>
    <Logo height={26} /><h2>{first ? 'Make your Envision account' : 'Envision sign in'}</h2>
    {first && <Field label="Your name">{id => <input id={id} required autoComplete="name" value={f.name} onChange={set('name')} />}</Field>}
    <Field label="Email or username">{id => <input id={id} required minLength={3} autoComplete="username" autoCapitalize="none" value={f.login} onChange={set('login')} />}</Field>
    <Field label="Password" hint={first ? 'At least 12 characters. This account can manage every client, so make it a strong one.' : undefined}>{id => <input id={id} required type="password" minLength={first ? 12 : 1} autoComplete={first ? 'new-password' : 'current-password'} value={f.password} onChange={set('password')} />}</Field>
    <Problem text={error} />
    <button className="button primary big" disabled={busy}>{first ? 'Make my account' : 'Sign in'}</button>
    {setup && <button type="button" className="quiet center" onClick={() => { setFirst(!first); setError(null); }}>{first ? 'I already have an account' : 'Make an account'}</button>}
  </form></div>;
}

function Desk({ me }: { me: { id: string; name: string } }) {
  const [tab, setTab] = useState<'clients' | 'team'>('clients');
  const leave = async () => { await api('POST', '/envision/logout').catch(() => {}); window.dispatchEvent(new Event('signed-out')); };
  return <div className="desk">
    <header><Logo /><nav className="tabs" aria-label="Main">{(['clients', 'team'] as const).map(x => <button type="button" key={x} aria-selected={tab === x} aria-current={tab === x ? 'page' : undefined} onClick={() => setTab(x)}>{x === 'clients' ? 'Clients' : 'Team'}</button>)}</nav>
      <button type="button" className="quiet" onClick={leave}><LogOut size={15} aria-hidden />Sign out</button></header>
    <main>{tab === 'clients' ? <Clients /> : <Team me={me} />}</main>
  </div>;
}

function Clients() {
  const { data, error, reload } = useData<Client[]>('/envision/shops');
  const [search, setSearch] = useState(''), [adding, setAdding] = useState(false), [open, setOpen] = useState<string | null>(null), [link, setLink] = useState<PrivateLink | null>(null);
  const all = (data ?? []).map(c => ({ ...c, now: standing(c) })).sort((a, b) => a.now.rank - b.now.rank || (a.paidUntil ?? '').localeCompare(b.paidUntil ?? ''));
  const shown = all.filter(c => `${c.name} ${c.owner} ${c.phone}`.toLowerCase().includes(search.toLowerCase()));
  const paying = all.filter(c => !c.paused && c.hasPaid), late = all.filter(c => c.now.bad).length;
  return <>
    <div className="page-head"><div><h1>{!data ? 'Clients' : !all.length ? 'No clients yet' : `${count(all.length, 'shop')}, ${paying.length ? `${num(paying.length)} paying ${usd(sum(paying.map(c => c.price)))} a month` : 'none paying yet'}`}</h1>
      {all.length > 0 && <p className="lead">{late ? `${count(late, 'shop')} ${late === 1 ? 'needs' : 'need'} a call about payment.` : 'Nobody is late.'}</p>}</div>
      <button type="button" className="button primary" onClick={() => setAdding(true)}><Plus size={18} aria-hidden />Add a shop</button></div>
    <Problem text={error} />
    {data && !all.length && <Empty title="Add your first client"><p>Make their shop here, then send the owner a private link to choose their own password.</p></Empty>}
    {all.length > 0 && <>
      {all.length > 8 && <div className="filters"><input type="search" aria-label="Search clients" placeholder="Shop, owner or phone" value={search} onChange={e => setSearch(e.target.value)} /></div>}
      <table className="rows"><thead><tr><th>Shop</th><th>Payment</th><th className="n">A month</th><th className="wide-only">Last sale</th></tr></thead>
        <tbody>{shown.map(c => <tr key={c.id}><td><button type="button" className="name" onClick={() => setOpen(c.id)}>{c.name}</button><small>{[c.owner, c.phone].filter(Boolean).join(', ')}</small></td>
          <td><span data-low={!!c.now.bad}>{c.now.text}</span></td><td className="n">{usd(c.price)}</td><td className="wide-only">{c.lastSale ? dateTime(c.lastSale) : 'None yet'}</td></tr>)}</tbody></table>
      {!shown.length && <p className="calm">Nothing matches.</p>}
    </>}
    {adding && <AddShop onClose={() => setAdding(false)} onMade={l => { setAdding(false); setLink(l); void reload(); }} />}
    {open && <Shop id={open} onChange={reload} onClose={() => setOpen(null)} onLink={setLink} />}
    {link && <LinkWindow link={link} onClose={() => setLink(null)} />}
  </>;
}

function AddShop({ onClose, onMade }: { onClose: () => void; onMade: (l: PrivateLink) => void }) {
  const [f, setF] = useState({ shop: '', type: 'clothing' as ShopType, branch: '', name: '', login: '', phone: '', price: '39', paidUntil: monthLater(today()), vat: false });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const { busy, error, save } = useSave();
  const submit = () => save(async () => {
    const price = readCents(f.price);
    if (price === null || price < 0) throw new Error('Enter the price a month.');
    const { link } = await api<{ link: string }>('POST', '/envision/shops', { ...f, price });
    onMade({ token: link, name: f.name, login: f.login.trim().toLowerCase(), shop: f.shop });
  });
  return <Modal title="Add a shop" onClose={onClose} footer={<><Problem text={error} /><button form="add-shop" className="button primary" disabled={busy}>Add the shop</button></>}>
    <form id="add-shop" onSubmit={onSubmit(submit)}>
      <Field label="Shop name">{id => <input id={id} required value={f.shop} onChange={set('shop')} />}</Field>
      <div className="two">
        <Field label="What they sell">{id => <select id={id} value={f.type} onChange={set('type')}>{SHOP_TYPES.map(x => <option key={x} value={x}>{PRESETS[x].label}</option>)}</select>}</Field>
        <Field label="First branch">{id => <input id={id} required placeholder="For example Hamra" value={f.branch} onChange={set('branch')} />}</Field>
        <Field label="Owner's name">{id => <input id={id} required autoComplete="off" value={f.name} onChange={set('name')} />}</Field>
        <Field label="Owner's phone">{id => <input id={id} type="tel" autoComplete="off" value={f.phone} onChange={set('phone')} />}</Field>
      </div>
      <Field label="Owner's username" hint="What they sign in with. An email also works.">{id => <input id={id} required minLength={3} autoComplete="off" autoCapitalize="none" value={f.login} onChange={set('login')} />}</Field>
      <div className="two">
        <Field label="Price a month ($)">{id => <input id={id} required inputMode="decimal" value={f.price} onChange={set('price')} />}</Field>
        <Field label="Free until">{id => <input id={id} required type="date" value={f.paidUntil} onChange={set('paidUntil')} />}</Field>
      </div>
      <Switch label="Registered for VAT" hint="Takes 11% VAT out of their shelf prices." checked={f.vat} onChange={vat => setF({ ...f, vat })} />
    </form></Modal>;
}

function Shop({ id, onChange, onClose, onLink }: { id: string; onChange: () => void; onClose: () => void; onLink: (l: PrivateLink) => void }) {
  const { data: s, error: failed, reload } = useData<Detail>(`/envision/shops/${id}`);
  const { busy, error, save } = useSave();
  const run = (job: () => Promise<unknown>, done?: string) => save(async () => { await job(); await reload(); onChange(); if (done) toast(done); });
  if (!s) return <Modal wide title="" onClose={onClose}><Problem text={failed} /></Modal>;
  const now = standing({ ...s, hasPaid: s.payments.length > 0 });
  return <Modal wide title={s.name} onClose={onClose} footer={<><Problem text={error} />
    {s.paused ? <button type="button" className="button primary" disabled={busy} onClick={() => run(() => api('POST', `/envision/shops/${id}/pause`, { paused: false }), `${s.name} is back on`)}>Switch back on</button>
      : <Sure ask="Pause shop" warn="Their staff will not be able to use the app until you switch it back on. Nothing is deleted." yes="Pause it" busy={busy} onYes={() => run(() => api('POST', `/envision/shops/${id}/pause`, { paused: true }), `${s.name} is paused`)} />}</>}>
    <p className="lead"><b data-low={!!now.bad}>{now.text}.</b> {PRESETS[s.type].label}, {count(s.branches, 'branch', 'branches')}, {count(s.products, 'product')}, {count(s.week, 'receipt')} in the last 7 days.</p>

    <section className="part"><h3>Record a payment</h3><Pay key={`${s.price} ${s.paidUntil}`} shop={s} busy={busy} onPay={body => run(() => api('POST', `/envision/shops/${id}/payments`, body), 'Payment recorded')} />
      {s.payments.length > 0 && <ul className="plain">{s.payments.map(p => <li key={p.id}><span><b>{usd(p.amount)}</b><small>Paid {showDay(p.paidOn)}, covers until {showDay(p.until)}. Recorded by {p.admin}.</small></span>
        <Sure small ask="Remove" warn="Was this a mistake? The paid-until date stays as it is, so check it after." yes="Remove it" busy={busy} onYes={() => run(() => api('POST', `/envision/payments/${p.id}/remove`), 'Payment removed')} /></li>)}</ul>}</section>

    <section className="part"><h3>Owner</h3><ul className="plain">{s.owners.map(o => <li key={o.id}><span><b>{o.name}</b><small>Signs in as {o.login}</small></span>
      <button type="button" className="button small" disabled={busy} onClick={() => run(async () => { const { link } = await api<{ link: string }>('POST', `/envision/owners/${o.id}/link`); onLink({ token: link, name: o.name, login: o.login, shop: s.name }); })}>New password link</button></li>)}</ul></section>

    <section className="part"><h3>Agreement</h3><Agreement key={`${s.price} ${s.paidUntil} ${s.phone} ${s.note}`} shop={s} busy={busy} onSave={body => run(() => api('PUT', `/envision/shops/${id}`, body), 'Saved')} /></section>

    {s.log.length > 0 && <section className="part"><h3>What Envision did</h3><ul className="plain history">{s.log.map(l => <li key={l.id}><span>{l.what.replace(/\d{4}-\d\d-\d\d/g, showDay)}<small>{l.admin}, {dateTime(l.at)}</small></span></li>)}</ul></section>}
  </Modal>;
}

/** A button that explains itself before it does something people would notice. */
function Sure({ ask, warn, yes, busy, small, onYes }: { ask: string; warn: string; yes: string; busy: boolean; small?: boolean; onYes: () => void }) {
  const [open, setOpen] = useState(false);
  if (!open) return <button type="button" className={small ? 'button small' : 'button danger'} onClick={() => setOpen(true)}>{ask}</button>;
  return <div className="sure" role="alert"><p>{warn}</p><div className="row"><button type="button" className="button small" onClick={() => setOpen(false)}>Cancel</button><button type="button" className="button small danger" disabled={busy} onClick={() => { setOpen(false); onYes(); }}>{yes}</button></div></div>;
}

function Pay({ shop, busy, onPay }: { shop: Detail; busy: boolean; onPay: (b: { amount: number; paidOn: string; until: string }) => void }) {
  const [amount, setAmount] = useState(showCents(shop.price)), [paidOn, setPaidOn] = useState(today()), [until, setUntil] = useState(monthLater(shop.paidUntil ?? today()));
  const cents = readCents(amount);
  return <form onSubmit={onSubmit(() => { if (cents) onPay({ amount: cents, paidOn, until }); })}>
    <div className="three">
      <Field label="Received ($)">{id => <input id={id} required inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} />}</Field>
      <Field label="On">{id => <input id={id} required type="date" value={paidOn} onChange={e => setPaidOn(e.target.value)} />}</Field>
      <Field label="Covers until">{id => <input id={id} required type="date" value={until} onChange={e => setUntil(e.target.value)} />}</Field>
    </div>
    <div className="row"><button className="button primary" disabled={busy || !cents || cents < 1}>Record payment</button></div>
  </form>;
}

function Agreement({ shop, busy, onSave }: { shop: Detail; busy: boolean; onSave: (b: { phone: string; price: number; paidUntil: string | null; note: string }) => void }) {
  const [f, setF] = useState({ phone: shop.phone, price: showCents(shop.price), paidUntil: shop.paidUntil ?? '', note: shop.note });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const price = readCents(f.price);
  return <form onSubmit={onSubmit(() => { if (price !== null && price >= 0) onSave({ phone: f.phone, price, paidUntil: f.paidUntil || null, note: f.note }); })}>
    <div className="three">
      <Field label="Price a month ($)">{id => <input id={id} required inputMode="decimal" value={f.price} onChange={set('price')} />}</Field>
      <Field label={shop.payments.length ? 'Paid until' : 'Free until'}>{id => <input id={id} type="date" value={f.paidUntil} onChange={set('paidUntil')} />}</Field>
      <Field label="Phone">{id => <input id={id} type="tel" value={f.phone} onChange={set('phone')} />}</Field>
    </div>
    <Field label="Notes" hint="Only Envision sees these.">{id => <textarea id={id} rows={3} value={f.note} onChange={set('note')} />}</Field>
    <div className="row"><button className="button" disabled={busy || price === null || price < 0}>Save</button></div>
  </form>;
}

interface PrivateLink { token: string; name: string; login: string; shop?: string }
function LinkWindow({ link, onClose }: { link: PrivateLink; onClose: () => void }) {
  const url = `${location.origin}/password#${link.token}`;
  const message = `Hello ${link.name}. This is your private link for ${link.shop ? `${link.shop} on Envision Shop` : 'the Envision page'}. Open it to choose your password:\n${url}\nYour username is ${link.login}. The link works once, within 3 days.`;
  const copy = async (text: string, said: string) => { try { await navigator.clipboard.writeText(text); toast(said); } catch { toast('Could not copy. Select the text and copy it yourself.'); } };
  const actions: ReactNode = <><button type="button" className="button" onClick={() => copy(url, 'Link copied')}>Copy only the link</button>
    {'share' in navigator && <button type="button" className="button" onClick={() => { navigator.share({ text: message }).catch(() => {}); }}>Share</button>}
    <button type="button" className="button primary" onClick={() => copy(message, 'Message copied')}>Copy the message</button></>;
  return <Modal title={`Private link for ${link.name}`} onClose={onClose} footer={actions}>
    <p>Send this to {link.name}, and nobody else. Whoever opens it first chooses the password.</p>
    <Field label="Message">{id => <textarea id={id} readOnly rows={7} value={message} onFocus={e => e.target.select()} />}</Field>
    <p className="hint">You cannot see this link again after closing. You can always make a new one, which switches this one off.</p>
  </Modal>;
}

function Team({ me }: { me: { id: string; name: string } }) {
  const { data, error: failed, reload } = useData<Teammate[]>('/envision/team');
  const { busy, error, save } = useSave();
  const [adding, setAdding] = useState(false), [f, setF] = useState({ name: '', login: '' }), [link, setLink] = useState<PrivateLink | null>(null);
  const add = () => save(async () => { const r = await api<{ link: string }>('POST', '/envision/team', f); setAdding(false); setLink({ token: r.link, name: f.name, login: f.login.trim().toLowerCase() }); setF({ name: '', login: '' }); await reload(); });
  const fresh = (p: Teammate) => save(async () => { const r = await api<{ link: string }>('POST', `/envision/team/${p.id}/link`); setLink({ token: r.link, name: p.name, login: p.login }); });
  const toggle = (p: Teammate) => save(async () => { await api('POST', `/envision/team/${p.id}/active`, { active: !p.active }); await reload(); });
  return <>
    <div className="page-head"><div><h1>Team</h1><p className="lead">Everyone here can see and change every client.</p></div><button type="button" className="button primary" onClick={() => setAdding(true)}><Plus size={18} aria-hidden />Add someone</button></div>
    <Problem text={failed ?? (adding ? null : error)} />
    <ul className="plain">{(data ?? []).map(p => <li key={p.id} data-off={!p.active}><span><b>{p.name}{p.id === me.id && ' (you)'}</b><small>{p.login}{!p.active && ', switched off'}</small></span>
      <div className="row">{p.active && <button type="button" className="button small" disabled={busy} onClick={() => fresh(p)}>New password link</button>}{p.id !== me.id && <button type="button" className="button small" disabled={busy} onClick={() => toggle(p)}>{p.active ? 'Switch off' : 'Switch on'}</button>}</div></li>)}</ul>
    {adding && <Modal title="Add someone" onClose={() => setAdding(false)} footer={<><Problem text={error} /><button form="mate" className="button primary" disabled={busy}>Add</button></>}>
      <form id="mate" onSubmit={onSubmit(add)}><Field label="Name">{id => <input id={id} required autoComplete="off" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} />}</Field>
        <Field label="Email or username">{id => <input id={id} required minLength={3} autoComplete="off" autoCapitalize="none" value={f.login} onChange={e => setF({ ...f, login: e.target.value })} />}</Field></form></Modal>}
    {link && <LinkWindow link={link} onClose={() => setLink(null)} />}
  </>;
}
