/* AppFolio KPI Dashboard — production frontend.
   All data comes from the /api/* endpoints (server.js) backed by Replit Postgres.
   On load: pull property groups → pull KPIs → render tabs.
*/

const fmt = {
  num:    n => Math.round(Number(n)||0).toLocaleString('en-US'),
  money:  n => '$' + Math.round(Number(n)||0).toLocaleString('en-US'),
  moneyK: n => { n = Number(n)||0; return Math.abs(n)>=1000 ? '$' + (n/1000).toFixed(Math.abs(n)>=10000?0:1) + 'k' : '$' + Math.round(n); },
  pct:    n => (Number(n)||0).toFixed(1) + '%',
};

const STATE = { tab:'overview', propertyGroup:'all', range:30, kpis:null, loading:true, error:null };
window.PG_LABELS = { all: 'All Properties' };

// ---------- Helpers (charts + cards) ----------
function spark(values) {
  if (!values || values.length<2) return '';
  const w=200, h=50, pad=2;
  const min=Math.min(...values), max=Math.max(...values);
  const span = max-min || 1;
  const pts = values.map((v,i) => `${(pad+(i/(values.length-1))*(w-pad*2)).toFixed(1)},${(h-pad-((v-min)/span)*(h-pad*2)).toFixed(1)}`).join(' ');
  return `<div class="stat-sparkline-wrap"><svg class="stat-sparkline" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.8"/></svg></div>`;
}

function targetPill(value, target, direction='up') {
  if (target == null) return '';
  const diff = direction==='up' ? value-target : target-value;
  const ok = diff >= 0;
  return `<span class="delta-chip ${ok?'up':'down'}"><span class="delta-arrow">${ok?'▲':'▼'}</span>${ok?'+':'−'}${Math.abs(diff).toFixed(1)}</span>`;
}

function statCard({ label, value, unit, accent='blue', target, meta, sparkData, drillKey, live }) {
  const sp = sparkData ? spark(sparkData) : '';
  const tp = target != null && !isNaN(parseFloat(value)) ? targetPill(parseFloat(value), target) : '';
  const liveBadge = live ? `<span class="live-badge">● LIVE</span>` : '';
  return `<div class="stat" data-accent="${accent}" data-drill="${drillKey||''}">
    ${sp}
    <div class="stat-label"><span class="stat-label-text">${label}</span>${liveBadge}</div>
    <div class="stat-value-row"><div class="stat-value">${value}${unit?`<span class="unit">${unit}</span>`:''}</div>${tp}</div>
    <div class="stat-foot"><span class="stat-meta">${meta||'\u00a0'}</span></div>
  </div>`;
}

function donutSVG(segments) {
  const total = segments.reduce((s,x)=>s+x.value,0);
  if (!total) return '<svg viewBox="0 0 200 200"><circle cx="100" cy="100" r="72" stroke="var(--line)" stroke-width="24" fill="none"/></svg>';
  const cx=100, cy=100, r=72, sw=24;
  let acc = -90;
  const arcs = segments.map(s => {
    const ang = (s.value/total)*360;
    const a1 = acc * Math.PI/180, a2 = (acc+ang) * Math.PI/180;
    const x1 = cx + r*Math.cos(a1), y1 = cy + r*Math.sin(a1);
    const x2 = cx + r*Math.cos(a2), y2 = cy + r*Math.sin(a2);
    const large = ang > 180 ? 1 : 0;
    acc += ang;
    return `<path d="M ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2}" stroke="${s.color}" stroke-width="${sw}" fill="none"/>`;
  }).join('');
  return `<svg viewBox="0 0 200 200">${arcs}</svg>`;
}

function rangeLabel() {
  return ({7:'last 7 days',14:'last 14 days',30:'last 30 days',60:'last 60 days',90:'last 90 days',180:'last 180 days',365:'last 365 days'})[STATE.range] || `last ${STATE.range} days`;
}

