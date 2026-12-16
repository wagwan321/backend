import { useState } from 'react';
import { api, num, onHand, readCents, readNumber, showCents, splitLines, t, type Me, type Product } from '../core.ts';
import { Field, Modal, onSubmit, Problem, toast, useSave } from '../ui.tsx';

/** More of one product has arrived. The same job as Receive in Stock, reached from the product itself. */
export function AddStock({ me, product, onClose }: { me: Me; product: Product; onClose: () => void }) {
  const { busy, error, save } = useSave();
  const [branchId, setBranch] = useState(me.branches[0].id);
  const [rows, setRows] = useState(() => product.variants.map(v => ({ id: v.id, label: v.label, qty: '', serials: '', cost: v.cost ? showCents(Math.round(v.cost)) : '' })));
  const set = (id: string, change: Partial<(typeof rows)[number]>) => setRows(rows.map(r => (r.id === id ? { ...r, ...change } : r)));
  const several = rows.length > 1;
  const submit = () => save(async () => {
    const lines = rows.flatMap(r => {
      const name = r.label || product.name, serials = splitLines(r.serials);
      if (product.serials ? !serials.length : !r.qty.trim()) return [];
      const qty = product.serials ? serials.length : readNumber(r.qty), cost = readCents(r.cost);
      if (!qty || qty <= 0) throw new Error(t('Enter how many {name} you received.', { name }));
      if (cost === null || cost < 0) throw new Error(t('Enter what you paid for {name}.', { name }));
      return [{ variantId: r.id, qty, cost, serials: product.serials ? serials : undefined }];
    });
    if (!lines.length) throw new Error(product.serials ? t('Scan the serial numbers of {name}.', { name: product.name }) : t('Enter how many {name} you received.', { name: product.name }));
    await api('POST', '/stock/receive', { branchId, lines });
    toast(t('Stock added')); onClose();
  });
  return (
    <Modal wide={several} title={t('Add stock: {name}', { name: product.name })} onClose={onClose} footer={<><Problem text={error} /><button form="add-stock" className="button primary" disabled={busy}>{t('Add stock')}</button></>}>
      <form id="add-stock" onSubmit={onSubmit(submit)}>
        <div className="scroll-x"><table className="edit-rows stack"><thead><tr>{several && <th>{t('Option')}</th>}<th className="n">{t('In stock now')}</th><th>{product.serials ? t('Serial numbers') : t('How many to add')}</th><th>{t('You paid, each')} ($)</th></tr></thead>
          <tbody>{rows.map((r, i) => <tr key={r.id}>{several && <td className="full">{r.label}</td>}
            <td className="n" data-l={t('In stock now')}>{num(onHand(product.variants[i], branchId))}</td>
            <td data-l={product.serials ? t('Serial numbers') : t('How many to add')}>{product.serials
              ? <><textarea aria-label={`${t('Serial numbers')} ${r.label}`} rows={3} placeholder={t('Scan each serial number')} value={r.serials} onChange={e => set(r.id, { serials: e.target.value })} /><small>{t('{n} scanned', { n: splitLines(r.serials).length })}</small></>
              : <input aria-label={`${t('How many to add')} ${r.label}`} inputMode="decimal" value={r.qty} onChange={e => set(r.id, { qty: e.target.value })} />}</td>
            <td data-l={`${t('You paid, each')} ($)`}><input aria-label={`${t('You paid, each')} ${r.label}`} inputMode="decimal" value={r.cost} onChange={e => set(r.id, { cost: e.target.value })} /></td></tr>)}</tbody></table></div>
        {product.serials && <p className="hint">{t('Each unit has its own serial number (IMEI), so enter one per line.')}</p>}
        {me.branches.length > 1 && <Field label={t('Into')}>{id => <select id={id} value={branchId} onChange={e => setBranch(e.target.value)}>{me.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}</Field>}
      </form>
    </Modal>
  );
}
