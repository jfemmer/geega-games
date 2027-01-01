-- Consignments: signing an updated agreement, and turning sales channels off
-- (or back on) from the consignor's account.
--
-- Re-signing (agreement 8.5). Staff can send a consignor who already signed
-- the newer published agreement (or the same one with new rates). Their
-- signed agreement stays in force until they sign the new one; signing it
-- marks the old one superseded (kept on record, never edited), records their
-- channel answers and insurance choice again, and applies only to sales made
-- afterwards: each sale already captures its commission tiers and inspection
-- days when it's made, from the agreement in force then.
--
--   consignment_agreements      superseded_at / superseded_by: set once, only
--                               by consignment_sign_agreement(), on the
--                               agreement a newer signature replaces. One
--                               agreement is in force per consignment.
--   consignment_create_invitation()
--                               also sends to a signed consignment that hasn't
--                               ended, when the text differs from what's in
--                               force; the consignment's status doesn't change.
--   consignment_sign_agreement() refuses a consignment that has ended, and
--                               replaces the agreement in force.
--   consignment_signed_terms()  the agreement in force.
--
-- Channels (agreement 3.3). consignment_set_channel() lets the consignor turn
-- a channel off, as long as one stays on, or turn one back on by approving it
-- (with its fees, from the terms they signed). Turning the website off takes
-- every copy that isn't in someone's checkout off the site at once; staff
-- take TCGplayer and eBay listings down within 2 Business Days (the API tells
-- them). Each change is a new row in consignment_channel_authorizations.
-- consignment_record_external_sale() still records a marketplace sale made
-- before the listing came down (consignment_channel_open_at()).
--
-- my_consignments() adds each agreement's supersededAt and changeSummary.
-- Version 1's draft text gets Sections 3.3, 7.3, 7.4 and 8.5 (still a draft,
-- and only if unchanged since 20261230160000).
--
-- Run after 20261230160000. Safe to run more than once. No new error codes.

-- ============================================================ 1. replaced agreements

alter table public.consignment_agreements add column if not exists superseded_at timestamptz;
alter table public.consignment_agreements add column if not exists superseded_by uuid references public.consignment_agreements(id) on delete restrict;
alter table public.consignment_agreements drop constraint if exists consignment_agreements_superseded_check;
alter table public.consignment_agreements add constraint consignment_agreements_superseded_check
  check ((superseded_at is null) = (superseded_by is null) and (superseded_at is null or status = 'signed'));
comment on column public.consignment_agreements.superseded_at is
  'When the consignor signed a newer agreement that replaced this one (agreement 8.5). Set once, by consignment_sign_agreement().';

-- One agreement in force per consignment (replaced ones stay signed, on record).
drop index if exists public.consignment_agreements_one_signed;
create unique index if not exists consignment_agreements_one_in_force
  on public.consignment_agreements (consignment_id) where status = 'signed' and superseded_at is null;

-- ============================================================ 2. the agreement guard

-- As 20261028150000, plus: superseded_at/superseded_by start empty and are
-- set once, together, on a signed agreement, only by the signing flow.
create or replace function public.tg_consignment_agreement_guard()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Agreements are kept for the record. Void one instead.' using errcode = 'GC023';
  end if;
  if tg_op = 'INSERT' then
    new.rendered_sha256 := encode(sha256(convert_to(new.rendered_md, 'UTF8')), 'hex');
    new.superseded_at := null;
    new.superseded_by := null;
    return new;
  end if;
  if new.rendered_md is distinct from old.rendered_md or new.rendered_sha256 is distinct from old.rendered_sha256
     or new.terms_snapshot is distinct from old.terms_snapshot or new.version_id is distinct from old.version_id
     or new.consignment_id is distinct from old.consignment_id or new.invited_email is distinct from old.invited_email then
    raise exception 'An agreement''s text and terms can''t change once it''s sent. Void it and send a new one.' using errcode = 'GC024';
  end if;
  if old.status <> 'pending' and new.status is distinct from old.status then
    raise exception 'A signed or voided agreement can''t change status.' using errcode = 'GC025';
  end if;
  if new.status = 'signed' and old.status <> 'signed' and coalesce(current_setting('geega.consignment_signing', true), '') <> 'on' then
    raise exception 'An agreement is marked signed only when the consignor signs it.' using errcode = 'GC026';
  end if;
  if new.superseded_at is distinct from old.superseded_at or new.superseded_by is distinct from old.superseded_by then
    if old.superseded_at is not null or old.status <> 'signed' or new.superseded_at is null or new.superseded_by is null
       or coalesce(current_setting('geega.consignment_signing', true), '') <> 'on' then
      raise exception 'An agreement is replaced only when the consignor signs a newer one.' using errcode = 'GC026';
    end if;
  end if;
  return new;
end;
$$;

-- ============================================================ 3. the terms in force

create or replace function public.consignment_signed_terms(p_consignment_id uuid)
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  select a.terms_snapshot from public.consignment_agreements a
  where a.consignment_id = p_consignment_id and a.status = 'signed' and a.superseded_at is null
  order by a.signed_at desc limit 1;
$$;
revoke all on function public.consignment_signed_terms(uuid) from public, anon, authenticated;
grant execute on function public.consignment_signed_terms(uuid) to service_role;

-- Send (or resend) an agreement. As 20261028150000, plus: a signed
-- consignment that hasn't ended can be sent an updated agreement, as long as
-- its text differs from the one in force; its status stays as it is.
create or replace function public.consignment_create_invitation(
  p_consignment_id uuid,
  p_version_id uuid,
  p_rendered_md text,
  p_terms_snapshot jsonb,
  p_invited_email text,
  p_token_hash text,
  p_expires_at timestamptz,
  p_actor text
) returns uuid
language plpgsql
security definer
set search_path to ''
as $$
declare
  c public.consignments%rowtype;
  v public.consignment_agreement_versions%rowtype;
  v_in_force text;
  v_id uuid;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  select * into c from public.consignments where id = p_consignment_id for update;
  if not found then
    raise exception 'That consignment isn''t there.' using errcode = 'GC030';
  end if;
  if c.status in ('terminated', 'closed') then
    raise exception 'This consignment has ended, so there''s no agreement to send.' using errcode = 'GC031';
  end if;
  select a.rendered_sha256 into v_in_force from public.consignment_agreements a
   where a.consignment_id = c.id and a.status = 'signed' and a.superseded_at is null;
  if v_in_force is null and (c.status not in ('draft', 'awaiting_signature') or c.signed_at is not null) then
    raise exception 'This consignment''s agreement is already signed or closed.' using errcode = 'GC031';
  end if;
  if v_in_force is not null and encode(sha256(convert_to(p_rendered_md, 'UTF8')), 'hex') = v_in_force then
    raise exception 'Nothing in the agreement has changed since they signed it, so there''s nothing new to sign.' using errcode = 'GC031';
  end if;
  select * into v from public.consignment_agreement_versions where id = p_version_id;
  if not found or v.status <> 'published' then
    raise exception 'Publish the agreement before sending it.' using errcode = 'GC032';
  end if;
  if p_expires_at <= now() then
    raise exception 'The invitation must expire in the future.' using errcode = 'GC033';
  end if;

  update public.consignment_agreements
     set status = 'void', voided_at = now(), void_reason = 'Replaced by a new invitation', voided_by = p_actor
   where consignment_id = p_consignment_id and status = 'pending';

  insert into public.consignment_agreements
    (consignment_id, version_id, rendered_md, terms_snapshot, invited_email, invite_token_hash, invite_expires_at, invited_by, last_emailed_at)
  values
    (p_consignment_id, p_version_id, p_rendered_md, p_terms_snapshot, lower(btrim(p_invited_email)), p_token_hash, p_expires_at, p_actor, null)
  returning id into v_id;

  update public.consignments set status = 'awaiting_signature' where id = p_consignment_id and status = 'draft';
  return v_id;
