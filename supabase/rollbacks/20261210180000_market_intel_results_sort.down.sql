-- Undoes supabase/migrations/20261210180000_market_intel_results_sort.sql:
-- puts mi_list_predictions back to its original version (no sort or search).
-- Non-destructive: no data is touched. The admin Prediction Results page keeps
-- working, but its Sort menu and search box stop having any effect.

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

revoke all on function public.mi_list_predictions(jsonb) from public, anon, authenticated;
grant execute on function public.mi_list_predictions(jsonb) to service_role;
