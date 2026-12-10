-- Business management (owner only): time worked, owner compensation, money
-- in and out, the weekly payday review and the financial reset.
--
-- The admin Business pages read and write through /api/admin/business
-- (api/admin/business.ts, owner role "admin" only); the daily job is
-- /api/business/process. Like Market Intelligence, every table here is new
-- and only the service_role key can read or write it (RLS on, no policies,
-- no grants to anon or authenticated), so none of it is reachable from the
-- storefront, a customer session or the public API.
--
-- What it reuses instead of copying: sales come from orders / order_items /
-- order_refunds / consignment_sales, collection purchases from
-- sell_submissions (status 'completed', purchase_amount_cents +
-- acquisition_cost_cents), and inventory from inventory_items. Nothing here
-- writes to any existing table.
--
--   biz_settings            one row: hourly target, payday, reserves, goals, idle rule…
--   biz_rate_history        every hourly target and when it took effect
--   biz_categories          work categories (revenue / development / admin)
--   biz_projects (+benefits) business-development projects and verified results
--   biz_time_entries        one row per stretch of work; overlap-proof (exclusion constraint)
--   biz_timer_state         the live timer per person (the cross-device source of truth)
--   biz_timer_ops           processed timer actions, so a retried/offline action applies once
--   biz_accounts            bank / processor / marketplace / cash / tax-reserve accounts
--   biz_balance_snapshots   account balances over time (manual, CSV, Stripe API, reset)
--   biz_transactions        money not already in orders: expenses, draws, contributions,
--                           external-channel sales, collection buys without a lead, taxes paid
--   biz_import_batches/lines CSV statement imports and the review queue
--   biz_rules               remembered "this description means that" categorizations
--   biz_recurring_expenses  subscriptions and other repeating costs
--   biz_obligations         one-off payables / receivables
--   biz_order_fees          processing fees verified with Stripe / PayPal per order
--   biz_cogs                cost of goods sold, frozen per order when recorded
--   biz_paydays             weekly payday reviews: approved amount and the draw that paid it
--   biz_resets              financial reset points (history is never deleted)
--   biz_automation_runs     what the daily job did, for the automation status
--
-- Money is integer cents (bigint where sums can grow). Times are timestamptz;
-- days, weeks and months are America/Chicago (biz_local_day etc. below).
--
-- Safe to run twice. Undo: supabase/rollbacks/20261210050000_business_management.down.sql

create extension if not exists btree_gist with schema extensions;

/* ------------------------------------------------------------------ *
 * Settings and hourly rate history
 * ------------------------------------------------------------------ */

create table if not exists public.biz_settings (
  id boolean primary key default true check (id),
  hourly_target_cents integer not null default 2000 check (hourly_target_cents between 0 and 100000),
  -- 0 = Sunday … 6 = Saturday. Pay periods run payday 00:00 to the next payday 00:00 (Chicago).
  payday_weekday smallint not null default 5 check (payday_weekday between 0 and 6),
  -- Estimated income-tax reserve on year-to-date net profit. An estimate, not the actual liability.
  tax_reserve_bps integer not null default 2500 check (tax_reserve_bps between 0 and 6000),
  protected_capital_cents bigint not null default 200000 check (protected_capital_cents between 0 and 100000000),
  min_cash_reserve_cents bigint not null default 50000 check (min_cash_reserve_cents between 0 and 100000000),
  purchase_fund_target_cents bigint not null default 0 check (purchase_fund_target_cents between 0 and 100000000),
  obligations_horizon_days smallint not null default 30 check (obligations_horizon_days between 7 and 120),
  weekly_household_goal_cents bigint not null default 25000 check (weekly_household_goal_cents between 0 and 10000000),
  monthly_household_goal_cents bigint not null default 108300 check (monthly_household_goal_cents between 0 and 50000000),
  -- Time tracking.
  inactivity_minutes smallint not null default 5 check (inactivity_minutes between 1 and 60),
  auto_track boolean not null default true,
  max_offline_hours smallint not null default 6 check (max_offline_hours between 1 and 16),
  -- Admin page -> category the owner prefers (overrides the built-in map).
  page_categories jsonb not null default '{}'::jsonb check (jsonb_typeof(page_categories) = 'object'),
  alloc_revenue_pct smallint not null default 70 check (alloc_revenue_pct between 0 and 100),
  alloc_development_pct smallint not null default 20 check (alloc_development_pct between 0 and 100),
  alloc_admin_pct smallint not null default 10 check (alloc_admin_pct between 0 and 100),
  -- Purchasing requirements (margin, not markup).
  min_margin_bps integer not null default 3000 check (min_margin_bps between 0 and 9000),
  min_hourly_profit_cents integer not null default 2000 check (min_hourly_profit_cents between 0 and 100000),
  -- Used only to estimate a processing fee until it's verified with the processor.
  est_fee_bps integer not null default 290 check (est_fee_bps between 0 and 2000),
  est_fee_fixed_cents integer not null default 30 check (est_fee_fixed_cents between 0 and 500),
  -- A cash balance older than this blocks the payday recommendation.
  balance_stale_days smallint not null default 7 check (balance_stale_days between 1 and 60),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null,
  constraint biz_settings_alloc_sum check (alloc_revenue_pct + alloc_development_pct + alloc_admin_pct = 100)
);

comment on table public.biz_settings is
  'Business settings (single row). service_role only; edited through /api/admin/business.';

insert into public.biz_settings (id) values (true) on conflict (id) do nothing;

create table if not exists public.biz_rate_history (
  id bigint generated always as identity primary key,
  effective_from timestamptz not null unique,
  hourly_target_cents integer not null check (hourly_target_cents between 0 and 100000),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null
);

comment on table public.biz_rate_history is
  'Every hourly compensation target and when it took effect. Time entries keep the rate they were recorded at.';

insert into public.biz_rate_history (effective_from, hourly_target_cents)
values ('2000-01-01T00:00:00Z', 2000)
on conflict (effective_from) do nothing;

create or replace function public.biz_rate_at(p_at timestamptz)
returns integer
language sql
stable
set search_path = public
as $$
  select coalesce(
    (select h.hourly_target_cents from public.biz_rate_history h
      where h.effective_from <= p_at order by h.effective_from desc limit 1),
    (select s.hourly_target_cents from public.biz_settings s where s.id),
    0)
$$;

-- A new hourly target applies from now on; earlier entries keep theirs.
create or replace function public.tg_biz_settings_rate()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.hourly_target_cents is distinct from old.hourly_target_cents then
    insert into public.biz_rate_history (effective_from, hourly_target_cents, created_by)
    values (now(), new.hourly_target_cents, new.updated_by)
    on conflict (effective_from) do update set hourly_target_cents = excluded.hourly_target_cents;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists biz_settings_rate on public.biz_settings;
create trigger biz_settings_rate before update on public.biz_settings
  for each row execute function public.tg_biz_settings_rate();

/* ------------------------------------------------------------------ *
 * Chicago calendar helpers
 * ------------------------------------------------------------------ */

-- Midnight (America/Chicago) at the start of the day containing p_at.
create or replace function public.biz_local_day(p_at timestamptz)
returns timestamptz
language sql
stable
as $$
  select (date_trunc('day', p_at at time zone 'America/Chicago')) at time zone 'America/Chicago'
$$;

-- The pay period containing p_at: [payday 00:00, next payday 00:00), Chicago.
create or replace function public.biz_pay_period(p_at timestamptz, p_weekday smallint)
returns table (period_start timestamptz, period_end timestamptz)
language sql
stable
as $$
  with d as (
    select (p_at at time zone 'America/Chicago')::date as local_date
  ), s as (
    select local_date - ((extract(dow from local_date)::int - p_weekday + 7) % 7) as start_date from d
  )
  select (start_date::timestamp at time zone 'America/Chicago'),
         ((start_date + 7)::timestamp at time zone 'America/Chicago')
  from s
$$;

/* ------------------------------------------------------------------ *
 * Work categories and projects
 * ------------------------------------------------------------------ */

