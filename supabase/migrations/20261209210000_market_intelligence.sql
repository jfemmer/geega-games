-- Market Intelligence (experimental): daily MTG price predictions, recorded
-- before their outcome is known, then checked 1, 2, 3, 7, 14, 30 and 60 days
-- later against a matched random control group and a plain price-momentum
-- strategy, with a simulated buy/sell for every prediction.
--
-- The job is api/_lib/marketIntel.ts (daily Vercel cron
-- /api/market-intel/process); the owner-only admin pages read through
-- /api/admin/market-intel. Nothing here touches prices, listings, inventory
-- or purchases: every table is new and only the service_role key can read or
-- write any of it (no grants to anon or authenticated, RLS on, no policies),
-- so none of it is reachable from the storefront or the public API.
--
-- Storage-light on purpose (the database is on Supabase's free plan, near its
-- 500 MB quota): the 35-day price history for ~100k printings lives in one
-- gzipped file in the private price-snapshots bucket (market-intel/), not
-- here. These tables hold only the experiment's own records — tens of rows a
-- day — plus a compact daily price path for the cards under test.
--
-- Permanence: predictions, checkpoint results, simulated trades and model
-- versions can't be updated, deleted or truncated (trigger
-- mi_forbid_change). The database, not the job, stamps recorded_at, works
-- out each prediction's target and a SHA-256 commitment over its terms,
-- decides each checkpoint's result from the recorded entry and target, and
-- computes every simulated trade's fees and cash. A prediction can only be
-- recorded for the latest price day (or the one before), so the record can't
-- be backfilled after the fact.
--
-- Safe to run twice. Undo: supabase/rollbacks/20261209210000_market_intelligence.down.sql

/* ------------------------------------------------------------------ *
 * Tables
 * ------------------------------------------------------------------ */

-- One row of settings, edited on the admin Market Intelligence → Settings page.
create table if not exists public.mi_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default true,
  -- Model terms. Changing one starts a new model version from the next run.
  min_price_cents integer not null default 500
    check (min_price_cents between 25 and 1000000),
  target_rise_pct smallint not null default 20
    check (target_rise_pct between 5 and 200),
  predictions_per_day smallint not null default 20
    check (predictions_per_day between 1 and 50),
  -- Cost assumptions for profit math. Each simulated buy keeps the ones it
  -- was made with, so changing these never rewrites earlier results.
  -- Defaults: TCGplayer Level 1-4 seller, 10.75% commission + 2.5% + $0.30
  -- processing (fees as of Feb 10, 2026).
  sell_fee_pct numeric(5, 2) not null default 13.25
    check (sell_fee_pct between 0 and 50),
  sell_fee_fixed_cents integer not null default 30
    check (sell_fee_fixed_cents between 0 and 1000),
  ship_out_cents integer not null default 100
    check (ship_out_cents between 0 and 2000),
  buy_ship_cents integer not null default 100
    check (buy_ship_cents between 0 and 2000),
  min_margin_pct smallint not null default 15
    check (min_margin_pct between 0 and 200),
  -- Purchase-price sources for Inventory Opportunities.
  use_cardkingdom boolean not null default true,
  use_tcgcsv boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);

comment on table public.mi_settings is
  'Market Intelligence settings (single row). service_role only; edited through /api/admin/market-intel.';

insert into public.mi_settings (id) values (true) on conflict (id) do nothing;

-- The exact rules behind each strategy's predictions. Never changed: new
-- rules (or new settings) make a new row.
create table if not exists public.mi_model_versions (
  id integer generated always as identity primary key,
  strategy text not null check (strategy in ('model', 'momentum', 'control')),
  code text not null check (char_length(code) between 1 and 40),
  params jsonb not null,
  params_hash text not null check (params_hash ~ '^[0-9a-f]{64}$'),
  description text check (description is null or char_length(description) <= 500),
  created_at timestamptz not null default now(),
  constraint mi_model_versions_key unique (strategy, code, params_hash)
);

comment on table public.mi_model_versions is
  'Market Intelligence model versions: strategy + code version + the parameters used. Permanent. service_role only.';

