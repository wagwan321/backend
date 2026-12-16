import { useState } from 'react';
import { readSheet } from 'read-excel-file/browser';
import type { Unit } from '../../../shared/presets.ts';
import { api, num, readCents, readNumber, t, usd, type Me } from '../core.ts';
import { Field, Modal, Problem, useSave } from '../ui.tsx';

const COLUMNS = [
  { key: 'name', label: 'Name', words: ['name', 'product', 'item', 'description', 'designation', 'article', 'الاسم', 'المنتج', 'الصنف'] },
  { key: 'label', label: 'Option', words: ['size', 'variant', 'option', 'colour', 'color', 'taille', 'المقاس', 'اللون'] },
  { key: 'price', label: 'Price', words: ['selling price', 'sale price', 'retail', 'price', 'prix', 'السعر', 'سعر البيع'] },
  { key: 'cost', label: 'Cost', words: ['cost', 'purchase price', 'buying price', 'الكلفة', 'سعر الشراء'] },
  { key: 'qty', label: 'In stock', words: ['quantity', 'qty', 'stock', 'on hand', 'quantité', 'الكمية', 'المخزون'] },
  { key: 'barcode', label: 'Barcode', words: ['barcode', 'bar code', 'ean', 'upc', 'الباركود'] },
  { key: 'sku', label: 'Code', words: ['sku', 'code', 'reference', 'ref', 'الرمز'] },
  { key: 'category', label: 'Category', words: ['category', 'family', 'group', 'catégorie', 'الفئة', 'القسم'] },
  { key: 'unit', label: 'Unit', words: ['unit', 'uom', 'unité', 'الوحدة'] },
  { key: 'reorder', label: 'Reorder at', words: ['reorder', 'minimum', 'min stock', 'min', 'الحد الأدنى'] },
] as const;
type Key = (typeof COLUMNS)[number]['key'];
type Map = Partial<Record<Key, number>>;

/** Matches each of our columns to the closest heading: exact words first, then headings that contain them. */
function guess(head: string[]): Map {
  const heads = head.map(h => h.toLowerCase().trim()), used = new Set<number>(), map: Map = {};
  for (const test of [(h: string, w: string) => h === w, (h: string, w: string) => h.includes(w)])
    for (const c of COLUMNS) {
      if (map[c.key] !== undefined) continue;
      for (const w of c.words) { const i = heads.findIndex((h, n) => !used.has(n) && h && test(h, w)); if (i >= 0) { map[c.key] = i; used.add(i); break; } }
    }
  return map;
}

function parseCsv(text: string): string[][] {
  const first = text.slice(0, text.indexOf('\n') + 1 || undefined);
  const sep = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows: string[][] = [[]];
  let cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c; }
    else if (c === '"') quoted = true;
    else if (c === sep) { rows.at(-1)!.push(cell); cell = ''; }
    else if (c === '\n') { rows.at(-1)!.push(cell.replace(/\r$/, '')); cell = ''; rows.push([]); }
    else cell += c;
  }
  rows.at(-1)!.push(cell);
  return rows;
}
const readUnit = (s: string): Unit => { const u = s.toLowerCase().trim(); return /^(kg|kgs|kilo|kilos|كيلو|كغ)$/.test(u) ? 'kg' : /^(m|meter|metre|meters|metres|متر)$/.test(u) ? 'm' : /^(l|liter|litre|liters|litres|ليتر)$/.test(u) ? 'l' : 'piece'; };

interface Result { products: number; items: number; skipped: { row: number; why: string }[] }

