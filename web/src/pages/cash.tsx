import { lbpToCents, type Currency } from '../../../shared/money.ts';
import { clock, dateTime, lbp, money, t, usd, useData, type Me } from '../core.ts';
import { Empty, Problem } from '../ui.tsx';

interface Shift { id: string; openedAt: string; closedAt: string | null; branch: string; till: string; user: string; openUsd: number; openLbp: number; countUsd: number | null; countLbp: number | null; expectedUsd: number; expectedLbp: number; card: number; drawer: { amount: number; currency: Currency; note: string }[] }

export function Cash({ me }: { me: Me }) {
  const { data, error } = useData<Shift[]>('/shifts');
  return (
    <>
      <header className="page-head"><h1>{t('Cash drawers')}</h1></header>
      <Problem text={error} />
      {data && !data.length && <Empty title={t('No drawer has been opened yet')}><p>{t('When a cashier opens the till, the drawer shows up here with what should be in it.')}</p></Empty>}
      {data && data.length > 0 && <table className="rows"><thead><tr><th>{t('Drawer')}</th><th className="wide-only">{t('Who')}</th><th className="n">{t('Should hold')}</th><th className="n wide-only">{t('Counted')}</th><th className="n">{t('Difference')}</th><th className="n wide-only">{t('Card')}</th></tr></thead>
        <tbody>{data.map(s => {
          const gap = s.closedAt ? s.countUsd! - s.expectedUsd + lbpToCents(s.countLbp! - s.expectedLbp, me.shop.rate) : null;
          return <tr key={s.id}><td><b>{s.branch}</b><small>{s.closedAt ? t('{from} to {to}', { from: dateTime(s.openedAt), to: clock(s.closedAt) }) : t('Open since {time}', { time: dateTime(s.openedAt) })}</small>{s.drawer.map((d, i) => <small key={i}>{d.note}: {money(d.amount, d.currency)}</small>)}</td><td className="wide-only">{s.user}</td>
            <td className="n">{usd(s.expectedUsd)}<small>{lbp(s.expectedLbp)}</small></td><td className="n wide-only">{s.closedAt ? <>{usd(s.countUsd!)}<small>{lbp(s.countLbp!)}</small></> : t('Not closed')}</td>
            <td className="n">{gap === null ? '' : Math.abs(gap) < 100 ? t('Matches') : <b data-low={gap < 0}>{gap < 0 ? t('{amount} short', { amount: usd(-gap) }) : t('{amount} over', { amount: usd(gap) })}</b>}</td><td className="n wide-only">{usd(s.card)}</td></tr>;
        })}</tbody></table>}
    </>
  );
}