end;
$$;
revoke all on function public.consignment_create_invitation(uuid, uuid, text, jsonb, text, text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.consignment_create_invitation(uuid, uuid, text, jsonb, text, text, timestamptz, text) to service_role;

-- ============================================================ 4. signing replaces the agreement in force

-- As 20261230120000, plus: a consignment that has ended can't be signed;
-- signing a newer version marks the one in force as replaced; and the
-- consignment keeps the date it was first signed.
create or replace function public.consignment_sign_agreement(
  p_agreement_id uuid,
  p_user_id uuid,
  p_signer_email text,
  p_legal_name text,
  p_typed_signature text,
  p_acknowledgments jsonb,
  p_channels jsonb,
  p_additional_insurance boolean,
  p_agreement_sha256 text,
  p_ip text,
  p_user_agent text
) returns uuid
language plpgsql
security definer
set search_path to ''
as $$
declare
  a public.consignment_agreements%rowtype;
  c public.consignments%rowtype;
  p public.consignors%rowtype;
  v_ack text;
  v_channel text;
  v_sig_id uuid;
  v_now timestamptz := now();
  v_record jsonb;
  v_acks text[] := array['esign', 'reviewed', 'commission', 'deductions', 'shipping_liability', 'inspection', 'term', 'estimates'];
  v_name text := regexp_replace(btrim(coalesce(p_legal_name, '')), '\s+', ' ', 'g');
  v_sig text := regexp_replace(btrim(coalesce(p_typed_signature, '')), '\s+', ' ', 'g');
begin
  if auth.role() <> 'service_role' then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;

  select * into a from public.consignment_agreements where id = p_agreement_id for update;
  if not found then
    raise exception 'That agreement isn''t there.' using errcode = 'GC030';
  end if;
  if a.status = 'signed' then
    raise exception 'This agreement is already signed.' using errcode = 'GC034';
  end if;
  if a.status <> 'pending' then
    raise exception 'This invitation was replaced or cancelled. Use the newest link Geega Games sent you.' using errcode = 'GC035';
  end if;
  if a.invite_expires_at <= v_now then
    raise exception 'This invitation has expired. Ask Geega Games to send a new one.' using errcode = 'GC035';
  end if;

  select * into c from public.consignments where id = a.consignment_id for update;
  select * into p from public.consignors where id = c.consignor_id for update;
  if c.status in ('terminated', 'closed') then
    raise exception 'This consignment has ended, so there''s nothing to sign.' using errcode = 'GC035';
  end if;
  if lower(btrim(coalesce(p_signer_email, ''))) <> a.invited_email then
    raise exception 'Sign in with the email address the invitation was sent to (%).', a.invited_email using errcode = 'GC036';
  end if;
  if p.user_id is not null and p.user_id <> p_user_id then
    raise exception 'This consignment belongs to a different account.' using errcode = 'GC036';
  end if;

  -- They signed exactly the text we froze.
  if p_agreement_sha256 is distinct from a.rendered_sha256 then
    raise exception 'The agreement changed while you were reading it. Reload the page and review it again.' using errcode = 'GC037';
  end if;

  foreach v_ack in array v_acks loop
    if coalesce(p_acknowledgments ->> v_ack, '') <> 'true' then
      raise exception 'Tick every acknowledgment before signing.' using errcode = 'GC038';
    end if;
  end loop;
  foreach v_channel in array array['website', 'tcgplayer', 'ebay'] loop
    if jsonb_typeof(p_channels -> v_channel) is distinct from 'boolean' then
      raise exception 'Answer Yes or No for every sales channel.' using errcode = 'GC038';
    end if;
  end loop;
  if not exists (select 1 from jsonb_each(p_channels) e where e.key in ('website', 'tcgplayer', 'ebay') and e.value = 'true'::jsonb) then
    raise exception 'Approve at least one sales channel, or we can''t sell your cards.' using errcode = 'GC038';
  end if;
  if p_additional_insurance is null then
    raise exception 'Choose whether to approve additional shipping insurance.' using errcode = 'GC038';
  end if;
  -- Declining insurance (Option B) needs its own, separate confirmation.
  if not p_additional_insurance then
    if coalesce(p_acknowledgments ->> 'insurance_declined', '') <> 'true' then
      raise exception 'Confirm that you accept the risk of declining additional insurance, or approve insurance instead.' using errcode = 'GC038';
    end if;
    v_acks := array_append(v_acks, 'insurance_declined'::text);
  end if;
  if char_length(v_name) < 2 or char_length(v_sig) < 2 then
    raise exception 'Enter your full legal name and type it again as your signature.' using errcode = 'GC039';
  end if;
  if lower(v_name) <> lower(v_sig) then
    raise exception 'Your typed signature must match your full legal name exactly.' using errcode = 'GC039';
  end if;

  v_record := jsonb_build_object(
    'agreementId', a.id,
    'consignmentNumber', c.consignment_number,
    'agreementSha256', a.rendered_sha256,
    'legalName', v_name,
    'typedSignature', v_sig,
    'email', a.invited_email,
    'userId', p_user_id,
    'acknowledgments', (select jsonb_object_agg(k, true) from unnest(v_acks) k),
    'channels', jsonb_build_object('website', p_channels -> 'website', 'tcgplayer', p_channels -> 'tcgplayer', 'ebay', p_channels -> 'ebay'),
    'additionalInsurance', p_additional_insurance,
    'signedAt', to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'ip', p_ip
  );

  perform set_config('geega.consignment_signing', 'on', true);

  insert into public.consignment_signatures
    (agreement_id, consignment_id, consignor_id, user_id, signer_email, legal_name, typed_signature, acknowledgments,
     channels, additional_insurance, agreement_sha256, record_sha256, signed_at, ip, user_agent)
  values
    (a.id, c.id, p.id, p_user_id, a.invited_email, v_name, v_sig, v_record -> 'acknowledgments',
     v_record -> 'channels', p_additional_insurance, a.rendered_sha256,
     encode(sha256(convert_to(v_record::text, 'UTF8')), 'hex'), v_now, left(p_ip, 100), left(p_user_agent, 400))
  returning id into v_sig_id;

  insert into public.consignment_channel_authorizations (consignment_id, channel, authorized, source, signature_id, recorded_at, recorded_by)
  select c.id, k, (p_channels ->> k)::boolean, 'signature', v_sig_id, v_now, a.invited_email
  from unnest(array['website', 'tcgplayer', 'ebay']) k;

  insert into public.consignment_insurance_elections (consignment_id, additional_insurance, source, signature_id, recorded_at, recorded_by, user_id)
  values (c.id, p_additional_insurance, 'signature', v_sig_id, v_now, a.invited_email, p_user_id);

  -- Signing a newer version replaces the one in force: it stays on record,
  -- and sales already made keep the terms they were made under (8.5).
  update public.consignment_agreements
     set superseded_at = v_now, superseded_by = a.id
   where consignment_id = c.id and status = 'signed' and superseded_at is null;
  update public.consignment_agreements set status = 'signed', signed_at = v_now where id = a.id;
  update public.consignments
     set signed_at = coalesce(signed_at, v_now),
         status = case when status in ('draft', 'awaiting_signature') then 'signed' else status end
   where id = c.id;
  if p.user_id is null then
    update public.consignors set user_id = p_user_id where id = p.id;
  end if;

  perform set_config('geega.consignment_signing', '', true);
  return v_sig_id;
end;
$$;

revoke all on function public.consignment_sign_agreement(uuid, uuid, text, text, text, jsonb, jsonb, boolean, text, text, text) from public, anon, authenticated;
grant execute on function public.consignment_sign_agreement(uuid, uuid, text, text, text, jsonb, jsonb, boolean, text, text, text) to service_role;

-- ============================================================ 5. channels from the account

-- Whether a channel was open for a sale made at p_at: on then, or turned off
-- less than 5 days before (listings come down within 2 Business Days,
-- Section 3.3, and 5 calendar days covers a weekend plus a holiday). A sale
-- made before removal stands, so staff can still record it.
create or replace function public.consignment_channel_open_at(p_consignment_id uuid, p_channel text, p_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  with h as (
    select a.id, a.authorized, a.recorded_at, lag(a.authorized) over (order by a.recorded_at, a.id) as before
    from public.consignment_channel_authorizations a
    where a.consignment_id = p_consignment_id and a.channel = p_channel and a.recorded_at <= p_at
  )
  select coalesce((
    select h.authorized or (h.before is true and h.recorded_at > p_at - interval '5 days')
    from h order by h.recorded_at desc, h.id desc limit 1), false);
$$;
revoke all on function public.consignment_channel_open_at(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.consignment_channel_open_at(uuid, text, timestamptz) to service_role;

-- The consignor turns a sales channel off (as long as another stays on) or
-- back on (with p_approval: our wording of their approval, kept with the
-- change). Only their own account, only while an agreement is in force and
-- the consignment hasn't ended, and turning one on only for a channel whose
-- fees are in the terms they signed. Choosing what's already in force
-- records nothing. Turning the website off takes every copy of their cards
-- that isn't in someone's checkout off the site straight away. Service role
-- only (the API checks the session).
create or replace function public.consignment_set_channel(
  p_consignment_id uuid,
  p_user_id uuid,
  p_email text,
  p_channel text,
  p_authorized boolean,
  p_approval text
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  c public.consignments%rowtype;
  p public.consignors%rowtype;
  v_terms jsonb;
  v_channels jsonb;
  v_on_now integer;
  v_now timestamptz := now();
  v_removed integer := 0;
  v_label text;
  r record;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  select * into c from public.consignments where id = p_consignment_id for update;
  if found then
    select * into p from public.consignors where id = c.consignor_id;
  end if;
  -- Someone else's consignment looks the same as none.
  if not found or p.user_id is distinct from p_user_id then
    raise exception 'That consignment isn''t there.' using errcode = 'GC030';
  end if;
  if p_channel is null or p_channel not in ('website', 'tcgplayer', 'ebay') then
    raise exception 'Choose a sales channel.' using errcode = 'GC038';
  end if;
  if p_authorized is null then
    raise exception 'Choose whether to turn the channel on or off.' using errcode = 'GC038';
  end if;
  v_label := case p_channel when 'website' then 'the Geega Games website' when 'tcgplayer' then 'TCGplayer' else 'eBay' end;
  if c.status in ('terminated', 'closed') then
    raise exception 'This consignment has ended, so its channels can''t change.' using errcode = 'GC031';
  end if;
  v_terms := public.consignment_signed_terms(c.id);
  if v_terms is null then
    raise exception 'Sign your agreement before changing channels.' using errcode = 'GC031';
  end if;

  v_channels := public.consignment_current_elections(c.id) -> 'channels';
  if coalesce((v_channels ->> p_channel)::boolean, false) = p_authorized then
    return jsonb_build_object('changed', false, 'channel', p_channel, 'authorized', p_authorized,
      'consignmentId', c.id, 'consignmentNumber', c.consignment_number, 'consignorName', p.legal_name, 'websiteCopiesRemoved', 0);
  end if;

  if p_authorized then
    if jsonb_typeof(v_terms -> 'channels' -> p_channel) is distinct from 'object' then
      raise exception 'Your agreement doesn''t include fees for %, so it can''t be turned on here. Ask us to send you an updated agreement.', v_label using errcode = 'GC031';
    end if;
    if char_length(btrim(coalesce(p_approval, ''))) < 10 then
      raise exception 'Confirm that you approve sales on %, with its fees.', v_label using errcode = 'GC038';
    end if;
  else
    select count(*)::int into v_on_now from jsonb_each_text(v_channels) e where e.key in ('website', 'tcgplayer', 'ebay') and e.value = 'true';
    if v_on_now <= 1 then
      raise exception 'That''s your only sales channel, so we couldn''t sell your cards without it. Turn on another channel first, or ask us to return your cards.' using errcode = 'GC031';
    end if;
  end if;

  insert into public.consignment_channel_authorizations (consignment_id, channel, authorized, source, note, recorded_at, recorded_by)
  values (c.id, p_channel, p_authorized, 'consignor_request',
          case when p_authorized then left(btrim(p_approval), 500) end, v_now, left(lower(btrim(coalesce(p_email, ''))), 254));

  -- Website off: every copy not held in a checkout comes off the site now.
  -- A sale already made stands; held copies can't be bought now either
  -- (order lines for consigned cards need website approval).
  if p_channel = 'website' and not p_authorized then
    for r in
      select l.id as lot_id,
             greatest(i.quantity - coalesce((select sum(x.quantity) from public.inventory_reservations x
                                            where x.inventory_item_id = i.id and x.status = 'active'), 0), 0)::int as free
      from public.consignment_lots l
      join lateral (select ii.id, ii.quantity from public.inventory_items ii
                    where ii.consignment_lot_id = l.id order by ii.created_at limit 1) i on true
      where l.consignment_id = c.id
    loop
      if r.free > 0 then
        perform public.consignment_unlist_lot(r.lot_id, r.free, 'consignor turned off website sales');
        v_removed := v_removed + r.free;
      end if;
    end loop;
  end if;

  return jsonb_build_object(
    'changed', true,
    'channel', p_channel,
    'authorized', p_authorized,
    'recordedAt', v_now,
    'consignmentId', c.id,
    'consignmentNumber', c.consignment_number,
    'consignorName', p.legal_name,
    'websiteCopiesRemoved', v_removed,
    'channels', public.consignment_current_elections(c.id) -> 'channels'
  );
end;
$$;
revoke all on function public.consignment_set_channel(uuid, uuid, text, text, boolean, text) from public, anon, authenticated;
grant execute on function public.consignment_set_channel(uuid, uuid, text, text, boolean, text) to service_role;

-- A marketplace sale made before its listing came down stands (3.3), even
-- though the channel is off by the time staff record it: as 20261029120000,
-- but the channel may be off now if it was open when the card sold.
create or replace function public.consignment_record_external_sale(
  p_lot_id uuid,
  p_channel text,
  p_quantity integer,
  p_unit_price_cents integer,
  p_sold_at timestamptz,
  p_external_ref text,
  p_marketplace_fee_cents integer,
  p_processing_fee_cents integer,
  p_postage_cents integer,
  p_notes text,
  p_actor text
) returns uuid
language plpgsql
security definer
set search_path to ''
as $$
declare
  l public.consignment_lots%rowtype;
  q record;
  v_terms jsonb;
  v_inv public.inventory_items%rowtype;
  v_reserved integer;
  v_from_site integer;
  v_id uuid;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if p_channel not in ('tcgplayer', 'ebay') then
    raise exception 'Choose TCGplayer or eBay. Website sales are recorded from orders.' using errcode = 'GC045';
  end if;
  select * into l from public.consignment_lots where id = p_lot_id for update;
  if not found then
    raise exception 'That card line isn''t there.' using errcode = 'GC041';
  end if;
  if l.status not in ('accepted', 'listed') then
    raise exception 'Only accepted cards can be sold.' using errcode = 'GC044';
  end if;
  if coalesce((public.consignment_current_elections(l.consignment_id) -> 'channels' ->> p_channel)::boolean, false) is not true
     and not public.consignment_channel_open_at(l.consignment_id, p_channel, p_sold_at) then
    raise exception 'The consignor didn''t approve % sales.', case p_channel when 'tcgplayer' then 'TCGplayer' else 'eBay' end using errcode = 'GC060';
  end if;
  if p_unit_price_cents is null or p_unit_price_cents <= 0 then
    raise exception 'Enter what each card sold for.' using errcode = 'GC045';
  end if;
  if l.min_price_cents is not null and p_unit_price_cents < l.min_price_cents then
    raise exception 'That''s below the consignor''s minimum of $%.', to_char(l.min_price_cents / 100.0, 'FM999990.00') using errcode = 'GC051';
  end if;
  if coalesce(btrim(p_external_ref), '') = '' then
    raise exception 'Enter the marketplace order number.' using errcode = 'GC045';
  end if;
  if p_sold_at is null or p_sold_at > now() + interval '1 day' then
    raise exception 'Enter when it sold.' using errcode = 'GC045';
  end if;
  if coalesce(p_marketplace_fee_cents, 0) < 0 or coalesce(p_processing_fee_cents, 0) < 0 or coalesce(p_postage_cents, 0) < 0 then
    raise exception 'Fees can''t be negative.' using errcode = 'GC045';
  end if;

  select * into q from public.consignment_lot_quantities(l.id);
  select * into v_inv from public.inventory_items where consignment_lot_id = l.id order by created_at limit 1 for update;
  select coalesce(sum(r.quantity), 0)::int into v_reserved from public.inventory_reservations r
    where r.inventory_item_id = v_inv.id and r.status = 'active';
  if p_quantity is null or p_quantity < 1
     or p_quantity > q.unlisted + greatest(coalesce(v_inv.quantity, 0) - coalesce(v_reserved, 0), 0) then
    raise exception 'Only % of this card can be sold right now.', q.unlisted + greatest(coalesce(v_inv.quantity, 0) - coalesce(v_reserved, 0), 0) using errcode = 'GC061';
  end if;
  v_from_site := greatest(p_quantity - q.unlisted, 0);

  v_terms := public.consignment_signed_terms(l.consignment_id);
  if v_terms is null then
    raise exception 'This consignment has no signed agreement.' using errcode = 'GC042';
  end if;

  perform set_config('geega.consignment_write', 'on', true);
  if v_from_site > 0 then
    update public.inventory_items set quantity = quantity - v_from_site where id = v_inv.id;
  end if;
  insert into public.consignment_sales (
    consignment_id, lot_id, inventory_item_id, channel, external_order_ref, quantity, unit_price_cents, sold_at,
    inspection_days, commission_tiers, marketplace_fee_cents, processing_fee_cents, postage_cents, notes, created_by
  ) values (
    l.consignment_id, l.id, v_inv.id, p_channel, btrim(p_external_ref), p_quantity, p_unit_price_cents, p_sold_at,
    coalesce((v_terms ->> 'inspectionDays')::int, 3), v_terms -> 'commissionTiers',
    coalesce(p_marketplace_fee_cents, 0), coalesce(p_processing_fee_cents, 0), coalesce(p_postage_cents, 0),
    nullif(btrim(p_notes), ''), p_actor
  ) returning id into v_id;
  insert into public.consignment_lot_events (lot_id, consignment_id, event, from_status, to_status, details, actor)
  values (l.id, l.consignment_id, 'sold', l.status, l.status,
          jsonb_build_object('channel', p_channel, 'quantity', p_quantity, 'unitPriceCents', p_unit_price_cents, 'saleId', v_id, 'orderRef', btrim(p_external_ref)), p_actor);
  perform public.consignment_refresh_lot_status(l.id, p_actor);
  perform set_config('geega.consignment_write', '', true);
  return v_id;
end;
$$;

revoke all on function public.consignment_record_external_sale(uuid, text, integer, integer, timestamptz, text, integer, integer, integer, text, text) from public, anon, authenticated;
grant execute on function public.consignment_record_external_sale(uuid, text, integer, integer, timestamptz, text, integer, integer, integer, text, text) to service_role;

-- ============================================================ 6. the consignor's list

-- As 20261230140000, plus each agreement's supersededAt and its version's
-- changeSummary (shown when an updated agreement is waiting).
create or replace function public.my_consignments()
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id,
    'consignmentNumber', c.consignment_number,
    'status', c.status,
    'signedAt', c.signed_at,
    'termStartedAt', c.term_started_at,
    'initialTermDays', c.initial_term_days,
    'elections', public.consignment_current_elections(c.id),
    'agreements', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id,
        'status', a.status,
        'versionNumber', v.version_number,
        'invitedAt', a.invited_at,
        'expiresAt', a.invite_expires_at,
        'signedAt', a.signed_at,
        'supersededAt', a.superseded_at,
        'changeSummary', v.change_summary,
        'agreementSha256', a.rendered_sha256,
        'hasPdf', s.pdf_path is not null,
        'pdfSha256', s.pdf_sha256,
        'terms', a.terms_snapshot
      ) order by a.created_at desc)
      from public.consignment_agreements a
      join public.consignment_agreement_versions v on v.id = a.version_id
      left join public.consignment_signatures s on s.agreement_id = a.id
      where a.consignment_id = c.id and a.status <> 'void'), '[]'::jsonb),
    'cards', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', l.id,
        'cardName', l.card_name,
        'setCode', l.set_code,
        'setName', l.set_name,
        'collectorNumber', l.collector_number,
        'finish', l.finish,
        'imageUrl', l.image_url,
        'status', l.status,
        'quantitySubmitted', l.quantity_submitted,
        'quantityAccepted', l.quantity_accepted,
        'quantityRejected', l.quantity_rejected,
        'declaredCondition', l.declared_condition,
        'condition', l.condition,
        'listPriceCents', case when l.status in ('accepted', 'listed', 'reserved_for_sale', 'sold') then l.list_price_cents end,
        'estimatedValueCents', case when l.status in ('accepted', 'listed', 'reserved_for_sale', 'sold') then l.estimated_value_cents end,
        'minPriceCents', case when l.status in ('accepted', 'listed', 'reserved_for_sale', 'sold') then l.min_price_cents end,
        'minPriceSetAt', case when l.status in ('accepted', 'listed', 'reserved_for_sale', 'sold') then l.min_price_set_at end,
        'needsMinimum', l.status = 'accepted' and l.min_price_set_at is null,
        'rejectionReason', l.rejection_reason,
        'receivedAt', b.received_at
      ) order by b.batch_number, l.card_name)
      from public.consignment_lots l
      left join public.consignment_receiving_batches b on b.id = l.batch_id
      where l.consignment_id = c.id), '[]'::jsonb),
    'sales', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', cs.id,
        'cardName', l.card_name,
        'setCode', l.set_code,
        'collectorNumber', l.collector_number,
        'channel', cs.channel,
        'quantity', cs.quantity,
        'unitPriceCents', cs.unit_price_cents,
        'grossCents', cs.gross_cents,
        'soldAt', cs.sold_at,
        'shippedAt', cs.shipped_at,
        'deliveredAt', cs.delivered_at,
        'payableAt', cs.payable_at,
        'status', cs.status,
        'cancelReason', case when cs.status = 'cancelled' then cs.cancel_reason end,
        'settlement', case when cs.status in ('settled', 'paid') then jsonb_build_object(
          'marketplaceFeeCents', cs.marketplace_fee_cents,
          'processingFeeCents', cs.processing_fee_cents,
          'postageCents', cs.postage_cents,
          'insuranceCents', cs.insurance_cents,
          'otherExpenseCents', cs.other_expense_cents,
          'otherExpenseNote', cs.other_expense_note,
          'netSaleCents', cs.net_sale_cents,
          'commissionRateBps', cs.commission_rate_bps,
          'commissionCents', cs.commission_cents,
          'payoutCents', cs.payout_cents,
          'settledAt', cs.settled_at) end,
        'payoutId', cs.payout_id
      ) order by cs.sold_at desc)
      from public.consignment_sales cs
      join public.consignment_lots l on l.id = cs.lot_id
      where cs.consignment_id = c.id), '[]'::jsonb),
    'payouts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id,
        'amountCents', p.amount_cents,
        'saleCount', p.sale_count,
        'method', p.method,
        'paidAt', p.paid_at,
        'reference', p.reference,
        'voided', p.voided_at is not null
      ) order by p.paid_at desc)
      from public.consignment_payouts p
      where p.consignment_id = c.id), '[]'::jsonb)
  ) order by c.created_at desc), '[]'::jsonb)
  from public.consignments c
  join public.consignors p on p.id = c.consignor_id
  where p.user_id = auth.uid();
