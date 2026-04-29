/* AppFolio KPI Dashboard — data layer.
   Hits the Express API (server.js); every request carries X-Client-Id and
   the active property-group filter. No mock values; empty tables → empty UI.
*/
const cid = () => window.APP_CONFIG.clientId;
const apiBase = () => window.APP_CONFIG.apiBase || '';

async function api(path, params = {}) {
  const qs = new URLSearchParams();
  if (STATE.propertyGroup && STATE.propertyGroup !== 'all') qs.set('property_group', STATE.propertyGroup);
  Object.entries(params).forEach(([k, v]) => { if (v != null) qs.set(k, v); });
  const url = `${apiBase()}${path}${qs.toString() ? '?' + qs.toString() : ''}`;
  const res = await fetch(url, { headers: { 'X-Client-Id': cid() } });
  if (!res.ok) throw new Error(`${path} ${res.status}: ${await res.text()}`);
  return res.json();
}

function dateFromRange() {
  const d = new Date();
  d.setDate(d.getDate() - (STATE.range || 30));
  return d.toISOString().slice(0, 10);
}

// ---------- Property groups ----------
async function fetchPropertyGroups() {
  try { return await api('/api/property-groups'); } catch { return []; }
}

// ---------- Aggregate views ----------
async function fetchUnitCounts()         { return api('/api/kpi/unit-counts'); }
async function fetchDelinquencyTotals()  { return api('/api/kpi/delinquency'); }

// ---------- Per-record fetchers ----------
async function fetchUnits()                                 { return api('/api/units'); }
async function fetchWorkOrders({ since, status } = {})      { return api('/api/work-orders',   { since, status: Array.isArray(status) ? status.join(',') : status }); }
async function fetchApplications({ since } = {})            { return api('/api/applications',  { since }); }
async function fetchLeaseEvents({ type, since } = {})       { return api('/api/lease-events',  { type, since }); }
async function fetchLeaseExpirations({ daysUntilMax } = {}) { return api('/api/lease-expirations', { days_until_max: daysUntilMax }); }
async function fetchDelinquencyRecords({ daysLateMin, daysLateMax } = {}) {
  return api('/api/delinquency-records', { days_late_min: daysLateMin, days_late_max: daysLateMax });
}
async function fetchPayments({ since } = {})                { return api('/api/payments',      { since }); }
async function fetchGLEntries({ since, kind, category } = {}) { return api('/api/gl-entries',  { since, kind, category }); }
async function fetchVendorBills({ paid } = {})              { return api('/api/vendor-bills',  { paid }); }
async function fetchGuestCards({ since } = {})              { return api('/api/guest-cards',   { since }); }

// ---------- Headline aggregator ----------
async function loadAllKPIs() {
  const since = dateFromRange();
  const [units, delinq, wos, apps, moveIns, moveOuts, notices, renewals,
         delinquentRecs, payments, income, expenses, vendorBills, leases30, leases60, leases90,
         guestCards] = await Promise.all([
    fetchUnitCounts(),
    fetchDelinquencyTotals(),
    fetchWorkOrders({ since }),
    fetchApplications({ since }),
    fetchLeaseEvents({ type: 'Move-In',  since }),
    fetchLeaseEvents({ type: 'Move-Out', since }),
    fetchLeaseEvents({ type: 'Notice',   since }),
    fetchLeaseEvents({ type: 'Renewal',  since }),
    fetchDelinquencyRecords(),
    fetchPayments({ since }),
    fetchGLEntries({ since, kind: 'Income' }),
    fetchGLEntries({ since, kind: 'Expense' }),
    fetchVendorBills({ paid: false }),
    fetchLeaseExpirations({ daysUntilMax: 30 }),
    fetchLeaseExpirations({ daysUntilMax: 60 }),
    fetchLeaseExpirations({ daysUntilMax: 90 }),
    fetchGuestCards({ since }),
  ]);

  return {
    units: units || { total:0, occupied:0, vacant_unrented:0, vacant_rented:0, active_evictions:0, avg_rent:0, avg_days_vacant:0 },
    delinq: delinq || { count_tenants:0, total:0, bucket_0_30:0, bucket_30_plus:0 },
    workOrders: wos, applications: apps,
    moveIns, moveOuts, notices, renewals,
    delinquentRecs, payments, income, expenses, vendorBills,
    leases30, leases60, leases90, guestCards,
    maintenance: {
      open:      wos.filter(w => w.status === 'Open' || w.status === 'New').length,
      inProgress:wos.filter(w => w.status === 'In Progress').length,
      completed: wos.filter(w => w.status === 'Completed').length,
    },
  };
}