// ---------- Render tabs ----------
function emptyState(msg) {
  return `<div class="banner"><span>${msg}</span></div>`;
}

function renderOverview() {
  const k = STATE.kpis; if (!k) return '';
  const u = k.units, d = k.delinq, m = k.maintenance;
  const occPct      = u.total ? (u.occupied/u.total)*100 : 0;
  const preLeasedPct= u.total ? ((u.occupied + u.vacant_rented)/u.total)*100 : 0;
  const collectionPct = (() => {
    const charged = (k.income || []).filter(g => g.category === 'Rent Income').reduce((s,g)=>s+Number(g.amount||0),0);
    const collected = (k.payments||[]).reduce((s,p)=>s+Number(p.amount||0),0);
    return charged ? Math.min(100, (collected/charged)*100) : 0;
  })();
  return `
    <div class="banner"><span>Showing <strong>${PG_LABELS[STATE.propertyGroup]||'All Properties'}</strong> · activity KPIs filtered to <strong>${rangeLabel()}</strong> · LIVE tiles always reflect today.</span></div>
    <div class="hero-stats">
      ${statCard({label:'Total Units',value:fmt.num(u.total),accent:'indigo',meta:PG_LABELS[STATE.propertyGroup]||'',live:true,drillKey:'units'})}
      ${statCard({label:'Occupancy %',value:occPct.toFixed(1),unit:'%',accent:'emerald',target:95,meta:`${u.occupied} of ${u.total} units`,live:true,drillKey:'occupancy'})}
      ${statCard({label:'Pre-Leased %',value:preLeasedPct.toFixed(1),unit:'%',accent:'teal',meta:`+${u.vacant_rented||0} future leases`,live:true,drillKey:'preleased'})}
      ${statCard({label:'Total Delinquent',value:fmt.moneyK(d.total),accent:'rose',meta:`${d.count_tenants||0} tenants`,live:true,drillKey:'delinquent'})}
      ${statCard({label:'Collection %',value:collectionPct.toFixed(1),unit:'%',accent:'blue',target:98,meta:'MTD',live:true,drillKey:'collection'})}
      ${statCard({label:'WO Completion %',value:m.completionPct.toFixed(1),unit:'%',accent:'amber',target:70,meta:`${m.completed} of ${m.totalCreated} · ${rangeLabel()}`,drillKey:'wo'})}
    </div>
    <div class="main-grid">
      <div class="panel"><div class="panel-header"><div><div class="panel-title">Unit Status</div><div class="panel-sub">rent_roll_units · live</div></div></div>
        <div class="donut-wrap">
          <div class="donut-svg-wrap">
            ${donutSVG([{label:'Occupied',value:u.occupied||0,color:'var(--kpi-emerald)'},{label:'Vacant-Rented',value:u.vacant_rented||0,color:'var(--kpi-blue)'},{label:'Vacant-Unrented',value:u.vacant_unrented||0,color:'var(--kpi-amber)'}])}
            <div class="donut-center"><div class="val">${occPct.toFixed(1)}%</div><div class="unit-label">Occupied</div></div>
          </div>
          <div class="donut-legend">
            <div class="donut-legend-row"><span class="swatch" style="background:var(--kpi-emerald)"></span><span>Occupied</span><span></span><strong>${u.occupied||0}</strong></div>
            <div class="donut-legend-row"><span class="swatch" style="background:var(--kpi-blue)"></span><span>Vacant — Rented</span><span></span><strong>${u.vacant_rented||0}</strong></div>
            <div class="donut-legend-row"><span class="swatch" style="background:var(--kpi-amber)"></span><span>Vacant — Unrented</span><span></span><strong>${u.vacant_unrented||0}</strong></div>
          </div>
        </div>
      </div>
      <div class="panel"><div class="panel-header"><div><div class="panel-title">AR Aging</div><div class="panel-sub">delinquency_records · live</div></div></div>
        <div class="h-bars">
          ${[
            {label:'0–30 days', amount:Number(d.bucket_0_30)||0, cls:'g'},
            {label:'30+ days',  amount:Number(d.bucket_30_plus)||0, cls:'d'},
          ].map(b=>`<div class="h-bar"><div class="h-bar-head"><span class="h-bar-label">${b.label}</span><span class="h-bar-value">${fmt.moneyK(b.amount)}</span></div><div class="h-bar-track"><div class="h-bar-fill ${b.cls}" style="width:${(d.total?(b.amount/d.total*100):0).toFixed(0)}%"></div></div></div>`).join('')}
        </div>
      </div>
    </div>
  `;
}

