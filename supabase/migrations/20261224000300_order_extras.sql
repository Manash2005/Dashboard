-- 20261224000300 More order detail from Shopify, and the MIS / Accounting figures built on it.
--
--   1. Three tables the sync fills from each Shopify order (read with the permissions the
--      app already has, read_orders):
--        order_extras  discount codes used and the ad source the checkout wrote on the order
--                      (Razorpay Magic Checkout sets utm_source / utm_medium / utm_campaign or
--                      rzp_3p_utm). Only these ad fields are kept: no IP, device or consent data.
--        order_taxes   GST on the order by type (CGST, SGST, IGST, ...) and rate, exact paise
--        order_refunds each refund: when, how much, how many units
--   2. public.connector_ingest_extras: the worker saves them after connector_ingest, like
--      connector_ingest_lines. It touches only the orders it is given.
--   3. Read-only figures (metrics), every one from orders placed in the period (IST date),
--      kept = not cancelled, RTO or returned, as in private.mis:
--        mis_payment_modes   COD vs prepaid: orders, cancel rate, RTO/return rate, net revenue
--        mis_couriers        shipments, delivered, RTO, RTO rate and freight per courier
--        mis_customers       new vs returning customers: orders, customers, net revenue, AOV
--        mis_shipping        shipping charged to customers vs the MIS shipping cost
--        mis_product_returns units shipped and returned per product, return rate
--        mis_refunds         refunds on kept orders (partial refunds) and on returned/cancelled ones
--        mis_discount_codes  discount and net revenue per code
--        mis_ad_sources      orders and net revenue per ad source and medium
--        acc_gst             GST collected by type and rate, GST paid (input credit), payable estimate
--        mis_orders v2       the orders table with customer, courier, codes, ad source, refunds
--      private.mis and every existing metric are unchanged.
--
-- Additive: nothing already in the database changes. Orders get these details when they
-- are synced again.

-- ---------------------------------------------------------------- 1. tables
create table public.order_extras (
  workspace_id   uuid not null references public.workspaces (id) on delete cascade,
  order_id       uuid not null,
  discount_codes text[] not null default '{}',
  ad_source      text check (ad_source is null or length(ad_source) between 1 and 200),
  ad_medium      text check (ad_medium is null or length(ad_medium) between 1 and 200),
  ad_campaign    text check (ad_campaign is null or length(ad_campaign) between 1 and 300),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  primary key (workspace_id, order_id),
  foreign key (workspace_id, order_id) references public.orders (workspace_id, id) on delete cascade
);
comment on table public.order_extras is
  'Discount codes and checkout ad source per order (Shopify). Written only by the sync worker (connector_ingest_extras).';
create trigger order_extras_updated_at before update on public.order_extras
  for each row execute function private.set_updated_at();

create table public.order_taxes (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  order_id     uuid not null,
  tax_type     text not null check (tax_type in ('CGST','SGST','IGST','UTGST','CESS','OTHER')),
  rate         numeric(7,5) not null check (rate >= 0),
  amount_minor bigint not null check (amount_minor >= 0),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (workspace_id, order_id, tax_type, rate),
  foreign key (workspace_id, order_id) references public.orders (workspace_id, id) on delete cascade
);
comment on table public.order_taxes is
  'GST on each order by type and rate, as Shopify lists it (order tax lines). Their sum is orders.tax_minor.';
create index order_taxes_order_idx on public.order_taxes (workspace_id, order_id);
create trigger order_taxes_updated_at before update on public.order_taxes
  for each row execute function private.set_updated_at();

create table public.order_refunds (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  order_id     uuid not null,
  refund_key   text not null check (length(refund_key) between 1 and 200),   -- Shopify Refund id
  refunded_at  timestamptz,
  amount_minor bigint not null check (amount_minor >= 0),
  quantity     int not null default 0 check (quantity >= 0),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (workspace_id, order_id, refund_key),
  foreign key (workspace_id, order_id) references public.orders (workspace_id, id) on delete cascade
);
comment on table public.order_refunds is
  'Refunds on each order (Shopify): amount (may include shipping and GST) and units. Written only by the sync worker.';
create index order_refunds_order_idx on public.order_refunds (workspace_id, order_id);
create trigger order_refunds_updated_at before update on public.order_refunds
  for each row execute function private.set_updated_at();

