/* AppFolio → Replit Postgres sync worker
 *
 * Run on a schedule (Replit Scheduled Deployment, GH Actions, cron):
 *   npm run sync                         # syncs all clients
 *   CLIENT=rental-zebra npm run sync:one # syncs one client
 *
 * For each client in the `clients` table:
 *   1. Auth to AppFolio with per-client basic-auth credentials
 *   2. Pull each Reports endpoint (paginated), scoped to property_groups_ids
 *   3. Upsert rows into the matching Postgres table
 *   4. Append a row to sync_runs with the result
 *
 * Required env (Replit Secrets):
 *   DATABASE_URL                 postgres://… (Replit Postgres connection string)
 */
import 'dotenv/config';
import pg from 'pg';

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) { console.error('Missing DATABASE_URL'); process.exit(1); }
const pool = new pg.Pool({
  connectionString: DATABASE_URL,
  ssl: DATABASE_URL.includes('localhost') ? false : { rejectUnauthorized: false },
});

// ---------- AppFolio fetch helper ----------
async function appfolioPost(client, path, body = {}) {
  const url  = `https://${client.appfolio_db}.appfolio.com/api/v2/reports${path}`;
  const auth = Buffer.from(`${client.api_client_id}:${client.api_client_secret}`).toString('base64');
  const all = [];
  let cursor = null;
  do {
    const payload = { ...body, ...(cursor ? { paginate_results_token: cursor } : {}) };
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Authorization': `Basic ${auth}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`${path} ${res.status}: ${await res.text()}`);
    const json = await res.json();
    all.push(...(json.results || []));
    cursor = json.next_page_token || json.paginate_results_token || null;
  } while (cursor);
  return all;
}

function groupIdsFor(client)  { return (client.property_groups || []).map(g => g.appfolio_id).filter(Boolean); }
function pgLookup(client)     { const m = {}; (client.property_groups || []).forEach(g => { m[g.appfolio_id] = g.id; }); return m; }

