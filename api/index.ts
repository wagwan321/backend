// Vercel runs this for every /api request; vercel.json sends them here. The screens are served from dist.
import { start } from '../server/setup.ts';

let ready: ReturnType<typeof start> | undefined;

export default {
  async fetch(request: Request) {
    try {
      ready ??= start();
      return (await ready).app.fetch(request);
    } catch (err) {
      ready = undefined; // try again on the next request
      console.error(err);
      return Response.json({ error: 'The database is not answering. Try again in a moment.' }, { status: 503 });
    }
  },
};