create table if not exists public.biz_categories (
  key text primary key check (key ~ '^[a-z0-9_]{2,40}$'),
  label text not null check (char_length(label) between 1 and 60),
  bucket text not null check (bucket in ('revenue', 'development', 'admin')),
  -- 'dashboard': a running timer pauses itself when the dashboard sees no activity
  -- for the idle limit. 'offline': work done away from the dashboard (sorting,
  -- driving, streaming, coding elsewhere) — no idle rule, but a session longer than
  -- max_offline_hours is held for confirmation.
  tracking text not null default 'dashboard' check (tracking in ('dashboard', 'offline')),
  sort smallint not null default 100,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

comment on table public.biz_categories is 'Work categories for time entries. service_role only.';

insert into public.biz_categories (key, label, bucket, tracking, sort) values
  ('collection_sourcing', 'Collection sourcing', 'revenue', 'dashboard', 10),
  ('collection_evaluation', 'Collection evaluations', 'revenue', 'dashboard', 11),
  ('collection_acquisition', 'Collection acquisitions', 'revenue', 'offline', 12),
  ('business_travel', 'Business travel', 'revenue', 'offline', 13),
  ('inventory_processing', 'Sorting and processing inventory', 'revenue', 'offline', 14),
  ('card_scanning', 'Card scanning', 'revenue', 'dashboard', 15),
  ('card_pricing', 'Card pricing', 'revenue', 'dashboard', 16),
  ('product_listings', 'Product listings', 'revenue', 'dashboard', 17),
  ('direct_sales', 'Direct sales', 'revenue', 'offline', 18),
  ('whatnot_streaming', 'Whatnot streaming', 'revenue', 'offline', 19),
  ('order_fulfillment', 'Order fulfillment', 'revenue', 'offline', 20),
  ('customer_service', 'Customer service', 'revenue', 'dashboard', 21),
  ('website_development', 'Website development', 'development', 'offline', 30),
  ('ai_development', 'AI-assisted development', 'development', 'offline', 31),
  ('business_automation', 'Business automation', 'development', 'offline', 32),
  ('marketing', 'Marketing', 'development', 'dashboard', 33),
  ('seo', 'SEO', 'development', 'offline', 34),
  ('printing_3d', '3D printing and design', 'development', 'offline', 35),
  ('whatnot_prep', 'Whatnot preparation', 'development', 'offline', 36),
  ('equipment_setup', 'Equipment setup', 'development', 'offline', 37),
  ('research_development', 'Research and development', 'development', 'offline', 38),
  ('new_revenue', 'New revenue opportunities', 'development', 'offline', 39),
  ('bookkeeping', 'Bookkeeping', 'admin', 'dashboard', 50),
  ('financial_planning', 'Financial planning', 'admin', 'dashboard', 51),
  ('tax_preparation', 'Tax preparation', 'admin', 'offline', 52),
  ('business_management', 'Business management', 'admin', 'dashboard', 53),
  ('performance_review', 'Performance reviews', 'admin', 'dashboard', 54)
on conflict (key) do nothing;

create table if not exists public.biz_projects (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 120),
  kind text not null default 'other' check (kind in (
    'website', 'ai_development', 'automation', 'seo', 'whatnot', 'printing_3d', 'product', 'marketing', 'other'
  )),
  status text not null default 'active' check (status in ('active', 'paused', 'completed', 'archived')),
  category_key text references public.biz_categories (key) on update cascade on delete set null,
  description text check (description is null or char_length(description) <= 2000),
  success_measure text check (success_measure is null or char_length(success_measure) <= 500),
  planned_hours numeric(7, 2) check (planned_hours is null or planned_hours between 0 and 10000),
  planned_budget_cents bigint check (planned_budget_cents is null or planned_budget_cents between 0 and 100000000),
  estimated_monthly_benefit_cents bigint
    check (estimated_monthly_benefit_cents is null or estimated_monthly_benefit_cents between 0 and 100000000),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null
);

comment on table public.biz_projects is 'Business-development projects. service_role only.';

create table if not exists public.biz_project_benefits (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.biz_projects (id) on delete cascade,
  kind text not null check (kind in ('revenue', 'cost_saved', 'time_saved')),
  amount_cents bigint check (amount_cents is null or amount_cents between 0 and 100000000),
  minutes_saved integer check (minutes_saved is null or minutes_saved between 0 and 1000000),
  verified boolean not null default false,
  evidence text not null check (char_length(evidence) between 1 and 1000),
  occurred_on date not null,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null,
  constraint biz_project_benefits_amount check (
    (kind = 'time_saved' and minutes_saved is not null) or (kind <> 'time_saved' and amount_cents is not null)
  )
);

comment on table public.biz_project_benefits is
  'Measured results of a project. Only verified ones count toward actual return on investment.';

/* ------------------------------------------------------------------ *
 * Time entries and the live timer
 * ------------------------------------------------------------------ */

create table if not exists public.biz_time_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete set null,
  started_at timestamptz not null,
  -- null while the timer is running.
  ended_at timestamptz,
  category_key text not null references public.biz_categories (key) on update cascade,
  -- A collection = a buying lead (sell_submissions).
  collection_id uuid references public.sell_submissions (id) on delete set null,
  project_id uuid references public.biz_projects (id) on delete set null,
  note text check (note is null or char_length(note) <= 500),
  -- timer: started by hand · auto: detected from dashboard activity ·
  -- manual: typed in · suggested: proposed from outside evidence
  source text not null check (source in ('timer', 'auto', 'manual', 'suggested')),
  -- Only confirmed time counts as labor. pending = waiting for a yes/no
  -- (idle stretch, over-long session, forgotten timer, suggestion).
  -- rejected entries are kept for the audit trail and never count.
  status text not null default 'confirmed' check (status in ('confirmed', 'pending', 'rejected')),
  pending_reason text check (pending_reason is null or pending_reason in ('idle', 'long_session', 'stale_timer', 'suggestion')),
  -- Activity counts and pages seen, as evidence of the work.
  evidence jsonb not null default '{}'::jsonb check (jsonb_typeof(evidence) = 'object'),
  -- The hourly target in effect when the work happened (biz_rate_at).
  rate_cents integer not null check (rate_cents between 0 and 100000),
  client_op_id uuid unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null,
  constraint biz_time_entries_order check (ended_at is null or ended_at > started_at),
  constraint biz_time_entries_running_confirmed check (ended_at is not null or status = 'confirmed'),
  constraint biz_time_entries_max_length check (ended_at is null or ended_at - started_at <= interval '24 hours'),
  constraint biz_time_entries_pending_reason check ((status = 'pending') = (pending_reason is not null)),
  -- No two counted stretches of one person's time may overlap. A running entry
  -- reaches to infinity, so nothing confirmed can be added after it starts.
  constraint biz_time_entries_no_overlap exclude using gist (
    user_id with =,
    tstzrange(started_at, coalesce(ended_at, 'infinity'::timestamptz), '[)') with &&
  ) where (status = 'confirmed')
);

comment on table public.biz_time_entries is
  'Time worked, one row per stretch. Confirmed rows never overlap per person (exclusion constraint). service_role only.';

create unique index if not exists biz_time_entries_one_running on public.biz_time_entries (user_id) where ended_at is null;
create index if not exists biz_time_entries_started on public.biz_time_entries (started_at);
create index if not exists biz_time_entries_collection on public.biz_time_entries (collection_id) where collection_id is not null;
create index if not exists biz_time_entries_project on public.biz_time_entries (project_id) where project_id is not null;
create index if not exists biz_time_entries_pending on public.biz_time_entries (user_id) where status = 'pending';

create or replace function public.tg_biz_time_entry_rate()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.rate_cents is null then
    new.rate_cents := public.biz_rate_at(new.started_at);
  end if;
  return new;
end;
$$;

drop trigger if exists biz_time_entries_rate on public.biz_time_entries;
create trigger biz_time_entries_rate before insert on public.biz_time_entries
  for each row execute function public.tg_biz_time_entry_rate();
drop trigger if exists biz_time_entries_set_updated_at on public.biz_time_entries;
create trigger biz_time_entries_set_updated_at before update on public.biz_time_entries
  for each row execute function public.tg_set_updated_at();

create table if not exists public.biz_timer_state (
  user_id uuid primary key references auth.users (id) on delete cascade,
  state text not null default 'idle' check (state in ('idle', 'running', 'paused')),
  entry_id uuid references public.biz_time_entries (id) on delete set null,
  -- What a paused timer resumes as: {category_key, collection_id, project_id, note}.
  paused_context jsonb,
  paused_at timestamptz,
  last_activity_at timestamptz,
  last_heartbeat_at timestamptz,
  -- An automatically tracked stretch that ended for inactivity, so the gap can be
  -- offered for confirmation if work resumes soon after.
  idle_since timestamptz,
  idle_context jsonb,
  -- Something the timer did on its own that the owner should see once.
  notice text check (notice is null or notice in ('stale_timer', 'long_session')),
  updated_at timestamptz not null default now()
);

comment on table public.biz_timer_state is 'The live timer per person (idle, running or paused). service_role only.';

create table if not exists public.biz_timer_ops (
  op_id uuid primary key,
  user_id uuid not null,
  op text not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);

comment on table public.biz_timer_ops is
  'Timer actions already applied (by client op id), so a retried or offline-queued action applies once. Pruned after 30 days.';

create index if not exists biz_timer_ops_created on public.biz_timer_ops (created_at);

/* ------------------------------------------------------------------ *
 * Money
 * ------------------------------------------------------------------ */

create table if not exists public.biz_accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (char_length(name) between 1 and 80),
  -- reserve: money already set aside for taxes (counts toward the tax reserve, never as spendable cash).
  kind text not null check (kind in ('bank', 'processor', 'marketplace', 'cash', 'reserve', 'other')),
  provider text check (provider is null or provider in ('stripe', 'paypal', 'whatnot', 'tcgplayer', 'ebay', 'manual')),
  -- Counts toward cleared cash available to the business.
  counts_as_cash boolean not null default true,
  active boolean not null default true,
  sort smallint not null default 100,
  created_at timestamptz not null default now(),
  constraint biz_accounts_reserve_not_cash check (kind <> 'reserve' or not counts_as_cash)
);

comment on table public.biz_accounts is 'Business money accounts. service_role only.';

create unique index if not exists biz_accounts_one_stripe on public.biz_accounts (provider) where provider = 'stripe';

create table if not exists public.biz_balance_snapshots (
  id bigint generated always as identity primary key,
  account_id uuid not null references public.biz_accounts (id) on delete cascade,
  as_of timestamptz not null,
  -- Cleared, available now.
  available_cents bigint not null check (available_cents between -100000000 and 1000000000),
  -- On its way (e.g. Stripe pending), not yet spendable.
  pending_cents bigint not null default 0 check (pending_cents between 0 and 1000000000),
  source text not null check (source in ('manual', 'api', 'csv', 'reset')),
  note text check (note is null or char_length(note) <= 300),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null,
  constraint biz_balance_snapshots_unique unique (account_id, as_of)
);

