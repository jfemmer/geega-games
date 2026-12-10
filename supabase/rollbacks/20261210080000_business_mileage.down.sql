-- Undoes supabase/migrations/20261210080000_business_mileage.sql: removes the
-- mileage log and its rates (trips logged are lost — export the log first).
-- Run before 20261210050000_business_management.down.sql when undoing everything.

drop table if exists public.biz_mileage_trips;
drop table if exists public.biz_mileage_rates;