export function ImportModal({ me, onClose }: { me: Me; onClose: () => void }) {
  const [sheet, setSheet] = useState<{ head: string[]; rows: string[][]; first: number } | null>(null), [map, setMap] = useState<Map>({});
  const [branchId, setBranch] = useState(me.branches[0].id), [result, setResult] = useState<Result | null>(null);
  const { busy, error, setError, save } = useSave();

  const open = (file: File | undefined) => file && save(async () => {
    let cells: string[][];
    if (/\.(csv|txt|tsv)$/i.test(file.name)) cells = parseCsv((await file.text()).replace(/^﻿/, ''));
    else if (/\.xlsx$/i.test(file.name)) {
      try { cells = ((await readSheet(file)) as unknown[][]).map(r => r.map(c => (c === null || c === undefined ? '' : String(c)))); }
      catch { throw new Error(t('That Excel file could not be opened. Save it again as .xlsx or .csv and retry.')); }
    } else throw new Error(t('Choose an .xlsx or .csv file. In Excel, use Save As to make one.'));
    const at = cells.findIndex(r => r.filter(c => c.trim()).length >= 2);
    if (at < 0 || cells.length < at + 2) throw new Error(t('That file has no rows to import.'));
    const head = cells[at].map(c => c.trim());
    setSheet({ head, rows: cells.slice(at + 1), first: at + 2 }); setMap(guess(head));
  });
  const cell = (r: string[], k: Key) => (map[k] === undefined ? '' : (r[map[k]] ?? '').trim());
  const ready = sheet && map.name !== undefined && map.price !== undefined;

  const send = () => save(async () => {
    const bad: Result['skipped'] = [], rows: object[] = [];
    sheet!.rows.forEach((r, i) => {
      if (!r.some(c => c.trim())) return;
      const row = sheet!.first + i, name = cell(r, 'name'), price = readCents(cell(r, 'price'));
      if (!name) return bad.push({ row, why: t('No name') });
      if (price === null || price < 0) return bad.push({ row, why: t('{name} has no readable price', { name }) });
      const qty = readNumber(cell(r, 'qty')) ?? 0;
      rows.push({ row, name, label: cell(r, 'label'), category: cell(r, 'category'), unit: readUnit(cell(r, 'unit')), barcode: cell(r, 'barcode'), sku: cell(r, 'sku'), price, cost: Math.max(0, readCents(cell(r, 'cost')) ?? 0), qty: Math.max(0, Math.round(qty * 1000) / 1000), reorder: readNumber(cell(r, 'reorder')) });
      if (qty < 0) bad.push({ row, why: t('{name} had less than zero in stock, so it starts at zero', { name }) });
    });
    if (!rows.length) throw new Error(t('None of the rows can be imported. Check that Name and Price point to the right columns.'));
    const r = await api<Result>('POST', '/import', { branchId, rows });
    setResult({ ...r, skipped: [...bad, ...r.skipped].sort((a, b) => a.row - b.row) });
  });

  if (result) return (
    <Modal title={t('Import finished')} onClose={onClose} footer={<button type="button" className="button primary" onClick={onClose}>{t('See products')}</button>}>
      <p className="lead">{t('{products} products added, with {items} items in all.', { products: num(result.products), items: num(result.items) })}</p>
      {result.skipped.length > 0 && <><h3>{t('Rows to check')}</h3><ul className="plain tall">{result.skipped.slice(0, 200).map((s, i) => <li key={i}><span>{t('Row {row}', { row: s.row })}</span><span>{t(s.why)}</span></li>)}</ul></>}
    </Modal>);
  return (
    <Modal wide title={t('Import from Excel')} onClose={onClose} footer={<><Problem text={error} />{sheet && <button type="button" className="button" onClick={() => { setSheet(null); setError(null); }}>{t('Choose another file')}</button>}<button type="button" className="button primary" disabled={!ready || busy} onClick={send}>{busy ? t('Importing') : t('Import {n} rows', { n: num(sheet?.rows.filter(r => r.some(c => c.trim())).length ?? 0) })}</button></>}>
      {!sheet ? <>
        <p className="lead">{t('Any list works, as long as the first row has headings like Name, Price and Quantity. Prices are in dollars.')}</p>
        <label className="drop" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); void open(e.dataTransfer.files[0]); }}><input type="file" accept=".xlsx,.csv,.tsv,.txt" onChange={e => void open(e.target.files?.[0])} /><b>{t('Choose a file')}</b><small>{t('or drop it here (.xlsx or .csv)')}</small></label>
      </> : <>
        <p className="lead">{t('Check that each column is matched correctly.')}</p>
        <div className="map">{COLUMNS.map(c => <Field key={c.key} label={t(c.label)}>{id => <select id={id} value={map[c.key] ?? ''} onChange={e => setMap({ ...map, [c.key]: e.target.value === '' ? undefined : Number(e.target.value) })}><option value="">{c.key === 'name' || c.key === 'price' ? t('Choose a column') : t('Not in my file')}</option>{sheet.head.map((h, i) => <option key={i} value={i}>{h || t('Column {n}', { n: i + 1 })}</option>)}</select>}</Field>)}</div>
        {me.branches.length > 1 && <Field label={t('Put the stock in')}>{id => <select id={id} value={branchId} onChange={e => setBranch(e.target.value)}>{me.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}</Field>}
        <h3>{t('First rows, as they will be read')}</h3>
        <div className="scroll-x"><table><thead><tr><th>{t('Name')}</th><th>{t('Option')}</th><th className="n">{t('Price')}</th><th className="n">{t('Cost')}</th><th className="n">{t('In stock')}</th><th>{t('Barcode')}</th></tr></thead>
          <tbody>{sheet.rows.filter(r => r.some(c => c.trim())).slice(0, 5).map((r, i) => { const p = readCents(cell(r, 'price')), c = readCents(cell(r, 'cost')); return <tr key={i}><td>{cell(r, 'name')}</td><td>{cell(r, 'label')}</td><td className="n">{p === null ? <span className="low">{t('Unreadable')}</span> : usd(p)}</td><td className="n">{c !== null && usd(c)}</td><td className="n">{cell(r, 'qty')}</td><td>{cell(r, 'barcode')}</td></tr>; })}</tbody></table></div>
      </>}
    </Modal>
  );
}
