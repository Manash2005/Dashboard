-- 20261224000200 One row per order for the MIS Orders table.
--
-- Metric mis_orders: every order placed in the period (IST), newest first, at most 2,000:
-- its channel, status, payment mode, products (from order_lines), net revenue
-- (gross - discount - GST), cost of goods and, for kept orders, gross profit and margin.
-- kept = not cancelled, RTO or returned: only kept orders count in the MIS.
-- Read-only and additive: nothing stored changes.

create or replace function private.mis_orders(p_workspace_id uuid, p_from date, p_to date, p_channel text default null)
returns table (order_name text, placed_on date, channel text, status text, payment_mode text, kept boolean,
               products text, units bigint, net numeric, cogs numeric, gross_profit numeric, margin numeric)
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  perform private.require_permissions(p_workspace_id, array['finance.read','sales.read']);
  if p_channel is not null and p_channel not in ('shopify','offline','amazon','b2b') then
    raise exception 'unknown sales channel %', p_channel using errcode = '22023';
  end if;
  return query
  select o.external_id,
         (o.placed_at at time zone 'Asia/Kolkata')::date,
         o.sales_channel,
         o.status,
         o.payment_mode,
         o.status not in ('cancelled','rto','returned'),
         l.products,
         l.units,
         (o.gross_minor - o.discount_minor - o.tax_minor)::numeric,
         o.cogs_minor::numeric,
         case when o.status not in ('cancelled','rto','returned') and o.cogs_minor is not null
              then (o.gross_minor - o.discount_minor - o.tax_minor - o.cogs_minor)::numeric end,
         case when o.status not in ('cancelled','rto','returned') and o.cogs_minor is not null
                   and o.gross_minor - o.discount_minor - o.tax_minor > 0
              then round((o.gross_minor - o.discount_minor - o.tax_minor - o.cogs_minor)::numeric
                         / (o.gross_minor - o.discount_minor - o.tax_minor), 4) end
  from public.orders o
  left join lateral (
    -- one entry per product (two variants of one product read "Mala × 3")
    select string_agg(p.title || case when p.qty > 1 then ' × ' || p.qty else '' end, ', '
                      order by p.net desc, p.title) as products,
           sum(p.qty)::bigint as units
    from (
      select (array_agg(x.product_title order by x.net_minor desc))[1] as title,
             sum(x.quantity) as qty, sum(x.net_minor) as net
      from public.order_lines x
      where x.workspace_id = o.workspace_id and x.order_id = o.id and x.quantity > 0
      group by x.product_key
    ) p
  ) l on true
  where o.workspace_id = p_workspace_id
    and (o.placed_at at time zone 'Asia/Kolkata')::date between p_from and p_to
    and (p_channel is null or o.sales_channel = p_channel)
  order by o.placed_at desc, o.external_id desc
  limit 2000;
end;
$$;
revoke all on function private.mis_orders(uuid, date, date, text) from public, anon;
grant execute on function private.mis_orders(uuid, date, date, text) to authenticated, service_role;

insert into public.metric_definitions (key, name, description, unit, dimensions, required_permission, version, sql_template) values
('mis_orders', 'Orders, one row each',
 'Every order placed in the period (newest first, at most 2,000): channel, status, payment, products, net revenue (gross - discount - GST), cost of goods, and gross profit and margin for kept orders.',
 'money', '{order,channel}', 'finance.read', 1,
 $q$select x.order_name, x.placed_on, x.channel, x.status, x.payment_mode, x.kept, x.products, x.units, x.net, x.cogs, x.gross_profit, x.margin from private.mis_orders(:workspace_id, :from, :to, :channel) x$q$);