// ---------- Mappers ----------
function mapRentRollUnit(client, pgMap, r) {
  return {
    client_id: client.client_id,
    property_group_id: pgMap[r.property_group_id] || 'all',
    unit_id: String(r.unit_id ?? `${r.property_id}-${r.unit_name}`),
    property: r.property_name,
    unit: r.unit_name,
    address: [r.property_address, r.unit_name].filter(Boolean).join(' '),
    unit_type: r.unit_type,
    bedrooms: parseInt(r.bedrooms) || 0,
    sqft: parseInt(r.square_feet) || 0,
    status: r.status,
    tenant: r.tenant_name || null,
    rent: parseFloat(r.rent) || 0,
    market_rent: parseFloat(r.market_rent) || 0,
    lease_from: r.lease_from_date || null,
    lease_to: r.lease_to_date || null,
    days_vacant: parseInt(r.days_vacant) || 0,
  };
}
function mapWorkOrder(client, pgMap, r) {
  return {
    client_id: client.client_id, property_group_id: pgMap[r.property_group_id] || 'all',
    wo_id: String(r.work_order_id),
    created_date: r.created_at?.slice(0,10) || null,
    completed_date: r.completed_at?.slice(0,10) || null,
    status: r.status, priority: r.priority, type: r.work_order_type,
    category: r.category || r.service_type, description: r.description,
    property: r.property_name, unit: r.unit_name, tenant: r.tenant_name,
    vendor: r.vendor_name || (r.work_order_type === 'Internal' ? 'In-House Maintenance' : null),
    cost: parseFloat(r.total_cost) || 0,
  };
}
function mapApplication(client, pgMap, r) {
  return {
    client_id: client.client_id, property_group_id: pgMap[r.property_group_id] || 'all',
    app_id: String(r.application_id),
    submitted_date: r.submitted_at?.slice(0,10) || null,
    decided_date:   r.decided_at?.slice(0,10)   || null,
    status: r.status, applicant: r.applicant_name,
    property: r.property_name, unit: r.unit_name, source: r.source,
    credit_score: parseInt(r.credit_score) || null,
    monthly_income: parseFloat(r.monthly_income) || null,
    requested_rent: parseFloat(r.requested_rent) || null,
  };
}
function mapLeaseEvent(client, pgMap, type, r) {
  return {
    client_id: client.client_id, property_group_id: pgMap[r.property_group_id] || 'all',
    event_id: String(r.tenant_id || r.occupancy_id || r.id),
    event_type: type,
    event_date: r.move_in_date || r.move_out_date || r.notice_given_date || r.renewal_date || null,
    notice_date: r.notice_given_date || null,
    lease_start: r.lease_from_date || null,
    lease_end:   r.lease_to_date   || null,
    tenant: r.tenant_name, property: r.property_name, unit: r.unit_name,
    rent: parseFloat(r.rent) || 0,
  };
}
function mapLeaseExpiration(client, pgMap, r) {
  const today = new Date();
  const end   = r.lease_to_date ? new Date(r.lease_to_date) : null;
  const days_until = end ? Math.round((end - today) / 86400000) : null;
  return {
    client_id: client.client_id, property_group_id: pgMap[r.property_group_id] || 'all',
    lease_id: String(r.occupancy_id || r.lease_id),
    lease_end: r.lease_to_date, days_until,
    tenant: r.tenant_name, property: r.property_name, unit: r.unit_name,
    current_rent: parseFloat(r.rent) || 0, market_rent: parseFloat(r.market_rent) || 0,
    months_at_property: parseInt(r.months_at_property) || null,
    renewal_status: r.renewal_status || 'Pending',
  };
}
function mapDelinquency(client, pgMap, r) {
  return {
    client_id: client.client_id, property_group_id: pgMap[r.property_group_id] || 'all',
    occupancy_id: String(r.occupancy_id),
    tenant: r.tenant_name, property: r.property_name, unit: r.unit_name,
    days_late: parseInt(r.days_late) || 0, balance: parseFloat(r.balance) || 0,
    bucket_0_30:    parseFloat(r['00_to30'])  || 0,
    bucket_31_60:   parseFloat(r['31_to60'])  || 0,
    bucket_61_90:   parseFloat(r['61_to90'])  || 0,
    bucket_90_plus: parseFloat(r['90_plus'])  || 0,
    last_payment_date: r.last_payment_date || null,
    monthly_rent: parseFloat(r.rent) || 0,
  };
}
function mapPayment(client, pgMap, r) {
  return {
    client_id: client.client_id, property_group_id: pgMap[r.property_group_id] || 'all',
    payment_id: String(r.payment_id || r.transaction_id),
    payment_date: r.posting_date || r.payment_date,
    tenant: r.tenant_name, property: r.property_name, unit: r.unit_name,
    amount: parseFloat(r.amount) || 0, method: r.method, type: r.type || 'Rent',
  };
}
function mapGLEntry(client, pgMap, kind, r) {
  return {
    client_id: client.client_id, property_group_id: pgMap[r.property_group_id] || 'all',
    entry_id: String(r.entry_id || `${r.account_code}-${r.posting_date}-${r.property_id}-${kind}`),
    posting_date: r.posting_date, kind, category: r.account_name,
    account_code: r.account_code, property: r.property_name, unit: r.unit_name,
    vendor: r.vendor_name, amount: parseFloat(r.amount) || 0,
  };
}
function mapVendorBill(client, pgMap, r) {
  return {
    client_id: client.client_id, property_group_id: pgMap[r.property_group_id] || 'all',
    bill_id: String(r.bill_id), posting_date: r.posting_date, due_date: r.due_date,
    vendor: r.vendor_name, category: r.account_name, property: r.property_name,
    amount: parseFloat(r.amount_due ?? r.amount) || 0, paid: !!r.paid,
  };
}
function mapGuestCard(client, pgMap, r) {
  return {
    client_id: client.client_id, property_group_id: pgMap[r.property_group_id] || 'all',
    guest_card_id: String(r.guest_card_id), inquiry_date: r.inquiry_date,
    prospect: r.prospect_name, property: r.property_name, unit_type: r.unit_type,
    source: r.source, status: r.status,
  };
}

