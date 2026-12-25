-- =============================================================================
-- Shadowfax shares neither COD payout dates nor shipping charges, so Founder OS
-- estimates both and says so. A real figure always wins over an estimate.
--
-- 1. COD payouts. Shadowfax pays COD within 2 business days of delivery. From that
--    day a delivered COD parcel counts as paid, and the Dashboard asks whether the
--    money came (cod_payout_checks). "Yes" saves the date; "Not yet" puts the parcel
--    back in COD awaiting for 2 days, then it counts as paid and is asked about again
--    (cod_payout_answer). Worked out from dates in the database: no job has to run.
-- 2. Shipping. The sync worker asks Shadowfax's rate calculator for the price from the
--    founder's pickup pincode to each order's pincode, and keeps it apart from real
--    charges in freight_estimate_minor. The MIS uses it only while there is no charge.
-- 3. Courier wallet recharge: a new Money movement option, outside the MIS, because
--    the charges it pays for already count per parcel.
--
-- Parcels Velocity books with Shadowfax have real charges and payout dates from
-- Velocity (freight_minor is set), so they are never estimated.
-- =============================================================================

alter table public.shipments
  add column freight_estimate_minor bigint check (freight_estimate_minor >= 0),
  add column cod_due_on date;
comment on column public.shipments.freight_estimate_minor is 'Courier''s quoted price; counts only while freight_minor is null.';
comment on column public.shipments.cod_due_on is 'Set when the founder says a COD payout has not come: counts as paid from this day.';

-- ---------------------------------------------------------------- 1. COD payouts
create or replace function private.add_business_days(p_day date, p_days int)
returns date
language sql immutable
set search_path = ''
as $$
  select d::date from generate_series(p_day + 1, p_day + p_days * 2 + 5, interval '1 day') d
  where extract(isodow from d) < 6
  order by d offset p_days - 1 limit 1;
$$;

-- The day a delivered COD parcel's payout counts as received: the real date, else the expected one.
create or replace function private.cod_paid_on(
  p_courier text, p_delivered_at timestamptz, p_remitted_at timestamptz, p_freight_minor bigint, p_due_on date)
returns date
language sql stable
set search_path = ''
as $$
  select case
    when p_remitted_at is not null then (p_remitted_at at time zone 'Asia/Kolkata')::date
    when p_courier = 'shadowfax' and p_freight_minor is null and p_delivered_at is not null
      then coalesce(p_due_on, private.add_business_days((p_delivered_at at time zone 'Asia/Kolkata')::date, 2))
  end;
$$;
revoke all on function private.add_business_days(date, int) from public, anon;
revoke all on function private.cod_paid_on(text, timestamptz, timestamptz, bigint, date) from public, anon;
grant execute on function private.add_business_days(date, int) to authenticated, service_role;
grant execute on function private.cod_paid_on(text, timestamptz, timestamptz, bigint, date) to authenticated, service_role;

-- Payouts counted as received that nobody has confirmed, by the day they were expected.
create or replace function public.cod_payout_checks(p_workspace_id uuid)
returns table (courier text, due_on date, parcels bigint, amount_minor bigint, asked_before boolean, shipment_ids uuid[])
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  perform private.require_permissions(p_workspace_id, array['logistics.read']);
  return query
  select x.courier, x.paid_on, count(*), sum(x.cod_amount_minor)::bigint, bool_or(x.cod_due_on is not null), array_agg(x.id order by x.id)
  from (
    select s.id, s.courier, s.cod_amount_minor, s.cod_due_on,
           private.cod_paid_on(s.courier, s.delivered_at, s.cod_remitted_at, s.freight_minor, s.cod_due_on) as paid_on
    from public.shipments s
    where s.workspace_id = p_workspace_id and s.status = 'delivered' and s.cod_amount_minor > 0 and s.cod_remitted_at is null
  ) x
  where x.paid_on <= (now() at time zone 'Asia/Kolkata')::date
  group by x.courier, x.paid_on
  order by x.paid_on desc, x.courier;
end;
$$;
revoke all on function public.cod_payout_checks(uuid) from public, anon;
grant execute on function public.cod_payout_checks(uuid) to authenticated;

