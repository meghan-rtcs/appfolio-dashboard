/* AppFolio KPI Dashboard — Express API server backed by Replit Postgres.
 * Browser → /api/* → pg pool → Postgres.
 *
 * Every request must carry an X-Client-Id header (or ?client_id=…); the
 * server scopes every query by it. In production, swap the header for a
 * decoded JWT or session lookup.
 *
 * Run locally:   npm start
 * On Replit:     the Run button points at this file
 */
import 'dotenv/config';
import express from 'express';
import pg from 'pg';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) { console.error('Missing DATABASE_URL — set it in Replit Secrets.'); process.exit(1); }

const pool = new pg.Pool({
  connectionString: DATABASE_URL,
  ssl: DATABASE_URL.includes('localhost') ? false : { rejectUnauthorized: false },
});

const app = express();
app.use(express.json());
app.use(express.static(__dirname));   // serves dashboard.html, dashboard.js, data.js, drilldowns.js, config/

// ---------- helpers ----------
function clientId(req) {
  const id = req.header('x-client-id') || req.query.client_id;
  if (!id) throw Object.assign(new Error('Missing X-Client-Id header'), { status: 400 });
  return id;
}
function asyncH(fn) { return (req, res) => fn(req, res).catch(err => res.status(err.status||500).json({ error: err.message })); }
async function q(sql, params) { const r = await pool.query(sql, params); return r.rows; }

// pgFilter — append "and property_group_id = $N" if the request asked for a group
function pgScope(req, baseParams) {
  const pg = req.query.property_group;
  if (pg && pg !== 'all') return { clause: ` and property_group_id = $${baseParams.length + 1}`, params: [...baseParams, pg] };
  return { clause: '', params: baseParams };
}

// ---------- routes ----------

// Property groups for the chip strip
app.get('/api/property-groups', asyncH(async (req, res) => {
  const cid = clientId(req);
  const rows = await q('select property_groups from clients where client_id = $1', [cid]);
  res.json(rows[0]?.property_groups || []);
}));

// Aggregate views
app.get('/api/kpi/unit-counts', asyncH(async (req, res) => {
  const cid = clientId(req);
  const pg = req.query.property_group || 'all';
  const rows = await q('select * from kpi_unit_counts where client_id=$1 and property_group_id=$2', [cid, pg]);
  res.json(rows[0] || null);
}));

app.get('/api/kpi/delinquency', asyncH(async (req, res) => {
  const cid = clientId(req);
  const pg = req.query.property_group || 'all';
  const rows = await q('select * from kpi_delinquency where client_id=$1 and property_group_id=$2', [cid, pg]);
  res.json(rows[0] || null);
}));

// Generic table fetchers — every endpoint scoped by client_id and (optionally) property_group_id
app.get('/api/units', asyncH(async (req, res) => {
  const cid = clientId(req);
  const { clause, params } = pgScope(req, [cid]);
  const rows = await q(`select * from rent_roll_units where client_id=$1 ${clause} order by property`, params);
  res.json(rows);
}));

app.get('/api/work-orders', asyncH(async (req, res) => {
  const cid = clientId(req);
  let { clause, params } = pgScope(req, [cid]);
  if (req.query.since) { clause += ` and created_date >= $${params.length+1}`; params.push(req.query.since); }
  if (req.query.status) {
    const list = String(req.query.status).split(',');
    clause += ` and status = any($${params.length+1})`;
    params.push(list);
  }
  const rows = await q(`select * from work_orders where client_id=$1 ${clause} order by created_date desc nulls last`, params);
  res.json(rows);
}));

app.get('/api/applications', asyncH(async (req, res) => {
  const cid = clientId(req);
  let { clause, params } = pgScope(req, [cid]);
  if (req.query.since) { clause += ` and submitted_date >= $${params.length+1}`; params.push(req.query.since); }
  const rows = await q(`select * from rental_applications where client_id=$1 ${clause} order by submitted_date desc nulls last`, params);
  res.json(rows);
}));

app.get('/api/lease-events', asyncH(async (req, res) => {
  const cid = clientId(req);
  let { clause, params } = pgScope(req, [cid]);
  if (req.query.type)  { clause += ` and event_type = $${params.length+1}`; params.push(req.query.type); }
  if (req.query.since) { clause += ` and event_date >= $${params.length+1}`; params.push(req.query.since); }
  const rows = await q(`select * from lease_events where client_id=$1 ${clause} order by event_date desc nulls last`, params);
  res.json(rows);
}));

app.get('/api/lease-expirations', asyncH(async (req, res) => {
  const cid = clientId(req);
  let { clause, params } = pgScope(req, [cid]);
  if (req.query.days_until_max) { clause += ` and days_until <= $${params.length+1}`; params.push(parseInt(req.query.days_until_max,10)); }
  const rows = await q(`select * from lease_expirations where client_id=$1 ${clause} order by days_until`, params);
  res.json(rows);
}));

app.get('/api/delinquency-records', asyncH(async (req, res) => {
  const cid = clientId(req);
  let { clause, params } = pgScope(req, [cid]);
  if (req.query.days_late_min) { clause += ` and days_late >= $${params.length+1}`; params.push(parseInt(req.query.days_late_min,10)); }
  if (req.query.days_late_max) { clause += ` and days_late <= $${params.length+1}`; params.push(parseInt(req.query.days_late_max,10)); }
  const rows = await q(`select * from delinquency_records where client_id=$1 ${clause} order by balance desc`, params);
  res.json(rows);
}));

app.get('/api/payments', asyncH(async (req, res) => {
  const cid = clientId(req);
  let { clause, params } = pgScope(req, [cid]);
  if (req.query.since) { clause += ` and payment_date >= $${params.length+1}`; params.push(req.query.since); }
  const rows = await q(`select * from payments where client_id=$1 ${clause} order by payment_date desc nulls last`, params);
  res.json(rows);
}));

app.get('/api/gl-entries', asyncH(async (req, res) => {
  const cid = clientId(req);
  let { clause, params } = pgScope(req, [cid]);
  if (req.query.since)    { clause += ` and posting_date >= $${params.length+1}`; params.push(req.query.since); }
  if (req.query.kind)     { clause += ` and kind = $${params.length+1}`;          params.push(req.query.kind); }
  if (req.query.category) { clause += ` and category = $${params.length+1}`;      params.push(req.query.category); }
  const rows = await q(`select * from gl_entries where client_id=$1 ${clause} order by posting_date desc nulls last`, params);
  res.json(rows);
}));

app.get('/api/vendor-bills', asyncH(async (req, res) => {
  const cid = clientId(req);
  let { clause, params } = pgScope(req, [cid]);
  if (req.query.paid != null) { clause += ` and paid = $${params.length+1}`; params.push(req.query.paid === 'true'); }
  const rows = await q(`select * from vendor_bills where client_id=$1 ${clause} order by due_date nulls last`, params);
  res.json(rows);
}));

app.get('/api/guest-cards', asyncH(async (req, res) => {
  const cid = clientId(req);
  let { clause, params } = pgScope(req, [cid]);
  if (req.query.since) { clause += ` and inquiry_date >= $${params.length+1}`; params.push(req.query.since); }
  const rows = await q(`select * from guest_cards where client_id=$1 ${clause} order by inquiry_date desc nulls last`, params);
  res.json(rows);
}));

// ---------- start ----------
app.listen(PORT, () => console.log(`AppFolio KPI dashboard API → http://localhost:${PORT}`));