// ---------- Generic upsert ----------
async function upsert(table, pkCols, rows) {
  if (!rows.length) return 0;
  const cols = Object.keys(rows[0]);
  const updateCols = cols.filter(c => !pkCols.includes(c));
  // batches of 500
  let total = 0;
  for (let b = 0; b < rows.length; b += 500) {
    const batch = rows.slice(b, b + 500);
    const values = [];
    const placeholders = batch.map((row, i) => {
      const slots = cols.map((c, j) => `$${i * cols.length + j + 1}`);
      cols.forEach(c => values.push(row[c] === undefined ? null : row[c]));
      return `(${slots.join(',')})`;
    }).join(',');
    const sql = `
      insert into ${table} (${cols.join(',')}) values ${placeholders}
      on conflict (${pkCols.join(',')}) do update set
        ${updateCols.map(c => `${c} = excluded.${c}`).join(', ')},
        synced_at = now()
    `;
    await pool.query(sql, values);
    total += batch.length;
  }
  return total;
}

// ---------- Endpoints ----------
const ENDPOINTS = [
  { path:'/rent_roll.json',                table:'rent_roll_units',    pk:['client_id','unit_id'],         map:mapRentRollUnit,    replace:true  },
  { path:'/work_order.json',               table:'work_orders',         pk:['client_id','wo_id'],           map:mapWorkOrder,       replace:false },
  { path:'/rental_applications.json',      table:'rental_applications', pk:['client_id','app_id'],          map:mapApplication,     replace:false },
  { path:'/tenant_directory.json',         table:'lease_events',        pk:['client_id','event_id','event_type'], map:(c,p,r)=>mapLeaseEvent(c,p,'Move-In',r), replace:false },
  { path:'/lease_expiration_detail.json',  table:'lease_expirations',   pk:['client_id','lease_id'],        map:mapLeaseExpiration, replace:true  },
  { path:'/delinquency.json',              table:'delinquency_records', pk:['client_id','occupancy_id'],    map:mapDelinquency,     replace:true  },
  { path:'/tenant_transactions.json',      table:'payments',            pk:['client_id','payment_id'],      map:mapPayment,         replace:false },
  { path:'/cash_flow_detail.json',         table:'gl_entries',          pk:['client_id','entry_id'],        map:(c,p,r)=>mapGLEntry(c,p, parseFloat(r.amount)>=0?'Income':'Expense', r), replace:false },
  { path:'/aged_payables_detail.json',     table:'vendor_bills',        pk:['client_id','bill_id'],         map:mapVendorBill,      replace:true  },
  { path:'/guest_card_inquiries.json',     table:'guest_cards',         pk:['client_id','guest_card_id'],   map:mapGuestCard,       replace:false },
];

async function syncEndpoint(client, ep) {
  const runRes = await pool.query(
    'insert into sync_runs(client_id, endpoint, status) values ($1,$2,$3) returning id',
    [client.client_id, ep.path, 'running']
  );
  const runId = runRes.rows[0].id;
  try {
    const ids = groupIdsFor(client);
    const body = ids.length ? { property_groups_ids: ids } : {};
    const records = await appfolioPost(client, ep.path, body);
    const pgMap = pgLookup(client);
    const rows = records.map(r => ep.map(client, pgMap, r));

    if (ep.replace) await pool.query(`delete from ${ep.table} where client_id = $1`, [client.client_id]);
    const synced = await upsert(ep.table, ep.pk, rows);

    await pool.query(
      'update sync_runs set finished_at = now(), status = $2, rows_synced = $3 where id = $1',
      [runId, 'ok', synced]
    );
    console.log(`✓ ${client.client_id} ${ep.path}: ${synced} rows`);
  } catch (err) {
    await pool.query(
      'update sync_runs set finished_at = now(), status = $2, error_message = $3 where id = $1',
      [runId, 'error', err.message]
    );
    console.error(`✗ ${client.client_id} ${ep.path}:`, err.message);
  }
}

async function main() {
  const onlyClient = process.env.CLIENT || process.argv.find(a => a.startsWith('--client='))?.split('=')[1];
  const { rows: clients } = onlyClient
    ? await pool.query('select * from clients where client_id = $1', [onlyClient])
    : await pool.query('select * from clients');
  if (!clients.length) { console.log('No clients to sync.'); await pool.end(); return; }

  for (const client of clients) {
    console.log(`\n— Syncing ${client.client_id} (${client.name})`);
    for (const ep of ENDPOINTS) await syncEndpoint(client, ep);
  }
  console.log('\nDone.');
  await pool.end();
}

main().catch(async err => { console.error(err); await pool.end(); process.exit(1); });
