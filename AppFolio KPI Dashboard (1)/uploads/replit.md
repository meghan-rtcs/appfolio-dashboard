# Rental Zebra KPI Dashboard

## Overview

Flask single-page dashboard that pulls property-management KPIs from the Rent Vine
API. Designed to be embedded in Aptly via an iframe (CORS-enabled). White-label
ready — branding, regions, targets, and integration credentials live in
`config/client.json`.

## Stack

- **Backend**: Python / Flask, served via `python app.py` on port 5000
- **Frontend**: Vanilla JS + CSS (no build step), served from `/static/`
- **Data sources**:
  - **Rent Vine** REST API — feeds Occupancy / Delinquency / Maintenance tabs
    (paged; cold fetches take ~25-30s).
  - **Aptly Core** REST API — feeds the Applications tab. Paginated dump of
    ~1,870 application "cards" cached server-side for 10 min.
- **Trend storage**: Daily snapshot rollups in `snapshots.py` (slim payload)

## Key files

- `app.py` — Flask routes (`/`, `/api/health`, `/api/kpis`,
  `/api/trend/<metric>`, `/api/applications`)
- `kpis.py` — aggregation logic over Rent Vine pages
- `snapshots.py` — daily snapshot rollup + trend series accessor
- `aptly_core.py` — Aptly Core API client: paginated fetcher with TTL cache,
  uses `APTLY_CORE_TOKEN` (Replit secret) for `x-token` auth
- `config/client.json` — branding, region groups, KPI targets
- `templates/dashboard.html` — single page shell
- `static/dashboard.js` — vanilla JS app: state, fetch, render, modals
- `static/dashboard.css` — typography (Inter), KPI accents, tooltips, modals

## Frontend architecture (static/dashboard.js)

- `STATE.data` / `STATE.dataCache[daysBack]` — Rent Vine payload + per-range
  cache (instant filter swaps; only Refresh clears it).
- `STATE.aptly` — separate state for Applications tab:
  `{ cards, loading, error, generatedAt, selectedRegion, trendDays, _version }`.
  The Applications tab is fully self-contained: it ignores the global region
  and range selectors and uses its own region chip strip + 30d/90d toggle.
  All metrics are computed client-side from the full card list.
- `load({force})` — fetches `/api/kpis` unless cache hit.
- `loadApplicationsData(force)` — fetches `/api/applications`. Uses a
  monotonic `_version` token so a force-refresh always wins over an in-flight
  prewarm response.
- `renderAll()` — re-renders every tab from current state without re-fetching.
- `heroStat({...})` — KPI card builder. Accents drive colour:
  - Stoplight: `emerald` (good), `amber` (warn), `rose` (bad), set via
    `stoplight(value, {good, warn, direction})` for threshold-driven KPIs.
  - `blue` — informational cards with no clear good/bad target.
- Tooltips: `tooltip: [[label, value], …]` renders a `.tip` revealed on
  `:hover` and `:focus-within`.

## Lease metrics (Rent Vine)

- **Month-to-Month vs Fixed-Term**: derived from Rent Vine sub-status
  `leaseStatusID == 10` ("Active - Month to Month"). Anything else under
  `primaryLeaseStatusID = 2` is fixed-term. (Older heuristic of `endDate is
  null` was inaccurate — many fixed leases have no end date.)
- **Renewals Due 30/60/90**: count of fixed-term active leases whose
  `endDate` falls in the next N days. MTM leases are excluded. Forward-looking,
  not period-windowed by the date dropdown.
- **Active Evictions**: leases with `leaseStatusID == 5` ("Active - Evicting")
  per Rent Vine's `/leases/statuses` lookup. Tracked per region with full
  drill-down (tenant, unit, past-due, monthly rent).
- These three metrics are point-in-time portfolio state, not time-windowed,
  so the date dropdown does not change them.

## Applications tab metrics (Aptly Core)

- Region grouping uses card field `xb9H3fqHdwPZrSght` (display strips the
  "RZ: " prefix; `null` → "Unassigned"; the source typo "RZ: Somoma" is
  normalized to "RZ: Sonoma").
- **Apps · 30d**: cards with `appCreated` in the last 30 days.
- **Approval %**: `approved / decided`, where `decided` excludes
  `app-incomplete`, `app-some-incomplete`, `pending-screening`,
  `pending-decision`, and any `appCancelled` cards. Target: 60%.
- **In Screening**: `pending-screening + pending-decision`, not archived.
- **Converted → Lease**: `appStatusIsApproved && startDate && rent.amount`.

## Run

```bash
python app.py        # serves on http://0.0.0.0:5000
```

## Conventions

- Typography: Inter sans-serif everywhere. Only the brand logo may use
  italic / serif (`.brand-logo`). The info-banner "i" badge is sans normal.
- Colour: stoplight thresholds for threshold-driven KPIs, `blue` for purely
  informational cards. No purple/indigo/cyan/teal on KPI cards anymore.
- Click-throughs: every KPI card opens a drill-down modal that shows the
  underlying tenants / units / work orders / applications by name.
