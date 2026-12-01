-- Price alerts: once a day the store reads Scryfall's market prices (the
-- bulk default_cards file, which carries TCGplayer prices for every paper
-- printing) and tells staff about
--   * cards in our inventory whose market price rose by at least N% (5% by
--     default), and
--   * any Magic card whose market price rose by at least M% (10% by default),
-- compared with the price a set number of days earlier (7 by default).
-- See api/_lib/priceWatch.ts (the job), api/price-alerts/process.ts (daily
-- Vercel cron) and api/admin/price-alerts.ts (the admin Market Insights →
-- Price Alerts tab).
--
-- Storage-light on purpose: the day-by-day prices for ~100k printings are NOT
-- kept in Postgres. Each day's prices go to one gzipped file in the private
-- price-snapshots bucket (about 3 MB, the last 10 days kept), and only the
-- alerts themselves land in price_alerts (inventory alerts plus at most 500
-- market alerts per day, kept 14 days).
--
-- Same lockdown as photo_requests: staff can read; every write goes through
-- the API with the service_role key.
--
-- Also adds the 'price_alert' kind to staff push notifications (web push and
-- the iPhone app), keeping every kind that already exists, and turns it on
-- for devices that already have notifications enabled (owner asked to be
-- notified).

-- One row of settings, edited from the admin Price Alerts tab.
create table if not exists public.price_watch_settings (
  id boolean primary key default true check (id),
  inventory_enabled boolean not null default true,
  inventory_rise_pct smallint not null default 5
    check (inventory_rise_pct between 1 and 500),
  inventory_min_price_cents integer not null default 50
    check (inventory_min_price_cents between 0 and 10000000),
  market_enabled boolean not null default true,
  market_rise_pct smallint not null default 10
    check (market_rise_pct between 1 and 500),
  market_min_price_cents integer not null default 100
    check (market_min_price_cents between 0 and 10000000),
  -- Compare today's price with the price this many days earlier.
  lookback_days smallint not null default 7 check (lookback_days in (1, 7)),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);

comment on table public.price_watch_settings is
  'Price alert thresholds (single row). Written only by /api/admin/price-alerts (service_role); staff read-only via RLS.';

insert into public.price_watch_settings (id) values (true) on conflict (id) do nothing;

-- One row per Scryfall price day the job has checked (or tried to).
create table if not exists public.price_watch_runs (
  id uuid primary key default gen_random_uuid(),
  -- The day Scryfall's prices are from (date of the bulk file's updated_at,
  -- UTC). Unique: a day's prices are only ever checked once.
  price_date date not null unique,
  source_updated_at timestamptz not null,
  status text not null default 'running'
    check (status in ('running', 'completed', 'failed')),
  trigger text not null default 'schedule'
    check (trigger in ('schedule', 'manual')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  -- The earlier price day compared against (null on the very first check).
  baseline_date date,
  lookback_days smallint not null check (lookback_days between 1 and 30),
  printings_checked integer not null default 0 check (printings_checked >= 0),
  inventory_alerts integer not null default 0 check (inventory_alerts >= 0),
  market_alerts integer not null default 0 check (market_alerts >= 0),
  -- Market rises found before the per-day cap (market_alerts is what was kept).
  market_alerts_found integer not null default 0 check (market_alerts_found >= 0),
  -- The thresholds this check used, so old results stay explainable.
  settings jsonb not null default '{}'::jsonb,
  error text check (error is null or char_length(error) <= 1000)
);

comment on table public.price_watch_runs is
  'Daily market price checks (api/_lib/priceWatch.ts). Written only by the job (service_role); staff read-only via RLS.';

create index if not exists price_watch_runs_status_finished_at_idx
  on public.price_watch_runs (status, finished_at desc);

