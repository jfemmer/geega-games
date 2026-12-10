-- Undoes supabase/migrations/20261210070000_business_jobs_packing_expenses.sql.
--
--   1. Run this file.
--   2. Re-run 20261210050000_business_management.sql, then
--      20261210060000_business_search_path.sql. Both are safe to run twice and
--      put back the previous biz_finish_entry, biz_timer_view, biz_timer_op,
--      tg_biz_time_entry_rate and the insert-only rate trigger. Nothing else in
--      them changes existing data.
--
-- Gas expenses go back to "travel"; per-job rates are dropped (time already
-- logged keeps the rate it was recorded at); a running packing timer keeps
-- running as an ordinary automatic entry.

update public.biz_transactions set expense_category = 'travel' where expense_category = 'fuel';
update public.biz_recurring_expenses set expense_category = 'travel' where expense_category = 'fuel';
update public.biz_rules set expense_category = 'travel' where expense_category = 'fuel';
alter table public.biz_transactions drop constraint if exists biz_transactions_expense_category_check;
alter table public.biz_transactions add constraint biz_transactions_expense_category_check
  check (expense_category is null or expense_category in (
    'supplies', 'shipping_supplies', 'postage', 'software', 'advertising', 'travel', 'equipment',
    'fees', 'printing_materials', 'event_fees', 'professional_services', 'other'
  ));

update public.biz_timer_state set notice = null where notice = 'packing_idle';
alter table public.biz_timer_state drop constraint if exists biz_timer_state_notice_check;
alter table public.biz_timer_state add constraint biz_timer_state_notice_check
  check (notice is null or notice in ('stale_timer', 'long_session'));
alter table public.biz_timer_state drop column if exists packing_activity_at;

drop trigger if exists biz_time_entries_rate on public.biz_time_entries;
drop function if exists public.biz_job_rate(text, timestamptz);
alter table public.biz_categories drop column if exists rate_cents;

alter table public.biz_settings alter column inactivity_minutes set default 5;
update public.biz_categories set label = 'Order fulfillment'
  where key = 'order_fulfillment' and label = 'Packing and shipping orders';
