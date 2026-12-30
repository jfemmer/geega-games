-- Consignments: the consignor sets each card's minimum price.
--
-- Once staff receive and inspect a consignor's cards, they grade each card's
-- condition and enter its estimated value. The consignor then sees both in
-- their account and sets their minimum price per card: the lowest price a
-- buyer pays for one copy, before fees, postage, insurance and commission
-- (agreement Section 2.8). A card can't be listed or sold until its minimum
-- is set. The consignor can change it later for unsold copies; a new minimum
-- above the list price raises the list price (and the website listing) to it.
--
--   consignment_lots                 + estimated_value_cents, min_price_set_at,
--                                      min_price_set_by, min_price_requested_at
--   consignment_inspect_lot          accepting takes the estimated value (also
--                                    the starting list price); staff no longer
--                                    enter a minimum; a new decision clears it
--   consignment_set_min_prices       NEW: the consignor's own account sets or
--                                    changes minimums (service role only)
--   consignment_request_minimums     NEW: marks waiting cards as asked about and
--                                    returns them for the email
--   tg_consigned_needs_minimum       NEW: no consigned listing (or more copies)
--   tg_consignment_sale_needs_minimum  NEW: and no recorded sale without one
--   my_consignments                  + estimatedValueCents, minPriceSetAt and
--                                    needsMinimum per card
--   staff push kind 'consignment'    a consignor set or changed minimums
--
-- Non-destructive: columns are added and functions replaced with the same
-- signatures; nothing is dropped. Safe to run more than once.
-- Error code: GC067 (waiting for the consignor's minimum).

-- ============================================================ lots

alter table public.consignment_lots
  add column if not exists estimated_value_cents integer,
  add column if not exists min_price_set_at timestamptz,
  add column if not exists min_price_set_by text,
  add column if not exists min_price_requested_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'consignment_lots_estimated_value_check' and conrelid = 'public.consignment_lots'::regclass
  ) then
    alter table public.consignment_lots
      add constraint consignment_lots_estimated_value_check check (estimated_value_cents is null or estimated_value_cents >= 0);
  end if;
end;
$$;

comment on column public.consignment_lots.estimated_value_cents is
  'Per copy: the value staff estimated at inspection, shown to the consignor when they set their minimum. Also the starting list price.';
comment on column public.consignment_lots.min_price_set_at is
  'When the consignor set (or last changed) their minimum price. Until then the card can''t be listed or sold.';
comment on column public.consignment_lots.min_price_set_by is
  'Who set the minimum: the consignor''s email.';
comment on column public.consignment_lots.min_price_requested_at is
  'When we last emailed the consignor asking for minimum prices.';

-- Lots accepted before this change keep working: their list price stands in
-- for the estimate, and a minimum staff already entered counts as set.
do $$
begin
  perform set_config('geega.consignment_write', 'on', true);
  update public.consignment_lots
     set estimated_value_cents = list_price_cents
   where estimated_value_cents is null and list_price_cents is not null
     and status in ('accepted', 'listed', 'reserved_for_sale', 'sold');
  update public.consignment_lots
     set min_price_set_at = coalesce(decided_at, now()), min_price_set_by = coalesce(decided_by, 'staff')
   where min_price_set_at is null and min_price_cents is not null
     and status in ('accepted', 'listed', 'reserved_for_sale', 'sold');
  perform set_config('geega.consignment_write', '', true);
end;
$$;

alter table public.consignment_lot_events drop constraint if exists consignment_lot_events_event_check;
alter table public.consignment_lot_events add constraint consignment_lot_events_event_check
  check (event in ('received', 'inspection_started', 'accepted', 'rejected', 'reopened',
                   'listed', 'unlisted', 'price_changed', 'sold', 'sale_cancelled',
                   'minimum_requested', 'minimum_set'));

-- ============================================================ inspection

