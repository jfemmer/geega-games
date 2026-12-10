-- Business management, simplified (owner feedback, Dec 2026):
--
--   1. Hourly rates per job. A work category can carry its own hourly rate;
--      without one, the default hourly rate (biz_settings / biz_rate_history)
--      applies. Every time entry still snapshots the rate it was recorded at;
--      changing a job's category re-prices that entry at the new job's rate.
--   2. Automatic tracking only while packing orders. Browsing the dashboard
--      no longer starts or switches anything. "Start packing" on an order
--      (api/admin/index.ts → pack_start) starts an automatic "Packing" timer;
--      marking the last order of that session ready to ship or cancelling it
--      (pack_done) stops it. If Orders goes quiet past inactivity_minutes, it
--      stops at the last activity there. Timers started by hand run until
--      they're stopped; the only guard is the long-session cap
--      (max_offline_hours), past which time is held for review.
--   3. Gas gets its own expense category ("fuel").
--
-- Replaces biz_finish_entry, biz_timer_view, biz_timer_op and
-- tg_biz_time_entry_rate from 20261210050000_business_management.sql.
-- Safe to run twice. Undo: supabase/rollbacks/20261210070000_business_jobs_packing_expenses.down.sql

/* ------------------------------------------------------------------ *
 * 1. Hourly rates per job
 * ------------------------------------------------------------------ */

alter table public.biz_categories
  add column if not exists rate_cents integer check (rate_cents is null or rate_cents between 0 and 100000);

comment on column public.biz_categories.rate_cents is
  'Hourly rate for this job. null = the default hourly rate (biz_settings.hourly_target_cents and its history).';

-- The rate for work in a job at a moment: the job's own rate, else the default then.
create or replace function public.biz_job_rate(p_category text, p_at timestamptz)
returns integer
language sql
stable
set search_path = public
as $$
  select coalesce(
    (select c.rate_cents from public.biz_categories c where c.key = p_category),
    public.biz_rate_at(p_at))
$$;

-- New entries take their job's rate; moving an entry to another job re-prices
-- it (unless the same update sets the rate explicitly).
create or replace function public.tg_biz_time_entry_rate()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if new.rate_cents is null then
      new.rate_cents := public.biz_job_rate(new.category_key, new.started_at);
    end if;
  elsif new.category_key is distinct from old.category_key and new.rate_cents is not distinct from old.rate_cents then
    new.rate_cents := public.biz_job_rate(new.category_key, new.started_at);
  end if;
  return new;
end;
$$;

drop trigger if exists biz_time_entries_rate on public.biz_time_entries;
create trigger biz_time_entries_rate before insert or update of category_key on public.biz_time_entries
  for each row execute function public.tg_biz_time_entry_rate();

/* ------------------------------------------------------------------ *
 * 2. Automatic tracking only while packing
 * ------------------------------------------------------------------ */

comment on column public.biz_settings.auto_track is
  'Start a timer automatically when the owner starts packing an order (and stop it when packing is done).';
comment on column public.biz_settings.inactivity_minutes is
  'An automatic packing timer stops at the last activity on Orders once Orders has been quiet this long.';
comment on column public.biz_settings.max_offline_hours is
  'A timer started by hand that runs longer than this stops there; the rest is held for review.';
comment on column public.biz_settings.page_categories is
  'Unused since automatic page tracking was removed (20261210070000). Kept so nothing is lost.';

-- The idle limit now only guards the packing timer, and time is always cut back
-- to the last activity, so a longer default costs nothing and avoids cutting
-- off real packing (pulling cards without touching the screen).
alter table public.biz_settings alter column inactivity_minutes set default 30;
update public.biz_settings set inactivity_minutes = 30 where inactivity_minutes = 5;

update public.biz_categories set label = 'Packing and shipping orders'
  where key = 'order_fulfillment' and label = 'Order fulfillment';

-- Page-tracked (automatic) entries still running end at their last activity,
-- as the old rules would have ended them — otherwise the new rules would take
-- them for a packing session. Packing entries (evidence.packing) are left alone,
-- so running this twice changes nothing.
do $$
declare
  r record;
begin
  for r in
    select e.id, e.user_id, greatest(coalesce(s.last_activity_at, e.started_at), e.started_at) as stop_at
    from public.biz_time_entries e
    left join public.biz_timer_state s on s.user_id = e.user_id
    where e.ended_at is null and e.source = 'auto' and not (e.evidence ? 'packing')
  loop
    perform public.biz_close_entry(r.id, least(r.stop_at, now()));
    update public.biz_timer_state set state = 'idle', entry_id = null where user_id = r.user_id;
  end loop;
