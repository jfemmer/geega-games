-- Local pickup at checkout: pay in person (Venmo or cash), no online payment.
--
-- A signed-in customer can choose "Local pickup" instead of shipping while
-- staff have it switched on (admin Checkout Settings). The order is placed
-- like any online order (same prices, member discount and store credit rules,
-- same stock check), but:
--
--   * nothing ships: no address, no shipping charge, shipping_method null.
--     Across the site a null shipping_method already means "handed over in
--     person" (the account order pages, the confirmation email), so pickup
--     orders read correctly there without a new enum value;
--   * its cards come off the website at once and STAY held while it waits for
--     payment. It is not a checkout hold: the 30-minute hold expiry
--     (api/_lib/checkoutHolds.ts) and "replaced by a new checkout" skip it;
--   * staff record the payment on the admin Orders page (Mark paid: Venmo or
--     cash), which runs the usual mark_order_paid, then Mark picked up.
--     Cancelling an unpaid one puts its cards back on sale (cancel_unpaid_order).
--
-- Schema
--   store_settings.local_pickup_enabled   staff switch, off by default
--   store_settings.local_pickup_note      what customers see when they choose
--                                         it, e.g. "Venmo @geega-games ..."
--   orders.chk_online_requires_identity   an online order still needs an
--                                         email, and a shipping method unless
--                                         it has no address and no shipping
--                                         charge (a pickup order)
--
-- Functions
--   checkout_place_order_core      p_shipping_method null = local pickup: an
--                                  account's order only, only while it's
--                                  switched on; no address, no shipping.
--                                  Otherwise identical to
--                                  20261123210000_max_order_lines_setting.sql.
--   checkout_create_order          no longer cancels the customer's unpaid
--                                  pickup orders when they check out again.
--                                  Otherwise identical to
--                                  20260925050000_guest_checkout.sql.
--   checkout_create_pickup_order   NEW: the signed-in customer's cart as a
--                                  pickup order; empties the cart (the order
--                                  holds the cards now).
--   checkout_pickup_option         NEW: whether pickup is offered, and the note.
--   cart_item_availability         a customer's unpaid pickup order no longer
--                                  counts as their own checkout hold.
--                                  Otherwise identical to
--                                  20261127233000_cart_regular_price.sql.
--
-- Safe to run more than once. Rollback:
-- supabase/rollbacks/20261211050000_local_pickup_checkout.down.sql

-- ---------------------------------------------------------------------------
-- Settings

alter table public.store_settings
  add column if not exists local_pickup_enabled boolean not null default false;
alter table public.store_settings
  add column if not exists local_pickup_note text not null default '';
alter table public.store_settings drop constraint if exists store_settings_local_pickup_note_length;
alter table public.store_settings
  add constraint store_settings_local_pickup_note_length check (char_length(local_pickup_note) <= 500);

comment on column public.store_settings.local_pickup_enabled is
  'Signed-in customers may choose local pickup (pay in person) at checkout. Set on the admin Checkout Settings page.';
comment on column public.store_settings.local_pickup_note is
  'Shown to customers who choose local pickup: how to pay and where to pick up.';

-- ---------------------------------------------------------------------------
-- An online order without a shipping method is a pickup order: no address and
-- no shipping charge.

alter table public.orders drop constraint if exists chk_online_requires_identity;
alter table public.orders add constraint chk_online_requires_identity check (
  channel <> 'online'::public.order_channel
  or (
    email is not null
    and (shipping_method is not null or (ship_line1 is null and shipping_cents = 0))
  )
);

-- ---------------------------------------------------------------------------
-- checkout_place_order_core

