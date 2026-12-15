-- Market Intelligence → self-tuning: one on/off setting.
--
-- With it on (the default), the daily job adopts a setting the Daily Review
-- proved better by itself — at most once every 14 days — and goes back to the
-- previous weights as soon as they prove better than a change. It writes the
-- same mi_settings.model_weights the owner's "adopt" does (now with `auto`,
-- `previous` and `previousLabel` keys inside the jsonb; the existing check
-- constraint already allows them). Off, the review only suggests, as before.
--
-- The code treats a missing column as off, so self-tuning never acts before
-- this migration is applied, and can always be turned off afterwards.
--
-- Non-destructive: adds a column with a default and replaces one function
-- with the same signature and grants. Safe to run twice.
-- Undo: supabase/rollbacks/20261215120000_market_intel_self_tuning.down.sql

alter table public.mi_settings
  add column if not exists auto_tune boolean not null default true;

comment on column public.mi_settings.auto_tune is
  'Market Intelligence self-tuning: the daily job adopts proven Daily Review settings (at most every 14 days) and undoes worse ones. Owner only, via /api/admin/market-intel.';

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
    auto_tune = coalesce((s ->> 'auto_tune')::boolean, auto_tune),
    -- Only when the caller passes it (the review's adopt/reset, or self-tuning); JSON null clears it.
    model_weights = case when p ? 'model_weights' then nullif(p -> 'model_weights', 'null'::jsonb) else model_weights end,
    updated_at = now(),
    updated_by = coalesce(nullif(p ->> 'updated_by', '')::uuid, updated_by)
  where id;
  return public.mi_get_settings('{}'::jsonb);
end;
$$;

revoke all on function public.mi_save_settings(jsonb) from public, anon, authenticated;
grant execute on function public.mi_save_settings(jsonb) to service_role;
