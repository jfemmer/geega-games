-- Undoes supabase/migrations/20261209210000_market_intelligence.sql.
-- DESTRUCTIVE: discards every Market Intelligence prediction, checkpoint
-- result, simulated trade and model version — the experiment's permanent
-- record. Export them first if they might ever be needed. Take the site's
-- code back to the version before it first (the admin pages and the daily
-- job call these functions). Also delete the market-intel/ folder from the
-- private price-snapshots bucket if you want the history file gone.
--
-- The permanence triggers block TRUNCATE and DELETE, but DROP TABLE is not
-- blocked, which is what this does.

drop view if exists public.mi_prediction_results;

drop function if exists public.mi_portfolio(jsonb);
drop function if exists public.mi_accuracy(jsonb);
drop function if exists public.mi_prediction_detail(jsonb);
drop function if exists public.mi_list_predictions(jsonb);
drop function if exists public.mi_recent_runs(jsonb);
drop function if exists public.mi_inventory_lines(jsonb);
drop function if exists public.mi_settle_positions(jsonb);
drop function if exists public.mi_profit_price(integer, jsonb);
drop function if exists public.mi_evaluate_due(jsonb);
drop function if exists public.mi_observed_price(uuid, text, date, date);
drop function if exists public.mi_append_observations(jsonb);
drop function if exists public.mi_tracked_series(jsonb);
drop function if exists public.mi_record_predictions(jsonb);
drop function if exists public.mi_recent_keys(jsonb);
drop function if exists public.mi_model_version(jsonb);
drop function if exists public.mi_finish_run(jsonb);
drop function if exists public.mi_claim_run(jsonb);
drop function if exists public.mi_save_settings(jsonb);
drop function if exists public.mi_get_settings(jsonb);

drop table if exists public.mi_price_observations;
drop table if exists public.mi_simulated_trades;
drop table if exists public.mi_evaluations;
drop table if exists public.mi_predictions;
drop table if exists public.mi_runs;
drop table if exists public.mi_model_versions;
drop table if exists public.mi_settings;

drop function if exists public.mi_simulated_trades_stamp();
drop function if exists public.mi_evaluations_stamp();
drop function if exists public.mi_predictions_stamp();
drop function if exists public.mi_model_versions_stamp();
drop function if exists public.mi_forbid_change();
drop function if exists public.mi_today();
