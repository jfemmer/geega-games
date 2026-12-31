-- The two trigger functions from 20261230140000 (no listing or sale without
-- the consignor's minimum) run only as triggers. Like
-- tg_consignment_order_sync, they shouldn't be callable through the API by
-- anyone, so the default EXECUTE grant is removed. Triggers still fire.
revoke all on function public.tg_consigned_needs_minimum() from public, anon, authenticated;
revoke all on function public.tg_consignment_sale_needs_minimum() from public, anon, authenticated;
