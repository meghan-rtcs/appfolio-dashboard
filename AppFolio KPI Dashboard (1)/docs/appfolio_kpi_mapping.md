# AppFolio KPI → Reports API Mapping

Verified against AppFolio Reports API v2.

## API basics

- **Base URL**: `https://{vhost}.appfolio.com/api/v2/reports/{report_name}.json`
- **Method**: `POST` with JSON body
- **Auth**: HTTP Basic — `client_id`:`client_secret`
- **Rate limit**: 7 req / 15s · 5,000 rows/page · use `next_page_url` for paging
- **Saved reports**: `POST /saved/{uuid}.json` overrides the default endpoint when configured in `client.json → saved_reports`
- **Property Group filter**: include `property_groups_ids: [N]` (array of numeric AppFolio Property Group IDs) in the request body

## Date filtering — what the top-right date range does and doesn't apply to

The date-range dropdown filters **historical activity reports** locally after sync. It does **not** apply to point-in-time snapshots — those always reflect today.

| Tile / report | Date-filterable? | Reason |
|---|---|---|
| Move-Ins, Move-Outs, Notices | ✅ Yes | `tenant_tickler.occurred_date` |
| Applications | ✅ Yes | `rental_applications.received` |
| Renewals | ✅ Yes | `renewal_summary.start_date` |
| Work Orders (Created, Completed, Spend, by Type) | ✅ Yes | `work_order.created_at` |
| Vendor Spend | ✅ Yes | `bill_detail.bill_date` |
| Income / Expenses / NOI | ✅ Yes | `cash_flow_detail` posting date |
| Guest Card Inquiries / Lead Sources | ✅ Yes | inquiry date |
| **Occupancy %, Pre-Leased %, Unit counts** | ❌ No — live snapshot | Rent Roll is point-in-time |
| **Total Delinquent, AR Aging, 0-30 / 30+** | ❌ No — live snapshot | Delinquency is always today's open balances |
| **Open Work Orders count** | ❌ No — live snapshot | Counts current open status |

For the "live" KPIs, **trend lines come from `kpi_history`** — a local snapshot table written by the nightly sync. The dashboard accumulates history over time; on day 1 trends are empty, by day 30 you have a month of daily points, etc.

## Sync architecture

1. **Nightly sync job** (cron @ 6 AM): pulls all reports from `sync_history_from` → today, stores in local DB.
2. **Date range dropdown**: filters local DB instantly — no AppFolio call.
3. **Sync Now button**: re-runs full pull on demand (~2–4 min).
4. **`kpi_history` snapshot table**: each sync writes one row per day with rolled-up KPI values (occupancy %, total delinquent, collection %, etc.) → powers trend charts for live KPIs.
5. **Per-Property-Group rollups**: snapshot includes one row per Property Group ID per day so PG trend lines work too.

---

## Verified endpoints

| Endpoint | Used for |
|---|---|
| `rent_roll.json` | Total/occupied units, status, rent, lease dates, unit type |
| `unit_vacancy.json` | Vacancy details, days vacant, future-leased units |
| `tenant_tickler.json` | Move-ins, move-outs, notices (events with `occurred_date`) |
| `tenant_directory.json` | Tenant detail / current roster |
| `rental_applications.json` | Application volume (date-filtered by `received` date) |
| `renewal_summary.json` | Renewals, dedup by `occupancy_id` |
| `tenant_transactions_summary.json` | Rent charged + cash payments per occupancy |
| `delinquency.json` | Aged delinquency with `00_to30` / `30_plus` buckets |
| `delinquency_as_of.json` | Point-in-time delinquency snapshot |
| `aged_receivables_detail.json` | AR aging detail |
| `receivables_activity.json` | Receipts / receivable activity |
| `lease_expiration_detail.json` | Renewals pipeline (30/60/90-day expirations) |
| `guest_card_inquiries.json` | Leasing pipeline inquiries by source/status |
| `work_order.json` | Maintenance — counts, status, vendor, type, cost |
| `bill_detail.json` | Vendor spend (AP detail) |
| `cash_flow_detail.json` | Income/expense rollups (NOI inputs) |
| `cash_flow_property_comparison.json` | Per-property P&L |
| `expense_distribution.json` | Expense by GL category |
| `aged_payables_summary.json` | AP aging |

Always confirm availability per account with `GET /api/v2/reports.json`.

---

## Leasing tab — formulas

Source: `rent_roll`, `unit_vacancy`, `tenant_tickler`, `rental_applications`, `renewal_summary`

### Live unit counts (point-in-time, from Rent Roll)

