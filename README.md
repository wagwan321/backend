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

- `server/` the server and its database (PostgreSQL, embedded for now). Data is kept in `~/.envision-shop/db`; set `SHOP_DATA` to move it.
- `web/` the office and the till.
- `shared/` the money maths and the shop types, used by both.
- `tests/` run with `npm test`. `npm run check` checks the types.

`npm run dev` runs the web app with live reload on port 4700; run `npm run server` beside it.

With `NODE_ENV=production` the sample shops are switched off and sign-in needs HTTPS.
