# AppFolio KPI Dashboard

Production architecture: **AppFolio Reports API → Replit Postgres → Express API → static frontend.**

A Node.js sync worker pulls AppFolio data on a schedule and writes it to Replit's built-in Postgres. An Express server exposes scoped `/api/*` endpoints; the static dashboard reads only from those. Multiple clients live in the same database; the API scopes every query by an `X-Client-Id` header.

```
AppFolio Reports API
        │  (db/sync-worker.js, every 15 min)
        ▼
Replit Postgres
        │
        ▼  (server.js — /api/*)
dashboard.html → data.js → drilldowns.js
```

## Project layout

```
server.js                 Express API + static file server (npm start)
dashboard.html            Layout, styles, modal markup
dashboard.js              Tile rendering + filter wiring
data.js                   Hits /api/* — every fetcher returns typed records
drilldowns.js             Drill-down modal — record-level views per tile
config/
  client.json             White-label config (brand name, logo color, KPI targets)
  app.js                  Frontend runtime config (apiBase, clientId)
db/
  schema.sql              Tables + indexes + aggregate views
  apply-schema.js         Runs schema.sql against DATABASE_URL
  sync-worker.js          AppFolio → Postgres ETL
docs/
  appfolio_kpi_mapping.md Source-of-truth for KPI formulas
.env.example              DATABASE_URL template
.replit                   `npm start` as the Run target
```

## First-time setup on Replit

1. **Create a new Repl** (Node.js) and import this repo.
2. **Attach Postgres**: in your Repl, open Tools → Database → enable Postgres. Replit injects `DATABASE_URL` automatically as a Secret.
3. **Install + apply schema**:
   ```bash
   npm install
   npm run schema
   ```
4. **Add a client row** (psql or Replit's DB shell):
   ```sql
   insert into clients (client_id, name, appfolio_db, api_client_id, api_client_secret, property_groups)
   values (
     'rental-zebra',
     'Rental Zebra',
     'rentalzebra',
     'YOUR_APPFOLIO_API_CLIENT_ID',
     'YOUR_APPFOLIO_API_CLIENT_SECRET',
     '[{"id":"pg1","label":"Phase 1","appfolio_id":34},
       {"id":"pg2","label":"Phase 2","appfolio_id":35}]'::jsonb
   );
   ```
5. **Set the active client** in `config/app.js`:
   ```js
   window.APP_CONFIG = { apiBase: '', clientId: 'rental-zebra' };
   ```
6. **First sync**:
   ```bash
   npm run sync
   ```
7. **Run the app**: hit the green Run button (or `npm start`). Open the Repl URL → dashboard loads.

## Adding a new client

1. Insert a row into `clients`.
2. `CLIENT=new-client npm run sync:one` to backfill.
3. Update `config/app.js` clientId, or — better — wire real auth and read `client_id` from the session.

## Scheduling the sync

- **Replit Scheduled Deployments** → run `npm run sync` every 15 min.
- **GitHub Actions** → cron `*/15 * * * *` calling `npm run sync` with `DATABASE_URL` as a secret.
- **Any external cron** → just run `npm run sync` against the same `DATABASE_URL`.

## What lands in each tile

See `docs/appfolio_kpi_mapping.md` for the source-of-truth: which AppFolio endpoint feeds each KPI, the formula, and the matching Postgres table. Every drill-down modal also surfaces the endpoint + table inline.

## Multi-client

- One database, every row tagged with `client_id`.
- API server scopes by the `X-Client-Id` header; sync worker iterates all rows in `clients`.
- White-label per client via `config/client.json` (logo color, brand name, KPI targets).

## Security

- `DATABASE_URL` lives in Replit Secrets — never commit it.
- AppFolio creds live in `clients.api_client_secret` — only the sync worker reads them.
- The frontend never holds credentials.
- For production, replace the `X-Client-Id` header with a JWT/session check in `server.js` so the client can't fake another tenant's id.
