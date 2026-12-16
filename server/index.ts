import { homedir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { openDemo } from './demo.ts';

const port = Number(process.env.PORT ?? 4600);
const production = process.env.NODE_ENV === 'production';
// Kept out of the project folder: OneDrive must never sync a live database.
const folder = process.env.SHOP_DATA ?? join(homedir(), '.envision-shop', 'db');
const db = await openDb(folder);
const app = createApp(db, { secure: production, demo: production ? undefined : type => openDemo(db, type) });

app.use('/assets/*', async (c, next) => { await next(); if (c.res.ok) c.header('cache-control', 'public, max-age=31536000, immutable'); });
app.use('*', serveStatic({ root: './dist' }));
app.get('*', serveStatic({ path: './dist/index.html' }));

const server = serve({ fetch: app.fetch, port, hostname: process.env.HOST ?? '127.0.0.1' }, () => console.log(`Envision Shop is running at http://localhost:${port}`));
const stop = () => { server.close(); void db.close().then(() => process.exit(0)); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
