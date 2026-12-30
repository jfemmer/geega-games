-- Consignment payouts: the buyer inspection period becomes 5 days (was 3).
--
-- A sold consigned card becomes payable once the buyer's inspection period
-- ends: that many calendar days, starting the day after delivery (agreement
-- Section 6.1), then payment goes out the next Business Day (Section 6.2).
-- The owner asked for 5 days after the package arrives.
--
-- Only the setting used for NEW agreements changes. Each signed agreement
-- keeps the inspection period recorded in its own terms snapshot, and each
-- sale keeps the period it was recorded with. Staff can still change this
-- in Admin > Consignments > Settings. Non-destructive.

alter table public.consignment_settings alter column inspection_days set default 5;

update public.consignment_settings
   set inspection_days = 5
 where inspection_days <> 5;