$$;
revoke all on function public.my_consignments() from public, anon;
grant execute on function public.my_consignments() to authenticated, service_role;

-- ============================================================ 7. agreement version 1 text

-- Sections 3.3 (changing channels), 7.3 (no fee for withdrawing early), 7.4
-- (the consignor pays return shipping) and 8.5 (a new version is signed in
-- the account). Text only, and only if v1 is still the unpublished draft
-- carrying exactly the text from 20261230160000 (SHA-256 below, line endings
-- normalized). The text below is docs/consignment-agreement-v1.md; a test
-- keeps them identical.

update public.consignment_agreement_versions
   set body_md = $agreement$## 1. Parties and definitions

This Consignment Agreement (the "Agreement") is between **[Geega Games legal entity name and form]**, a Missouri business at [business mailing address], St. Louis, Missouri ("Geega Games," "we," "us"), and the person who signs below (the "Consignor," "you"). It takes effect when you sign it electronically (the "Effective Date").

**Agreement version:** {{agreement_version}}. **Consignment ID:** {{consignment_number}}. **Consignor:** {{consignor_name}}.

In this Agreement:

1. **"Consigned Cards"** means the trading cards you deliver to us under this Agreement that we accept in writing after inspection, as listed on your Consignment Inventory Record.
2. **"Consignment Inventory Record"** means the itemized list, available in your Geega Games account, showing each accepted card, its condition as we graded it, its quantity, our estimated value, its listed price and the minimum price you set.
3. **"Sales Channel"** means a place where we may offer a Consigned Card for sale: the Geega Games website (geega-games.com), TCGplayer, or eBay.
4. **"Final Selling Price"** means the price the buyer pays for one individual Consigned Card, after any discount, before sales tax, and not including any shipping charge paid by the buyer.
5. **"Transaction Expenses"** means the actual costs described in Section 4.3 that are attributable to the sale of a Consigned Card.
6. **"Net Sale Amount"** means the Final Selling Price minus Transaction Expenses, calculated under Section 4.
7. **"Commission"** means the amount Geega Games keeps for its services, calculated under Section 4.
8. **"Consignor Proceeds"** means the Net Sale Amount minus the Commission, adjusted as this Agreement allows.
9. **"Delivery"** means the date the carrier's tracking shows a sold card's package was delivered to the buyer, or the date the buyer received it in person.
10. **"Business Day"** means Monday through Friday, excluding U.S. federal holidays.
11. **"Central Time"** means the prevailing time in St. Louis, Missouri.