-- As in 20261028180000, except that accepting records the estimated value
-- (p_list_price_cents, also the starting list price) and leaves the minimum
-- to the consignor. A minimum passed by staff is refused. Accepting or
-- rejecting again clears any earlier minimum, so the consignor is asked
-- again after a re-inspection.
create or replace function public.consignment_inspect_lot(
  p_lot_id uuid,
  p_action text,
  p_quantity_accepted integer,
  p_condition public.card_condition,
  p_finish public.card_finish,
  p_list_price_cents integer,
  p_min_price_cents integer,
  p_reason text,
  p_allow_below_minimum boolean,
  p_actor text
) returns text
language plpgsql
security definer
set search_path to ''
as $$
declare
  l public.consignment_lots%rowtype;
  v_min_value integer;
  v_to text;
  v_event text;
  v_details jsonb := '{}'::jsonb;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  select * into l from public.consignment_lots where id = p_lot_id for update;
  if not found then
    raise exception 'That card line isn''t there.' using errcode = 'GC041';
  end if;

  if p_action = 'start' then
    if l.status <> 'received' then
      raise exception 'Only received cards can start inspection.' using errcode = 'GC044';
    end if;
    v_to := 'under_inspection';
    v_event := 'inspection_started';
  elsif p_action = 'accept' then
    if l.status not in ('received', 'under_inspection') then
      raise exception 'Only cards being inspected can be accepted.' using errcode = 'GC044';
    end if;
    if p_quantity_accepted is null or p_quantity_accepted not between 1 and 9999 then
      raise exception 'Enter how many copies you accept (at least 1). Reject the line if none.' using errcode = 'GC045';
    end if;
    if p_condition is null then
      raise exception 'Grade the condition before accepting.' using errcode = 'GC045';
    end if;
    if p_list_price_cents is null or p_list_price_cents <= 0 then
      raise exception 'Enter the estimated value before accepting.' using errcode = 'GC045';
    end if;
    -- The consignor sets their minimum from their account, after seeing the
    -- graded condition and the estimated value (agreement Section 2.8).
    if p_min_price_cents is not null then
      raise exception 'The consignor sets their own minimum price from their account after inspection.' using errcode = 'GC045';
    end if;
    select min_card_value_cents into v_min_value from public.consignment_settings where id;
    if coalesce(v_min_value, 0) > 0 and p_list_price_cents < v_min_value and not coalesce(p_allow_below_minimum, false) then
      raise exception 'This card is below the minimum accepted value of $%.', to_char(v_min_value / 100.0, 'FM999990.00') using errcode = 'GC046';
    end if;
    v_to := 'accepted';
    v_event := 'accepted';
    v_details := jsonb_build_object(
      'quantityAccepted', p_quantity_accepted,
      'quantityRejected', greatest(coalesce(l.quantity_submitted, p_quantity_accepted) - p_quantity_accepted, 0),
      'condition', p_condition, 'finish', coalesce(p_finish, l.finish),
      'estimatedValueCents', p_list_price_cents,
      'reason', nullif(btrim(p_reason), ''),
      'belowMinimum', coalesce(v_min_value, 0) > 0 and p_list_price_cents < v_min_value);
  elsif p_action = 'reject' then
    if l.status not in ('received', 'under_inspection') then
      raise exception 'Only cards being inspected can be rejected.' using errcode = 'GC044';
    end if;
    if coalesce(btrim(p_reason), '') = '' then
      raise exception 'Say why the card is rejected; the consignor sees it.' using errcode = 'GC045';
    end if;
    v_to := 'rejected';
    v_event := 'rejected';
    v_details := jsonb_build_object('reason', btrim(p_reason), 'quantityRejected', coalesce(l.quantity_submitted, 0));
  elsif p_action = 'reopen' then
    if l.status not in ('accepted', 'rejected') then
      raise exception 'Only accepted or rejected cards can be reopened.' using errcode = 'GC044';
    end if;
    if exists (select 1 from public.inventory_items i where i.consignment_lot_id = l.id) then
      raise exception 'These cards are already listed; take them off sale first.' using errcode = 'GC047';
    end if;
    v_to := 'under_inspection';
    v_event := 'reopened';
    v_details := jsonb_build_object('previous', jsonb_build_object(
      'status', l.status, 'quantityAccepted', l.quantity_accepted, 'condition', l.condition,
      'listPriceCents', l.list_price_cents, 'estimatedValueCents', l.estimated_value_cents,
      'minPriceCents', l.min_price_cents, 'reason', l.rejection_reason));
  else
    raise exception 'Unknown inspection step.' using errcode = 'GC044';
  end if;

  perform set_config('geega.consignment_write', 'on', true);
  update public.consignment_lots set
    status = v_to,
    inspected_at = case when p_action = 'start' or inspected_at is null then now() else inspected_at end,
    inspected_by = case when p_action = 'start' or inspected_by is null then p_actor else inspected_by end,
    decided_at = case when v_to in ('accepted', 'rejected') then now() when p_action = 'reopen' then null else decided_at end,
    decided_by = case when v_to in ('accepted', 'rejected') then p_actor when p_action = 'reopen' then null else decided_by end,
    quantity_accepted = case when v_to = 'accepted' then p_quantity_accepted when v_to = 'rejected' then 0 else quantity_accepted end,
    quantity_rejected = case
      when v_to = 'accepted' then greatest(coalesce(quantity_submitted, p_quantity_accepted) - p_quantity_accepted, 0)
      when v_to = 'rejected' then coalesce(quantity_submitted, 0)
      else quantity_rejected end,
    condition = case when v_to = 'accepted' then p_condition else condition end,
    finish = case when v_to = 'accepted' then coalesce(p_finish, finish) else finish end,
    list_price_cents = case when v_to = 'accepted' then p_list_price_cents else list_price_cents end,
    estimated_value_cents = case when v_to = 'accepted' then p_list_price_cents else estimated_value_cents end,
    -- A new decision asks the consignor for a new minimum.
    min_price_cents = case when v_to in ('accepted', 'rejected') then null else min_price_cents end,
    min_price_set_at = case when v_to in ('accepted', 'rejected') then null else min_price_set_at end,
    min_price_set_by = case when v_to in ('accepted', 'rejected') then null else min_price_set_by end,
    min_price_requested_at = case when v_to in ('accepted', 'rejected') then null else min_price_requested_at end,
    rejection_reason = case when v_to = 'rejected' then btrim(p_reason) when v_to = 'accepted' then nullif(btrim(p_reason), '') else rejection_reason end
  where id = l.id;
  insert into public.consignment_lot_events (lot_id, consignment_id, event, from_status, to_status, details, actor)
  values (l.id, l.consignment_id, v_event, l.status, v_to, v_details, p_actor);
  perform set_config('geega.consignment_write', '', true);
  return v_to;
