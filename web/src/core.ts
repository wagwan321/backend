// Talking to the server, staying live, language and number formats.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Features, ShopType, Unit } from '../../shared/presets.ts';
import type { Currency, Method } from '../../shared/money.ts';
import { ar, arPatterns } from './ar.ts';

// What the server sends ----------------------------------------------------------------------------------------------
export interface Me {
  version: number;
  paused: boolean; // Envision stopped this shop for now
  user: { id: string; name: string; role: 'owner' | 'manager' | 'cashier' };
  shop: { id: string; name: string; type: ShopType; features: Features; rate: number; lbpStep: number; vatBps: number; discountAlertBps: number };
  branches: { id: string; name: string }[];
}
export interface Pack { id: string; name: string; qty: number; barcode: string | null; price: number }
export interface Variant { id: string; label: string; sku: string; barcode: string | null; price: number; cost?: number; reorder: number | null; stock: Record<string, number>; packs: Pack[] }
export interface Product { id: string; name: string; category: string; unit: Unit; serials: boolean; options: string[]; vatExempt: boolean; variants: Variant[] }
export interface Customer { id: string; name: string; phone: string; balance: number; lastSale: string | null }
export interface Serial { variantId: string; branchId: string; serial: string }
export interface SaleRow { id: string; receipt: string; total: number; discount: number; cogs?: number; vat: number; at: string; originalId: string | null; branch: string; user: string; customer: string | null; items: string }
export interface SaleDetail extends SaleRow {
  gross: number; rate: number; syncedAt: string; customerId: string | null;
  lines: { id: string; name: string; pack: string; count: number; unitPrice: number; discount: number; total: number; serials: string[]; returned: number; returnedSerials: string[] }[];
  payments: { method: Method; currency: Currency; amount: number }[];
}

// Requests -----------------------------------------------------------------------------------------------------------
export class ApiError extends Error { status: number; constructor(m: string, status: number) { super(m); this.status = status; } }
export const signedOut = () => window.dispatchEvent(new Event('signed-out'));

export async function api<T = any>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
  } catch { throw new ApiError(t('No connection. Check the internet and try again.'), 0); }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && path !== '/login') signedOut();
    throw new ApiError(t(data?.error ?? 'The server is not answering. Try again in a moment.'), res.status);
  }
  if (method !== 'GET') setTimeout(ask); // show our own change straight away
  return data as T;
}

// Live updates: every open window asks for the shop's change number, and reloads what it shows when the number moves. ------
type LiveState = 'connecting' | 'live' | 'offline';
let state: LiveState = 'connecting', seen: number | null = null, timer: ReturnType<typeof setTimeout> | undefined, asking = false;
const watchers = new Set<() => void>(), listeners = new Set<() => void>();
const setState = (s: LiveState) => { if (s !== state) { state = s; watchers.forEach(f => f()); } };
async function ask() {
  if (seen === null || asking) return;
  clearTimeout(timer); asking = true;
  try {
    const { version } = await api<{ version: number }>('GET', '/changes');
    if (seen === null) return; // signed out meanwhile
    const moved = version !== seen;
    seen = version; setState('live');
    if (moved) listeners.forEach(f => f());
  } catch { if (seen !== null) setState('offline'); }
  finally { asking = false; if (seen !== null) timer = setTimeout(ask, document.hidden ? 20_000 : 2000); }
}
/** `version` is the change number that came with the first data, so nothing is missed in between. */
export function goLive(version: number) { if (seen === null) { seen = version; void ask(); } }
export function leaveLive() { seen = null; clearTimeout(timer); setState('connecting'); }
window.addEventListener('offline', () => setState('offline'));
window.addEventListener('online', () => void ask());
document.addEventListener('visibilitychange', () => { if (!document.hidden) void ask(); });
export const useLive = () => useSyncExternalStore(f => { watchers.add(f); return () => watchers.delete(f); }, () => state);
export const onChange = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };

/** Loads a path and keeps it fresh. `data` stays on screen while a newer copy loads. */
export function useData<T>(path: string | null) {
  const [got, setGot] = useState<{ path: string; data: T } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const turn = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const mine = ++turn.current;
    try { const data = await api<T>('GET', path); if (mine === turn.current) { setGot({ path, data }); setError(null); } }
    catch (e) { if (mine === turn.current) setError((e as Error).message); }
  }, [path]);
  useEffect(() => {
    void load();
    let wait: ReturnType<typeof setTimeout>;
    const off = onChange(() => { clearTimeout(wait); wait = setTimeout(load, 120); });
    return () => { off(); clearTimeout(wait); turn.current++; };
  }, [load]);
  return { data: got?.path === path || (got && path?.split('?')[0] === got.path.split('?')[0]) ? got!.data : null, error, reload: load };
}

// Language -----------------------------------------------------------------------------------------------------------
export type Lang = 'en' | 'ar';
export let lang: Lang = localStorage.getItem('lang') === 'ar' ? 'ar' : 'en';
const applyLang = () => { document.documentElement.lang = lang; document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr'; };
applyLang();
export function setLang(l: Lang) { lang = l; localStorage.setItem('lang', l); applyLang(); window.dispatchEvent(new Event('lang')); }
const arabicPattern = (text: string) => { const p = arPatterns.find(([re]) => re.test(text)); return p ? text.replace(p[0], p[1]) : text; };
export function t(text: string, vars: Record<string, string | number> = {}) {
  const s = lang === 'ar' ? (ar[text] ?? arabicPattern(text)) : text;
  return s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
}

// Formats. Western digits in both languages, as on Lebanese receipts. ----------------------------------------------------
const usdFormat = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const numberFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });
const LTR = '⁦', POP = '⁩'; // keeps amounts readable inside Arabic sentences
export const usd = (cents: number) => LTR + usdFormat.format(cents / 100) + POP;
export const lbp = (lira: number) => LTR + `${numberFormat.format(lira)} LL` + POP;
export const money = (amount: number, currency: Currency) => (currency === 'USD' ? usd(amount) : lbp(amount));
export const num = (n: number) => numberFormat.format(n);
const locale = () => (lang === 'ar' ? 'ar-LB-u-nu-latn' : 'en-GB');
const when = (at: string | number, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale(), { timeZone: 'Asia/Beirut', ...o }).format(new Date(at));
export const clock = (at: string | number) => when(at, { hour: '2-digit', minute: '2-digit' });
export const dateTime = (at: string | number) => when(at, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const weekday = (at: string | number) => when(at, { weekday: 'long' });
export const longDay = (at: string | number) => when(at, { weekday: 'long', day: 'numeric', month: 'long' });
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Beirut' }).format(Date.now());
export const unitName = (u: Unit) => t({ piece: 'pieces', kg: 'kg', m: 'm', l: 'litres' }[u]);

const latin = (s: string) => s.replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x660)).replace(/٫/g, '.').replace(/[,٬\s$]/g, '');
/** Reads a typed number. Empty or unreadable gives null. */
export const readNumber = (s: string): number | null => { const x = latin(s); return /^-?(\d+\.?\d*|\.\d+)$/.test(x) ? Number(x) : null; };
export const readCents = (s: string) => { const n = readNumber(s); return n === null ? null : Math.round(n * 100); };
export const showCents = (c: number | null | undefined) => (c == null ? '' : String(Math.round(c * 100) / 10000));

export const fullName = (p: { name: string }, v: { label: string }) => (v.label ? `${p.name} ${v.label}` : p.name);
export const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
export const onHand = (v: Variant, branch?: string) => (branch ? (v.stock[branch] ?? 0) : sum(Object.values(v.stock)));

// Pages --------------------------------------------------------------------------------------------------------------
export function go(to: string) { if (to !== location.pathname) { history.pushState(null, '', to); window.dispatchEvent(new PopStateEvent('popstate')); window.scrollTo(0, 0); } }
export const usePath = () => useSyncExternalStore(f => { window.addEventListener('popstate', f); return () => window.removeEventListener('popstate', f); }, () => location.pathname);

/** Serial numbers typed or scanned one per line, without repeats. */
export const splitLines = (s: string) => [...new Set(s.split(/[\n,]/).map(x => x.trim()).filter(Boolean))];
