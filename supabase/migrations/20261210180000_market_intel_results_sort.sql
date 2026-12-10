-- Market Intelligence → Prediction Results: sort and search.
--
-- Replaces mi_list_predictions (same signature, same grants: service_role
-- only) with a version that also takes:
--   sort  newest (default) | oldest | gain | drop | score | price | profit | name
--         gain / drop: change from the predicted price to the latest recorded
--         market price; profit: the simulated trade's result.
--   q     card name contains, or exact set code (case-insensitive)
-- Without them it returns exactly what it did before (newest price day first,
-- then score, then id), so the job and the other pages are unaffected.
--
-- Read-only and non-destructive: nothing is added, changed or deleted.
-- Undo: supabase/rollbacks/20261210180000_market_intel_results_sort.down.sql

create or replace function public.mi_list_predictions(p jsonb)
returns jsonb
language sql
stable
set search_path = public
as $$
  with filtered as (
    select r.*,
      case when r.last_cents is not null then (r.last_cents - r.entry_cents) * 100.0 / r.entry_cents end as now_change_pct
    from public.mi_prediction_results r
    where (p ->> 'strategy' is null or r.strategy = p ->> 'strategy')
      and (p ->> 'from' is null or r.price_date >= (p ->> 'from')::date)
      and (p ->> 'to' is null or r.price_date <= (p ->> 'to')::date)
      and (p ->> 'outcome' is null or r.outcome = p ->> 'outcome')
      and (p ->> 'stage' is null or r.stage = p ->> 'stage')
      and (p ->> 'run_id' is null or r.run_id = (p ->> 'run_id')::bigint)
      and (not coalesce((p ->> 'open_only')::boolean, false)
           or r.price_date + r.window_days >= coalesce((p ->> 'today')::date, public.mi_today()))
      and (coalesce(btrim(p ->> 'q'), '') = ''
           or position(lower(btrim(p ->> 'q')) in lower(r.card_name)) > 0
           or lower(r.set_code) = lower(btrim(p ->> 'q')))
  ),
  ordered as (
    select f.*, row_number() over (
      order by
        case when p ->> 'sort' = 'oldest' then f.price_date end asc,
        case when p ->> 'sort' = 'gain' then f.now_change_pct end desc nulls last,
        case when p ->> 'sort' = 'drop' then f.now_change_pct end asc nulls last,
        case when p ->> 'sort' = 'score' then f.score end desc nulls last,
        case when p ->> 'sort' = 'price' then f.entry_cents end desc,
        case when p ->> 'sort' = 'profit' then f.net_cents end desc nulls last,
        case when p ->> 'sort' = 'name' then lower(f.card_name) end asc,
        f.price_date desc, f.score desc nulls last, f.id
    ) as sort_rank
    from filtered f
  )
  select jsonb_build_object(
    'total', (select count(*) from ordered),
    'rows', coalesce((
      select jsonb_agg(to_jsonb(o) - 'commitment' - 'run_id' - 'sort_rank' - 'now_change_pct' order by o.sort_rank)
      from (
        select * from ordered
        order by sort_rank
        limit least(coalesce((p ->> 'limit')::integer, 200), 1000)
        offset greatest(coalesce((p ->> 'offset')::integer, 0), 0)
      ) o
    ), '[]'::jsonb)
  )
$$;

-- create or replace keeps the existing grants; restated so the function is
-- service_role only even if it was somehow created fresh.
revoke all on function public.mi_list_predictions(jsonb) from public, anon, authenticated;
grant execute on function public.mi_list_predictions(jsonb) to service_role;
