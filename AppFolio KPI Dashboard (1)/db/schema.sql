-- AppFolio KPI Dashboard — Replit Postgres schema
-- One database, many clients. Every row carries client_id; the API server
-- enforces scoping via the X-Client-Id header.
-- Apply with: npm run schema
--
-- Tables:
--   clients              one row per managed client (PM company / portfolio)
--   sync_runs            audit log of every AppFolio pull
--   rent_roll_units      live snapshot — one row per unit
--   work_orders          one row per WO  (upsert by wo_id)
--   rental_applications  one row per app (upsert by app_id)
--   lease_events         move-ins, move-outs, notices, renewals
--   lease_expirations    forward-looking lease end dates
--   delinquency_records  live snapshot — one row per delinquent occupancy
--   payments             one row per tenant payment
--   gl_entries           cash-flow income/expense line items
--   vendor_bills         AP detail
--   guest_cards          inquiry log
--
-- Plus aggregate views feeding headline tiles:
--   kpi_unit_counts, kpi_delinquency

-- ---------- Clients ----------
create table if not exists clients (
  client_id        text primary key,                 -- short slug like 'rental-zebra'
  name             text not null,
  appfolio_db      text not null,                    -- e.g. 'rentalzebra' (URL subdomain)
  api_client_id    text not null,                    -- AppFolio API client id
  api_client_secret text not null,
  property_groups  jsonb not null default '[]',      -- [{id:'pg1',label:'…',appfolio_id:34}]
  created_at       timestamptz not null default now()
);

-- ---------- Sync audit ----------
create table if not exists sync_runs (
  id            bigserial primary key,
  client_id     text references clients(client_id) on delete cascade,
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  endpoint      text not null,
  status        text not null,                       -- 'running','ok','error'
  rows_synced   int,
  error_message text
);
create index if not exists idx_sync_runs_client on sync_runs(client_id, started_at desc);

-- ---------- Live rent roll ----------
create table if not exists rent_roll_units (
  client_id          text references clients(client_id) on delete cascade,
  property_group_id  text not null default 'all',
  unit_id            text not null,
  property           text,
  unit               text,
  address            text,
  unit_type          text,
  bedrooms           int,
  sqft               int,
  status             text,
  tenant             text,
  rent               numeric,
  market_rent        numeric,
  lease_from         date,
  lease_to           date,
  days_vacant        int,
  synced_at          timestamptz not null default now(),
  primary key (client_id, unit_id)
);
create index if not exists idx_rru_client_pg on rent_roll_units(client_id, property_group_id);

-- ---------- Work orders ----------
create table if not exists work_orders (
  client_id          text references clients(client_id) on delete cascade,
  property_group_id  text not null default 'all',
  wo_id              text not null,
  created_date       date,
  completed_date     date,
  status             text,
  priority           text,
  type               text,
  category           text,
  description        text,
  property           text,
  unit               text,
  tenant             text,
  vendor             text,
  cost               numeric,
  synced_at          timestamptz not null default now(),
  primary key (client_id, wo_id)
);
create index if not exists idx_wo_client_pg on work_orders(client_id, property_group_id);
create index if not exists idx_wo_created on work_orders(client_id, created_date);
create index if not exists idx_wo_status  on work_orders(client_id, status);

-- ---------- Rental applications ----------
create table if not exists rental_applications (
  client_id          text references clients(client_id) on delete cascade,
  property_group_id  text not null default 'all',
  app_id             text not null,
  submitted_date     date,
  decided_date       date,
  status             text,
  applicant          text,
  property           text,
  unit               text,
  source             text,
  credit_score       int,
  monthly_income     numeric,
  requested_rent     numeric,
  synced_at          timestamptz not null default now(),
  primary key (client_id, app_id)
);
create index if not exists idx_apps_client_pg on rental_applications(client_id, property_group_id);
create index if not exists idx_apps_submitted on rental_applications(client_id, submitted_date);

-- ---------- Lease events ----------
create table if not exists lease_events (
  client_id          text references clients(client_id) on delete cascade,
  property_group_id  text not null default 'all',
  event_id           text not null,
  event_type         text not null,
  event_date         date,
  notice_date        date,
  lease_start        date,
  lease_end          date,
  tenant             text,
  property           text,
  unit               text,
  rent               numeric,
  synced_at          timestamptz not null default now(),
  primary key (client_id, event_id, event_type)
);
create index if not exists idx_le_client_type_date on lease_events(client_id, event_type, event_date);
create index if not exists idx_le_client_pg on lease_events(client_id, property_group_id);

-- ---------- Lease expirations ----------
create table if not exists lease_expirations (
  client_id          text references clients(client_id) on delete cascade,
  property_group_id  text not null default 'all',
  lease_id           text not null,
  lease_end          date,
  days_until         int,
  tenant             text,
  property           text,
  unit               text,
  current_rent       numeric,
  market_rent        numeric,
  months_at_property int,
  renewal_status     text,
  synced_at          timestamptz not null default now(),
  primary key (client_id, lease_id)
);
create index if not exists idx_lexp_client_pg on lease_expirations(client_id, property_group_id);
create index if not exists idx_lexp_days on lease_expirations(client_id, days_until);