create or replace function public.checkout_place_order_core(
  p_uid uuid,
  p_email text,
  p_items jsonb,
  p_shipping_method public.shipping_method,
  p_store_credit_requested_cents integer,
  p_ship_recipient text,
  p_ship_line1 text,
  p_ship_line2 text,
  p_ship_city text,
  p_ship_state text,
  p_ship_postal_code text,
  p_ship_country text
)
returns table(
  order_id uuid,
  subtotal_cents integer,
  shipping_cents integer,
  total_cents integer,
  store_credit_used_cents integer,
  amount_due_cents integer
)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_subtotal integer := 0;
  -- Consigned cards in the order: never member-discounted, always tracked.
  v_consigned_subtotal integer := 0;
  v_has_consigned boolean := false;
  v_discount integer := 0;
  v_shipping integer := 0;
  v_total integer := 0;
  v_credit_balance integer := 0;
  v_credit_used integer := 0;
  v_amount_due integer := 0;
  v_order_id uuid;
  v_lines integer;
  v_max_lines integer;
  v_method public.shipping_method := p_shipping_method;
  -- No shipping method: local pickup (checkout_create_pickup_order).
  v_pickup boolean := p_shipping_method is null;
  v_ship_state text;
  v_ship_zip text;
  r record;
  c_tracked_cents constant integer := 550;
  c_pwe_cents constant integer := 150;
  c_free_shipping_threshold constant integer := 7500;
  -- Mirrored by MEMBER_DISCOUNT_PERCENT in src/store/lib/money.ts.
  c_member_discount_percent constant integer := 5;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'cart is empty' using errcode = 'P0001';
  end if;

  -- The most different cards one order may have: staff set it on the admin
  -- Checkout Settings page (store_settings.max_order_lines).
  select count(distinct (e->>'inventory_item_id')) into v_lines from jsonb_array_elements(p_items) e;
  select st.max_order_lines into v_max_lines from public.store_settings st where st.id;
  v_max_lines := coalesce(v_max_lines, 500);
  if v_lines > v_max_lines then
    -- api/checkout/create-payment-intent.ts reads the two numbers back out.
    raise exception 'too many items: % different cards, limit %', v_lines, v_max_lines using errcode = 'P0006';
  end if;

  if v_pickup then
    -- Local pickup: a signed-in customer's order, only while staff offer it
    -- (store_settings.local_pickup_enabled). Nothing ships, so there's no
    -- address to check and none is stored.
    if p_uid is null
       or nullif(btrim(p_email), '') is null
       or exists (select 1 from auth.users u where u.id = p_uid and u.is_anonymous) then
      raise exception 'local pickup needs an account' using errcode = 'P0011';
    end if;
    if not coalesce((select st.local_pickup_enabled from public.store_settings st where st.id), false) then
      raise exception 'local pickup unavailable' using errcode = 'P0011';
    end if;
    -- Whatever address came with it, a pickup order stores none.
    p_ship_recipient := null;
    p_ship_line1 := null;
    p_ship_line2 := null;
    p_ship_city := null;
    p_ship_state := null;
    p_ship_postal_code := null;
    p_ship_country := null;
  else
    if nullif(btrim(p_ship_line1), '') is null
       or nullif(btrim(p_ship_city), '') is null
       or nullif(btrim(p_ship_state), '') is null
       or nullif(btrim(p_ship_postal_code), '') is null then
      raise exception 'shipping address required' using errcode = 'P0009';
    end if;
    v_ship_state := public.us_state_code(p_ship_state);
    v_ship_zip := public.us_zip(p_ship_postal_code);
    if not public.is_us_country(p_ship_country) or v_ship_state is null or v_ship_zip is null then
      raise exception 'us shipping only' using errcode = 'P0010';
    end if;
  end if;

  insert into public.orders (
    user_id, email, shipping_method,
    subtotal_cents, shipping_cents, discount_cents,
    store_credit_used_cents, total_cents, amount_due_cents,
    ship_recipient, ship_line1, ship_line2, ship_city, ship_state, ship_postal_code, ship_country,
    status, payment_status
  ) values (
    p_uid, p_email, p_shipping_method, 0, 0, 0, 0, 0, 0,
    nullif(btrim(p_ship_recipient), ''), btrim(p_ship_line1), nullif(btrim(p_ship_line2), ''),
    btrim(p_ship_city), v_ship_state, v_ship_zip, 'US',
    'pending_payment', 'unpaid'
  ) returning id into v_order_id;

  for r in
    select (e->>'inventory_item_id')::uuid as inv_id, sum((e->>'quantity')::int)::int as qty
    from jsonb_array_elements(p_items) e
    group by 1
    order by 1
  loop
    declare
      v_inv public.inventory_items%rowtype;
      v_unit integer;
      v_line integer;
      v_reserved integer;
      v_sellable integer;
    begin
      if r.qty is null or r.qty <= 0 or r.qty > 99 then
        raise exception 'invalid quantity' using errcode = 'P0007';
      end if;

      select * into v_inv from public.inventory_items where id = r.inv_id for update;
      if not found then
        raise exception 'item no longer available' using errcode = 'P0002';
      end if;
      if v_inv.status = 'archived' then
        raise exception 'item no longer available' using errcode = 'P0002';
      end if;
      if v_inv.price_cents is null then
        raise exception 'item has no price: %', v_inv.card_name using errcode = 'P0003';
      end if;

      select coalesce(sum(res.quantity), 0)::int into v_reserved
      from public.inventory_reservations res
      where res.inventory_item_id = v_inv.id and res.status = 'active';

      v_sellable := greatest(0, v_inv.quantity - v_reserved);

      if v_sellable < r.qty then
        raise exception 'insufficient stock for % (sellable %, need %)',
          v_inv.card_name, v_sellable, r.qty using errcode = 'P0004';
      end if;

      v_unit := public.storefront_effective_price(v_inv.price_cents, v_inv.original_price_cents, v_inv.is_deal, v_inv.ownership);
      v_line := v_unit * r.qty;
      v_subtotal := v_subtotal + v_line;
      if v_inv.ownership = 'consigned' then
        v_consigned_subtotal := v_consigned_subtotal + v_line;
        v_has_consigned := true;
      end if;

      insert into public.order_items (
        order_id, inventory_item_id, scryfall_id, set_code, collector_number,
        card_name, set_name, condition, finish, variant_type, image_url,
        quantity, unit_price_cents, line_total_cents
      ) values (
        v_order_id, v_inv.id, v_inv.scryfall_id, v_inv.set_code, v_inv.collector_number,
        v_inv.card_name, v_inv.set_name, v_inv.condition, v_inv.finish, v_inv.variant_type, v_inv.image_url,
        r.qty, v_unit, v_line
      );

      update public.inventory_items set quantity = quantity - r.qty where id = v_inv.id;
    end;
  end loop;

  if v_subtotal = 0 then
    raise exception 'cart is empty' using errcode = 'P0001';
  end if;

  if v_pickup then
    -- Local pickup: nothing ships, so no method and no shipping charge.
    v_shipping := 0;
  elsif v_subtotal >= c_free_shipping_threshold then
    v_method := 'tracked';
    v_shipping := 0;
  elsif p_shipping_method = 'tracked' or v_has_consigned then
    v_method := 'tracked';
    v_shipping := c_tracked_cents;
  elsif p_shipping_method = 'pwe' then
    v_shipping := c_pwe_cents;
  end if;

  -- Store credit first, against the undiscounted total (cards + shipping):
  -- the member discount is for orders paid entirely by card, PayPal or Venmo.
  if p_uid is not null then
    v_credit_balance := public.store_credit_balance(p_uid);
    v_credit_used := least(
      greatest(coalesce(p_store_credit_requested_cents, 0), 0),
      greatest(v_credit_balance, 0), v_subtotal + v_shipping
    );
  end if;

  -- The member discount: signed in AND no store credit used. Off the cards
  -- that aren't consigned, rounded to the nearest cent (half up), after free
  -- shipping was decided on the full price.
  if p_uid is not null
     and v_credit_used = 0
     and not exists (select 1 from auth.users u where u.id = p_uid and u.is_anonymous) then
    v_discount := (((v_subtotal - v_consigned_subtotal)::bigint * c_member_discount_percent + 50) / 100)::integer;
  end if;

  v_total := v_subtotal - v_discount + v_shipping;
  v_amount_due := v_total - v_credit_used;

  if v_credit_used > 0 then
    insert into public.store_credit_transactions
      (user_id, amount_cents, type, reason, reference_type, reference_id)
    values (p_uid, -v_credit_used, 'order_spend', 'Checkout', 'order', v_order_id);
  end if;

  update public.orders set
    shipping_method = v_method,
    -- A pickup order has no destination at all (the insert above wrote 'US').
    ship_country = case when v_pickup then null else ship_country end,
    subtotal_cents = v_subtotal,
    discount_cents = v_discount,
    shipping_cents = v_shipping,
    store_credit_used_cents = v_credit_used,
    total_cents = v_total,
    amount_due_cents = v_amount_due,
    payment_provider = case when v_amount_due = 0 then 'store_credit'::payment_provider else null end,
    payment_status = (case when v_amount_due = 0 then 'paid' else 'unpaid' end)::payment_status,
    status = (case when v_amount_due = 0 then 'paid' else 'pending_payment' end)::order_status,
    paid_at = case when v_amount_due = 0 then now() else null end
  where id = v_order_id;

  return query select v_order_id, v_subtotal, v_shipping, v_total, v_credit_used, v_amount_due;
