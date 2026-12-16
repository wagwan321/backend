import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, dateTime, fullName, num, onHand, readCents, readNumber, sum, t, unitName, usd, useData, type Me, type Product, type Serial } from '../core.ts';
import { Field, ItemPicker, onSubmit, Problem, toast, useSave, type Item } from '../ui.tsx';

const TABS = ['receive', 'move', 'count', 'fix', 'history'] as const;
type Tab = (typeof TABS)[number];
const LABEL: Record<Tab, string> = { receive: 'Receive', move: 'Move between branches', count: 'Count', fix: 'Write off', history: 'History' };

export function Stock({ me }: { me: Me }) {
  const { data: products, error } = useData<Product[]>('/products');
  const [tab, setTab] = useState<Tab>('receive');
  const tabs = TABS.filter(x => x !== 'move' || me.branches.length > 1);
  return (
    <>
      <header className="page-head"><h1>{t('Stock')}</h1></header>
      <div className="tabs" role="tablist" aria-label={t('Stock')}>{tabs.map(x => <button type="button" key={x} role="tab" aria-selected={tab === x} onClick={() => setTab(x)}>{t(LABEL[x])}</button>)}</div>
      <Problem text={error} />
      {products && (tab === 'receive' ? <Receive me={me} products={products} /> : tab === 'move' ? <Move me={me} products={products} /> : tab === 'count' ? <Count me={me} products={products} /> : tab === 'fix' ? <WriteOff me={me} products={products} /> : <History products={products} />)}
    </>
  );
}

