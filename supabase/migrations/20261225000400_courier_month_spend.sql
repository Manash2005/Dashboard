-- =============================================================================
-- What a courier that does not share its charges really cost in a month
-- =============================================================================
-- The founder reads the month's spend in the courier's panel and types it on the
-- courier's card. In that month it replaces the estimated price of every parcel;
-- parcels with a real charge of their own (booked through Velocity) keep it.
--
-- The spend belongs to the month, not to parcels: it can hold late charges for
-- earlier ones. A period that covers part of the month takes its share by days.
-- It counts for the Online channel, whose orders these couriers carry.
-- Only finished months: this month's parcels stay estimated until it ends.
-- =============================================================================

create table public.courier_month_spend (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  courier       text not null check (courier in ('shadowfax')),
  month         date not null check (extract(day from month) = 1),
  entered_minor bigint not null check (entered_minor >= 0),
  includes_gst  boolean not null,
  amount_minor  bigint not null generated always as
    (case when includes_gst then round(entered_minor / 1.18)::bigint else entered_minor end) stored,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (workspace_id, courier, month)
);
comment on table public.courier_month_spend is
  'Real courier spend typed per month; replaces that month''s shipping estimates. amount_minor is before 18% GST, as the MIS counts shipping.';
create trigger courier_month_spend_updated_at before update on public.courier_month_spend
  for each row execute function private.set_updated_at();
create trigger courier_month_spend_audit after insert or update or delete on public.courier_month_spend
  for each row execute function private.audit_row_change();
select private.apply_tenant_rls('courier_month_spend', 'logistics.read', 'sources.manage', '{}');
grant select on public.courier_month_spend to authenticated;
grant select, insert, update, delete on public.courier_month_spend to service_role;

-- Save one month's spend; no amount removes it, and the month goes back to estimates.
create or replace function public.courier_set_month_spend(
  p_source_id uuid, p_month date, p_amount_minor bigint, p_includes_gst boolean)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_ws    uuid;
  v_kind  text;
  v_month date := date_trunc('month', p_month)::date;
begin
  if (select auth.uid()) is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  select workspace_id, kind into v_ws, v_kind from public.sources where id = p_source_id and kind = 'shadowfax';
  if v_ws is null or not coalesce(private.has_permission(v_ws, 'sources.manage'), false) then
    raise exception 'only the founder can change this courier' using errcode = '42501';
  end if;
  if v_month is null or v_month < date '2015-01-01' or v_month >= date_trunc('month', now() at time zone 'Asia/Kolkata')::date then
    raise exception 'choose a month that has ended' using errcode = '22023';
  end if;
  if p_amount_minor is null then
    delete from public.courier_month_spend where workspace_id = v_ws and courier = v_kind and month = v_month;
    return;
  end if;
  if p_includes_gst is null or p_amount_minor < 0 or p_amount_minor > 10000000000 then
    raise exception 'enter the amount spent in the month' using errcode = '22023';
  end if;
  insert into public.courier_month_spend (workspace_id, courier, month, entered_minor, includes_gst)
  values (v_ws, v_kind, v_month, p_amount_minor, p_includes_gst)
  on conflict (workspace_id, courier, month)
    do update set entered_minor = excluded.entered_minor, includes_gst = excluded.includes_gst;
end;
$$;
revoke all on function public.courier_set_month_spend(uuid, date, bigint, boolean) from public, anon;
grant execute on function public.courier_set_month_spend(uuid, date, bigint, boolean) to authenticated;

-- What to add to a shipping total that already counts the estimates: the months' real spend, less
-- the estimates it replaces. p_by: a parcel's month is its order's ('placed', the MIS) or when it shipped.
create or replace function private.courier_spend_adjust(
  p_workspace_id uuid, p_from date, p_to date, p_channel text default null, p_by text default 'placed')
returns table (courier text, amount numeric, n bigint)
language sql stable security invoker
set search_path = ''
as $$
  select b.courier,
         sum(case when coalesce(p_channel, 'shopify') = 'shopify'
                  then round(b.amount_minor::numeric * (b.t - b.f + 1) / (b.last_day - b.month + 1)) else 0 end - coalesce(e.estimated, 0)),
         count(*) filter (where coalesce(p_channel, 'shopify') = 'shopify')
  from (
    select x.courier, x.month, x.amount_minor, x.last_day, greatest(x.month, p_from) as f, least(x.last_day, p_to) as t
    from (select m.*, (m.month + interval '1 month - 1 day')::date as last_day
          from public.courier_month_spend m where m.workspace_id = p_workspace_id) x
    where x.month <= p_to and x.last_day >= p_from
  ) b
  left join lateral (
    select sum(s.freight_estimate_minor) as estimated
    from public.shipments s
    left join public.orders o on o.workspace_id = s.workspace_id and o.id = s.order_id
    where s.workspace_id = p_workspace_id and s.courier = b.courier and s.freight_minor is null
      and ((case p_by when 'shipped' then s.shipped_at else o.placed_at end) at time zone 'Asia/Kolkata')::date between b.f and b.t
      and (p_channel is null or o.sales_channel = p_channel)
  ) e on true
  group by b.courier