-- Read like orders. People never write these: only the worker (service role).
select private.apply_tenant_rls('order_extras', 'sales.read', 'sales.write', '{}');
select private.apply_tenant_rls('order_taxes', 'sales.read', 'sales.write', '{}');
select private.apply_tenant_rls('order_refunds', 'sales.read', 'sales.write', '{}');
grant select on public.order_extras, public.order_taxes, public.order_refunds to authenticated;
grant select, insert, update, delete on public.order_extras, public.order_taxes, public.order_refunds to service_role;

-- ---------------------------------------------------------------- 2. saving them
-- p_orders: [{"order_external_id": "#1001", "discount_codes": ["NAMASTE"], "ad_source": "google",
--   "ad_medium": "organic", "ad_campaign": null,
--   "taxes": [{"tax_type": "IGST", "rate": 0.03, "amount_minor": 4500}],
--   "refunds": [{"refund_key": "gid://shopify/Refund/1", "refunded_at": "...", "amount_minor": 100, "quantity": 1}]}, ...]
-- Each order given gets exactly these taxes and refunds.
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
    insert into public.order_extras as oe (workspace_id, order_id, discount_codes, ad_source, ad_medium, ad_campaign)
    values (v_ws, v_ord, v_codes, nullif(x ->> 'ad_source', ''), nullif(x ->> 'ad_medium', ''), nullif(x ->> 'ad_campaign', ''))
    on conflict (workspace_id, order_id) do update set
      discount_codes = excluded.discount_codes, ad_source = excluded.ad_source,
      ad_medium = excluded.ad_medium, ad_campaign = excluded.ad_campaign
    where (oe.discount_codes, oe.ad_source, oe.ad_medium, oe.ad_campaign)
          is distinct from (excluded.discount_codes, excluded.ad_source, excluded.ad_medium, excluded.ad_campaign)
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

-- ---------------------------------------------------------------- 3. figures
-- The orders of the period and channel, with kept and the order's net revenue.
create or replace function private.mis_period_orders(p_workspace_id uuid, p_from date, p_to date, p_channel text default null)
returns table (id uuid, external_id text, placed_at timestamptz, sales_channel text, status text, payment_mode text,
               kept boolean, shipped boolean, net bigint, discount bigint, shipping_charged bigint, cogs bigint,
               tax bigint, customer_key text, is_first_order boolean, attributed_channel text)
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  if p_channel is not null and p_channel not in ('shopify','offline','amazon','b2b') then
    raise exception 'unknown sales channel %', p_channel using errcode = '22023';
  end if;
  return query
  select o.id, o.external_id, o.placed_at, o.sales_channel, o.status, o.payment_mode,
         o.status not in ('cancelled','rto','returned'),
         o.status in ('fulfilled','delivered','rto','returned'),
         o.gross_minor - o.discount_minor - o.tax_minor, o.discount_minor, o.shipping_charged_minor, o.cogs_minor,
         o.tax_minor, o.customer_key, o.is_first_order, o.attributed_channel
  from public.orders o
  where o.workspace_id = p_workspace_id
    and (o.placed_at at time zone 'Asia/Kolkata')::date between p_from and p_to
    and (p_channel is null or o.sales_channel = p_channel);
end;
$$;

-- COD vs prepaid. rto_rate as in the MIS: returned and RTO orders / shipped orders.
create or replace function private.mis_payment_modes(p_workspace_id uuid, p_from date, p_to date, p_channel text default null)
returns table (mode text, placed bigint, kept bigint, cancelled bigint, rto bigint, shipped bigint, net numeric,
               cancel_rate numeric, rto_rate numeric)
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  perform private.require_permissions(p_workspace_id, array['finance.read','sales.read']);
  return query
  select coalesce(o.payment_mode, 'unknown'), count(*), count(*) filter (where o.kept),
         count(*) filter (where o.status = 'cancelled'), count(*) filter (where o.status in ('rto','returned')),
         count(*) filter (where o.shipped),
         coalesce(sum(o.net) filter (where o.kept), 0)::numeric,
         round(count(*) filter (where o.status = 'cancelled')::numeric / nullif(count(*), 0), 4),
         round(count(*) filter (where o.status in ('rto','returned'))::numeric / nullif(count(*) filter (where o.shipped), 0), 4)
  from private.mis_period_orders(p_workspace_id, p_from, p_to, p_channel) o
  group by 1
  order by 2 desc, 1;
end;
$$;