function renderLeasing() {
  const k = STATE.kpis; if (!k) return '';
  const u=k.units, l=k.leasing;
  const appsPerMoveIn = l.moveIns ? l.applications/l.moveIns : 0;
  return `
    <div class="banner"><span><strong>${PG_LABELS[STATE.propertyGroup]||'All Properties'}</strong> · LIVE tiles = today's Rent Roll · activity tiles = ${rangeLabel()}.</span></div>
    <div class="hero-stats">
      ${statCard({label:'Occupied',value:fmt.num(u.occupied),accent:'emerald',meta:'Active tenancies',live:true,drillKey:'occupancy'})}
      ${statCard({label:'Vacant — Unrented',value:fmt.num(u.vacant_unrented),accent:'amber',meta:`avg ${u.avg_days_vacant||0} days`,live:true,drillKey:'vacantUnrented'})}
      ${statCard({label:'Vacant — Rented Soon',value:fmt.num(u.vacant_rented),accent:'blue',meta:'Future lease signed',live:true,drillKey:'vacantRented'})}
      ${statCard({label:'Active Evictions',value:fmt.num(u.active_evictions),accent:'rose',meta:'status = Evict',live:true,drillKey:'evictions'})}
      ${statCard({label:'Avg Rent',value:fmt.money(u.avg_rent||0),accent:'indigo',meta:'Active units',live:true,drillKey:'avgRent'})}
    </div>
    <div class="hero-stats" style="margin-top:14px">
      ${statCard({label:'Move-Ins',value:fmt.num(l.moveIns),accent:'emerald',meta:rangeLabel(),drillKey:'moveIns'})}
      ${statCard({label:'Move-Outs',value:fmt.num(l.moveOuts),accent:'rose',meta:rangeLabel(),drillKey:'moveOuts'})}
      ${statCard({label:'Notices',value:fmt.num(l.notices),accent:'amber',meta:rangeLabel(),drillKey:'notices'})}
      ${statCard({label:'Applications',value:fmt.num(l.applications),accent:'blue',meta:'rental_applications',drillKey:'applications'})}
      ${statCard({label:'Renewals',value:fmt.num(l.renewals),accent:'teal',meta:rangeLabel(),drillKey:'renewals'})}
      ${statCard({label:'Apps per Move-In',value:appsPerMoveIn.toFixed(2),accent:'indigo',meta:'Funnel efficiency',drillKey:'applications'})}
    </div>
    <div class="panel" style="margin-top:16px"><div class="panel-header"><div><div class="panel-title">Renewals Pipeline</div><div class="panel-sub">lease_expirations · forward-looking</div></div></div>
      <div class="aging-grid" style="grid-template-columns:repeat(3,1fr)">
        <div class="aging-card b1"><div class="aging-label">Due in 30 days</div><div class="aging-amount">${l.pipeline.r30}</div><div class="aging-meta">leases expiring</div></div>
        <div class="aging-card b2"><div class="aging-label">Due in 60 days</div><div class="aging-amount">${l.pipeline.r60}</div><div class="aging-meta">leases expiring</div></div>
        <div class="aging-card b3"><div class="aging-label">Due in 90 days</div><div class="aging-amount">${l.pipeline.r90}</div><div class="aging-meta">leases expiring</div></div>
      </div>
    </div>
  `;
}