## 2. Ownership, condition, and delivery of cards to Geega Games

**2.1 You keep ownership until a card sells.** Consigned Cards remain your property until they are sold to a buyer. Geega Games holds them as your agent for sale. We do not buy them, and we will not trade them, use them as trade credit, lend them, pledge them as collateral, or treat them as our inventory. When a card sells, title passes directly from you to the buyer.

**2.2 Sale only, never trades.** Consigned Cards are offered for sale for money only. They are never available in the Geega Games trade program, never exchanged for other cards, and never used to settle a trade, even when we also own copies of the same card.

**2.3 Your promises about the cards.** You confirm that:

1. you own each card outright, or are legally authorized to consign it;
2. no other person, lender or estate has a claim to it;
3. to your knowledge, each card is authentic and not counterfeit, proxied, altered, or stolen; and
4. any description you give us is accurate to the best of your knowledge.

If any of these is untrue, we may remove the affected card from sale and return it to you at your expense, and you are responsible for resulting buyer refunds and costs.

**2.4 Shipping cards to us: your choice, your risk.** You choose how to send your cards to us, and you pay for that shipping, including any insurance, unless we agree otherwise in writing. Whether to insure that package is your decision. Until our records show we received the package, the cards in it are entirely at your risk: if the package is lost, stolen, or damaged on the way, Geega Games owes you nothing for it, and those cards never become Consigned Cards. **We strongly recommend a tracked service insured for the full value of the cards, with each card in a sleeve and top-loader inside a rigid package.** Any insurance claim for that package is yours to file with the carrier. We will help where we can, for example by confirming that a package never arrived. If a package arrives damaged, we will photograph it and its contents before inspection and send you the photos. We will confirm receipt by email.

