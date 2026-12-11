-- Partner leads: a "Needs more photos" status, like the Magic sell requests'.
--
-- Staff pick it on the admin Partner Leads page when a lead (or the partner
-- store it went to) needs more photos to make an offer. Choosing it emails
-- the seller their add-photos link (api/admin/referral-leads/[id].ts). When
-- the seller adds photos from that link (api/referral-lead-photos.ts), the
-- lead goes back to "sent_to_partner" if a store has it, otherwise to "new",
-- so it counts in the nav badge again (new_partner_leads counts 'new' only:
-- a lead waiting on the seller isn't waiting on staff).
--
-- Widening the check is safe for code that doesn't know the new value yet.

alter table public.referral_leads drop constraint if exists referral_leads_status_check;
alter table public.referral_leads
  add constraint referral_leads_status_check
  check (status in ('new', 'needs_more_photos', 'sent_to_partner', 'closed'));