end;
$$;

alter table public.biz_timer_state add column if not exists packing_activity_at timestamptz;

comment on column public.biz_timer_state.packing_activity_at is
  'Last activity on the Orders page (or a packing action). Keeps an automatic packing timer going.';

alter table public.biz_timer_state drop constraint if exists biz_timer_state_notice_check;
alter table public.biz_timer_state add constraint biz_timer_state_notice_check
  check (notice is null or notice in ('stale_timer', 'long_session', 'packing_idle'));

-- Ends the person's running stretch at p_at. Automatic (packing) time counts
-- up to the last activity on Orders when Orders has been quiet past the limit.
-- Time past the long-session cap is held for review.
create or replace function public.biz_finish_entry(p_user uuid, p_at timestamptz)
returns void
language plpgsql
set search_path = public
as $$
declare
  s public.biz_settings;
  st public.biz_timer_state;
  e public.biz_time_entries;
  v_last timestamptz;
  v_end timestamptz;
  v_max interval;
begin
  select * into e from public.biz_time_entries where user_id = p_user and ended_at is null;
  if e.id is null then return; end if;
  select * into s from public.biz_settings where id;
  select * into st from public.biz_timer_state where user_id = p_user;
  v_max := make_interval(hours => s.max_offline_hours);
  if e.source = 'auto' then
    v_last := greatest(coalesce(st.packing_activity_at, e.started_at), e.started_at);
    if p_at - v_last > make_interval(mins => s.inactivity_minutes) then
      perform public.biz_close_entry(e.id, v_last);
    else
      perform public.biz_close_entry(e.id, p_at);
    end if;
  elsif p_at - e.started_at > v_max then
    v_end := e.started_at + v_max;
    perform public.biz_close_entry(e.id, v_end);
    perform public.biz_add_pending(p_user, v_end, p_at, public.biz_entry_context(e), 'long_session', v_max);
  else
    perform public.biz_close_entry(e.id, p_at);
  end if;
end;
$$;

-- What the timer widget shows.
create or replace function public.biz_timer_view(p_user uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'state', coalesce(st.state, 'idle'),
    'entry', case when e.id is null then null else jsonb_build_object(
      'id', e.id, 'startedAt', e.started_at, 'categoryKey', e.category_key,
      'collectionId', e.collection_id, 'projectId', e.project_id, 'note', e.note,
      'source', e.source, 'rateCents', e.rate_cents,
      'packingOrders', case when jsonb_typeof(e.evidence->'packing') = 'array'
                            then jsonb_array_length(e.evidence->'packing') else 0 end) end,
    'pausedContext', case when coalesce(st.state, 'idle') = 'paused' then st.paused_context end,
    'pausedAt', case when coalesce(st.state, 'idle') = 'paused' then st.paused_at end,
    'lastActivityAt', st.last_activity_at,
    'packingActivityAt', st.packing_activity_at,
    'notice', st.notice,
    'serverNow', now(),
    'pendingCount', (select count(*) from public.biz_time_entries p where p.user_id = p_user and p.status = 'pending'),
    -- Confirmed seconds today (Chicago) and pay earned for them, running entry included.
    'todaySeconds', coalesce((
      select sum(extract(epoch from (least(coalesce(t.ended_at, now()), now()) - greatest(t.started_at, public.biz_local_day(now())))))
      from public.biz_time_entries t
      where t.user_id = p_user and t.status = 'confirmed'
        and coalesce(t.ended_at, now()) > public.biz_local_day(now())
    ), 0)::bigint,
    'todayTargetCents', coalesce((
      select round(sum(extract(epoch from (least(coalesce(t.ended_at, now()), now()) - greatest(t.started_at, public.biz_local_day(now())))) * t.rate_cents) / 3600)
      from public.biz_time_entries t
      where t.user_id = p_user and t.status = 'confirmed'
        and coalesce(t.ended_at, now()) > public.biz_local_day(now())
    ), 0)::bigint
  )
  from (select p_user as uid) u
  left join public.biz_timer_state st on st.user_id = u.uid
  left join public.biz_time_entries e on e.user_id = u.uid and e.ended_at is null
$$;

