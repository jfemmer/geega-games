-- Business mileage log (owner request, Dec 2026).
--
-- Business driving in the owner's own vehicle, for the IRS standard mileage
-- deduction: one row per trip (date, miles, business purpose, where to) —
-- what the IRS expects a mileage log to show. The deduction is miles × the
-- IRS business rate in effect on the trip's date; the rate can change during
-- a year (2026: 72.5¢ through June 30, 76¢ from July 1), so rates are kept by
-- the date they took effect, and the owner adds new ones as the IRS announces
-- them. Arithmetic is in src/admin/utils/business.ts (mileageSummary).
--
-- A tax-deduction estimate, not money spent: it never changes profit, cash or
-- the payday numbers. service_role only, like every biz_* table; read and
-- written through /api/admin/business (owner only).
--
-- Safe to run twice. Undo: supabase/rollbacks/20261210080000_business_mileage.down.sql

create table if not exists public.biz_mileage_rates (
  effective_from date primary key,
  -- Cents per business mile, e.g. 72.50.
  cents_per_mile numeric(5, 2) not null check (cents_per_mile > 0 and cents_per_mile <= 300),
  source text check (source is null or char_length(source) <= 200),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null
);

comment on table public.biz_mileage_rates is
  'IRS standard business mileage rates by the date they took effect. service_role only.';

insert into public.biz_mileage_rates (effective_from, cents_per_mile, source) values
  ('2025-01-01', 70.00, 'IRS IR-2024-312'),
  ('2026-01-01', 72.50, 'IRS Notice 2026-10'),
  ('2026-07-01', 76.00, 'IRS Announcement 2026-11')
on conflict (effective_from) do nothing;

create table if not exists public.biz_mileage_trips (
  id uuid primary key default gen_random_uuid(),
  trip_on date not null check (trip_on >= date '2000-01-01'),
  -- Total business miles for the trip (both ways for a round trip), to a tenth.
  miles numeric(7, 1) not null check (miles > 0 and miles <= 2000),
  purpose text not null check (char_length(btrim(purpose)) between 1 and 300),
  destination text check (destination is null or char_length(destination) <= 200),
  voided_at timestamptz,
  void_reason text check (void_reason is null or char_length(void_reason) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null,
  constraint biz_mileage_trips_void check ((voided_at is null) = (void_reason is null))
);

comment on table public.biz_mileage_trips is
  'Business trips in the owner''s vehicle (date, miles, purpose, destination) for the standard mileage deduction. Never deleted (voided instead). service_role only.';

create index if not exists biz_mileage_trips_on on public.biz_mileage_trips (trip_on) where voided_at is null;

drop trigger if exists biz_mileage_trips_set_updated_at on public.biz_mileage_trips;
create trigger biz_mileage_trips_set_updated_at before update on public.biz_mileage_trips
  for each row execute function public.tg_set_updated_at();

do $$
declare
  t text;
begin
  foreach t in array array['biz_mileage_rates', 'biz_mileage_trips'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end;
$$;