create table if not exists public.price_alerts (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.price_watch_runs (id) on delete cascade,
  scope text not null check (scope in ('inventory', 'market')),
  price_date date not null,
  baseline_date date not null,
  scryfall_id uuid not null,
  -- Inventory: the listing's finish (nonfoil, foil, etched, surge, …).
  -- Market: nonfoil, foil or etched — which Scryfall price rose.
  finish text not null check (char_length(finish) between 1 and 20),
  card_name text not null check (char_length(card_name) between 1 and 300),
  set_code text not null check (char_length(set_code) between 1 and 20),
  set_name text check (set_name is null or char_length(set_name) <= 200),
  collector_number text not null check (char_length(collector_number) between 1 and 20),
  rarity text check (rarity is null or char_length(rarity) <= 20),
  image_url text check (image_url is null or char_length(image_url) <= 500),
  baseline_cents integer not null check (baseline_cents > 0),
  current_cents integer not null,
  change_pct numeric not null check (change_pct > 0),
  -- Copies we had in stock when the alert was made (0 for most market rows),
  -- and what we were charging for them.
  in_stock_quantity integer not null default 0 check (in_stock_quantity >= 0),
  listed_min_cents integer check (listed_min_cents is null or listed_min_cents >= 0),
  listed_max_cents integer check (listed_max_cents is null or listed_max_cents >= 0),
  created_at timestamptz not null default now(),
  constraint price_alerts_rise_check check (current_cents > baseline_cents),
  constraint price_alerts_run_card_key unique (run_id, scope, scryfall_id, finish)
);

comment on table public.price_alerts is
  'Cards whose market price rose past the price_watch_settings thresholds. Written only by the price check job (service_role); staff read-only via RLS.';

create index if not exists price_alerts_scope_price_date_idx
  on public.price_alerts (scope, price_date desc);
create index if not exists price_alerts_card_idx
  on public.price_alerts (scryfall_id, finish, scope, price_date desc);

alter table public.price_watch_settings enable row level security;
alter table public.price_watch_runs enable row level security;
alter table public.price_alerts enable row level security;

drop policy if exists price_watch_settings_staff_select on public.price_watch_settings;
create policy price_watch_settings_staff_select
  on public.price_watch_settings for select to authenticated
  using ((select public.is_staff()));

drop policy if exists price_watch_runs_staff_select on public.price_watch_runs;
create policy price_watch_runs_staff_select
  on public.price_watch_runs for select to authenticated
  using ((select public.is_staff()));

drop policy if exists price_alerts_staff_select on public.price_alerts;
create policy price_alerts_staff_select
  on public.price_alerts for select to authenticated
  using ((select public.is_staff()));

revoke all on public.price_watch_settings from anon, authenticated;
revoke all on public.price_watch_runs from anon, authenticated;
revoke all on public.price_alerts from anon, authenticated;
grant select on public.price_watch_settings to authenticated;
grant select on public.price_watch_runs to authenticated;
grant select on public.price_alerts to authenticated;

-- Private bucket for the daily price files. Only the job (service_role)
-- reads and writes it, so there are no storage.objects policies.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'price-snapshots',
  'price-snapshots',
  false,
  20971520, -- 20 MB; a day's prices are about 3 MB gzipped
  array['application/gzip']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Push notification kinds: everything that exists today plus price_alert.
alter table public.staff_push_subscriptions
  drop constraint if exists staff_push_subscriptions_kinds_check;
alter table public.staff_push_subscriptions
  add constraint staff_push_subscriptions_kinds_check
  check (kinds <@ array['order', 'buying_lead', 'partner_lead', 'signup', 'offer_response', 'pickup', 'photo_request', 'sorting_request', 'trade', 'price_alert']::text[]);
alter table public.staff_push_subscriptions
  alter column kinds set default array['order', 'buying_lead', 'partner_lead', 'signup', 'offer_response', 'pickup', 'photo_request', 'sorting_request', 'trade', 'price_alert']::text[];
update public.staff_push_subscriptions
  set kinds = array_append(kinds, 'price_alert'), updated_at = now()
  where not ('price_alert' = any (kinds));

do $$
begin
  if to_regclass('public.staff_apns_devices') is not null then
    alter table public.staff_apns_devices
      drop constraint if exists staff_apns_devices_kinds_check;
    alter table public.staff_apns_devices
      add constraint staff_apns_devices_kinds_check
      check (kinds <@ array['order', 'buying_lead', 'partner_lead', 'signup', 'offer_response', 'pickup', 'photo_request', 'sorting_request', 'trade', 'price_alert']::text[]);
    alter table public.staff_apns_devices
      alter column kinds set default array['order', 'buying_lead', 'partner_lead', 'signup', 'offer_response', 'pickup', 'photo_request', 'sorting_request', 'trade', 'price_alert']::text[];
    update public.staff_apns_devices
      set kinds = array_append(kinds, 'price_alert'), updated_at = now()
      where not ('price_alert' = any (kinds));
  end if;
end$$;