**2.5 Inspection and acceptance.** After receipt, we inspect each card for identity, printing, finish (foil or nonfoil), authenticity and condition. Our condition grading uses the TCGplayer condition guidelines (Near Mint, Lightly Played, Moderately Played, Heavily Played, Damaged). Your descriptions, quantities and grades are not binding on us until we accept them. We may decline any card, including cards below our minimum accepted value of {{min_card_value}} per card, cards we believe are inauthentic, or cards we do not expect to sell. We will post each accepted card to your Consignment Inventory Record with its condition and our estimated value, and return declined cards to you under Section 7.

**2.6 Condition disagreements.** If you disagree with our grading, tell us within 7 days of the Consignment Inventory Record being posted. We will review the card and send photos. If we still disagree, you may have the card returned under Section 7 instead of listing it.

**2.7 Care and custody.** While Consigned Cards are in our possession, we will store them securely and with reasonable care, kept separate in our records from cards we own. Section 8 describes our responsibility for loss or damage while cards are in our possession.

**2.8 Your minimum price.** After we post a card's condition and our estimated value, you set its minimum price in your account: the lowest price, per card, that you'll accept from a buyer. **Your minimum doesn't include fees.** Shipping costs, then selling fees, then our Commission are deducted from the sale under Section 4, so your Consignor Proceeds from a sale at your minimum will be less than the minimum. Your account shows an estimate of what you'd receive at the minimum you enter. We won't list or sell a card until you set its minimum, and we won't sell it below that minimum (Section 3.5). You may change the minimum for any card that hasn't sold, at any time, in your account; a change applies to sales made after you make it, and if your new minimum is above the card's listed price, we raise the listing to match. Our estimated value is an estimate, not a promise of any price; a minimum well above it may mean a card sells slowly or not at all, and we may suggest a different minimum or return the card under Section 7. If you haven't set a card's minimum within 30 days after we ask, we may return it to you under Section 7.4.