comment on table public.biz_balance_snapshots is 'Account balances over time. The latest per account is the current balance. service_role only.';

create index if not exists biz_balance_snapshots_latest on public.biz_balance_snapshots (account_id, as_of desc);

create table if not exists public.biz_resets (
  id uuid primary key default gen_random_uuid(),
  -- Reporting "after the reset" starts here (a Chicago midnight).
  reset_at timestamptz not null,
  status text not null default 'active' check (status in ('active', 'superseded')),
  starting_cash_cents bigint not null check (starting_cash_cents between 0 and 100000000),
  starting_capital_cents bigint not null check (starting_capital_cents between 0 and 100000000),
  -- Cost basis of inventory still held at the reset (0 after a liquidation).
  inventory_cost_basis_cents bigint not null check (inventory_cost_basis_cents between 0 and 100000000),
  inventory_retail_cents bigint check (inventory_retail_cents is null or inventory_retail_cents >= 0),
  obligations_cents bigint not null default 0 check (obligations_cents between 0 and 100000000),
  tax_reserve_cents bigint not null default 0 check (tax_reserve_cents between 0 and 100000000),
  -- Planned only; a liquidation is recorded as a transaction once it has happened.
  liquidation_planned boolean not null default false,
  expected_liquidation_cents bigint check (expected_liquidation_cents is null or expected_liquidation_cents >= 0),
  note text check (note is null or char_length(note) <= 1000),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null,
  superseded_at timestamptz
);

comment on table public.biz_resets is
  'Financial reset points: a new reporting start without deleting anything. At most one active. service_role only.';

create unique index if not exists biz_resets_one_active on public.biz_resets ((true)) where status = 'active';

create table if not exists public.biz_paydays (
  id uuid primary key default gen_random_uuid(),
  period_start timestamptz not null,
  period_end timestamptz not null unique,
  status text not null check (status in ('approved', 'paid', 'skipped')),
  -- Everything the review showed, frozen when it was approved.
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  hours numeric(8, 2) not null check (hours >= 0),
  target_cents bigint not null check (target_cents >= 0),
  recommended_cents bigint check (recommended_cents is null or recommended_cents >= 0),
  approved_hourly_cents bigint not null default 0 check (approved_hourly_cents >= 0),
  approved_discretionary_cents bigint not null default 0 check (approved_discretionary_cents >= 0),
  note text check (note is null or char_length(note) <= 500),
  approved_at timestamptz not null default now(),
  approved_by uuid references auth.users (id) on delete set null,
  paid_at timestamptz,
  constraint biz_paydays_period check (period_end > period_start)
);

comment on table public.biz_paydays is
  'Weekly payday reviews. Approving records the decision; a payday is paid only once the owner confirms the transfer happened (an owner_draw transaction).';

create table if not exists public.biz_import_batches (
  id uuid primary key default gen_random_uuid(),
  account_id uuid references public.biz_accounts (id) on delete set null,
  source text not null check (source in ('bank_csv', 'whatnot_csv', 'paypal_csv', 'other_csv')),
  filename text check (filename is null or char_length(filename) <= 200),
  rows_received integer not null default 0 check (rows_received >= 0),
  rows_imported integer not null default 0 check (rows_imported >= 0),
  rows_duplicate integer not null default 0 check (rows_duplicate >= 0),
  first_posted_on date,
  last_posted_on date,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null
);

comment on table public.biz_import_batches is 'CSV statement imports. service_role only.';

create table if not exists public.biz_rules (
  id uuid primary key default gen_random_uuid(),
  -- Case-insensitive "description contains".
  pattern text not null unique check (char_length(pattern) between 2 and 80),
  kind text not null check (kind in (
    'expense', 'collection_purchase', 'external_sale', 'owner_draw', 'owner_contribution',
    'income_tax_payment', 'sales_tax_remittance', 'transfer', 'ignore'
  )),
  expense_category text,
  channel text,
  hits integer not null default 0,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null
);

comment on table public.biz_rules is 'Remembered categorizations for imported statement lines. service_role only.';

