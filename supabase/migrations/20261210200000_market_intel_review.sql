-- Market Intelligence → Daily Review: the model's weights, when the owner
-- adopts a change the review proved better.
--
-- The review itself keeps its files in Storage (market-intel/review/), not
-- here. This adds one nullable column to the single settings row and teaches
-- mi_save_settings to set or clear it:
--
--   mi_settings.model_weights  null = the original model (heuristic-v1's
--     weights). Otherwise {tuning: {weights, skipInSpike}, variant, label,
--     adoptedAt, reviewDate, evidence} — written only by the review's
--     adopt/reset actions in /api/admin/market-intel (owner only), which pass
--     it as a top-level `model_weights` key. The settings form never sends it,
--     so saving settings leaves it alone. A change makes a new model version
--     from the next run; recorded predictions keep theirs.
--
-- Non-destructive: adds a column (null for the existing row) and replaces one
-- function with the same signature and grants. Safe to run twice.
-- Undo: supabase/rollbacks/20261210200000_market_intel_review.down.sql

alter table public.mi_settings
  add column if not exists model_weights jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'mi_settings_model_weights_check') then
    alter table public.mi_settings
      add constraint mi_settings_model_weights_check
      check (model_weights is null or (jsonb_typeof(model_weights) = 'object' and coalesce(jsonb_typeof(model_weights -> 'tuning' -> 'weights'), '') = 'object'));
  end if;
end$$;

comment on column public.mi_settings.model_weights is
  'Market Intelligence model weights adopted from a Daily Review suggestion (null = original heuristic-v1). Set only by the owner through /api/admin/market-intel.';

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
    -- Only when the caller passes it (the review's adopt/reset); JSON null clears it.
    model_weights = case when p ? 'model_weights' then nullif(p -> 'model_weights', 'null'::jsonb) else model_weights end,
    updated_at = now(),
    updated_by = coalesce(nullif(p ->> 'updated_by', '')::uuid, updated_by)
  where id;
  return public.mi_get_settings('{}'::jsonb);
end;
$$;

revoke all on function public.mi_save_settings(jsonb) from public, anon, authenticated;
grant execute on function public.mi_save_settings(jsonb) to service_role;