| KPI | Formula |
|---|---|
| Total Units | `count(rent_roll rows)` |
| Occupied | `count where status in (Current, Evict, Notice-Rented, Notice-Unrented)` |
| Pre-Leased | `Occupied + count where status = Vacant-Rented` |
| Occupancy % | `Occupied ÷ Total Units × 100` (target ≥ 95%) |
| Pre-Leased % | `Pre-Leased ÷ Total Units × 100` |
| Vacant — Unrented | `count where unit_status = Vacant-Unrented` |
| Vacant — Rented Soon | `count where unit_status = Vacant-Rented` |
| Avg Days Vacant | `avg(days_vacant where days_vacant > 0)` |
| Active Evictions | `count where status = Evict` |
| MTM Leases | `count where lease_to is null` |
| Avg Rent | `avg(rent)` active units |

### Occupancy by Unit Type

Group rent_roll rows by `unit_type` or bedroom count → compute `Occupancy %` per group. Useful for spotting which unit types are dragging down the portfolio.

### Leasing activity (date-filtered)

| KPI | Source · filtered by |
|---|---|
| Move-Ins | tenant_tickler `event = 'Move-in'` · occurred_date |
| Move-Outs | tenant_tickler `event = 'Move-out'` · occurred_date |
| Notices | tenant_tickler `event = 'Notice'` · occurred_date |
| Applications | rental_applications · received |
| Renewals | renewal_summary `status = 'Renewed'` (dedup by occupancy_id) |
| Apps per Move-In | Applications ÷ Move-Ins |

### Renewals pipeline

| KPI | Formula |
|---|---|
| Renewals due 30/60/90 | `count where lease_end within Nd` from `lease_expiration_detail` |

---

## Delinquency tab — formulas

⚠️ **Always today's live balances.** Never date-filtered. Trend charts come from `kpi_history` snapshots.

| KPI | Formula | Source |
|---|---|---|
| Total Delinquent | `sum(amount_receivable where amount_receivable > 0)` | delinquency |
| Delinquent Tenants | `count where amount_receivable > 0` | delinquency |
| 0–30 Days | `sum(00_to30)` (literal field name) | delinquency |
| 30+ Days | `sum(30_plus)` | delinquency |
| Active Evictions | `count where rent_roll.status = 'Evict'` | rent_roll |
| Total Rent Charged (MTD) | `sum(rent_charges)` for `occupancy_status='Current'` | tenant_transactions_summary |
| Total Collected (MTD) | `sum(cash_payments)` for `occupancy_status='Current'` | tenant_transactions_summary |
| Collection % | `(Rent Charged − Total Delinquent) ÷ Rent Charged × 100`, capped 0–100% | calc |

### Per-Property-Group breakdown

```json
POST /api/v2/reports/delinquency.json
{ "property_groups_ids": [1] }
```

---

## Maintenance tab — formulas

Source: `work_order`, filtered by `created_at` for date-filterable KPIs.

### Status semantics

- **Open** = `status in (New, Assigned, Scheduled, Waiting, Estimate Requested, Estimated)`
- **Work Done** = `status = 'Work Done'` (complete but not yet billed — count separately)
- **Completed** = `status in (Completed, Completed No Need To Bill)`
- **Excluded** = `status = 'Canceled'` — don't count

### KPIs

| KPI | Formula |
|---|---|
| Total Created | `count of WO rows` (date-filtered by created_at) |
| Completed | `count where status in (Completed, Completed No Need To Bill)` |
| Completion % | `Completed ÷ Total Created × 100` (target ≥ 70%) |
| Work Done | `count where status = 'Work Done'` |
| Open | `count where status in (open list above)` |
| Total Spend | `sum(amount where amount > 0)` |
| Avg WO Cost | `Total Spend ÷ count(WOs with amount > 0)` |
| Avg WOs per Tenancy | `Total Created ÷ Active Unit Count` |

### Vendor breakdown

| KPI | Formula |
|---|---|
| In-House Created | `count where vendor = client.in_house_vendor_name` |
| Outside Created | `count where vendor ≠ in_house AND vendor ≠ null` |
| Completion % | per group (Completed ÷ Created × 100) |

### By type (donut)

`work_order_type ∈ {Unit Turn, Resident, Internal}`

---

## Status reference — Rent Roll

| Status | Counted as |
|---|---|
| Current | Occupied |
| Evict | Occupied + Active Evictions |
| Vacant-Rented | Pre-Leased only |
| Vacant-Unrented | Vacant — Unrented |
| Notice-Rented | Occupied |
| Notice-Unrented | Occupied + Notice Unrented |
| Past | Excluded from active counts |

## Property Groups

Numeric IDs configured per AppFolio account. Property Groups are arbitrary client-defined portfolio splits — region, asset class, owner, PM, anything. Configure in `client.json`:

```json
"property_groups": [
  { "id": "pg1", "label": "Whatever the client calls it", "appfolio_property_group_id": 12 }
]
```
