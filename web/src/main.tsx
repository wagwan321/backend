import '@fontsource-variable/space-grotesk';
import '@fontsource-variable/dm-sans';
import '@fontsource/ibm-plex-sans-arabic/arabic-400.css';
import '@fontsource/ibm-plex-sans-arabic/arabic-600.css';
import './styles.css';
import { Banknote, Boxes, ChartNoAxesColumn, KeyRound, LogOut, Menu, Package, ReceiptText, ScanBarcode, Settings as Gear, Users } from 'lucide-react';
import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, go, goLive, lang, leaveLive, onChange, setLang, t, useLive, usePath, type Me } from './core.ts';
import { Empty, Link, Logo, Toasts } from './ui.tsx';
import { Welcome } from './pages/welcome.tsx';
import { Today } from './pages/today.tsx';
import { Products } from './pages/products.tsx';
import { Stock } from './pages/stock.tsx';
import { Sales } from './pages/sales.tsx';
import { Customers } from './pages/customers.tsx';
import { Cash } from './pages/cash.tsx';
import { Settings } from './pages/settings.tsx';
import { ChangePassword, ChoosePassword } from './pages/password.tsx';
import { Envision } from './pages/envision.tsx';
import { sync } from './till/store.ts';
import { Till } from './till/till.tsx';

const PAGES = [
  { to: '/', label: 'Today', icon: ChartNoAxesColumn, role: 1, page: Today },
  { to: '/products', label: 'Products', icon: Package, role: 1, page: Products },
  { to: '/stock', label: 'Stock', icon: Boxes, role: 1, page: Stock },
  { to: '/sales', label: 'Sales', icon: ReceiptText, role: 0, page: Sales },
  { to: '/customers', label: 'Customers', icon: Users, role: 1, page: Customers },
  { to: '/cash', label: 'Cash drawers', icon: Banknote, role: 1, page: Cash },
  { to: '/settings', label: 'Settings', icon: Gear, role: 2, page: Settings },
];
const RANK = { cashier: 0, manager: 1, owner: 2 };

export const LangButton = () => <button type="button" className="quiet" lang={lang === 'ar' ? 'en' : 'ar'} onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}>{lang === 'ar' ? 'English' : 'العربية'}</button>;

const leave = async () => { await api('POST', '/logout').catch(() => {}); window.dispatchEvent(new Event('signed-out')); };

/** What everyone in a paused shop sees. Sales a till had not sent yet still go through, so nothing is lost. */
function Paused({ me }: { me: Me }) {
  useEffect(() => { void sync().catch(() => {}); }, []); // the sales go first; the prices that come after are refused, which is fine
  return <div className="splash"><Empty title={t('{shop} is paused', { shop: me.shop.name })}><p>{t('Nothing was deleted. Contact Envision to switch it back on.')}</p><div className="row"><LangButton /><button type="button" className="quiet" onClick={leave}><LogOut size={15} aria-hidden />{t('Sign out')}</button></div></Empty></div>;
}

function Office({ me }: { me: Me }) {
  const path = usePath(), live = useLive();
  const pages = PAGES.filter(p => RANK[me.user.role] >= p.role);
  const here = pages.find(p => p.to === path) ?? pages[0];
  const Page = here.page;
  const [menu, setMenu] = useState(false); // phones only: the list of pages is folded away
  useEffect(() => setMenu(false), [path]);
  const [secret, setSecret] = useState(false);
  return (
    <div className="office">
      <aside data-menu={menu}>
        <div className="brand"><Logo /><span>{me.shop.name}</span></div>
        <nav aria-label={t('Main')}>{pages.map(p => <Link key={p.to} to={p.to} current={p === here}><p.icon size={19} aria-hidden /><span>{t(p.label)}</span></Link>)}</nav>
        <Link to="/till" className="button primary open-till"><ScanBarcode size={19} aria-hidden /><span className="phone-off">{t('Open the till')}</span><span className="phone-only">{t('Till')}</span></Link>
        <button type="button" className="icon menu-button" aria-expanded={menu} aria-label={t('Menu')} onClick={() => setMenu(!menu)}><Menu size={22} /></button>
        <div className="aside-foot">
          <p className="live" data-state={live}><i />{live === 'live' ? t('Live') : live === 'offline' ? t('No connection, retrying') : t('Connecting')}</p>
          <p className="who">{me.user.name}</p>
          <button type="button" className="quiet" onClick={() => setSecret(true)}><KeyRound size={15} aria-hidden />{t('Change password')}</button>
          <div className="row"><LangButton /><button type="button" className="quiet" onClick={leave}><LogOut size={15} aria-hidden />{t('Sign out')}</button></div>
        </div>
      </aside>
      <main key={here.to}><Page me={me} /></main>
      {secret && <ChangePassword onClose={() => setSecret(false)} />}
    </div>
  );
}

function App() {
  const path = usePath();
  const [me, setMe] = useState<Me | null | 'loading' | 'unreachable' | 'broken'>('loading'); // null: nobody is signed in; broken: the server answers, but with an error
  const [, redraw] = useState(0);
  const load = useCallback(async () => {
    try { const m = await api<Me>('GET', '/me'); setMe(m); goLive(m.version); }
    catch (e) { if ((e as { status: number }).status === 401) setMe(null); else { const why = (e as { status: number }).status ? 'broken' : 'unreachable'; setMe(m => (typeof m === 'string' ? why : m)); } }
  }, []);
  useEffect(() => {
    void load();
    const out = () => { leaveLive(); setMe(null); }, lang = () => redraw(n => n + 1);
    window.addEventListener('signed-out', out); window.addEventListener('lang', lang);
    const off = onChange(load);
    return () => { window.removeEventListener('signed-out', out); window.removeEventListener('lang', lang); off(); };
  }, [load]);

  useEffect(() => { if (me !== 'unreachable' && me !== 'broken') return; const timer = setInterval(load, 5000); return () => clearInterval(timer); }, [me, load]);

  // The till looks after itself: it must open with no internet, when nobody can be asked who is signed in.
  let view;
  if (me && typeof me === 'object' && me.paused) view = <Paused me={me} />;
  else if (me === 'loading' && path === '/till') view = null;
  else if (path === '/till') view = me === null ? <Till me={null} signIn={<Welcome onDone={load} />} /> : <Till me={typeof me === 'string' ? null : me} />;
  else if (me === 'unreachable') view = <div className="splash"><Empty title={t('The office needs a connection.')}><p>{t('Trying again every few seconds. The till still works.')}</p><Link to="/till" className="button primary">{t('Open the till')}</Link></Empty></div>;
  else if (me === 'broken') view = <div className="splash"><Empty title={t('The app cannot reach its database.')}><p>{t('Your internet is fine. This has to be fixed on the server. Trying again every few seconds.')}</p></Empty></div>;
  else if (me === 'loading') view = <div className="splash"><Logo height={40} /></div>;
  else if (!me) view = <Welcome onDone={() => { go('/'); void load(); }} />;
  else view = <Office me={me} />;
  return view;
}

/** Envision's own page and the password links work without a shop. */
function Root() {
  const path = usePath();
  return <>{path === '/envision' ? <Envision /> : path === '/password' ? <ChoosePassword /> : <App />}<Toasts /></>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><Root /></StrictMode>);
if (import.meta.env.PROD && 'serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js');
