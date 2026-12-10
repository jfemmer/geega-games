-- Undoes supabase/migrations/20261210050000_business_management.sql.
-- DESTRUCTIVE: discards every time entry, transaction, balance, import,
-- payday and reset recorded in the Business pages. Nothing outside the biz_*
-- tables is touched. Take the site's code back to the version before it first.
-- (btree_gist is left installed: other objects may come to rely on it, and it
-- holds no data.)

drop function if exists public.biz_apply_reset(uuid, jsonb);
drop function if exists public.biz_current_cost_ratio_bps();
drop function if exists public.biz_record_cogs(integer);
drop function if exists public.biz_position();
drop function if exists public.biz_period_totals(timestamptz, timestamptz);
drop function if exists public.biz_confirm_entries(uuid, uuid[]);
drop function if exists public.biz_timer_op(uuid, text, jsonb);
drop function if exists public.biz_timer_view(uuid);
drop function if exists public.biz_finish_entry(uuid, timestamptz);
drop function if exists public.biz_entry_context(public.biz_time_entries);
drop function if exists public.biz_open_entry(uuid, timestamptz, text, uuid, uuid, text, text, uuid);
drop function if exists public.biz_add_pending(uuid, timestamptz, timestamptz, jsonb, text, interval);
drop function if exists public.biz_close_entry(uuid, timestamptz);

drop table if exists public.biz_automation_runs;
drop table if exists public.biz_cogs;
drop table if exists public.biz_order_fees;
drop table if exists public.biz_obligations;
drop table if exists public.biz_recurring_expenses;
drop table if exists public.biz_import_lines;
drop table if exists public.biz_transactions;
drop table if exists public.biz_rules;
drop table if exists public.biz_import_batches;
drop table if exists public.biz_paydays;
drop table if exists public.biz_resets;
drop table if exists public.biz_balance_snapshots;
drop table if exists public.biz_accounts;
drop table if exists public.biz_timer_ops;
drop table if exists public.biz_timer_state;
drop table if exists public.biz_time_entries;
drop table if exists public.biz_project_benefits;
drop table if exists public.biz_projects;
drop table if exists public.biz_categories;
drop table if exists public.biz_rate_history;
drop table if exists public.biz_settings;

drop function if exists public.tg_biz_time_entry_rate();
drop function if exists public.biz_pay_period(timestamptz, smallint);
drop function if exists public.biz_local_day(timestamptz);
drop function if exists public.tg_biz_settings_rate();
drop function if exists public.biz_rate_at(timestamptz);
