import { Barcode, Plus, Trash2, Upload } from 'lucide-react';
import { useMemo, useState } from 'react';
import { PRESETS, UNITS, type Unit } from '../../../shared/presets.ts';
import { api, num, onHand, readCents, readNumber, showCents, sum, t, unitName, usd, useData, type Me, type Product } from '../core.ts';
import { Empty, Field, Modal, onSubmit, Problem, Switch, toast, useSave } from '../ui.tsx';
import { AddStock } from './add-stock.tsx';
import { ImportModal } from './import.tsx';

export function Products({ me }: { me: Me }) {
  const { data, error } = useData<Product[]>('/products');
  const [search, setSearch] = useState(''), [category, setCategory] = useState('');
  const [edit, setEdit] = useState<Product | 'new' | null>(null), [adding, setAdding] = useState<Product | null>(null), [importing, setImporting] = useState(false);
  const categories = useMemo(() => [...new Set((data ?? []).map(p => p.category).filter(Boolean))].sort(), [data]);
  const shown = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    return (data ?? []).filter(p => (!category || p.category === category) && words.every(w => `${p.name} ${p.category} ${p.variants.map(v => `${v.label} ${v.sku} ${v.barcode ?? ''}`).join(' ')}`.toLowerCase().includes(w)));
  }, [data, search, category]);

  return (
    <>
      <header className="page-head"><h1>{t('Products')}</h1>
        <div className="row"><button type="button" className="button" onClick={() => setImporting(true)}><Upload size={17} aria-hidden />{t('Import from Excel')}</button><button type="button" className="button primary" onClick={() => setEdit('new')}><Plus size={18} aria-hidden />{t('Add product')}</button></div>
      </header>
      <Problem text={error} />
      {data && !data.length ? (
        <Empty title={t('Add your first product')}><p>{t('Type it in, or bring your whole list over from an Excel file.')}</p><div className="row"><button type="button" className="button primary" onClick={() => setEdit('new')}>{t('Add product')}</button><button type="button" className="button" onClick={() => setImporting(true)}>{t('Import from Excel')}</button></div></Empty>
      ) : data && <>
        <div className="filters">
          <input type="search" aria-label={t('Search products')} placeholder={t('Name, code or barcode')} value={search} onChange={e => setSearch(e.target.value)} />
          {categories.length > 0 && <select aria-label={t('Category')} value={category} onChange={e => setCategory(e.target.value)}><option value="">{t('All categories')}</option>{categories.map(c => <option key={c}>{c}</option>)}</select>}
          <p className="count">{t('{n} products', { n: num(shown.length) })}</p>
        </div>
        <table className="rows"><thead><tr><th>{t('Product')}</th><th className="wide-only">{t('Category')}</th><th className="n">{t('Price')}</th><th className="n wide-only">{t('Cost')}</th>
          {me.branches.map(b => <th key={b.id} className="n wide-only">{b.name}</th>)}<th className="n">{t('In stock')}</th><th /></tr></thead>
          <tbody>{shown.slice(0, 300).map(p => {
            const prices = p.variants.map(v => v.price), low = Math.min(...prices), high = Math.max(...prices), total = sum(p.variants.map(v => onHand(v)));
            const short = p.variants.some(v => v.reorder !== null && onHand(v) <= v.reorder);
            return <tr key={p.id}><td><button type="button" className="name" onClick={() => setEdit(p)}>{p.name}</button>{p.variants.length > 1 && <small>{t('{n} options', { n: p.variants.length })}</small>}</td>
              <td className="wide-only">{p.category}</td><td className="n">{low === high ? usd(low) : `${usd(low)} – ${usd(high)}`}</td><td className="n wide-only">{usd(Math.round(sum(p.variants.map(v => v.cost ?? 0)) / Math.max(1, p.variants.length)))}</td>
              {me.branches.map(b => <td key={b.id} className="n wide-only">{num(sum(p.variants.map(v => onHand(v, b.id))))}</td>)}
              <td className="n"><b data-low={short}>{num(total)}</b>{p.unit !== 'piece' && <> {unitName(p.unit)}</>}{short && <small className="low">{t('Low')}</small>}</td>
              <td className="n"><button type="button" className="button small" aria-label={`${t('Add stock')}: ${p.name}`} onClick={() => setAdding(p)}><Plus size={16} aria-hidden /><span className="phone-off">{t('Add stock')}</span></button></td></tr>;
          })}</tbody></table>
        {shown.length > 300 && <p className="calm">{t('Showing the first 300. Search to find the rest.')}</p>}
        {!shown.length && <p className="calm">{t('Nothing matches. Try fewer words.')}</p>}
      </>}
      {adding && <AddStock me={me} product={adding} onClose={() => setAdding(null)} />}
      {edit && <Editor me={me} product={edit === 'new' ? null : edit} live={edit === 'new' ? undefined : data?.find(p => p.id === edit.id)} categories={categories} onClose={() => setEdit(null)} />}
      {importing && <ImportModal me={me} onClose={() => setImporting(false)} />}
    </>
  );
}

