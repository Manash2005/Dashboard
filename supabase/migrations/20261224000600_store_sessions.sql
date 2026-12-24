-- 20261224000600 Store visits and conversion rate (Shopify analytics, needs read_reports).
--
--   1. order_extras gains order_source: where Shopify says the order came from (its
--      sourceName: "web", a checkout app's id such as Razorpay Magic Checkout, or
--      "shopify_draft_order", "quick_sale", "pos"). Draft orders, quick sales and POS are
--      not storefront orders and do not count toward conversion.
--   2. connector_ingest_extras is replaced so it saves it; a payload without "order_source"
--      keeps what is stored.
--   3. store_sessions: per Shopify source and day (the store's own day, IST), the online
--      store's sessions, sessions that added to cart, reached checkout and completed checkout,
--      as Shopify analytics reports them. Counts only. Written only by the sync worker
--      (connector_ingest_sessions); a day read again is updated, since Shopify revises
--      recent days.
--   4. Metrics:
--        mis_conversion        the period: sessions, the three steps, storefront orders
--                              and orders per session (sum / sum, never an average of days)
--        mis_conversion_daily  the same per day
--      Orders count only on days that have session data, from the same Shopify source.
--      Shopify's own "completed checkout" misses orders placed through a checkout app, so
--      orders per session is the headline.
--
-- Additive: one new nullable column, one new table; no existing row changes. Orders get
-- their source when they are synced again.

-- ---------------------------------------------------------------- 1. order source
alter table public.order_extras
  add column order_source text check (order_source is null or length(order_source) between 1 and 100);
comment on column public.order_extras.order_source is
  'Shopify sourceName of the order: web, a checkout app id, shopify_draft_order, quick_sale, pos.';

-- ---------------------------------------------------------------- 2. saving it
-- p_orders as in 20261224000400, each order optionally with "order_source": "web".
create or replace function public.connector_ingest_extras(p_run_id uuid, p_orders jsonb)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_ws   uuid;
  v_src  uuid;
  x      jsonb;
  t      jsonb;
  f      jsonb;
  v_ord  uuid;
  v_new  boolean;
  v_cnt  int;
  v_keys text[];
  v_n    jsonb := '{}'::jsonb;
  bump   text;
  v_codes text[];
  v_has_region boolean;
  v_has_source boolean;
begin
  select r.workspace_id, r.source_id into v_ws, v_src
  from public.sync_runs r where r.id = p_run_id and r.status = 'running';
  if not found then
    raise exception 'sync run % is not running', p_run_id using errcode = '55000';
  end if;
  if jsonb_typeof(p_orders) is distinct from 'array' then
    raise exception 'extras must be a json array' using errcode = '22023';
  end if;
  for x in select * from jsonb_array_elements(p_orders) loop
    select o.id into v_ord from public.orders o
    where o.workspace_id = v_ws and o.source_id is not distinct from v_src and o.external_id = x ->> 'order_external_id';
    if not found then
      v_n := v_n || jsonb_build_object('extras_skipped_no_order', coalesce((v_n ->> 'extras_skipped_no_order')::int, 0) + 1);
      continue;
    end if;

    select coalesce(array_agg(c order by ord), '{}') into v_codes
    from jsonb_array_elements_text(coalesce(x -> 'discount_codes', '[]')) with ordinality as e(c, ord);
    -- region only when the payload carries it: a sync without the region query keeps what is stored
    v_has_region := x ? 'region';
    v_has_source := x ? 'order_source';
    insert into public.order_extras as oe (workspace_id, order_id, discount_codes, ad_source, ad_medium, ad_campaign,
                                           ship_country, ship_state, ship_pincode, order_source)
    values (v_ws, v_ord, v_codes, nullif(x ->> 'ad_source', ''), nullif(x ->> 'ad_medium', ''), nullif(x ->> 'ad_campaign', ''),
            nullif(x #>> '{region,country}', ''), nullif(x #>> '{region,state}', ''), nullif(x #>> '{region,pincode}', ''),
            nullif(left(x ->> 'order_source', 100), ''))
    on conflict (workspace_id, order_id) do update set
      discount_codes = excluded.discount_codes, ad_source = excluded.ad_source,
      ad_medium = excluded.ad_medium, ad_campaign = excluded.ad_campaign,
      ship_country = case when v_has_region then excluded.ship_country else oe.ship_country end,
      ship_state   = case when v_has_region then excluded.ship_state   else oe.ship_state end,
      ship_pincode = case when v_has_region then excluded.ship_pincode else oe.ship_pincode end,
      order_source = case when v_has_source then excluded.order_source else oe.order_source end
    where (oe.discount_codes, oe.ad_source, oe.ad_medium, oe.ad_campaign)
          is distinct from (excluded.discount_codes, excluded.ad_source, excluded.ad_medium, excluded.ad_campaign)
       or (v_has_region and (oe.ship_country, oe.ship_state, oe.ship_pincode)
          is distinct from (excluded.ship_country, excluded.ship_state, excluded.ship_pincode))
       or (v_has_source and oe.order_source is distinct from excluded.order_source)
    returning (xmax = 0) into v_new;
    bump := case when v_new is null then 'extras_unchanged' when v_new then 'extras_new' else 'extras_updated' end;
    v_n := v_n || jsonb_build_object(bump, coalesce((v_n ->> bump)::int, 0) + 1);
    v_new := null;

    -- GST by type and rate
    v_keys := '{}';
    for t in select * from jsonb_array_elements(coalesce(x -> 'taxes', '[]')) loop
      v_keys := v_keys || ((t ->> 'tax_type') || '|' || ((t ->> 'rate')::numeric(7,5))::text);
      insert into public.order_taxes as ot (workspace_id, order_id, tax_type, rate, amount_minor)
      values (v_ws, v_ord, t ->> 'tax_type', (t ->> 'rate')::numeric(7,5), (t ->> 'amount_minor')::bigint)
      on conflict (workspace_id, order_id, tax_type, rate) do update set amount_minor = excluded.amount_minor
      where ot.amount_minor is distinct from excluded.amount_minor;
    end loop;
    delete from public.order_taxes ot
    where ot.workspace_id = v_ws and ot.order_id = v_ord and not ((ot.tax_type || '|' || ot.rate::text) = any (v_keys));

    -- refunds
    v_keys := '{}';
    for f in select * from jsonb_array_elements(coalesce(x -> 'refunds', '[]')) loop
      v_keys := v_keys || (f ->> 'refund_key');
      insert into public.order_refunds as orf (workspace_id, order_id, refund_key, refunded_at, amount_minor, quantity)
      values (v_ws, v_ord, f ->> 'refund_key', (f ->> 'refunded_at')::timestamptz, (f ->> 'amount_minor')::bigint,
              coalesce((f ->> 'quantity')::int, 0))
      on conflict (workspace_id, order_id, refund_key) do update set
        refunded_at = excluded.refunded_at, amount_minor = excluded.amount_minor, quantity = excluded.quantity
      where (orf.refunded_at, orf.amount_minor, orf.quantity) is distinct from (excluded.refunded_at, excluded.amount_minor, excluded.quantity)
      returning (xmax = 0) into v_new;
      if v_new then
        v_n := v_n || jsonb_build_object('refunds_new', coalesce((v_n ->> 'refunds_new')::int, 0) + 1);
      end if;
      v_new := null;
    end loop;
    delete from public.order_refunds orf
    where orf.workspace_id = v_ws and orf.order_id = v_ord and not (orf.refund_key = any (v_keys));
    get diagnostics v_cnt = row_count;
    if v_cnt > 0 then
      v_n := v_n || jsonb_build_object('refunds_removed', coalesce((v_n ->> 'refunds_removed')::int, 0) + v_cnt);
    end if;
  end loop;

  update public.sync_runs r
  set stats = (select coalesce(jsonb_object_agg(k, coalesce((r.stats ->> k)::int, 0) + coalesce((v_n ->> k)::int, 0)), '{}'::jsonb)
               from (select jsonb_object_keys(coalesce(r.stats, '{}'::jsonb) || v_n) k) keys)
  where r.id = p_run_id;
  return v_n;
end;
$$;
revoke all on function public.connector_ingest_extras(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.connector_ingest_extras(uuid, jsonb) to service_role;

-- ---------------------------------------------------------------- 3. sessions
create table public.store_sessions (
  workspace_id       uuid not null references public.workspaces (id) on delete cascade,
  source_id          uuid not null references public.sources (id) on delete cascade,
  day                date not null,
  sessions           int not null check (sessions >= 0),
  cart_sessions      int not null default 0 check (cart_sessions >= 0),
  checkout_sessions  int not null default 0 check (checkout_sessions >= 0),
  completed_sessions int not null default 0 check (completed_sessions >= 0),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  primary key (workspace_id, source_id, day)
);
comment on table public.store_sessions is
  'Online store sessions per day (Shopify analytics, store time zone): sessions, with cart additions, reached checkout, completed checkout. Written only by the sync worker.';
create trigger store_sessions_updated_at before update on public.store_sessions
  for each row execute function private.set_updated_at();

select private.apply_tenant_rls('store_sessions', 'sales.read', 'sales.write', '{}');
grant select on public.store_sessions to authenticated;
grant select, insert, update, delete on public.store_sessions to service_role;

-- p_days: [{"day": "2026-12-20", "sessions": 45, "cart_sessions": 2, "checkout_sessions": 5,
--           "completed_sessions": 1}, ...]
create or replace function public.connector_ingest_sessions(p_run_id uuid, p_days jsonb)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_ws  uuid;
  v_src uuid;
  d     jsonb;
  v_new boolean;
  bump  text;
  v_n   jsonb := '{}'::jsonb;
begin
  select r.workspace_id, r.source_id into v_ws, v_src
  from public.sync_runs r where r.id = p_run_id and r.status = 'running';
  if not found then
    raise exception 'sync run % is not running', p_run_id using errcode = '55000';
  end if;
  if v_src is null then
    raise exception 'sessions need a source' using errcode = '22023';
  end if;
  if jsonb_typeof(p_days) is distinct from 'array' then
    raise exception 'sessions must be a json array' using errcode = '22023';
  end if;
  for d in select * from jsonb_array_elements(p_days) loop
    insert into public.store_sessions as s (workspace_id, source_id, day, sessions, cart_sessions,
                                            checkout_sessions, completed_sessions)
    values (v_ws, v_src, (d ->> 'day')::date, (d ->> 'sessions')::int, coalesce((d ->> 'cart_sessions')::int, 0),
            coalesce((d ->> 'checkout_sessions')::int, 0), coalesce((d ->> 'completed_sessions')::int, 0))
    on conflict (workspace_id, source_id, day) do update set
      sessions = excluded.sessions, cart_sessions = excluded.cart_sessions,
      checkout_sessions = excluded.checkout_sessions, completed_sessions = excluded.completed_sessions
    where (s.sessions, s.cart_sessions, s.checkout_sessions, s.completed_sessions)
          is distinct from (excluded.sessions, excluded.cart_sessions, excluded.checkout_sessions, excluded.completed_sessions)
    returning (xmax = 0) into v_new;
    bump := case when v_new is null then 'session_days_unchanged' when v_new then 'session_days_new' else 'session_days_updated' end;
    v_n := v_n || jsonb_build_object(bump, coalesce((v_n ->> bump)::int, 0) + 1);
    v_new := null;
  end loop;

  update public.sync_runs r
  set stats = (select coalesce(jsonb_object_agg(k, coalesce((r.stats ->> k)::int, 0) + coalesce((v_n ->> k)::int, 0)), '{}'::jsonb)
               from (select jsonb_object_keys(coalesce(r.stats, '{}'::jsonb) || v_n) k) keys)
  where r.id = p_run_id;
  return v_n;
end;
$$;
revoke all on function public.connector_ingest_sessions(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.connector_ingest_sessions(uuid, jsonb) to service_role;

-- ---------------------------------------------------------------- 4. figures
-- Per day with session data: sessions, the steps, storefront orders placed that day and orders per session
-- (any status: a visit converted even if the order was later cancelled) from the same source.
-- unknown_orders: orders of the source on that day whose source is not stored yet.
-- Sessions are the online store's, so another sales channel has no conversion: no rows.
create or replace function private.mis_conversion_daily(p_workspace_id uuid, p_from date, p_to date, p_channel text default null)
returns table (day date, sessions bigint, cart_sessions bigint, checkout_sessions bigint, completed_sessions bigint,
               store_orders bigint, unknown_orders bigint, order_rate numeric)
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  perform private.require_permissions(p_workspace_id, array['sales.read']);
  if p_channel is not null and p_channel not in ('shopify','offline','amazon','b2b') then
    raise exception 'unknown sales channel %', p_channel using errcode = '22023';
  end if;
  if p_channel is not null and p_channel <> 'shopify' then
    return;
  end if;
  return query
  with s as (
    select ss.day, sum(ss.sessions)::bigint sessions, sum(ss.cart_sessions)::bigint carts,
           sum(ss.checkout_sessions)::bigint checkouts, sum(ss.completed_sessions)::bigint completed
    from public.store_sessions ss
    where ss.workspace_id = p_workspace_id and ss.day between p_from and p_to
    group by ss.day
  ), o as (
    select (o.placed_at at time zone 'Asia/Kolkata')::date d,
           count(*) filter (where e.order_source is not null
                              and e.order_source not in ('shopify_draft_order','quick_sale','pos')) store_orders,
           count(*) filter (where e.order_source is null) unknown_orders
    from public.orders o
    left join public.order_extras e on e.workspace_id = o.workspace_id and e.order_id = o.id
    where o.workspace_id = p_workspace_id
      and (o.placed_at at time zone 'Asia/Kolkata')::date between p_from and p_to
      and exists (select 1 from public.store_sessions ss
                  where ss.workspace_id = o.workspace_id and ss.source_id = o.source_id
                    and ss.day = (o.placed_at at time zone 'Asia/Kolkata')::date)
    group by 1
  )
  select s.day, s.sessions, s.carts, s.checkouts, s.completed,
         coalesce(o.store_orders, 0)::bigint, coalesce(o.unknown_orders, 0)::bigint,
         round(coalesce(o.store_orders, 0)::numeric / nullif(s.sessions, 0), 5)
  from s left join o on o.d = s.day
  order by s.day;
end;
$$;

-- The period. Rates are totals over totals; null when there are no sessions.
create or replace function private.mis_conversion(p_workspace_id uuid, p_from date, p_to date, p_channel text default null)
returns table (days bigint, sessions bigint, cart_sessions bigint, checkout_sessions bigint, completed_sessions bigint,
               store_orders bigint, unknown_orders bigint, order_rate numeric, cart_rate numeric, checkout_rate numeric,
               completed_rate numeric)
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  return query
  select count(*), coalesce(sum(d.sessions), 0)::bigint, coalesce(sum(d.cart_sessions), 0)::bigint,
         coalesce(sum(d.checkout_sessions), 0)::bigint, coalesce(sum(d.completed_sessions), 0)::bigint,
         coalesce(sum(d.store_orders), 0)::bigint, coalesce(sum(d.unknown_orders), 0)::bigint,
         round(sum(d.store_orders)::numeric / nullif(sum(d.sessions), 0), 5),
         round(sum(d.cart_sessions)::numeric / nullif(sum(d.sessions), 0), 5),
         round(sum(d.checkout_sessions)::numeric / nullif(sum(d.sessions), 0), 5),
         round(sum(d.completed_sessions)::numeric / nullif(sum(d.sessions), 0), 5)
  from private.mis_conversion_daily(p_workspace_id, p_from, p_to, p_channel) d;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array['private.mis_conversion_daily(uuid, date, date, text)',
                           'private.mis_conversion(uuid, date, date, text)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end $$;

insert into public.metric_definitions (key, name, description, unit, dimensions, required_permission, version, sql_template) values
('mis_conversion', 'Store conversion',
 'Online store sessions in the period (Shopify analytics) and storefront orders placed on those days (not draft orders, quick sales or POS): orders per session, and the share of sessions that added to cart, reached checkout and completed Shopify''s checkout.',
 'percent', '{channel}', 'sales.read', 1,
 $q$select x.days, x.sessions, x.cart_sessions, x.checkout_sessions, x.completed_sessions, x.store_orders, x.unknown_orders, x.order_rate, x.cart_rate, x.checkout_rate, x.completed_rate from private.mis_conversion(:workspace_id, :from, :to, :channel) x$q$),
('mis_conversion_daily', 'Store conversion by day',
 'Per day: online store sessions, sessions that added to cart, reached checkout and completed checkout, storefront orders placed and orders per session.',
 'count', '{day,channel}', 'sales.read', 1,
 $q$select x.day, x.sessions, x.cart_sessions, x.checkout_sessions, x.completed_sessions, x.store_orders, x.unknown_orders, x.order_rate from private.mis_conversion_daily(:workspace_id, :from, :to, :channel) x$q$);