-- One row per Scryfall price day the job has run (or tried to).
create table if not exists public.mi_runs (
  id bigint generated always as identity primary key,
  price_date date not null unique,
  source_updated_at timestamptz,
  status text not null default 'running'
    check (status in ('running', 'completed', 'failed')),
  trigger text not null default 'schedule'
    check (trigger in ('schedule', 'manual', 'preview')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  attempts smallint not null default 1 check (attempts >= 1),
  history_days smallint check (history_days is null or history_days >= 0),
  printings_checked integer check (printings_checked is null or printings_checked >= 0),
  model_predictions integer not null default 0 check (model_predictions >= 0),
  momentum_predictions integer not null default 0 check (momentum_predictions >= 0),
  control_predictions integer not null default 0 check (control_predictions >= 0),
  evaluations_recorded integer not null default 0 check (evaluations_recorded >= 0),
  exits_recorded integer not null default 0 check (exits_recorded >= 0),
  sourcing_status text not null default 'pending'
    check (sourcing_status in ('pending', 'completed', 'partial', 'skipped', 'failed')),
  sourcing_note text check (sourcing_note is null or char_length(sourcing_note) <= 1000),
  -- SHA-256 over the day's prediction commitments, in id order.
  predictions_digest text check (predictions_digest is null or predictions_digest ~ '^[0-9a-f]{64}$'),
  stats jsonb not null default '{}'::jsonb,
  error text check (error is null or char_length(error) <= 1000)
);

comment on table public.mi_runs is
  'Market Intelligence daily runs (api/_lib/marketIntel.ts). service_role only.';

create table if not exists public.mi_predictions (
  id bigint generated always as identity primary key,
  run_id bigint not null references public.mi_runs (id) on delete restrict,
  model_version_id integer not null references public.mi_model_versions (id) on delete restrict,
  strategy text not null check (strategy in ('model', 'momentum', 'control')),
  -- The Scryfall price day the prediction was made from.
  price_date date not null,
  -- Set by the database at insert (mi_predictions_stamp), never by the job.
  recorded_at timestamptz not null default now(),
  scryfall_id uuid not null,
  -- Which Scryfall (TCGplayer market) price: usd, usd_foil or usd_etched.
  finish text not null check (finish in ('nonfoil', 'foil', 'etched')),
  oracle_id uuid,
  card_name text not null check (char_length(card_name) between 1 and 300),
  set_code text not null check (char_length(set_code) between 1 and 20),
  set_name text check (set_name is null or char_length(set_name) <= 200),
  collector_number text not null check (char_length(collector_number) between 1 and 20),
  rarity text check (rarity is null or char_length(rarity) <= 20),
  tcgplayer_id integer check (tcgplayer_id is null or tcgplayer_id > 0),
  entry_cents integer not null check (entry_cents > 0),
  -- The claim: at least target_pct above entry at a checkpoint within window_days.
  target_pct smallint not null check (target_pct between 1 and 500),
  target_cents integer not null,
  window_days smallint not null check (window_days between 1 and 365),
  -- pre_spike: still early when predicted; in_spike: already jumping.
  stage text not null check (stage in ('pre_spike', 'in_spike')),
  score numeric(6, 2),
  features jsonb not null default '{}'::jsonb,
  -- Control picks: the model prediction this card was matched to.
  matched_to bigint references public.mi_predictions (id) on delete restrict,
  commitment text not null check (commitment ~ '^[0-9a-f]{64}$'),
  constraint mi_predictions_target_check check (target_cents > entry_cents),
  constraint mi_predictions_match_check check ((strategy = 'control') = (matched_to is not null)),
  constraint mi_predictions_day_key unique (price_date, strategy, scryfall_id, finish)
);

comment on table public.mi_predictions is
  'Market Intelligence predictions (model, momentum baseline, matched control). Permanent: no updates or deletes. service_role only.';

create index if not exists mi_predictions_strategy_date_idx
  on public.mi_predictions (strategy, price_date desc);
create index if not exists mi_predictions_card_idx
  on public.mi_predictions (scryfall_id, finish, strategy, price_date desc);
create index if not exists mi_predictions_run_idx on public.mi_predictions (run_id);
create index if not exists mi_predictions_matched_idx
  on public.mi_predictions (matched_to) where matched_to is not null;

-- What each prediction's card was worth at each checkpoint.
create table if not exists public.mi_evaluations (
  prediction_id bigint not null references public.mi_predictions (id) on delete restrict,
  horizon_days smallint not null check (horizon_days in (1, 2, 3, 7, 14, 30, 60)),
  target_date date not null,
  -- The first day on or after target_date with a price (a missed day is
  -- checked on the next one). observed_cents null: no price for 7+ days.
  observed_date date not null,
  observed_cents integer check (observed_cents is null or observed_cents > 0),
  change_pct numeric(9, 2),
  hit_target boolean not null,
  evaluated_at timestamptz not null default now(),
  primary key (prediction_id, horizon_days),
  constraint mi_evaluations_dates_check check (observed_date >= target_date)
);

comment on table public.mi_evaluations is
  'Market Intelligence checkpoint results (1/2/3/7/14/30/60 days). Permanent. service_role only.';

-- One simulated buy per prediction (at entry, at the market price) and one
-- sell when its exit rule fires: take profit the first day inside the window
-- the price would sell for at least the minimum margin after every fee and
-- shipping both ways; otherwise sell when the window closes. Profit is about
-- money, not the prediction: a prediction can hit its target and still not
-- be worth trading on.
create table if not exists public.mi_simulated_trades (
  id bigint generated always as identity primary key,
  prediction_id bigint not null references public.mi_predictions (id) on delete restrict,
  side text not null check (side in ('buy', 'sell')),
  trade_date date not null,
  price_cents integer not null check (price_cents > 0),
  quantity smallint not null default 1 check (quantity between 1 and 100),
  fees_cents integer not null default 0 check (fees_cents >= 0),
  shipping_cents integer not null default 0 check (shipping_cents >= 0),
  -- Buy: minus (price x quantity + shipping). Sell: price x quantity - fees - shipping.
  cash_cents integer not null,
  reason text not null check (reason in ('entry', 'take_profit', 'time_exit', 'no_price')),
  assumptions jsonb not null default '{}'::jsonb,
  recorded_at timestamptz not null default now(),
  constraint mi_simulated_trades_side_key unique (prediction_id, side),
  constraint mi_simulated_trades_entry_check check ((side = 'buy') = (reason = 'entry'))
);

comment on table public.mi_simulated_trades is
  'Market Intelligence simulated trades (no real money). Permanent. service_role only.';

-- Daily market price of each card under test, as one compact array per
-- printing + finish: market_cents[1] is start_date, [2] the next day, and so
-- on (null = no price that day). Kept 180 days after a card's last check.
create table if not exists public.mi_price_observations (
  scryfall_id uuid not null,
  finish text not null check (finish in ('nonfoil', 'foil', 'etched')),
  start_date date not null,
  last_date date not null,
  market_cents integer[] not null,
  updated_at timestamptz not null default now(),
  primary key (scryfall_id, finish),
  constraint mi_price_observations_length_check check (cardinality(market_cents) between 1 and 400),
  constraint mi_price_observations_dates_check check (last_date >= start_date)
);

comment on table public.mi_price_observations is
  'Market Intelligence daily price observations for the cards under test (array per printing+finish). service_role only.';

/* ------------------------------------------------------------------ *
 * Permanence and stamping
 * ------------------------------------------------------------------ */

-- "Today" in UTC. Tests may pin it with: set mi.today = 'YYYY-MM-DD'.
create or replace function public.mi_today()
returns date
language sql
stable
set search_path = public
as $$
  select coalesce(nullif(current_setting('mi.today', true), '')::date, (now() at time zone 'utc')::date)
$$;

create or replace function public.mi_forbid_change()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception '% rows are a permanent record and can''t be changed or deleted', tg_table_name
    using errcode = '42501';
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array['mi_model_versions', 'mi_predictions', 'mi_evaluations', 'mi_simulated_trades'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_permanent', t);
    execute format(
      'create trigger %I before update or delete on public.%I for each row execute function public.mi_forbid_change()',
      t || '_permanent', t);
    execute format('drop trigger if exists %I on public.%I', t || '_no_truncate', t);
    execute format(
      'create trigger %I before truncate on public.%I for each statement execute function public.mi_forbid_change()',
      t || '_no_truncate', t);
  end loop;
end$$;

-- Model versions: the hash is always over the stored parameters.
create or replace function public.mi_model_versions_stamp()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.params_hash := encode(sha256(convert_to(new.params::text, 'utf8')), 'hex');
  new.created_at := now();
  return new;
end;
$$;

drop trigger if exists mi_model_versions_stamp on public.mi_model_versions;
create trigger mi_model_versions_stamp
  before insert on public.mi_model_versions
  for each row execute function public.mi_model_versions_stamp();

-- Predictions: stamped with the real time, target worked out here, the
-- commitment hashed over the terms, and only for the latest price day.
create or replace function public.mi_predictions_stamp()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_strategy text;
begin
  if new.price_date < public.mi_today() - 1 or new.price_date > public.mi_today() then
    raise exception 'A prediction can only be recorded for the latest price day (got %).', new.price_date
      using errcode = '22023';
  end if;
  select strategy into v_strategy from public.mi_model_versions where id = new.model_version_id;
  if v_strategy is distinct from new.strategy then
    raise exception 'Model version % is not a % version.', new.model_version_id, new.strategy
      using errcode = '22023';
  end if;
  if new.matched_to is not null and not exists (
    select 1 from public.mi_predictions m
    where m.id = new.matched_to and m.strategy = 'model' and m.price_date = new.price_date
  ) then
    raise exception 'A control pick must match a model prediction from the same day.' using errcode = '22023';
  end if;
  new.recorded_at := now();
  new.target_cents := ceil(new.entry_cents * (100 + new.target_pct) / 100.0)::integer;
  if new.target_cents <= new.entry_cents then
    new.target_cents := new.entry_cents + 1;
  end if;
  new.commitment := encode(sha256(convert_to(concat_ws('|',
    'mi-v1', new.strategy, new.model_version_id, new.price_date, new.scryfall_id, new.finish,
    new.entry_cents, new.target_pct, new.target_cents, new.window_days, new.stage,
    coalesce(new.score::text, ''), coalesce(new.matched_to::text, ''),
    to_char(new.recorded_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  ), 'utf8')), 'hex');
  return new;
end;
$$;

drop trigger if exists mi_predictions_stamp on public.mi_predictions;
create trigger mi_predictions_stamp
  before insert on public.mi_predictions
  for each row execute function public.mi_predictions_stamp();

-- Checkpoint results: the database decides change and hit from the recorded
-- prediction, and only for a day that has actually happened.
create or replace function public.mi_evaluations_stamp()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  p public.mi_predictions%rowtype;
begin
  select * into p from public.mi_predictions where id = new.prediction_id;
  if not found then
    raise exception 'Unknown prediction %.', new.prediction_id using errcode = '23503';
  end if;
  new.target_date := p.price_date + new.horizon_days;
  if new.observed_date < new.target_date or new.observed_date > public.mi_today() then
    raise exception 'Checkpoint % for prediction % can''t use a price from %.', new.horizon_days, p.id, new.observed_date
      using errcode = '22023';
  end if;
  if new.observed_cents is null then
    new.change_pct := null;
    new.hit_target := false;
  else
    new.change_pct := round((new.observed_cents - p.entry_cents) * 100.0 / p.entry_cents, 2);
    new.hit_target := new.observed_cents >= p.target_cents;
  end if;
  new.evaluated_at := now();
  return new;
end;
$$;

drop trigger if exists mi_evaluations_stamp on public.mi_evaluations;
create trigger mi_evaluations_stamp
  before insert on public.mi_evaluations
  for each row execute function public.mi_evaluations_stamp();

-- Simulated trades: money worked out here from the buy's own assumptions.
create or replace function public.mi_simulated_trades_stamp()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  p public.mi_predictions%rowtype;
  b public.mi_simulated_trades%rowtype;
  v_gross integer;
begin
  select * into p from public.mi_predictions where id = new.prediction_id;
  if not found then
    raise exception 'Unknown prediction %.', new.prediction_id using errcode = '23503';
  end if;
  v_gross := new.price_cents * new.quantity;
  if new.side = 'buy' then
    if new.trade_date <> p.price_date or new.price_cents <> p.entry_cents then
      raise exception 'A simulated buy is at the prediction''s entry day and price.' using errcode = '22023';
    end if;
    new.fees_cents := 0;
    new.shipping_cents := coalesce((new.assumptions ->> 'buy_ship_cents')::integer, 0) * new.quantity;
    new.cash_cents := -(v_gross + new.shipping_cents);
  else
    select * into b from public.mi_simulated_trades where prediction_id = new.prediction_id and side = 'buy';
    if not found then
      raise exception 'No simulated buy for prediction %.', new.prediction_id using errcode = '22023';
    end if;
    if new.trade_date <= b.trade_date or new.trade_date > public.mi_today() then
      raise exception 'A simulated sell must come after its buy and not in the future.' using errcode = '22023';
    end if;
    new.quantity := b.quantity;
    v_gross := new.price_cents * new.quantity;
    new.assumptions := b.assumptions;
    new.fees_cents := round(v_gross * coalesce((b.assumptions ->> 'sell_fee_pct')::numeric, 0) / 100.0)::integer
      + coalesce((b.assumptions ->> 'sell_fee_fixed_cents')::integer, 0);
    new.shipping_cents := coalesce((b.assumptions ->> 'ship_out_cents')::integer, 0);
    new.cash_cents := v_gross - new.fees_cents - new.shipping_cents;
  end if;
  new.recorded_at := now();
  return new;
end;
$$;

drop trigger if exists mi_simulated_trades_stamp on public.mi_simulated_trades;
create trigger mi_simulated_trades_stamp
  before insert on public.mi_simulated_trades
  for each row execute function public.mi_simulated_trades_stamp();

-- The lowest price one copy can sell for and still return `cost_cents` (what
-- the buy cost, shipping included) plus the minimum margin, after the selling
-- fee, the fixed fee and shipping it out.
create or replace function public.mi_profit_price(cost_cents integer, a jsonb)
returns integer
language sql
immutable
set search_path = public
as $$
  select ceil(
    (cost_cents * (1 + coalesce((a ->> 'min_margin_pct')::numeric, 0) / 100.0)
      + coalesce((a ->> 'sell_fee_fixed_cents')::integer, 0)
      + coalesce((a ->> 'ship_out_cents')::integer, 0))
    / greatest(1 - coalesce((a ->> 'sell_fee_pct')::numeric, 0) / 100.0, 0.01)
  )::integer
$$;

/* ------------------------------------------------------------------ *
 * Results view
 * ------------------------------------------------------------------ */

-- Each prediction with its checkpoints, outcome and simulated trade.
--   hit            reached the target at a checkpoint inside the window, and
--                  the latest checkpoint is still at or above it
--   rose_then_fell reached the target inside the window, then a later
--                  checkpoint fell back below it
--   failed         the window closed without reaching the target
--   pending        still inside the window, target not reached yet
create or replace view public.mi_prediction_results
with (security_invoker = true)
as
select
  p.*,
  ev.checkpoints,
  ev.latest_horizon,
  ev.latest_change_pct,
  ev.best_change_pct,
  ev.first_hit_horizon,
  case
    when ev.first_hit_horizon is not null and ev.latest_horizon > ev.first_hit_horizon and not ev.latest_hit
      then 'rose_then_fell'
    when ev.first_hit_horizon is not null then 'hit'
    when ev.window_done then 'failed'
    else 'pending'
  end as outcome,
  coalesce(ev.final, false) as final,
  buy.cash_cents as buy_cash_cents,
  public.mi_profit_price(-buy.cash_cents, buy.assumptions) as profit_price_cents,
  sell.trade_date as sell_date,
  sell.price_cents as sell_price_cents,
  sell.cash_cents as sell_cash_cents,
  sell.reason as sell_reason,
  case when sell.id is not null then buy.cash_cents + sell.cash_cents end as net_cents,
  obs.last_cents,
  obs.last_date
from public.mi_predictions p
left join lateral (
  select
    jsonb_object_agg(e.horizon_days::text, jsonb_build_object(
      'date', e.observed_date, 'cents', e.observed_cents, 'change_pct', e.change_pct, 'hit', e.hit_target
    )) as checkpoints,
    max(e.horizon_days) as latest_horizon,
    (array_agg(e.change_pct order by e.horizon_days desc))[1] as latest_change_pct,
    (array_agg(e.hit_target order by e.horizon_days desc))[1] as latest_hit,
    max(e.change_pct) as best_change_pct,
    min(e.horizon_days) filter (where e.hit_target and e.horizon_days <= p.window_days) as first_hit_horizon,
    bool_or(e.horizon_days >= p.window_days) as window_done,
    bool_or(e.horizon_days = 60) as final
  from public.mi_evaluations e
  where e.prediction_id = p.id
) ev on true
left join public.mi_simulated_trades buy on buy.prediction_id = p.id and buy.side = 'buy'
left join public.mi_simulated_trades sell on sell.prediction_id = p.id and sell.side = 'sell'
left join lateral (
  select o.market_cents[o.last_date - o.start_date + 1] as last_cents, o.last_date
  from public.mi_price_observations o
  where o.scryfall_id = p.scryfall_id and o.finish = p.finish
) obs on true;

comment on view public.mi_prediction_results is
  'Market Intelligence predictions with checkpoints, outcome, simulated trade and latest price. service_role only.';

/* ------------------------------------------------------------------ *
 * Job functions (service_role only; one jsonb in, jsonb out)
 * ------------------------------------------------------------------ */

create or replace function public.mi_get_settings(p jsonb default '{}'::jsonb)
returns jsonb
language sql
stable
set search_path = public
as $$
  select to_jsonb(s) from public.mi_settings s where s.id
$$;

create or replace function public.mi_save_settings(p jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  s jsonb := coalesce(p -> 'settings', '{}'::jsonb);
begin
  update public.mi_settings set
    enabled = coalesce((s ->> 'enabled')::boolean, enabled),
    min_price_cents = coalesce((s ->> 'min_price_cents')::integer, min_price_cents),
    target_rise_pct = coalesce((s ->> 'target_rise_pct')::smallint, target_rise_pct),
    predictions_per_day = coalesce((s ->> 'predictions_per_day')::smallint, predictions_per_day),
    sell_fee_pct = coalesce((s ->> 'sell_fee_pct')::numeric, sell_fee_pct),
    sell_fee_fixed_cents = coalesce((s ->> 'sell_fee_fixed_cents')::integer, sell_fee_fixed_cents),
    ship_out_cents = coalesce((s ->> 'ship_out_cents')::integer, ship_out_cents),
    buy_ship_cents = coalesce((s ->> 'buy_ship_cents')::integer, buy_ship_cents),
    min_margin_pct = coalesce((s ->> 'min_margin_pct')::smallint, min_margin_pct),
    use_cardkingdom = coalesce((s ->> 'use_cardkingdom')::boolean, use_cardkingdom),
    use_tcgcsv = coalesce((s ->> 'use_tcgcsv')::boolean, use_tcgcsv),
    updated_at = now(),
    updated_by = coalesce(nullif(p ->> 'updated_by', '')::uuid, updated_by)
  where id;
  return public.mi_get_settings('{}'::jsonb);
end;
$$;

-- Claims a price day: run it, retry only its purchase-price step, or skip.
create or replace function public.mi_claim_run(p jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_date date := (p ->> 'price_date')::date;
  v_trigger text := coalesce(p ->> 'trigger', 'schedule');
  v_stale interval := make_interval(mins => coalesce((p ->> 'stale_minutes')::integer, 10));
  r public.mi_runs%rowtype;
begin
  if v_date is null then
    raise exception 'price_date is required.' using errcode = '22023';
  end if;
  insert into public.mi_runs (price_date, source_updated_at, trigger)
  values (v_date, (p ->> 'source_updated_at')::timestamptz, v_trigger)
  on conflict (price_date) do nothing
  returning * into r;
  if found then
    return jsonb_build_object('action', 'run', 'run_id', r.id);
  end if;

  select * into r from public.mi_runs where price_date = v_date for update;
  if r.status = 'completed' then
    if coalesce((p ->> 'retry_sourcing')::boolean, false) and r.sourcing_status in ('failed', 'skipped', 'partial') then
      return jsonb_build_object('action', 'sourcing_only', 'run_id', r.id);
    end if;
    return jsonb_build_object('action', 'skip', 'reason', 'already_done', 'run_id', r.id);
  end if;
  if r.status = 'running' and r.started_at > now() - v_stale then
    return jsonb_build_object('action', 'skip', 'reason', 'in_progress', 'run_id', r.id);
  end if;
  update public.mi_runs set
    status = 'running',
    trigger = v_trigger,
    started_at = now(),
    finished_at = null,
    error = null,
    attempts = attempts + 1,
    source_updated_at = coalesce((p ->> 'source_updated_at')::timestamptz, source_updated_at)
  where id = r.id;
  return jsonb_build_object('action', 'run', 'run_id', r.id, 'retry', true);
end;
$$;

create or replace function public.mi_finish_run(p jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_id bigint := (p ->> 'run_id')::bigint;
  r public.mi_runs%rowtype;
begin
  update public.mi_runs set
    status = coalesce(p ->> 'status', status),
    finished_at = case when p ? 'status' and p ->> 'status' <> 'running' then now() else finished_at end,
    history_days = coalesce((p ->> 'history_days')::smallint, history_days),
    printings_checked = coalesce((p ->> 'printings_checked')::integer, printings_checked),
    evaluations_recorded = coalesce((p ->> 'evaluations_recorded')::integer, evaluations_recorded),
    exits_recorded = coalesce((p ->> 'exits_recorded')::integer, exits_recorded),
    sourcing_status = coalesce(p ->> 'sourcing_status', sourcing_status),
    sourcing_note = case when p ? 'sourcing_note' then left(p ->> 'sourcing_note', 1000) else sourcing_note end,
    stats = case when p ? 'stats' then stats || (p -> 'stats') else stats end,
    error = case when p ? 'error' then left(p ->> 'error', 1000) else error end
  where id = v_id
  returning * into r;
  if not found then
    raise exception 'Unknown run %.', v_id using errcode = '22023';
  end if;
  return to_jsonb(r);
end;
$$;

-- The id of the version for these rules, made on first use.
create or replace function public.mi_model_version(p jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_id integer;
  v_hash text := encode(sha256(convert_to((p -> 'params')::text, 'utf8')), 'hex');
begin
  if p ->> 'strategy' is null or p ->> 'code' is null or p -> 'params' is null then
    raise exception 'strategy, code and params are required.' using errcode = '22023';
  end if;
  select id into v_id from public.mi_model_versions
  where strategy = p ->> 'strategy' and code = p ->> 'code' and params_hash = v_hash;
  if v_id is null then
    insert into public.mi_model_versions (strategy, code, params, params_hash, description)
    values (p ->> 'strategy', p ->> 'code', p -> 'params', v_hash, left(p ->> 'description', 500))
    on conflict (strategy, code, params_hash) do nothing
    returning id into v_id;
    if v_id is null then
      select id into v_id from public.mi_model_versions
      where strategy = p ->> 'strategy' and code = p ->> 'code' and params_hash = v_hash;
    end if;
  end if;
  return jsonb_build_object('id', v_id, 'params_hash', v_hash);
end;
$$;

-- Cards already predicted since a date (per strategy), for cooldowns.
create or replace function public.mi_recent_keys(p jsonb)
returns jsonb
language sql
stable
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'strategy', strategy, 'scryfall_id', scryfall_id, 'finish', finish, 'price_date', price_date
  )), '[]'::jsonb)
  from public.mi_predictions
  where price_date >= (p ->> 'since')::date
$$;

-- Records one day's predictions and their simulated buys, all at once. A day
-- that already has predictions is never added to (a retried run can't change
-- what was predicted).
create or replace function public.mi_record_predictions(p jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_run bigint := (p ->> 'run_id')::bigint;
  v_date date;
  v_existing integer;
  v_assumptions jsonb := coalesce(p -> 'assumptions', '{}'::jsonb);
  v_model integer;
  v_momentum integer;
  v_control integer;
  v_digest text;
begin
  select price_date into v_date from public.mi_runs where id = v_run;
  if v_date is null then
    raise exception 'Unknown run %.', v_run using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('mi_record_predictions:' || v_date::text));

  select count(*) into v_existing from public.mi_predictions where price_date = v_date;
  if v_existing > 0 then
    return jsonb_build_object('recorded', 0, 'existing', v_existing);
  end if;

  insert into public.mi_predictions (
    run_id, model_version_id, strategy, price_date, scryfall_id, finish, oracle_id, card_name, set_code,
    set_name, collector_number, rarity, tcgplayer_id, entry_cents, target_pct, target_cents, window_days,
    stage, score, features, commitment
  )
  select
    v_run, x.model_version_id, x.strategy, v_date, x.scryfall_id, x.finish, x.oracle_id, x.card_name,
    x.set_code, x.set_name, x.collector_number, x.rarity, x.tcgplayer_id, x.entry_cents, x.target_pct,
    0, x.window_days, x.stage, x.score, coalesce(x.features, '{}'::jsonb), repeat('0', 64)
  from jsonb_to_recordset(coalesce(p -> 'predictions', '[]'::jsonb)) as x(
    strategy text, model_version_id integer, scryfall_id uuid, finish text, oracle_id uuid, card_name text,
    set_code text, set_name text, collector_number text, rarity text, tcgplayer_id integer,
    entry_cents integer, target_pct smallint, window_days smallint, stage text, score numeric,
    features jsonb, match_scryfall_id uuid, match_finish text
  )
  where x.strategy in ('model', 'momentum');

  insert into public.mi_predictions (
    run_id, model_version_id, strategy, price_date, scryfall_id, finish, oracle_id, card_name, set_code,
    set_name, collector_number, rarity, tcgplayer_id, entry_cents, target_pct, target_cents, window_days,
    stage, score, features, matched_to, commitment
  )
  select
    v_run, x.model_version_id, 'control', v_date, x.scryfall_id, x.finish, x.oracle_id, x.card_name,
    x.set_code, x.set_name, x.collector_number, x.rarity, x.tcgplayer_id, x.entry_cents, x.target_pct,
    0, x.window_days, x.stage, x.score, coalesce(x.features, '{}'::jsonb), m.id, repeat('0', 64)
  from jsonb_to_recordset(coalesce(p -> 'predictions', '[]'::jsonb)) as x(
    strategy text, model_version_id integer, scryfall_id uuid, finish text, oracle_id uuid, card_name text,
    set_code text, set_name text, collector_number text, rarity text, tcgplayer_id integer,
    entry_cents integer, target_pct smallint, window_days smallint, stage text, score numeric,
    features jsonb, match_scryfall_id uuid, match_finish text
  )
  join public.mi_predictions m
    on m.price_date = v_date and m.strategy = 'model'
   and m.scryfall_id = x.match_scryfall_id and m.finish = x.match_finish
  where x.strategy = 'control'
  on conflict (price_date, strategy, scryfall_id, finish) do nothing;

  insert into public.mi_simulated_trades (prediction_id, side, trade_date, price_cents, cash_cents, reason, assumptions)
  select id, 'buy', price_date, entry_cents, 0, 'entry', v_assumptions
  from public.mi_predictions
  where price_date = v_date;

  select
    count(*) filter (where strategy = 'model'),
    count(*) filter (where strategy = 'momentum'),
    count(*) filter (where strategy = 'control'),
    encode(sha256(convert_to(coalesce(string_agg(commitment, '' order by id), ''), 'utf8')), 'hex')
  into v_model, v_momentum, v_control, v_digest
  from public.mi_predictions
  where price_date = v_date;

  update public.mi_runs set
    model_predictions = v_model,
    momentum_predictions = v_momentum,
    control_predictions = v_control,
    predictions_digest = case when v_model + v_momentum + v_control > 0 then v_digest end
  where id = v_run;

  return jsonb_build_object(
    'recorded', v_model + v_momentum + v_control,
    'model', v_model, 'momentum', v_momentum, 'control', v_control,
    'digest', case when v_model + v_momentum + v_control > 0 then v_digest end
  );
end;
$$;

-- The cards whose daily price the job should record: anything predicted in
-- the last `days` days (default 75: the 60-day checkpoint plus slack).
create or replace function public.mi_tracked_series(p jsonb)
returns jsonb
language sql
stable
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object('scryfall_id', s.scryfall_id, 'finish', s.finish)), '[]'::jsonb)
  from (
    select distinct scryfall_id, finish
    from public.mi_predictions
    where price_date >= (p ->> 'today')::date - coalesce((p ->> 'days')::integer, 75)
  ) s
$$;

-- Adds one day's price for each card under test (a re-run of the same day
-- overwrites it), keeps each array to its last 120 days, and drops cards not
-- checked for 180 days.
create or replace function public.mi_append_observations(p jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_date date := (p ->> 'date')::date;
  v_count integer;
begin
  if v_date is null then
    raise exception 'date is required.' using errcode = '22023';
  end if;

  with rows as (
    select x.scryfall_id, x.finish, x.cents
    from jsonb_to_recordset(coalesce(p -> 'rows', '[]'::jsonb)) as x(scryfall_id uuid, finish text, cents integer)
    where x.cents is not null and x.cents > 0
  ),
  updated as (
    update public.mi_price_observations o set
      market_cents[(v_date - o.start_date) + 1] = r.cents,
      last_date = greatest(o.last_date, v_date),
      updated_at = now()
    from rows r
    where o.scryfall_id = r.scryfall_id and o.finish = r.finish and v_date >= o.start_date
    returning o.scryfall_id, o.finish
  ),
  inserted as (
    insert into public.mi_price_observations (scryfall_id, finish, start_date, last_date, market_cents)
    select r.scryfall_id, r.finish, v_date, v_date, array[r.cents]
    from rows r
    where not exists (
      select 1 from public.mi_price_observations o where o.scryfall_id = r.scryfall_id and o.finish = r.finish
    )
    on conflict (scryfall_id, finish) do nothing
    returning scryfall_id
  )
  select (select count(*) from updated) + (select count(*) from inserted) into v_count;

  update public.mi_price_observations set
    start_date = start_date + (cardinality(market_cents) - 120),
    market_cents = market_cents[(cardinality(market_cents) - 119):]
  where cardinality(market_cents) > 120;

  delete from public.mi_price_observations where last_date < v_date - 180;

  return jsonb_build_object('recorded', v_count);
end;
$$;

-- The price of a card under test on the first day on or after `from_date`
-- (and no later than `to_date`) that has one.
create or replace function public.mi_observed_price(
  p_scryfall_id uuid, p_finish text, p_from date, p_to date
)
returns table (observed_date date, cents integer)
language sql
stable
set search_path = public
as $$
  select o.start_date + (i - 1), o.market_cents[i]
  from public.mi_price_observations o
  cross join lateral generate_subscripts(o.market_cents, 1) as i
  where o.scryfall_id = p_scryfall_id and o.finish = p_finish
    and o.market_cents[i] is not null
    and o.start_date + (i - 1) between p_from and p_to
  order by i
  limit 1
$$;

-- Records every checkpoint that's due, from the recorded daily prices. A
-- checkpoint whose day was missed uses the next day with a price; one with no
-- price for 7 days is recorded as "no price" (not a hit).
create or replace function public.mi_evaluate_due(p jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_today date := coalesce((p ->> 'today')::date, public.mi_today());
  v_count integer;
begin
  with due as (
    select pr.id, pr.scryfall_id, pr.finish, h.hz, pr.price_date + h.hz as target_date
    from public.mi_predictions pr
    cross join unnest(array[1, 2, 3, 7, 14, 30, 60]::smallint[]) as h(hz)
    where pr.price_date >= v_today - 90
      and pr.price_date + h.hz <= v_today
      and not exists (
        select 1 from public.mi_evaluations e where e.prediction_id = pr.id and e.horizon_days = h.hz
      )
  ),
  found as (
    select d.id, d.hz, d.target_date, ob.observed_date, ob.cents
    from due d
    left join lateral public.mi_observed_price(d.scryfall_id, d.finish, d.target_date, v_today) ob on true
  ),
  ins as (
    insert into public.mi_evaluations (prediction_id, horizon_days, target_date, observed_date, observed_cents, hit_target)
    select f.id, f.hz, f.target_date, coalesce(f.observed_date, v_today), f.cents, false
    from found f
    where f.cents is not null or v_today - f.target_date >= 7
    on conflict (prediction_id, horizon_days) do nothing
    returning 1
  )
  select count(*) into v_count from ins;
  return jsonb_build_object('recorded', v_count);
end;
$$;


-- Closes simulated positions whose exit rule fired: take profit on the first
-- day inside the window the price would sell for the buy's minimum margin
-- after fees and shipping (its "profit price"); otherwise sell at the
-- window's end (the first day on or after it with a price). With no price for
-- 7 days after the window, sell at the last price seen.
create or replace function public.mi_settle_positions(p jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_today date := coalesce((p ->> 'today')::date, public.mi_today());
  v_count integer;
begin
  with open_positions as (
    select pr.id, pr.scryfall_id, pr.finish, pr.price_date, pr.window_days, pr.entry_cents,
      public.mi_profit_price(-b.cash_cents, b.assumptions) as target_cents
    from public.mi_predictions pr
    join public.mi_simulated_trades b on b.prediction_id = pr.id and b.side = 'buy'
    where not exists (select 1 from public.mi_simulated_trades s where s.prediction_id = pr.id and s.side = 'sell')
      and pr.price_date < v_today
  ),
  priced as (
    select op.*, o.start_date, o.market_cents
    from open_positions op
    left join public.mi_price_observations o on o.scryfall_id = op.scryfall_id and o.finish = op.finish
  ),
  decided as (
    select pc.id,
      tp.d as tp_date, tp.c as tp_cents,
      te.d as te_date, te.c as te_cents,
      lk.d as last_date, lk.c as last_cents,
      pc.price_date + pc.window_days as window_end,
      pc.entry_cents
    from priced pc
    left join lateral (
      select pc.start_date + (i - 1) as d, pc.market_cents[i] as c
      from generate_subscripts(pc.market_cents, 1) as i
      where pc.market_cents[i] is not null and pc.market_cents[i] >= pc.target_cents
        and pc.start_date + (i - 1) > pc.price_date
        and pc.start_date + (i - 1) <= least(v_today, pc.price_date + pc.window_days)
      order by i limit 1
    ) tp on true
    left join lateral (
      select pc.start_date + (i - 1) as d, pc.market_cents[i] as c
      from generate_subscripts(pc.market_cents, 1) as i
      where pc.market_cents[i] is not null
        and pc.start_date + (i - 1) between pc.price_date + pc.window_days and v_today
      order by i limit 1
    ) te on true
    left join lateral (
      select pc.start_date + (i - 1) as d, pc.market_cents[i] as c
      from generate_subscripts(pc.market_cents, 1) as i
      where pc.market_cents[i] is not null and pc.start_date + (i - 1) > pc.price_date
        and pc.start_date + (i - 1) <= v_today
      order by i desc limit 1
    ) lk on true
  ),
  exits as (
    select id,
      case
        when tp_date is not null then tp_date
        when te_date is not null then te_date
        when v_today - window_end >= 7 then v_today
      end as trade_date,
      case
        when tp_date is not null then tp_cents
        when te_date is not null then te_cents
        when v_today - window_end >= 7 then coalesce(last_cents, entry_cents)
      end as price_cents,
      case
        when tp_date is not null then 'take_profit'
        when te_date is not null then 'time_exit'
        else 'no_price'
      end as reason
    from decided
  ),
  ins as (
    insert into public.mi_simulated_trades (prediction_id, side, trade_date, price_cents, cash_cents, reason)
    select id, 'sell', trade_date, price_cents, 0, reason
    from exits
    where trade_date is not null
    on conflict (prediction_id, side) do nothing
    returning 1
  )
  select count(*) into v_count from ins;
  return jsonb_build_object('recorded', v_count);
end;
$$;

-- In-stock inventory lines with a Scryfall printing (read-only), for
-- cross-referencing predictions with what the store owns.
create or replace function public.mi_inventory_lines(p jsonb default '{}'::jsonb)
returns jsonb
language sql
stable
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', i.id, 'scryfall_id', i.scryfall_id, 'finish', i.finish::text, 'condition', i.condition::text,
    'quantity', i.quantity, 'price_cents', i.price_cents, 'cost_cents', i.cost_cents,
    'card_name', i.card_name, 'set_code', i.set_code, 'set_name', i.set_name,
    'collector_number', i.collector_number, 'image_url', i.image_url
  ) order by i.card_name, i.id), '[]'::jsonb)
  from public.inventory_items i
  where i.status = 'active' and i.quantity > 0 and i.scryfall_id is not null
$$;

/* ------------------------------------------------------------------ *
 * Read functions for the admin pages (service_role only)
 * ------------------------------------------------------------------ */

-- The most recent runs, newest first.
create or replace function public.mi_recent_runs(p jsonb default '{}'::jsonb)
returns jsonb
language sql
stable
set search_path = public
as $$
  select coalesce(jsonb_agg(to_jsonb(r) order by r.price_date desc), '[]'::jsonb)
  from (
    select * from public.mi_runs
    order by price_date desc
    limit least(greatest(coalesce((p ->> 'limit')::integer, 14), 1), 100)
  ) r
$$;

-- Predictions with results, filtered: strategy, from/to price day, outcome,
-- stage, open_only (still inside the window), limit/offset.
create or replace function public.mi_list_predictions(p jsonb)
returns jsonb
language sql
stable
set search_path = public
as $$
  with filtered as (
    select r.*
    from public.mi_prediction_results r
    where (p ->> 'strategy' is null or r.strategy = p ->> 'strategy')
      and (p ->> 'from' is null or r.price_date >= (p ->> 'from')::date)
      and (p ->> 'to' is null or r.price_date <= (p ->> 'to')::date)
      and (p ->> 'outcome' is null or r.outcome = p ->> 'outcome')
      and (p ->> 'stage' is null or r.stage = p ->> 'stage')
      and (p ->> 'run_id' is null or r.run_id = (p ->> 'run_id')::bigint)
      and (not coalesce((p ->> 'open_only')::boolean, false)
           or r.price_date + r.window_days >= coalesce((p ->> 'today')::date, public.mi_today()))
  )
  select jsonb_build_object(
    'total', (select count(*) from filtered),
    'rows', coalesce((
      select jsonb_agg(to_jsonb(f) - 'commitment' - 'run_id' order by f.price_date desc, f.score desc nulls last, f.id)
      from (
        select * from filtered
        order by price_date desc, score desc nulls last, id
        limit least(coalesce((p ->> 'limit')::integer, 200), 1000)
        offset greatest(coalesce((p ->> 'offset')::integer, 0), 0)
      ) f
    ), '[]'::jsonb)
  )
$$;

-- One prediction's full record (with its commitment) and its price path.
create or replace function public.mi_prediction_detail(p jsonb)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'prediction', to_jsonb(r),
    'model_version', (select to_jsonb(v) from public.mi_model_versions v where v.id = r.model_version_id),
    'trades', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.side) from public.mi_simulated_trades t where t.prediction_id = r.id
    ), '[]'::jsonb),
    'path', (
      select jsonb_build_object('start_date', o.start_date, 'market_cents', to_jsonb(o.market_cents))
      from public.mi_price_observations o where o.scryfall_id = r.scryfall_id and o.finish = r.finish
    ),
    'matched', (
      select jsonb_build_object('id', m.id, 'card_name', m.card_name, 'set_code', m.set_code, 'strategy', m.strategy)
      from public.mi_predictions m
      where m.id = r.matched_to or (r.strategy = 'model' and m.matched_to = r.id)
      limit 1
    )
  )
  from public.mi_prediction_results r
  where r.id = (p ->> 'id')::bigint