interface PackRow { name: string; qty: string; price: string; barcode: string }
interface Row { id?: string; label: string; price: string; barcode: string; reorder: string; openQty: string; openCost: string; stock: number; cost?: number }

/** An in-store barcode (the 2xx range is reserved for shops' own use) with a valid check digit. */
function newBarcode() {
  const digits = '2' + Array.from(crypto.getRandomValues(new Uint8Array(11)), b => b % 10).join('');
  const total = [...digits].reduce((a, d, i) => a + Number(d) * (i % 2 ? 3 : 1), 0);
  return digits + ((10 - (total % 10)) % 10);
}
const split = (s: string) => [...new Set(s.split(/[,،\n]/).map(x => x.trim()).filter(Boolean))];

function Editor({ me, product, live, categories, onClose }: { me: Me; product: Product | null; live?: Product; categories: string[]; onClose: () => void }) {
  const { features, type } = me.shop;
  const { busy, error, setError, save } = useSave();
  const [name, setName] = useState(product?.name ?? ''), [category, setCategory] = useState(product?.category ?? '');
  const [unit, setUnit] = useState<Unit>(product?.unit ?? 'piece'), [serials, setSerials] = useState(product?.serials ?? false), [vatExempt, setExempt] = useState(product?.vatExempt ?? false);
  const [branchId, setBranch] = useState(me.branches[0].id);
  const [optionNames] = useState(() => (product?.options.length ? product.options : PRESETS[type].options));
  const [optionValues, setValues] = useState(() => optionNames.map((_, i) => [...new Set((product?.variants ?? []).map(v => v.label.split(' / ')[i]).filter(Boolean))].join(', ')));
  const blank = (label = ''): Row => ({ label, price: '', barcode: '', reorder: '', openQty: '', openCost: '', stock: 0 });
  const [rows, setRows] = useState<Row[]>(() => product ? product.variants.map(v => ({ id: v.id, label: v.label, price: showCents(v.price), barcode: v.barcode ?? '', reorder: v.reorder === null ? '' : String(v.reorder), openQty: '', openCost: '', stock: onHand(v), cost: v.cost })) : [blank()]);
  const [packs, setPacks] = useState<PackRow[]>(() => (product?.variants[0]?.packs ?? []).map(p => ({ name: p.name, qty: String(p.qty), price: showCents(p.price), barcode: p.barcode ?? '' })));
  const [adding, setAdding] = useState(false);
  const now = (r: Row) => live?.variants.find(v => v.id === r.id); // stock keeps moving while this is open
  const stock = (r: Row) => { const v = now(r); return v ? onHand(v) : r.stock; };
  const several = rows.length > 1 || rows[0]?.label !== '';
  const setRow = (i: number, change: Partial<Row>) => setRows(rows.map((r, n) => (n === i ? { ...r, ...change } : r)));
  const fill = (k: 'price' | 'reorder' | 'openQty' | 'openCost') => setRows(rows.map(r => ({ ...r, [k]: r[k] || rows[0][k] })));

  const build = (values: string[]) => {
    setValues(values);
    const lists = values.map(split).filter(l => l.length);
    const labels = lists.reduce<string[]>((all, list) => (all.length ? all.flatMap(a => list.map(v => `${a} / ${v}`)) : list), []);
    if (labels.length > 300) return setError(t('That makes more than 300 options. Split it into two products.'));
    const next = labels.length ? labels.map(label => rows.find(r => r.label === label) ?? { ...blank(label), price: rows[0]?.price ?? '', reorder: rows[0]?.reorder ?? '', openCost: rows[0]?.openCost ?? '' }) : [rows.find(r => !r.label) ?? blank()];
    const losing = rows.find(r => stock(r) !== 0 && !next.includes(r));
    if (losing) return setError(t('{name} still has {n} in stock, so it cannot be removed.', { name: losing.label || name, n: num(stock(losing)) }));
    setError(null); setRows(next);
  };

  const submit = () => save(async () => {
    const bad = rows.find(r => readCents(r.price) === null || readCents(r.price)! < 0);
    if (bad) throw new Error(t('Enter a price for {name}.', { name: bad.label || name || t('this product') }));
    const body = {
      name, category, unit, serials, vatExempt, branchId, options: several ? optionNames.filter((_, i) => split(optionValues[i]).length || product?.options[i]).slice(0, 3) : [],
      variants: rows.map(r => ({ id: r.id, label: r.label, price: readCents(r.price), barcode: r.barcode, reorder: readNumber(r.reorder), openQty: serials ? null : readNumber(r.openQty), openCost: readCents(r.openCost),
        packs: several ? [] : packs.filter(p => p.name || p.qty || p.price).map(p => {
          const qty = readNumber(p.qty), price = readCents(p.price);
          if (!p.name || !qty || price === null) throw new Error(t('Each box needs a name, how many it holds, and a price.'));
          return { name: p.name, qty, price, barcode: p.barcode };
        }) })),
    };
    await api(product ? 'PUT' : 'POST', product ? `/products/${product.id}` : '/products', body);
    toast(product ? t('Saved') : t('{name} added', { name }));
    onClose();
  });
  const remove = () => save(async () => { await api('POST', `/products/${product!.id}/archive`); toast(t('{name} removed', { name })); onClose(); });

  return (<>
    <Modal wide title={product ? product.name : t('Add product')} onClose={onClose}
      footer={<><Problem text={error} />{product && <button type="button" className="button danger" disabled={busy} onClick={remove}>{t('Remove product')}</button>}<button form="product" className="button primary" disabled={busy}>{product ? t('Save') : t('Add product')}</button></>}>
      <form id="product" onSubmit={onSubmit(submit)}>
        <div className="two">
          <Field label={t('Name')}>{id => <input id={id} required value={name} onChange={e => setName(e.target.value)} />}</Field>
          <Field label={t('Category')}>{id => <><input id={id} list="categories" value={category} onChange={e => setCategory(e.target.value)} /><datalist id="categories">{categories.map(c => <option key={c} value={c} />)}</datalist></>}</Field>
        </div>
        {(features.options || several) && <div className="two">{optionNames.slice(0, 2).map((n, i) => <Field key={n} label={t(n)} hint={i === 0 ? t('Separate with commas. Leave empty if there is only one kind.') : undefined}>{id => <input id={id} defaultValue={optionValues[i]} onBlur={e => { if (e.target.value !== optionValues[i]) build(optionValues.map((v, k) => (k === i ? e.target.value : v))); }} placeholder={n === 'Size' ? 'S, M, L' : n === 'Colour' ? t('Black, White') : ''} />}</Field>)}</div>}
        {(features.measure || unit !== 'piece') && <Field label={t('Sold by')}>{id => <select id={id} value={unit} onChange={e => setUnit(e.target.value as Unit)}>{UNITS.map(u => <option key={u} value={u}>{t({ piece: 'The piece', kg: 'The kilo', m: 'The metre', l: 'The litre' }[u])}</option>)}</select>}</Field>}

        <div className="scroll-x"><table className="edit-rows stack"><thead><tr>{several && <th>{t('Option')}</th>}<th>{t('Price')} ($)</th><th>{t('Barcode')}</th><th>{t('Reorder at')}</th>{product ? <><th className="n">{t('In stock')}</th><th className="n">{t('Cost')}</th></> : <>{!serials && <th>{t('In stock now')}</th>}<th>{t('You paid')} ($)</th></>}</tr></thead>
          <tbody>{rows.map((r, i) => (
            <tr key={r.id ?? r.label}>{several && <td className="full">{r.label}</td>}
              <td data-l={`${t('Price')} ($)`}><input aria-label={`${t('Price')} ${r.label}`} inputMode="decimal" required value={r.price} onChange={e => setRow(i, { price: e.target.value })} onBlur={i === 0 && several ? () => fill('price') : undefined} /></td>
              <td data-l={t('Barcode')}><span className="with-button"><input aria-label={`${t('Barcode')} ${r.label}`} value={r.barcode} onChange={e => setRow(i, { barcode: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} />{!r.barcode && <button type="button" className="icon" title={t('Create a barcode')} aria-label={`${t('Create a barcode')} ${r.label}`} onClick={() => setRow(i, { barcode: newBarcode() })}><Barcode size={18} /></button>}</span></td>
              <td data-l={t('Reorder at')}><input aria-label={`${t('Reorder at')} ${r.label}`} inputMode="decimal" value={r.reorder} onChange={e => setRow(i, { reorder: e.target.value })} onBlur={i === 0 && several ? () => fill('reorder') : undefined} /></td>
              {product ? <><td className="n" data-l={t('In stock')}>{num(stock(r))}</td><td className="n" data-l={t('Cost')}>{usd(Math.round(now(r)?.cost ?? r.cost ?? 0))}</td></> : <>
                {!serials && <td data-l={t('In stock now')}><input aria-label={`${t('In stock now')} ${r.label}`} inputMode="decimal" value={r.openQty} onChange={e => setRow(i, { openQty: e.target.value })} /></td>}
                <td data-l={`${t('You paid')} ($)`}><input aria-label={`${t('You paid')} ${r.label}`} inputMode="decimal" value={r.openCost} onChange={e => setRow(i, { openCost: e.target.value })} onBlur={i === 0 && several ? () => fill('openCost') : undefined} /></td></>}
            </tr>))}</tbody></table></div>
        {product && <div className="row"><button type="button" className="button small" onClick={() => setAdding(true)}><Plus size={16} aria-hidden />{t('Add stock')}</button><p className="hint">{t('If the number is wrong, do a count in Stock.')}</p></div>}

        {(features.packs || packs.length > 0) && !several && <fieldset className="packs"><legend>{t('Boxes and cases')}</legend>
          {packs.map((p, i) => { const set = (k: keyof PackRow) => (e: { target: { value: string } }) => setPacks(packs.map((x, n) => (n === i ? { ...x, [k]: e.target.value } : x)));
            return <div className="pack" key={i}><input aria-label={t('Box name')} placeholder={t('Case of 24')} value={p.name} onChange={set('name')} /><input aria-label={t('How many inside')} inputMode="decimal" placeholder={t('How many inside')} value={p.qty} onChange={set('qty')} /><input aria-label={t('Box price')} inputMode="decimal" placeholder={`${t('Price')} ($)`} value={p.price} onChange={set('price')} /><input aria-label={t('Box barcode')} placeholder={t('Barcode')} value={p.barcode} onChange={set('barcode')} onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} /><button type="button" className="icon" aria-label={t('Remove')} onClick={() => setPacks(packs.filter((_, n) => n !== i))}><Trash2 size={18} /></button></div>; })}
          <button type="button" className="button small" onClick={() => setPacks([...packs, { name: '', qty: '', price: '', barcode: '' }])}><Plus size={16} aria-hidden />{t('Add a box size')}</button>
        </fieldset>}
        {(features.serials || serials) && <Switch label={t('Every unit has its own serial number')} hint={product ? undefined : t('Save the product, then add units in Stock by scanning each serial.')} checked={serials} onChange={setSerials} />}
        {me.shop.vatBps > 0 && <Switch label={t('No VAT on this product')} checked={vatExempt} onChange={setExempt} />}
        {!product && !serials && me.branches.length > 1 && <Field label={t('Where is the stock now?')}>{id => <select id={id} value={branchId} onChange={e => setBranch(e.target.value)}>{me.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}</Field>}
      </form>
    </Modal>
    {adding && <AddStock me={me} product={live ?? product!} onClose={() => setAdding(false)} />}
  </>);
}
