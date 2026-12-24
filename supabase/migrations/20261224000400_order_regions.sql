-- 20261224000400 Shipping region per order: returns and RTO by state and pincode.
--
--   1. order_extras gains ship_country, ship_state (Shopify province code, e.g. MH) and
--      ship_pincode, from the order's shipping address. Only these three fields are read:
--      never the buyer's name, street, phone or email. Null when the order has no shipping
--      address (pickup, POS, digital).
--   2. connector_ingest_extras is replaced so it saves them; when a payload has no "region"
--      key (an older worker, or Shopify refused the address) the stored region is kept.
--   3. Metrics mis_regions (orders, RTO rate and net revenue per state) and mis_pincodes
--      (pincodes with RTO or returns, most first).
--
-- Additive: new nullable columns, no existing row changes. Orders get a region when they
-- are synced again.

alter table public.order_extras
  add column ship_country text check (ship_country is null or length(ship_country) between 2 and 3),
  add column ship_state   text check (ship_state is null or length(ship_state) between 1 and 10),
  add column ship_pincode text check (ship_pincode is null or length(ship_pincode) between 3 and 12);
comment on column public.order_extras.ship_state is 'Shipping address province code (Shopify), e.g. MH. No other address field is stored.';

-- p_orders as in 20261224000300, each order optionally with
--   "region": {"country": "IN", "state": "MH", "pincode": "411001"} (null fields for no address).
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
    insert into public.order_extras as oe (workspace_id, order_id, discount_codes, ad_source, ad_medium, ad_campaign,
                                           ship_country, ship_state, ship_pincode)
    values (v_ws, v_ord, v_codes, nullif(x ->> 'ad_source', ''), nullif(x ->> 'ad_medium', ''), nullif(x ->> 'ad_campaign', ''),
            nullif(x #>> '{region,country}', ''), nullif(x #>> '{region,state}', ''), nullif(x #>> '{region,pincode}', ''))
    on conflict (workspace_id, order_id) do update set
      discount_codes = excluded.discount_codes, ad_source = excluded.ad_source,
      ad_medium = excluded.ad_medium, ad_campaign = excluded.ad_campaign,
      ship_country = case when v_has_region then excluded.ship_country else oe.ship_country end,
      ship_state   = case when v_has_region then excluded.ship_state   else oe.ship_state end,
      ship_pincode = case when v_has_region then excluded.ship_pincode else oe.ship_pincode end
    where (oe.discount_codes, oe.ad_source, oe.ad_medium, oe.ad_campaign)
          is distinct from (excluded.discount_codes, excluded.ad_source, excluded.ad_medium, excluded.ad_campaign)
       or (v_has_region and (oe.ship_country, oe.ship_state, oe.ship_pincode)
          is distinct from (excluded.ship_country, excluded.ship_state, excluded.ship_pincode))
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

-- Kept, RTO and net revenue per shipping state. unknown: no region stored for the order.
create or replace function private.mis_regions(p_workspace_id uuid, p_from date, p_to date, p_channel text default null)
returns table (state text, country text, placed bigint, kept bigint, cancelled bigint, rto bigint, shipped bigint,
               rto_rate numeric, net numeric)
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  perform private.require_permissions(p_workspace_id, array['finance.read','sales.read']);
  return query
  select coalesce(e.ship_state, 'unknown'), max(e.ship_country), count(*), count(*) filter (where o.kept),
         count(*) filter (where o.status = 'cancelled'), count(*) filter (where o.status in ('rto','returned')),
         count(*) filter (where o.shipped),
         round(count(*) filter (where o.status in ('rto','returned'))::numeric / nullif(count(*) filter (where o.shipped), 0), 4),
         coalesce(sum(o.net) filter (where o.kept), 0)::numeric
  from private.mis_period_orders(p_workspace_id, p_from, p_to, p_channel) o
  left join public.order_extras e on e.workspace_id = p_workspace_id and e.order_id = o.id
  group by 1
  order by 9 desc, 3 desc, 1;
end;
$$;

-- Pincodes with RTO or returns on the period's orders, most first (at most 100).
create or replace function private.mis_pincodes(p_workspace_id uuid, p_from date, p_to date, p_channel text default null)
returns table (pincode text, state text, shipped bigint, rto bigint, rto_rate numeric)
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  perform private.require_permissions(p_workspace_id, array['finance.read','sales.read']);
  return query
  select e.ship_pincode, max(e.ship_state), count(*) filter (where o.shipped),
         count(*) filter (where o.status in ('rto','returned')),
         round(count(*) filter (where o.status in ('rto','returned'))::numeric / nullif(count(*) filter (where o.shipped), 0), 4)
  from private.mis_period_orders(p_workspace_id, p_from, p_to, p_channel) o
  join public.order_extras e on e.workspace_id = p_workspace_id and e.order_id = o.id
  where e.ship_pincode is not null
  group by e.ship_pincode
  having count(*) filter (where o.status in ('rto','returned')) > 0
  order by 4 desc, 5 desc nulls last, 1
  limit 100;
end;
$$;

revoke all on function private.mis_regions(uuid, date, date, text) from public, anon;
revoke all on function private.mis_pincodes(uuid, date, date, text) from public, anon;
grant execute on function private.mis_regions(uuid, date, date, text) to authenticated, service_role;
grant execute on function private.mis_pincodes(uuid, date, date, text) to authenticated, service_role;

insert into public.metric_definitions (key, name, description, unit, dimensions, required_permission, version, sql_template) values
('mis_regions', 'Orders by state',
 'Orders placed per shipping state: kept, cancelled, RTO/returned, shipped, RTO rate (RTO and returned / shipped) and net revenue of kept orders; unknown = no shipping region stored.',
 'money', '{state,channel}', 'finance.read', 1,
 $q$select x.state, x.country, x.placed, x.kept, x.cancelled, x.rto, x.shipped, x.rto_rate, x.net from private.mis_regions(:workspace_id, :from, :to, :channel) x$q$),
('mis_pincodes', 'RTO by pincode',
 'Pincodes with RTO or returned orders in the period: shipped orders, RTO and returned, RTO rate; most first, at most 100.',
 'count', '{pincode,channel}', 'finance.read', 1,
 $q$select x.pincode, x.state, x.shipped, x.rto, x.rto_rate from private.mis_pincodes(:workspace_id, :from, :to, :channel) x$q$);