-- Couriers, for the shipments of the period's orders. rto_rate = RTO / (delivered + RTO).
create or replace function private.mis_couriers(p_workspace_id uuid, p_from date, p_to date, p_channel text default null)
returns table (courier text, shipments bigint, delivered bigint, rto bigint, in_transit bigint, rto_rate numeric, freight numeric)
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  perform private.require_permissions(p_workspace_id, array['finance.read','sales.read','logistics.read']);
  return query
  select sh.courier, count(*), count(*) filter (where sh.status = 'delivered'), count(*) filter (where sh.status = 'rto'),
         count(*) filter (where sh.status in ('created','in_transit')),
         round(count(*) filter (where sh.status = 'rto')::numeric
               / nullif(count(*) filter (where sh.status in ('delivered','rto')), 0), 4),
         coalesce(sum(coalesce(sh.freight_minor, 0) + coalesce(sh.rto_charge_minor, 0)), 0)::numeric
  from public.shipments sh
  join private.mis_period_orders(p_workspace_id, p_from, p_to, p_channel) o on o.id = sh.order_id
  where sh.workspace_id = p_workspace_id
  group by 1
  order by 2 desc, 1;
end;
$$;

-- New vs returning customers, kept orders. unknown: no customer on the order (e.g. POS walk-ins).
create or replace function private.mis_customers(p_workspace_id uuid, p_from date, p_to date, p_channel text default null)
returns table (segment text, orders bigint, customers bigint, net numeric, aov numeric)
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  perform private.require_permissions(p_workspace_id, array['finance.read','sales.read']);
  return query
  select case when o.is_first_order then 'new' when o.is_first_order = false then 'returning' else 'unknown' end,
         count(*), count(distinct o.customer_key), coalesce(sum(o.net), 0)::numeric,
         round(coalesce(sum(o.net), 0)::numeric / nullif(count(*), 0))
  from private.mis_period_orders(p_workspace_id, p_from, p_to, p_channel) o
  where o.kept
  group by 1
  order by array_position(array['new','returning','unknown'],
           case when o.is_first_order then 'new' when o.is_first_order = false then 'returning' else 'unknown' end);
end;
$$;

-- Shipping charged to customers on kept orders vs the MIS shipping cost (sell_shipping).
-- Shipping charged is not part of gross sales or net revenue in the MIS.
create or replace function private.mis_shipping(p_workspace_id uuid, p_from date, p_to date, p_channel text default null)
returns table (charged numeric, charged_orders bigint, kept_orders bigint, cost numeric, cost_n bigint, recovered numeric)
language plpgsql stable security invoker
set search_path = ''
as $$
declare
  v_charged numeric; v_orders bigint; v_kept bigint; v_cost numeric; v_cost_n bigint;
begin
  perform private.require_permissions(p_workspace_id, array['finance.read','sales.read','logistics.read']);
  select coalesce(sum(o.shipping_charged) filter (where o.kept), 0), count(*) filter (where o.kept and o.shipping_charged > 0),
         count(*) filter (where o.kept)
    into v_charged, v_orders, v_kept
  from private.mis_period_orders(p_workspace_id, p_from, p_to, p_channel) o;
  select m.value, m.n into v_cost, v_cost_n
  from private.mis(p_workspace_id, p_from, p_to, p_channel) m where m.key = 'sell_shipping';
  return query select v_charged, v_orders, v_kept, coalesce(v_cost, 0), coalesce(v_cost_n, 0),
                      round(v_charged / nullif(v_cost, 0), 4);
end;
$$;

-- Units per product on the period's orders: shipped (fulfilled, delivered, RTO, returned),
-- returned (RTO or returned) and cancelled. return_rate = returned / shipped units.
create or replace function private.mis_product_returns(p_workspace_id uuid, p_from date, p_to date, p_channel text default null)
returns table (product_key text, title text, units bigint, units_shipped bigint, units_returned bigint,
               units_cancelled bigint, return_rate numeric)
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  perform private.require_permissions(p_workspace_id, array['finance.read','sales.read']);
  return query
  select l.product_key, (array_agg(l.product_title order by l.updated_at desc))[1],
         sum(l.quantity)::bigint,
         coalesce(sum(l.quantity) filter (where o.shipped), 0)::bigint,
         coalesce(sum(l.quantity) filter (where o.status in ('rto','returned')), 0)::bigint,
         coalesce(sum(l.quantity) filter (where o.status = 'cancelled'), 0)::bigint,
         round(coalesce(sum(l.quantity) filter (where o.status in ('rto','returned')), 0)::numeric
               / nullif(sum(l.quantity) filter (where o.shipped), 0), 4)
  from private.mis_period_orders(p_workspace_id, p_from, p_to, p_channel) o
  join public.order_lines l on l.workspace_id = p_workspace_id and l.order_id = o.id
  group by l.product_key
  order by 4 desc, 2;
