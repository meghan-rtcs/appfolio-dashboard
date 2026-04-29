/* Drill-down modal — record-level views per tile, all from Replit Postgres.
   Each entry says: which AppFolio endpoint feeds it, which Postgres table
   to query, what filter to apply, and which columns to show.
*/

const DRILL = {
  units: {
    title: 'All Units', source: 'POST /rent_roll.json', table: 'rent_roll_units',
    rows: () => fetchUnits(),
    cols: [
      { key:'unit_id', label:'Unit ID', type:'id' },
      { key:'address', label:'Address' },
      { key:'unit_type', label:'Type' },
      { key:'status', label:'Status', type:'status' },
      { key:'tenant', label:'Tenant' },
      { key:'rent', label:'Rent', type:'money', num:true },
      { key:'lease_to', label:'Lease End', type:'date' },
    ],
  },
  occupancy: {
    title: 'Occupied Units', source: 'POST /rent_roll.json', table: 'rent_roll_units',
    rows: async () => (await fetchUnits()).filter(u => u.tenant),
    cols: [
      { key:'unit_id', label:'Unit ID', type:'id' },
      { key:'address', label:'Address' },
      { key:'tenant', label:'Tenant' },
      { key:'rent', label:'Rent', type:'money', num:true },
      { key:'lease_from', label:'Lease Start', type:'date' },
      { key:'lease_to', label:'Lease End', type:'date' },
    ],
  },
  preleased: {
    title: 'Pre-Leased Units', source: 'POST /rent_roll.json', table: 'rent_roll_units',
    rows: async () => (await fetchUnits()).filter(u => u.tenant || (u.status||'').startsWith('Vacant-Rented')),
    cols: [
      { key:'unit_id', label:'Unit ID', type:'id' },
      { key:'address', label:'Address' },
      { key:'status', label:'Status', type:'status' },
      { key:'tenant', label:'Tenant' },
      { key:'rent', label:'Rent', type:'money', num:true },
    ],
  },
  vacantUnrented: {
    title: 'Vacant — Unrented', source: 'POST /rent_roll.json', table: 'rent_roll_units',
    rows: () => fetchUnits({ status: 'Vacant-Unrented' }),
    cols: [
      { key:'unit_id', label:'Unit ID', type:'id' },
      { key:'address', label:'Address' },
      { key:'unit_type', label:'Type' },
      { key:'days_vacant', label:'Days Vacant', num:true, type:'days' },
      { key:'market_rent', label:'Market Rent', type:'money', num:true },
    ],
  },
  vacantRented: {
    title: 'Vacant — Rented Soon', source: 'POST /rent_roll.json', table: 'rent_roll_units',
    rows: async () => (await fetchUnits()).filter(u => (u.status||'').startsWith('Vacant-Rented')),
    cols: [
      { key:'unit_id', label:'Unit ID', type:'id' },
      { key:'address', label:'Address' },
      { key:'rent', label:'Rent', type:'money', num:true },
      { key:'lease_from', label:'Future Move-In', type:'date' },
    ],
  },
  evictions: {
    title: 'Active Evictions', source: 'POST /rent_roll.json', table: 'rent_roll_units',
    rows: () => fetchUnits({ status: 'Evict' }),
    cols: [
      { key:'unit_id', label:'Unit ID', type:'id' },
      { key:'address', label:'Address' },
      { key:'tenant', label:'Tenant' },
      { key:'rent', label:'Rent', type:'money', num:true },
      { key:'lease_to', label:'Lease End', type:'date' },
    ],
  },
  avgRent: {
    title: 'Average Rent', source: 'POST /rent_roll.json', table: 'rent_roll_units',
    rows: async () => (await fetchUnits()).filter(u => u.tenant),
    cols: [
      { key:'unit_id', label:'Unit ID', type:'id' },
      { key:'address', label:'Address' },
      { key:'unit_type', label:'Type' },
      { key:'rent', label:'Rent', type:'money', num:true },
      { key:'market_rent', label:'Market', type:'money', num:true },
    ],
  },
  moveIns:  { title:'Move-Ins',  source:'POST /tenant_directory.json', table:'lease_events',
    rows: () => fetchLeaseEvents({ type:'Move-In',  since: dateFromRange() }),
    cols: [{key:'event_date',label:'Date',type:'date'},{key:'tenant',label:'Tenant'},{key:'property',label:'Property'},{key:'unit',label:'Unit'},{key:'rent',label:'Rent',type:'money',num:true}],
  },
  moveOuts: { title:'Move-Outs', source:'POST /tenant_directory.json', table:'lease_events',
    rows: () => fetchLeaseEvents({ type:'Move-Out', since: dateFromRange() }),
    cols: [{key:'event_date',label:'Date',type:'date'},{key:'tenant',label:'Tenant'},{key:'property',label:'Property'},{key:'unit',label:'Unit'},{key:'rent',label:'Rent',type:'money',num:true}],
  },
  notices:  { title:'Notices to Vacate', source:'POST /tenant_directory.json', table:'lease_events',
    rows: () => fetchLeaseEvents({ type:'Notice', since: dateFromRange() }),
    cols: [{key:'notice_date',label:'Notice Date',type:'date'},{key:'tenant',label:'Tenant'},{key:'property',label:'Property'},{key:'unit',label:'Unit'},{key:'lease_end',label:'Move-Out',type:'date'}],
  },
  renewals: { title:'Renewals', source:'POST /tenant_tickler.json', table:'lease_events',
    rows: () => fetchLeaseEvents({ type:'Renewal', since: dateFromRange() }),
    cols: [{key:'event_date',label:'Date',type:'date'},{key:'tenant',label:'Tenant'},{key:'property',label:'Property'},{key:'rent',label:'New Rent',type:'money',num:true},{key:'lease_end',label:'New End',type:'date'}],
  },
  applications: { title:'Rental Applications', source:'POST /rental_applications.json', table:'rental_applications',
    rows: () => fetchApplications({ since: dateFromRange() }),
    cols: [{key:'submitted_date',label:'Submitted',type:'date'},{key:'applicant',label:'Applicant'},{key:'property',label:'Property'},{key:'status',label:'Status',type:'status'},{key:'source',label:'Source'},{key:'credit_score',label:'Credit',num:true},{key:'monthly_income',label:'Income',type:'money',num:true}],
  },
  guestCards: { title:'Guest Card Inquiries', source:'POST /guest_card_inquiries.json', table:'guest_cards',
    rows: () => fetchGuestCards({ since: dateFromRange() }),
    cols: [{key:'inquiry_date',label:'Date',type:'date'},{key:'prospect',label:'Prospect'},{key:'property',label:'Property'},{key:'unit_type',label:'Unit Type'},{key:'source',label:'Source'},{key:'status',label:'Status',type:'status'}],
  },
  pipeline30: { title:'Leases Expiring · 30 Days', source:'POST /lease_expiration_detail.json', table:'lease_expirations',
    rows: () => fetchLeaseExpirations({ daysUntilMax: 30 }),
    cols: [{key:'lease_end',label:'Lease End',type:'date'},{key:'days_until',label:'Days',num:true},{key:'tenant',label:'Tenant'},{key:'property',label:'Property'},{key:'current_rent',label:'Current Rent',type:'money',num:true},{key:'renewal_status',label:'Renewal',type:'status'}],
  },
  pipeline60: { title:'Leases Expiring · 60 Days', source:'POST /lease_expiration_detail.json', table:'lease_expirations',
    rows: () => fetchLeaseExpirations({ daysUntilMax: 60 }),
    cols: [{key:'lease_end',label:'Lease End',type:'date'},{key:'days_until',label:'Days',num:true},{key:'tenant',label:'Tenant'},{key:'property',label:'Property'},{key:'current_rent',label:'Current Rent',type:'money',num:true},{key:'renewal_status',label:'Renewal',type:'status'}],
  },
  pipeline90: { title:'Leases Expiring · 90 Days', source:'POST /lease_expiration_detail.json', table:'lease_expirations',
    rows: () => fetchLeaseExpirations({ daysUntilMax: 90 }),
    cols: [{key:'lease_end',label:'Lease End',type:'date'},{key:'days_until',label:'Days',num:true},{key:'tenant',label:'Tenant'},{key:'property',label:'Property'},{key:'current_rent',label:'Current Rent',type:'money',num:true},{key:'renewal_status',label:'Renewal',type:'status'}],
  },
  delinquent: { title:'All Delinquent Tenants', source:'POST /delinquency.json', table:'delinquency_records',
    rows: () => fetchDelinquencyRecords(),
    cols: [{key:'tenant',label:'Tenant'},{key:'property',label:'Property'},{key:'unit',label:'Unit'},{key:'days_late',label:'Days Late',num:true,type:'days'},{key:'balance',label:'Balance',type:'money',num:true},{key:'last_payment_date',label:'Last Payment',type:'date'}],
  },
  bucket0_30: { title:'Delinquent · 0–30 Days', source:'POST /delinquency.json', table:'delinquency_records',
    rows: () => fetchDelinquencyRecords({ daysLateMax: 30 }),
    cols: [{key:'tenant',label:'Tenant'},{key:'property',label:'Property'},{key:'unit',label:'Unit'},{key:'days_late',label:'Days Late',num:true},{key:'balance',label:'Balance',type:'money',num:true}],
  },
  bucket30plus: { title:'Delinquent · 30+ Days', source:'POST /delinquency.json', table:'delinquency_records',
    rows: () => fetchDelinquencyRecords({ daysLateMin: 31 }),
    cols: [{key:'tenant',label:'Tenant'},{key:'property',label:'Property'},{key:'unit',label:'Unit'},{key:'days_late',label:'Days Late',num:true,type:'days'},{key:'balance',label:'Balance',type:'money',num:true}],
  },
  collection: { title:'Rent Collection · MTD', source:'POST /tenant_transactions_summary.json', table:'payments',
    rows: () => fetchPayments({ since: dateFromRange() }),
    cols: [{key:'payment_date',label:'Date',type:'date'},{key:'tenant',label:'Tenant'},{key:'property',label:'Property'},{key:'unit',label:'Unit'},{key:'method',label:'Method'},{key:'amount',label:'Amount',type:'money',num:true}],
  },
  rentCharged: { title:'Rent Charged · MTD', source:'POST /tenant_transactions_summary.json', table:'gl_entries',
    rows: () => fetchGLEntries({ since: dateFromRange(), category: 'Rent Income' }),
    cols: [{key:'posting_date',label:'Date',type:'date'},{key:'property',label:'Property'},{key:'unit',label:'Unit'},{key:'account_code',label:'Account'},{key:'amount',label:'Amount',type:'money',num:true}],
  },
  wo:        { title:'Work Orders Created', source:'POST /work_order.json', table:'work_orders',
    rows: () => fetchWorkOrders({ since: dateFromRange() }),
    cols: [{key:'wo_id',label:'WO #',type:'id'},{key:'created_date',label:'Created',type:'date'},{key:'status',label:'Status',type:'status'},{key:'priority',label:'Priority',type:'priority'},{key:'category',label:'Category'},{key:'property',label:'Property'},{key:'vendor',label:'Vendor'},{key:'cost',label:'Cost',type:'money',num:true}],
  },
  woTotal:   { title:'Work Orders Created', source:'POST /work_order.json', table:'work_orders',
    rows: () => fetchWorkOrders({ since: dateFromRange() }),
    cols: [{key:'wo_id',label:'WO #',type:'id'},{key:'created_date',label:'Created',type:'date'},{key:'status',label:'Status',type:'status'},{key:'priority',label:'Priority',type:'priority'},{key:'category',label:'Category'},{key:'property',label:'Property'},{key:'vendor',label:'Vendor'},{key:'cost',label:'Cost',type:'money',num:true}],
  },
  woCompleted: { title:'Work Orders Completed', source:'POST /work_order.json', table:'work_orders',
    rows: async () => (await fetchWorkOrders({ since: dateFromRange() })).filter(w => /^Complete/.test(w.status||'')),
    cols: [{key:'wo_id',label:'WO #',type:'id'},{key:'completed_date',label:'Completed',type:'date'},{key:'category',label:'Category'},{key:'property',label:'Property'},{key:'vendor',label:'Vendor'},{key:'cost',label:'Cost',type:'money',num:true}],
  },
  woOpen: { title:'Open Work Orders', source:'POST /work_order.json', table:'work_orders',
    rows: () => fetchWorkOrders({ status: ['New','Assigned','Scheduled','Waiting','Estimate Requested','Estimated'] }),
    cols: [{key:'wo_id',label:'WO #',type:'id'},{key:'created_date',label:'Created',type:'date'},{key:'status',label:'Status',type:'status'},{key:'priority',label:'Priority',type:'priority'},{key:'category',label:'Category'},{key:'property',label:'Property'},{key:'vendor',label:'Vendor'}],
  },
  woWorkDone: { title:'Work Done · Awaiting Billing', source:'POST /work_order.json', table:'work_orders',
    rows: () => fetchWorkOrders({ status: 'Work Done' }),
    cols: [{key:'wo_id',label:'WO #',type:'id'},{key:'completed_date',label:'Done On',type:'date'},{key:'category',label:'Category'},{key:'property',label:'Property'},{key:'vendor',label:'Vendor'}],
  },
  woSpend: { title:'Maintenance Spend', source:'POST /bill_detail.json', table:'work_orders',
    rows: async () => (await fetchWorkOrders({ since: dateFromRange() })).filter(w => Number(w.cost)>0),
    cols: [{key:'wo_id',label:'WO #',type:'id'},{key:'completed_date',label:'Date',type:'date'},{key:'vendor',label:'Vendor'},{key:'category',label:'Category'},{key:'property',label:'Property'},{key:'cost',label:'Amount',type:'money',num:true}],
  },
  income: { title:'Income · MTD', source:'POST /cash_flow_detail.json', table:'gl_entries',
    rows: () => fetchGLEntries({ since: dateFromRange(), kind: 'Income' }),
    cols: [{key:'posting_date',label:'Date',type:'date'},{key:'category',label:'Category'},{key:'account_code',label:'GL Code'},{key:'property',label:'Property'},{key:'amount',label:'Amount',type:'money',num:true}],
  },
  expenses: { title:'Expenses · MTD', source:'POST /cash_flow_detail.json', table:'gl_entries',
    rows: () => fetchGLEntries({ since: dateFromRange(), kind: 'Expense' }),
    cols: [{key:'posting_date',label:'Date',type:'date'},{key:'category',label:'Category'},{key:'account_code',label:'GL Code'},{key:'vendor',label:'Vendor'},{key:'property',label:'Property'},{key:'amount',label:'Amount',type:'money',num:true}],
  },
  noi: { title:'NOI · Income − Expenses', source:'POST /cash_flow_detail.json', table:'gl_entries',
    rows: async () => {
      const since = dateFromRange();
      const [inc, exp] = await Promise.all([fetchGLEntries({since,kind:'Income'}), fetchGLEntries({since,kind:'Expense'})]);
      return [...inc.map(g=>({...g,kind:'Income'})), ...exp.map(g=>({...g,kind:'Expense',amount:-g.amount}))]
        .sort((a,b)=>String(b.posting_date).localeCompare(a.posting_date));
    },
    cols: [{key:'posting_date',label:'Date',type:'date'},{key:'kind',label:'Type',type:'status'},{key:'category',label:'Category'},{key:'property',label:'Property'},{key:'amount',label:'Amount',type:'money',num:true}],
  },
  apAging: { title:'AP Aging · Unpaid Bills', source:'POST /aged_payables_summary.json', table:'vendor_bills',
    rows: () => fetchVendorBills({ paid: false }),
    cols: [{key:'posting_date',label:'Bill Date',type:'date'},{key:'vendor',label:'Vendor'},{key:'category',label:'Category'},{key:'property',label:'Property'},{key:'amount',label:'Amount',type:'money',num:true}],
  },
};