end;
$function$;

-- Unchanged: only the server (service role) may call this directly.
revoke all on function public.checkout_place_order_core(
  uuid, text, jsonb, public.shipping_method, integer, text, text, text, text, text, text, text
) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- checkout_create_order: checking out again replaces the customer's unpaid
-- checkout, but never their unpaid pickup order (it's waiting on an in-person
-- payment, not abandoned).

create or replace function public.checkout_create_order(
  p_shipping_method public.shipping_method,
  p_store_credit_requested_cents integer default 0,
  p_ship_recipient text default null,
  p_ship_line1 text default null,
  p_ship_line2 text default null,
  p_ship_city text default null,
  p_ship_state text default null,
  p_ship_postal_code text default null,
  p_ship_country text default 'US',
  p_guest_email text default null
)
returns table(
  order_id uuid,
  subtotal_cents integer,
  shipping_cents integer,
  total_cents integer,
  store_credit_used_cents integer,
  amount_due_cents integer
)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_cart_id uuid;
  v_items jsonb;
  v_prior uuid;
  v_result record;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  -- Vacation mode: no new online orders while the store is paused. Checked
  -- here (not only in the UI) so a stale tab or a direct API call can't
  -- slip an order through. Holds created before the pause can still be paid.
  if exists (select 1 from public.store_ordering_status() s where s.paused) then
    raise exception 'orders paused' using errcode = 'P0005';
  end if;
  select email into v_email from auth.users where id = v_uid;
  if v_email is null then
    v_email := nullif(trim(p_guest_email), '');
  end if;
  select id into v_cart_id from public.carts where user_id = v_uid;
  if v_cart_id is null then
    raise exception 'cart is empty' using errcode = 'P0001';
  end if;

  for v_prior in
    select o.id from public.orders o
    where o.user_id = v_uid and o.channel = 'online'
      and o.status = 'pending_payment' and o.payment_status = 'unpaid'
      and o.payment_reference is null
      and o.shipping_method is not null -- not a pickup order
  loop
    perform public.cancel_unpaid_order(v_prior, 'Replaced by a new checkout');
  end loop;

  select coalesce(
    jsonb_agg(jsonb_build_object('inventory_item_id', ci.inventory_item_id, 'quantity', ci.quantity)),
    '[]'::jsonb
  ) into v_items
  from public.cart_items ci
  where ci.cart_id = v_cart_id;

  select * into v_result from public.checkout_place_order_core(
    v_uid, v_email, v_items, p_shipping_method, p_store_credit_requested_cents,
    p_ship_recipient, p_ship_line1, p_ship_line2, p_ship_city, p_ship_state,
    p_ship_postal_code, p_ship_country
  );

  if v_result.amount_due_cents = 0 then
    delete from public.cart_items where cart_id = v_cart_id;
  end if;

  return query select v_result.order_id, v_result.subtotal_cents, v_result.shipping_cents,
    v_result.total_cents, v_result.store_credit_used_cents, v_result.amount_due_cents;