$$;

-- Accuracy, per strategy (and model version): each checkpoint's hit rate and
-- price change, outcomes, simulated trades, and the model's calibration by
-- score. `since` limits to predictions from that price day on.
create or replace function public.mi_accuracy(p jsonb default '{}'::jsonb)
returns jsonb
language sql
stable
set search_path = public
as $$
  with preds as (
    select * from public.mi_prediction_results r
    where p ->> 'since' is null or r.price_date >= (p ->> 'since')::date
  ),
  evals as (
    select pr.strategy, e.horizon_days, e.change_pct, e.hit_target, e.observed_cents
    from preds pr join public.mi_evaluations e on e.prediction_id = pr.id
  ),
  by_horizon as (
    select strategy, horizon_days,
      count(*) as n,
      count(*) filter (where observed_cents is not null) as priced,
      count(*) filter (where hit_target) as hits,
      round(avg(change_pct), 2) as avg_change_pct,
      round((percentile_cont(0.5) within group (order by change_pct))::numeric, 2) as median_change_pct,
      count(*) filter (where change_pct > 0) as rose,
      count(*) filter (where change_pct < 0) as fell
    from evals
    group by strategy, horizon_days
  ),
  outcomes as (
    select strategy, stage, outcome, count(*) as n
    from preds group by strategy, stage, outcome
  ),
  trades as (
    select strategy,
      count(*) as positions,
      count(*) filter (where sell_date is not null) as closed,
      count(*) filter (where net_cents > 0) as profitable,
      coalesce(sum(net_cents), 0) as realized_cents,
      coalesce(sum(-buy_cash_cents) filter (where sell_date is not null), 0) as closed_cost_cents,
      coalesce(sum(-buy_cash_cents) filter (where sell_date is null), 0) as open_cost_cents,
      count(*) filter (where sell_reason = 'take_profit') as took_profit
    from preds group by strategy
  ),
  calibration as (
    select
      case when score >= 85 then '85+' when score >= 75 then '75–84' when score >= 65 then '65–74' else 'Under 65' end as band,
      min(score) as band_min,
      count(*) filter (where outcome in ('hit', 'rose_then_fell', 'failed')) as decided,
      count(*) filter (where outcome in ('hit', 'rose_then_fell')) as hits,
      round(avg(best_change_pct), 2) as avg_best_change_pct
    from preds where strategy = 'model' and score is not null
    group by 1
  )
  select jsonb_build_object(
    'by_horizon', coalesce((select jsonb_agg(to_jsonb(b) order by b.strategy, b.horizon_days) from by_horizon b), '[]'::jsonb),
    'outcomes', coalesce((select jsonb_agg(to_jsonb(o) order by o.strategy, o.stage, o.outcome) from outcomes o), '[]'::jsonb),
    'trades', coalesce((select jsonb_agg(to_jsonb(t) order by t.strategy) from trades t), '[]'::jsonb),
    'calibration', coalesce((select jsonb_agg(to_jsonb(c) order by c.band_min desc) from calibration c), '[]'::jsonb),
    'predictions', (select count(*) from preds),
    'first_price_date', (select min(price_date) from preds),
    'versions', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'strategy', v.strategy, 'code', v.code,
      'params', v.params, 'created_at', v.created_at) order by v.id) from public.mi_model_versions v), '[]'::jsonb)
  )