## 3. Sales channels and pricing

**3.1 You choose each channel separately.** We will offer Consigned Cards only on the Sales Channels you approve when you sign. For each channel you answer Yes or No. We will never list, sell or offer a Consigned Card on a channel you declined.

**3.2 Fee disclosures.** Each channel charges its own fees, and those fees are Transaction Expenses that reduce the Net Sale Amount. The rates below are the schedule in effect when you sign, recorded with this Agreement. They are estimates of what the channel charges: the amount deducted is always the fee the channel actually charged on that sale, never more.

{{fee_table}}

**3.3 Changing your channels.** Your Yes or No answer for each channel is recorded with your signature. You may turn off any channel at any time in your account or by email, as long as at least one channel stays on; to stop selling altogether, end this Agreement or withdraw your cards under Section 7.3. When you turn off a channel, we take your cards off the website right away and off any other channel within 2 Business Days. A sale made before removal stands. You may turn on a channel you declined or turned off by approving it, with its fees, in your account; that approval is your new written approval and is recorded like your signature. We email you a record of every change.

**3.4 Fee changes.** Marketplaces change their fees. When a channel's fees change, we will apply the channel's actual fee on each sale, and we will update the disclosed estimate in your account. If a change increases that channel's fees by more than 1 percentage point or $0.25 per order, we will notify you at least 14 days before listing more of your cards there, and you may withdraw that channel under Section 3.3.

**3.5 Pricing authorization.** You authorize Geega Games to set and adjust the listing price of each Consigned Card using current market data, including TCGplayer Market Price, recent sales and condition. We will not sell a card below the minimum price you set under Section 2.8, unless you approve a lower price in writing. Different channels may show different prices for the same card. We do not guarantee any card will sell, or sell at any price.

**3.6 Listings on outside marketplaces.** Listings on TCGplayer and eBay are created and managed by Geega Games under its own seller accounts. A Consigned Card may be listed on more than one approved channel at once. When it sells on one, we remove it from the others promptly. If a card sells on two channels before removal, we will cancel one sale and the costs of that cancellation are ours, not yours.

## 4. Commission and how your proceeds are calculated

**4.1 Commission rates.** Geega Games' Commission is a percentage of the Net Sale Amount of each individual card:

{{commission_table}}

The rate is chosen by that one card's Final Selling Price before any deduction. Cards in the same order are each assessed on their own price, not the order total. These rates apply for the life of this Agreement and can change only under Section 8.5.

**4.2 The order of deductions.** For each sold card, we deduct from its Final Selling Price, in this order:

1. shipping costs (Section 4.3, items 1 and 2);
2. selling fees (Section 4.3, items 3 to 5); and then
3. our Commission.

What's left is your Consignor Proceeds. In numbers: the Final Selling Price, minus shipping costs and selling fees (together, the Transaction Expenses), equals the Net Sale Amount; the Net Sale Amount, minus the Commission (the rate from Section 4.1 times the Net Sale Amount), equals the Consignor Proceeds. Our Commission is always calculated after shipping costs and selling fees have been paid, never on them.

**4.3 Transaction Expenses.** Only these actual costs may be deducted, and only to the extent attributable to your card:

1. **Shipping:** outbound postage actually paid to ship the card to the buyer, minus any shipping charge the buyer paid (Section 4.4), including any extra carrier service a Sales Channel requires to protect the sale, such as signature confirmation;
2. **Shipping:** the actual premium for additional shipping insurance, only if you approved additional insurance under Section 5.3;
3. **Selling fee:** the marketplace fee the Sales Channel actually charged;
4. **Selling fee:** payment processing fees actually charged, unless the channel's fee already includes processing (eBay does), in which case no separate processing fee is deducted; and
5. **Selling fee:** any other expense you specifically approve in writing for that sale, such as a promoted-listing fee you choose to opt into.

We do not deduct packaging supplies, labor, storage, photography, listing time, advertising you haven't approved, or our general overhead. No expense is deducted twice.

**4.4 Buyer-paid shipping.** When a buyer pays a shipping charge, that charge is credited against the postage for that package before postage is allocated to any card. If the buyer's shipping charge exceeds the postage, the excess is not added to your proceeds and is not deducted from them.