end;
$function$;

-- ---------------------------------------------------------------------------
-- checkout_create_pickup_order: the signed-in customer's cart as a pickup
-- order. Called as the customer (their JWT) by
-- api/checkout/create-payment-intent.ts.

create or replace function public.checkout_create_pickup_order(
  p_store_credit_requested_cents integer default 0
)
returns table(
  order_id uuid,
  subtotal_cents integer,
  shipping_cents integer,
  total_cents integer,
  store_credit_used_cents integer,
  amount_due_cents integer
)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_cart_id uuid;
  v_items jsonb;
  v_prior uuid;
  v_result record;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if exists (select 1 from public.store_ordering_status() s where s.paused) then
    raise exception 'orders paused' using errcode = 'P0005';
  end if;
  -- checkout_place_order_core checks both again; these fail before anything
  -- is cancelled below.
  if not coalesce((select st.local_pickup_enabled from public.store_settings st where st.id), false) then
    raise exception 'local pickup unavailable' using errcode = 'P0011';
  end if;
  select u.email into v_email from auth.users u where u.id = v_uid and not u.is_anonymous;
  if nullif(btrim(v_email), '') is null then
    raise exception 'local pickup needs an account' using errcode = 'P0011';
  end if;
  select c.id into v_cart_id from public.carts c where c.user_id = v_uid;
  if v_cart_id is null then
    raise exception 'cart is empty' using errcode = 'P0001';
  end if;

  -- Same as checkout_create_order: the customer's earlier unpaid checkout
  -- (for this same cart) gives its cards back first. Earlier pickup orders
  -- stay: their cards left the cart when they were placed.
  for v_prior in
    select o.id from public.orders o
    where o.user_id = v_uid and o.channel = 'online'
      and o.status = 'pending_payment' and o.payment_status = 'unpaid'
      and o.payment_reference is null
      and o.shipping_method is not null
  loop
    perform public.cancel_unpaid_order(v_prior, 'Replaced by a new checkout');
  end loop;

  select coalesce(
    jsonb_agg(jsonb_build_object('inventory_item_id', ci.inventory_item_id, 'quantity', ci.quantity)),
    '[]'::jsonb
  ) into v_items
  from public.cart_items ci
  where ci.cart_id = v_cart_id;

  select * into v_result from public.checkout_place_order_core(
    v_uid, v_email, v_items, null::public.shipping_method, p_store_credit_requested_cents,
    null::text, null::text, null::text, null::text, null::text, null::text, null::text
  );

  -- The order holds these cards until it's paid for or cancelled.
  delete from public.cart_items ci where ci.cart_id = v_cart_id;

  return query select v_result.order_id, v_result.subtotal_cents, v_result.shipping_cents,
    v_result.total_cents, v_result.store_credit_used_cents, v_result.amount_due_cents;