const Branch = ({ me, label, value, onChange }: { me: Me; label: string; value: string; onChange: (v: string) => void }) =>
  <Field label={label}>{id => <select id={id} value={value} onChange={e => onChange(e.target.value)}>{me.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}</Field>;
const lines = (s: string) => [...new Set(s.split(/[\n,]/).map(x => x.trim()).filter(Boolean))];

interface ReceiveLine extends Item { key: string; qty: string; cost: string; pack: { name: string; qty: number } | null; serials: string }
function Receive({ me, products }: { me: Me; products: Product[] }) {
  const suppliers = useData<{ id: string; name: string }[]>('/suppliers').data ?? [];
  const { busy, error, save } = useSave();
  const [branchId, setBranch] = useState(me.branches[0].id), [supplier, setSupplier] = useState(''), [reference, setReference] = useState(''), [extra, setExtra] = useState('');
  const [list, setList] = useState<ReceiveLine[]>([]);
  const set = (key: string, c: Partial<ReceiveLine>) => setList(list.map(l => (l.key === key ? { ...l, ...c } : l)));
  const add = (i: Item, pack?: { name: string; qty: number }) => {
    const had = list.find(l => l.variant.id === i.variant.id && l.pack?.name === pack?.name);
    if (had && !i.product.serials) return set(had.key, { qty: String((readNumber(had.qty) ?? 0) + 1) });
    if (!had) setList([...list, { ...i, key: crypto.randomUUID(), qty: i.product.serials ? '' : '1', pack: pack ?? null, cost: i.variant.cost ? String(Math.round(i.variant.cost * (pack?.qty ?? 1)) / 100) : '', serials: '' }]);
  };
  const units = (l: ReceiveLine) => (l.product.serials ? lines(l.serials).length : (readNumber(l.qty) ?? 0));
  const total = sum(list.map(l => Math.round(units(l) * (readCents(l.cost) ?? 0)))) + (readCents(extra) ?? 0);
  const submit = () => save(async () => {
    const body = list.map(l => {
      const n = units(l), cost = readCents(l.cost), per = l.pack?.qty ?? 1, name = fullName(l.product, l.variant);
      if (n <= 0) throw new Error(l.product.serials ? t('Scan the serial numbers of {name}.', { name }) : t('Enter how many {name} you received.', { name }));
      if (cost === null) throw new Error(t('Enter what you paid for {name}.', { name }));
      return { variantId: l.variant.id, qty: Math.round(n * per * 1000) / 1000, cost: cost / per, serials: l.product.serials ? lines(l.serials) : undefined };
    });
    await api('POST', '/stock/receive', { branchId, supplier, reference, extra: readCents(extra) ?? 0, lines: body });
    toast(t('Stock received')); setList([]); setReference(''); setExtra('');
  });
  return (
    <form className="job" onSubmit={onSubmit(submit)}>
      <div className="three">
        <Branch me={me} label={t('Into')} value={branchId} onChange={setBranch} />
        <Field label={t('Supplier')}>{id => <><input id={id} list="suppliers" value={supplier} onChange={e => setSupplier(e.target.value)} /><datalist id="suppliers">{suppliers.map(s => <option key={s.id} value={s.name} />)}</datalist></>}</Field>
        <Field label={t('Invoice number')}>{id => <input id={id} value={reference} onChange={e => setReference(e.target.value)} />}</Field>
      </div>
      <ItemPicker products={products} onPick={add} label={t('Scan or find what arrived')} />
      {list.length > 0 && <div className="scroll-x"><table className="edit-rows stack"><thead><tr><th>{t('Product')}</th><th>{t('Received')}</th><th>{t('You paid, each')} ($)</th><th className="n">{t('Total')}</th><th /></tr></thead>
        <tbody>{list.map(l => <tr key={l.key}>
          <td className="full">{fullName(l.product, l.variant)}{l.variant.packs.length > 0 && <select aria-label={t('Counted in')} value={l.pack?.name ?? ''} onChange={e => { const p = l.variant.packs.find(x => x.name === e.target.value); set(l.key, { pack: p ?? null, cost: l.variant.cost ? String(Math.round(l.variant.cost * (p?.qty ?? 1)) / 100) : '' }); }}><option value="">{t('Single pieces')}</option>{l.variant.packs.map(p => <option key={p.id} value={p.name}>{p.name}</option>)}</select>}</td>
          <td data-l={t('Received')}>{l.product.serials ? <><textarea aria-label={t('Serial numbers')} rows={3} placeholder={t('Scan each serial number')} value={l.serials} onChange={e => set(l.key, { serials: e.target.value })} /><small>{t('{n} scanned', { n: lines(l.serials).length })}</small></> : <input aria-label={t('Received')} inputMode="decimal" value={l.qty} onChange={e => set(l.key, { qty: e.target.value })} />}</td>
          <td data-l={`${t('You paid, each')} ($)`}><input aria-label={t('You paid, each')} inputMode="decimal" value={l.cost} onChange={e => set(l.key, { cost: e.target.value })} /></td>
          <td className="n" data-l={t('Total')}>{usd(Math.round(units(l) * (readCents(l.cost) ?? 0)))}</td>
          <td><button type="button" className="icon" aria-label={t('Remove')} onClick={() => setList(list.filter(x => x.key !== l.key))}><Trash2 size={18} /></button></td></tr>)}</tbody></table></div>}
      <Field label={`${t('Shipping and customs')} ($)`} hint={t('Shared over the items by value, so your profit counts the real cost.')}>{id => <input id={id} className="short" inputMode="decimal" value={extra} onChange={e => setExtra(e.target.value)} />}</Field>
      <Problem text={error} />
      <div className="job-foot"><p>{t('Total {amount}', { amount: usd(total) })}</p><button className="button primary big" disabled={busy || !list.length}>{t('Receive stock')}</button></div>
    </form>
  );
}

interface PickLine extends Item { qty: string; serials: string[] }
/** Ticks for units that each have their own serial number. */
function SerialTicks({ all, picked, onChange }: { all: string[]; picked: string[]; onChange: (s: string[]) => void }) {
  if (!all.length) return <small>{t('None in this branch')}</small>;
  return <div className="ticks">{all.map(s => <label key={s}><input type="checkbox" checked={picked.includes(s)} onChange={e => onChange(e.target.checked ? [...picked, s] : picked.filter(x => x !== s))} /><span>{s}</span></label>)}</div>;
}
const useSerials = () => { const { data } = useData<Serial[]>('/serials'); return (variant: string, branch: string) => (data ?? []).filter(s => s.variantId === variant && s.branchId === branch).map(s => s.serial); };

function Move({ me, products }: { me: Me; products: Product[] }) {
  const serialsOf = useSerials(), { busy, error, save } = useSave();
  const [from, setFrom] = useState(me.branches[0].id), [to, setTo] = useState(me.branches[1].id), [list, setList] = useState<PickLine[]>([]);
  const set = (id: string, c: Partial<PickLine>) => setList(list.map(l => (l.variant.id === id ? { ...l, ...c } : l)));
  const add = (i: Item, pack?: { qty: number }) => {
    const had = list.find(l => l.variant.id === i.variant.id), n = pack?.qty ?? 1;
    if (had) set(i.variant.id, { qty: String((readNumber(had.qty) ?? 0) + n) }); else setList([...list, { ...i, qty: String(n), serials: [] }]);
  };
  const submit = () => save(async () => {
    await api('POST', '/stock/transfer', { from, to, lines: list.map(l => {
      const qty = l.product.serials ? l.serials.length : readNumber(l.qty);
      if (!qty || qty <= 0) throw new Error(t('Enter how many {name} to move.', { name: fullName(l.product, l.variant) }));
      return { variantId: l.variant.id, qty, serials: l.serials };
    }) });
    toast(t('Moved to {branch}', { branch: me.branches.find(b => b.id === to)!.name })); setList([]);
  });
  return (
    <form className="job" onSubmit={onSubmit(submit)}>
      <div className="two"><Branch me={me} label={t('From')} value={from} onChange={v => { setFrom(v); setList(list.map(l => ({ ...l, serials: [] }))); }} /><Branch me={me} label={t('To')} value={to} onChange={setTo} /></div>
      <ItemPicker products={products} onPick={add} label={t('Scan or find what is moving')} />
      {list.length > 0 && <table className="edit-rows"><thead><tr><th>{t('Product')}</th><th className="n">{t('There now')}</th><th>{t('Move')}</th><th /></tr></thead>
        <tbody>{list.map(l => <tr key={l.variant.id}><td>{fullName(l.product, l.variant)}</td><td className="n">{num(onHand(products.flatMap(p => p.variants).find(v => v.id === l.variant.id) ?? l.variant, from))}</td>
          <td>{l.product.serials ? <SerialTicks all={serialsOf(l.variant.id, from)} picked={l.serials} onChange={serials => set(l.variant.id, { serials })} /> : <input aria-label={t('Move')} inputMode="decimal" value={l.qty} onChange={e => set(l.variant.id, { qty: e.target.value })} />}</td>
          <td><button type="button" className="icon" aria-label={t('Remove')} onClick={() => setList(list.filter(x => x !== l))}><Trash2 size={18} /></button></td></tr>)}</tbody></table>}
      <Problem text={error} />
      <div className="job-foot"><button className="button primary big" disabled={busy || !list.length}>{t('Move stock')}</button></div>
    </form>
  );
}

interface CountRow { counted: string; serials: string[]; at: string }
interface CountResult { value: number; lines: { variantId: string; name: string; expected: number; counted: number; diff: number; value: number; missing: string[] }[] }
function Count({ me, products }: { me: Me; products: Product[] }) {
  const serialsOf = useSerials(), { busy, error, save } = useSave();
  const [branchId, setBranch] = useState(me.branches[0].id), [category, setCategory] = useState(''), [rows, setRows] = useState<Record<string, CountRow>>({}), [result, setResult] = useState<CountResult | null>(null);
  const categories = [...new Set(products.map(p => p.category).filter(Boolean))].sort();
  const items = products.filter(p => category && (category === '*' || p.category === category)).flatMap(product => product.variants.map(variant => ({ product, variant })));
  const put = (id: string, c: Partial<CountRow>) => setRows(r => ({ ...r, [id]: { ...(r[id] ?? { counted: '', serials: [] }), ...c, at: new Date().toISOString() } }));
  const scan = (i: Item, pack?: { qty: number }) => { if (!category) setCategory('*'); put(i.variant.id, { counted: String((readNumber(rows[i.variant.id]?.counted ?? '') ?? 0) + (pack?.qty ?? 1)) }); };
  const done = Object.entries(rows).filter(([id, r]) => r.counted !== '' || r.serials.length || products.some(p => p.serials && p.variants.some(v => v.id === id)));
  const submit = () => save(async () => {
    const body = done.map(([variantId, r]) => {
      const serial = products.some(p => p.serials && p.variants.some(v => v.id === variantId)), counted = readNumber(r.counted);
      if (!serial && (counted === null || counted < 0)) throw new Error(t('One of the counts is not a number.'));
      return serial ? { variantId, serials: r.serials, at: r.at } : { variantId, counted: counted!, at: r.at };
    });
    setResult(await api<CountResult>('POST', '/stock/count', { branchId, lines: body })); setRows({});
  });
  if (result) {
    const off = result.lines.filter(l => l.diff !== 0);
    return <div className="job"><h2>{off.length ? (result.value < 0 ? t('The count is short by {amount}.', { amount: usd(-result.value) }) : t('The count found {amount} more than expected.', { amount: usd(result.value) })) : t('Everything matches.')}</h2>
      {off.length > 0 && <table><thead><tr><th>{t('Product')}</th><th className="n wide-only">{t('Expected')}</th><th className="n">{t('Counted')}</th><th className="n">{t('Difference')}</th><th className="n">{t('Worth')}</th></tr></thead><tbody>{off.map(l => <tr key={l.variantId}><td>{l.name}{l.missing.length > 0 && <small>{t('Missing:')} {l.missing.join(', ')}</small>}</td><td className="n wide-only">{num(l.expected)}</td><td className="n">{num(l.counted)}</td><td className="n"><b data-low={l.diff < 0}>{l.diff > 0 && '+'}{num(l.diff)}</b></td><td className="n">{usd(l.value)}</td></tr>)}</tbody></table>}
      <p className="calm">{t('Your stock now matches the count.')}</p><button type="button" className="button" onClick={() => setResult(null)}>{t('Count something else')}</button></div>;
  }
  return (
    <form className="job" onSubmit={onSubmit(submit)}>
      <p className="lead">{t('Count one shelf or category at a time, while you stay open. Sales made after you count are taken into account. Check that every till says Live first.')}</p>
      <div className="two"><Branch me={me} label={t('Branch')} value={branchId} onChange={v => { setBranch(v); setRows({}); }} />
        <Field label={t('What to count')}>{id => <select id={id} value={category} onChange={e => setCategory(e.target.value)}><option value="">{t('Choose a category')}</option><option value="*">{t('Everything')}</option>{categories.map(c => <option key={c}>{c}</option>)}</select>}</Field></div>
      <ItemPicker products={products.filter(p => !p.serials)} onPick={scan} label={t('Or scan items one by one')} />
      {items.length > 0 && <table className="edit-rows"><thead><tr><th>{t('Product')}</th><th>{t('Counted')}</th></tr></thead><tbody>{items.map(({ product: p, variant: v }) => <tr key={v.id}><td>{fullName(p, v)}</td>
        <td>{p.serials ? <div>{rows[v.id] ? <SerialTicks all={serialsOf(v.id, branchId)} picked={rows[v.id].serials} onChange={serials => put(v.id, { serials })} /> : <button type="button" className="button small" onClick={() => put(v.id, { serials: [] })}>{t('Tick the units you find')}</button>}</div>
          : <span className="with-unit"><input aria-label={`${t('Counted')} ${fullName(p, v)}`} inputMode="decimal" value={rows[v.id]?.counted ?? ''} onChange={e => put(v.id, { counted: e.target.value })} />{p.unit !== 'piece' && unitName(p.unit)}</span>}</td></tr>)}</tbody></table>}
      <Problem text={error} />
      <div className="job-foot"><p>{t('{n} counted. Anything left empty is not changed.', { n: done.length })}</p><button className="button primary big" disabled={busy || !done.length}>{t('Finish the count')}</button></div>
    </form>
  );
}

const REASONS = ['Damaged', 'Expired', 'Used in the shop', 'Gift or sample', 'Stolen'];
function WriteOff({ me, products }: { me: Me; products: Product[] }) {
  const serialsOf = useSerials(), { busy, error, save } = useSave();
  const [branchId, setBranch] = useState(me.branches[0].id), [item, setItem] = useState<Item | null>(null), [qty, setQty] = useState('1'), [serials, setSerials] = useState<string[]>([]), [note, setNote] = useState(REASONS[0]);
  const submit = () => save(async () => {
    const n = item!.product.serials ? serials.length : readNumber(qty);
    if (!n || n <= 0) throw new Error(t('Enter how many to take out.'));
    await api('POST', '/stock/adjust', { branchId, variantId: item!.variant.id, qty: -n, note, serials });
    toast(t('Taken out of stock')); setItem(null); setQty('1'); setSerials([]);
  });
  return (
    <form className="job" onSubmit={onSubmit(submit)}>
      <p className="lead">{t('For things that left without being sold. Your name and the reason stay in the history.')}</p>
      <Branch me={me} label={t('Branch')} value={branchId} onChange={v => { setBranch(v); setSerials([]); }} />
      {item ? <div className="chosen"><b>{fullName(item.product, item.variant)}</b><span>{t('{n} in this branch', { n: num(onHand(item.variant, branchId)) })}</span><button type="button" className="quiet" onClick={() => setItem(null)}>{t('Pick another')}</button></div> : <ItemPicker products={products} onPick={setItem} label={t('Scan or find the product')} />}
      {item && <div className="two">{item.product.serials ? <SerialTicks all={serialsOf(item.variant.id, branchId)} picked={serials} onChange={setSerials} /> : <Field label={t('How many')}>{id => <input id={id} inputMode="decimal" value={qty} onChange={e => setQty(e.target.value)} />}</Field>}
        <Field label={t('Why')}>{id => <select id={id} value={note} onChange={e => setNote(e.target.value)}>{REASONS.map(r => <option key={r} value={r}>{t(r)}</option>)}</select>}</Field></div>}
      <Problem text={error} />
      <div className="job-foot"><button className="button primary big" disabled={busy || !item}>{t('Take out of stock')}</button></div>
    </form>
  );
}

interface MoveRow { id: number; qty: number; kind: string; note: string; at: string; branch: string; user: string | null }
const KIND: Record<string, string> = { opening: 'Opening stock', delivery: 'Received', sale: 'Sold', return: 'Returned', transfer_out: 'Moved to {note}', transfer_in: 'Came from {note}', count: 'Corrected by a count', adjust: 'Written off' };
function History({ products }: { products: Product[] }) {
  const [item, setItem] = useState<Item | null>(null);
  const { data, error } = useData<MoveRow[]>(item ? `/stock/${item.variant.id}/history` : null);
  return (
    <div className="job">
      <ItemPicker products={products} onPick={setItem} label={t('See everything that happened to a product')} />
      <Problem text={error} />
      {item && data && <><h2>{fullName(item.product, item.variant)}</h2>
        <table><thead><tr><th>{t('When')}</th><th>{t('What')}</th><th className="wide-only">{t('Branch')}</th><th className="wide-only">{t('Who')}</th><th className="n">{t('Quantity')}</th></tr></thead>
          <tbody>{data.map(m => <tr key={m.id}><td>{dateTime(m.at)}</td><td>{t(KIND[m.kind], { note: m.note })}{m.note && !m.kind.startsWith('transfer') && <small>{t(m.note)}</small>}</td><td className="wide-only">{m.branch}</td><td className="wide-only">{m.user}</td><td className="n"><b data-low={m.qty < 0}>{m.qty > 0 && '+'}{num(m.qty)}</b></td></tr>)}</tbody></table></>}
    </div>
  );
}