-- The timer state machine. One call = one action, applied atomically with the
-- person's timer row locked, so two devices can't race it.
--
--   state       read only (also settles a quiet packing timer / an over-long one)
--   start       {categoryKey, collectionId?, projectId?, note?}  (takes over a packing timer)
--   switch      same args: ends the running stretch, starts the next one
--   retag       same args: changes the running stretch in place (no split)
--   pause | resume | stop
--   keep        still working (kept for clients that send it)
--   heartbeat   {firstAt, lastAt, actions, page?}: dashboard activity, recorded as
--               evidence on the running entry; activity on 'orders' keeps a
--               packing timer going. Never starts or switches anything.
--   pack_start  {orderId}: the owner started packing an order (server side only).
--               Starts the automatic packing timer, or adds the order to the one
--               running. A timer started by hand is left alone; a paused one stays
--               paused underneath and comes back when packing ends.
--   pack_done   {orderId}: that order left packing (ready to ship / cancelled).
--               When no order of the session is left, the packing timer stops.
--
-- Every action may carry opId (applied once) and at (when it happened, for
-- actions queued offline; kept within the last 7 days and never in the future).
create or replace function public.biz_timer_op(p_user uuid, p_op text, p_args jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_args jsonb := coalesce(p_args, '{}'::jsonb);
  v_op_id uuid := nullif(v_args->>'opId', '')::uuid;
  v_prior jsonb;
  s public.biz_settings;
  st public.biz_timer_state;
  e public.biz_time_entries;
  v_idle interval;
  v_max interval;
  v_at timestamptz;
  v_end timestamptz;
  v_first timestamptz;
  v_last timestamptz;
  v_ctx jsonb;
  v_cat text;
  v_coll uuid;
  v_proj uuid;
  v_note text;
  v_order text;
  v_label text;
  v_left jsonb;
  v_result jsonb;
begin
  if p_user is null then
    raise exception 'A user is required.' using errcode = '22023';
  end if;
  if p_op not in ('state', 'start', 'switch', 'retag', 'pause', 'resume', 'stop', 'keep', 'heartbeat', 'pack_start', 'pack_done') then
    raise exception 'Unknown timer action.' using errcode = '22023';
  end if;

  if v_op_id is not null then
    select o.result into v_prior from public.biz_timer_ops o where o.op_id = v_op_id and o.user_id = p_user;
    if found then return v_prior; end if;
  end if;

  select * into s from public.biz_settings where id;
  v_idle := make_interval(mins => s.inactivity_minutes);
  v_max := make_interval(hours => s.max_offline_hours);

  insert into public.biz_timer_state (user_id) values (p_user) on conflict (user_id) do nothing;
  select * into st from public.biz_timer_state where user_id = p_user for update;

  v_at := coalesce(nullif(v_args->>'at', '')::timestamptz, v_now);
  if v_at < v_now - interval '7 days' then
    raise exception 'That timer action is more than 7 days old.' using errcode = '22023';
  end if;
  v_at := least(v_at, v_now);

  -- Context for start / switch / retag.
  if p_op in ('start', 'switch', 'retag') then
    v_cat := nullif(v_args->>'categoryKey', '');
    if v_cat is null or not exists (select 1 from public.biz_categories c where c.key = v_cat and c.active) then
      raise exception 'Choose a work category.' using errcode = '22023';
    end if;
    v_coll := nullif(v_args->>'collectionId', '')::uuid;
    v_proj := nullif(v_args->>'projectId', '')::uuid;
    v_note := left(nullif(btrim(coalesce(v_args->>'note', '')), ''), 500);
  end if;

  if p_op in ('pack_start', 'pack_done') then
    v_order := (nullif(v_args->>'orderId', '')::uuid)::text;
    if v_order is null then
      raise exception 'An order is required.' using errcode = '22023';
    end if;
    v_label := '#' || upper(left(v_order, 8));
    -- A packing action is itself activity on Orders.
    update public.biz_timer_state
      set packing_activity_at = greatest(coalesce(packing_activity_at, v_at), v_at)
      where user_id = p_user returning * into st;
  elsif p_op = 'heartbeat' and v_args->>'page' = 'orders' then
    v_last := least(coalesce(nullif(v_args->>'lastAt', '')::timestamptz, v_at), v_now);
    update public.biz_timer_state
      set packing_activity_at = greatest(coalesce(packing_activity_at, v_last), v_last)
      where user_id = p_user returning * into st;
  end if;

  select * into e from public.biz_time_entries where user_id = p_user and ended_at is null;

  -- 1. Settle: a packing timer whose Orders page went quiet ends at the last
  --    activity there; a timer past the long-session cap stops at the cap.
  if e.id is not null then
    if e.source = 'auto' then
      v_last := greatest(coalesce(st.packing_activity_at, e.started_at), e.started_at);
      if v_now - v_last > v_idle then
        perform public.biz_close_entry(e.id, v_last);
        update public.biz_timer_state
          set state = case when paused_context is not null then 'paused' else 'idle' end,
              entry_id = null, notice = 'packing_idle'
          where user_id = p_user returning * into st;
        e := null;
      end if;
    elsif v_now - e.started_at > v_max then
      v_end := e.started_at + v_max;
      perform public.biz_close_entry(e.id, v_end);
      perform public.biz_add_pending(p_user, v_end, v_now, public.biz_entry_context(e), 'long_session', v_max);
      update public.biz_timer_state set state = 'idle', entry_id = null, paused_context = null, paused_at = null, notice = 'long_session'
        where user_id = p_user returning * into st;
      e := null;
    end if;
  end if;
  if e.id is not null and v_at <= e.started_at then
    v_at := e.started_at;
  end if;

  -- 2. The action.
  if p_op = 'state' then
    null;

  elsif p_op = 'heartbeat' then
    v_first := least(coalesce(nullif(v_args->>'firstAt', '')::timestamptz, v_at), v_now);
    v_last := least(greatest(coalesce(nullif(v_args->>'lastAt', '')::timestamptz, v_first), v_first), v_now);
    if v_last >= v_now - interval '7 days' then
      if e.id is not null then
        update public.biz_time_entries
          set evidence = jsonb_set(
                jsonb_set(evidence, '{actions}', to_jsonb(coalesce((evidence->>'actions')::int, 0) + greatest(coalesce((v_args->>'actions')::int, 0), 0))),
                '{pages}',
                coalesce(evidence->'pages', '{}'::jsonb) || case when nullif(v_args->>'page', '') is null then '{}'::jsonb
                  else jsonb_build_object(left(v_args->>'page', 40), coalesce((evidence->'pages'->>left(v_args->>'page', 40))::int, 0) + greatest(coalesce((v_args->>'actions')::int, 0), 0)) end)
          where id = e.id;
      end if;
      update public.biz_timer_state
        set last_activity_at = greatest(coalesce(last_activity_at, v_last), v_last), last_heartbeat_at = v_now
        where user_id = p_user;
    end if;

  elsif p_op = 'start' then
    if e.id is not null and e.source <> 'auto' then
      raise exception 'A timer is already running. Switch or stop it first.' using errcode = 'P0001', hint = 'already_running';
    end if;
    if e.id is not null then
      perform public.biz_close_entry(e.id, v_at);
    end if;
    e := public.biz_open_entry(p_user, v_at, v_cat, v_coll, v_proj, v_note, 'timer', v_op_id);
    update public.biz_timer_state
      set state = 'running', entry_id = e.id, paused_context = null, paused_at = null,
          idle_since = null, idle_context = null, notice = null,
          last_activity_at = greatest(coalesce(last_activity_at, v_at), v_at)
      where user_id = p_user;

  elsif p_op in ('switch', 'retag') then
    if e.id is null then
      raise exception 'No timer is running.' using errcode = 'P0001', hint = 'not_running';
    end if;
    if p_op = 'retag' then
      update public.biz_time_entries
        set category_key = v_cat, collection_id = v_coll, project_id = v_proj, note = v_note,
            source = case when source = 'auto' then 'timer' else source end
        where id = e.id;
    else
      perform public.biz_finish_entry(p_user, v_at);
      e := public.biz_open_entry(p_user, v_at, v_cat, v_coll, v_proj, v_note, 'timer', v_op_id);
      update public.biz_timer_state set state = 'running', entry_id = e.id, paused_context = null, paused_at = null, notice = null
        where user_id = p_user;
    end if;
    update public.biz_timer_state set last_activity_at = greatest(coalesce(last_activity_at, v_at), v_at)
      where user_id = p_user;

  elsif p_op in ('pause', 'stop') then
    if e.id is not null then
      v_ctx := public.biz_entry_context(e);
      perform public.biz_finish_entry(p_user, v_at);
      if p_op = 'pause' then
        update public.biz_timer_state set state = 'paused', entry_id = null, paused_context = v_ctx, paused_at = v_at, notice = null
          where user_id = p_user;
      else
        update public.biz_timer_state set state = 'idle', entry_id = null, paused_context = null, paused_at = null, notice = null
          where user_id = p_user;
      end if;
    elsif st.state = 'paused' and p_op = 'stop' then
      update public.biz_timer_state set state = 'idle', paused_context = null, paused_at = null, notice = null
        where user_id = p_user;
    end if;

  elsif p_op = 'resume' then
    if e.id is not null then
      null; -- already running
    elsif st.state = 'paused' and st.paused_context is not null then
      e := public.biz_open_entry(p_user, greatest(v_at, coalesce(st.paused_at, v_at)), st.paused_context->>'category_key',
                                 nullif(st.paused_context->>'collection_id', '')::uuid, nullif(st.paused_context->>'project_id', '')::uuid,
                                 nullif(st.paused_context->>'note', ''), 'timer', v_op_id);
      update public.biz_timer_state
        set state = 'running', entry_id = e.id, paused_context = null, paused_at = null, notice = null,
            last_activity_at = greatest(coalesce(last_activity_at, v_at), v_at)
        where user_id = p_user;
    else
      raise exception 'Nothing is paused.' using errcode = 'P0001', hint = 'not_paused';
    end if;

  elsif p_op = 'keep' then
    update public.biz_timer_state
      set last_activity_at = v_at, notice = null,
          packing_activity_at = case when e.source = 'auto' then v_at else packing_activity_at end
      where user_id = p_user;

  elsif p_op = 'pack_start' then
    if s.auto_track and (e.id is null or e.source = 'auto')
       and exists (select 1 from public.biz_categories c where c.key = 'order_fulfillment' and c.active) then
      if e.id is null then
        e := public.biz_open_entry(p_user, v_at, 'order_fulfillment', null, null, 'Packing ' || v_label, 'auto', v_op_id);
        update public.biz_time_entries set evidence = jsonb_build_object('packing', jsonb_build_array(v_order))
          where id = e.id;
        -- A paused timer stays paused underneath (paused_context is kept).
        update public.biz_timer_state set state = 'running', entry_id = e.id, notice = null
          where user_id = p_user;
      elsif not (coalesce(e.evidence->'packing', '[]'::jsonb) ? v_order) then
        update public.biz_time_entries
          set evidence = jsonb_set(evidence, '{packing}', coalesce(evidence->'packing', '[]'::jsonb) || to_jsonb(v_order)),
              note = case when position(v_label in coalesce(note, '')) > 0 then note
                          when note is null then 'Packing ' || v_label
                          else left(note || ', ' || v_label, 500) end
          where id = e.id;
      end if;
    end if;

  elsif p_op = 'pack_done' then
    if e.id is not null and e.source = 'auto' and coalesce(e.evidence->'packing', '[]'::jsonb) ? v_order then
      select coalesce(jsonb_agg(x), '[]'::jsonb) into v_left
        from jsonb_array_elements_text(e.evidence->'packing') x where x <> v_order;
      if jsonb_array_length(v_left) = 0 then
        perform public.biz_finish_entry(p_user, v_at);
        update public.biz_timer_state
          set state = case when paused_context is not null then 'paused' else 'idle' end, entry_id = null, notice = null
          where user_id = p_user;
      else
        update public.biz_time_entries set evidence = jsonb_set(evidence, '{packing}', v_left) where id = e.id;
      end if;
    end if;
  end if;

  v_result := public.biz_timer_view(p_user);
  if v_op_id is not null and p_op not in ('state', 'heartbeat') then
    insert into public.biz_timer_ops (op_id, user_id, op, result) values (v_op_id, p_user, p_op, v_result)
    on conflict (op_id) do nothing;
  end if;
  return v_result;
end;
$$;

/* ------------------------------------------------------------------ *
 * 3. Gas gets its own expense category
 * ------------------------------------------------------------------ */

alter table public.biz_transactions drop constraint if exists biz_transactions_expense_category_check;
alter table public.biz_transactions add constraint biz_transactions_expense_category_check
  check (expense_category is null or expense_category in (
    'supplies', 'shipping_supplies', 'postage', 'software', 'advertising', 'travel', 'fuel', 'equipment',
    'fees', 'printing_materials', 'event_fees', 'professional_services', 'other'
  ));

/* ------------------------------------------------------------------ *
 * Access: same as everything else in Business (service role only)
 * ------------------------------------------------------------------ */

revoke all on function public.biz_job_rate(text, timestamptz) from public, anon, authenticated;
grant execute on function public.biz_job_rate(text, timestamptz) to service_role;