**4.5 Orders with more than one card.** When one order or package holds several cards (yours, other consignors', or ours), order-level and package-level costs are allocated to each card in proportion to its Final Selling Price compared with the total of all card prices in that order or package. This applies to per-order fees, postage after the buyer-shipping credit, and insurance premiums. Rounding differences of a cent go to the highest-priced card.

**4.6 Rounding and floor.** All amounts are calculated in U.S. dollars and rounded to the nearest cent, with half-cents rounded up. If Transaction Expenses exceed the Final Selling Price, the Net Sale Amount is zero, no Commission is charged, and you owe us nothing for that sale.

**4.7 Example (website sale, estimate only).** A card sells for $200.00 on the Geega Games website. First, shipping costs: $5.00 postage and $4.50 additional insurance. Next, selling fees: $6.00 payment processing. Net Sale Amount = $200.00 − $15.50 = $184.50. Then our Commission: the card sold above $150.00, so it's 10% × $184.50 = $18.45. Consignor Proceeds = **$166.05**. Your actual proceeds use the actual expenses of the actual sale.

**4.8 Estimates are not promises.** Any payout estimate or calculator we provide is for information only. Your proceeds are calculated after each sale from that sale's actual expenses and recorded in your account statement. A later change to estimated rates never changes proceeds already calculated.

## 5. Shipping risk, insurance, and carrier loss

**5.1 Shipping risk is yours.** Your cards travel at your risk every time they are shipped: when you send them to us (Section 2.4), when we ship a sold card to its buyer, and when we return cards to you (Section 7.4). Geega Games is not an insurer and does not guarantee any shipment. If a package holding your cards is lost, stolen, or damaged in transit, the only money available to cover the loss is any carrier insurance on that package. Except for the losses we cause ourselves, listed in Section 5.6, any loss that insurance does not pay for is yours, not ours. **For that reason, we strongly recommend insuring every shipment of your cards for their full value.**

**5.2 How we ship.** For domestic sales we normally ship with {{insurance_service}}, which ordinarily includes insurance up to {{included_coverage}} for eligible shipments. We may use another service when it suits the sale better, such as a bubble mailer with tracking or Priority Mail for higher-value packages. Postage is a Transaction Expense under Section 4.3. On TCGplayer and eBay, the channel's shipping rules may control how a card is shipped.

**5.3 Your insurance election.** For packages we ship to buyers, you choose one of these when you sign. Neither is pre-selected, but we strongly recommend Option A.

- **Option A (recommended): Approve additional insurance.** When a package containing your card is worth more than the coverage included with the shipping service, we will buy additional USPS insurance up to the package's value. Packages worth no more than the included coverage cost nothing extra. The actual premium is a Transaction Expense, allocated under Section 4.5. It reduces your Net Sale Amount, and so your proceeds, by roughly the premium less the Commission on it.
- **Option B: Decline additional insurance and accept the risk.** We will rely only on the coverage automatically included with the shipping service. If a package is lost or damaged in transit and its value is more than that coverage, you alone bear the entire uncovered loss of your card, as described in Section 5.5. You may receive nothing at all for a card that sold and was lost, and Geega Games will not make up any part of the difference. If you choose Option B, you must also confirm separately that you accept this risk.

You may switch between Option A and Option B at any time in your account. Your election applies to every package we ship after you make it, until you switch again. Each switch to Option B requires you to confirm again that you accept the risk.

**5.4 How insurance is calculated.** Insurance is bought for the whole package based on the total value of all cards in it, not separately for each card. No additional insurance is bought when included coverage already covers the package. The premium is the rate USPS charges when the label is bought, under its published price schedule then in effect, and is allocated across the cards in that package under Section 4.5. Packages worth more than USPS's maximum insurable amount, or ineligible for insurance, are reviewed by us before shipping and we may ship them by a different service. Insurance does not guarantee that a carrier will approve a claim or pay the full amount.

**5.5 Lost or damaged shipments.** If the carrier loses or damages a package containing your sold card, and the buyer receives a refund:

1. the sale is reversed, and no Commission is charged on it;
2. we file a claim with the carrier for every package where coverage applies, within the carrier's deadlines, and pursue it with reasonable diligence;
3. any claim payment received for your card, up to its Final Selling Price, is treated as the sale price and settled to you under Section 4, as if the card had sold; and
4. any loss above the coverage and claim payment received for your card is borne entirely by you, unless Section 5.6 applies.

If the card is damaged but returned to us, we will give you the choice to relist it at its new grade or have it returned to you.

**5.6 Losses Geega Games is responsible for.** Sections 5.1 and 5.5 do not apply when a loss or damage in transit results from our own negligence or misconduct, including improper packaging, a wrong address we entered, failing to buy insurance you approved or paid for, or failing to file a claim on time. In that case we will pay you the Consignor Proceeds you would have received on the original sale or, for a card we were returning to you, the amount described in Section 8.1. This is the only exception to Section 5.1. Nothing in this Agreement limits our responsibility for our own negligence, fraud, or willful misconduct.

**5.7 Records.** For each shipment we record the tracking number, carrier, service, declared package value, insurance purchased and its cost, and any claim and its outcome. These records are visible in your account for shipments containing your cards.

## 6. Buyer inspection, payouts, refunds, and chargebacks

**6.1 Buyer inspection period.** Each sold card has a buyer inspection period of {{inspection_days}} calendar days. It starts the calendar day after Delivery and ends at 11:59 p.m. Central Time on the last of those days. For example, with a five-day period, a card delivered on a Monday has an inspection period of Tuesday through Saturday, ending Saturday at 11:59 p.m. Central Time.

**6.2 When you are paid.** Your Consignor Proceeds for a card become due when all of these are true: the inspection period has ended; the buyer's payment has settled to Geega Games (for TCGplayer and eBay, when the marketplace has released the funds to us); and no unresolved buyer complaint, return request, or dispute is pending for that card. We will initiate payment by the next Business Day after proceeds become due. In the example above, payment would be initiated on the following Monday, the next Business Day.

**6.3 How you are paid.** We pay by the method you choose in your account from the methods we offer: {{payout_methods}}. We may combine several cards' proceeds into one payment. Each payment comes with a statement listing every card, its Final Selling Price, each Transaction Expense, the Commission, and the proceeds. A payment is complete only when the payment provider confirms it was sent. You are responsible for giving us accurate payment details. If a payment fails or is returned, we will contact you and resend it once corrected.

**6.4 Holds limited to the affected card.** If a buyer reports a problem with a card within its inspection period, or files a dispute, we hold only the proceeds for that card while we review it. Your other proceeds are paid on schedule. We will tell you about the hold and the reason within 2 Business Days.

**6.5 Refunds and returns.** If a buyer is refunded for a Consigned Card (for example because it was misdescribed, counterfeit, not as graded, or under a channel's buyer-protection rules):

1. if the card comes back to us undamaged, it returns to your inventory and may be relisted, and the sale is reversed with no Commission;
2. if the refund results from our error, such as our grading, our listing, or the wrong card shipped, we bear the refund costs and any non-refundable fees; and
3. if the refund results from the card itself not matching your representations under Section 2.3, the non-refundable fees and return costs of that sale are deducted from your future proceeds or billed to you.

**6.6 Chargebacks and late claims.** Buyers may keep rights after the inspection period ends, such as card-network chargebacks and marketplace guarantees. The inspection period does not take those rights away. If, after you have been paid, a buyer obtains a chargeback or refund for a reason described in Section 6.5(3), we may deduct the amount paid to you for that card from your future proceeds, or invoice you if no proceeds remain. We will send you the documentation first. We absorb chargebacks caused by fraud we should reasonably have detected, or by our own error.

**6.7 Disputes with us.** If you disagree with a statement, tell us within 60 days of receiving it. We will review the transaction records with you and correct any error.

## 7. Term, termination, and return of unsold cards

**7.1 Initial term.** The initial consignment term is {{initial_term_days}} calendar days, starting on the date we first list your accepted cards for sale. Cards from later shipments under this Agreement share the same term. Your account shows the start and expiration dates.

**7.2 Month-to-month after the initial term.** When the initial term ends, this Agreement continues month to month on the same terms until either of us ends it.

**7.3 Ending the Agreement.** You may end this Agreement, or withdraw specific cards, at any time by request in your account or by email. During the initial term, we may end it on 14 days' notice. After the initial term, either of us may end it on 14 days' notice. We may end it immediately if you breach Section 2.3. Ending the Agreement does not cancel sales already made, which are settled under Sections 4 and 6. **There is no fee for ending this Agreement or withdrawing cards early, at any time.** A card that has already sold can't be withdrawn: that sale goes through and is settled under Section 6, including our Commission.

**7.4 Return of unsold cards.** When you ask for cards back, or the Agreement ends:

1. we remove the cards from every Sales Channel within 2 Business Days;
2. any card already sold, or committed to a sale awaiting shipment, delivery or the end of its inspection period, stays committed to that sale and is settled under Section 6; it is not returned;
3. you pay the return shipping, including insurance for the cards' value unless you decline it: we send you the cost, and you pay it before we ship. If we ended the Agreement without cause, we pay it instead;
4. we ship the cards by a tracked service, insured for their value unless you tell us in writing not to insure them. Returned cards travel at your risk under Section 5.1: if you decline return insurance, any loss or damage in transit is entirely yours, except as stated in Section 5.6. We strongly recommend insuring returns; and
5. we confirm the shipment and tracking by email.

Declined cards from Section 2.5 are returned the same way.

**7.5 Unclaimed cards.** If you do not pay return shipping or give a valid address within 60 days after we ask, we will send at least two more notices over the next 60 days to every email and address we have for you. After that period we may handle the cards as the law allows for unclaimed property. [Attorney: confirm Missouri's rules for consigned goods left unclaimed, including Mo. Rev. Stat. ch. 447, and revise.]

## 8. Liability, taxes, records, and changes

**8.1 Loss or damage in our possession.** If a Consigned Card is lost, stolen or damaged while in our possession (after we receive it and before it is handed to a carrier for a buyer or for return to you), we will pay you, at your choice, the card's then-current TCGplayer Market Price for its graded condition, or the amount you would have received had it sold at its listed price, less any proceeds already paid for it. [Attorney: confirm whether a business insurance policy covers consigned goods and align this section with it.]

**8.2 Limit on our liability.** Except as stated in Sections 5.6 and 8.1, and except for our negligence, fraud, or willful misconduct, our total liability to you for any claim about a Consigned Card is limited to the amount stated in Section 8.1 for that card. Neither of us is liable to the other for indirect, lost-profit or consequential damages. We do not promise that any card will sell, sell by any date, or sell at any price.

**8.3 Taxes.** We collect and remit any sales tax due on sales we make, as required by the states where buyers are located and by the marketplaces. Sales tax is never part of your proceeds. You are responsible for any income tax on your proceeds. If the law requires us to report payments to you to a tax authority, you agree to provide the information we need, such as a Form W-9, and we may withhold payment until you do. [Attorney/accountant: confirm Form 1099 reporting thresholds that apply to consignment payouts made directly, and by PayPal, Venmo, or Zelle.]

**8.4 Records and statements.** We keep records of every Consigned Card's receipt, grade, listing, sale, expenses, Commission, payment, shipment and return for at least 7 years. You can see your records and download statements and this signed Agreement in your Geega Games account at any time while it is open, and you may request copies by email for the full retention period.

**8.5 Changes to this Agreement.** Your signed Agreement does not change without your consent. If we want to change a term, such as the Commission rates, the inspection period, the term, or how expenses are deducted, we will send you the new version and a summary of what changed, by email and in your account. The new version applies only after you sign it, and only to sales made after you sign it. When you sign it, you answer each channel and choose on insurance again, and those answers replace your earlier ones. If you do not sign it, your current Agreement continues to apply until either of us ends it under Section 7.3. Marketplace fee changes are handled under Section 3.4 and are not changes to this Agreement.

**8.6 Notices.** We send notices to the email address in your account. You send notices through your account or to {{support_email}}. Notices take effect when sent, unless returned as undeliverable.

**8.7 Whole agreement.** This Agreement, with your elections, acknowledgments, and Consignment Inventory Record, is the entire agreement between us about Consigned Cards. If a court finds part of it unenforceable, the rest remains in effect. You may not assign this Agreement without our written consent.

## 9. Governing law, interstate consignments, and electronic signatures

**9.1 Governing law.** This Agreement is governed by the laws of the State of Missouri, without regard to its conflict-of-law rules, and by applicable federal law. Cards are delivered to, held in, and sold from Missouri.

**9.2 Where disputes are resolved.** Each of us agrees to try to resolve any dispute informally first, by written notice and at least 30 days of good-faith discussion. Any lawsuit must be brought in the state or federal courts located in St. Louis County or the City of St. Louis, Missouri, except that either of us may bring a claim in small claims court in the county where the Consignor lives, if the claim qualifies. [Attorney: decide whether to add arbitration or a class-action waiver, and confirm enforceability against consumers in other states.]

**9.3 Consignors in other states.** We accept consignors anywhere in the United States. Choosing Missouri law does not take away any protection the law of your home state gives you that cannot be waived by contract. [Attorney: review any state consignment or consumer-protection statutes for the states where most consignors live.]

**9.4 Consent to electronic records and signatures.** Before signing, you are asked to consent to do business electronically. By consenting, you agree that this Agreement, notices, statements and other records may be provided to you electronically, and that your electronic signature has the same effect as a handwritten one under the federal Electronic Signatures in Global and National Commerce Act (15 U.S.C. § 7001 et seq.) and the Missouri Uniform Electronic Transactions Act (Mo. Rev. Stat. §§ 432.200–432.295). You also confirm that:

1. you can open and save PDF files, and have a working email address and a current web browser;
2. you may request a paper copy of this Agreement or any record at no charge by emailing {{support_email}};
3. you may withdraw your consent to electronic records at any time by email; withdrawing consent does not affect records already provided, and we will then send records on paper or end the Agreement under Section 7.3; and
4. you must keep your email address current in your account.

**9.5 What we record when you sign.** When you sign, we record and keep with this Agreement: the full text and version number shown to you; your typed full legal name as your signature; each acknowledgment and election you made; the date and time; your account identity and the email address used; and technical information about the signing session, including IP address and browser details. We generate a PDF of the signed Agreement containing this information and a cryptographic fingerprint (SHA-256 hash) of its contents, so later alteration can be detected. A copy is emailed to you and stays available in your account.$agreement$,
       change_summary = 'First version, drafted for attorney review. Revised: shipping risk is the consignor''s, and insurance is strongly recommended (Sections 2.4, 5 and 7.4); the inspection example uses 5 days (Section 6); the consignor sets each card''s minimum price after inspection (Sections 2.8 and 3.5); each sale pays shipping costs first, then selling fees, then the Commission, and signature confirmation counts as shipping (Sections 4.2, 4.3 and 4.7); channels can be turned off or on in the account, there''s no fee for withdrawing early, the consignor pays return shipping, and a new version is signed in the account (Sections 3.3, 7.3, 7.4 and 8.5).'
 where version_number = 1
   and status = 'draft'
   and encode(sha256(convert_to(replace(body_md, E'\r\n', E'\n'), 'UTF8')), 'hex') = 'c11d3f5021d062ef8f7a6e22f61eaf1790d8da3d61d1b716c8040886cfda484e';