$$;

-- The simulated portfolio: totals per strategy (realized, and open positions
-- valued at the latest price less selling costs) and the positions.
create or replace function public.mi_portfolio(p jsonb default '{}'::jsonb)
returns jsonb
language sql
stable
set search_path = public
as $$
  with pos as (
    select r.id, r.strategy, r.price_date, r.card_name, r.set_code, r.set_name, r.collector_number, r.finish,
      r.scryfall_id, r.rarity, r.stage, r.score, r.entry_cents, r.target_cents, r.window_days,
      r.buy_cash_cents, r.sell_date, r.sell_price_cents, r.sell_cash_cents, r.sell_reason, r.net_cents,
      r.last_cents, r.last_date,
      t.quantity, t.assumptions,
      case when r.sell_date is null and r.last_cents is not null then
        r.last_cents * t.quantity
        - round(r.last_cents * t.quantity * coalesce((t.assumptions ->> 'sell_fee_pct')::numeric, 0) / 100.0)::integer
        - coalesce((t.assumptions ->> 'sell_fee_fixed_cents')::integer, 0)
        - coalesce((t.assumptions ->> 'ship_out_cents')::integer, 0)
      end as mark_cents
    from public.mi_prediction_results r
    join public.mi_simulated_trades t on t.prediction_id = r.id and t.side = 'buy'
  ),
  summary as (
    select strategy,
      count(*) as positions,
      count(*) filter (where sell_date is null) as open_positions,
      count(*) filter (where sell_date is not null) as closed_positions,
      count(*) filter (where net_cents > 0) as winners,
      coalesce(sum(-buy_cash_cents), 0) as invested_cents,
      coalesce(sum(net_cents), 0) as realized_cents,
      coalesce(sum(-buy_cash_cents) filter (where sell_date is null), 0) as open_cost_cents,
      coalesce(sum(mark_cents) filter (where sell_date is null), 0) as open_value_cents,
      coalesce(sum(mark_cents + buy_cash_cents) filter (where sell_date is null), 0) as unrealized_cents
    from pos group by strategy
  ),
  filtered as (
    select * from pos
    where (p ->> 'strategy' is null or strategy = p ->> 'strategy')
      and (p ->> 'status' is null
           or (p ->> 'status' = 'open' and sell_date is null)
           or (p ->> 'status' = 'closed' and sell_date is not null))
  )
  select jsonb_build_object(
    'summary', coalesce((select jsonb_agg(to_jsonb(s) order by s.strategy) from summary s), '[]'::jsonb),
    'total', (select count(*) from filtered),
    'positions', coalesce((
      select jsonb_agg(to_jsonb(f) - 'assumptions' order by f.price_date desc, f.id)
      from (
        select * from filtered order by price_date desc, id
        limit least(coalesce((p ->> 'limit')::integer, 200), 1000)
        offset greatest(coalesce((p ->> 'offset')::integer, 0), 0)
      ) f
    ), '[]'::jsonb)
  )
