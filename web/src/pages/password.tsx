import { useEffect, useState } from 'react';
import { api, t, type ApiError } from '../core.ts';
import { LangButton } from '../main.tsx';
import { Empty, Field, Logo, Modal, onSubmit, Problem, toast, useSave } from '../ui.tsx';

/** Opened from a private link. The secret part sits after the #, so it is never sent along with the address. */
export function ChoosePassword() {
  const [token] = useState(() => location.hash.slice(1));
  const [who, setWho] = useState<{ name: string; login: string; shop: string | null } | null>(null), [gone, setGone] = useState<string | null>(null);
  const [password, setPassword] = useState(''), { busy, error, save } = useSave();
  useEffect(() => { api('POST', '/password/check', { token }).then(setWho, e => setGone((e as ApiError).message)); }, [token]);
  const send = () => save(async () => { const { to } = await api<{ to: string }>('POST', '/password/set', { token, password }); location.replace(to); });
  const least = who?.shop ? 8 : 12;
  return <div className="splash">
    {gone ? <Empty title={gone}><a className="button" href="/">{t('Go to sign in')}</a></Empty> : who && <form className="sheet" onSubmit={onSubmit(send)}>
      <div className="sheet-top"><Logo height={26} /><LangButton /></div>
      <h2>{t('Welcome, {name}. Choose your password', { name: who.name })}</h2>
      {who.shop && <p className="lead">{who.shop}</p>}
      <Field label={t('Username')}>{id => <input id={id} readOnly autoComplete="username" value={who.login} />}</Field>
      <Field label={t('New password')} hint={least === 8 ? t('At least 8 characters.') : t('At least 12 characters.')}>{id => <input id={id} required autoFocus type="password" minLength={least} autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} />}</Field>
      <Problem text={error} />
      <button className="button primary big" disabled={busy}>{t('Save and sign in')}</button>
    </form>}
  </div>;
}

/** Anybody who is signed in can change their own password. */
export function ChangePassword({ onClose }: { onClose: () => void }) {
  const [f, setF] = useState({ current: '', password: '' }), { busy, error, save } = useSave();
  const submit = () => save(async () => { await api('POST', '/password', f); toast(t('Password changed')); onClose(); });
  return <Modal title={t('Change your password')} onClose={onClose} footer={<><Problem text={error} /><button form="change-password" className="button primary" disabled={busy}>{t('Change password')}</button></>}>
    <form id="change-password" onSubmit={onSubmit(submit)}>
      <Field label={t('Current password')}>{id => <input id={id} required type="password" autoComplete="current-password" value={f.current} onChange={e => setF({ ...f, current: e.target.value })} />}</Field>
      <Field label={t('New password')} hint={t('At least 8 characters.')}>{id => <input id={id} required type="password" minLength={8} autoComplete="new-password" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} />}</Field>
      <p className="hint">{t('You will be signed out on your other devices.')}</p>
    </form></Modal>;
}

/** The owner gives somebody on the staff a new password. */
export function StaffPassword({ who, onClose }: { who: { id: string; name: string }; onClose: () => void }) {
  const [password, setPassword] = useState(''), { busy, error, save } = useSave();
  const submit = () => save(async () => { await api('POST', `/staff/${who.id}/password`, { password }); toast(t('{name} has a new password', { name: who.name })); onClose(); });
  return <Modal title={t('New password for {name}', { name: who.name })} onClose={onClose} footer={<><Problem text={error} /><button form="staff-password" className="button primary" disabled={busy}>{t('Change password')}</button></>}>
    <form id="staff-password" onSubmit={onSubmit(submit)}>
      <Field label={t('New password')} hint={t('At least 8 characters.')}>{id => <input id={id} required type="password" minLength={8} autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} />}</Field>
      <p className="hint">{t('Tell them the new password. They will have to sign in again.')}</p>
    </form></Modal>;
}