create table if not exists public.biz_transactions (
  id uuid primary key default gen_random_uuid(),
  occurred_on date not null,
  -- Website and register sales are NOT entered here: they come from orders.
  kind text not null check (kind in (
    'expense',               -- a business expense (expense_category)
    'collection_purchase',   -- cards bought without a buying lead (lead purchases live on sell_submissions)
    'external_sale',         -- Whatnot, TCGplayer, eBay, cash at a show, a liquidation…
    'refund_issued',         -- money refunded on an external channel
    'owner_draw',            -- money paid to the owner (not an expense)
    'owner_contribution',    -- money the owner put in (not revenue)
    'income_tax_payment',    -- estimated income-tax payments
    'sales_tax_remittance',  -- sales tax paid to the state
    'transfer'               -- between the business's own accounts / processor payouts (no profit effect)
  )),
  -- Always positive; the kind says which way the money went.
  amount_cents bigint not null check (amount_cents > 0 and amount_cents <= 100000000),
  -- external_sale: sales tax collected on top of amount_cents (a liability, not revenue).
  tax_cents bigint not null default 0 check (tax_cents between 0 and 100000000),
  -- external_sale: marketplace/processing fees withheld.
  fee_cents bigint not null default 0 check (fee_cents between 0 and 100000000),
  -- external_sale: postage paid.
  shipping_cost_cents bigint not null default 0 check (shipping_cost_cents between 0 and 100000000),
  -- external_sale: cost of the cards sold, when known; otherwise estimated when recorded.
  cogs_cents bigint check (cogs_cents is null or cogs_cents between 0 and 100000000),
  cogs_estimated boolean not null default false,
  expense_category text check (expense_category is null or expense_category in (
    'supplies', 'shipping_supplies', 'postage', 'software', 'advertising', 'travel', 'equipment',
    'fees', 'printing_materials', 'event_fees', 'professional_services', 'other'
  )),
  channel text check (channel is null or channel in (
    'whatnot', 'tcgplayer', 'ebay', 'facebook', 'in_person', 'liquidation', 'other'
  )),
  draw_kind text check (draw_kind is null or draw_kind in ('hourly', 'discretionary')),
  account_id uuid references public.biz_accounts (id) on delete set null,
  collection_id uuid references public.sell_submissions (id) on delete set null,
  project_id uuid references public.biz_projects (id) on delete set null,
  payday_id uuid references public.biz_paydays (id) on delete set null,
  reset_id uuid references public.biz_resets (id) on delete set null,
  counterparty text check (counterparty is null or char_length(counterparty) <= 120),
  description text check (description is null or char_length(description) <= 500),
  -- verified: matched to a statement or processor · pending: not yet cleared ·
  -- estimated: an estimate · manual: typed in, not yet matched
  status text not null default 'manual' check (status in ('verified', 'pending', 'estimated', 'manual')),
  needs_review boolean not null default false,
  review_reason text check (review_reason is null or char_length(review_reason) <= 300),
  source text not null default 'manual' check (source in ('manual', 'csv', 'stripe', 'paypal', 'reset', 'system')),
  external_ref text check (external_ref is null or char_length(external_ref) <= 200),
  voided_at timestamptz,
  void_reason text check (void_reason is null or char_length(void_reason) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null,
  constraint biz_transactions_draw_kind check ((kind = 'owner_draw') = (draw_kind is not null)),
  constraint biz_transactions_expense_category check (kind <> 'expense' or expense_category is not null),
  constraint biz_transactions_sale_fields check (
    kind = 'external_sale' or (tax_cents = 0 and fee_cents = 0 and shipping_cost_cents = 0 and cogs_cents is null)
  )
);

comment on table public.biz_transactions is
  'Money not already recorded in orders: expenses, owner draws/contributions, external sales, collection buys without a lead, tax payments. Never deleted (voided instead). service_role only.';

create unique index if not exists biz_transactions_external_ref on public.biz_transactions (source, external_ref)
  where external_ref is not null;
create index if not exists biz_transactions_occurred on public.biz_transactions (occurred_on) where voided_at is null;
create index if not exists biz_transactions_collection on public.biz_transactions (collection_id) where collection_id is not null;
create index if not exists biz_transactions_project on public.biz_transactions (project_id) where project_id is not null;

drop trigger if exists biz_transactions_set_updated_at on public.biz_transactions;
create trigger biz_transactions_set_updated_at before update on public.biz_transactions
  for each row execute function public.tg_set_updated_at();

create table if not exists public.biz_import_lines (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.biz_import_batches (id) on delete cascade,
  account_id uuid references public.biz_accounts (id) on delete set null,
  -- sha256 of account + date + amount + description + occurrence: re-importing never duplicates.
  line_hash text not null unique check (line_hash ~ '^[0-9a-f]{64}$'),
  posted_on date not null,
  -- Signed: money in is positive, money out negative.
  amount_cents bigint not null check (amount_cents <> 0 and amount_cents between -100000000 and 100000000),
  description text not null check (char_length(description) between 1 and 500),
  raw jsonb not null default '{}'::jsonb,
  status text not null default 'unreviewed' check (status in ('unreviewed', 'matched', 'created', 'ignored')),
  -- From biz_rules / built-in patterns; a suggestion only.
  suggested_kind text,
  suggested_category text,
  suggestion_reason text check (suggestion_reason is null or char_length(suggestion_reason) <= 200),
  matched_type text check (matched_type is null or matched_type in ('transaction', 'order', 'collection', 'payday')),
  matched_id text,
  transaction_id uuid references public.biz_transactions (id) on delete set null,
  resolved_at timestamptz,
  resolved_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

comment on table public.biz_import_lines is
  'Imported statement lines and the review queue: each is matched to a record, turned into a transaction, or ignored. service_role only.';

create index if not exists biz_import_lines_unreviewed on public.biz_import_lines (posted_on) where status = 'unreviewed';

create table if not exists public.biz_recurring_expenses (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 120),
  amount_cents bigint not null check (amount_cents > 0 and amount_cents <= 10000000),
  cadence text not null check (cadence in ('weekly', 'monthly', 'quarterly', 'yearly')),
  next_due_on date not null,
  expense_category text not null default 'software',
  account_id uuid references public.biz_accounts (id) on delete set null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.biz_recurring_expenses is
  'Repeating costs (subscriptions, rent…), used to project upcoming obligations. Paying one is still recorded as an expense. service_role only.';

create table if not exists public.biz_obligations (
  id uuid primary key default gen_random_uuid(),
  direction text not null check (direction in ('payable', 'receivable')),
  description text not null check (char_length(description) between 1 and 300),
  amount_cents bigint not null check (amount_cents > 0 and amount_cents <= 100000000),
  due_on date,
  status text not null default 'open' check (status in ('open', 'settled', 'cancelled')),
  transaction_id uuid references public.biz_transactions (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  settled_at timestamptz
);

comment on table public.biz_obligations is 'One-off amounts the business owes or is owed. service_role only.';

create table if not exists public.biz_order_fees (
  order_id uuid primary key references public.orders (id) on delete cascade,
  provider text not null check (provider in ('stripe', 'paypal')),
  fee_cents bigint not null check (fee_cents between 0 and 10000000),
  net_cents bigint,
  external_ref text,
  verified_at timestamptz not null default now()
);

comment on table public.biz_order_fees is 'Processing fees per order, as reported by Stripe / PayPal. service_role only.';

create table if not exists public.biz_cogs (
  order_id uuid primary key references public.orders (id) on delete cascade,
  cogs_cents bigint not null check (cogs_cents >= 0),
  -- item_cost: every line had a recorded cost · retail_ratio / mixed: some lines
  -- were costed at the inventory cost-to-retail ratio of the time.
  method text not null check (method in ('item_cost', 'retail_ratio', 'mixed')),
  ratio_bps integer check (ratio_bps is null or ratio_bps >= 0),
  computed_at timestamptz not null default now()
);

comment on table public.biz_cogs is
  'Cost of goods sold per paid order, frozen when recorded so later purchases never rewrite past profit. service_role only.';

create table if not exists public.biz_automation_runs (
  id bigint generated always as identity primary key,
  automation text not null check (char_length(automation) between 1 and 60),
  trigger text not null check (trigger in ('schedule', 'manual')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running' check (status in ('running', 'ok', 'partial', 'error', 'skipped')),
  records integer not null default 0,
  message text check (message is null or char_length(message) <= 1000),
  detail jsonb not null default '{}'::jsonb
);

comment on table public.biz_automation_runs is 'What the business automations did and when. Pruned after 180 days. service_role only.';

create index if not exists biz_automation_runs_recent on public.biz_automation_runs (automation, started_at desc);

-- updated_at
drop trigger if exists biz_projects_set_updated_at on public.biz_projects;
create trigger biz_projects_set_updated_at before update on public.biz_projects
  for each row execute function public.tg_set_updated_at();
drop trigger if exists biz_recurring_set_updated_at on public.biz_recurring_expenses;
create trigger biz_recurring_set_updated_at before update on public.biz_recurring_expenses
  for each row execute function public.tg_set_updated_at();
drop trigger if exists biz_obligations_set_updated_at on public.biz_obligations;
create trigger biz_obligations_set_updated_at before update on public.biz_obligations
  for each row execute function public.tg_set_updated_at();

/* ------------------------------------------------------------------ *
 * Timer
 * ------------------------------------------------------------------ */

-- Ends a running entry at p_end. If that leaves nothing (p_end at or before
-- the start), the entry is removed: it never covered any time.
create or replace function public.biz_close_entry(p_entry_id uuid, p_end timestamptz)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_start timestamptz;
begin
  select started_at into v_start from public.biz_time_entries where id = p_entry_id and ended_at is null;
  if not found then return; end if;
  if p_end <= v_start then
    delete from public.biz_time_entries where id = p_entry_id;
  else
    update public.biz_time_entries
      set ended_at = least(p_end, v_start + interval '24 hours')
      where id = p_entry_id;
  end if;
end;
$$;

-- A stretch waiting for the owner's yes/no. Under a minute isn't worth asking about.
create or replace function public.biz_add_pending(
  p_user uuid, p_start timestamptz, p_end timestamptz, p_ctx jsonb, p_reason text, p_cap interval
)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_end timestamptz := least(p_end, p_start + least(p_cap, interval '24 hours'));
begin
  if p_ctx is null or v_end - p_start < interval '1 minute' then return; end if;
  insert into public.biz_time_entries
    (user_id, started_at, ended_at, category_key, collection_id, project_id, note, source, status, pending_reason, created_by)
  values (
    p_user, p_start, v_end, p_ctx->>'category_key',
    nullif(p_ctx->>'collection_id', '')::uuid, nullif(p_ctx->>'project_id', '')::uuid,
    nullif(p_ctx->>'note', ''),
    case when p_ctx->>'source' = 'auto' then 'auto' else 'timer' end,
    'pending', p_reason, p_user
  );
end;
$$;

-- Opens a stretch at p_at, or right after the person's latest counted time if
-- that's later (an action queued offline can't land inside time already logged).
create or replace function public.biz_open_entry(
  p_user uuid, p_at timestamptz, p_cat text, p_coll uuid, p_proj uuid, p_note text, p_source text, p_op_id uuid
)
returns public.biz_time_entries
language plpgsql
set search_path = public
as $$
declare
  v_start timestamptz;
  v_row public.biz_time_entries;
begin
  select greatest(p_at, coalesce(max(t.ended_at), p_at)) into v_start
  from public.biz_time_entries t
  where t.user_id = p_user and t.status = 'confirmed' and t.ended_at is not null;
  insert into public.biz_time_entries (user_id, started_at, category_key, collection_id, project_id, note, source, client_op_id, created_by)
  values (p_user, least(v_start, now()), p_cat, p_coll, p_proj, p_note, p_source, p_op_id, p_user)
  returning * into v_row;
  return v_row;
end;
$$;

create or replace function public.biz_entry_context(e public.biz_time_entries)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'category_key', e.category_key, 'collection_id', e.collection_id, 'project_id', e.project_id,
    'note', e.note, 'source', e.source)
$$;

-- Ends the person's running stretch at p_at, applying the idle rule (dashboard
-- categories and auto-tracked work count only up to the last activity once the
-- dashboard has been quiet past the limit; the quiet time is held as pending)
-- and the offline cap (time past max_offline_hours is held as pending).
create or replace function public.biz_finish_entry(p_user uuid, p_at timestamptz)
returns void
language plpgsql
set search_path = public
as $$
declare
  s public.biz_settings;
  st public.biz_timer_state;
  e public.biz_time_entries;
  v_tracking text;
  v_ctx jsonb;
  v_end timestamptz;
  v_max_offline interval;
begin
  select * into e from public.biz_time_entries where user_id = p_user and ended_at is null;
  if e.id is null then return; end if;
  select * into s from public.biz_settings where id;
  select * into st from public.biz_timer_state where user_id = p_user;
  select c.tracking into v_tracking from public.biz_categories c where c.key = e.category_key;
  v_ctx := public.biz_entry_context(e);
  v_max_offline := make_interval(hours => s.max_offline_hours);
  if (e.source = 'auto' or v_tracking = 'dashboard') and st.last_activity_at is not null
     and p_at - greatest(st.last_activity_at, e.started_at) > make_interval(mins => s.inactivity_minutes) then
    v_end := greatest(st.last_activity_at, e.started_at);
    perform public.biz_close_entry(e.id, v_end);
    perform public.biz_add_pending(p_user, v_end, p_at, v_ctx, 'idle', interval '24 hours');
  elsif e.source <> 'auto' and v_tracking = 'offline' and p_at - e.started_at > v_max_offline then
    v_end := e.started_at + v_max_offline;
    perform public.biz_close_entry(e.id, v_end);
    perform public.biz_add_pending(p_user, v_end, p_at, v_ctx, 'long_session', v_max_offline);
  else
    perform public.biz_close_entry(e.id, p_at);
  end if;
end;
$$;

-- What the timer widget shows.
create or replace function public.biz_timer_view(p_user uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'state', coalesce(st.state, 'idle'),
    'entry', case when e.id is null then null else jsonb_build_object(
      'id', e.id, 'startedAt', e.started_at, 'categoryKey', e.category_key,
      'collectionId', e.collection_id, 'projectId', e.project_id, 'note', e.note,
      'source', e.source, 'rateCents', e.rate_cents) end,
    'pausedContext', st.paused_context,
    'pausedAt', st.paused_at,
    'lastActivityAt', st.last_activity_at,
    'notice', st.notice,
    'serverNow', now(),
    'pendingCount', (select count(*) from public.biz_time_entries p where p.user_id = p_user and p.status = 'pending'),
    -- Confirmed seconds today (Chicago) and target compensation for them, running entry included.
    'todaySeconds', coalesce((
      select sum(extract(epoch from (least(coalesce(t.ended_at, now()), now()) - greatest(t.started_at, public.biz_local_day(now())))))
      from public.biz_time_entries t
      where t.user_id = p_user and t.status = 'confirmed'
        and coalesce(t.ended_at, now()) > public.biz_local_day(now())
    ), 0)::bigint,
    'todayTargetCents', coalesce((
      select round(sum(extract(epoch from (least(coalesce(t.ended_at, now()), now()) - greatest(t.started_at, public.biz_local_day(now())))) * t.rate_cents) / 3600)
      from public.biz_time_entries t
      where t.user_id = p_user and t.status = 'confirmed'
        and coalesce(t.ended_at, now()) > public.biz_local_day(now())
    ), 0)::bigint
  )
  from (select p_user as uid) u
  left join public.biz_timer_state st on st.user_id = u.uid
  left join public.biz_time_entries e on e.user_id = u.uid and e.ended_at is null
$$;

-- The timer state machine. One call = one action, applied atomically with the
-- person's timer row locked, so two devices can't race it.
--
--   state      read only (also settles an auto entry that went idle / a forgotten timer)
--   start      {categoryKey, collectionId?, projectId?, note?}  (takes over an auto entry)
--   switch     same args: ends the running stretch, starts the next one
--   retag      same args: changes the running stretch in place (no split)
--   pause | resume | stop
--   keep       "still working" during an idle prompt: the quiet time counts
--   heartbeat  {firstAt, lastAt, actions, page?, categoryKey?, collectionId?}: dashboard activity
--
-- Every action may carry opId (applied once) and at (when it happened, for
-- actions queued offline; kept within the last 7 days and never in the future).
--
-- Idle rule: a stretch in a 'dashboard' category, or any auto-tracked stretch,
-- stops counting at the last activity once the dashboard has been quiet for
-- inactivity_minutes; the quiet time becomes a pending entry the owner can
-- confirm. 'offline' categories have no idle rule, but time past
-- max_offline_hours in one stretch is held as pending.
create or replace function public.biz_timer_op(p_user uuid, p_op text, p_args jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_args jsonb := coalesce(p_args, '{}'::jsonb);
  v_op_id uuid := nullif(v_args->>'opId', '')::uuid;
  v_prior jsonb;
  s public.biz_settings;
  st public.biz_timer_state;
  e public.biz_time_entries;
  v_tracking text;
  v_idle interval;
  v_max_offline interval;
  v_at timestamptz;
  v_end timestamptz;
  v_first timestamptz;
  v_last timestamptz;
  v_ctx jsonb;
  v_cat text;
  v_coll uuid;
  v_proj uuid;
  v_note text;
  v_result jsonb;
begin
  if p_user is null then
    raise exception 'A user is required.' using errcode = '22023';
  end if;
  if p_op not in ('state', 'start', 'switch', 'retag', 'pause', 'resume', 'stop', 'keep', 'heartbeat') then
    raise exception 'Unknown timer action.' using errcode = '22023';
  end if;

  if v_op_id is not null then
    select o.result into v_prior from public.biz_timer_ops o where o.op_id = v_op_id and o.user_id = p_user;
    if found then return v_prior; end if;
  end if;

  select * into s from public.biz_settings where id;
  v_idle := make_interval(mins => s.inactivity_minutes);
  v_max_offline := make_interval(hours => s.max_offline_hours);

  insert into public.biz_timer_state (user_id) values (p_user) on conflict (user_id) do nothing;
  select * into st from public.biz_timer_state where user_id = p_user for update;

  v_at := coalesce(nullif(v_args->>'at', '')::timestamptz, v_now);
  if v_at < v_now - interval '7 days' then
    raise exception 'That timer action is more than 7 days old.' using errcode = '22023';
  end if;
  v_at := least(v_at, v_now);

  -- Context for start / switch / retag.
  if p_op in ('start', 'switch', 'retag') then
    v_cat := nullif(v_args->>'categoryKey', '');
    if v_cat is null or not exists (select 1 from public.biz_categories c where c.key = v_cat and c.active) then
      raise exception 'Choose a work category.' using errcode = '22023';
    end if;
    v_coll := nullif(v_args->>'collectionId', '')::uuid;
    v_proj := nullif(v_args->>'projectId', '')::uuid;
    v_note := left(nullif(btrim(coalesce(v_args->>'note', '')), ''), 500);
  end if;

  select * into e from public.biz_time_entries where user_id = p_user and ended_at is null;

  -- 1. Settle: an auto stretch that went quiet ends at its last activity; a
  --    forgotten timer is closed out; an over-long offline stretch is capped.
  if e.id is not null then
    select c.tracking into v_tracking from public.biz_categories c where c.key = e.category_key;
    if e.source = 'auto' and st.last_activity_at is not null and v_now - st.last_activity_at > v_idle then
      perform public.biz_close_entry(e.id, greatest(st.last_activity_at, e.started_at));
      update public.biz_timer_state set state = 'idle', entry_id = null,
        idle_since = greatest(st.last_activity_at, e.started_at), idle_context = public.biz_entry_context(e)
        where user_id = p_user returning * into st;
      e := null;
    elsif e.source <> 'auto' and v_tracking = 'dashboard'
          and coalesce(st.last_activity_at, e.started_at) < v_now - interval '12 hours' then
      v_end := greatest(coalesce(st.last_activity_at, e.started_at), e.started_at);
      perform public.biz_close_entry(e.id, v_end);
      perform public.biz_add_pending(p_user, v_end, v_now, public.biz_entry_context(e), 'stale_timer', v_max_offline);
      update public.biz_timer_state set state = 'idle', entry_id = null, notice = 'stale_timer'
        where user_id = p_user returning * into st;
      e := null;
    elsif e.source <> 'auto' and v_tracking = 'offline' and v_now - e.started_at > v_max_offline then
      v_end := e.started_at + v_max_offline;
      perform public.biz_close_entry(e.id, v_end);
      perform public.biz_add_pending(p_user, v_end, v_now, public.biz_entry_context(e), 'long_session', v_max_offline);
      update public.biz_timer_state set state = 'idle', entry_id = null, notice = 'long_session'
        where user_id = p_user returning * into st;
      e := null;
    end if;
  end if;
  if e.id is not null and v_at <= e.started_at then
    v_at := e.started_at;
  end if;

  -- 2. The action.
  if p_op = 'state' then
    null;

  elsif p_op = 'heartbeat' then
    v_first := least(coalesce(nullif(v_args->>'firstAt', '')::timestamptz, v_at), v_now);
    v_last := least(greatest(coalesce(nullif(v_args->>'lastAt', '')::timestamptz, v_first), v_first), v_now);
    if v_last < v_now - interval '7 days' then
      v_result := public.biz_timer_view(p_user);
      return v_result;
    end if;
    if e.id is not null then
      select c.tracking into v_tracking from public.biz_categories c where c.key = e.category_key;
      if e.source <> 'auto' and v_tracking = 'dashboard' and st.last_activity_at is not null
         and v_first - greatest(st.last_activity_at, e.started_at) > v_idle then
        -- Back after a quiet stretch: that stretch waits for confirmation.
        v_end := greatest(st.last_activity_at, e.started_at);
        perform public.biz_close_entry(e.id, v_end);
        perform public.biz_add_pending(p_user, v_end, v_first, public.biz_entry_context(e), 'idle', interval '24 hours');
        e := public.biz_open_entry(p_user, v_first, e.category_key, e.collection_id, e.project_id, e.note, e.source, null);
        update public.biz_timer_state set entry_id = e.id where user_id = p_user;
      elsif e.source = 'auto' and nullif(v_args->>'categoryKey', '') is not null
            and exists (select 1 from public.biz_categories c where c.key = v_args->>'categoryKey' and c.active)
            and (v_args->>'categoryKey' <> e.category_key
                 or nullif(v_args->>'collectionId', '')::uuid is distinct from e.collection_id) then
        -- Auto tracking follows the work to a different kind of task.
        perform public.biz_close_entry(e.id, v_first);
        e := public.biz_open_entry(p_user, greatest(v_first, e.started_at), v_args->>'categoryKey',
                                   nullif(v_args->>'collectionId', '')::uuid, null, null, 'auto', null);
        update public.biz_timer_state set entry_id = e.id where user_id = p_user;
      end if;
      update public.biz_time_entries
        set evidence = jsonb_set(
              jsonb_set(evidence, '{actions}', to_jsonb(coalesce((evidence->>'actions')::int, 0) + greatest(coalesce((v_args->>'actions')::int, 0), 0))),
              '{pages}',
              coalesce(evidence->'pages', '{}'::jsonb) || case when nullif(v_args->>'page', '') is null then '{}'::jsonb
                else jsonb_build_object(left(v_args->>'page', 40), coalesce((evidence->'pages'->>left(v_args->>'page', 40))::int, 0) + greatest(coalesce((v_args->>'actions')::int, 0), 0)) end)
        where id = e.id;
    elsif st.state = 'idle' and s.auto_track and nullif(v_args->>'categoryKey', '') is not null
          and exists (select 1 from public.biz_categories c where c.key = v_args->>'categoryKey' and c.active) then
      -- Work resumed soon after an auto stretch ended: offer the gap.
      if st.idle_since is not null and v_first - st.idle_since > v_idle and v_first - st.idle_since <= interval '2 hours' then
        perform public.biz_add_pending(p_user, st.idle_since, v_first, st.idle_context, 'idle', interval '2 hours');
      end if;
      e := public.biz_open_entry(p_user, v_first, v_args->>'categoryKey', nullif(v_args->>'collectionId', '')::uuid,
                                 null, null, 'auto', null);
      update public.biz_time_entries
        set evidence = jsonb_build_object('actions', greatest(coalesce((v_args->>'actions')::int, 0), 0),
              'pages', case when nullif(v_args->>'page', '') is null then '{}'::jsonb
                else jsonb_build_object(left(v_args->>'page', 40), greatest(coalesce((v_args->>'actions')::int, 0), 0)) end)
        where id = e.id;
      update public.biz_timer_state set state = 'running', entry_id = e.id, idle_since = null, idle_context = null
        where user_id = p_user;
    end if;
    update public.biz_timer_state
      set last_activity_at = greatest(coalesce(last_activity_at, v_last), v_last), last_heartbeat_at = v_now
      where user_id = p_user;

  elsif p_op = 'start' then
    if e.id is not null and e.source <> 'auto' then
      raise exception 'A timer is already running. Switch or stop it first.' using errcode = 'P0001', hint = 'already_running';
    end if;
    if e.id is not null then
      perform public.biz_close_entry(e.id, v_at);
    end if;
    e := public.biz_open_entry(p_user, v_at, v_cat, v_coll, v_proj, v_note, 'timer', v_op_id);
    update public.biz_timer_state
      set state = 'running', entry_id = e.id, paused_context = null, paused_at = null,
          idle_since = null, idle_context = null, notice = null,
          last_activity_at = greatest(coalesce(last_activity_at, v_at), v_at)
      where user_id = p_user;

  elsif p_op in ('switch', 'retag') then
    if e.id is null then
      raise exception 'No timer is running.' using errcode = 'P0001', hint = 'not_running';
    end if;
    if p_op = 'retag' then
      update public.biz_time_entries
        set category_key = v_cat, collection_id = v_coll, project_id = v_proj, note = v_note,
            source = case when source = 'auto' then 'timer' else source end
        where id = e.id;
    else
      perform public.biz_finish_entry(p_user, v_at);
      e := public.biz_open_entry(p_user, v_at, v_cat, v_coll, v_proj, v_note, 'timer', v_op_id);
      update public.biz_timer_state set state = 'running', entry_id = e.id, notice = null where user_id = p_user;
    end if;
    update public.biz_timer_state set last_activity_at = greatest(coalesce(last_activity_at, v_at), v_at)
      where user_id = p_user;

  elsif p_op in ('pause', 'stop') then
    if e.id is not null then
      v_ctx := public.biz_entry_context(e);
      perform public.biz_finish_entry(p_user, v_at);
      if p_op = 'pause' then
        update public.biz_timer_state set state = 'paused', entry_id = null, paused_context = v_ctx, paused_at = v_at
          where user_id = p_user;
      else
        update public.biz_timer_state set state = 'idle', entry_id = null, paused_context = null, paused_at = null, notice = null
          where user_id = p_user;
      end if;
    elsif st.state = 'paused' and p_op = 'stop' then
      update public.biz_timer_state set state = 'idle', paused_context = null, paused_at = null, notice = null
        where user_id = p_user;
    end if;

  elsif p_op = 'resume' then
    if e.id is not null then
      null; -- already running
    elsif st.state = 'paused' and st.paused_context is not null then
      e := public.biz_open_entry(p_user, greatest(v_at, coalesce(st.paused_at, v_at)), st.paused_context->>'category_key',
                                 nullif(st.paused_context->>'collection_id', '')::uuid, nullif(st.paused_context->>'project_id', '')::uuid,
                                 nullif(st.paused_context->>'note', ''), 'timer', v_op_id);
      update public.biz_timer_state
        set state = 'running', entry_id = e.id, paused_context = null, paused_at = null,
            last_activity_at = greatest(coalesce(last_activity_at, v_at), v_at)
        where user_id = p_user;
    else
      raise exception 'Nothing is paused.' using errcode = 'P0001', hint = 'not_paused';
    end if;

  elsif p_op = 'keep' then
    update public.biz_timer_state set last_activity_at = v_at, notice = null where user_id = p_user;
  end if;

  v_result := public.biz_timer_view(p_user);
  if v_op_id is not null and p_op not in ('state', 'heartbeat') then
    insert into public.biz_timer_ops (op_id, user_id, op, result) values (v_op_id, p_user, p_op, v_result)
    on conflict (op_id) do nothing;
  end if;
  return v_result;
end;
$$;

-- Confirms pending entries one by one; one that would overlap counted time is
-- reported instead of failing the rest.
create or replace function public.biz_confirm_entries(p_user uuid, p_ids uuid[])
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_id uuid;
  v_ok uuid[] := '{}';
  v_conflicts uuid[] := '{}';
begin
  foreach v_id in array coalesce(p_ids, '{}') loop
    begin
      update public.biz_time_entries
        set status = 'confirmed', pending_reason = null
        where id = v_id and user_id = p_user and status = 'pending';
      if found then v_ok := v_ok || v_id; end if;
    exception when exclusion_violation then
      v_conflicts := v_conflicts || v_id;
    end;
  end loop;
  return jsonb_build_object('confirmed', to_jsonb(v_ok), 'conflicts', to_jsonb(v_conflicts));
end;
$$;

/* ------------------------------------------------------------------ *
 * Money: deterministic totals for the API (no AI, no estimates hidden)
 * ------------------------------------------------------------------ */

-- Everything that happened in [p_start, p_end) that profit, compensation and
-- the payday need, as raw sums. The API does the arithmetic on top
-- (src/admin/utils/business.ts) so it's unit-tested in one place.
create or replace function public.biz_period_totals(p_start timestamptz, p_end timestamptz)
returns jsonb
language sql
stable
set search_path = public
as $$
  with s as (select * from public.biz_settings where id),
  bounds as (
    select (p_start at time zone 'America/Chicago')::date as d0, (p_end at time zone 'America/Chicago')::date as d1
  ),
  o as (
    select o.id, o.channel, o.payment_provider, o.subtotal_cents, o.discount_cents, o.shipping_cents,
           coalesce(o.tax_cents, 0) tax_cents, coalesce(o.postage_cost_cents, 0) postage_cents,
           greatest(coalesce(o.amount_due_cents, o.total_cents), 0) charged_cents,
           f.fee_cents verified_fee, c.cogs_cents, c.method cogs_method,
           coalesce((select sum(oi.line_total_cents) from public.order_items oi
                      join public.inventory_items ii on ii.id = oi.inventory_item_id
                     where oi.order_id = o.id and ii.ownership = 'consigned'), 0) consigned_cents
    from public.orders o
    left join public.biz_order_fees f on f.order_id = o.id
    left join public.biz_cogs c on c.order_id = o.id
    where o.paid_at >= p_start and o.paid_at < p_end and o.payment_status in ('paid', 'refunded')
  ),
  t as (
    select x.* from public.biz_transactions x, bounds b
    where x.voided_at is null and x.occurred_on >= b.d0 and x.occurred_on < b.d1
  ),
  leads as (
    select ss.id, ss.purchase_amount_cents, coalesce(ss.acquisition_cost_cents, 0) acq
    from public.sell_submissions ss
    where ss.status = 'completed' and ss.purchase_amount_cents is not null
      and coalesce(ss.closed_at, ss.updated_at) >= p_start and coalesce(ss.closed_at, ss.updated_at) < p_end
  ),
  te as (
    select e.*, c.bucket,
           extract(epoch from (least(coalesce(e.ended_at, now()), p_end, now()) - greatest(e.started_at, p_start))) secs
    from public.biz_time_entries e join public.biz_categories c on c.key = e.category_key
    where e.status = 'confirmed' and e.started_at < p_end and coalesce(e.ended_at, now()) > p_start
  )
  select jsonb_build_object(
    'start', p_start, 'end', p_end,
    'orders', (select jsonb_build_object(
        'count', count(*),
        'merchandiseCents', coalesce(sum(subtotal_cents - coalesce(discount_cents, 0) - consigned_cents), 0),
        'consignedCents', coalesce(sum(consigned_cents), 0),
        'shippingIncomeCents', coalesce(sum(shipping_cents), 0),
        'salesTaxCents', coalesce(sum(tax_cents), 0),
        'postageCents', coalesce(sum(postage_cents), 0),
        'feesVerifiedCents', coalesce(sum(verified_fee), 0),
        'feesEstimatedCents', coalesce(sum(
            case when verified_fee is null and payment_provider in ('stripe', 'paypal') and charged_cents > 0
                 then round(charged_cents * (select est_fee_bps from s) / 10000.0) + (select est_fee_fixed_cents from s)
                 else 0 end), 0),
        'feesUnverifiedCount', count(*) filter (where verified_fee is null and payment_provider in ('stripe', 'paypal') and charged_cents > 0),
        'cogsCents', coalesce(sum(cogs_cents), 0),
        'cogsEstimatedCents', coalesce(sum(cogs_cents) filter (where cogs_method <> 'item_cost'), 0),
        'cogsMissingCount', count(*) filter (where cogs_cents is null),
        'byChannel', (select coalesce(jsonb_object_agg(ch, n), '{}'::jsonb) from (select channel::text ch, count(*) n from o group by 1) z)
      ) from o),
    'refundsCents', coalesce((select sum(r.amount_cents) from public.order_refunds r
                               where r.created_at >= p_start and r.created_at < p_end), 0),
    'consignmentCommissionCents', coalesce((select sum(cs.commission_cents) from public.consignment_sales cs
                                             where cs.sold_at >= p_start and cs.sold_at < p_end and cs.cancelled_at is null), 0),
    'external', (select jsonb_build_object(
        'salesCents', coalesce(sum(amount_cents) filter (where kind = 'external_sale'), 0),
        'taxCents', coalesce(sum(tax_cents) filter (where kind = 'external_sale'), 0),
        'feeCents', coalesce(sum(fee_cents) filter (where kind = 'external_sale'), 0),
        'shippingCostCents', coalesce(sum(shipping_cost_cents) filter (where kind = 'external_sale'), 0),
        'cogsCents', coalesce(sum(cogs_cents) filter (where kind = 'external_sale'), 0),
        'cogsEstimatedCents', coalesce(sum(cogs_cents) filter (where kind = 'external_sale' and cogs_estimated), 0),
        'cogsMissingCount', count(*) filter (where kind = 'external_sale' and cogs_cents is null),
        'refundsCents', coalesce(sum(amount_cents) filter (where kind = 'refund_issued'), 0),
        'byChannel', (select coalesce(jsonb_object_agg(ch, n), '{}'::jsonb) from (
            select coalesce(channel, 'other') ch, sum(amount_cents) n from t where kind = 'external_sale' group by 1) z)
      ) from t),
    'expenses', (select jsonb_build_object(
        'totalCents', coalesce(sum(amount_cents), 0),
        'byCategory', (select coalesce(jsonb_object_agg(cat, n), '{}'::jsonb) from (
            select expense_category cat, sum(amount_cents) n from t where kind = 'expense' group by 1) z)
      ) from t where kind = 'expense'),
    'purchases', jsonb_build_object(
        'leadCount', (select count(*) from leads),
        'leadCents', coalesce((select sum(purchase_amount_cents + acq) from leads), 0),
        'otherCount', (select count(*) from t where kind = 'collection_purchase'),
        'otherCents', coalesce((select sum(amount_cents) from t where kind = 'collection_purchase'), 0)),
    'owner', (select jsonb_build_object(
        'drawsHourlyCents', coalesce(sum(amount_cents) filter (where kind = 'owner_draw' and draw_kind = 'hourly'), 0),
        'drawsDiscretionaryCents', coalesce(sum(amount_cents) filter (where kind = 'owner_draw' and draw_kind = 'discretionary'), 0),
        'contributionsCents', coalesce(sum(amount_cents) filter (where kind = 'owner_contribution'), 0),
        'drawCount', count(*) filter (where kind = 'owner_draw')
      ) from t),
    'taxes', (select jsonb_build_object(
        'incomeTaxPaidCents', coalesce(sum(amount_cents) filter (where kind = 'income_tax_payment'), 0),
        'salesTaxRemittedCents', coalesce(sum(amount_cents) filter (where kind = 'sales_tax_remittance'), 0)
      ) from t),
    'time', jsonb_build_object(
        'seconds', coalesce((select round(sum(secs)) from te where secs > 0), 0),
        'targetCents', coalesce((select round(sum(secs * rate_cents) / 3600) from te where secs > 0), 0),
        'byBucket', (select coalesce(jsonb_object_agg(bucket, n), '{}'::jsonb) from (
            select bucket, round(sum(secs)) n from te where secs > 0 group by 1) z),
        'byCategory', (select coalesce(jsonb_object_agg(category_key, n), '{}'::jsonb) from (
            select category_key, round(sum(secs)) n from te where secs > 0 group by 1) z),
        'pendingCount', (select count(*) from public.biz_time_entries p
                           where p.status = 'pending' and p.started_at < p_end and p.ended_at > p_start),
        'running', exists (select 1 from te where ended_at is null))
  )
$$;

-- Where the business stands right now: balances, inventory, liabilities.
create or replace function public.biz_position()
returns jsonb
language sql
stable
set search_path = public
as $$
  with s as (select * from public.biz_settings where id),
  r as (select * from public.biz_resets where status = 'active'),
  latest as (
    select distinct on (b.account_id) b.account_id, b.as_of, b.available_cents, b.pending_cents, b.source
    from public.biz_balance_snapshots b
    order by b.account_id, b.as_of desc, b.id desc
  ),
  inv as (
    select
      coalesce(sum(i.price_cents::bigint * i.quantity), 0) retail_cents,
      coalesce(sum(i.cost_cents::bigint * i.quantity) filter (where i.cost_cents is not null), 0) costed_cost_cents,
      coalesce(sum(i.price_cents::bigint * i.quantity) filter (where i.cost_cents is null), 0) uncosted_retail_cents,
      count(*) filter (where i.cost_cents is null) uncosted_lines,
      count(*) lines,
      coalesce(sum(i.quantity), 0) units
    from public.inventory_items i
    where i.status in ('active', 'reserved') and i.quantity > 0 and coalesce(i.ownership, 'business') = 'business'
  ),
  since_reset as (
    select
      coalesce((select sum(ss.purchase_amount_cents + coalesce(ss.acquisition_cost_cents, 0)) from public.sell_submissions ss
                 where ss.status = 'completed' and ss.purchase_amount_cents is not null
                   and coalesce(ss.closed_at, ss.updated_at) >= r.reset_at), 0) lead_purchases,
      coalesce((select sum(x.amount_cents) from public.biz_transactions x
                 where x.voided_at is null and x.kind = 'collection_purchase'
                   and x.occurred_on >= (r.reset_at at time zone 'America/Chicago')::date), 0) other_purchases,
      coalesce((select sum(c.cogs_cents) from public.biz_cogs c join public.orders o on o.id = c.order_id
                 where o.paid_at >= r.reset_at), 0) order_cogs,
      coalesce((select sum(x.cogs_cents) from public.biz_transactions x
                 where x.voided_at is null and x.kind = 'external_sale'
                   and x.occurred_on >= (r.reset_at at time zone 'America/Chicago')::date), 0) external_cogs
    from r
  )
  select jsonb_build_object(
    'asOf', now(),
    'accounts', coalesce((select jsonb_agg(jsonb_build_object(
        'id', a.id, 'name', a.name, 'kind', a.kind, 'provider', a.provider, 'countsAsCash', a.counts_as_cash,
        'availableCents', l.available_cents, 'pendingCents', l.pending_cents, 'asOf', l.as_of, 'source', l.source)
        order by a.sort, a.name)
      from public.biz_accounts a left join latest l on l.account_id = a.id where a.active), '[]'::jsonb),
    'inventory', (select jsonb_build_object(
        'retailCents', retail_cents, 'costedCostCents', costed_cost_cents, 'uncostedRetailCents', uncosted_retail_cents,
        'uncostedLines', uncosted_lines, 'lines', lines, 'units', units) from inv),
    'reset', (select jsonb_build_object(
        'id', r.id, 'resetAt', r.reset_at, 'inventoryCostBasisCents', r.inventory_cost_basis_cents,
        'startingCashCents', r.starting_cash_cents, 'startingCapitalCents', r.starting_capital_cents,
        'obligationsCents', r.obligations_cents, 'taxReserveCents', r.tax_reserve_cents,
        'liquidationPlanned', r.liquidation_planned, 'expectedLiquidationCents', r.expected_liquidation_cents,
        'purchasesSinceCents', sr.lead_purchases + sr.other_purchases,
        'cogsSinceCents', sr.order_cogs + sr.external_cogs,
        'poolRemainingCents', greatest(r.inventory_cost_basis_cents + sr.lead_purchases + sr.other_purchases - sr.order_cogs - sr.external_cogs, 0))
      from r cross join since_reset sr),
    'storeCreditOutstandingCents', coalesce((select sum(amount_cents) from public.store_credit_transactions), 0),
    'payables', (select jsonb_build_object(
        'openCents', coalesce(sum(amount_cents), 0),
        'dueSoonCents', coalesce(sum(amount_cents) filter (where due_on is null or due_on <= ((now() at time zone 'America/Chicago')::date + (select obligations_horizon_days from s))), 0),
        'count', count(*))
      from public.biz_obligations where status = 'open' and direction = 'payable'),
    'receivablesCents', coalesce((select sum(amount_cents) from public.biz_obligations where status = 'open' and direction = 'receivable'), 0),
    'recurring', coalesce((select jsonb_agg(jsonb_build_object(
        'id', x.id, 'name', x.name, 'amountCents', x.amount_cents, 'cadence', x.cadence, 'nextDueOn', x.next_due_on,
        'expenseCategory', x.expense_category) order by x.next_due_on)
      from public.biz_recurring_expenses x where x.active), '[]'::jsonb),
    'salesTax', jsonb_build_object(
        'collectedCents',
          coalesce((select sum(coalesce(o.tax_cents, 0)) from public.orders o where o.paid_at is not null and o.payment_status = 'paid'), 0)
          + coalesce((select sum(x.tax_cents) from public.biz_transactions x where x.voided_at is null and x.kind = 'external_sale'), 0),
        'remittedCents', coalesce((select sum(x.amount_cents) from public.biz_transactions x where x.voided_at is null and x.kind = 'sales_tax_remittance'), 0)),
    'review', jsonb_build_object(
        'importLines', (select count(*) from public.biz_import_lines where status = 'unreviewed'),
        'transactions', (select count(*) from public.biz_transactions where needs_review and voided_at is null),
        'timeEntries', (select count(*) from public.biz_time_entries where status = 'pending'))
  )
$$;

/* ------------------------------------------------------------------ *
 * Cost of goods sold
 * ------------------------------------------------------------------ */

-- Records COGS for paid orders that don't have it yet (after the active reset,
-- or all of them without one). A line uses its inventory item's cost when it
-- has one; otherwise the inventory cost-to-retail ratio at the time of
-- recording (cost pool left for uncosted cards / their list value). Without a
-- reset there's no pool, so an order with an uncosted line is left out and
-- reported as missing. Once written, a row is never recomputed.
create or replace function public.biz_record_cogs(p_limit integer default 500)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_reset public.biz_resets;
  v_pos jsonb;
  v_pool bigint;
  v_costed bigint;
  v_uncosted_retail bigint;
  v_order record;
  v_item_cost bigint;
  v_uncosted_line bigint;
  v_cogs bigint;
  v_ratio numeric;
  v_written integer := 0;
  v_skipped integer := 0;
begin
  select * into v_reset from public.biz_resets where status = 'active';

  for v_order in
    select o.id
    from public.orders o
    where o.paid_at is not null and o.payment_status in ('paid', 'refunded')
      and (v_reset.id is null or o.paid_at >= v_reset.reset_at)
      and not exists (select 1 from public.biz_cogs c where c.order_id = o.id)
    order by o.paid_at
    limit greatest(least(coalesce(p_limit, 500), 2000), 1)
  loop
    select
      coalesce(sum(ii.cost_cents::bigint * oi.quantity) filter (where ii.cost_cents is not null), 0),
      coalesce(sum(oi.line_total_cents) filter (where ii.cost_cents is null), 0)
    into v_item_cost, v_uncosted_line
    from public.order_items oi
    left join public.inventory_items ii on ii.id = oi.inventory_item_id
    where oi.order_id = v_order.id and coalesce(ii.ownership, 'business') = 'business';

    v_ratio := null;
    if v_uncosted_line > 0 then
      if v_reset.id is null then
        v_skipped := v_skipped + 1;
        continue;
      end if;
      v_pos := public.biz_position();
      v_pool := coalesce((v_pos->'reset'->>'poolRemainingCents')::bigint, 0);
      v_costed := coalesce((v_pos->'inventory'->>'costedCostCents')::bigint, 0);
      v_uncosted_retail := coalesce((v_pos->'inventory'->>'uncostedRetailCents')::bigint, 0);
      v_ratio := greatest(v_pool - v_costed, 0)::numeric / nullif(v_uncosted_retail + v_uncosted_line, 0);
      v_cogs := v_item_cost + round(v_uncosted_line * coalesce(v_ratio, 0));
    else
      v_cogs := v_item_cost;
    end if;

    insert into public.biz_cogs (order_id, cogs_cents, method, ratio_bps)
    values (
      v_order.id, v_cogs,
      case when v_uncosted_line = 0 then 'item_cost' when v_item_cost = 0 then 'retail_ratio' else 'mixed' end,
      case when v_ratio is null then null else round(v_ratio * 10000) end
    )
    on conflict (order_id) do nothing;
    v_written := v_written + 1;
  end loop;

  return jsonb_build_object('written', v_written, 'skipped', v_skipped);
end;
$$;

-- The cost-to-retail ratio right now (bps), for estimating an external sale's COGS.
create or replace function public.biz_current_cost_ratio_bps()
returns integer
language sql
stable
set search_path = public
as $$
  with p as (select public.biz_position() j)
  select case
    when jsonb_typeof(j->'reset') is distinct from 'object' then null
    when coalesce((j->'inventory'->>'uncostedRetailCents')::bigint, 0) = 0 then null
    else round(greatest((j->'reset'->>'poolRemainingCents')::bigint - (j->'inventory'->>'costedCostCents')::bigint, 0)::numeric
               * 10000 / (j->'inventory'->>'uncostedRetailCents')::bigint)::integer
  end
  from p
$$;

/* ------------------------------------------------------------------ *
 * Financial reset
 * ------------------------------------------------------------------ */

-- Starts a new reporting point: supersedes the active reset (nothing is
-- deleted), records the starting balances, and applies the new targets.
--   {resetOn (date), cashAccountId, startingCashCents, startingCapitalCents,
--    inventoryCostBasisCents, obligationsCents, taxReserveCents,
--    taxReserveAccountId?, hourlyTargetCents, weeklyGoalCents, monthlyGoalCents,
--    protectedCapitalCents,
--    liquidationPlanned, expectedLiquidationCents?, note?}
create or replace function public.biz_apply_reset(p_user uuid, p jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_reset_at timestamptz;
  v_id uuid;
  v_inv jsonb;
begin
  if nullif(p->>'resetOn', '') is null then
    raise exception 'Choose the reset date.' using errcode = '22023';
  end if;
  v_reset_at := ((p->>'resetOn')::date)::timestamp at time zone 'America/Chicago';
  if v_reset_at > now() then
    raise exception 'The reset date can''t be in the future.' using errcode = '22023';
  end if;
  if nullif(p->>'cashAccountId', '') is null
     or not exists (select 1 from public.biz_accounts a where a.id = (p->>'cashAccountId')::uuid and a.counts_as_cash) then
    raise exception 'Choose the cash account the starting balance is in.' using errcode = '22023';
  end if;

  select public.biz_position()->'inventory' into v_inv;

  update public.biz_resets set status = 'superseded', superseded_at = now() where status = 'active';

  insert into public.biz_resets (
    reset_at, starting_cash_cents, starting_capital_cents, inventory_cost_basis_cents, inventory_retail_cents,
    obligations_cents, tax_reserve_cents, liquidation_planned, expected_liquidation_cents, note, created_by)
  values (
    v_reset_at, (p->>'startingCashCents')::bigint, (p->>'startingCapitalCents')::bigint,
    (p->>'inventoryCostBasisCents')::bigint, (v_inv->>'retailCents')::bigint,
    coalesce((p->>'obligationsCents')::bigint, 0), coalesce((p->>'taxReserveCents')::bigint, 0),
    coalesce((p->>'liquidationPlanned')::boolean, false), nullif(p->>'expectedLiquidationCents', '')::bigint,
    nullif(left(p->>'note', 1000), ''), p_user)
  returning id into v_id;

  insert into public.biz_balance_snapshots (account_id, as_of, available_cents, source, note, created_by)
  values ((p->>'cashAccountId')::uuid, v_reset_at, (p->>'startingCashCents')::bigint, 'reset', 'Starting balance (financial reset)', p_user)
  on conflict (account_id, as_of) do update set available_cents = excluded.available_cents, source = 'reset';

  if coalesce((p->>'taxReserveCents')::bigint, 0) > 0 and nullif(p->>'taxReserveAccountId', '') is not null then
    insert into public.biz_balance_snapshots (account_id, as_of, available_cents, source, note, created_by)
    values ((p->>'taxReserveAccountId')::uuid, v_reset_at, (p->>'taxReserveCents')::bigint, 'reset', 'Tax reserve at the financial reset', p_user)
    on conflict (account_id, as_of) do update set available_cents = excluded.available_cents, source = 'reset';
  end if;

  if coalesce((p->>'obligationsCents')::bigint, 0) > 0 then
    insert into public.biz_obligations (direction, description, amount_cents, status)
    values ('payable', 'Outstanding obligations at the financial reset', (p->>'obligationsCents')::bigint, 'open');
  end if;

  update public.biz_settings set
    hourly_target_cents = coalesce((p->>'hourlyTargetCents')::integer, hourly_target_cents),
    weekly_household_goal_cents = coalesce((p->>'weeklyGoalCents')::bigint, weekly_household_goal_cents),
    monthly_household_goal_cents = coalesce((p->>'monthlyGoalCents')::bigint, monthly_household_goal_cents),
    protected_capital_cents = coalesce((p->>'protectedCapitalCents')::bigint, protected_capital_cents),
    updated_by = p_user
  where id;

  return jsonb_build_object('id', v_id, 'resetAt', v_reset_at);
end;
$$;

/* ------------------------------------------------------------------ *
 * Access: service_role only
 * ------------------------------------------------------------------ */

do $$
declare
  t text;
begin
  foreach t in array array[
    'biz_settings', 'biz_rate_history', 'biz_categories', 'biz_projects', 'biz_project_benefits',
    'biz_time_entries', 'biz_timer_state', 'biz_timer_ops', 'biz_accounts', 'biz_balance_snapshots',
    'biz_resets', 'biz_paydays', 'biz_import_batches', 'biz_rules', 'biz_transactions', 'biz_import_lines',
    'biz_recurring_expenses', 'biz_obligations', 'biz_order_fees', 'biz_cogs', 'biz_automation_runs'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.biz_rate_at(timestamptz)',
    'public.tg_biz_settings_rate()',
    'public.biz_local_day(timestamptz)',
    'public.biz_pay_period(timestamptz, smallint)',
    'public.tg_biz_time_entry_rate()',
    'public.biz_close_entry(uuid, timestamptz)',
    'public.biz_add_pending(uuid, timestamptz, timestamptz, jsonb, text, interval)',
    'public.biz_open_entry(uuid, timestamptz, text, uuid, uuid, text, text, uuid)',
    'public.biz_entry_context(public.biz_time_entries)',
    'public.biz_finish_entry(uuid, timestamptz)',
    'public.biz_timer_view(uuid)',
    'public.biz_timer_op(uuid, text, jsonb)',
    'public.biz_confirm_entries(uuid, uuid[])',
    'public.biz_period_totals(timestamptz, timestamptz)',
    'public.biz_position()',
    'public.biz_record_cogs(integer)',
    'public.biz_current_cost_ratio_bps()',
    'public.biz_apply_reset(uuid, jsonb)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;