-- ---------- Delinquency ----------
create table if not exists delinquency_records (
  client_id          text references clients(client_id) on delete cascade,
  property_group_id  text not null default 'all',
  occupancy_id       text not null,
  tenant             text,
  property           text,
  unit               text,
  days_late          int,
  balance            numeric,
  bucket_0_30        numeric default 0,
  bucket_31_60       numeric default 0,
  bucket_61_90       numeric default 0,
  bucket_90_plus     numeric default 0,
  last_payment_date  date,
  monthly_rent       numeric,
  synced_at          timestamptz not null default now(),
  primary key (client_id, occupancy_id)
);
create index if not exists idx_del_client_pg on delinquency_records(client_id, property_group_id);

-- ---------- Payments ----------
create table if not exists payments (
  client_id          text references clients(client_id) on delete cascade,
  property_group_id  text not null default 'all',
  payment_id         text not null,
  payment_date       date,
  tenant             text,
  property           text,
  unit               text,
  amount             numeric,
  method             text,
  type               text,
  synced_at          timestamptz not null default now(),
  primary key (client_id, payment_id)
);
create index if not exists idx_pay_client_pg on payments(client_id, property_group_id);
create index if not exists idx_pay_date on payments(client_id, payment_date);

-- ---------- GL entries ----------
create table if not exists gl_entries (
  client_id          text references clients(client_id) on delete cascade,
  property_group_id  text not null default 'all',
  entry_id           text not null,
  posting_date       date,
  kind               text,
  category           text,
  account_code       text,
  property           text,
  unit               text,
  vendor             text,
  amount             numeric,
  synced_at          timestamptz not null default now(),
  primary key (client_id, entry_id)
);
create index if not exists idx_gl_client_pg on gl_entries(client_id, property_group_id);
create index if not exists idx_gl_date_kind on gl_entries(client_id, posting_date, kind);

-- ---------- Vendor bills ----------
create table if not exists vendor_bills (
  client_id          text references clients(client_id) on delete cascade,
  property_group_id  text not null default 'all',
  bill_id            text not null,
  posting_date       date,
  due_date           date,
  vendor             text,
  category           text,
  property           text,
  amount             numeric,
  paid               boolean default false,
  synced_at          timestamptz not null default now(),
  primary key (client_id, bill_id)
);
create index if not exists idx_vb_client_pg on vendor_bills(client_id, property_group_id);

-- ---------- Guest cards ----------
create table if not exists guest_cards (
  client_id          text references clients(client_id) on delete cascade,
  property_group_id  text not null default 'all',
  guest_card_id      text not null,
  inquiry_date       date,
  prospect           text,
  property           text,
  unit_type          text,
  source             text,
  status             text,
  synced_at          timestamptz not null default now(),
  primary key (client_id, guest_card_id)
);
create index if not exists idx_gc_client_pg on guest_cards(client_id, property_group_id);

-- ---------- Aggregate views ----------
create or replace view kpi_unit_counts as
with unit_pg as (
  select client_id, property_group_id, status, tenant, rent, days_vacant
  from rent_roll_units
  union all
  select client_id, 'all'::text as property_group_id, status, tenant, rent, days_vacant
  from rent_roll_units
)
select
  client_id,
  property_group_id,
  count(*)                                                                      as total,
  count(*) filter (where tenant is not null)                                    as occupied,
  count(*) filter (where status = 'Vacant-Unrented')                            as vacant_unrented,
  count(*) filter (where status like 'Vacant-Rented%')                          as vacant_rented,
  count(*) filter (where status = 'Evict')                                      as active_evictions,
  coalesce(round(avg(rent) filter (where tenant is not null)), 0)               as avg_rent,
  coalesce(round(avg(days_vacant) filter (where status like 'Vacant%')), 0)     as avg_days_vacant
from unit_pg
group by client_id, property_group_id;

create or replace view kpi_delinquency as
with del_pg as (
  select client_id, property_group_id, balance, bucket_0_30, bucket_31_60, bucket_61_90, bucket_90_plus
  from delinquency_records
  union all
  select client_id, 'all'::text, balance, bucket_0_30, bucket_31_60, bucket_61_90, bucket_90_plus
  from delinquency_records
)
select
  client_id,
  property_group_id,
  count(*)                                              as count_tenants,
  coalesce(sum(balance), 0)                             as total,
  coalesce(sum(bucket_0_30), 0)                         as bucket_0_30,
  coalesce(sum(bucket_31_60 + bucket_61_90 + bucket_90_plus), 0)
                                                        as bucket_30_plus
from del_pg
group by client_id, property_group_id;
