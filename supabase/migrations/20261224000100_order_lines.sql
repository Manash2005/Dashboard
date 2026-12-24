-- 20261224000100 Products on each order: sales and margin by product.
--
--   1. order_lines: one row per Shopify line item of an order, as ordered
--      (quantity includes units refunded later, the same basis as orders.cogs_minor).
--      Money per line, exact paise:
--        gross_minor    = unit price x quantity (+ the line's GST when prices exclude tax),
--                         the line's share of orders.gross_minor
--        discount_minor = every discount allocated to the line (line, code and order-level)
--        tax_minor      = the line's GST
--        net_minor      = gross - discount - tax: the line's share of MIS net revenue
--        unit_cost_minor= Shopify cost per item, kept as first read (like orders.cogs_minor)
--   2. public.connector_ingest_lines: the worker saves lines after connector_ingest has
--      saved the orders of a run. It touches only the orders it is given, so an older
--      worker, a CSV import or a sync without line details never removes lines.
--   3. Metrics mis_products (per product) and mis_product_coverage (how much of the
--      period's net revenue the products explain, and what is not split). private.mis
--      is unchanged.
--
-- Additive: nothing already in the database changes. Orders synced before this
-- have no lines until they are synced again.

-- ---------------------------------------------------------------- 1. order_lines
create table public.order_lines (
  id               uuid primary key default gen_random_uuid(),
  workspace_id     uuid not null references public.workspaces (id) on delete cascade,
  order_id         uuid not null,
  line_key         text not null check (length(line_key) between 1 and 200),       -- Shopify LineItem id
  product_key      text not null check (length(product_key) between 1 and 300),    -- Shopify Product id, or custom:<title>
  product_title    text not null check (length(product_title) between 1 and 300),
  variant_title    text check (variant_title is null or length(variant_title) <= 300),
  sku              text check (sku is null or length(sku) <= 200),
  quantity         int not null check (quantity >= 0),
  gross_minor      bigint not null check (gross_minor >= 0),
  discount_minor   bigint not null default 0 check (discount_minor >= 0),
  tax_minor        bigint not null default 0 check (tax_minor >= 0),
  net_minor        bigint not null,
  unit_cost_minor  bigint check (unit_cost_minor >= 0),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (workspace_id, order_id, line_key),
  foreign key (workspace_id, order_id) references public.orders (workspace_id, id) on delete cascade
);
comment on table public.order_lines is
  'Products on each order, as ordered (Shopify line items). Written only by the sync worker (connector_ingest_lines).';
comment on column public.order_lines.net_minor is
  'gross - discount - tax: the line''s share of MIS net revenue.';
comment on column public.order_lines.unit_cost_minor is
  'Shopify cost per item, kept as first read; null when Shopify has no cost for the item.';
create index order_lines_order_idx on public.order_lines (workspace_id, order_id);
create index order_lines_product_idx on public.order_lines (workspace_id, product_key);
create trigger order_lines_updated_at before update on public.order_lines
  for each row execute function private.set_updated_at();

-- Read like orders. People never write lines: only the worker (service role).
select private.apply_tenant_rls('order_lines', 'sales.read', 'sales.write', '{}');
grant select on public.order_lines to authenticated;
grant select, insert, update, delete on public.order_lines to service_role;

-- ---------------------------------------------------------------- 2. saving lines
-- p_orders: [{"order_external_id": "#1001", "lines": [{line_key, product_key, product_title,
-- variant_title, sku, quantity, gross_minor, discount_minor, tax_minor, net_minor,
-- unit_cost_minor}, ...]}, ...]. Each order given gets exactly these lines.
create or replace function public.connector_ingest_lines(p_run_id uuid, p_orders jsonb)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_ws   uuid;
  v_src  uuid;
  x      jsonb;
  l      jsonb;
  v_ord  uuid;
  v_new  boolean;
  v_cnt  int;
  v_keys text[];
  v_n    jsonb := '{}'::jsonb;
  bump   text;
  v_keep boolean := coalesce(current_setting('app.recompute_cogs', true), '') <> 'on';
begin
  select r.workspace_id, r.source_id into v_ws, v_src
  from public.sync_runs r where r.id = p_run_id and r.status = 'running';
  if not found then
    raise exception 'sync run % is not running', p_run_id using errcode = '55000';
  end if;
  if jsonb_typeof(p_orders) is distinct from 'array' then
    raise exception 'lines must be a json array' using errcode = '22023';
  end if;

  for x in select * from jsonb_array_elements(p_orders) loop
    select o.id into v_ord from public.orders o
    where o.workspace_id = v_ws and o.source_id is not distinct from v_src and o.external_id = x ->> 'order_external_id';
    if not found then
      v_n := v_n || jsonb_build_object('lines_skipped_no_order', coalesce((v_n ->> 'lines_skipped_no_order')::int, 0) + 1);
      continue;
    end if;
    v_keys := '{}';
    for l in select * from jsonb_array_elements(coalesce(x -> 'lines', '[]')) loop
      v_keys := v_keys || (l ->> 'line_key');
      insert into public.order_lines as ol (
        workspace_id, order_id, line_key, product_key, product_title, variant_title, sku, quantity,
        gross_minor, discount_minor, tax_minor, net_minor, unit_cost_minor)
      values (
        v_ws, v_ord, l ->> 'line_key', l ->> 'product_key', l ->> 'product_title', l ->> 'variant_title', l ->> 'sku',
        (l ->> 'quantity')::int, (l ->> 'gross_minor')::bigint, coalesce((l ->> 'discount_minor')::bigint, 0),
        coalesce((l ->> 'tax_minor')::bigint, 0), (l ->> 'net_minor')::bigint, (l ->> 'unit_cost_minor')::bigint)
      on conflict (workspace_id, order_id, line_key) do update set
        product_key     = excluded.product_key,
        product_title   = excluded.product_title,
        variant_title   = excluded.variant_title,
        sku             = excluded.sku,
        quantity        = excluded.quantity,
        gross_minor     = excluded.gross_minor,
        discount_minor  = excluded.discount_minor,
        tax_minor       = excluded.tax_minor,
        net_minor       = excluded.net_minor,
        -- cost as first read, like orders.cogs_minor (an admin fix sets app.recompute_cogs)
        unit_cost_minor = case when v_keep then coalesce(ol.unit_cost_minor, excluded.unit_cost_minor)
                               else excluded.unit_cost_minor end
      where (ol.product_key, ol.product_title, ol.variant_title, ol.sku, ol.quantity, ol.gross_minor,
             ol.discount_minor, ol.tax_minor, ol.net_minor, ol.unit_cost_minor)
            is distinct from
            (excluded.product_key, excluded.product_title, excluded.variant_title, excluded.sku, excluded.quantity,
             excluded.gross_minor, excluded.discount_minor, excluded.tax_minor, excluded.net_minor,
             case when v_keep then coalesce(ol.unit_cost_minor, excluded.unit_cost_minor) else excluded.unit_cost_minor end)
      returning (xmax = 0) into v_new;
      bump := case when v_new is null then 'lines_unchanged' when v_new then 'lines_new' else 'lines_updated' end;
      v_n := v_n || jsonb_build_object(bump, coalesce((v_n ->> bump)::int, 0) + 1);
      v_new := null;
    end loop;
    -- a line Shopify no longer lists for this order
    delete from public.order_lines ol
    where ol.workspace_id = v_ws and ol.order_id = v_ord and not (ol.line_key = any (v_keys));
    get diagnostics v_cnt = row_count;
    if v_cnt > 0 then
      v_n := v_n || jsonb_build_object('lines_removed', coalesce((v_n ->> 'lines_removed')::int, 0) + v_cnt);
    end if;
  end loop;

  update public.sync_runs r
  set stats = (select coalesce(jsonb_object_agg(k, coalesce((r.stats ->> k)::int, 0) + coalesce((v_n ->> k)::int, 0)), '{}'::jsonb)
               from (select jsonb_object_keys(coalesce(r.stats, '{}'::jsonb) || v_n) k) keys)
  where r.id = p_run_id;
  return v_n;
end;
$$;
revoke all on function public.connector_ingest_lines(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.connector_ingest_lines(uuid, jsonb) to service_role;

-- ---------------------------------------------------------------- 3. product metrics
-- Kept orders placed in the period (IST), as in private.mis: not cancelled, RTO or returned.
-- cogs and gross profit are null for a product when any of its units has no cost,
-- so a margin is never overstated.
create or replace function private.mis_products(p_workspace_id uuid, p_from date, p_to date, p_channel text default null)
returns table (product_key text, title text, units bigint, net numeric, cogs numeric, gross_profit numeric,
               margin numeric, units_no_cost bigint, orders bigint)
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  perform private.require_permissions(p_workspace_id, array['finance.read','sales.read']);
  if p_channel is not null and p_channel not in ('shopify','offline','amazon','b2b') then
    raise exception 'unknown sales channel %', p_channel using errcode = '22023';
  end if;
  return query
  with lines as (
    select l.product_key, l.product_title, l.quantity, l.net_minor, l.unit_cost_minor, l.order_id, l.updated_at
    from public.order_lines l
    join public.orders o on o.workspace_id = l.workspace_id and o.id = l.order_id
    where l.workspace_id = p_workspace_id
      and (o.placed_at at time zone 'Asia/Kolkata')::date between p_from and p_to
      and o.status not in ('cancelled','rto','returned')
      and (p_channel is null or o.sales_channel = p_channel)
      and l.quantity > 0
  ), agg as (
    select x.product_key,
           (array_agg(x.product_title order by x.updated_at desc))[1] as title,
           sum(x.quantity)::bigint as units,
           sum(x.net_minor)::numeric as net,
           sum(x.unit_cost_minor * x.quantity)::numeric as cost_known,
           (sum(x.quantity) filter (where x.unit_cost_minor is null))::bigint as no_cost,
           count(distinct x.order_id)::bigint as orders
    from lines x group by x.product_key
  )
  select a.product_key, a.title, a.units, a.net,
         case when coalesce(a.no_cost, 0) = 0 then a.cost_known end,
         case when coalesce(a.no_cost, 0) = 0 then a.net - a.cost_known end,
         case when coalesce(a.no_cost, 0) = 0 and a.net > 0 then round((a.net - a.cost_known) / a.net, 4) end,
         coalesce(a.no_cost, 0), a.orders
  from agg a
  order by a.net desc, a.title;
end;
$$;

-- How much of the period's MIS net revenue the products explain, and the two parts that
-- are not split by product:
--   net_without_lines  net revenue of kept orders with no product details (synced before
--                      product details were read, CSV imports, more lines than one query reads)
--   order_level        on orders with product details, the order's net revenue less its
--                      products' (GST or discounts on shipping); negative when GST on
--                      shipping makes the order's net lower than its products'
-- net_revenue = net_by_product + net_without_lines + order_level.
create or replace function private.mis_product_coverage(p_workspace_id uuid, p_from date, p_to date, p_channel text default null)
returns table (kept_orders bigint, orders_with_lines bigint, net_revenue numeric, net_by_product numeric,
               net_without_lines numeric, order_level numeric)
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  perform private.require_permissions(p_workspace_id, array['finance.read','sales.read']);
  if p_channel is not null and p_channel not in ('shopify','offline','amazon','b2b') then
    raise exception 'unknown sales channel %', p_channel using errcode = '22023';
  end if;
  return query
  with kept as (
    select o.id, o.gross_minor - o.discount_minor - o.tax_minor as net
    from public.orders o
    where o.workspace_id = p_workspace_id
      and (o.placed_at at time zone 'Asia/Kolkata')::date between p_from and p_to
      and o.status not in ('cancelled','rto','returned')
      and (p_channel is null or o.sales_channel = p_channel)
  ), per as (
    select l.order_id, sum(l.net_minor) as net
    from public.order_lines l
    where l.workspace_id = p_workspace_id and l.order_id in (select k.id from kept k)
    group by l.order_id
  )
  select count(*)::bigint,
         count(p.order_id)::bigint,
         coalesce(sum(k.net), 0)::numeric,
         coalesce(sum(p.net), 0)::numeric,
         coalesce(sum(k.net) filter (where p.order_id is null), 0)::numeric,
         coalesce(sum(k.net - p.net) filter (where p.order_id is not null), 0)::numeric
  from kept k left join per p on p.order_id = k.id;
end;
$$;

revoke all on function private.mis_products(uuid, date, date, text) from public, anon;
revoke all on function private.mis_product_coverage(uuid, date, date, text) from public, anon;
grant execute on function private.mis_products(uuid, date, date, text) to authenticated, service_role;
grant execute on function private.mis_product_coverage(uuid, date, date, text) to authenticated, service_role;

insert into public.metric_definitions (key, name, description, unit, dimensions, required_permission, version, sql_template) values
('mis_products', 'Sales and margin by product',
 'Per product, kept orders placed in the period: units, net revenue (after discounts, before GST), cost of goods at Shopify cost per item, gross profit and margin. Cost, profit and margin are empty for a product when any unit has no cost.',
 'money', '{product,channel}', 'finance.read', 1,
 $q$select p.product_key, p.title, p.units, p.net, p.cogs, p.gross_profit, p.margin, p.units_no_cost, p.orders from private.mis_products(:workspace_id, :from, :to, :channel) p$q$),
('mis_product_coverage', 'Product coverage of net revenue',
 'Kept orders in the period, how many have product details, MIS net revenue, the part split by product, net revenue of orders without product details, and order-level amounts on orders with them (GST or discounts on shipping).',
 'money', '{channel}', 'finance.read', 1,
 $q$select c.kept_orders, c.orders_with_lines, c.net_revenue, c.net_by_product, c.net_without_lines, c.order_level from private.mis_product_coverage(:workspace_id, :from, :to, :channel) c$q$);
