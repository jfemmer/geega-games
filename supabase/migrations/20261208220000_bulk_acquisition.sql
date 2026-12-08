-- Buying bulk: what sellers can tell us about a collection, what each deal
-- costs and earns, the owner's bulk rates, and visits to the sell pages.
--
-- Additive only: new nullable columns, two new tables, two new functions.
-- Nothing existing is changed or removed, and the site works the same before
-- and after it runs. To undo it: supabase/rollbacks/20261208220000_bulk_acquisition.down.sql
-- (which discards anything entered in these columns and tables).
--
--   sell_submissions     + estimated_card_count, sorted_state,
--                          overall_condition, asking_price_cents (from the
--                          seller, all optional)
--                        + expected_resale_cents, acquisition_cost_cents,
--                          realized_revenue_cents (staff)
--                        Already staff-read-only (RLS) and service_role-write-only.
--   bulk_buy_rates       one row per kind of bulk. Seeded with NO rate and
--                        hidden: nothing is published until the owner sets it.
--   bulk_buy_settings    one row: the estimate on/off (off), a minimum, a
--                        shipping note.
--   bulk_buy_public()    what shoppers may see: nothing unless it's turned on.
--   admin_sell_visits()  staff only: people who visited the sell pages, by
--                        where they came from and by page.

-- ---------------------------------------------------------------------------
-- sell_submissions
-- ---------------------------------------------------------------------------

alter table public.sell_submissions
  add column if not exists estimated_card_count integer,
  add column if not exists sorted_state text,
  add column if not exists overall_condition text,
  add column if not exists asking_price_cents integer,
  add column if not exists expected_resale_cents integer,
  add column if not exists acquisition_cost_cents integer,
  add column if not exists realized_revenue_cents integer;

alter table public.sell_submissions
  drop constraint if exists sell_submissions_bulk_fields_check;
alter table public.sell_submissions
  add constraint sell_submissions_bulk_fields_check check (
    (estimated_card_count is null or estimated_card_count between 1 and 5000000)
    and (sorted_state is null or sorted_state in ('unsorted', 'partly', 'sorted', 'not_sure'))
    and (overall_condition is null or overall_condition in ('mostly_clean', 'mixed', 'played', 'damaged', 'not_sure'))
    and (asking_price_cents is null or asking_price_cents between 1 and 100000000)
    and (expected_resale_cents is null or expected_resale_cents between 0 and 100000000)
    and (acquisition_cost_cents is null or acquisition_cost_cents between 0 and 100000000)
    and (realized_revenue_cents is null or realized_revenue_cents between 0 and 100000000)
  );

comment on column public.sell_submissions.estimated_card_count is 'The seller''s own rough count. Optional.';
comment on column public.sell_submissions.acquisition_cost_cents is 'Staff only: gas, postage and fees to get the cards, beyond the price paid.';
comment on column public.sell_submissions.expected_resale_cents is 'Staff only: what the cards should bring in, after selling fees.';
comment on column public.sell_submissions.realized_revenue_cents is 'Staff only: what the cards have brought in so far.';

-- ---------------------------------------------------------------------------
-- Bulk rates
-- ---------------------------------------------------------------------------

create table if not exists public.bulk_buy_rates (
  category text primary key check (category in (
    'commons_uncommons', 'rares', 'mythics', 'foils', 'basic_lands', 'unsorted'
  )),
  rate_per_thousand_cents integer check (rate_per_thousand_cents is null or rate_per_thousand_cents between 1 and 1000000),
  active boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null,
  constraint bulk_buy_rates_active_needs_rate check (not active or rate_per_thousand_cents is not null)
);

comment on table public.bulk_buy_rates is
  'What Geega Games pays per 1,000 bulk cards, by kind. Set by the owner in the admin; shoppers see active ones only through bulk_buy_public(), and only while bulk_buy_settings.estimator_enabled.';

insert into public.bulk_buy_rates (category) values
  ('commons_uncommons'), ('rares'), ('mythics'), ('foils'), ('basic_lands'), ('unsorted')
on conflict (category) do nothing;

create table if not exists public.bulk_buy_settings (
  id boolean primary key default true check (id),
  estimator_enabled boolean not null default false,
  minimum_cards integer check (minimum_cards is null or minimum_cards between 1 and 1000000),
  shipping_note text check (shipping_note is null or char_length(shipping_note) between 1 and 400),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);

comment on table public.bulk_buy_settings is
  'One row: whether the bulk value estimate is shown to shoppers (off until the owner turns it on), the minimum, and a shipping note.';

