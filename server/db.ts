import { mkdirSync, readFileSync } from 'node:fs';
import { PGlite, types } from '@electric-sql/pglite';

export interface Tx { <T = any>(sql: string, params?: unknown[]): Promise<T[]> }

export interface Db {
  /** Full access. Only for signing up, signing in and setup. */
  admin<T>(fn: (q: Tx) => Promise<T>): Promise<T>;
  /** One transaction that can only see and touch this shop. */
  shop<T>(shopId: string, fn: (q: Tx) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Postgres running inside the app. Leave the folder out to keep everything in memory (tests). */
export async function openDb(folder?: string): Promise<Db> {
  if (folder) mkdirSync(folder, { recursive: true });
  const pg = await PGlite.create(folder, {
    parsers: { [types.NUMERIC]: Number, [types.INT8]: Number, [types.TIMESTAMPTZ]: (v: string) => new Date(v).toISOString() },
  });
  await pg.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));

  const run = <T>(setup: ((q: Tx) => Promise<void>) | null, fn: (q: Tx) => Promise<T>) =>
    pg.transaction(async tx => {
      const q: Tx = async (sql, params) => (await tx.query(sql, params as any[])).rows as any[];
      if (setup) await setup(q);
      return fn(q);
    }) as Promise<T>;

  return {
    admin: fn => run(null, fn),
    shop: (shopId, fn) => run(async q => {
      await q(`select set_config('app.shop', $1, true)`, [shopId]);
      await q('set local role app');
    }, fn),
    close: () => pg.close(),
  };
}

export class Problem extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}
