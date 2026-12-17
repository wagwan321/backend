import { homedir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.ts';
import { openDb, openPostgres } from './db.ts';
import { openDemo } from './demo.ts';

/** The app with its database, set up from the environment. The README lists the settings. */
export async function start() {
  const { DATABASE_URL, POSTGRES_URL, SHOP_DATA, SAMPLE_SHOPS, ACCESS_CODE, ENVISION_SETUP, NODE_ENV, VERCEL } = process.env;
  const url = DATABASE_URL || POSTGRES_URL, online = NODE_ENV === 'production' || !!VERCEL;
  if (VERCEL && !url) throw new Error('No database is connected. Set DATABASE_URL.');
  // The built-in database stays out of the project folder: OneDrive must never sync a live database.
  const db = url ? await openPostgres(url) : await openDb(SHOP_DATA ?? join(homedir(), '.envision-shop', 'db'));
  const samples = SAMPLE_SHOPS ? SAMPLE_SHOPS === 'on' : !online;
  return { db, app: createApp(db, { secure: online, code: ACCESS_CODE || undefined, setup: ENVISION_SETUP || undefined, demo: samples ? type => openDemo(db, type) : undefined }) };
}