end;
$$;
revoke all on function public.consignment_inspect_lot(uuid, text, integer, public.card_condition, public.card_finish, integer, integer, text, boolean, text) from public, anon, authenticated;
grant execute on function public.consignment_inspect_lot(uuid, text, integer, public.card_condition, public.card_finish, integer, integer, text, boolean, text) to service_role;

-- ============================================================ nothing sells without a minimum

-- A consigned inventory row is created, or given more copies, only by listing
-- (geega.consignment_write). Both need the consignor's minimum. Copies that a
-- cancelled checkout puts back (geega.stock_restore) are fine.
create or replace function public.tg_consigned_needs_minimum()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_set timestamptz;
begin
  if new.ownership is distinct from 'consigned' or new.consignment_lot_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and (new.quantity <= old.quantity or coalesce(current_setting('geega.stock_restore', true), '') = 'on') then
    return new;
  end if;
  select l.min_price_set_at into v_set from public.consignment_lots l where l.id = new.consignment_lot_id;
  if v_set is null then
    raise exception '% is waiting for the consignor''s minimum price. They set it from their account.', new.card_name using errcode = 'GC067';
  end if;
  return new;
end;
$$;
drop trigger if exists consigned_needs_minimum on public.inventory_items;
create trigger consigned_needs_minimum before insert or update on public.inventory_items
  for each row execute function public.tg_consigned_needs_minimum();

-- Sales on TCGplayer or eBay are recorded by staff; website sales come from
-- listings, which already need a minimum. Either way, none without one.
create or replace function public.tg_consignment_sale_needs_minimum()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_set timestamptz;
  v_name text;
begin
  select l.min_price_set_at, l.card_name into v_set, v_name from public.consignment_lots l where l.id = new.lot_id;
  if v_set is null then
    raise exception '% is waiting for the consignor''s minimum price, so it can''t be sold yet.', coalesce(v_name, 'This card') using errcode = 'GC067';
  end if;
  return new;
end;
$$;
drop trigger if exists consignment_sale_needs_minimum on public.consignment_sales;
create trigger consignment_sale_needs_minimum before insert on public.consignment_sales
  for each row execute function public.tg_consignment_sale_needs_minimum();

-- ============================================================ the consignor sets minimums

