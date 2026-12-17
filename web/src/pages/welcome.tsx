import { useEffect, useState } from 'react';
import { PRESETS, SHOP_TYPES, type ShopType } from '../../../shared/presets.ts';
import { api, t } from '../core.ts';
import { LangButton } from '../main.tsx';
import { Field, Logo, onSubmit, Problem, Switch, useSave } from '../ui.tsx';

export function Welcome({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<'in' | 'new'>('in');
  const [demo, setDemo] = useState(false), [locked, setLocked] = useState(false), [asking, setAsking] = useState(false), [code, setCode] = useState('');
  const { busy, error, setError, save } = useSave();
  const [f, setF] = useState({ shop: '', type: 'clothing' as ShopType, branch: '', name: '', login: '', password: '', vat: false });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const enter = (c: string) => save(async () => { await api('POST', '/enter', { code: c }); setLocked(false); setAsking(false); });
  useEffect(() => {
    api('GET', '/hello').then(r => {
      setDemo(r.demo); setLocked(r.locked);
      // A link ending in #code=... carries the access code with it.
      const given = new URLSearchParams(location.hash.slice(1)).get('code');
      if (given) history.replaceState(null, '', location.pathname);
      if (given && r.locked) { setAsking(true); setCode(given); void enter(given); }
    }).catch(() => {});
  }, []);
  const send = () => save(async () => {
    if (mode === 'in') await api('POST', '/login', { login: f.login, password: f.password });
    else await api('POST', '/signup', f);
    onDone();
  });
  const sample = (type: ShopType) => save(async () => { await api('POST', '/demo', { type }); onDone(); });

  return (
    <div className="welcome">
      <header><Logo height={26} /><LangButton /></header>
      <div className="welcome-body">
        <section className="welcome-say">
          <h1>{t('Know where your money and your stock are.')}</h1>
          <p>{t('Every sale updates your stock, your cash and your profit as it happens. The till keeps selling when the internet cuts.')}</p>
          {demo && !locked && <div className="samples">
            <p>{t('Look around in a sample shop')}</p>
            <div className="row">{(['electronics', 'clothing', 'minimarket'] as const).map(x => <button type="button" key={x} className="button" disabled={busy} onClick={() => sample(x)}>{t(PRESETS[x].label)}</button>)}</div>
          </div>}
        </section>
        {asking ? <form className="sheet" onSubmit={onSubmit(() => enter(code))}>
          <h2>{t('This test version is private')}</h2>
          <Field label={t('Access code')} hint={t('It came with the link you were sent.')}>{id => <input id={id} required autoComplete="off" autoCapitalize="none" spellCheck={false} value={code} onChange={e => setCode(e.target.value)} />}</Field>
          <Problem text={error} />
          <button className="button primary big" disabled={busy}>{t('Continue')}</button>
          <button type="button" className="quiet center" onClick={() => { setAsking(false); setError(null); }}>{t('Already have a shop? Sign in')}</button>
        </form> : <form className="sheet" onSubmit={onSubmit(send)}>
          <h2>{mode === 'in' ? t('Sign in') : t('Set up your shop')}</h2>
          {mode === 'new' && <>
            <Field label={t('Shop name')}>{id => <input id={id} required value={f.shop} onChange={set('shop')} />}</Field>
            <fieldset className="types"><legend>{t('What do you sell?')}</legend>
              {SHOP_TYPES.map(x => <label key={x}><input type="radio" name="type" checked={f.type === x} onChange={() => setF({ ...f, type: x })} /><span><b>{t(PRESETS[x].label)}</b><small>{t(PRESETS[x].hint)}</small></span></label>)}
            </fieldset>
            <div className="two">
              <Field label={t('First branch')}>{id => <input id={id} required value={f.branch} onChange={set('branch')} placeholder={t('For example Hamra')} />}</Field>
              <Field label={t('Your name')}>{id => <input id={id} required autoComplete="name" value={f.name} onChange={set('name')} />}</Field>
            </div>
            <Switch label={t('Registered for VAT')} hint={t('Takes 11% VAT out of your shelf prices. You can change the rate later.')} checked={f.vat} onChange={vat => setF({ ...f, vat })} />
          </>}
          <Field label={t('Email or username')}>{id => <input id={id} required minLength={3} autoComplete="username" autoCapitalize="none" value={f.login} onChange={set('login')} />}</Field>
          <Field label={t('Password')} hint={mode === 'new' ? t('At least 8 characters.') : undefined}>{id => <input id={id} required type="password" minLength={mode === 'new' ? 8 : 1} autoComplete={mode === 'in' ? 'current-password' : 'new-password'} value={f.password} onChange={set('password')} />}</Field>
          <Problem text={error} />
          <button className="button primary big" disabled={busy}>{mode === 'in' ? t('Sign in') : t('Create my shop')}</button>
          {mode === 'in' && <p className="hint">{t('Forgot your password? Ask the shop owner for a new one. Owners can ask Envision.')}</p>}
          {locked ? <button type="button" className="quiet center" onClick={() => { setAsking(true); setError(null); }}>{t('I have an access code')}</button> : <button type="button" className="quiet center" onClick={() => { setMode(mode === 'in' ? 'new' : 'in'); setError(null); }}>{mode === 'in' ? t('New here? Set up your shop') : t('Already have a shop? Sign in')}</button>}
        </form>}
      </div>
    </div>
  );
}