// ---------- Modal renderer ----------
const MODAL_STATE = { drillKey: null, search: '', sortKey: null, sortDir: 'asc' };

function rangeLabel() {
  const m = { 7:'last 7 days',14:'last 14 days',30:'last 30 days',60:'last 60 days',90:'last 90 days',180:'last 180 days',365:'last 365 days' };
  return m[STATE.range] || `last ${STATE.range} days`;
}

function fmtCell(val, type) {
  if (val == null || val === '') return '<span style="color:var(--muted-2)">—</span>';
  if (type === 'money') return '$' + Math.round(val).toLocaleString('en-US');
  if (type === 'days')  { const cls = val>60?'danger':val>30?'warn':'ink'; return `<span class="pill ${cls}">${val}d</span>`; }
  if (type === 'status') {
    const v = String(val).toLowerCase();
    let cls = 'ink';
    if (/(complete|approved|moved|current|paid|income)/.test(v)) cls='ok';
    else if (/(pending|waiting|notice|scheduled|screening|new|assigned|submitted|renewal sent)/.test(v)) cls='warn';
    else if (/(evict|denied|withdrawn|lost|cancel|notice to vacate|expense)/.test(v)) cls='danger';
    return `<span class="pill ${cls}">${val}</span>`;
  }
  if (type === 'priority') { const v=String(val).toLowerCase(); const cls = (v==='emergency'||v==='high')?'danger':v==='medium'?'warn':'ok'; return `<span class="pill ${cls}">${val}</span>`; }
  if (type === 'id')   return `<code style="font-size:11px;color:var(--muted)">${val}</code>`;
  return String(val);
}