create or replace function public.cod_payout_answer(p_workspace_id uuid, p_shipment_ids uuid[], p_received boolean)
returns int
language plpgsql security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_old   jsonb;
begin
  if (select auth.uid()) is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  if not coalesce(private.has_permission(p_workspace_id, 'logistics.write'), false) then
    raise exception 'you are not allowed to change courier payments' using errcode = '42501';
  end if;
  if p_received is null or coalesce(cardinality(p_shipment_ids), 0) not between 1 and 5000 then
    raise exception 'choose the payouts to answer for' using errcode = '22023';
  end if;

  -- only parcels still being asked about: a second click, or a report uploaded meanwhile, changes nothing
  with asked as (
    select s.id, s.cod_due_on, private.cod_paid_on(s.courier, s.delivered_at, null, s.freight_minor, s.cod_due_on) as paid_on
    from public.shipments s
    where s.workspace_id = p_workspace_id and s.id = any (p_shipment_ids)
      and s.status = 'delivered' and s.cod_amount_minor > 0 and s.cod_remitted_at is null
    for update
  ), saved as (
    update public.shipments s
    set cod_remitted_at = case when p_received then (a.paid_on + time '12:00') at time zone 'Asia/Kolkata' end,
        cod_due_on      = case when p_received then s.cod_due_on else v_today + 2 end
    from asked a
    where s.id = a.id and a.paid_on <= v_today
    returning s.id, a.cod_due_on
  )
  select jsonb_agg(jsonb_build_object('id', id, 'cod_due_on', cod_due_on)) into v_old from saved;
  if v_old is null then
    return 0;
  end if;
  insert into public.audit_log (workspace_id, actor_id, actor_kind, action, entity_type, before, after)
  values (p_workspace_id, (select auth.uid()), 'user', 'cod_payout_answer', 'shipments',
          jsonb_build_object('shipments', v_old), jsonb_build_object('received', p_received));
  return jsonb_array_length(v_old);
end;
$$;
revoke all on function public.cod_payout_answer(uuid, uuid[], boolean) from public, anon;
grant execute on function public.cod_payout_answer(uuid, uuid[], boolean) to authenticated;

-- ---------------------------------------------------------------- 2. shipping estimates
-- Pickup pincode and usual parcel weight for the quotes; a change asks for new quotes at the next sync.
create or replace function public.courier_set_estimates(p_source_id uuid, p_pickup_pincode text, p_weight_kg numeric)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare v_ws uuid;
begin
  if (select auth.uid()) is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  select workspace_id into v_ws from public.sources where id = p_source_id and kind = 'shadowfax' for update;
  if v_ws is null or not coalesce(private.has_permission(v_ws, 'sources.manage'), false) then
    raise exception 'only the founder can change this courier' using errcode = '42501';
  end if;
  if coalesce(p_pickup_pincode, '') !~ '^[1-9][0-9]{5}$' then
    raise exception 'enter a 6-digit pickup pincode' using errcode = '22023';
  end if;
  if p_weight_kg is null or p_weight_kg <= 0 or p_weight_kg > 50 then
    raise exception 'enter a parcel weight between 0 and 50 kg' using errcode = '22023';
  end if;
  update public.sources
  set config = config || jsonb_build_object('pickup_pincode', p_pickup_pincode, 'parcel_weight_kg', p_weight_kg,
                                            'sync_requested_at', now())
  where id = p_source_id;
  update public.shipments set freight_estimate_minor = null
  where workspace_id = v_ws and courier = 'shadowfax' and freight_estimate_minor is not null;
end;
$$;
revoke all on function public.courier_set_estimates(uuid, text, numeric) from public, anon;
grant execute on function public.courier_set_estimates(uuid, text, numeric) to authenticated;

-- The worker's side: the pincodes that still need a quote, and saving the quotes.
create or replace function public.connector_estimates_due(p_source_id uuid)
returns table (pincode text, parcels bigint)
language sql stable security invoker
set search_path = ''
as $$
  select e.ship_pincode, count(*)
  from public.sources src
  join public.shipments s on s.workspace_id = src.workspace_id and s.courier = src.kind
  join public.order_extras e on e.workspace_id = s.workspace_id and e.order_id = s.order_id
  where src.id = p_source_id and s.freight_minor is null and s.freight_estimate_minor is null
    and s.status not in ('created', 'cancelled') and e.ship_pincode ~ '^[1-9][0-9]{5}$'
  group by 1
  order by 2 desc, 1
  limit 100
$$;