end;
$$;

-- Refunds on the period's orders. partial: on kept orders, not taken off net revenue in the MIS;
-- returned_cancelled: on returned, RTO or cancelled orders, already off net revenue as a whole order.
create or replace function private.mis_refunds(p_workspace_id uuid, p_from date, p_to date, p_channel text default null)
returns table (kind text, orders bigint, refunds bigint, amount numeric, units bigint)
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  perform private.require_permissions(p_workspace_id, array['finance.read','sales.read']);
  return query
  select case when o.kept then 'partial' else 'returned_cancelled' end,
         count(distinct o.id), count(*), coalesce(sum(r.amount_minor), 0)::numeric, coalesce(sum(r.quantity), 0)::bigint
  from private.mis_period_orders(p_workspace_id, p_from, p_to, p_channel) o
  join public.order_refunds r on r.workspace_id = p_workspace_id and r.order_id = o.id
  group by 1
  order by 1 desc;
end;
$$;

-- Discount codes on kept orders. An order with two codes counts its discount and net revenue
-- half to each, so the rows add up to the discounted orders' totals.
create or replace function private.mis_discount_codes(p_workspace_id uuid, p_from date, p_to date, p_channel text default null)
returns table (code text, orders bigint, discount numeric, net numeric)
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  perform private.require_permissions(p_workspace_id, array['finance.read','sales.read']);
  return query
  select c.code, count(*), sum(o.discount::numeric / c.n), sum(o.net::numeric / c.n)
  from private.mis_period_orders(p_workspace_id, p_from, p_to, p_channel) o
  join public.order_extras e on e.workspace_id = p_workspace_id and e.order_id = o.id
  cross join lateral (select u.code, cardinality(e.discount_codes) as n from unnest(e.discount_codes) as u(code)) c
  where o.kept
  group by c.code
  order by 3 desc, 1;
end;
$$;

-- Ad source per order: the checkout's utm fields; for orders without them, the order's
-- Shopify visit attribution (attributed_channel); else unknown.
create or replace function private.mis_ad_sources(p_workspace_id uuid, p_from date, p_to date, p_channel text default null)
returns table (source text, medium text, placed bigint, kept bigint, net numeric)
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  perform private.require_permissions(p_workspace_id, array['finance.read','sales.read']);
  return query
  select coalesce(e.ad_source, o.attributed_channel, 'unknown'), e.ad_medium,
         count(*), count(*) filter (where o.kept), coalesce(sum(o.net) filter (where o.kept), 0)::numeric
  from private.mis_period_orders(p_workspace_id, p_from, p_to, p_channel) o
  left join public.order_extras e on e.workspace_id = p_workspace_id and e.order_id = o.id
  group by 1, 2
  order by 5 desc, 3 desc, 1;
end;
$$;

-- GST for Accounting, all channels. collected = GST on kept orders placed in the period
-- (the MIS GST collected line), split by type and rate where Shopify lists it; not_split is
-- the GST of kept orders without tax details. gst_paid = paid GST paid lines by the date paid
-- (GST on purchases claimed as credit, as in money_out). payable_estimate = collected - paid.
create or replace function private.acc_gst(p_workspace_id uuid, p_from date, p_to date)
returns table (sort int, key text, tax_type text, rate numeric, value numeric, n bigint)
language plpgsql stable security invoker
set search_path = ''
as $$
declare
  v_total numeric; v_total_n bigint; v_unsplit numeric; v_unsplit_n bigint; v_paid numeric; v_paid_n bigint;