function renderDelinquency() {
  const k = STATE.kpis; if (!k) return '';
  const d = k.delinq, recs = k.delinquentRecs || [];
  const top = recs.slice(0, 10);
  return `
    <div class="banner"><span>delinquency_records · always live · <strong>${PG_LABELS[STATE.propertyGroup]||'All Properties'}</strong></span></div>
    <div class="hero-stats">
      ${statCard({label:'Total Delinquent',value:fmt.moneyK(d.total),accent:'rose',meta:`${d.count_tenants||0} tenants`,live:true,drillKey:'delinquent'})}
      ${statCard({label:'0–30 Days',value:fmt.moneyK(d.bucket_0_30),accent:'amber',meta:'Recent',live:true,drillKey:'bucket0_30'})}
      ${statCard({label:'30+ Days',value:fmt.moneyK(d.bucket_30_plus),accent:'rose',meta:'Aged',live:true,drillKey:'bucket30plus'})}
      ${statCard({label:'Active Evictions',value:fmt.num(k.units.active_evictions),accent:'rose',meta:'status = Evict',live:true,drillKey:'evictions'})}
    </div>
    <div class="panel"><div class="panel-header"><div><div class="panel-title">Top Delinquent Tenants</div><div class="panel-sub">delinquency_records · sorted by balance</div></div></div>
      <table class="data-table"><thead><tr><th>Tenant</th><th>Property</th><th>Days Late</th><th class="num">Balance</th></tr></thead>
        <tbody>${top.length ? top.map(t => `<tr><td>${t.tenant||''}</td><td>${t.property||''} ${t.unit||''}</td><td>${t.days_late||0}d</td><td class="num">${fmt.money(t.balance)}</td></tr>`).join('') : `<tr><td colspan="4" style="padding:24px;text-align:center;color:var(--muted)">No delinquent tenants — or sync hasn't run yet.</td></tr>`}</tbody>
      </table>
    </div>
  `;
}

function renderMaintenance() {
  const k = STATE.kpis; if (!k) return '';
  const m = k.maintenance, u = k.units;
  return `
    <div class="banner"><span>work_orders · ${rangeLabel()} · <strong>${PG_LABELS[STATE.propertyGroup]||'All Properties'}</strong></span></div>
    <div class="hero-stats">
      ${statCard({label:'Total Created',value:fmt.num(m.totalCreated),accent:'blue',meta:rangeLabel(),drillKey:'woTotal'})}
      ${statCard({label:'Completed',value:fmt.num(m.completed),accent:'emerald',meta:rangeLabel(),drillKey:'woCompleted'})}
      ${statCard({label:'Completion %',value:m.completionPct.toFixed(1),unit:'%',accent:'teal',target:70,meta:rangeLabel(),drillKey:'wo'})}
      ${statCard({label:'Open',value:fmt.num(m.open),accent:'amber',meta:'Live count',live:true,drillKey:'woOpen'})}
      ${statCard({label:'Work Done',value:fmt.num(m.workDone),accent:'indigo',meta:'Awaiting billing',live:true,drillKey:'woWorkDone'})}
      ${statCard({label:'Total Spend',value:fmt.moneyK(m.totalSpend),accent:'rose',meta:rangeLabel(),drillKey:'woSpend'})}
    </div>
  `;
}

function renderFinancials() {
  const k = STATE.kpis; if (!k) return '';
  const f = k.financials;
  return `
    <div class="banner"><span>gl_entries · ${rangeLabel()} · <strong>${PG_LABELS[STATE.propertyGroup]||'All Properties'}</strong></span></div>
    <div class="hero-stats">
      ${statCard({label:'Income',value:fmt.moneyK(f.income),accent:'emerald',meta:rangeLabel(),drillKey:'income'})}
      ${statCard({label:'Expenses',value:fmt.moneyK(f.expenses),accent:'rose',meta:rangeLabel(),drillKey:'expenses'})}
      ${statCard({label:'NOI',value:fmt.moneyK(f.noi),accent:'indigo',meta:`${f.marginPct.toFixed(1)}% margin`,drillKey:'noi'})}
      ${statCard({label:'AP Aging',value:fmt.moneyK(f.apAging),accent:'amber',meta:'Unpaid bills',live:true,drillKey:'apAging'})}
    </div>
  `;
}

const RENDERERS = { overview:renderOverview, leasing:renderLeasing, delinquency:renderDelinquency, maintenance:renderMaintenance, financials:renderFinancials };

// ---------- Boot + filter wiring ----------
async function loadAndRender() {
  STATE.loading = true; STATE.error = null;
  setBannerLoading();
  try {
    STATE.kpis = await loadAllKPIs();
    STATE.error = null;
  } catch (err) {
    console.error(err);
    STATE.error = err.message || 'Failed to load data from the API';
  } finally {
    STATE.loading = false;
    renderTab();
  }
}

function setBannerLoading() {
  document.querySelectorAll('.panel-view').forEach(v => { if (v.classList.contains('active')) v.innerHTML = `<div class="banner"><span>Loading data…</span></div>`; });
}

function renderTab() {
  document.querySelectorAll('.panel-view').forEach(v => v.classList.toggle('active', v.id === `view-${STATE.tab}`));
  const view = document.getElementById(`view-${STATE.tab}`);
  if (!view) return;
  if (STATE.error) {
    view.innerHTML = `<div class="banner warn"><span>⚠ ${STATE.error} — check that the API server is running (<code>npm start</code>) and the schema has been applied (<code>npm run schema</code>).</span></div>`;
    return;
  }
  if (STATE.loading || !STATE.kpis) { view.innerHTML = `<div class="banner"><span>Loading…</span></div>`; return; }
  view.innerHTML = (RENDERERS[STATE.tab] || (()=>'')) ();
}

async function setupPropertyGroupChips() {
  const strip = document.querySelector('.region-strip');
  if (!strip) return;
  const groups = await fetchPropertyGroups();
  PG_LABELS.all = 'All Properties';
  groups.forEach(g => { PG_LABELS[g.id] = g.label; });
  const html = [`<button class="chip active" data-region="all">All Properties</button>`]
    .concat(groups.map(g => `<button class="chip" data-region="${g.id}">${g.label}</button>`))
    .join('');
  strip.innerHTML = html;
  strip.querySelectorAll('.chip').forEach(c => c.addEventListener('click', () => {
    strip.querySelectorAll('.chip').forEach(x => x.classList.remove('active'));
    c.classList.add('active');
    STATE.propertyGroup = c.dataset.region;
    loadAndRender();
  }));
}

function wireTabsAndRange() {
  document.querySelectorAll('.nav-tab').forEach(t => t.addEventListener('click', () => {
    document.querySelectorAll('.nav-tab').forEach(x => x.classList.remove('active'));
    t.classList.add('active');
    STATE.tab = t.dataset.tab;
    renderTab();
  }));
  document.querySelectorAll('.range-chip').forEach(c => c.addEventListener('click', () => {
    document.querySelectorAll('.range-chip').forEach(x => x.classList.remove('active'));
    c.classList.add('active');
    STATE.range = parseInt(c.dataset.range, 10);
    loadAndRender();
  }));
  document.body.addEventListener('click', e => {
    const card = e.target.closest('.stat[data-drill]');
    if (card && card.dataset.drill) openModal(card.dataset.drill);
  });
}

// Boot
document.addEventListener('DOMContentLoaded', async () => {
  if (!window.APP_CONFIG) {
    document.getElementById('view-overview').innerHTML =
      `<div class="banner warn"><span>⚠ App config not loaded. Check <code>config/app.js</code>.</span></div>`;
    return;
  }
  wireTabsAndRange();
  await setupPropertyGroupChips();
  await loadAndRender();
});
