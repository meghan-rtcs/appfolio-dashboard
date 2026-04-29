/* =============================================================
   Rental Zebra · KPI Dashboard
   ============================================================= */

(function () {
  'use strict';

  const CONFIG = window.RZ_CONFIG || { regions: [], targets: {} };
  const APP = document.getElementById('app');
  const ENDPOINT = APP.dataset.endpoint;

  const STATE = {
    data: null,              // full /api/kpis payload
    selectedRegion: 'portfolio',  // which region is currently active
    activeTab: 'occupancy',
    daysBack: 30,            // time range for WO + applications filters
    trendCache: {},          // metric → series
    // Applications tab is a self-contained view fed by /api/applications
    // (Aptly Core). It maintains its own data, region filter, and trend window.
    aptly: {
      cards: null,           // raw cards array from Aptly Core
      loading: false,
      error: null,
      generatedAt: null,
      selectedRegion: 'all', // tab-internal region filter (uses xb9H3fqHdwPZrSght)
      trendDays: 30,         // trend chart window: 30 or 90
    },
  };

  // ----- DOM helpers -----

  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => Array.from(el.querySelectorAll(sel));

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const k in attrs) {
      if (k === 'class') node.className = attrs[k];
      else if (k === 'html') node.innerHTML = attrs[k];
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), attrs[k]);
      else if (k === 'data') { for (const dk in attrs[k]) node.dataset[dk] = attrs[k][dk]; }
      else if (k === 'style' && typeof attrs[k] === 'object') {
        Object.assign(node.style, attrs[k]);
      } else node.setAttribute(k, attrs[k]);
    }
    for (const c of children) {
      if (c === null || c === undefined || c === false) continue;
      if (typeof c === 'string' || typeof c === 'number') node.appendChild(document.createTextNode(c));
      else node.appendChild(c);
    }
    return node;
  }

  function svgEl(tag, attrs = {}) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const k in attrs) node.setAttribute(k, attrs[k]);
    return node;
  }

  // ----- formatters -----

  function fmtNum(n) {
    if (n === null || n === undefined) return '—';
    return Number(n).toLocaleString('en-US');
  }

  function fmtCurrency(n, withCents = false) {
    if (n === null || n === undefined) return '—';
    const opts = withCents ? { minimumFractionDigits: 2, maximumFractionDigits: 2 }
                           : { minimumFractionDigits: 0, maximumFractionDigits: 0 };
    return Number(n).toLocaleString('en-US', opts);
  }

  function fmtCurrencyShort(n) {
    if (n === null || n === undefined) return '$—';
    const v = Math.abs(n);
    if (v >= 1_000_000) return '$' + (n / 1_000_000).toFixed(1) + 'M';
    if (v >= 10_000) return '$' + Math.round(n / 1000) + 'k';
    if (v >= 1000) return '$' + (n / 1000).toFixed(1) + 'k';
    return '$' + fmtCurrency(n);
  }

  function fmtPct(n) {
    if (n === null || n === undefined) return '—';
    return (Math.round(n * 10) / 10).toFixed(1);
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleDateString('en-US', {
        month: 'short', day: 'numeric', year: 'numeric'
      });
    } catch (e) { return iso; }
  }

  // ----- status enums -----

  const LEASE_STATUS = { 1: 'Pending', 2: 'Active', 3: 'Closed' };
  const APP_STATUS = {
    1: 'Pending', 2: 'Submitted', 3: 'Screening', 4: 'Processing',
    5: 'On Hold', 6: 'Approved', 7: 'Declined', 8: 'Withdrawn',
  };
  const WO_STATUS = { 1: 'Pending', 2: 'Open', 3: 'Closed', 4: 'On Hold' };
  const PRIORITY = { 1: 'Low', 2: 'Medium', 3: 'High' };

  function statusPill(statusId, map, kind) {
    const label = map[statusId] || `#${statusId}`;
    let cls = 'pill';
    if (kind === 'app') {
      if (statusId === 6) cls = 'pill ok';
      else if (statusId === 7) cls = 'pill danger';
      else if (statusId === 8) cls = 'pill';
      else cls = 'pill warn';
    } else if (kind === 'wo') {
      if (statusId === 3) cls = 'pill ok';
      else if (statusId === 4) cls = 'pill warn';
      else if (statusId === 1) cls = 'pill';
      else cls = 'pill ink';
    }
    return el('span', { class: cls }, label);
  }

  function priorityPill(p) {
    const label = PRIORITY[p] || '—';
    if (p === 3) return el('span', { class: 'pill danger' }, label);
    if (p === 2) return el('span', { class: 'pill warn' }, label);
    return el('span', { class: 'pill' }, label);
  }

  // ----- data access -----

  function currentBucket() {
    if (!STATE.data) return null;
    if (STATE.selectedRegion === 'portfolio') return STATE.data.data.portfolio;
    return STATE.data.data.by_region[STATE.selectedRegion] || {};
  }

  function regionLabel(regionId) {
    if (regionId === 'portfolio') return 'All Regions';
    const r = CONFIG.regions.find(x => x.id === regionId);
    return r ? r.label : regionId;
  }

  // ----- data fetching -----

  // Per-range cache so swapping the date filter is instant after the first
  // fetch. Cleared by the explicit Refresh button.
  if (!STATE.dataCache) STATE.dataCache = {};

  async function load({ force = false } = {}) {
    const days = STATE.daysBack;

    // Cache hit — instant render, no network.
    if (!force && STATE.dataCache[days]) {
      STATE.data = STATE.dataCache[days];
      renderAll();
      return;
    }

    $('#loading').classList.add('visible');
    $('#errorBox').hidden = true;
    $$('.panel-view').forEach(p => p.innerHTML = '');

    try {
      const url = `${ENDPOINT}?wo_days_back=${days}&apps_days_back=${days}`;
      const r = await fetch(url, { credentials: 'same-origin' });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body.error || `Request failed: HTTP ${r.status}`);
      }
      const payload = await r.json();

      // The server now returns ALL standard windows pre-computed under
      // `windows: { "7": {by_region, portfolio, counts}, "14": {...}, ... }`.
      // Fan that out into STATE.dataCache so any future date-dropdown change
      // is a pure cache hit — no extra round trip ever again until Refresh.
      if (payload.windows) {
        for (const [winDays, slice] of Object.entries(payload.windows)) {
          STATE.dataCache[winDays] = {
            ...payload,
            data: { by_region: slice.by_region, portfolio: slice.portfolio },
            counts: slice.counts,
            // Keep `windows` out of each cached snapshot to keep memory tidy
            windows: undefined,
          };
        }
        STATE.data = STATE.dataCache[days] || payload;
      } else {
        // Fallback for older/mocked responses that only return one window.
        STATE.data = payload;
        STATE.dataCache[days] = payload;
      }

      STATE.trendCache = {};
      renderAll();
    } catch (e) {
      $('#errorMsg').textContent = e.message || String(e);
      $('#errorBox').hidden = false;
    } finally {
      $('#loading').classList.remove('visible');
    }
  }

  async function fetchTrend(metric, days = 90) {
    const key = `${metric}:${STATE.selectedRegion}:${days}`;
    if (STATE.trendCache[key]) return STATE.trendCache[key];
    try {
      const url = `/api/trend/${metric}?region=${encodeURIComponent(STATE.selectedRegion)}&days=${days}`;
      const r = await fetch(url);
      if (!r.ok) return null;
      const body = await r.json();
      STATE.trendCache[key] = body.series || [];
      return STATE.trendCache[key];
    } catch (e) { return null; }
  }

  // ----- render: shell -----

  function renderAll() {
    const d = STATE.data;

    $('#updatedLabel').innerHTML = `<span class="dot"></span><span>Live · ${new Date(d.generated_at).toLocaleTimeString([], {
      hour: '2-digit', minute: '2-digit',
    })}</span>`;

    const c = d.counts || {};
    $('#recordCounts').textContent = `${fmtNum(c.leases)} leases · ${fmtNum(c.work_orders)} work orders · ${fmtNum(c.applications)} applications`;

    renderOccupancyTab();
    renderDelinquencyTab();
    renderMaintenanceTab();
    renderApplicationsTab();
  }

  // Shared region chip strip for Rent Vine-driven tabs (Occupancy, Delinquency,
  // Maintenance). Click selects the region globally and re-renders all tabs.
  function rentVineRegionStrip() {
    const inner = el('div', { class: 'region-strip-inner' },
      el('span', { class: 'region-strip-label' }, 'Region:'),
    );
    const opts = [{ id: 'portfolio', label: 'All Regions' }, ...CONFIG.regions];
    opts.forEach(r => {
      const isActive = STATE.selectedRegion === r.id;
      inner.appendChild(el('button', {
        class: 'chip' + (isActive ? ' active' : ''),
        type: 'button',
        'aria-pressed': isActive ? 'true' : 'false',
        onclick: () => {
          if (STATE.selectedRegion === r.id) return;
          STATE.selectedRegion = r.id;
          renderAll();
        },
      }, r.label));
    });
    return el('div', { class: 'panel region-strip', role: 'group', 'aria-label': 'Region filter' }, inner);
  }

  // ===============================================================
  // Tab 1: OCCUPANCY
  // ===============================================================

  function renderOccupancyTab() {
    const view = $('#view-occupancy');
    view.innerHTML = '';
    view.appendChild(rentVineRegionStrip());
    const b = currentBucket();
    const deltas = STATE.data.deltas || {};
    const target = (CONFIG.targets && CONFIG.targets.occupancy_pct) || 95;
    const totalUnits = (b.occupied_units || 0) + (b.vacant_units || 0) + (b.pending_move_in_units || 0);

    // --- Hero stats row ---
    const occTarget = (CONFIG.targets && CONFIG.targets.occupancy_pct) || 95;
    const vacancyRate = totalUnits ? (b.vacant_units / totalUnits) * 100 : 0;
    const netFlow = (b.move_ins_this_month || 0) - (b.move_outs_this_month || 0);
    const recentMoveIns = (b.move_in_list || []).slice(0, 3).map(m => [m.tenant || '—', fmtDate(m.date)]);

    const hero = el('div', { class: 'hero-stats' });
    hero.appendChild(heroStat({
      accent: stoplight(b.occupancy_pct, { good: occTarget, warn: occTarget - 5, direction: 'up' }),
      label: 'Occupancy Rate',
      value: fmtPct(b.occupancy_pct),
      unit: '%',
      foot: `${fmtNum(b.occupied_units)} of ${fmtNum(totalUnits)} units`,
      chip: deltaChip(deltas.occupancy_pct, v => (v >= 0 ? '+' : '') + v.toFixed(1) + ' pts'),
      tooltip: [
        ['Occupied doors', fmtNum(b.occupied_units)],
        ['Vacant doors', fmtNum(b.vacant_units)],
        ['Pending move-in', fmtNum(b.pending_move_in_units)],
        ['Total doors', fmtNum(totalUnits)],
        ['Target', fmtPct(occTarget) + '%'],
      ],
      onClick: () => openOccupancyOverviewModal(),
    }));
    hero.appendChild(heroStat({
      accent: stoplight(vacancyRate, { good: 100 - occTarget, warn: 100 - (occTarget - 5), direction: 'down' }),
      label: 'Vacant Units',
      value: fmtNum(b.vacant_units),
      foot: b.avg_days_vacant ? `Avg ${b.avg_days_vacant} days` : 'No vacancies',
      chip: deltaChip(-(deltas.occupancy_pct || 0), _ => (b.vacant_units > 0 ? '→ list' : '—')),
      tooltip: [
        ['Vacant doors', fmtNum(b.vacant_units)],
        ['Occupied doors', fmtNum(b.occupied_units)],
        ['Avg days vacant', String(b.avg_days_vacant || 0)],
        ['Vacancy rate', fmtPct(vacancyRate) + '%'],
      ],
      onClick: () => openVacantListModal(),
    }));
    hero.appendChild(heroStat({
      accent: stoplight(netFlow, { good: 0, warn: -3, direction: 'up' }),
      label: 'Move-ins · MTD',
      value: fmtNum(b.move_ins_this_month),
      foot: `${fmtNum(b.move_outs_this_month)} move-outs`,
      chip: el('span', { class: 'trend-chip ' + (netFlow >= 0 ? 'up' : 'down') }, `Net ${netFlow >= 0 ? '+' : ''}${netFlow}`),
      tooltip: [
        ['Move-ins this month', fmtNum(b.move_ins_this_month)],
        ['Move-outs this month', fmtNum(b.move_outs_this_month)],
        ['Net flow', (netFlow >= 0 ? '+' : '') + netFlow],
        ['Notices given', fmtNum(b.notices_given)],
        ...(recentMoveIns.length ? [['— Recent move-ins —', '']] : []),
        ...recentMoveIns,
      ],
      onClick: () => openTenantFlowModal(),
    }));
    hero.appendChild(heroStat({
      accent: 'blue',
      label: 'Avg Rent',
      value: '$' + fmtCurrency(b.avg_rent),
      foot: `Across ${fmtNum(b.active_leases)} leases`,
      chip: el('span', { class: 'trend-chip flat' }, '—'),
      tooltip: [
        ['Avg rent / unit', '$' + fmtCurrency(b.avg_rent)],
        ['Active leases', fmtNum(b.active_leases)],
        ['Estimated rent charged', '$' + fmtCurrency(b.total_rent_charged)],
        ['Fixed-term leases', fmtNum(b.fixed_term)],
        ['Month-to-month', fmtNum(b.month_to_month)],
      ],
      onClick: () => openRentBreakdownModal(),
    }));

    // --- Lease mix: MTM vs Fixed-Term ---
    const totalActive = (b.active_leases || 0);
    const mtmPct = totalActive ? ((b.month_to_month || 0) / totalActive) * 100 : 0;
    hero.appendChild(heroStat({
      // High MTM % is a soft yellow flag — these tenants can leave on 30 days' notice.
      accent: stoplight(mtmPct, { good: 15, warn: 30, direction: 'down' }),
      label: 'Month-to-Month',
      value: fmtNum(b.month_to_month),
      foot: `${fmtPct(mtmPct)}% of active · ${fmtNum(b.fixed_term)} fixed-term`,
      chip: el('span', { class: 'trend-chip flat' }, fmtPct(mtmPct) + '%'),
      tooltip: [
        ['Month-to-month leases', fmtNum(b.month_to_month)],
        ['Fixed-term leases', fmtNum(b.fixed_term)],
        ['Total active', fmtNum(totalActive)],
        ['MTM share', fmtPct(mtmPct) + '%'],
        ['— Source —', ''],
        ['Rentvine status', '"Active - Month to Month"'],
      ],
      onClick: () => openLeaseMixModal(),
    }));

    // --- Renewals due (forward-looking) ---
    hero.appendChild(heroStat({
      accent: stoplight(b.renewals_due_30 || 0, { good: 5, warn: 15, direction: 'down' }),
      label: 'Renewals Due · 30d',
      value: fmtNum(b.renewals_due_30),
      foot: `${fmtNum(b.renewals_due_60 || 0)} in next 60d · ${fmtNum(b.renewals_due_90 || 0)} in next 90d`,
      chip: el('span', {
        class: 'trend-chip ' + ((b.renewals_due_30 || 0) > 10 ? 'down' : 'flat'),
      }, (b.renewals_due_30 || 0) > 10 ? 'Action needed' : '—'),
      tooltip: [
        ['Due in next 30 days', fmtNum(b.renewals_due_30)],
        ['Due in next 60 days', fmtNum(b.renewals_due_60)],
        ['Due in next 90 days', fmtNum(b.renewals_due_90)],
        ['— Source —', ''],
        ['Fixed-term endDate', 'within window'],
      ],
      onClick: () => openRenewalsDueModal(),
    }));

    view.appendChild(hero);

    // --- Main grid: trend chart + status donut ---
    const mainGrid = el('div', { class: 'main-grid' });

    // Trend chart panel
    mainGrid.appendChild(buildTrendPanel({
      metric: 'occupancy_pct', label: 'Occupancy %', format: '%', isPercent: true,
      title: 'Occupancy Trend',
      sub: `Daily snapshots · ${regionLabel(STATE.selectedRegion)}`,
      openModalOnClick: true,
    }));

    // Status donut panel
    const donutPanel = el('div', { class: 'panel' });
    donutPanel.appendChild(el('div', { class: 'panel-header' },
      el('div', {},
        el('div', { class: 'panel-title' }, 'Status Breakdown'),
        el('div', { class: 'panel-sub' }, 'Current snapshot'),
      ),
    ));
    donutPanel.appendChild(buildStatusDonut(b, totalUnits));
    mainGrid.appendChild(donutPanel);

    view.appendChild(mainGrid);

    // --- Secondary row: by region, vacancy aging, tenant flow ---
    const secondary = el('div', { class: 'secondary-grid' });
    secondary.appendChild(buildByRegionPanel('occupancy_pct', '%'));
    secondary.appendChild(buildVacancyAgingPanel(b));
    secondary.appendChild(buildTenantFlowPanel(b));
    view.appendChild(secondary);
  }

  // ===============================================================
  // Tab 2: DELINQUENCY
  // ===============================================================

  function renderDelinquencyTab() {
    const view = $('#view-delinquency');
    view.innerHTML = '';
    view.appendChild(rentVineRegionStrip());
    const b = currentBucket();
    const deltas = STATE.data.deltas || {};

    // Real-time notice banner
    view.appendChild(el('div', { class: 'info-banner' },
      el('div', { class: 'info-banner-icon' }, 'i'),
      el('div', { class: 'info-banner-text' },
        el('strong', {}, 'Delinquency is live, not month-over-month. '),
        'It can\u2019t be filtered by the date dropdown above. The trend chart fills in as the dashboard syncs each day.',
      ),
    ));

    const collectionTarget = CONFIG.targets.collection_pct || 98;
    const totalCharged = b.total_rent_charged || 0;
    // Express total delinquent as % of charged so thresholds scale with portfolio size
    const delinqPctOfCharged = totalCharged ? ((b.total_delinquent || 0) / totalCharged) * 100 : 0;
    const topDelinquents = (b.delinquent_list || []).slice(0, 3).map(t => [t.tenant || '—', '$' + fmtCurrency(t.past_due)]);

    const hero = el('div', { class: 'hero-stats' });
    hero.appendChild(heroStat({
      accent: stoplight(delinqPctOfCharged, { good: 2, warn: 5, direction: 'down' }),
      label: 'Total Delinquent',
      value: fmtCurrencyShort(b.total_delinquent),
      foot: `${fmtNum(b.delinquent_tenants)} tenants`,
      chip: deltaChip(deltas.total_delinquent, v => (v >= 0 ? '+' : '-') + fmtCurrencyShort(Math.abs(v)), 'down'),
      tooltip: [
        ['Past due total', '$' + fmtCurrency(b.total_delinquent)],
        ['Past due 0–30d', '$' + fmtCurrency(b.past_due_0_30)],
        ['Past due 30+d', '$' + fmtCurrency(b.past_due_30_plus)],
        ['Tenants past due', fmtNum(b.delinquent_tenants)],
        ['% of rent charged', fmtPct(delinqPctOfCharged) + '%'],
        ...(topDelinquents.length ? [['— Top balances —', '']] : []),
        ...topDelinquents,
      ],
      onClick: () => openDelinquentListModal(),
    }));
    hero.appendChild(heroStat({
      accent: stoplight(b.collection_pct, { good: collectionTarget, warn: collectionTarget - 3, direction: 'up' }),
      label: 'Collection %',
      value: fmtPct(b.collection_pct),
      unit: '%',
      foot: `Target ≥ ${collectionTarget}%`,
      chip: el('span', {
        class: 'trend-chip ' + (b.collection_pct >= collectionTarget ? 'up' : 'down'),
      }, b.collection_pct >= collectionTarget ? 'On target' : 'Below target'),
      tooltip: [
        ['Collection rate', fmtPct(b.collection_pct) + '%'],
        ['Target', collectionTarget + '%'],
        ['Estimated charged', '$' + fmtCurrency(totalCharged)],
        ['Outstanding', '$' + fmtCurrency(b.total_delinquent)],
      ],
      onClick: () => openCollectionBreakdownModal(),
    }));
    hero.appendChild(heroStat({
      accent: stoplight(b.past_due_0_30, { good: 2000, warn: 10000, direction: 'down' }),
      label: 'Past Due · 0–30d',
      value: fmtCurrencyShort(b.past_due_0_30),
      foot: 'Recent delinquencies',
      chip: el('span', { class: 'trend-chip flat' }, '—'),
      tooltip: [
        ['Past due 0–30d', '$' + fmtCurrency(b.past_due_0_30)],
        ['Share of total', totalCharged ? fmtPct((b.past_due_0_30 / Math.max(b.total_delinquent || 1, 1)) * 100) + '%' : '—'],
        ['Total tenants past due', fmtNum(b.delinquent_tenants)],
      ],
      onClick: () => openDelinquencyAgingModal('0-30'),
    }));
    hero.appendChild(heroStat({
      accent: stoplight(b.past_due_30_plus, { good: 0, warn: 5000, direction: 'down' }),
      label: 'Past Due · 30+d',
      value: fmtCurrencyShort(b.past_due_30_plus),
      foot: 'Aged over 30 days',
      chip: el('span', {
        class: 'trend-chip ' + ((b.past_due_30_plus || 0) > 0 ? 'down' : 'up'),
      }, (b.past_due_30_plus || 0) > 0 ? 'Attention' : 'Clear'),
      tooltip: [
        ['Past due 30+d', '$' + fmtCurrency(b.past_due_30_plus)],
        ['Share of total', (b.total_delinquent || 0) ? fmtPct((b.past_due_30_plus / b.total_delinquent) * 100) + '%' : '—'],
      ],
      onClick: () => openDelinquencyAgingModal('30+'),
    }));

    // --- Active evictions ---
    // Drawn straight from Rent Vine sub-status "Active - Evicting" (id 5).
    const evCount = b.active_evictions || 0;
    const evTotal = (b.eviction_list || []).reduce((s, e) => s + (e.past_due || 0), 0);
    hero.appendChild(heroStat({
      accent: stoplight(evCount, { good: 0, warn: 3, direction: 'down' }),
      label: 'Active Evictions',
      value: fmtNum(evCount),
      foot: evCount ? `${fmtCurrencyShort(evTotal)} past due tied up` : 'No active filings',
      chip: el('span', {
        class: 'trend-chip ' + (evCount > 0 ? 'down' : 'up'),
      }, evCount > 0 ? 'In progress' : 'Clear'),
      tooltip: [
        ['Active evictions', fmtNum(evCount)],
        ['Past due on these leases', '$' + fmtCurrency(evTotal)],
        ['— Source —', ''],
        ['Rentvine status', '"Active - Evicting"'],
      ],
      onClick: () => openEvictionsModal(),
    }));
    view.appendChild(hero);

    // Main grid: trend + top delinquents list
    const mainGrid = el('div', { class: 'main-grid' });

    mainGrid.appendChild(buildTrendPanel({
      metric: 'total_delinquent', label: 'Total Delinquent', format: '$', isPercent: false,
      title: 'Delinquency Trend',
      sub: `Daily totals · ${regionLabel(STATE.selectedRegion)}`,
      openModalOnClick: true,
    }));

    // Top 5 delinquent tenants
    const topPanel = el('div', { class: 'panel panel-interactive' });
    topPanel.appendChild(el('div', { class: 'panel-header' },
      el('div', {},
        el('div', { class: 'panel-title' }, 'Top Delinquent'),
        el('div', { class: 'panel-sub' }, 'Highest balances'),
      ),
    ));
    const list = el('div', { class: 'region-summary' });
    const topFive = (b.delinquent_list || []).slice(0, 5);
    if (topFive.length === 0) {
      list.appendChild(el('div', { class: 'empty-state' }, 'No delinquent tenants'));
    } else {
      topFive.forEach(t => {
        list.appendChild(el('div', { class: 'region-row', onclick: () => openDelinquentListModal() },
          el('div', { class: 'region-name' },
            t.tenant,
            el('small', {}, `${t.unit} · ${t.city}`),
          ),
          el('div', { class: 'region-metric' },
            el('div', { class: 'region-num' }, '$' + fmtCurrency(t.past_due)),
          ),
        ));
      });
    }
    topPanel.appendChild(list);
    mainGrid.appendChild(topPanel);

    view.appendChild(mainGrid);

    // Secondary: by region, aging bars
    const secondary = el('div', { class: 'secondary-grid' });
    secondary.appendChild(buildByRegionPanel('total_delinquent', '$'));
    secondary.appendChild(buildDelinquencyAgingPanel(b));
    secondary.appendChild(buildCollectionByRegionPanel());
    view.appendChild(secondary);
  }

  // ===============================================================
  // Tab 3: MAINTENANCE
  // ===============================================================

  function renderMaintenanceTab() {
    const view = $('#view-maintenance');
    view.innerHTML = '';
    view.appendChild(rentVineRegionStrip());

    // Disclosure: Rentvine's work-order export does not include a creation-date
    // field, so the date dropdown above cannot filter work orders by time window.
    // Counts here reflect the current open/pending/closed inventory, not a
    // rolling period. Use the trend chart to track changes over time.
    view.appendChild(el('div', { class: 'info-banner' },
      el('div', { class: 'info-banner-icon' }, 'i'),
      el('div', { class: 'info-banner-text' },
        el('strong', {}, 'Work order counts are not affected by the date filter. '),
        'Rentvine\u2019s work-order data doesn\u2019t include a creation date, so totals shown are a snapshot of the current open/pending/closed inventory. The trend chart below tracks changes over time.',
      ),
    ));

    const b = currentBucket();
    const deltas = STATE.data.deltas || {};
    const openTotal = (b.wo_open || 0) + (b.wo_pending || 0) + (b.wo_on_hold || 0);

    const woTarget = CONFIG.targets.wo_completion_pct || 70;

    const hero = el('div', { class: 'hero-stats' });
    hero.appendChild(heroStat({
      accent: stoplight(openTotal, { good: 10, warn: 25, direction: 'down' }),
      label: 'Open Work Orders',
      value: fmtNum(openTotal),
      foot: `${fmtNum(b.wo_high_priority)} high priority`,
      chip: deltaChip(deltas.wo_open, v => (v >= 0 ? '+' : '') + v, 'down'),
      tooltip: [
        ['Open', fmtNum(b.wo_open)],
        ['Pending', fmtNum(b.wo_pending)],
        ['On hold', fmtNum(b.wo_on_hold)],
        ['Total open', fmtNum(openTotal)],
        ['High priority', fmtNum(b.wo_high_priority)],
      ],
      onClick: () => openWorkOrderListModal('open'),
    }));
    hero.appendChild(heroStat({
      accent: stoplight(b.wo_completion_pct, { good: woTarget, warn: woTarget - 15, direction: 'up' }),
      label: 'Completion %',
      value: fmtPct(b.wo_completion_pct),
      unit: '%',
      foot: `${fmtNum(b.wo_closed)} closed / ${fmtNum(b.wo_total_this_period)} total`,
      chip: el('span', {
        class: 'trend-chip ' + (b.wo_completion_pct >= woTarget ? 'up' : 'down'),
      }, b.wo_completion_pct >= woTarget ? 'On target' : 'Below target'),
      tooltip: [
        ['Completion rate', fmtPct(b.wo_completion_pct) + '%'],
        ['Target', woTarget + '%'],
        ['Closed (period)', fmtNum(b.wo_closed)],
        ['Total (period)', fmtNum(b.wo_total_this_period)],
        ['Avg days to close', String(b.wo_avg_days_to_close || 0)],
      ],
      onClick: () => openWorkOrderListModal('all'),
    }));
    hero.appendChild(heroStat({
      accent: 'blue',
      label: 'Total Spend',
      value: fmtCurrencyShort(b.wo_total_spend),
      foot: `Avg $${fmtCurrency(b.wo_avg_cost)}/WO`,
      chip: el('span', { class: 'trend-chip flat' }, `${STATE.daysBack}d`),
      tooltip: [
        ['Total spend', '$' + fmtCurrency(b.wo_total_spend)],
        ['Avg cost / WO', '$' + fmtCurrency(b.wo_avg_cost)],
        ['Total WOs (period)', fmtNum(b.wo_total_this_period)],
        ['Window', `${STATE.daysBack} days`],
      ],
      onClick: () => openWorkOrderListModal('all'),
    }));
    hero.appendChild(heroStat({
      accent: stoplight(b.wo_high_priority, { good: 0, warn: 3, direction: 'down' }),
      label: 'High Priority',
      value: fmtNum(b.wo_high_priority),
      foot: 'Needs attention',
      chip: el('span', {
        class: 'trend-chip ' + ((b.wo_high_priority || 0) > 0 ? 'down' : 'flat'),
      }, (b.wo_high_priority || 0) > 0 ? 'Urgent' : 'Clear'),
      tooltip: [
        ['High priority', fmtNum(b.wo_high_priority)],
        ['Medium priority', fmtNum(b.wo_medium_priority)],
        ['Low priority', fmtNum(b.wo_low_priority)],
        ['Total open', fmtNum(openTotal)],
      ],
      onClick: () => openWorkOrderListModal('high'),
    }));
    view.appendChild(hero);

    // Main grid: trend + status donut
    const mainGrid = el('div', { class: 'main-grid' });

    mainGrid.appendChild(buildTrendPanel({
      metric: 'wo_open', label: 'Open Work Orders', format: '', isPercent: false,
      title: 'Open Work Orders Trend',
      sub: `Daily snapshots · ${regionLabel(STATE.selectedRegion)}`,
      openModalOnClick: true,
    }));

    // Status donut for WOs
    const donutPanel = el('div', { class: 'panel' });
    donutPanel.appendChild(el('div', { class: 'panel-header' },
      el('div', {},
        el('div', { class: 'panel-title' }, 'WO Status'),
        el('div', { class: 'panel-sub' }, `${b.wo_total_this_period || 0} work orders · current inventory`),
      ),
    ));
    donutPanel.appendChild(buildWoDonut(b));
    mainGrid.appendChild(donutPanel);

    view.appendChild(mainGrid);

    // Secondary row
    const secondary = el('div', { class: 'secondary-grid' });
    secondary.appendChild(buildByRegionPanel('wo_total_this_period', '', 'Total WOs'));
    secondary.appendChild(buildPriorityBreakdownPanel(b));
    secondary.appendChild(buildRecentWOsPanel(b));
    view.appendChild(secondary);
  }

  // ===============================================================
  // Tab 4: APPLICATIONS
  // ===============================================================

  // ===============================================================
  // Applications tab — Aptly Core data
  //
  // This tab is fully self-contained: it pulls from /api/applications
  // (a server-cached dump of all Aptly cards) and computes every metric
  // client-side. It does NOT use STATE.data, the global region selector,
  // or the global range selector — those control the other three tabs.
  // ===============================================================

  // Status uuid → human label & funnel placement
  const APTLY_STATUS = {
    'app-incomplete':       { label: 'Incomplete',         stage: 'incomplete' },
    'app-some-incomplete':  { label: 'Some Incomplete',    stage: 'incomplete' },
    'pending-screening':    { label: 'Pending Screening',  stage: 'screening'  },
    'pending-decision':     { label: 'Pending Decision',   stage: 'screening'  },
    'application-approved': { label: 'Approved',           stage: 'approved'   },
    'application-denied':   { label: 'Denied',             stage: 'denied'     },
    'application-cancelled':{ label: 'Cancelled',          stage: 'cancelled'  },
    'application-closed':   { label: 'Closed',             stage: 'closed'     },
  };

  function aptlyStatusLabel(card) {
    const uuid = card?.appStatus?.uuid;
    if (!uuid) return 'Unknown';
    return APTLY_STATUS[uuid]?.label || (card.appStatus.status || uuid);
  }

  function aptlyStatusPill(card) {
    const uuid = card?.appStatus?.uuid;
    const label = aptlyStatusLabel(card);
    const stage = APTLY_STATUS[uuid]?.stage || '';
    let cls = 'pill';
    if (stage === 'approved') cls = 'pill ok';
    else if (stage === 'denied' || stage === 'cancelled') cls = 'pill bad';
    else if (stage === 'screening') cls = 'pill warn';
    return el('span', { class: cls }, label);
  }

  // Region grouping. Strip "RZ: " prefix for display, normalize a known typo,
  // map null/empty to "Unassigned".
  function aptlyRegion(card) {
    const raw = (card?.xb9H3fqHdwPZrSght || '').trim();
    if (!raw) return 'Unassigned';
    // Known typo in source data
    if (raw === 'RZ: Somoma') return 'RZ: Sonoma';
    return raw;
  }
  function aptlyRegionLabel(region) {
    if (region === 'Unassigned') return 'Unassigned';
    return region.replace(/^RZ:\s*/, '');
  }

  // A card represents a "lease conversion" when approved AND has a startDate
  // and rent populated (i.e. an actual lease offer/move-in was scheduled).
  function aptlyConverted(card) {
    if (!card.appStatusIsApproved) return false;
    const hasStart = !!card.startDate;
    const hasRent = !!(card.rent && (card.rent.amount || card.rent.amount === 0));
    return hasStart && hasRent;
  }

  function aptlyApplicantName(card) {
    const a = (card.appPrimaryApplicant || [])[0];
    return (a && a.name) || '—';
  }
  function aptlyLocationName(card) {
    const l = (card.appLocation || [])[0];
    return (l && l.name) || '—';
  }

  // _aptlyVersion ensures only the most recent in-flight request can mutate
  // STATE.aptly. If a force-refresh fires while a prewarm is still pending,
  // the prewarm's response will be ignored when it eventually returns.
  STATE.aptly._version = 0;

  async function loadApplicationsData(force = false) {
    // Coalesce duplicate non-force calls (e.g. tab click while prewarm runs).
    // A force=true call always wins — it bumps the version and starts fresh.
    if (STATE.aptly.loading && !force) return;

    const myVersion = ++STATE.aptly._version;
    STATE.aptly.loading = true;
    STATE.aptly.error = null;
    if (STATE.activeTab === 'applications') renderApplicationsTab();

    try {
      const url = force ? `/api/applications?refresh=1` : `/api/applications`;
      const res = await fetch(url);
      if (myVersion !== STATE.aptly._version) return; // superseded
      if (!res.ok) {
        const body = await res.text();
        throw new Error(`HTTP ${res.status}: ${body.slice(0, 200)}`);
      }
      const payload = await res.json();
      if (myVersion !== STATE.aptly._version) return; // superseded
      STATE.aptly.cards = payload.cards || [];
      STATE.aptly.generatedAt = payload.generated_at || null;
    } catch (e) {
      if (myVersion !== STATE.aptly._version) return; // superseded
      console.error('Failed to load Aptly applications', e);
      STATE.aptly.error = e.message || String(e);
    } finally {
      // Only the winning request flips loading off and re-renders.
      if (myVersion === STATE.aptly._version) {
        STATE.aptly.loading = false;
        if (STATE.activeTab === 'applications') renderApplicationsTab();
      }
    }
  }

  function aptlyFilteredCards() {
    const all = STATE.aptly.cards || [];
    const region = STATE.aptly.selectedRegion;
    if (!region || region === 'all') return all;
    return all.filter(c => aptlyRegion(c) === region);
  }

  function aptlyComputeMetrics(cards) {
    const now = Date.now();
    // Use the same window the main date dropdown controls so switching
    // "Last 7 / 14 / 30 / 60 days" updates the Applications tab metrics too.
    const msN    = STATE.daysBack * 86400000;        // selected window
    const msPrev = STATE.daysBack * 2 * 86400000;   // same-length prior window

    let apps30 = 0, apps30Prev = 0;
    let approved30 = 0;
    let inScreening = 0;
    let converted = 0, convertedAll = 0;
    let approvedAll = 0;
    let decidedAll = 0;
    const funnel = { applied: 0, screening: 0, approved: 0, converted: 0 };
    const byRegion = new Map(); // region → {total, approved, decided}
    const recent = [];

    for (const c of cards) {
      const created = c.appCreated ? Date.parse(c.appCreated) : NaN;
      const inLastN = !isNaN(created) && (now - created) <= msN;
      const inPrevN = !isNaN(created) && (now - created) > msN && (now - created) <= msPrev;
      const uuid = c.appStatus?.uuid;
      const isApproved = !!c.appStatusIsApproved;
      const isCancelled = !!c.appCancelled;
      const isIncomplete = uuid === 'app-incomplete' || uuid === 'app-some-incomplete';
      const isPendingScreening = uuid === 'pending-screening';
      const isDecided = !isCancelled && !isIncomplete && !isPendingScreening && uuid !== 'pending-decision';

      // Funnel (all cards, full dataset under filter)
      funnel.applied += 1;
      if (isPendingScreening || uuid === 'pending-decision') funnel.screening += 1;
      if (isApproved) funnel.approved += 1;
      if (aptlyConverted(c)) funnel.converted += 1;

      // Selected-window counts
      if (inLastN) {
        apps30 += 1;
        if (isApproved) approved30 += 1;
      }
      if (inPrevN) apps30Prev += 1;

      // Pipeline counts (current state, not windowed). "In screening" includes
      // both pending-screening and pending-decision stages — same definition
      // the funnel and the drill-down modal use, so they always agree.
      const isInScreeningStage = isPendingScreening || uuid === 'pending-decision';
      if (isInScreeningStage && !c.archived) inScreening += 1;

      if (aptlyConverted(c)) convertedAll += 1;
      if (isApproved && !isCancelled) approvedAll += 1;
      if (isDecided) decidedAll += 1;

      // By region aggregation
      const region = aptlyRegion(c);
      if (!byRegion.has(region)) byRegion.set(region, { total: 0, approved: 0, decided: 0 });
      const r = byRegion.get(region);
      r.total += 1;
      if (isApproved && !isCancelled) r.approved += 1;
      if (isDecided) r.decided += 1;

      recent.push({ card: c, ts: created || 0 });
    }

    // Approval %: approved / decided (excluding incomplete, pending-screening, cancelled)
    const approvalPct = decidedAll > 0 ? (approvedAll / decidedAll) * 100 : 0;
    // Conversion %: converted / approved (lifetime)
    const conversionPct = approvedAll > 0 ? (convertedAll / approvedAll) * 100 : 0;
    // Trend vs prior 30d
    const apps30Delta = apps30 - apps30Prev;

    // Sort recent (newest first)
    recent.sort((a, b) => b.ts - a.ts);

    // Region rows
    const regionRows = Array.from(byRegion.entries())
      .map(([name, v]) => ({
        region: name,
        label: aptlyRegionLabel(name),
        total: v.total,
        approved: v.approved,
        decided: v.decided,
        approvalPct: v.decided > 0 ? (v.approved / v.decided) * 100 : 0,
      }))
      .sort((a, b) => b.total - a.total);

    return {
      apps30, apps30Prev, apps30Delta, approved30,
      inScreening, converted: convertedAll, approvedAll, decidedAll,
      approvalPct, conversionPct,
      funnel, regionRows, recent,
    };
  }

  // Build a 30/90-day daily count series from cards (for the trend chart).
  function aptlyTrendSeries(cards, days) {
    const now = new Date();
    const buckets = new Map(); // YYYY-MM-DD → count
    for (let i = 0; i < days; i++) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      buckets.set(d.toISOString().slice(0, 10), 0);
    }
    for (const c of cards) {
      if (!c.appCreated) continue;
      const key = c.appCreated.slice(0, 10);
      if (buckets.has(key)) buckets.set(key, buckets.get(key) + 1);
    }
    return Array.from(buckets.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([date, value]) => ({ date, value }));
  }

  // Region chip strip for the Applications tab. Aptly regions are independent
  // of Rent Vine regions (different ID space), so this uses its own state slice
  // (STATE.aptly.selectedRegion). Renders even when cards aren't loaded yet so
  // the strip is visible during loading/error states for visual consistency.
  function aptlyRegionStrip() {
    const inner = el('div', { class: 'region-strip-inner' },
      el('span', { class: 'region-strip-label' }, 'Region:'),
    );
    const cards = STATE.aptly.cards || [];
    const allRegions = ['all', ...Array.from(new Set(cards.map(aptlyRegion))).sort()];
    const noData = cards.length === 0;
    allRegions.forEach(r => {
      const isActive = STATE.aptly.selectedRegion === r;
      // Build attrs piecewise — `disabled` is a boolean HTML attribute, so
      // assigning any value (even "false") disables the button. Only include
      // the key when we want it disabled.
      const attrs = {
        class: 'chip' + (isActive ? ' active' : ''),
        type: 'button',
        'aria-pressed': isActive ? 'true' : 'false',
        onclick: () => {
          if (STATE.aptly.selectedRegion === r) return;
          STATE.aptly.selectedRegion = r;
          renderApplicationsTab();
        },
      };
      if (noData) attrs.disabled = 'disabled';
      inner.appendChild(el('button', attrs,
        r === 'all' ? 'All Regions' : aptlyRegionLabel(r)));
    });
    return el('div', { class: 'panel region-strip', role: 'group', 'aria-label': 'Region filter' }, inner);
  }

  function renderApplicationsTab() {
    const view = $('#view-applications');
    view.innerHTML = '';
    view.appendChild(aptlyRegionStrip());

    // Loading / error / empty states
    if (STATE.aptly.loading && !STATE.aptly.cards) {
      view.appendChild(el('div', { class: 'panel', style: { padding: '48px', textAlign: 'center', color: '#71717a' } },
        el('div', { class: 'spinner', style: { margin: '0 auto 16px' } }),
        el('div', {}, 'Loading applications from Aptly Core…'),
      ));
      return;
    }
    if (STATE.aptly.error) {
      view.appendChild(el('div', { class: 'panel', style: { padding: '24px' } },
        el('div', { class: 'panel-title', style: { color: '#e11d48' } }, 'Could not load applications'),
        el('div', { class: 'panel-sub', style: { marginTop: '8px' } }, STATE.aptly.error),
        el('button', {
          class: 'chip', style: { marginTop: '16px' },
          onclick: () => loadApplicationsData(true),
        }, 'Retry'),
      ));
      return;
    }
    if (!STATE.aptly.cards) {
      // Not yet loaded — kick off
      loadApplicationsData(false);
      view.appendChild(el('div', { class: 'panel', style: { padding: '48px', textAlign: 'center', color: '#71717a' } },
        'Loading…'));
      return;
    }

    const filtered = aptlyFilteredCards();
    const m = aptlyComputeMetrics(filtered);
    const approvalTarget = 60;
    const conversionTarget = 50;
    const regionFilterSub = STATE.aptly.selectedRegion === 'all'
      ? `All regions · ${fmtNum(filtered.length)} apps`
      : `${aptlyRegionLabel(STATE.aptly.selectedRegion)} · ${fmtNum(filtered.length)} apps`;

    // ----- Hero KPIs -----
    const hero = el('div', { class: 'hero-stats' });

    const N = STATE.daysBack;
    const trendChip = m.apps30Delta === 0
      ? el('span', { class: 'trend-chip flat' }, `Flat vs prev ${N}d`)
      : el('span', {
          class: 'trend-chip ' + (m.apps30Delta > 0 ? 'up' : 'down'),
        }, (m.apps30Delta > 0 ? '+' : '') + m.apps30Delta + ` vs prev ${N}d`);

    hero.appendChild(heroStat({
      accent: 'blue',
      label: `Apps · ${N}d`,
      value: fmtNum(m.apps30),
      foot: `${fmtNum(m.approved30)} approved in window`,
      chip: trendChip,
      tooltip: [
        [`Last ${N} days`, fmtNum(m.apps30)],
        [`Prior ${N} days`, fmtNum(m.apps30Prev)],
        ['Approved (window)', fmtNum(m.approved30)],
        ['Region', STATE.aptly.selectedRegion === 'all' ? 'All' : aptlyRegionLabel(STATE.aptly.selectedRegion)],
        ['Source', 'Aptly Core'],
      ],
      onClick: () => openAptlyAppsModal('Nd'),
    }));

    hero.appendChild(heroStat({
      accent: stoplight(m.approvalPct, { good: approvalTarget, warn: approvalTarget - 15, direction: 'up' }),
      label: 'Approval %',
      value: fmtPct(m.approvalPct),
      unit: '%',
      foot: `${fmtNum(m.approvedAll)} of ${fmtNum(m.decidedAll)} decided`,
      chip: el('span', {
        class: 'trend-chip ' + (m.approvalPct >= approvalTarget ? 'up' : 'down'),
      }, m.approvalPct >= approvalTarget ? 'On target' : 'Below target'),
      tooltip: [
        ['Approval rate', fmtPct(m.approvalPct) + '%'],
        ['Target', approvalTarget + '%'],
        ['Approved', fmtNum(m.approvedAll)],
        ['Decided', fmtNum(m.decidedAll)],
        ['Excluded', 'Incomplete, pending screening, cancelled'],
      ],
      onClick: () => openAptlyAppsModal('approved'),
    }));

    hero.appendChild(heroStat({
      accent: 'blue',
      label: 'In Screening',
      value: fmtNum(m.inScreening),
      foot: 'Active, awaiting decision',
      chip: el('span', { class: 'trend-chip flat' }, 'In pipeline'),
      tooltip: [
        ['In screening (active)', fmtNum(m.inScreening)],
        ['Status', 'pending-screening + pending-decision, not archived'],
      ],
      onClick: () => openAptlyAppsModal('screening'),
    }));

    hero.appendChild(heroStat({
      accent: stoplight(m.conversionPct, { good: conversionTarget, warn: conversionTarget - 25, direction: 'up' }),
      label: 'Converted → Lease',
      value: fmtNum(m.converted),
      foot: `${fmtPct(m.conversionPct)}% of approved`,
      chip: el('span', { class: 'trend-chip up' }, 'Signed'),
      tooltip: [
        ['Converted to lease', fmtNum(m.converted)],
        ['Of approved', fmtNum(m.approvedAll)],
        ['Conversion rate', fmtPct(m.conversionPct) + '%'],
        ['Definition', 'Approved + has startDate + rent'],
      ],
      onClick: () => openAptlyAppsModal('converted'),
    }));

    view.appendChild(hero);

    // ----- Trend + Funnel -----
    const mainGrid = el('div', { class: 'main-grid' });
    mainGrid.appendChild(buildAptlyTrendPanel(filtered, regionFilterSub));
    mainGrid.appendChild(buildAptlyFunnelPanel(m));
    view.appendChild(mainGrid);

    // ----- Secondary: By Region · Approval by Region · Recent Apps -----
    const secondary = el('div', { class: 'secondary-grid' });
    secondary.appendChild(buildAptlyByRegionPanel(m));
    secondary.appendChild(buildAptlyApprovalByRegionPanel(m, approvalTarget));
    secondary.appendChild(buildAptlyRecentPanel(m));
    view.appendChild(secondary);

    // Cache freshness footer
    if (STATE.aptly.generatedAt) {
      view.appendChild(el('div', {
        style: { textAlign: 'right', color: '#a1a1aa', fontSize: '11px', marginTop: '12px' },
      }, `Aptly Core · ${fmtNum(STATE.aptly.cards.length)} cards · last fetched ${fmtDate(STATE.aptly.generatedAt)} ${new Date(STATE.aptly.generatedAt).toLocaleTimeString()}`));
    }
  }

  function buildAptlyTrendPanel(cards, sub) {
    const panel = el('div', { class: 'panel panel-interactive' });
    const days = STATE.aptly.trendDays;

    const chip30 = el('button', {
      class: 'chip' + (days === 30 ? ' active' : ''),
      onclick: (e) => { e.stopPropagation(); STATE.aptly.trendDays = 30; renderApplicationsTab(); },
    }, '30d');
    const chip90 = el('button', {
      class: 'chip' + (days === 90 ? ' active' : ''),
      onclick: (e) => { e.stopPropagation(); STATE.aptly.trendDays = 90; renderApplicationsTab(); },
    }, '90d');

    panel.appendChild(el('div', { class: 'panel-header' },
      el('div', {},
        el('div', { class: 'panel-title' }, 'Application Trend'),
        el('div', { class: 'panel-sub' }, `Daily new apps · ${sub}`),
      ),
      el('div', { class: 'chip-group' }, chip30, chip90),
    ));

    const series = aptlyTrendSeries(cards, days);
    const trendHost = el('div', { class: 'big-chart' });
    if (series.length < 2 || series.every(s => s.value === 0)) {
      trendHost.appendChild(trendEmpty());
    } else {
      trendHost.appendChild(buildTrendSvg(series, false, 'apps_aptly'));
    }
    panel.appendChild(trendHost);
    return panel;
  }

  function buildAptlyFunnelPanel(m) {
    const panel = el('div', { class: 'panel' });
    panel.appendChild(el('div', { class: 'panel-header' },
      el('div', {},
        el('div', { class: 'panel-title' }, 'Application Funnel'),
        el('div', { class: 'panel-sub' }, 'Stage breakdown · all time'),
      ),
    ));

    const f = m.funnel;
    const steps = [
      { label: 'Applied',     count: f.applied,   cls: '',  filter: 'all' },
      { label: 'In Screening',count: f.screening, cls: 'w', filter: 'screening' },
      { label: 'Approved',    count: f.approved,  cls: 'g', filter: 'approved' },
      { label: 'Converted',   count: f.converted, cls: 'g', filter: 'converted' },
    ];
    const max = steps[0].count || 1;

    const bars = el('div', { class: 'h-bars' });
    steps.forEach((s, i) => {
      const pct = (s.count / max) * 100;
      const conversionFromPrev = i > 0 && steps[i - 1].count > 0
        ? Math.round((s.count / steps[i - 1].count) * 100) + '%' : null;
      bars.appendChild(el('div', {
        class: 'h-bar',
        onclick: () => openAptlyAppsModal(s.filter),
      },
        el('div', { class: 'h-bar-head' },
          el('span', { class: 'h-bar-label' }, s.label),
          el('span', { class: 'h-bar-value' },
            fmtNum(s.count),
            conversionFromPrev ? el('small', {}, conversionFromPrev) : null,
          ),
        ),
        el('div', { class: 'h-bar-track' },
          el('div', { class: `h-bar-fill ${s.cls}`, style: `width:${pct}%` }),
        ),
      ));
    });
    panel.appendChild(bars);
    return panel;
  }

  function buildAptlyByRegionPanel(m) {
    const panel = el('div', { class: 'panel panel-sm' });
    panel.appendChild(el('div', { class: 'panel-header' },
      el('div', {},
        el('div', { class: 'panel-title' }, 'By Region'),
        el('div', { class: 'panel-sub' }, 'Total apps · click to filter'),
      ),
    ));
    const rows = el('div', { class: 'region-summary' });
    if (m.regionRows.length === 0) {
      rows.appendChild(el('div', { class: 'empty-state' }, 'No apps'));
    } else {
      const max = Math.max(...m.regionRows.map(r => r.total)) || 1;
      m.regionRows.forEach(r => {
        const pct = (r.total / max) * 100;
        rows.appendChild(el('div', {
          class: 'h-bar',
          onclick: () => { STATE.aptly.selectedRegion = r.region; renderApplicationsTab(); },
        },
          el('div', { class: 'h-bar-head' },
            el('span', { class: 'h-bar-label' }, r.label),
            el('span', { class: 'h-bar-value' }, fmtNum(r.total),
              el('small', {}, `${fmtNum(r.approved)} appr`)),
          ),
          el('div', { class: 'h-bar-track' },
            el('div', { class: 'h-bar-fill', style: `width:${pct}%` }),
          ),
        ));
      });
    }
    panel.appendChild(rows);
    return panel;
  }

  function buildAptlyApprovalByRegionPanel(m, target) {
    const panel = el('div', { class: 'panel panel-sm' });
    panel.appendChild(el('div', { class: 'panel-header' },
      el('div', {},
        el('div', { class: 'panel-title' }, 'Approval by Region'),
        el('div', { class: 'panel-sub' }, `Approved / decided · target ${target}%`),
      ),
    ));
    const bars = el('div', { class: 'h-bars' });
    if (m.regionRows.length === 0) {
      bars.appendChild(el('div', { class: 'empty-state' }, 'No apps'));
    } else {
      m.regionRows.forEach(r => {
        const cls = r.approvalPct >= target ? 'g' : (r.approvalPct >= target - 15 ? 'w' : 'r');
        bars.appendChild(el('div', {
          class: 'h-bar',
          onclick: () => { STATE.aptly.selectedRegion = r.region; renderApplicationsTab(); },
        },
          el('div', { class: 'h-bar-head' },
            el('span', { class: 'h-bar-label' }, r.label),
            el('span', { class: 'h-bar-value' }, fmtPct(r.approvalPct) + '%',
              el('small', {}, `${fmtNum(r.approved)}/${fmtNum(r.decided)}`)),
          ),
          el('div', { class: 'h-bar-track' },
            el('div', { class: `h-bar-fill ${cls}`, style: `width:${Math.min(100, r.approvalPct)}%` }),
          ),
        ));
      });
    }
    panel.appendChild(bars);
    return panel;
  }

  function buildAptlyRecentPanel(m) {
    const panel = el('div', { class: 'panel panel-sm' });
    panel.appendChild(el('div', { class: 'panel-header' },
      el('div', {},
        el('div', { class: 'panel-title' }, 'Recent Applications'),
        el('div', { class: 'panel-sub' }, 'Most recently submitted'),
      ),
    ));
    const list = el('div', { class: 'region-summary' });
    const items = m.recent.slice(0, 8);
    if (items.length === 0) {
      list.appendChild(el('div', { class: 'empty-state' }, 'No applications'));
    } else {
      items.forEach(({ card }) => {
        list.appendChild(el('div', {
          class: 'region-row',
          onclick: () => openAptlyAppsModal('all'),
        },
          el('div', { class: 'region-name' },
            aptlyApplicantName(card),
            el('small', {}, `${aptlyLocationName(card)} · ${aptlyRegionLabel(aptlyRegion(card))}`),
          ),
          el('div', { class: 'region-metric' }, aptlyStatusPill(card)),
        ));
      });
    }
    panel.appendChild(list);
    return panel;
  }

  // ===============================================================
  // Shared UI builders
  // ===============================================================

  // Stoplight accent: green ≥ good threshold, amber between, rose below warn.
  // `direction='up'` means higher is better (occupancy, collection); 'down'
  // means lower is better (delinquent dollars, vacant doors, high-priority WOs).
  function stoplight(value, { good, warn, direction = 'up' }) {
    if (value === null || value === undefined || isNaN(value)) return 'blue';
    if (direction === 'up') {
      if (value >= good) return 'emerald';
      if (value >= warn) return 'amber';
      return 'rose';
    }
    // direction === 'down' (lower is better)
    if (value <= good) return 'emerald';
    if (value <= warn) return 'amber';
    return 'rose';
  }

  function heroStat({ primary, accent, label, value, unit, foot, chip, onClick, tooltip }) {
    const accentColor = accent || (primary ? 'indigo' : 'blue');
    const card = el('div', {
      class: 'stat' + (tooltip ? ' has-tip' : ''),
      onclick: onClick || null,
      data: { accent: accentColor },
      ...(tooltip ? { tabindex: '0', role: 'group', 'aria-label': label + ': ' + value + (unit || '') } : {}),
    });
    card.appendChild(el('div', { class: 'stat-label' }, label, chip || null));
    const valueNode = el('div', { class: 'stat-value' }, value);
    if (unit) valueNode.appendChild(el('span', { class: 'unit' }, unit));
    card.appendChild(valueNode);
    if (foot) card.appendChild(el('div', { class: 'stat-foot' },
      el('span', {}, foot),
    ));
    // Decorative sparkline — wrapped so it's clipped to the card even when the
    // card has overflow:visible (needed for tooltip tiles).
    const spark = svgEl('svg', { class: 'stat-sparkline', viewBox: '0 0 300 50', preserveAspectRatio: 'none' });
    const path = svgEl('path', {
      d: 'M 0 30 L 30 28 L 60 32 L 90 25 L 120 28 L 150 20 L 180 22 L 210 18 L 240 15 L 270 12 L 300 10 L 300 50 L 0 50 Z',
      fill: 'currentColor',
    });
    spark.appendChild(path);
    const sparkWrap = el('div', { class: 'stat-sparkline-wrap' });
    sparkWrap.appendChild(spark);
    card.appendChild(sparkWrap);
    if (tooltip) {
      const tip = el('div', { class: 'tip' });
      tooltip.forEach(([k, v]) => {
        tip.appendChild(el('div', { class: 'tip-row' },
          el('span', {}, k),
          el('span', {}, v),
        ));
      });
      card.appendChild(tip);
    }
    return card;
  }

  function deltaChip(value, formatter, goodDirection = 'up') {
    if (value === undefined || value === null || value === 0) {
      return el('span', { class: 'trend-chip flat' }, formatter ? formatter(0) : '—');
    }
    const isUp = value > 0;
    const isGood = goodDirection === 'up' ? isUp : !isUp;
    const cls = isGood ? 'trend-chip up' : 'trend-chip down';
    const arrow = isUp ? '↑' : '↓';
    const label = formatter ? formatter(value) : value;
    return el('span', { class: cls }, `${arrow} ${label}`);
  }

  function trendEmpty() {
    return el('div', { class: 'chart-empty' },
      el('div', { class: 'chart-empty-icon' },
        (() => {
          const s = svgEl('svg', { width: '20', height: '20', viewBox: '0 0 24 24', fill: 'none', stroke: '#a1a1aa', 'stroke-width': '2' });
          s.appendChild(svgEl('path', { d: 'M3 3v18h18' }));
          s.appendChild(svgEl('path', { d: 'M7 14l4-4 3 3 5-5' }));
          return s;
        })()
      ),
      el('div', {}, 'Collecting daily snapshots'),
      el('div', { style: 'font-size:11px;' }, 'Chart populates after a few days'),
    );
  }

  // Build a panel containing a trend chart with functional 30d/90d range chips
  // and a hover tooltip. `extras` is used so the tooltip can show contextual
  // numbers (e.g. occupied vs vacant doors) when hovering the occupancy line.
  function buildTrendPanel({ metric, label, format, isPercent, title, sub, openModalOnClick }) {
    const panel = el('div', { class: 'panel panel-interactive' });
    const state = { days: 90 };

    const chip30 = el('button', { class: 'chip' }, '30d');
    const chip90 = el('button', { class: 'chip active' }, '90d');
    panel.appendChild(el('div', { class: 'panel-header' },
      el('div', {},
        el('div', { class: 'panel-title' }, title),
        el('div', { class: 'panel-sub' }, sub),
      ),
      el('div', { class: 'chip-group' }, chip30, chip90),
    ));

    const trendHost = el('div', { class: 'big-chart' });
    trendHost.appendChild(trendEmpty());
    panel.appendChild(trendHost);

    const refresh = async () => {
      chip30.classList.toggle('active', state.days === 30);
      chip90.classList.toggle('active', state.days === 90);
      const series = await fetchTrend(metric, state.days);
      trendHost.innerHTML = '';
      if (!series || series.length < 2) {
        trendHost.appendChild(trendEmpty());
        return;
      }
      trendHost.appendChild(buildTrendSvg(series, isPercent, metric));
    };

    chip30.addEventListener('click', (e) => { e.stopPropagation(); state.days = 30; refresh(); });
    chip90.addEventListener('click', (e) => { e.stopPropagation(); state.days = 90; refresh(); });

    if (openModalOnClick) {
      panel.addEventListener('click', () => openTrendModal(metric, label, format, state.days));
    }
    refresh();
    return panel;
  }

  function buildTrendSvg(series, isPercent, metric) {
    const W = 800, H = 280, P = { top: 28, right: 24, bottom: 32, left: 44 };
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' });
    svg.style.overflow = 'visible';

    const values = series.map(s => s.value);
    const dataMin = Math.min(...values);
    const dataMax = Math.max(...values);
    const span = dataMax - dataMin || 1;
    let min, max;
    if (isPercent) {
      // Always pad above/below so the line never touches the chart edge
      const pad = Math.max(span * 0.25, 2);
      min = Math.max(0, dataMin - pad);
      max = Math.min(100, dataMax + pad);
    } else {
      const pad = Math.max(span * 0.15, dataMax * 0.08);
      min = Math.max(0, dataMin - pad);
      max = dataMax + pad;
    }
    const range = max - min || 1;
    const x = i => P.left + (i / (series.length - 1)) * (W - P.left - P.right);
    const y = v => H - P.bottom - ((v - min) / range) * (H - P.top - P.bottom);

    // grid lines
    for (let i = 0; i <= 4; i++) {
      const yy = P.top + (i / 4) * (H - P.top - P.bottom);
      svg.appendChild(svgEl('line', { x1: P.left, x2: W - P.right, y1: yy, y2: yy, stroke: '#f4f4f5', 'stroke-width': 1 }));
      const label = min + range * (1 - i / 4);
      const text = svgEl('text', {
        x: P.left - 6, y: yy + 3,
        'text-anchor': 'end',
        'font-family': 'Geist Mono', 'font-size': 10, fill: '#a1a1aa',
      });
      text.textContent = isPercent ? label.toFixed(0) + '%' : formatAxisLabel(label, metric);
      svg.appendChild(text);
    }

    const accent = isPercent ? '#059669' : (metric === 'total_delinquent' ? '#e11d48' : '#2563eb');
    const gradId = 'trendGrad-' + metric;

    // gradient
    const defs = svgEl('defs');
    const grad = svgEl('linearGradient', { id: gradId, x1: 0, x2: 0, y1: 0, y2: 1 });
    grad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': accent, 'stop-opacity': 0.22 }));
    grad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': accent, 'stop-opacity': 0 }));
    defs.appendChild(grad);
    svg.appendChild(defs);

    // area path
    let linePath = `M ${x(0)} ${y(values[0])}`;
    for (let i = 1; i < values.length; i++) linePath += ` L ${x(i)} ${y(values[i])}`;
    const areaPath = linePath + ` L ${x(values.length - 1)} ${H - P.bottom} L ${x(0)} ${H - P.bottom} Z`;

    svg.appendChild(svgEl('path', { d: areaPath, fill: `url(#${gradId})` }));
    svg.appendChild(svgEl('path', { d: linePath, stroke: accent, 'stroke-width': 2.5, fill: 'none', 'stroke-linejoin': 'round' }));

    // last value highlight
    const lastX = x(values.length - 1), lastY = y(values[values.length - 1]);
    svg.appendChild(svgEl('circle', { cx: lastX, cy: lastY, r: 5, fill: '#fff', stroke: accent, 'stroke-width': 2.5 }));

    // first/last date labels
    const labelStart = svgEl('text', {
      x: P.left, y: H - 10,
      'font-family': 'Geist Mono', 'font-size': 10, fill: '#a1a1aa',
    });
    labelStart.textContent = series[0].date;
    svg.appendChild(labelStart);
    const labelEnd = svgEl('text', {
      x: W - P.right, y: H - 10, 'text-anchor': 'end',
      'font-family': 'Geist Mono', 'font-size': 10, fill: '#a1a1aa',
    });
    labelEnd.textContent = series[series.length - 1].date;
    svg.appendChild(labelEnd);

    // latest value chip
    const chipBg = svgEl('rect', {
      x: lastX - 60, y: lastY - 34, width: 54, height: 22, rx: 4, fill: accent,
    });
    const chipText = svgEl('text', {
      x: lastX - 33, y: lastY - 19, 'text-anchor': 'middle',
      'font-family': 'Inter, sans-serif', 'font-size': 11, fill: '#fff', 'font-weight': 700,
    });
    chipText.textContent = isPercent ? values[values.length - 1].toFixed(1) + '%' : formatAxisLabel(values[values.length - 1], metric);
    svg.appendChild(chipBg);
    svg.appendChild(chipText);

    // hover crosshair + dot (rendered, but invisible until mouseover)
    const hoverLine = svgEl('line', {
      x1: 0, x2: 0, y1: P.top, y2: H - P.bottom,
      stroke: '#9ca3af', 'stroke-width': 1, 'stroke-dasharray': '3 3',
      visibility: 'hidden',
    });
    const hoverDot = svgEl('circle', {
      cx: 0, cy: 0, r: 4, fill: accent, stroke: '#fff', 'stroke-width': 2,
      visibility: 'hidden',
    });
    svg.appendChild(hoverLine);
    svg.appendChild(hoverDot);

    svg.style.width = '100%';
    svg.style.height = '280px';
    svg.style.display = 'block';

    const wrap = el('div', { class: 'trend-wrap' });
    const tooltip = el('div', { class: 'trend-tooltip' });
    wrap.appendChild(svg);
    wrap.appendChild(tooltip);

    function fmtVal(v) {
      if (isPercent) return (Math.round(v * 10) / 10).toFixed(1) + '%';
      if (metric === 'total_delinquent') return '$' + fmtCurrency(Math.round(v));
      return fmtNum(Math.round(v));
    }

    function showAt(idx, clientX) {
      const xx = x(idx), yy = y(values[idx]);
      hoverLine.setAttribute('x1', xx); hoverLine.setAttribute('x2', xx);
      hoverLine.setAttribute('visibility', 'visible');
      hoverDot.setAttribute('cx', xx); hoverDot.setAttribute('cy', yy);
      hoverDot.setAttribute('visibility', 'visible');

      const point = series[idx];
      const ex = point.extras || {};
      const rows = [['Date', fmtDate(point.date)], [(metric === 'occupancy_pct' ? 'Occupancy' : metric === 'total_delinquent' ? 'Total' : 'Value'), fmtVal(point.value)]];
      if (metric === 'occupancy_pct' && ex.occupied_units !== undefined) {
        rows.push(['Occupied doors', fmtNum(ex.occupied_units)]);
        rows.push(['Vacant doors', fmtNum(ex.vacant_units)]);
        if (ex.pending_move_in_units) rows.push(['Pending move-in', fmtNum(ex.pending_move_in_units)]);
      } else if (metric === 'wo_open' && ex.wo_closed !== undefined) {
        rows.push(['Closed (cum.)', fmtNum(ex.wo_closed)]);
      } else if (metric === 'apps_total' && ex.apps_approved !== undefined) {
        rows.push(['Approved', fmtNum(ex.apps_approved)]);
      } else if (metric === 'total_delinquent' && ex.collection_pct !== undefined) {
        rows.push(['Collection %', (ex.collection_pct).toFixed(1) + '%']);
      }
      tooltip.innerHTML = '';
      rows.forEach(([k, v]) => {
        tooltip.appendChild(el('div', { class: 'trend-tip-row' },
          el('span', {}, k),
          el('span', {}, v),
        ));
      });

      // Position tooltip in pixel space relative to the wrapper
      const rect = svg.getBoundingClientRect();
      const xPct = xx / W;
      const yPct = yy / H;
      const px = xPct * rect.width;
      const py = yPct * rect.height;
      tooltip.style.left = Math.min(rect.width - 160, Math.max(0, px + 12)) + 'px';
      tooltip.style.top = Math.max(0, py - 60) + 'px';
      tooltip.classList.add('visible');
    }

    function hide() {
      hoverLine.setAttribute('visibility', 'hidden');
      hoverDot.setAttribute('visibility', 'hidden');
      tooltip.classList.remove('visible');
    }

    svg.addEventListener('mousemove', (e) => {
      const rect = svg.getBoundingClientRect();
      const relX = e.clientX - rect.left;
      const svgX = (relX / rect.width) * W;
      // Find nearest data index by x position
      let bestIdx = 0, bestDist = Infinity;
      for (let i = 0; i < values.length; i++) {
        const d = Math.abs(x(i) - svgX);
        if (d < bestDist) { bestDist = d; bestIdx = i; }
      }
      showAt(bestIdx, e.clientX);
    });
    svg.addEventListener('mouseleave', hide);

    return wrap;
  }

  function formatAxisLabel(v, metric) {
    if (metric === 'total_delinquent') return fmtCurrencyShort(v);
    return fmtNum(Math.round(v));
  }

  // ----- Status donut (occupancy) -----

  function buildStatusDonut(b, totalUnits) {
    const wrap = el('div', { class: 'donut-wrap' });
    const occ = b.occupied_units || 0, pend = b.pending_move_in_units || 0, vac = b.vacant_units || 0;
    const total = occ + pend + vac || 1;
    const occPct = (occ / total) * 100;
    const pendPct = (pend / total) * 100;
    const vacPct = (vac / total) * 100;

    const svgWrap = el('div', { class: 'donut-svg-wrap' });
    const svg = svgEl('svg', { viewBox: '0 0 42 42' });
    svg.appendChild(svgEl('circle', {
      cx: 21, cy: 21, r: 15.9,
      stroke: '#eef2ff', 'stroke-width': 5, fill: 'none',
    }));
    svg.appendChild(svgEl('circle', {
      cx: 21, cy: 21, r: 15.9,
      stroke: '#059669', 'stroke-width': 5, fill: 'none',
      'stroke-dasharray': `${occPct} ${100 - occPct}`,
      transform: 'rotate(-90 21 21)',
    }));
    svg.appendChild(svgEl('circle', {
      cx: 21, cy: 21, r: 15.9,
      stroke: '#2563eb', 'stroke-width': 5, fill: 'none',
      'stroke-dasharray': `${pendPct} ${100 - pendPct}`,
      'stroke-dashoffset': -occPct,
      transform: 'rotate(-90 21 21)',
    }));
    svg.appendChild(svgEl('circle', {
      cx: 21, cy: 21, r: 15.9,
      stroke: '#d97706', 'stroke-width': 5, fill: 'none',
      'stroke-dasharray': `${vacPct} ${100 - vacPct}`,
      'stroke-dashoffset': -(occPct + pendPct),
      transform: 'rotate(-90 21 21)',
    }));
    svgWrap.appendChild(svg);
    svgWrap.appendChild(el('div', { class: 'donut-center' },
      el('div', { class: 'val' }, fmtNum(totalUnits)),
      el('div', { class: 'unit-label' }, 'Total Units'),
    ));
    wrap.appendChild(svgWrap);

    const legend = el('div', { class: 'donut-legend' });
    legend.appendChild(legendRow('#059669', 'Occupied', occ, occPct, () => openUnitStatusModal('occupied')));
    legend.appendChild(legendRow('#2563eb', 'Pending move-in', pend, pendPct, () => openUnitStatusModal('pending')));
    legend.appendChild(legendRow('#d97706', 'Vacant', vac, vacPct, () => openVacantListModal()));
    wrap.appendChild(legend);

    return wrap;
  }

  function legendRow(color, label, value, pct, onClick) {
    return el('div', {
      class: 'donut-legend-row',
      onclick: onClick || null,
      style: { gridTemplateColumns: 'auto 1fr auto auto' },
    },
      el('span', { style: { width: '10px', height: '10px', borderRadius: '3px', background: color, display: 'inline-block' } }),
      el('span', {}, label),
      el('strong', {}, fmtNum(value)),
      el('span', { class: 'pct' }, pct.toFixed(1) + '%'),
    );
  }

  // ----- WO donut -----

  function buildWoDonut(b) {
    const total = b.wo_total_this_period || 0;
    const closed = b.wo_closed || 0;
    const open = b.wo_open || 0;
    const pending = b.wo_pending || 0;
    const hold = b.wo_on_hold || 0;
    const denom = total || 1;
    const closedPct = (closed / denom) * 100;
    const openPct = (open / denom) * 100;
    const pendPct = (pending / denom) * 100;
    const holdPct = (hold / denom) * 100;

    const wrap = el('div', { class: 'donut-wrap' });
    const svgWrap = el('div', { class: 'donut-svg-wrap' });
    const svg = svgEl('svg', { viewBox: '0 0 42 42' });
    svg.appendChild(svgEl('circle', { cx: 21, cy: 21, r: 15.9, stroke: '#eef2ff', 'stroke-width': 5, fill: 'none' }));
    let offset = 0;
    [
      { c: '#16a34a', p: closedPct },
      { c: '#2563eb', p: openPct },
      { c: '#0891b2', p: pendPct },
      { c: '#d97706', p: holdPct },
    ].forEach(seg => {
      if (seg.p <= 0) return;
      svg.appendChild(svgEl('circle', {
        cx: 21, cy: 21, r: 15.9, stroke: seg.c, 'stroke-width': 5, fill: 'none',
        'stroke-dasharray': `${seg.p} ${100 - seg.p}`,
        'stroke-dashoffset': -offset,
        transform: 'rotate(-90 21 21)',
      }));
      offset += seg.p;
    });
    svgWrap.appendChild(svg);
    svgWrap.appendChild(el('div', { class: 'donut-center' },
      el('div', { class: 'val' }, fmtNum(total)),
      el('div', { class: 'unit-label' }, 'Work Orders'),
    ));
    wrap.appendChild(svgWrap);

    const legend = el('div', { class: 'donut-legend' });
    const mkRow = (cls, color, label, val, pct, onclick) => {
      const row = el('div', { class: 'donut-legend-row', onclick },
        el('span', {}, label),
        el('strong', {}, fmtNum(val)),
        el('span', { class: 'pct' }, (val / denom * 100).toFixed(1) + '%'),
      );
      const bullet = row.firstChild.previousSibling;
      row.insertBefore(Object.assign(document.createElement('span'), {
        style: `width:8px;height:8px;border-radius:2px;background:${color};display:inline-block;margin-right:6px;`
      }), row.firstChild);
      return row;
    };
    // Rebuild with inline bullets that can take color
    legend.innerHTML = '';
    [
      ['#16a34a', 'Closed', closed, () => openWorkOrderListModal('closed')],
      ['#2563eb', 'Open', open, () => openWorkOrderListModal('open')],
      ['#0891b2', 'Pending', pending, () => openWorkOrderListModal('pending')],
      ['#d97706', 'On Hold', hold, () => openWorkOrderListModal('hold')],
    ].forEach(([color, label, val, onClick]) => {
      legend.appendChild(el('div', {
        class: 'donut-legend-row',
        onclick: onClick,
        style: { gridTemplateColumns: 'auto 1fr auto auto' }
      },
        el('span', { style: { width: '8px', height: '8px', borderRadius: '2px', background: color, display: 'inline-block' } }),
        el('span', {}, label),
        el('strong', {}, fmtNum(val)),
        el('span', { class: 'pct' }, (val / denom * 100).toFixed(1) + '%'),
      ));
    });
    wrap.appendChild(legend);
    return wrap;
  }

  // ----- By region panel (used on all tabs) -----

  function buildByRegionPanel(metric, unit, customTitle) {
    const panel = el('div', { class: 'panel panel-sm' });
    panel.appendChild(el('div', { class: 'panel-header' },
      el('div', {},
        el('div', { class: 'panel-title' }, 'By Region'),
        el('div', { class: 'panel-sub' }, 'Click to filter'),
      ),
    ));

    const list = el('div', { class: 'region-summary' });
    const rows = CONFIG.regions.map(r => {
      const data = STATE.data.data.by_region[r.id] || {};
      return { region: r, value: data[metric] || 0 };
    }).sort((a, b) => b.value - a.value);

    rows.forEach(({ region, value }) => {
      let display;
      if (unit === '%') display = fmtPct(value);
      else if (unit === '$') display = fmtCurrencyShort(value);
      else display = fmtNum(value);

      const row = el('div', {
        class: 'region-row',
        onclick: () => {
          STATE.selectedRegion = region.id;
          renderAll();
        },
      },
        el('div', { class: 'region-name' },
          region.label,
          el('small', {}, region.description || ''),
        ),
        el('div', { class: 'region-metric' },
          el('div', { class: 'region-num' }, display,
            unit === '%' ? el('small', {}, '%') : null,
          ),
        ),
      );
      list.appendChild(row);
    });

    panel.appendChild(list);
    return panel;
  }

  // ----- Vacancy aging bars -----

  function buildVacancyAgingPanel(b) {
    const panel = el('div', { class: 'panel panel-sm' });
    panel.appendChild(el('div', { class: 'panel-header' },
      el('div', {},
        el('div', { class: 'panel-title' }, 'Vacancy Aging'),
        el('div', { class: 'panel-sub' }, `${fmtNum(b.vacant_units)} vacant · Avg ${b.avg_days_vacant || 0}d`),
      ),
    ));

    // Bucket the vacant_list by days
    const vacantList = b.vacant_list || [];
    const buckets = [
      { label: '0–14 days', cls: 'g', min: 0, max: 14 },
      { label: '15–30 days', cls: '', min: 15, max: 30 },
      { label: '31–60 days', cls: 'w', min: 31, max: 60 },
      { label: 'Over 60 days', cls: 'd', min: 61, max: Infinity },
    ];
    buckets.forEach(bu => {
      bu.count = vacantList.filter(v => v.days_vacant >= bu.min && v.days_vacant <= bu.max).length;
      bu.items = vacantList.filter(v => v.days_vacant >= bu.min && v.days_vacant <= bu.max);
    });
    const totalVacant = buckets.reduce((s, bu) => s + bu.count, 0) || 1;

    const bars = el('div', { class: 'h-bars' });
    buckets.forEach(bu => {
      const pct = (bu.count / totalVacant) * 100;
      bars.appendChild(el('div', {
        class: 'h-bar',
        onclick: () => openVacancyBucketModal(bu.label, bu.items),
      },
        el('div', { class: 'h-bar-head' },
          el('span', { class: 'h-bar-label' }, bu.label),
          el('span', { class: 'h-bar-value' }, bu.count, el('small', {}, `${pct.toFixed(0)}%`)),
        ),
        el('div', { class: 'h-bar-track' },
          el('div', { class: `h-bar-fill ${bu.cls}`, style: `width:${pct}%` }),
        ),
      ));
    });
    panel.appendChild(bars);
    return panel;
  }

  // ----- Tenant flow panel -----

  function buildTenantFlowPanel(b) {
    const panel = el('div', { class: 'panel panel-sm' });
    const net = (b.move_ins_this_month || 0) - (b.move_outs_this_month || 0);
    panel.appendChild(el('div', { class: 'panel-header' },
      el('div', {},
        el('div', { class: 'panel-title' }, 'Tenant Flow'),
        el('div', { class: 'panel-sub' }, 'This month'),
      ),
      el('span', { class: 'trend-chip ' + (net >= 0 ? 'up' : 'down') }, `Net ${net >= 0 ? '+' : ''}${net}`),
    ));

    const ins = b.move_ins_this_month || 0;
    const outs = b.move_outs_this_month || 0;
    const max = Math.max(ins, outs, 1);

    const bars = el('div', { class: 'h-bars' });
    bars.appendChild(el('div', {
      class: 'h-bar',
      onclick: () => openTenantFlowModal(),
    },
      el('div', { class: 'h-bar-head' },
        el('span', { class: 'h-bar-label' }, 'Move-ins'),
        el('span', { class: 'h-bar-value' }, ins),
      ),
      el('div', { class: 'h-bar-track' },
        el('div', { class: 'h-bar-fill g', style: `width:${(ins / max) * 100}%` }),
      ),
    ));
    bars.appendChild(el('div', {
      class: 'h-bar',
      onclick: () => openTenantFlowModal(),
    },
      el('div', { class: 'h-bar-head' },
        el('span', { class: 'h-bar-label' }, 'Move-outs'),
        el('span', { class: 'h-bar-value' }, outs),
      ),
      el('div', { class: 'h-bar-track' },
        el('div', { class: 'h-bar-fill', style: `width:${(outs / max) * 100}%; background:#d4d4d8;` }),
      ),
    ));
    bars.appendChild(el('div', {
      class: 'h-bar',
      onclick: () => openTenantFlowModal(),
    },
      el('div', { class: 'h-bar-head' },
        el('span', { class: 'h-bar-label' }, 'Notices given'),
        el('span', { class: 'h-bar-value' }, b.notices_given || 0),
      ),
      el('div', { class: 'h-bar-track' },
        el('div', { class: 'h-bar-fill w', style: `width:${((b.notices_given || 0) / max) * 100}%` }),
      ),
    ));
    panel.appendChild(bars);
    return panel;
  }

  // ----- Delinquency aging -----

  function buildDelinquencyAgingPanel(b) {
    const panel = el('div', { class: 'panel panel-sm' });
    panel.appendChild(el('div', { class: 'panel-header' },
      el('div', {},
        el('div', { class: 'panel-title' }, 'Aging Buckets'),
        el('div', { class: 'panel-sub' }, 'By days past due'),
      ),
    ));

    const total = (b.past_due_0_30 || 0) + (b.past_due_30_plus || 0) || 1;
    const buckets = [
      { label: '0–30 days', cls: '', value: b.past_due_0_30 || 0, key: '0-30' },
      { label: 'Over 30 days', cls: 'd', value: b.past_due_30_plus || 0, key: '30+' },
    ];

    const bars = el('div', { class: 'h-bars' });
    buckets.forEach(bu => {
      const pct = (bu.value / total) * 100;
      bars.appendChild(el('div', {
        class: 'h-bar',
        onclick: () => openDelinquencyAgingModal(bu.key),
      },
        el('div', { class: 'h-bar-head' },
          el('span', { class: 'h-bar-label' }, bu.label),
          el('span', { class: 'h-bar-value' }, '$' + fmtCurrency(bu.value), el('small', {}, pct.toFixed(0) + '%')),
        ),
        el('div', { class: 'h-bar-track' },
          el('div', { class: `h-bar-fill ${bu.cls}`, style: `width:${pct}%` }),
        ),
      ));
    });
    panel.appendChild(bars);
    return panel;
  }

  function buildCollectionByRegionPanel() {
    const panel = el('div', { class: 'panel panel-sm' });
    panel.appendChild(el('div', { class: 'panel-header' },
      el('div', {},
        el('div', { class: 'panel-title' }, 'Collection % by Region'),
        el('div', { class: 'panel-sub' }, `Target ≥ ${CONFIG.targets.collection_pct || 98}%`),
      ),
    ));

    const target = CONFIG.targets.collection_pct || 98;
    const bars = el('div', { class: 'h-bars' });
    CONFIG.regions.forEach(r => {
      const data = STATE.data.data.by_region[r.id] || {};
      const pct = data.collection_pct || 0;
      const cls = pct >= target ? 'g' : pct >= target - 5 ? 'w' : 'd';
      bars.appendChild(el('div', {
        class: 'h-bar',
        onclick: () => {
          STATE.selectedRegion = r.id;
          renderAll();
        },
      },
        el('div', { class: 'h-bar-head' },
          el('span', { class: 'h-bar-label' }, r.label),
          el('span', { class: 'h-bar-value' }, fmtPct(pct) + '%'),
        ),
        el('div', { class: 'h-bar-track' },
          el('div', { class: `h-bar-fill ${cls}`, style: `width:${pct}%` }),
        ),
      ));
    });
    panel.appendChild(bars);
    return panel;
  }

  // ----- Priority breakdown -----

  function buildPriorityBreakdownPanel(b) {
    const panel = el('div', { class: 'panel panel-sm' });
    panel.appendChild(el('div', { class: 'panel-header' },
      el('div', {},
        el('div', { class: 'panel-title' }, 'By Priority'),
        el('div', { class: 'panel-sub' }, 'Last 30 days'),
      ),
    ));

    const list = b.wo_list || [];
    const counts = { 1: 0, 2: 0, 3: 0 };
    list.forEach(w => { if (counts[w.priority_id] !== undefined) counts[w.priority_id]++; });
    const total = counts[1] + counts[2] + counts[3] || 1;

    const bars = el('div', { class: 'h-bars' });
    [
      { id: 3, label: 'High', cls: 'd' },
      { id: 2, label: 'Medium', cls: 'w' },
      { id: 1, label: 'Low', cls: 'g' },
    ].forEach(p => {
      const pct = (counts[p.id] / total) * 100;
      bars.appendChild(el('div', {
        class: 'h-bar',
        onclick: () => openWorkOrderListModal('priority-' + p.id),
      },
        el('div', { class: 'h-bar-head' },
          el('span', { class: 'h-bar-label' }, p.label),
          el('span', { class: 'h-bar-value' }, counts[p.id], el('small', {}, `${pct.toFixed(0)}%`)),
        ),
        el('div', { class: 'h-bar-track' },
          el('div', { class: `h-bar-fill ${p.cls}`, style: `width:${pct}%` }),
        ),
      ));
    });
    panel.appendChild(bars);
    return panel;
  }

  // ----- Recent WOs -----

  function buildRecentWOsPanel(b) {
    const panel = el('div', { class: 'panel panel-sm' });
    panel.appendChild(el('div', { class: 'panel-header' },
      el('div', {},
        el('div', { class: 'panel-title' }, 'Recent Work Orders'),
        el('div', { class: 'panel-sub' }, 'Click to view all'),
      ),
    ));
    const list = el('div', { class: 'region-summary' });
    const items = (b.wo_list || []).slice(0, 5);
    if (items.length === 0) {
      list.appendChild(el('div', { class: 'empty-state' }, 'No work orders'));
    } else {
      items.forEach(w => {
        list.appendChild(el('div', {
          class: 'region-row',
          onclick: () => openWorkOrderListModal('all'),
        },
          el('div', { class: 'region-name' },
            w.description || '—',
            el('small', {}, `${w.city} · ${WO_STATUS[w.status_id] || 'Unknown'}`),
          ),
          el('div', { class: 'region-metric' },
            priorityPill(w.priority_id),
          ),
        ));
      });
    }
    panel.appendChild(list);
    return panel;
  }

  // (Aptly-data variants of the funnel / approval / recent panels live in the
  // Applications tab section above. The old Rent Vine apps_* helpers have been
  // removed since the Applications tab is now sourced entirely from Aptly Core.)

  // ===============================================================
  // MODAL (drill-down)
  // ===============================================================

  function openModal({ title, subtitle, tableConfig, chartConfig, byRegionConfig }) {
    $('#modalTitle').textContent = title;
    $('#modalSubtitle').textContent = subtitle;

    // Reset to table tab
    $$('.modal-tab').forEach(t => t.classList.toggle('active', t.dataset.modalTab === 'table'));
    $$('.modal-panel').forEach(p => p.classList.toggle('active', p.id === 'modal-table'));

    renderModalTable(tableConfig);
    renderModalChart(chartConfig);
    renderModalByRegion(byRegionConfig);

    $('#modal').hidden = false;
  }

  function closeModal() { $('#modal').hidden = true; }

  function renderModalTable(cfg) {
    const host = $('#modal-table');
    host.innerHTML = '';
    if (!cfg || !cfg.rows || !cfg.rows.length) {
      host.appendChild(el('div', { class: 'empty-state' },
        el('div', { class: 'icon' }, (() => {
          const s = svgEl('svg', { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: '#a1a1aa', 'stroke-width': 2 });
          s.appendChild(svgEl('path', { d: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01' }));
          return s;
        })()),
        el('div', {}, 'No records to show'),
      ));
      return;
    }
    const table = el('table', { class: 'data-table' });
    const thead = el('thead'), trH = el('tr');
    cfg.columns.forEach(c => trH.appendChild(el('th', { class: c.cls || '' }, c.header)));
    thead.appendChild(trH);
    table.appendChild(thead);

    const tbody = el('tbody');
    cfg.rows.forEach(r => {
      const tr = el('tr');
      cfg.columns.forEach(c => {
        const td = el('td', { class: c.cls || '' });
        const v = c.render(r);
        if (v instanceof Node) td.appendChild(v);
        else td.textContent = v === null || v === undefined ? '—' : String(v);
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    host.appendChild(table);
  }

  function renderModalChart(cfg) {
    const host = $('#modal-chart');
    host.innerHTML = '';
    if (!cfg || !cfg.data || !cfg.data.length) {
      host.appendChild(el('div', { class: 'empty-state' }, 'No chart data'));
      return;
    }
    if (cfg.title) {
      host.appendChild(el('div', { class: 'modal-chart-title' }, cfg.title));
    }
    // Bar chart breakdown (distribution / buckets / snapshot — not regional comparison)
    const max = Math.max(...cfg.data.map(d => d.value), 1);
    const wrap = el('div', { class: 'modal-region-compare' });
    cfg.data.forEach(d => {
      const pct = (d.value / max) * 100;
      let display;
      if (cfg.format === '%') display = fmtPct(d.value) + '%';
      else if (cfg.format === '$') display = '$' + fmtCurrency(d.value);
      else display = fmtNum(d.value);

      wrap.appendChild(el('div', { class: 'modal-region-compare-row' },
        el('div', {},
          el('strong', {}, d.label),
          d.sub ? el('small', {}, d.sub) : null,
        ),
        el('div', { class: 'modal-region-compare-bar' },
          el('div', { class: 'modal-region-compare-bar-fill', style: `width:${pct}%` }),
        ),
        el('div', { class: 'modal-region-compare-value' }, display),
      ));
    });
    host.appendChild(wrap);
  }

  function renderModalByRegion(cfg) {
    const host = $('#modal-by-region');
    host.innerHTML = '';
    if (!cfg) {
      host.appendChild(el('div', { class: 'empty-state' }, 'No regional data'));
      return;
    }
    // Same bar chart as chart panel, but with extra stats per row
    const wrap = el('div', { class: 'modal-region-compare' });
    cfg.data.forEach(d => {
      const pct = cfg.format === '%' ? d.value : Math.min(100, (d.value / (Math.max(...cfg.data.map(x => x.value)) || 1)) * 100);
      let display;
      if (cfg.format === '%') display = fmtPct(d.value) + '%';
      else if (cfg.format === '$') display = '$' + fmtCurrency(d.value);
      else display = fmtNum(d.value);
      // If the modal supplies a custom onRowClick, use it (lets non-Rent-Vine
      // modals — e.g. Aptly — handle their own region filter without
      // contaminating STATE.selectedRegion, which is keyed by Rent Vine IDs).
      const handler = typeof cfg.onRowClick === 'function'
        ? () => cfg.onRowClick(d)
        : () => {
            if (d.regionId && d.regionId !== 'portfolio') {
              STATE.selectedRegion = d.regionId;
              renderAll();
              closeModal();
            }
          };
      const clickable = typeof cfg.onRowClick === 'function'
        ? !!d.regionId
        : (d.regionId && d.regionId !== 'portfolio');
      wrap.appendChild(el('div', {
        class: 'modal-region-compare-row',
        onclick: clickable ? handler : null,
        style: { cursor: clickable ? 'pointer' : 'default' },
      },
        el('div', {},
          el('strong', {}, d.label),
          el('small', {}, d.sub || 'Click to filter dashboard'),
        ),
        el('div', { class: 'modal-region-compare-bar' },
          el('div', { class: 'modal-region-compare-bar-fill', style: `width:${pct}%` }),
        ),
        el('div', { class: 'modal-region-compare-value' }, display),
      ));
    });
    host.appendChild(wrap);
  }

  // ----- modal openers (one per metric/drill) -----

  function occupancyByRegionData() {
    return CONFIG.regions.map(r => {
      const d = STATE.data.data.by_region[r.id] || {};
      return {
        label: r.label,
        sub: r.description || '',
        value: d.occupancy_pct || 0,
        regionId: r.id,
      };
    });
  }

  function openOccupancyOverviewModal() {
    const b = currentBucket();
    const columns = [
      { header: 'Metric', render: r => r.metric },
      { header: 'Value', cls: 'num', render: r => r.value },
    ];
    const rows = [
      { metric: 'Total Units', value: fmtNum((b.occupied_units || 0) + (b.vacant_units || 0) + (b.pending_move_in_units || 0)) },
      { metric: 'Occupied', value: fmtNum(b.occupied_units) },
      { metric: 'Vacant', value: fmtNum(b.vacant_units) },
      { metric: 'Pending Move-in', value: fmtNum(b.pending_move_in_units) },
      { metric: 'Active Leases', value: fmtNum(b.active_leases) },
      { metric: 'Fixed-Term Leases', value: fmtNum(b.fixed_term) },
      { metric: 'Month-to-Month', value: fmtNum(b.month_to_month) },
      { metric: 'Move-ins · MTD', value: fmtNum(b.move_ins_this_month) },
      { metric: 'Move-outs · MTD', value: fmtNum(b.move_outs_this_month) },
      { metric: 'Notices Given', value: fmtNum(b.notices_given) },
      { metric: 'Avg Rent', value: '$' + fmtCurrency(b.avg_rent) },
      { metric: 'Avg Days Vacant', value: fmtNum(b.avg_days_vacant) + ' days' },
    ];
    openModal({
      title: 'Occupancy Overview',
      subtitle: regionLabel(STATE.selectedRegion),
      tableConfig: { rows, columns },
      chartConfig: {
        title: 'Unit status snapshot',
        data: [
          { label: 'Occupied', value: b.occupied_units || 0, sub: 'Active tenants' },
          { label: 'Pending Move-in', value: b.pending_move_in_units || 0, sub: 'Lease signed, future start' },
          { label: 'Vacant', value: b.vacant_units || 0, sub: `${fmtNum(b.avg_days_vacant)} avg days vacant` },
        ],
        format: '',
      },
      byRegionConfig: { data: occupancyByRegionData(), format: '%' },
    });
  }

  function openVacantListModal() {
    const b = currentBucket();
    const rows = b.vacant_list || [];
    // Aging buckets: 0-30, 30-60, 60-90, 90+
    const buckets = [
      { label: '0–30 days', min: 0, max: 30 },
      { label: '30–60 days', min: 30, max: 60 },
      { label: '60–90 days', min: 60, max: 90 },
      { label: '90+ days', min: 90, max: Infinity },
    ].map(bk => {
      const items = rows.filter(r => (r.days_vacant || 0) >= bk.min && (r.days_vacant || 0) < bk.max);
      const lostRent = items.reduce((s, r) => s + (r.rent || 0), 0);
      return { label: bk.label, value: items.length, sub: items.length ? `~$${fmtCurrency(lostRent)} potential rent` : 'No units' };
    });
    openModal({
      title: 'Vacant Units',
      subtitle: `${rows.length} units · ${regionLabel(STATE.selectedRegion)}`,
      tableConfig: {
        rows,
        columns: [
          { header: 'Unit', render: r => r.unit },
          { header: 'City', render: r => r.city },
          { header: 'State', render: r => r.state },
          { header: 'Beds', cls: 'num', render: r => r.beds ?? '—' },
          { header: 'Baths', cls: 'num', render: r => r.baths ?? '—' },
          { header: 'Rent', cls: 'num', render: r => '$' + fmtCurrency(r.rent) },
          { header: 'Days Vacant', cls: 'num', render: r => r.days_vacant },
          { header: 'Last Move-Out', render: r => fmtDate(r.last_move_out) },
        ],
      },
      chartConfig: {
        title: 'Vacancy aging',
        data: buckets,
        format: '',
      },
      byRegionConfig: {
        data: CONFIG.regions.map(r => {
          const d = STATE.data.data.by_region[r.id] || {};
          return {
            label: r.label, regionId: r.id,
            value: d.vacant_units || 0,
            sub: `${d.avg_days_vacant || 0}d avg · ${fmtNum(d.vacant_list?.length || 0)} units`,
          };
        }),
        format: '',
      },
    });
  }

  function openVacancyBucketModal(bucketLabel, items) {
    openModal({
      title: `Vacant: ${bucketLabel}`,
      subtitle: `${items.length} units · ${regionLabel(STATE.selectedRegion)}`,
      tableConfig: {
        rows: items,
        columns: [
          { header: 'Unit', render: r => r.unit },
          { header: 'City', render: r => r.city },
          { header: 'Rent', cls: 'num', render: r => '$' + fmtCurrency(r.rent) },
          { header: 'Days Vacant', cls: 'num', render: r => r.days_vacant },
          { header: 'Last Move-Out', render: r => fmtDate(r.last_move_out) },
        ],
      },
      chartConfig: null,
      byRegionConfig: null,
    });
  }

  function openTenantFlowModal() {
    const b = currentBucket();
    const moveIns = (b.move_in_list || []).map(r => ({ ...r, type: 'Move-in' }));
    const moveOuts = (b.move_out_list || []).map(r => ({ ...r, type: 'Move-out' }));
    const combined = [...moveIns, ...moveOuts].sort((a, b) => (b.date || '').localeCompare(a.date || ''));

    openModal({
      title: 'Tenant Flow',
      subtitle: `This month · ${regionLabel(STATE.selectedRegion)} · ${moveIns.length} in / ${moveOuts.length} out`,
      tableConfig: {
        rows: combined,
        columns: [
          { header: 'Type', render: r => el('span', { class: r.type === 'Move-in' ? 'pill ok' : 'pill warn' }, r.type) },
          { header: 'Date', render: r => fmtDate(r.date) },
          { header: 'Tenant', render: r => r.tenant || '—' },
          { header: 'Unit', render: r => r.unit || '—' },
          { header: 'City', render: r => r.city || '—' },
          { header: 'Rent', cls: 'num', render: r => r.rent ? '$' + fmtCurrency(r.rent) : '—' },
        ],
      },
      chartConfig: {
        title: 'This month\u2019s lease activity',
        data: [
          { label: 'Move-ins', value: b.move_ins_this_month || 0, sub: 'New tenants this month' },
          { label: 'Move-outs', value: b.move_outs_this_month || 0, sub: 'Departed this month' },
          { label: 'Notices Given', value: b.notices_given || 0, sub: 'Pending move-out' },
          { label: 'Pending Move-in', value: b.pending_move_in_units || 0, sub: 'Lease signed, future start' },
        ],
        format: '',
      },
      byRegionConfig: {
        data: CONFIG.regions.map(r => {
          const d = STATE.data.data.by_region[r.id] || {};
          return {
            label: r.label, regionId: r.id,
            value: (d.move_ins_this_month || 0) - (d.move_outs_this_month || 0),
            sub: `In ${d.move_ins_this_month || 0} / Out ${d.move_outs_this_month || 0}`,
          };
        }),
        format: '',
      },
    });
  }

  function openRentBreakdownModal() {
    const b = currentBucket();
    // Build a rent histogram from move_in_list (best per-unit rent sample we have)
    const rents = (b.move_in_list || []).map(r => r.rent).filter(v => v && v > 0);
    const buckets = [
      { label: 'Under $1,000', min: 0, max: 1000 },
      { label: '$1,000–1,500', min: 1000, max: 1500 },
      { label: '$1,500–2,000', min: 1500, max: 2000 },
      { label: '$2,000–2,500', min: 2000, max: 2500 },
      { label: '$2,500+', min: 2500, max: Infinity },
    ].map(bk => {
      const n = rents.filter(r => r >= bk.min && r < bk.max).length;
      return { label: bk.label, value: n, sub: n ? `${n} new lease${n === 1 ? '' : 's'} this month` : 'No leases' };
    });

    openModal({
      title: 'Avg Rent',
      subtitle: regionLabel(STATE.selectedRegion),
      tableConfig: {
        rows: [
          { metric: 'Avg rent per active unit', value: '$' + fmtCurrency(b.avg_rent) },
          { metric: 'Active leases', value: fmtNum(b.active_leases) },
          { metric: 'Total rent charged (est.)', value: '$' + fmtCurrency(b.total_rent_charged) },
        ],
        columns: [
          { header: 'Metric', render: r => r.metric },
          { header: 'Value', cls: 'num', render: r => r.value },
        ],
      },
      chartConfig: {
        title: rents.length ? `Rent distribution · ${rents.length} new lease${rents.length === 1 ? '' : 's'} this month` : 'Rent distribution',
        data: buckets,
        format: '',
      },
      byRegionConfig: {
        data: CONFIG.regions.map(r => {
          const d = STATE.data.data.by_region[r.id] || {};
          return {
            label: r.label, regionId: r.id,
            value: d.avg_rent || 0,
            sub: `${fmtNum(d.active_leases)} leases`,
          };
        }),
        format: '$',
      },
    });
  }

  function openUnitStatusModal(status) {
    const b = currentBucket();
    if (status === 'vacant') return openVacantListModal();
    const count = status === 'occupied' ? b.occupied_units : b.pending_move_in_units;

    let tableConfig;
    if (status === 'pending') {
      const rows = b.pending_list || [];
      tableConfig = {
        rows,
        columns: [
          { header: 'Tenant', render: r => r.tenant || '—' },
          { header: 'Unit', render: r => r.unit || '—' },
          { header: 'City', render: r => r.city || '—' },
          { header: 'Rent', cls: 'num', render: r => r.rent ? '$' + fmtCurrency(r.rent) : '—' },
          { header: 'Lease Start', render: r => fmtDate(r.lease_start) },
        ],
      };
    } else {
      tableConfig = {
        rows: [{
          note: 'Full occupied unit list is available through Rentvine\u2019s lease export — detailed per-tenant data is on the Delinquency tab.',
        }],
        columns: [{ header: 'Info', render: r => r.note }],
      };
    }

    openModal({
      title: status === 'occupied' ? 'Occupied Units' : 'Pending Move-in',
      subtitle: `${fmtNum(count)} units · ${regionLabel(STATE.selectedRegion)}`,
      tableConfig,
      chartConfig: {
        title: 'Unit status snapshot',
        data: [
          { label: 'Occupied', value: b.occupied_units || 0 },
          { label: 'Pending Move-in', value: b.pending_move_in_units || 0 },
          { label: 'Vacant', value: b.vacant_units || 0 },
        ],
        format: '',
      },
      byRegionConfig: {
        data: CONFIG.regions.map(r => {
          const d = STATE.data.data.by_region[r.id] || {};
          return {
            label: r.label, regionId: r.id,
            value: status === 'occupied' ? (d.occupied_units || 0) : (d.pending_move_in_units || 0),
            sub: status === 'pending' ? `${fmtNum(d.pending_list?.length || 0)} signed` : `${fmtNum(d.active_leases)} leases`,
          };
        }),
        format: '',
      },
    });
  }

  function openDelinquentListModal() {
    const b = currentBucket();
    const rows = b.delinquent_list || [];
    // Distribution by past-due magnitude (proxy for severity since aging buckets aren't carried on each row)
    const buckets = [
      { label: 'Under $500', min: 0, max: 500 },
      { label: '$500–1,000', min: 500, max: 1000 },
      { label: '$1,000–2,000', min: 1000, max: 2000 },
      { label: '$2,000–5,000', min: 2000, max: 5000 },
      { label: '$5,000+', min: 5000, max: Infinity },
    ].map(bk => {
      const items = rows.filter(r => (r.past_due || 0) >= bk.min && (r.past_due || 0) < bk.max);
      const total = items.reduce((s, r) => s + (r.past_due || 0), 0);
      return { label: bk.label, value: items.length, sub: items.length ? `$${fmtCurrency(total)} total past due` : 'No tenants' };
    });
    openModal({
      title: 'Delinquent Tenants',
      subtitle: `${rows.length} tenants · ${regionLabel(STATE.selectedRegion)}`,
      tableConfig: {
        rows,
        columns: [
          { header: 'Tenant', render: r => r.tenant },
          { header: 'Unit', render: r => r.unit },
          { header: 'City', render: r => r.city },
          { header: 'Past Due', cls: 'num', render: r => '$' + fmtCurrency(r.past_due, true) },
          { header: 'Unpaid Total', cls: 'num', render: r => '$' + fmtCurrency(r.unpaid_total, true) },
        ],
      },
      chartConfig: {
        title: 'Delinquency severity buckets',
        data: buckets,
        format: '',
      },
      byRegionConfig: {
        data: CONFIG.regions.map(r => {
          const d = STATE.data.data.by_region[r.id] || {};
          return {
            label: r.label, regionId: r.id, value: d.total_delinquent || 0,
            sub: `${fmtNum(d.delinquent_tenants)} tenants`,
          };
        }),
        format: '$',
      },
    });
  }

  function openDelinquencyAgingModal(bucket) {
    const b = currentBucket();
    const rows = b.delinquent_list || [];
    openModal({
      title: `Past Due · ${bucket === '0-30' ? '0–30 Days' : 'Over 30 Days'}`,
      subtitle: regionLabel(STATE.selectedRegion),
      tableConfig: {
        rows: rows,
        columns: [
          { header: 'Tenant', render: r => r.tenant },
          { header: 'Unit', render: r => r.unit },
          { header: 'City', render: r => r.city },
          { header: 'Past Due', cls: 'num', render: r => '$' + fmtCurrency(r.past_due, true) },
        ],
      },
      chartConfig: null,
      byRegionConfig: null,
    });
  }

  function openEvictionsModal() {
    const b = currentBucket();
    const rows = b.eviction_list || [];
    const totalPastDue = rows.reduce((s, r) => s + (r.past_due || 0), 0);
    openModal({
      title: 'Active Evictions',
      subtitle: `${rows.length} in progress · ${regionLabel(STATE.selectedRegion)}`,
      tableConfig: {
        rows,
        columns: [
          { header: 'Tenant', render: r => r.tenant },
          { header: 'Unit', render: r => r.unit },
          { header: 'City', render: r => r.city },
          { header: 'Past Due', cls: 'num', render: r => '$' + fmtCurrency(r.past_due, true) },
          { header: 'Monthly Rent', cls: 'num', render: r => '$' + fmtCurrency(r.rent, true) },
        ],
      },
      chartConfig: {
        title: 'Eviction load',
        data: [
          { label: 'Active filings', value: rows.length, sub: 'Status: "Active - Evicting"' },
          { label: 'Past due tied up', value: totalPastDue, sub: '$ stuck behind eviction' },
        ],
        format: '',
      },
      byRegionConfig: {
        data: CONFIG.regions.map(r => {
          const d = STATE.data.data.by_region[r.id] || {};
          return {
            label: r.label, regionId: r.id, value: d.active_evictions || 0,
            sub: d.active_evictions ? `${d.active_evictions} filing(s)` : 'None',
          };
        }),
        format: '',
      },
    });
  }

  function openLeaseMixModal() {
    const b = currentBucket();
    const totalActive = (b.active_leases || 0);
    const mtm = b.month_to_month || 0;
    const fixed = b.fixed_term || 0;
    openModal({
      title: 'Lease Portfolio Mix',
      subtitle: `${fmtNum(totalActive)} active leases · ${regionLabel(STATE.selectedRegion)}`,
      tableConfig: {
        rows: [
          { metric: 'Fixed-term leases', value: fmtNum(fixed) },
          { metric: 'Month-to-month leases', value: fmtNum(mtm) },
          { metric: 'Total active', value: fmtNum(totalActive) },
          { metric: 'MTM share', value: totalActive ? fmtPct((mtm / totalActive) * 100) + '%' : '—' },
          { metric: 'Fixed-term share', value: totalActive ? fmtPct((fixed / totalActive) * 100) + '%' : '—' },
        ],
        columns: [
          { header: 'Metric', render: r => r.metric },
          { header: 'Value', cls: 'num', render: r => r.value },
        ],
      },
      chartConfig: {
        title: 'Lease type breakdown',
        data: [
          { label: 'Fixed-term', value: fixed, sub: totalActive ? fmtPct((fixed / totalActive) * 100) + '% of active' : '' },
          { label: 'Month-to-month', value: mtm, sub: totalActive ? fmtPct((mtm / totalActive) * 100) + '% of active' : '' },
        ],
        format: '',
      },
      byRegionConfig: {
        data: CONFIG.regions.map(r => {
          const d = STATE.data.data.by_region[r.id] || {};
          const t = (d.active_leases || 0);
          const pct = t ? ((d.month_to_month || 0) / t) * 100 : 0;
          return {
            label: r.label, regionId: r.id, value: pct,
            sub: `${fmtNum(d.month_to_month)} MTM / ${fmtNum(d.fixed_term)} fixed`,
          };
        }),
        format: '%',
      },
    });
  }

  function openRenewalsDueModal() {
    const b = currentBucket();
    const rows = b.renewals_due_list || [];
    openModal({
      title: 'Renewals Due',
      subtitle: `Fixed-term leases ending soon · ${regionLabel(STATE.selectedRegion)}`,
      tableConfig: {
        rows,
        columns: [
          { header: 'Tenant', render: r => r.tenant },
          { header: 'Unit', render: r => r.unit },
          { header: 'City', render: r => r.city },
          { header: 'End Date', render: r => fmtDate(r.end_date) },
          {
            header: 'Days Until', cls: 'num',
            render: r => r.expired ? `${r.days_until} (expired)` : fmtNum(r.days_until),
          },
          { header: 'Rent', cls: 'num', render: r => '$' + fmtCurrency(r.rent, true) },
        ],
      },
      chartConfig: {
        title: 'Renewal pipeline',
        data: [
          { label: 'Due in 30 days', value: b.renewals_due_30 || 0, sub: 'Action this week' },
          { label: 'Due in 31–60 days', value: (b.renewals_due_60 || 0) - (b.renewals_due_30 || 0), sub: 'Plan ahead' },
          { label: 'Due in 61–90 days', value: (b.renewals_due_90 || 0) - (b.renewals_due_60 || 0), sub: 'Outlook' },
        ],
        format: '',
      },
      byRegionConfig: {
        data: CONFIG.regions.map(r => {
          const d = STATE.data.data.by_region[r.id] || {};
          return {
            label: r.label, regionId: r.id, value: d.renewals_due_30 || 0,
            sub: `${fmtNum(d.renewals_due_60)} in 60d · ${fmtNum(d.renewals_due_90)} in 90d`,
          };
        }),
        format: '',
      },
    });
  }

  function openCollectionBreakdownModal() {
    const b = currentBucket();
    const collected = Math.max(0, (b.total_rent_charged || 0) - (b.total_delinquent || 0));
    openModal({
      title: 'Collection %',
      subtitle: regionLabel(STATE.selectedRegion),
      tableConfig: {
        rows: [
          { metric: 'Collection rate', value: fmtPct(b.collection_pct) + '%' },
          { metric: 'Estimated rent charged', value: '$' + fmtCurrency(b.total_rent_charged) },
          { metric: 'Collected (estimated)', value: '$' + fmtCurrency(collected) },
          { metric: 'Outstanding (delinquent)', value: '$' + fmtCurrency(b.total_delinquent) },
          { metric: 'Delinquent tenants', value: fmtNum(b.delinquent_tenants) },
        ],
        columns: [
          { header: 'Metric', render: r => r.metric },
          { header: 'Value', cls: 'num', render: r => r.value },
        ],
      },
      chartConfig: {
        title: 'Collected vs outstanding (this month)',
        data: [
          { label: 'Collected', value: collected, sub: fmtPct(b.collection_pct) + '% of charged' },
          { label: 'Outstanding', value: b.total_delinquent || 0, sub: `${fmtNum(b.delinquent_tenants)} tenants past due` },
        ],
        format: '$',
      },
      byRegionConfig: {
        data: CONFIG.regions.map(r => {
          const d = STATE.data.data.by_region[r.id] || {};
          return {
            label: r.label, regionId: r.id, value: d.collection_pct || 0,
            sub: `$${fmtCurrency(d.total_delinquent)} delinquent`,
          };
        }),
        format: '%',
      },
    });
  }

  function openWorkOrderListModal(filter) {
    const b = currentBucket();
    let rows = b.wo_list || [];
    let subtitle = regionLabel(STATE.selectedRegion);
    if (filter === 'open') { rows = rows.filter(w => w.status_id === 2); subtitle = 'Open only · ' + subtitle; }
    else if (filter === 'closed') { rows = rows.filter(w => w.status_id === 3); subtitle = 'Closed · ' + subtitle; }
    else if (filter === 'pending') { rows = rows.filter(w => w.status_id === 1); subtitle = 'Pending · ' + subtitle; }
    else if (filter === 'hold') { rows = rows.filter(w => w.status_id === 4); subtitle = 'On Hold · ' + subtitle; }
    else if (filter === 'high') { rows = rows.filter(w => w.priority_id === 3); subtitle = 'High priority · ' + subtitle; }
    else if (filter && filter.startsWith('priority-')) {
      const p = parseInt(filter.split('-')[1], 10);
      rows = rows.filter(w => w.priority_id === p);
      subtitle = PRIORITY[p] + ' priority · ' + subtitle;
    }

    // Priority distribution from the full (unfiltered) list for context
    const allWos = b.wo_list || [];
    const priorityChart = [
      { label: 'Low', pid: 1 },
      { label: 'Medium', pid: 2 },
      { label: 'High', pid: 3 },
    ].map(p => {
      const items = allWos.filter(w => w.priority_id === p.pid);
      const open = items.filter(w => w.status_id !== 3).length;
      return { label: p.label, value: items.length, sub: `${open} still open` };
    });

    openModal({
      title: 'Work Orders',
      subtitle: `${rows.length} items · ${subtitle}`,
      tableConfig: {
        rows,
        columns: [
          { header: 'Description', render: r => r.description || '—' },
          { header: 'Address', render: r => r.address },
          { header: 'City', render: r => r.city },
          { header: 'Priority', render: r => priorityPill(r.priority_id) },
          { header: 'Status', render: r => statusPill(r.status_id, WO_STATUS, 'wo') },
          { header: 'Amount', cls: 'num', render: r => '$' + fmtCurrency(r.amount, true) },
          { header: 'Scheduled', render: r => fmtDate(r.scheduled) },
        ],
      },
      chartConfig: {
        title: `Priority distribution · ${allWos.length} total this period`,
        data: priorityChart,
        format: '',
      },
      byRegionConfig: {
        data: CONFIG.regions.map(r => {
          const d = STATE.data.data.by_region[r.id] || {};
          return {
            label: r.label, regionId: r.id, value: d.wo_total_this_period || 0,
            sub: `${fmtPct(d.wo_completion_pct)}% complete`,
          };
        }),
        format: '',
      },
    });
  }

  // Drill-down modal for the Applications tab. `filter` is one of:
  //   'all' | '30d' | 'screening' | 'approved' | 'converted'
  function openAptlyAppsModal(filter) {
    const all = aptlyFilteredCards();
    const m = aptlyComputeMetrics(all);
    const regionSub = STATE.aptly.selectedRegion === 'all'
      ? 'All regions' : aptlyRegionLabel(STATE.aptly.selectedRegion);

    let rows = all.slice();
    let subtitle = regionSub;
    const now = Date.now();

    if (filter === 'Nd' || filter === '30d') {
      const windowMs = STATE.daysBack * 86400000;
      rows = rows.filter(c => c.appCreated && (now - Date.parse(c.appCreated)) <= windowMs);
      subtitle = `Last ${STATE.daysBack} days · ${regionSub}`;
    } else if (filter === 'approved') {
      rows = rows.filter(c => c.appStatusIsApproved && !c.appCancelled);
      subtitle = `Approved · ${regionSub}`;
    } else if (filter === 'screening') {
      rows = rows.filter(c => {
        const u = c.appStatus?.uuid;
        return (u === 'pending-screening' || u === 'pending-decision') && !c.archived;
      });
      subtitle = `In screening · ${regionSub}`;
    } else if (filter === 'converted') {
      rows = rows.filter(aptlyConverted);
      subtitle = `Converted to lease · ${regionSub}`;
    } else {
      subtitle = `All applications · ${regionSub}`;
    }

    // Sort by appCreated descending so newest shows first
    rows.sort((a, b) => {
      const ta = a.appCreated ? Date.parse(a.appCreated) : 0;
      const tb = b.appCreated ? Date.parse(b.appCreated) : 0;
      return tb - ta;
    });

    const f = m.funnel;
    const funnelData = [
      { label: 'Applied',        value: f.applied,   sub: 'All applications' },
      { label: 'In Screening',   value: f.screening, sub: f.applied ? `${Math.round(f.screening / f.applied * 100)}% of applied` : '' },
      { label: 'Approved',       value: f.approved,  sub: f.applied ? `${Math.round(f.approved / f.applied * 100)}% of applied` : '' },
      { label: 'Converted',      value: f.converted, sub: f.approved ? `${Math.round(f.converted / f.approved * 100)}% of approved` : '' },
    ];

    openModal({
      title: 'Applications',
      subtitle: `${rows.length} items · ${subtitle}`,
      tableConfig: {
        rows,
        columns: [
          { header: 'Applicant', render: r => aptlyApplicantName(r) },
          { header: 'Property',  render: r => aptlyLocationName(r) },
          { header: 'Region',    render: r => aptlyRegionLabel(aptlyRegion(r)) },
          { header: 'Status',    render: r => aptlyStatusPill(r) },
          { header: 'Lease?',    render: r => aptlyConverted(r)
              ? el('span', { class: 'pill ok' }, 'YES')
              : el('span', { class: 'pill' }, 'NO') },
          { header: 'Submitted', render: r => fmtDate(r.appCreated) },
        ],
      },
      chartConfig: {
        title: `Conversion funnel · ${f.applied} total applications`,
        data: funnelData,
        format: '',
      },
      byRegionConfig: {
        data: m.regionRows.map(r => ({
          label: r.label, regionId: r.region, value: r.total,
          sub: `${fmtPct(r.approvalPct)}% approval · click to filter Applications`,
        })),
        format: '',
        // Aptly region IDs (e.g., "RZ: Sonoma") are not Rent Vine region IDs,
        // so we filter the Applications tab in-place rather than mutating the
        // global STATE.selectedRegion (which would corrupt the other tabs).
        onRowClick: (d) => {
          STATE.aptly.selectedRegion = d.regionId;
          renderApplicationsTab();
          closeModal();
        },
      },
    });
  }

  async function openTrendModal(metric, label, format, days = 90) {
    // Fetch the series (will use cache if available)
    const series = await fetchTrend(metric, days) || [];
    const rows = [...series].reverse().map(s => ({ date: s.date, value: s.value, extras: s.extras }));

    // Build a richer chart panel: latest value, change vs first, peak, average
    const values = series.map(s => s.value);
    const fmtV = v => format === '%' ? fmtPct(v) + '%' : format === '$' ? '$' + fmtCurrency(v) : fmtNum(Math.round(v));
    let chartData = [];
    if (values.length) {
      const first = values[0], last = values[values.length - 1];
      const peak = Math.max(...values), low = Math.min(...values);
      const avg = values.reduce((s, v) => s + v, 0) / values.length;
      const change = last - first;
      chartData = [
        { label: 'Latest', value: last, sub: fmtV(last) },
        { label: 'Period Average', value: avg, sub: fmtV(avg) },
        { label: 'Peak', value: peak, sub: fmtV(peak) },
        { label: 'Low', value: low, sub: fmtV(low) },
        { label: `Change vs ${days}d ago`, value: Math.abs(change), sub: `${change >= 0 ? '+' : '−'}${fmtV(Math.abs(change))}` },
      ];
    }

    openModal({
      title: `${label} · ${days}-Day Trend`,
      subtitle: regionLabel(STATE.selectedRegion),
      tableConfig: {
        rows,
        columns: [
          { header: 'Date', render: r => fmtDate(r.date) },
          { header: 'Value', cls: 'num', render: r => format === '%' ? fmtPct(r.value) + '%' : format === '$' ? '$' + fmtCurrency(r.value) : fmtNum(r.value) },
        ],
      },
      chartConfig: {
        title: `${days}-day summary statistics`,
        data: chartData,
        format: '',
      },
      byRegionConfig: {
        data: CONFIG.regions.map(r => {
          const d = STATE.data.data.by_region[r.id] || {};
          return { label: r.label, regionId: r.id, value: d[metric] || 0 };
        }),
        format,
      },
    });
  }

  // ===============================================================
  // Event wiring
  // ===============================================================

  $$('.nav-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      const id = tab.dataset.tab;
      STATE.activeTab = id;
      $$('.nav-tab').forEach(t => t.classList.toggle('active', t === tab));
      $$('.panel-view').forEach(p => p.classList.toggle('active', p.id === `view-${id}`));
      // Lazy-load the Aptly dataset the first time the user opens the
      // Applications tab. After that it's cached in STATE.aptly.cards.
      if (id === 'applications' && !STATE.aptly.cards && !STATE.aptly.loading) {
        loadApplicationsData(false);
      }
    });
  });

  $$('.modal-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      const id = tab.dataset.modalTab;
      $$('.modal-tab').forEach(t => t.classList.toggle('active', t === tab));
      $$('.modal-panel').forEach(p => p.classList.toggle('active', p.id === `modal-${id}`));
    });
  });

  $('#refreshBtn').addEventListener('click', () => {
    // Hard refresh — clear all caches and pull fresh from Rent Vine + Aptly.
    // Aptly fires regardless of active tab so server-side cache is rebuilt now;
    // the version token in loadApplicationsData prevents any stale prewarm
    // response from clobbering this fresh fetch.
    STATE.dataCache = {};
    STATE.trendCache = {};
    STATE.aptly.cards = null;
    STATE.aptly.error = null;
    load({ force: true });
    loadApplicationsData(true);
  });

  $('#rangeSelect').addEventListener('change', (e) => {
    STATE.daysBack = parseInt(e.target.value, 10) || 30;
    // Cached if we've seen this range before — instant. Only re-syncs the
    // first time a given range is selected.
    load();
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !$('#modal').hidden) closeModal();
  });

  window.RZ = { load, closeModal };

  load();
  // Pre-warm the Applications dataset in parallel with the main /api/kpis
  // call so the tab is instant on first click. Server caches for 10 min.
  loadApplicationsData(false);
})();