begin
  perform private.require_permissions(p_workspace_id, array['finance.read','sales.read']);
  return query
  select 10, 'collected', t.tax_type, t.rate, sum(t.amount_minor)::numeric, count(distinct o.id)
  from private.mis_period_orders(p_workspace_id, p_from, p_to, null) o
  join public.order_taxes t on t.workspace_id = p_workspace_id and t.order_id = o.id
  where o.kept
  group by t.tax_type, t.rate
  order by 5 desc;

  select coalesce(sum(o.tax), 0), count(*) filter (where o.tax > 0),
         coalesce(sum(o.tax) filter (where not exists (select 1 from public.order_taxes t where t.workspace_id = p_workspace_id and t.order_id = o.id)), 0),
         count(*) filter (where o.tax > 0 and not exists (select 1 from public.order_taxes t where t.workspace_id = p_workspace_id and t.order_id = o.id))
    into v_total, v_total_n, v_unsplit, v_unsplit_n
  from private.mis_period_orders(p_workspace_id, p_from, p_to, null) o
  where o.kept;

  select coalesce(sum(case tr.direction when 'out' then tr.amount_minor else -tr.amount_minor end), 0), count(*)
    into v_paid, v_paid_n
  from public.transactions tr
  join private.category_options(p_workspace_id) op on op.category_id = tr.category_id
  where tr.workspace_id = p_workspace_id and tr.payment_status = 'paid'
    and coalesce(tr.paid_on, tr.occurred_on) between p_from and p_to
    and private.mis_line(op.option_key) = 'mm_gst_paid';

  return query values
    (20, 'not_split',        null::text, null::numeric, v_unsplit, v_unsplit_n),
    (30, 'collected_total',  null, null, v_total, v_total_n),
    (40, 'gst_paid',         null, null, v_paid, v_paid_n),
    (50, 'payable_estimate', null, null, v_total - v_paid, v_total_n);
end;
$$;

-- The orders table, v2: the mis_orders columns plus customer, couriers, discount codes, ad source,
-- refunds and shipping charged. Same rows and limit (newest 2,000) as mis_orders.
create or replace function private.mis_order_rows(p_workspace_id uuid, p_from date, p_to date, p_channel text default null)
returns table (order_name text, placed_on date, channel text, status text, payment_mode text, kept boolean,
               products text, units bigint, net numeric, cogs numeric, gross_profit numeric, margin numeric,
               customer text, couriers text, discount_codes text, ad_source text, refunded numeric, shipping_charged numeric)
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  perform private.require_permissions(p_workspace_id, array['finance.read','sales.read']);
  return query
  select o.external_id, (o.placed_at at time zone 'Asia/Kolkata')::date, o.sales_channel, o.status, o.payment_mode, o.kept,
         l.products, l.units, o.net::numeric, o.cogs::numeric,
         case when o.kept and o.cogs is not null then (o.net - o.cogs)::numeric end,
         case when o.kept and o.cogs is not null and o.net > 0 then round((o.net - o.cogs)::numeric / o.net, 4) end,
         case when o.is_first_order then 'new' when o.is_first_order = false then 'returning' end,
         (select string_agg(distinct sh.courier, ', ') from public.shipments sh
          where sh.workspace_id = p_workspace_id and sh.order_id = o.id),
         nullif(array_to_string(e.discount_codes, ', '), ''),
         coalesce(nullif(concat_ws(' · ', e.ad_source, e.ad_medium), ''), o.attributed_channel),
         (select sum(rf.amount_minor)::numeric from public.order_refunds rf where rf.workspace_id = p_workspace_id and rf.order_id = o.id),
         o.shipping_charged::numeric
  from private.mis_period_orders(p_workspace_id, p_from, p_to, p_channel) o
  left join lateral (
    -- one entry per product, as in mis_orders
    select string_agg(p.title || case when p.qty > 1 then ' × ' || p.qty else '' end, ', '
                      order by p.net desc, p.title) as products,
           sum(p.qty)::bigint as units
    from (
      select (array_agg(x.product_title order by x.net_minor desc))[1] as title,
             sum(x.quantity) as qty, sum(x.net_minor) as net
      from public.order_lines x
      where x.workspace_id = p_workspace_id and x.order_id = o.id and x.quantity > 0
      group by x.product_key
    ) p
  ) l on true
  left join public.order_extras e on e.workspace_id = p_workspace_id and e.order_id = o.id
  order by o.placed_at desc, o.external_id desc
  limit 2000;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'private.mis_period_orders(uuid, date, date, text)', 'private.mis_payment_modes(uuid, date, date, text)',
    'private.mis_couriers(uuid, date, date, text)', 'private.mis_customers(uuid, date, date, text)',
    'private.mis_shipping(uuid, date, date, text)', 'private.mis_product_returns(uuid, date, date, text)',
    'private.mis_refunds(uuid, date, date, text)', 'private.mis_discount_codes(uuid, date, date, text)',
    'private.mis_ad_sources(uuid, date, date, text)', 'private.acc_gst(uuid, date, date)',
    'private.mis_order_rows(uuid, date, date, text)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end $$;

