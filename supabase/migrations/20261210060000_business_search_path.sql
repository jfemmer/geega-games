-- Pins search_path on the three business helper functions that didn't set it
-- (Supabase security advisor: function_search_path_mutable). No behavior
-- change: their bodies only use built-ins and public.biz_* types.
-- Undone by supabase/rollbacks/20261210050000_business_management.down.sql,
-- which drops the functions.

alter function public.biz_local_day(timestamptz) set search_path = public;
alter function public.biz_pay_period(timestamptz, smallint) set search_path = public;
alter function public.biz_entry_context(public.biz_time_entries) set search_path = public;
