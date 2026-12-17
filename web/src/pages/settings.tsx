import { useState } from 'react';
import { FEATURES, type Feature } from '../../../shared/presets.ts';
import { api, readNumber, t, useData, type Me } from '../core.ts';
import { Field, Modal, onSubmit, Problem, Switch, toast, useSave } from '../ui.tsx';
import { StaffPassword } from './password.tsx';

const FEATURE: Record<Feature, [string, string]> = {
  options: ['Sizes, colours and other options', 'One product with many versions'],
  serials: ['Serial numbers', 'Follow each phone or appliance'],
  packs: ['Boxes and cases', 'Buy by the case, sell by the piece'],
  measure: ['Sell by weight or length', 'Kilos, metres and litres'],
  credit: ['Customer accounts', 'Sell now, get paid later'],
};

export function Settings({ me }: { me: Me }) {
  const { shop } = me;
  const { busy, error, save } = useSave();
  const [f, setF] = useState({ name: shop.name, rate: String(shop.rate), step: String(shop.lbpStep), vat: String(shop.vatBps / 100), alert: String(shop.discountAlertBps / 100) });
  const [features, setFeatures] = useState(shop.features);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = () => save(async () => {
    const n = (s: string) => { const x = readNumber(s); if (x === null) throw new Error(t('One of these is not a number.')); return x; };
    await api('PUT', '/settings', { name: f.name, rate: n(f.rate), lbpStep: n(f.step), vatBps: Math.round(n(f.vat) * 100), discountAlertBps: Math.round(n(f.alert) * 100), features });
    toast(t('Saved'));
  });
  return (
    <>
      <header className="page-head"><h1>{t('Settings')}</h1></header>
      <div className="settings">
        <form onSubmit={onSubmit(submit)}>
          <h2>{t('Shop')}</h2>
          <Field label={t('Shop name')}>{id => <input id={id} required value={f.name} onChange={set('name')} />}</Field>
          <div className="two">
            <Field label={t('Lira for one dollar')}>{id => <input id={id} inputMode="decimal" value={f.rate} onChange={set('rate')} />}</Field>
            <Field label={t('Round lira to')}>{id => <select id={id} value={f.step} onChange={set('step')}>{['1000', '5000', '10000', '50000'].map(s => <option key={s} value={s}>{Number(s).toLocaleString('en-US')}</option>)}</select>}</Field>
            <Field label={t('VAT inside your prices (%)')} hint={t('0 if you are not registered.')}>{id => <input id={id} inputMode="decimal" value={f.vat} onChange={set('vat')} />}</Field>
            <Field label={t('Tell me about discounts above (%)')}>{id => <input id={id} inputMode="decimal" value={f.alert} onChange={set('alert')} />}</Field>
          </div>
          <h2>{t('What your shop needs')}</h2>
          <p className="hint">{t('Switched-off features disappear from the screens. Nothing you saved is lost.')}</p>
          {FEATURES.map(x => <Switch key={x} label={t(FEATURE[x][0])} hint={t(FEATURE[x][1])} checked={features[x]} onChange={v => setFeatures({ ...features, [x]: v })} />)}
          <Problem text={error} /><button className="button primary" disabled={busy}>{t('Save')}</button>
        </form>
        <div><Branches me={me} /><Staff me={me} /></div>
      </div>
    </>
  );
}

function Branches({ me }: { me: Me }) {
  const [name, setName] = useState(''), { busy, error, save } = useSave();
  return <section><h2>{t('Branches')}</h2><ul className="plain">{me.branches.map(b => <li key={b.id}>{b.name}</li>)}</ul>
    <form className="inline-form" onSubmit={onSubmit(() => save(async () => { await api('POST', '/branches', { name }); setName(''); toast(t('Branch added')); }))}><Field label={t('New branch')}>{id => <input id={id} required value={name} onChange={e => setName(e.target.value)} />}</Field><button className="button" disabled={busy}>{t('Add branch')}</button></form><Problem text={error} /></section>;
}

interface Person { id: string; name: string; login: string; role: 'owner' | 'manager' | 'cashier'; active: boolean }
const ROLE = { owner: 'Owner', manager: 'Manager', cashier: 'Cashier' };
function Staff({ me }: { me: Me }) {
  const { data, reload } = useData<Person[]>('/staff');
  const [adding, setAdding] = useState(false), [secret, setSecret] = useState<Person | null>(null), { busy, error, save } = useSave();
  const toggle = (p: Person) => save(async () => { await api('POST', `/staff/${p.id}/active`, { active: !p.active }); await reload(); });
  return <section><h2>{t('Staff')}</h2><ul className="plain">{(data ?? []).map(p => <li key={p.id} data-off={!p.active}><span><b>{p.name}</b><small>{t(ROLE[p.role])}{!p.active && `, ${t('switched off')}`}</small></span>{p.id !== me.user.id && <div className="row">{p.active && p.role !== 'owner' && <button type="button" className="button small" onClick={() => setSecret(p)}>{t('New password')}</button>}<button type="button" className="button small" disabled={busy} onClick={() => toggle(p)}>{p.active ? t('Switch off') : t('Switch on')}</button></div>}</li>)}</ul>
    <Problem text={error} /><button type="button" className="button" onClick={() => setAdding(true)}>{t('Add someone')}</button>{adding && <AddPerson onClose={() => { setAdding(false); void reload(); }} />}{secret && <StaffPassword who={secret} onClose={() => setSecret(null)} />}</section>;
}

function AddPerson({ onClose }: { onClose: () => void }) {
  const [f, setF] = useState({ name: '', login: '', password: '', role: 'cashier' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const { busy, error, save } = useSave();
  return <Modal title={t('Add someone')} onClose={onClose} footer={<><Problem text={error} /><button form="person" className="button primary" disabled={busy}>{t('Add')}</button></>}>
    <form id="person" onSubmit={onSubmit(() => save(async () => { await api('POST', '/staff', f); toast(t('{name} can sign in now', { name: f.name })); onClose(); }))}>
      <Field label={t('Name')}>{id => <input id={id} required value={f.name} onChange={set('name')} />}</Field>
      <Field label={t('Job')} hint={f.role === 'cashier' ? t('Sells at the till. Cannot see costs or profit.') : t('Runs products and stock, and sees profit. Cannot change settings.')}>{id => <select id={id} value={f.role} onChange={set('role')}><option value="cashier">{t('Cashier')}</option><option value="manager">{t('Manager')}</option></select>}</Field>
      <Field label={t('Username')}>{id => <input id={id} required minLength={3} autoCapitalize="none" autoComplete="off" value={f.login} onChange={set('login')} />}</Field>
      <Field label={t('Password')} hint={t('At least 8 characters.')}>{id => <input id={id} required minLength={8} type="password" autoComplete="new-password" value={f.password} onChange={set('password')} />}</Field>
    </form></Modal>;
}