end;
$function$;

revoke all on function public.checkout_create_pickup_order(integer) from public, anon;
grant execute on function public.checkout_create_pickup_order(integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- checkout_pickup_option: for the checkout page.

create or replace function public.checkout_pickup_option()
returns table (enabled boolean, note text)
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce(st.local_pickup_enabled, false), coalesce(st.local_pickup_note, '')
  from (select 1) as one
  left join public.store_settings st on st.id;
$$;

revoke all on function public.checkout_pickup_option() from public;
grant execute on function public.checkout_pickup_option() to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- cart_item_availability: a customer's own unpaid checkout counts toward what
-- their cart may hold (they can go back and pay); their unpaid pickup order
-- doesn't (its cards already left the cart).

create or replace function public.cart_item_availability(p_ids uuid[])
returns table(id uuid, card_name text, set_code text, set_name text, condition public.card_condition, finish public.card_finish,
              image_url text, price_cents integer, quantity integer, variant_type text, sale_only boolean,
              original_price_cents integer)
language sql
stable
security definer
set search_path to 'public'
as $function$
  with ids as (
    select distinct x as id from unnest(p_ids) x
    where cardinality(p_ids) <= 500
  ),
  held as (
    select oi.inventory_item_id, sum(oi.quantity)::int as qty
    from public.orders o
    join public.order_items oi on oi.order_id = o.id
    join ids on ids.id = oi.inventory_item_id
    where auth.uid() is not null and o.user_id = auth.uid()
      and o.channel = 'online' and o.status = 'pending_payment'
      and o.payment_status in ('unpaid', 'processing')
      and o.shipping_method is not null
    group by oi.inventory_item_id
  ),
  res as (
    select r.inventory_item_id, sum(r.quantity)::int as reserved_qty
    from public.inventory_reservations r
    join ids on ids.id = r.inventory_item_id
    where r.status = 'active'
    group by r.inventory_item_id
  )
  select i.id, i.card_name, i.set_code, i.set_name, i.condition, i.finish, i.image_url,
         public.storefront_effective_price(i.price_cents, i.original_price_cents, i.is_deal, i.ownership),
         (greatest(i.quantity - coalesce(res.reserved_qty, 0), 0) + coalesce(held.qty, 0))::int,
         i.variant_type,
         i.ownership = 'consigned',
         case
           when public.storefront_effective_discount_percent(i.price_cents, i.original_price_cents, i.is_deal, i.ownership) is not null
             then public.storefront_effective_original_price(i.price_cents, i.original_price_cents, i.is_deal, i.ownership)
         end
  from public.inventory_items i
  join ids on ids.id = i.id
  left join res on res.inventory_item_id = i.id
  left join held on held.inventory_item_id = i.id
  where i.status = 'active'
    and greatest(i.quantity - coalesce(res.reserved_qty, 0), 0) + coalesce(held.qty, 0) > 0;
$function$;

revoke all on function public.cart_item_availability(uuid[]) from public;
grant execute on function public.cart_item_availability(uuid[]) to anon, authenticated, service_role;
