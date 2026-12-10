-- Undoes supabase/migrations/20261210200000_market_intel_review.sql.
-- Puts mi_save_settings back to its original version and removes the
-- model_weights column. DESTRUCTIVE only for that column: if the owner had
-- adopted review weights, the model goes back to the original weights from
-- the next run (as a new model version). Take the site's code back to before
-- the Daily Review first. The review's Storage files (market-intel/review/)
-- can be deleted separately if wanted.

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

revoke all on function public.mi_save_settings(jsonb) from public, anon, authenticated;
grant execute on function public.mi_save_settings(jsonb) to service_role;

alter table public.mi_settings drop constraint if exists mi_settings_model_weights_check;
alter table public.mi_settings drop column if exists model_weights;