-- The signed-in consignor's own minimums, several at once:
--   p_prices = [{ "lotId": uuid, "minPriceCents": integer }, ...]
-- Only accepted, not-all-sold cards of their own consignment, while it's
-- open. A new minimum above the list price raises the list price and the
-- website listing to it. All or nothing. Service role only: the API checks
-- the session and passes the account.
create or replace function public.consignment_set_min_prices(
  p_consignment_id uuid,
  p_user_id uuid,
  p_email text,
  p_prices jsonb
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  c public.consignments%rowtype;
  p public.consignors%rowtype;
  l public.consignment_lots%rowtype;
  v_item jsonb;
  v_lot uuid;
  v_amount numeric;
  v_min integer;
  v_raised integer;
  v_rows integer;
  v_out jsonb := '[]'::jsonb;
  v_now timestamptz := now();
  v_email text := lower(btrim(coalesce(p_email, '')));
begin
  if auth.role() <> 'service_role' then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_prices) is distinct from 'array' or jsonb_array_length(p_prices) not between 1 and 1000 then
    raise exception 'Enter at least one minimum price.' using errcode = 'GC038';
  end if;
  select * into c from public.consignments where id = p_consignment_id for update;
  if found then
    select * into p from public.consignors where id = c.consignor_id;
  end if;
  -- Someone else's consignment looks the same as none.
  if not found or p.user_id is distinct from p_user_id then
    raise exception 'That consignment isn''t there.' using errcode = 'GC030';
  end if;
  if c.status in ('terminated', 'closed') then
    raise exception 'This consignment has ended, so its prices can''t change.' using errcode = 'GC031';
  end if;

  perform set_config('geega.consignment_write', 'on', true);
  for v_item in select * from jsonb_array_elements(p_prices) loop
    v_lot := case when (v_item ->> 'lotId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (v_item ->> 'lotId')::uuid end;
    v_amount := case when jsonb_typeof(v_item -> 'minPriceCents') = 'number' then (v_item ->> 'minPriceCents')::numeric end;
    if v_amount is null or v_amount <> trunc(v_amount) or v_amount < 1 or v_amount > 100000000 then
      raise exception 'Each minimum must be a dollar amount from $0.01 to $1,000,000.' using errcode = 'GC038';
    end if;
    v_min := v_amount::integer;
    select * into l from public.consignment_lots where id = v_lot and consignment_id = c.id for update;
    if not found then
      raise exception 'That card isn''t part of this consignment.' using errcode = 'GC030';
    end if;
    if l.status not in ('accepted', 'listed') then
      raise exception '% can''t take a minimum price now: only accepted cards that haven''t all sold can.', l.card_name using errcode = 'GC031';
    end if;

    -- The minimum first, so the listing can rise to meet it.
    v_raised := case when coalesce(l.list_price_cents, 0) < v_min then v_min end;
    update public.consignment_lots
       set min_price_cents = v_min,
           min_price_set_at = v_now,
           min_price_set_by = v_email,
           list_price_cents = greatest(coalesce(list_price_cents, v_min), v_min)
     where id = l.id;
    update public.inventory_items set price_cents = v_min
     where consignment_lot_id = l.id and price_cents < v_min;
    get diagnostics v_rows = row_count;
    if v_rows > 0 then
      v_raised := v_min;
    end if;

    insert into public.consignment_lot_events (lot_id, consignment_id, event, from_status, to_status, details, actor)
    values (l.id, c.id, 'minimum_set', l.status, l.status,
            jsonb_build_object('minPriceCents', v_min, 'previousMinPriceCents', l.min_price_cents,
                               'estimatedValueCents', l.estimated_value_cents, 'listPriceRaisedTo', v_raised),
            v_email);
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'lotId', l.id, 'cardName', l.card_name, 'minPriceCents', v_min, 'previousMinPriceCents', l.min_price_cents,
      'estimatedValueCents', l.estimated_value_cents, 'listPriceRaisedTo', v_raised, 'listed', l.status = 'listed'));
  end loop;
  perform set_config('geega.consignment_write', '', true);

  return jsonb_build_object(
    'consignmentId', c.id,
    'consignmentNumber', c.consignment_number,
    'consignorName', p.legal_name,
    'updated', v_out,
    'stillWaiting', (select count(*) from public.consignment_lots w
                     where w.consignment_id = c.id and w.status = 'accepted' and w.min_price_set_at is null)
  );
end;
$$;

