import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { start } from './setup.ts';

const port = Number(process.env.PORT ?? 4600);
const { db, app } = await start();

app.use('/assets/*', async (c, next) => { await next(); if (c.res.ok) c.header('cache-control', 'public, max-age=31536000, immutable'); });
app.use('*', serveStatic({ root: './dist' }));
app.get('*', serveStatic({ path: './dist/index.html' }));

const server = serve({ fetch: app.fetch, port, hostname: process.env.HOST ?? '127.0.0.1' }, () => console.log(`Envision Shop is running at http://localhost:${port}`));
const stop = () => { server.close(); void db.close().then(() => process.exit(0)); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