insert into public.metric_definitions (key, name, description, unit, dimensions, required_permission, version, sql_template) values
('mis_payment_modes', 'COD vs prepaid',
 'Orders placed per payment mode: kept, cancelled, RTO/returned, shipped, net revenue of kept orders, cancel rate (cancelled / placed) and RTO rate (RTO and returned / shipped).',
 'money', '{payment_mode,channel}', 'finance.read', 1,
 $q$select x.mode, x.placed, x.kept, x.cancelled, x.rto, x.shipped, x.net, x.cancel_rate, x.rto_rate from private.mis_payment_modes(:workspace_id, :from, :to, :channel) x$q$),
('mis_couriers', 'Couriers',
 'Shipments of the period''s orders per courier: delivered, RTO, in transit, RTO rate (RTO / (delivered + RTO)) and freight with RTO charges.',
 'money', '{courier,channel}', 'finance.read', 1,
 $q$select x.courier, x.shipments, x.delivered, x.rto, x.in_transit, x.rto_rate, x.freight from private.mis_couriers(:workspace_id, :from, :to, :channel) x$q$),
('mis_customers', 'New vs returning customers',
 'Kept orders by customer type (new = the customer''s first order, returning, unknown = no customer): orders, customers, net revenue, AOV.',
 'money', '{segment,channel}', 'finance.read', 1,
 $q$select x.segment, x.orders, x.customers, x.net, x.aov from private.mis_customers(:workspace_id, :from, :to, :channel) x$q$),
('mis_shipping', 'Shipping charged vs cost',
 'Shipping charged to customers on kept orders (not part of net revenue) against the MIS shipping cost; recovered = charged / cost.',
 'money', '{channel}', 'finance.read', 1,
 $q$select x.charged, x.charged_orders, x.kept_orders, x.cost, x.cost_n, x.recovered from private.mis_shipping(:workspace_id, :from, :to, :channel) x$q$),
('mis_product_returns', 'Returns per product',
 'Units per product on the period''s orders: shipped, returned (RTO or returned), cancelled; return rate = returned / shipped units.',
 'count', '{product,channel}', 'finance.read', 1,
 $q$select x.product_key, x.title, x.units, x.units_shipped, x.units_returned, x.units_cancelled, x.return_rate from private.mis_product_returns(:workspace_id, :from, :to, :channel) x$q$),
('mis_refunds', 'Refunds',
 'Refunds on the period''s orders: partial (on kept orders, not taken off net revenue) and on returned or cancelled orders (already off net revenue).',
 'money', '{kind,channel}', 'finance.read', 1,
 $q$select x.kind, x.orders, x.refunds, x.amount, x.units from private.mis_refunds(:workspace_id, :from, :to, :channel) x$q$),
('mis_discount_codes', 'Discount codes',
 'Discount and net revenue per discount code on kept orders; an order with several codes is split evenly between them.',
 'money', '{code,channel}', 'finance.read', 1,
 $q$select x.code, x.orders, x.discount, x.net from private.mis_discount_codes(:workspace_id, :from, :to, :channel) x$q$),
('mis_ad_sources', 'Ad sources',
 'Orders and net revenue of kept orders per ad source and medium (checkout utm fields, else Shopify visit attribution).',
 'money', '{source,medium,channel}', 'finance.read', 1,
 $q$select x.source, x.medium, x.placed, x.kept, x.net from private.mis_ad_sources(:workspace_id, :from, :to, :channel) x$q$),
('acc_gst', 'GST',
 'GST collected on kept orders by type and rate, GST not split, GST paid on purchases (input credit, paid basis) and the payable estimate (collected - paid).',
 'money', '{tax_type,rate}', 'finance.read', 1,
 $q$select x.sort, x.key, x.tax_type, x.rate, x.value, x.n from private.acc_gst(:workspace_id, :from, :to) x order by x.sort, x.value desc$q$),
('mis_orders', 'Orders, one row each',
 'Every order placed in the period (newest first, at most 2,000): channel, status, payment, products, net revenue, cost of goods, gross profit and margin for kept orders, customer type, couriers, discount codes, ad source, refunds and shipping charged.',
 'money', '{order,channel}', 'finance.read', 2,
 $q$select x.order_name, x.placed_on, x.channel, x.status, x.payment_mode, x.kept, x.products, x.units, x.net, x.cogs, x.gross_profit, x.margin, x.customer, x.couriers, x.discount_codes, x.ad_source, x.refunded, x.shipping_charged from private.mis_order_rows(:workspace_id, :from, :to, :channel) x$q$);