create or replace function public.connector_save_estimates(p_source_id uuid, p_quotes jsonb)
returns int
language plpgsql security invoker
set search_path = ''
as $$
declare v_n int;
begin
  update public.shipments s
  set freight_estimate_minor = (q ->> 'amount_minor')::bigint
  from jsonb_array_elements(p_quotes) q, public.sources src, public.order_extras e
  where src.id = p_source_id and s.workspace_id = src.workspace_id and s.courier = src.kind
    and e.workspace_id = s.workspace_id and e.order_id = s.order_id and e.ship_pincode = q ->> 'pincode'
    and s.freight_minor is null and s.freight_estimate_minor is null and s.status not in ('created', 'cancelled');
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.connector_estimates_due(uuid) from public, anon, authenticated;
revoke all on function public.connector_save_estimates(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.connector_estimates_due(uuid) to service_role;
grant execute on function public.connector_save_estimates(uuid, jsonb) to service_role;

-- ---------------------------------------------------------------- the figures that use them
-- The same definitions as before with one expression changed, so they are edited in place
-- rather than copied; the migration stops if one of them is not as expected.
do $$
declare
  f     text;
  v_old text;
  v_new text;
  k     text;
begin
  foreach f in array array['private.mis(uuid,date,date,text)', 'private.mis_couriers(uuid,date,date,text)', 'private.pnl(uuid,date,date,text)'] loop
    v_old := pg_get_functiondef(f::regprocedure);
    v_new := regexp_replace(v_old, 'coalesce\((sh?)\.freight_minor, 0\)', 'coalesce(\1.freight_minor, \1.freight_estimate_minor, 0)', 'g');
    v_new := replace(v_new, 'where sh.freight_minor is not null or', 'where coalesce(sh.freight_minor, sh.freight_estimate_minor) is not null or');
    if v_new = v_old then raise exception '% is not as expected', f; end if;
    execute v_new;
  end loop;

  -- a page asks up to the end of the month: a payout expected later than today has not come yet
  foreach k in array array['cod_pending', 'courier_performance', 'shipping_cost_per_order', 'money_out'] loop
    select sql_template into strict v_old from public.metric_definitions where key = k and workspace_id is null and is_active;
    v_new := regexp_replace(v_old, 'coalesce\(s\.freight_minor, ?0\)', 'coalesce(s.freight_minor, s.freight_estimate_minor, 0)', 'g');
    v_new := regexp_replace(v_new, '\(s\.cod_remitted_at is null or [^>]*> :to\)',
      '(private.cod_paid_on(s.courier, s.delivered_at, s.cod_remitted_at, s.freight_minor, s.cod_due_on) <= least(:to, (now() at time zone ''Asia/Kolkata'')::date)) is not true');
    v_new := replace(v_new, '''mm_capital_in'')', '''mm_capital_in'',''mm_courier_wallet'')');
    if v_new = v_old then raise exception 'metric % is not as expected', k; end if;
    update public.metric_definitions set sql_template = v_new where key = k and workspace_id is null and is_active;
  end loop;
end $$;

insert into public.metric_definitions (key, name, description, unit, dimensions, required_permission, version, sql_template) values
('shipping_estimated', 'Estimated shipping',
 'The part of the MIS shipping line that is a courier''s quoted price, not a charge: shipments of the period''s orders without a real charge.',
 'money', '{channel}', 'finance.read', 1,
 $q$select coalesce(sum(s.freight_estimate_minor), 0) as value, count(*) as n
from shipments s join private.mis_period_orders(:workspace_id, :from, :to, :channel) o on o.id = s.order_id
where s.workspace_id = :workspace_id and s.freight_minor is null and s.freight_estimate_minor is not null$q$);

-- A remittance report confirms payouts: "awaiting" in its answer now matches the Dashboard.
do $$
declare
  v_old text := pg_get_functiondef('public.courier_remittance_import(uuid,text,jsonb,text,boolean)'::regprocedure);
  v_new text;
begin
  v_new := replace(v_old, 'and status = ''delivered'' and cod_remitted_at is null;',
    'and status = ''delivered''
    and (private.cod_paid_on(courier, delivered_at, cod_remitted_at, freight_minor, cod_due_on) <= v_today) is not true;');
  v_new := replace(v_new, 's.cod_amount_minor, s.cod_remitted_at, r.awb,',
    's.cod_amount_minor, s.cod_remitted_at, r.awb,
           (private.cod_paid_on(s.courier, s.delivered_at, s.cod_remitted_at, s.freight_minor, s.cod_due_on) <= v_today) is not true as awaiting,');
  v_new := replace(v_new, 'filter (where cod_remitted_at is null and status = ''delivered'' and courier = p_courier)',
    'filter (where awaiting and status = ''delivered'' and courier = p_courier)');
  if (length(v_new) - length(replace(v_new, 'is not true', ''))) <> 2 * length('is not true')
     or position('filter (where awaiting and' in v_new) = 0 then raise exception 'courier_remittance_import is not as expected'; end if;
  execute v_new;
end $$;

-- ---------------------------------------------------------------- 3. courier wallet recharges
create or replace function private.seed_courier_wallet(p_workspace_id uuid)
returns void
language sql security definer
set search_path = ''
as $$
  insert into public.categories (workspace_id, parent_id, name, kind, system_key, sort_order)
  select p_workspace_id, p.id, 'Courier wallet recharge', 'other', 'mm_courier_wallet', 1545
  from public.categories p where p.workspace_id = p_workspace_id and p.system_key = 'g_money'
  on conflict do nothing;
$$;
revoke all on function private.seed_courier_wallet(uuid) from public, anon, authenticated;
select private.seed_courier_wallet(w.id) from public.workspaces w;

create or replace function private.workspace_mis_structure()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform private.seed_mis_structure(new.id);
  perform private.seed_courier_wallet(new.id);
  return new;
end;
$$;

do $$
declare
  v_old text := pg_get_functiondef('private.mis_line(text)'::regprocedure);
  v_new text := replace(v_old, 'when p_option_key =  ''mm_drawings''',
                        'when p_option_key =  ''mm_courier_wallet'' then ''mm_courier_wallet''
    when p_option_key =  ''mm_drawings''');
begin
  if v_new = v_old then raise exception 'mis_line is not as expected'; end if;
  execute v_new;
end $$;