insert into public.bulk_buy_settings (id) values (true) on conflict (id) do nothing;

create index if not exists bulk_buy_rates_updated_by_idx on public.bulk_buy_rates (updated_by);
create index if not exists bulk_buy_settings_updated_by_idx on public.bulk_buy_settings (updated_by);

drop trigger if exists bulk_buy_rates_set_updated_at on public.bulk_buy_rates;
create trigger bulk_buy_rates_set_updated_at before update on public.bulk_buy_rates
  for each row execute function public.tg_set_updated_at();
drop trigger if exists bulk_buy_settings_set_updated_at on public.bulk_buy_settings;
create trigger bulk_buy_settings_set_updated_at before update on public.bulk_buy_settings
  for each row execute function public.tg_set_updated_at();

-- Staff read; nobody but the API (service_role) writes.
alter table public.bulk_buy_rates enable row level security;
alter table public.bulk_buy_settings enable row level security;

drop policy if exists bulk_buy_rates_select on public.bulk_buy_rates;
create policy bulk_buy_rates_select on public.bulk_buy_rates
  for select to authenticated using ((select public.is_staff()));
drop policy if exists bulk_buy_settings_select on public.bulk_buy_settings;
create policy bulk_buy_settings_select on public.bulk_buy_settings
  for select to authenticated using ((select public.is_staff()));

revoke all on public.bulk_buy_rates from anon, authenticated;
revoke all on public.bulk_buy_settings from anon, authenticated;
grant select on public.bulk_buy_rates to authenticated;
grant select on public.bulk_buy_settings to authenticated;
grant select, insert, update on public.bulk_buy_rates to service_role;
grant select, insert, update on public.bulk_buy_settings to service_role;

create or replace function public.bulk_buy_public()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'estimatorEnabled', s.estimator_enabled,
    'rates', case when s.estimator_enabled then coalesce((
      select jsonb_agg(jsonb_build_object('category', r.category, 'ratePerThousandCents', r.rate_per_thousand_cents))
      from public.bulk_buy_rates r
      where r.active and r.rate_per_thousand_cents is not null
    ), '[]'::jsonb) else '[]'::jsonb end,
    'minimumCards', case when s.estimator_enabled then s.minimum_cards end,
    'shippingNote', case when s.estimator_enabled then s.shipping_note end
  )
  from public.bulk_buy_settings s
  where s.id
$$;

revoke all on function public.bulk_buy_public() from public;
grant execute on function public.bulk_buy_public() to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Visits to the sell pages (admin → Acquisitions)
-- ---------------------------------------------------------------------------

create or replace function public.admin_sell_visits(p_days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_end timestamptz := now();
  v_start timestamptz := v_end - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 400));
  v_sources jsonb;
  v_pages jsonb;
begin
  if not public.is_staff() then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  -- One row per person per day who opened a page for Magic sellers.
  with sell_views as (
    select distinct date_trunc('day', v.viewed_at)::date as day, v.visitor_hash, v.path
    from public.site_page_views v
    where v.viewed_at >= v_start and v.viewed_at < v_end
      and (
        v.path in ('/sell', '/sell-my-collection', '/sell-bulk-mtg-cards', '/mtg-bulk-calculator')
        or v.path like '/sell-magic-cards/%'
        or v.path like '/guides/%'
      )
  ), people as (
    select s.day, s.visitor_hash, s.referrer_host, s.utm_source
    from public.site_visits(v_start, v_end) s
    where s.is_person
  ), joined as (
    select p.day, p.visitor_hash, p.referrer_host, p.utm_source, v.path
    from people p join sell_views v on v.day = p.day and v.visitor_hash = p.visitor_hash
  )
  select
    (select coalesce(jsonb_agg(jsonb_build_object('referrerHost', referrer_host, 'utmSource', utm_source, 'visits', n) order by n desc), '[]'::jsonb)
     from (select referrer_host, utm_source, count(distinct (day, visitor_hash)) n from joined group by 1, 2) a),
    (select coalesce(jsonb_agg(jsonb_build_object('path', path, 'visits', n, 'fromSearch', search) order by n desc, path), '[]'::jsonb)
     from (
       select path, count(*) n,
         count(*) filter (where referrer_host ~ '(^|\.)(google|bing|duckduckgo|yahoo|ecosia|brave)\.') search
       from joined group by path
     ) b)
  into v_sources, v_pages;

  return jsonb_build_object('sources', v_sources, 'pages', v_pages);
end;
$$;

revoke all on function public.admin_sell_visits(integer) from public, anon;
grant execute on function public.admin_sell_visits(integer) to authenticated, service_role;