revoke all on function public.consignment_set_min_prices(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.consignment_set_min_prices(uuid, uuid, text, jsonb) to service_role;

-- ============================================================ asking for minimums

-- The cards waiting for the consignor's minimum, for the email that asks for
-- them, and marks them as asked about. Without p_remind (the automatic ask
-- after inspection), only once every received card has been decided and only
-- if some waiting card hasn't been asked about yet; otherwise 'ready' is
-- false. With p_remind (staff's reminder), every waiting card. Service role.
create or replace function public.consignment_request_minimums(p_consignment_id uuid, p_actor text, p_remind boolean)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  c public.consignments%rowtype;
  p public.consignors%rowtype;
  v_cards jsonb;
  v_now timestamptz := now();
begin
  if auth.role() <> 'service_role' then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  select * into c from public.consignments where id = p_consignment_id for update;
  if not found then
    raise exception 'That consignment isn''t there.' using errcode = 'GC041';
  end if;
  select * into p from public.consignors where id = c.consignor_id;

  if not coalesce(p_remind, false) and (
       exists (select 1 from public.consignment_lots w where w.consignment_id = c.id and w.status in ('received', 'under_inspection'))
       or not exists (select 1 from public.consignment_lots w
                      where w.consignment_id = c.id and w.status = 'accepted'
                        and w.min_price_set_at is null and w.min_price_requested_at is null)) then
    return jsonb_build_object('ready', false);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'lotId', w.id, 'cardName', w.card_name, 'setCode', w.set_code, 'setName', w.set_name,
           'collectorNumber', w.collector_number, 'finish', w.finish, 'condition', w.condition,
           'quantity', w.quantity_accepted, 'estimatedValueCents', w.estimated_value_cents
         ) order by w.card_name, w.set_code, w.collector_number), '[]'::jsonb)
    into v_cards
    from public.consignment_lots w
   where w.consignment_id = c.id and w.status = 'accepted' and w.min_price_set_at is null;
  if jsonb_array_length(v_cards) = 0 then
    return jsonb_build_object('ready', false);
  end if;

  perform set_config('geega.consignment_write', 'on', true);
  insert into public.consignment_lot_events (lot_id, consignment_id, event, from_status, to_status, details, actor)
  select w.id, c.id, 'minimum_requested', w.status, w.status,
         jsonb_build_object('reminder', w.min_price_requested_at is not null), p_actor
    from public.consignment_lots w
   where w.consignment_id = c.id and w.status = 'accepted' and w.min_price_set_at is null;
  update public.consignment_lots w set min_price_requested_at = v_now
   where w.consignment_id = c.id and w.status = 'accepted' and w.min_price_set_at is null;
  perform set_config('geega.consignment_write', '', true);

  return jsonb_build_object(
    'ready', true,
    'consignmentId', c.id,
    'consignmentNumber', c.consignment_number,
    'consignorName', p.legal_name,
    'email', p.email,
    'requestedAt', to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'cards', v_cards
  );
end;
$$;

revoke all on function public.consignment_request_minimums(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.consignment_request_minimums(uuid, text, boolean) to service_role;

-- ============================================================ the consignor's view

-- As in 20261029120000, plus each card's estimated value, when its minimum
-- was set, and whether it's waiting for one.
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

-- ============================================================ staff push: consignments

alter table public.staff_push_subscriptions
  drop constraint if exists staff_push_subscriptions_kinds_check;
alter table public.staff_push_subscriptions
  add constraint staff_push_subscriptions_kinds_check
  check (kinds <@ array['order', 'buying_lead', 'partner_lead', 'signup', 'offer_response', 'pickup', 'photo_request', 'sorting_request', 'trade', 'price_alert', 'consignment']::text[]);
alter table public.staff_push_subscriptions
  alter column kinds set default array['order', 'buying_lead', 'partner_lead', 'signup', 'offer_response', 'pickup', 'photo_request', 'sorting_request', 'trade', 'price_alert', 'consignment']::text[];
update public.staff_push_subscriptions
  set kinds = array_append(kinds, 'consignment'), updated_at = now()
  where not ('consignment' = any (kinds));

do $$
begin
  if to_regclass('public.staff_apns_devices') is not null then
    alter table public.staff_apns_devices
      drop constraint if exists staff_apns_devices_kinds_check;
    alter table public.staff_apns_devices
      add constraint staff_apns_devices_kinds_check
      check (kinds <@ array['order', 'buying_lead', 'partner_lead', 'signup', 'offer_response', 'pickup', 'photo_request', 'sorting_request', 'trade', 'price_alert', 'consignment']::text[]);
    alter table public.staff_apns_devices
      alter column kinds set default array['order', 'buying_lead', 'partner_lead', 'signup', 'offer_response', 'pickup', 'photo_request', 'sorting_request', 'trade', 'price_alert', 'consignment']::text[];
    update public.staff_apns_devices
      set kinds = array_append(kinds, 'consignment'), updated_at = now()
      where not ('consignment' = any (kinds));
  end if;
end$$;