async function openModal(drillKey) {
  const cfg = DRILL[drillKey];
  if (!cfg) return console.warn('No drill config for', drillKey);
  MODAL_STATE.drillKey = drillKey;
  MODAL_STATE.search = '';
  MODAL_STATE.sortKey = null;
  document.getElementById('modal').hidden = false;
  document.getElementById('modal-content').innerHTML = `<div style="padding:80px 20px;text-align:center;color:var(--muted)">Loading…</div>`;
  await renderModal();
}

async function renderModal() {
  const cfg = DRILL[MODAL_STATE.drillKey];
  if (!cfg) return;
  let rows;
  try { rows = await cfg.rows(); }
  catch (err) {
    document.getElementById('modal-content').innerHTML = `<div style="padding:60px 24px;color:var(--danger)">Failed to load: ${err.message}</div>`;
    return;
  }
  rows = rows || [];

  if (MODAL_STATE.search) {
    const q = MODAL_STATE.search.toLowerCase();
    rows = rows.filter(r => Object.values(r).some(v => String(v||'').toLowerCase().includes(q)));
  }
  if (MODAL_STATE.sortKey) {
    const k = MODAL_STATE.sortKey, dir = MODAL_STATE.sortDir==='asc'?1:-1;
    rows = [...rows].sort((a,b) => {
      const av=a[k], bv=b[k];
      if (typeof av==='number' && typeof bv==='number') return (av-bv)*dir;
      return String(av||'').localeCompare(String(bv||''))*dir;
    });
  }
  const showing = rows.length;
  const numericCols = cfg.cols.filter(c => c.num);
  const aggregates = {};
  numericCols.forEach(c => {
    const vals = rows.map(r=>Number(r[c.key])).filter(v=>!isNaN(v));
    if (vals.length) aggregates[c.key] = { sum: vals.reduce((s,v)=>s+v,0), avg: vals.reduce((s,v)=>s+v,0)/vals.length };
  });
  const pgLabel = (window.PG_LABELS && PG_LABELS[STATE.propertyGroup]) || 'All Properties';
  const capped = rows.slice(0, 500);

  document.getElementById('modal-content').innerHTML = `
    <header class="modal-header">
      <div style="flex:1;min-width:0">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><h2 id="modalTitle">${cfg.title}</h2><span class="pill ink">${pgLabel}</span></div>
        <div class="modal-meta-row">
          <span class="endpoint-tag">${cfg.source}</span>
          <span class="db-tag">→ <strong>postgres.${cfg.table}</strong></span>
        </div>
      </div>
      <button class="modal-close" onclick="closeModal()" aria-label="Close">×</button>
    </header>
    <div class="modal-toolbar">
      <div class="modal-search">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.35-4.35"/></svg>
        <input id="modalSearch" type="text" placeholder="Search records…" value="${MODAL_STATE.search.replace(/"/g,'&quot;')}" />
      </div>
      <div class="modal-stats"><span><strong>${showing.toLocaleString()}</strong> records</span>${capped.length<showing?'<span class="pill warn">First 500 shown</span>':''}</div>
      <button class="btn-csv" onclick="exportDrillCSV()">⤓ CSV</button>
    </div>
    <div class="modal-body">
      <div class="drill-table-wrap">
        <table class="drill-table">
          <thead><tr>${cfg.cols.map(c=>`<th class="${c.num?'num':''}" data-sort="${c.key}">${c.label}${MODAL_STATE.sortKey===c.key?`<span class="sort-arr">${MODAL_STATE.sortDir==='asc'?'▲':'▼'}</span>`:''}</th>`).join('')}</tr></thead>
          <tbody>${capped.map(r=>`<tr>${cfg.cols.map(c=>`<td class="${c.num?'num':''}">${fmtCell(r[c.key],c.type)}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${cfg.cols.length}" class="empty-row">No records yet — run the sync worker to pull data from AppFolio.</td></tr>`}</tbody>
          ${Object.keys(aggregates).length ? `<tfoot><tr class="agg-row">${cfg.cols.map((c,i)=>{ if(i===0)return `<td><strong>Totals</strong></td>`; const a=aggregates[c.key]; if(!a)return `<td></td>`; return `<td class="num"><strong>${c.type==='money'?'$'+Math.round(a.sum).toLocaleString():a.sum.toLocaleString()}</strong><div class="agg-avg">avg ${c.type==='money'?'$'+Math.round(a.avg).toLocaleString():a.avg.toFixed(1)}</div></td>`; }).join('')}</tr></tfoot>` : ''}
        </table>
      </div>
    </div>
  `;
  const searchEl = document.getElementById('modalSearch');
  if (searchEl) searchEl.addEventListener('input', e => { MODAL_STATE.search = e.target.value; renderModal().then(()=>{ const n=document.getElementById('modalSearch'); if(n){n.focus(); n.setSelectionRange(MODAL_STATE.search.length,MODAL_STATE.search.length);} }); });
  document.querySelectorAll('.drill-table thead th').forEach(th => th.addEventListener('click', () => { const k=th.dataset.sort; if(!k)return; if(MODAL_STATE.sortKey===k) MODAL_STATE.sortDir = MODAL_STATE.sortDir==='asc'?'desc':'asc'; else { MODAL_STATE.sortKey=k; MODAL_STATE.sortDir='asc'; } renderModal(); }));
}

function closeModal() { document.getElementById('modal').hidden = true; MODAL_STATE.drillKey=null; }

async function exportDrillCSV() {
  const cfg = DRILL[MODAL_STATE.drillKey];
  if (!cfg) return;
  let rows = await cfg.rows();
  if (MODAL_STATE.search) { const q = MODAL_STATE.search.toLowerCase(); rows = rows.filter(r=>Object.values(r).some(v=>String(v||'').toLowerCase().includes(q))); }
  const lines = [cfg.cols.map(c=>c.label).join(',')];
  rows.forEach(r => lines.push(cfg.cols.map(c=>{ const v=r[c.key]; if(v==null)return ''; const s=String(v).replace(/"/g,'""'); return /[",\n]/.test(s)?`"${s}"`:s; }).join(',')));
  const blob = new Blob([lines.join('\n')], { type:'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href=url; a.download=`${cfg.table}_${STATE.propertyGroup}_${new Date().toISOString().slice(0,10)}.csv`;
  document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
}

window.openModal = openModal;
window.closeModal = closeModal;
window.exportDrillCSV = exportDrillCSV;
