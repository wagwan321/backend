// The kinds of value the API accepts, defined once.
import { z } from 'zod';

const threeDecimals = (n: number) => Math.abs(n * 1000 - Math.round(n * 1000)) < 1e-6;

export const id = z.uuid();
export const text = (max = 120) => z.string().trim().max(max);
export const name = text().min(1);
export const cents = z.number().int().min(0).max(1_000_000_000);
export const lira = z.number().int().min(0).max(1e14);
export const qty = z.number().positive().max(1_000_000).refine(threeDecimals, 'Use at most three decimals.');
export const time = z.iso.datetime({ offset: true });
export const serialList = z.array(text(80)).max(5000);
export const method = z.enum(['cash', 'card', 'credit']);
export const currency = z.enum(['USD', 'LBP']);
export const barcode = text(60).nullish().transform(b => b || null);
