-- Undoes supabase/migrations/20261208220000_bulk_acquisition.sql.
-- DESTRUCTIVE: discards bulk rates, and the seller answers and deal numbers
-- entered since. Take the site's code back to the version before it first.

drop function if exists public.admin_sell_visits(integer);
drop function if exists public.bulk_buy_public();
drop table if exists public.bulk_buy_settings;
drop table if exists public.bulk_buy_rates;

alter table public.sell_submissions drop constraint if exists sell_submissions_bulk_fields_check;
alter table public.sell_submissions
  drop column if exists estimated_card_count,
  drop column if exists sorted_state,
  drop column if exists overall_condition,
  drop column if exists asking_price_cents,
  drop column if exists expected_resale_cents,
  drop column if exists acquisition_cost_cents,
  drop column if exists realized_revenue_cents;
