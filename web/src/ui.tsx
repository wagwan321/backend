import { X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { fullName, go, t, type Product, type Variant } from './core.ts';

export const Logo = ({ height = 22 }: { height?: number }) => <img className="logo" src="/logo-ev.png" alt="Envision" height={height} />;

export function Link({ to, className, children, current }: { to: string; className?: string; children: ReactNode; current?: boolean }) {
  return <a href={to} className={className} aria-current={current ? 'page' : undefined} onClick={e => { if (!e.metaKey && !e.ctrlKey && e.button === 0) { e.preventDefault(); go(to); } }}>{children}</a>;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return <div className="field"><label htmlFor={id}>{label}</label>{children(id)}{hint && <p className="hint">{hint}</p>}</div>;
}

export function Switch({ label, hint, checked, onChange, disabled }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className="switch">
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />
      <span><b>{label}</b>{hint && <small>{hint}</small>}</span>
    </label>
  );
}

/** A window over the page. Escape and the close button both call onClose. */
export function Modal({ title, onClose, children, wide, footer }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; footer?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    // The browser would start on the close button. Start where the typing happens, or on the main button.
    (d.querySelector<HTMLElement>('.modal-body :is(input:not([type=radio], [type=checkbox], [type=file]), select, textarea):enabled') ?? d.querySelector<HTMLElement>('footer .primary:enabled'))?.focus();
    return () => d.close();
  }, []);
  return (
    <dialog ref={ref} className={wide ? 'modal wide' : 'modal'} aria-label={title} onCancel={e => { e.preventDefault(); onClose(); }}>
      <header><h2>{title}</h2><button type="button" className="icon" onClick={onClose} aria-label={t('Close')}><X size={20} /></button></header>
      <div className="modal-body">{children}</div>
      {footer && <footer>{footer}</footer>}
    </dialog>
  );
}

/** Runs something that saves: one at a time, with its error shown beside the button. */
export function useSave() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (job: () => Promise<unknown>) => {
    if (busy) return false;
    setBusy(true); setError(null);
    try { await job(); return true; } catch (e) { setError((e as Error).message); return false; } finally { setBusy(false); }
  };
  return { busy, error, setError, save };
}
export const Problem = ({ text }: { text: string | null }) => (text ? <p className="problem" role="alert">{text}</p> : null);
export const onSubmit = (f: () => void) => (e: FormEvent) => { e.preventDefault(); f(); };

let showToast: (text: string) => void = () => {};
export const toast = (text: string) => showToast(text);
export function Toasts() {
  const [text, setText] = useState(''), [on, setOn] = useState(false); // the words stay while it fades out
  useEffect(() => { let timer: ReturnType<typeof setTimeout>; showToast = x => { setText(x); setOn(true); clearTimeout(timer); timer = setTimeout(() => setOn(false), 3500); }; return () => clearTimeout(timer); }, []);
  return <div className="toast" role="status" aria-live="polite" data-on={on}>{text}</div>;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty"><p className="empty-title">{title}</p>{children}</div>;
}

export interface Item { product: Product; variant: Variant }
export const allItems = (products: Product[]): Item[] => products.flatMap(product => product.variants.map(variant => ({ product, variant })));
export function findItems(items: Item[], search: string, limit = 60): Item[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return items.slice(0, limit);
  const hits: Item[] = [];
  for (const i of items) {
    const hay = `${i.product.name} ${i.variant.label} ${i.variant.sku} ${i.variant.barcode ?? ''} ${i.product.category}`.toLowerCase();
    if (words.every(w => hay.includes(w)) && hits.push(i) >= limit) break;
  }
  return hits;
}

/** Type a name or scan a barcode to add a product to a list. */
export function ItemPicker({ products, onPick, label }: { products: Product[]; onPick: (i: Item, pack?: Variant['packs'][number]) => void; label: string }) {
  const [search, setSearch] = useState(''), [active, setActive] = useState(0);
  const items = useMemo(() => allItems(products), [products]);
  const hits = useMemo(() => (search.trim() ? findItems(items, search, 8) : []), [items, search]);
  const id = useId();
  const pick = (i: Item, pack?: Variant['packs'][number]) => { onPick(i, pack); setSearch(''); setActive(0); };
  const enter = () => {
    const code = search.trim();
    if (!code) return;
    for (const i of items) {
      if (i.variant.barcode === code) return pick(i);
      const pack = i.variant.packs.find(p => p.barcode === code);
      if (pack) return pick(i, pack);
    }
    if (hits[active]) pick(hits[active]);
  };
  return (
    <div className="picker">
      <label htmlFor={id}>{label}</label>
      <input id={id} type="search" autoComplete="off" value={search} placeholder={t('Name, code or barcode')} role="combobox" aria-expanded={hits.length > 0} aria-controls={`${id}-list`} aria-activedescendant={hits[active] ? `${id}-${active}` : undefined}
        onChange={e => { setSearch(e.target.value); setActive(0); }}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); enter(); }
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(a + 1, hits.length - 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(a - 1, 0)); }
        }} />
      {search.trim() && (
        <ul id={`${id}-list`} role="listbox" aria-label={label}>
          {hits.map((i, n) => <li key={i.variant.id} id={`${id}-${n}`} role="option" aria-selected={n === active} onPointerDown={e => { e.preventDefault(); pick(i); }}><span>{fullName(i.product, i.variant)}</span><small>{i.variant.barcode}</small></li>)}
          {!hits.length && <li className="none" role="option" aria-selected={false}>{t('Nothing matches. Check the spelling or add it in Products.')}</li>}
        </ul>
      )}
    </div>
  );
}