$$;
revoke all on function private.courier_spend_adjust(uuid, date, date, text, text) from public, anon;
grant execute on function private.courier_spend_adjust(uuid, date, date, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------- the figures that use it
-- One expression changes in each, so they are edited in place; the migration stops if one is not as expected.
-- Migrations pushed from Windows can hold \r\n line ends, here and in the stored text: they are dropped first.
do $$
declare
  r     record;
  v_old text;
  v_new text;
begin
  for r in select * from (values
    ('private.mis(uuid,date,date,text)',
     E'  select\n    coalesce(sum(t.signed) filter (where t.in_view and t.line = ''sell_shipping''), 0)      as ship,',
     E'  select s.freight + coalesce(sum(a.amount), 0) as freight, s.billed + coalesce(sum(a.n), 0)::bigint as billed\n    into s\n'
     || E'  from private.courier_spend_adjust(p_workspace_id, p_from, p_to, p_channel) a;\n\n'),
    ('private.pnl(uuid,date,date,text)',
     E'  select coalesce(sum(t.signed) filter (where r.root_key in (''travel'',''food'',''misc'')), 0)',
     E'  v_shipping := v_shipping + coalesce((select sum(a.amount) from private.courier_spend_adjust(p_workspace_id, p_from, p_to, p_channel) a), 0);\n\n')
  ) v(fn, before, added) loop
    v_old := replace(pg_get_functiondef(r.fn::regprocedure), chr(13), '');
    if length(v_old) - length(replace(v_old, r.before, '')) <> length(r.before) then raise exception '% is not as expected', r.fn; end if;
    execute replace(v_old, r.before, r.added || r.before);
  end loop;

  for r in select * from (values
    ('courier_performance', '+ coalesce(s.rto_charge_minor, 0))
                  filter (where (s.shipped_at at time zone ''Asia/Kolkata'')::date between :from and :to)::numeric',
     '+ coalesce(s.rto_charge_minor, 0))
                  filter (where (s.shipped_at at time zone ''Asia/Kolkata'')::date between :from and :to)::numeric, 0)
                + coalesce((select a.amount from private.courier_spend_adjust(:workspace_id, :from, :to, null, ''shipped'') a where a.courier = s.courier), 0))'),
    ('shipping_cost_per_order', 'coalesce(sum(coalesce(s.freight_minor, s.freight_estimate_minor, 0) + coalesce(s.rto_charge_minor,0))::numeric',
     'coalesce((sum(coalesce(s.freight_minor, s.freight_estimate_minor, 0) + coalesce(s.rto_charge_minor,0))::numeric
              + coalesce((select sum(a.amount) from private.courier_spend_adjust(:workspace_id, :from, :to, null, ''shipped'') a), 0))'),
    ('shipping_estimated', 's.freight_estimate_minor is not null',
     's.freight_estimate_minor is not null
  and not exists (select 1 from courier_month_spend m where m.workspace_id = s.workspace_id and m.courier = s.courier
                  and m.month = date_trunc(''month'', o.placed_at at time zone ''Asia/Kolkata'')::date)')
  ) v(key, before, after) loop
    select replace(sql_template, chr(13), '') into strict v_old from public.metric_definitions where key = r.key and workspace_id is null and is_active;
    v_new := replace(v_old, replace(r.before, chr(13), ''), replace(r.after, chr(13), ''));
    if v_new = v_old then raise exception 'metric % is not as expected', r.key; end if;
    if r.key = 'courier_performance' then
      v_old := v_new;
      v_new := replace(v_old, 'coalesce(sum(coalesce(s.freight_minor', 'coalesce((coalesce(sum(coalesce(s.freight_minor');
      if v_new = v_old then raise exception 'metric % is not as expected', r.key; end if;
    end if;
    update public.metric_definitions set sql_template = v_new where key = r.key and workspace_id is null and is_active;
  end loop;

  v_old := replace(pg_get_functiondef('private.mis_couriers(uuid,date,date,text)'::regprocedure), chr(13), '');
  v_new := replace(v_old, 'coalesce(sh.rto_charge_minor, 0)), 0)::numeric',
    E'coalesce(sh.rto_charge_minor, 0)), 0)::numeric\n'
    || '         + coalesce((select a.amount from private.courier_spend_adjust(p_workspace_id, p_from, p_to, p_channel) a where a.courier = sh.courier), 0)');
  if v_new = v_old then raise exception 'mis_couriers is not as expected'; end if;
  execute v_new;
end $$;
