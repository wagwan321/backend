// Money and quantity rules, shared by the till and the server so both always reach the same total.
// Dollars are whole cents. Lira are whole lira. Quantities keep three decimals (1.250 kg).

export type Currency = 'USD' | 'LBP';
export type Method = 'cash' | 'card' | 'credit';

export interface Payment { method: Method; currency: Currency; amount: number } // change given back is negative

export interface PriceLine { unitPrice: number; count: number; discount: number; vatExempt: boolean }

export interface PricedLine { gross: number; discount: number; total: number; vat: number }

export interface Priced { gross: number; discount: number; total: number; vat: number; lines: PricedLine[] }

export const roundQty = (n: number) => Math.round(n * 1000) / 1000;

/** Price × quantity in whole cents, without floating-point drift (1.005 × 100 and friends). */
export const lineGross = (unitPrice: number, count: number) => Math.round((unitPrice * Math.round(count * 1000)) / 1000);

/** Shelf prices include VAT, so the tax is taken out of the total rather than added to it. */
export const vatInside = (total: number, vatBps: number) => Math.round((total * vatBps) / (10000 + vatBps));

/** Split an amount over weights so the parts always add up to exactly the amount. */
export function spread(amount: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (amount === 0 || sum === 0) return weights.map(() => 0);
  const exact = weights.map(w => (amount * w) / sum);
  const parts = exact.map(Math.floor);
  let left = amount - parts.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) { if (left <= 0) break; parts[i]++; left--; }
  return parts;
}

export function priceSale(lines: PriceLine[], saleDiscount: number, vatBps: number): Priced {
  const net = lines.map(l => {
    const gross = lineGross(l.unitPrice, l.count);
    const discount = Math.min(Math.max(0, l.discount), gross);
    return { gross, discount, after: gross - discount };
  });
  const afterLines = net.reduce((a, l) => a + l.after, 0);
  const shared = spread(Math.min(Math.max(0, saleDiscount), afterLines), net.map(l => l.after));
  const out = net.map((l, i) => {
    const total = l.after - shared[i];
    return { gross: l.gross, discount: l.discount + shared[i], total, vat: lines[i].vatExempt ? 0 : vatInside(total, vatBps) };
  });
  const sum = (k: keyof PricedLine) => out.reduce((a, l) => a + l[k], 0);
  return { gross: sum('gross'), discount: sum('discount'), total: sum('total'), vat: sum('vat'), lines: out };
}

export const lbpToCents = (lira: number, rate: number) => Math.round((lira * 100) / rate);
export const toCents = (p: { currency: Currency; amount: number }, rate: number) =>
  p.currency === 'USD' ? p.amount : lbpToCents(p.amount, rate);

/** What the customer hands over in lira, rounded to a note that exists. */
export function centsToLbp(cents: number, rate: number, step: number) {
  return Math.round((cents * rate) / 100 / step) * step;
}

/** The most a correct payment can miss the total by, because lira are rounded to real notes. */
export function tolerance(payments: Payment[], rate: number, step: number) {
  const lira = payments.filter(p => p.currency === 'LBP').length;
  return lira === 0 ? 0 : Math.ceil((step * 100) / rate / 2) + lira;
}
