# Envision Shop

Stock, sales and cash for any kind of shop: one version, with features switched on or off per shop.

## Start it

```
npm install
npm start
```

Then open http://localhost:4600. Pick a sample shop to look around, or set up a new one.
The till is at `/till`. Once a device is set up as a till, it keeps selling with no internet and sends its sales when it reconnects.

## Where things are

- `server/` the server and its database (PostgreSQL: built in on your computer, a hosted one online). Data is kept in `~/.envision-shop/db`; set `SHOP_DATA` to move it.
- `web/` the office and the till.
- `shared/` the money maths and the shop types, used by both.
- `tests/` run with `npm test`. `npm run check` checks the types.

`npm run dev` runs the web app with live reload on port 4700; run `npm run server` beside it.

## Put it online (Vercel)

Vercel serves the screens from `dist` and runs `api/index.ts` for everything under `/api`. It needs a PostgreSQL database, because nothing saved on Vercel itself is kept.

1. In the Vercel project, open Storage, create a Supabase (or Neon) database in Frankfurt and connect it to the project. That sets `POSTGRES_URL` (or `DATABASE_URL`).
2. Redeploy. The tables are made on the first visit.

| Setting | What it does |
|---|---|
| `DATABASE_URL` or `POSTGRES_URL` | The PostgreSQL server to use. Without it, the built-in database is used (not on Vercel). |
| `ACCESS_CODE` | Only people with this code can open a sample or make their own shop. People who already have an account just sign in. A link ending in `/#code=THE-CODE` fills it in. |
| `ENVISION_SETUP` | Lets the first person at Envision make their account, at `/envision#setup=THE-CODE`. It stops working once somebody has. |
| `SAMPLE_SHOPS` | `on` or `off`. Off by default online. Samples are shared by everyone and start fresh each day. |

To run the tests against a PostgreSQL server, set `TEST_DATABASE_URL` to an empty database.

## Envision's own page

`/envision` is where Envision manages its client shops. It has its own accounts, separate from the shops.

- Add a shop: the owner gets a private link to choose their own password. Links work once, within 3 days.
- Record payments, set the price and the paid-until date, and pause or restart a shop. Nothing pauses by itself.
- A paused shop cannot be used, but sales its tills had already saved still arrive.
- The page shows whether a shop is being used, never what it sells or earns.

Owners reset their staff's passwords in Settings. Everyone can change their own from the menu.