$$;

/* ------------------------------------------------------------------ *
 * Access: service_role only
 * ------------------------------------------------------------------ */

alter table public.mi_settings enable row level security;
alter table public.mi_model_versions enable row level security;
alter table public.mi_runs enable row level security;
alter table public.mi_predictions enable row level security;
alter table public.mi_evaluations enable row level security;
alter table public.mi_simulated_trades enable row level security;
alter table public.mi_price_observations enable row level security;

revoke all on public.mi_settings, public.mi_model_versions, public.mi_runs, public.mi_predictions,
  public.mi_evaluations, public.mi_simulated_trades, public.mi_price_observations,
  public.mi_prediction_results
  from public, anon, authenticated;

grant select, update on public.mi_settings to service_role;
grant select, insert on public.mi_model_versions, public.mi_predictions, public.mi_evaluations,
  public.mi_simulated_trades to service_role;
grant select, insert, update on public.mi_runs to service_role;
grant select, insert, update, delete on public.mi_price_observations to service_role;
grant select on public.mi_prediction_results to service_role;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.mi_today()',
    'public.mi_forbid_change()',
    'public.mi_model_versions_stamp()',
    'public.mi_predictions_stamp()',
    'public.mi_evaluations_stamp()',
    'public.mi_simulated_trades_stamp()',
    'public.mi_get_settings(jsonb)',
    'public.mi_save_settings(jsonb)',
    'public.mi_claim_run(jsonb)',
    'public.mi_finish_run(jsonb)',
    'public.mi_model_version(jsonb)',
    'public.mi_recent_keys(jsonb)',
    'public.mi_record_predictions(jsonb)',
    'public.mi_tracked_series(jsonb)',
    'public.mi_append_observations(jsonb)',
    'public.mi_observed_price(uuid, text, date, date)',
    'public.mi_evaluate_due(jsonb)',
    'public.mi_profit_price(integer, jsonb)',
    'public.mi_settle_positions(jsonb)',
    'public.mi_inventory_lines(jsonb)',
    'public.mi_recent_runs(jsonb)',
    'public.mi_list_predictions(jsonb)',
    'public.mi_prediction_detail(jsonb)',
    'public.mi_accuracy(jsonb)',
    'public.mi_portfolio(jsonb)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end$$;
