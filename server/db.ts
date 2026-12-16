import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';

export interface Tx { <T = any>(sql: string, params?: unknown[]): Promise<T[]> }

export interface Db {
  /** Full access. Only for signing up, signing in and setup. */
  admin<T>(fn: (q: Tx) => Promise<T>): Promise<T>;
  /** One transaction that can only see and touch this shop. Changes to one shop wait for each other; reading never waits. */
  shop<T>(shopId: string, fn: (q: Tx) => Promise<T>, readOnly?: boolean): Promise<T>;
  close(): Promise<void>;
}
type Transaction = <T>(fn: (q: Tx) => Promise<T>) => Promise<T>;

const schema = () => readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
const isoTime = (v: string) => new Date(v).toISOString();

const build = (transaction: Transaction, close: () => Promise<void>): Db => ({
  admin: fn => transaction(fn),
  shop: (shopId, fn, readOnly = false) => transaction(async q => {
    if (readOnly) await q('set transaction read only');
    await q(`select set_config('app.shop', $1, true), set_config('role', 'app', true)${readOnly ? '' : ', pg_advisory_xact_lock(hashtextextended($1, 0))'}`, [shopId]);
    return fn(q);
  }),
  close,
});

/** Tells every open screen of the shop that something changed. Part of the same transaction as the change itself. */
export const touch = (q: Tx) => q('update shops set version = version + 1');

/** Postgres running inside the app. Leave the folder out to keep everything in memory (tests, building samples). */
export async function openDb(folder?: string): Promise<Db> {
  const { PGlite, types } = await import('@electric-sql/pglite');
  if (folder) mkdirSync(folder, { recursive: true });
  const pg = await PGlite.create(folder, { parsers: { [types.NUMERIC]: Number, [types.INT8]: Number, [types.TIMESTAMPTZ]: isoTime } });
  await pg.exec(schema());
  return build(fn => pg.transaction(tx => fn(async (sql, params) => (await tx.query(sql, params as any[])).rows as any[])) as Promise<any>, () => pg.close());
}

/** Supabase signs its own certificates, which Node does not know. Keep the connection encrypted, the way Postgres' own tools treat sslmode=require. */
export const withSsl = (url: string) => {
  if (!/@[^/?]*\.supabase\.(com|co)[:/]/.test(url)) return url;
  const [base, query] = url.split('?'), params = new URLSearchParams(query);
  params.set('sslmode', 'require'); params.set('uselibpqcompat', 'true');
  return `${base}?${params}`;
};

/** A Postgres server somewhere else, shared by every copy of the app that is running. */
export async function openPostgres(url: string): Promise<Db> {
  const { default: pg } = await import('pg');
  const parsers: Record<number, (v: string) => unknown> = { 1700: Number, 20: Number, 1184: isoTime };
  const pool = new pg.Pool({
    connectionString: withSsl(url), max: 8, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 15_000,
    types: { getTypeParser: ((type: number, format: any) => (format !== 'binary' && parsers[type]) || pg.types.getTypeParser(type, format)) as typeof pg.types.getTypeParser },
  });
  pool.on('error', err => console.error('An idle database connection closed:', err.message));
  if (process.env.VERCEL) (await import('@vercel/functions')).attachDatabasePool(pool);

  const begin = async () => {
    const client = await pool.connect();
    try { await client.query('begin'); return client; } catch (err) { client.release(true); throw err; }
  };
  const transaction: Transaction = async fn => {
    const client = await begin().catch(begin); // a connection can die while idle; nothing has run yet, so trying again is safe
    let broken = false;
    try {
      const out = await fn(async (sql, params) => (await client.query(sql, params as any[])).rows);
      await client.query('commit');
      return out;
    } catch (err) {
      await client.query('rollback').catch(() => { broken = true; });
      throw err;
    } finally { client.release(broken); }
  };

  // Set the tables up once per version of schema.sql, not on every start.
  const sql = schema(), wanted = createHash('sha256').update(sql).digest('hex');
  const ready = (q: Tx) => q('select 1 from app_setup where schema = $1', [wanted]).then(r => r.length > 0);
  if (!(await transaction(ready).catch(err => { if (err.code === '42P01') return false; throw err; }))) {
    await transaction(async q => {
      await q(`select pg_advisory_xact_lock(hashtextextended('app_setup', 0))`);
      await q('create table if not exists app_setup (schema text primary key, at timestamptz not null default now())');
      await q('alter table app_setup enable row level security');
      if (await ready(q)) return;
      await q(sql);
      await q('insert into app_setup (schema) values ($1)', [wanted]);
    });
  }
  return build(transaction, () => pool.end());
}

export class Problem extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}
