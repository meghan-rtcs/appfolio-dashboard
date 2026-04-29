# Rental Zebra · KPI Dashboard

Live KPI dashboard for Rental Zebra, powered by the Rent Vine API.

Four regions (Central CA, Bay Area, TX & OR, Commercial) with four KPI tabs
(Occupancy, Delinquency, Maintenance, Applications), drill-down modals on
every metric, and real time-series trend charts from nightly snapshots.

## Stack
Flask (Python) + vanilla HTML/CSS/JS · deployed Replit → GitHub → Render ·
embedded in Aptly via HTML/JS fetch (not iframe — Aptly strips those).

---

## Setup in Replit

1. **Import this repo** into Replit.
2. **Add two secrets** (Tools → Secrets):
   - `RENTVINE_ACCESS_KEY` — your Rent Vine API access key
   - `RENTVINE_SECRET` — your Rent Vine API secret
3. **Verify the subdomain** in `config/client.json`:
   ```json
   "api": { "subdomain": "rentalzebra" }
   ```
   The API base URL is `https://{subdomain}.rentvine.com/api/manager`.
   If Rental Zebra's subdomain is different, update it here OR set a
   `RENTVINE_SUBDOMAIN` secret (which overrides config).
4. **Hit Run.** Flask starts on port 5000. Open the webview.
5. **Sanity-check:** visit `/api/health` — you should see
   `{"ok": true, "rentvine_reachable": true}`. If it shows `false` or a 500,
   double-check credentials.

## Local testing (optional)
```bash
pip install -r requirements.txt
cp .env.example .env           # edit with your credentials
export $(cat .env | xargs)     # or use your preferred env loader
python app.py
```

## Running tests
```bash
python -m unittest tests.py -v
```
Tests cover region routing, occupancy logic, MTM vs fixed-term
classification, delinquency aggregation, and portfolio totals.

---

## Deploy to Render

A `render.yaml` is included. Options:

**Option A — from Render dashboard:**
1. New → Web Service → connect your GitHub repo.
2. Build: `pip install -r requirements.txt`
3. Start: `gunicorn app:app --bind 0.0.0.0:$PORT --workers 2 --timeout 60`
4. Add env vars: `RENTVINE_ACCESS_KEY`, `RENTVINE_SECRET`.

**Option B — via render.yaml:**
1. Push to GitHub.
2. In Render: New → Blueprint → point at the repo. It reads `render.yaml`.
3. Set the two secrets when prompted.

---

## Embed in Aptly

Open `aptly_embed_snippet.html`. Change this line to your Render URL:

```js
var RENDER_URL = 'https://rental-zebra-dashboard.onrender.com';
```

Paste the entire snippet into an Aptly HTML/JS widget. Done.

The snippet uses `fetch()` + DOM injection (not an iframe), which is why it
works inside Aptly — Aptly strips iframe tags.

---

## How the data flows

- **`/api/kpis`** — every page load hits this. It calls three Rent Vine
  endpoints in parallel:
  - `GET /leases/export` — occupancy, rent roll, delinquency
  - `GET /maintenance/work-orders` — work order KPIs
  - `GET /screening/applications/export` — leasing funnel
- **60-second in-memory cache** inside `rentvine.py` — prevents tab switches
  or modal opens from re-thrashing the API during a single visit. Fresh
  page load = fresh data.
- **Parallel pagination** — pages fetched 5 at a time. A ~500-lease portfolio
  loads in ~3s instead of ~15s sequentially.
- **`/api/trend/<metric>`** — reads `data/snapshots.json` for trend charts.
  Each call to `/api/kpis` writes today's snapshot, so history builds
  automatically as the dashboard is used.

## Region routing logic (`kpis.resolve_region`)

A property is assigned to a region by this priority:

1. **Commercial** — if `propertyTypeID` indicates commercial OR property name
   contains "commercial".
2. **City match** — stateID + city compared against the city lists in
   `config/client.json` (so Oakland → Bay Area, Merced → Central CA).
3. **State-only match** — for regions without city lists (TX/OR catches
   everything in those states).
4. **Fallback** — any unmatched CA property routes to Central CA.

If Rental Zebra starts operating in new cities, just add them to
`config/client.json` — no code change needed.

## Key design decisions

- **No 100% collection cap.** Rent Vine's `balances.pastDueTotalAmount` is
  authoritative — we use it raw. (Kingsland's AppFolio setup needed the cap
  because of NSF reversal quirks; Rent Vine doesn't.)
- **Days vacant is derived**, not pre-calculated. Computed from the most
  recent closed lease's `moveOutDate`. Rent Vine doesn't ship a
  `days_vacant` field like AppFolio did.
- **Work order status mapping** uses Rent Vine's 4 primary statuses
  (Pending / Open / Closed / On Hold) rather than AppFolio's 9. If
  Rental Zebra has custom sub-statuses, the mapping in
  `kpis.compute_work_order_kpis` may need tuning once real data flows.
- **"What changed?" delta strip** at the top compares portfolio numbers
  against yesterday's snapshot. The first day it'll be blank; after 48
  hours it populates.

## Repo structure

```
rental-zebra-dashboard/
├── app.py                       # Flask routes + CORS
├── rentvine.py                  # Rent Vine API client
├── kpis.py                      # Pure KPI calculations
├── snapshots.py                 # Daily trend history
├── tests.py                     # Smoke tests (12 cases)
├── config/
│   └── client.json              # Brand, regions, API config, targets
├── templates/dashboard.html
├── static/
│   ├── dashboard.css            # Black & white zebra aesthetic
│   └── dashboard.js             # Renders grids, handles drill-downs
├── data/snapshots.json          # Auto-populated trend history
├── aptly_embed_snippet.html     # Copy/paste into Aptly
├── requirements.txt
├── render.yaml
├── .replit
├── .env.example
└── .gitignore
```

## Next-client reuse

Fork this repo for the next client. Edit only `config/client.json`:
- `client.name` + brand hex codes
- `regions[]` (region ids, labels, states, city lists)
- `api.subdomain`
- `targets` (occupancy %, collection %, completion %, approval %)

Push new env vars (`RENTVINE_ACCESS_KEY`, `RENTVINE_SECRET`), redeploy.
No code changes needed for a new client on the same Rent Vine schema.
