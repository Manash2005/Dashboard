-- 20261224000500 Orders page: every order with its items, like Shopify's order list.
--
-- One read-only function and one metric (orders_list, sales.read). Nothing is written and no
-- existing row changes. Amounts are what the customer was charged, in minor units:
--   subtotal = gross (items at their price, incl. GST when prices include it, before discounts)
--   total    = subtotal - discount + shipping charged    (Shopify's order total)
-- The order's GST is shown as included in the total. Margins and costs are not here: they
-- stay in the MIS (finance.read). Courier and tracking show only to users who can read
-- shipments (logistics.read), through shipments' own RLS.

create or replace function private.orders_list(p_workspace_id uuid, p_from date, p_to date, p_channel text default null)
returns table (order_name text, placed_at text, channel text, status text, payment_mode text, customer text,
               subtotal bigint, discount bigint, shipping bigint, tax bigint, total bigint, refunded bigint,
               item_count bigint, items jsonb, discount_codes text, courier text, awb text, delivery_status text,
               ship_state text)
language plpgsql stable security invoker
set search_path = ''
as $$
begin
  perform private.require_permissions(p_workspace_id, array['sales.read']);
  if p_channel is not null and p_channel not in ('shopify','offline','amazon','b2b') then
    raise exception 'unknown sales channel %', p_channel using errcode = '22023';
  end if;
  return query
  select o.external_id,
         to_char(o.placed_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD"T"HH24:MI'),
         o.sales_channel, o.status, o.payment_mode,
         case when o.is_first_order then 'new' when o.is_first_order = false then 'returning' end,
         o.gross_minor, o.discount_minor, o.shipping_charged_minor, o.tax_minor,
         o.gross_minor - o.discount_minor + o.shipping_charged_minor,
         (select sum(r.amount_minor)::bigint from public.order_refunds r
           where r.workspace_id = p_workspace_id and r.order_id = o.id),
         coalesce(l.units, 0), coalesce(l.items, '[]'::jsonb),
         nullif(array_to_string(e.discount_codes, ', '), ''),
         s.courier, s.awb, s.status, e.ship_state
  from public.orders o
  left join lateral (
    select sum(ol.quantity)::bigint units,
           jsonb_agg(jsonb_build_object(
             'title', ol.product_title, 'variant', ol.variant_title, 'sku', ol.sku, 'qty', ol.quantity,
             'price', case when ol.quantity > 0 then round(ol.gross_minor::numeric / ol.quantity) end,
             'gross', ol.gross_minor, 'discount', ol.discount_minor)
             order by ol.gross_minor desc, ol.product_title) items
    from public.order_lines ol
    where ol.workspace_id = p_workspace_id and ol.order_id = o.id
  ) l on true
  left join public.order_extras e on e.workspace_id = p_workspace_id and e.order_id = o.id
  left join lateral (
    select string_agg(distinct sh.courier, ', ') courier, string_agg(sh.awb, ', ' order by sh.created_at) awb,
           (array_agg(sh.status order by sh.created_at desc))[1] status
    from public.shipments sh
    where sh.workspace_id = p_workspace_id and sh.order_id = o.id
  ) s on true
  where o.workspace_id = p_workspace_id
    and (o.placed_at at time zone 'Asia/Kolkata')::date between p_from and p_to
    and (p_channel is null or o.sales_channel = p_channel)
  order by o.placed_at desc, o.external_id desc
  limit 2000;
end;
$$;

revoke all on function private.orders_list(uuid, date, date, text) from public, anon;
grant execute on function private.orders_list(uuid, date, date, text) to authenticated, service_role;

insert into public.metric_definitions (key, name, description, unit, dimensions, required_permission, version, sql_template) values
('orders_list', 'Orders',
 'Every order placed in the period (IST date), newest first, at most 2,000: order, date and time, channel, status, payment, new or returning customer, subtotal, discount, shipping, GST (included), total = subtotal - discount + shipping, refunded, items (title, variant, SKU, quantity, price), discount codes, courier, tracking number, delivery status and shipping state.',
 'count', '{order,channel}', 'sales.read', 1,
 $q$select x.order_name, x.placed_at, x.channel, x.status, x.payment_mode, x.customer, x.subtotal, x.discount, x.shipping, x.tax, x.total, x.refunded, x.item_count, x.items, x.discount_codes, x.courier, x.awb, x.delivery_status, x.ship_state from private.orders_list(:workspace_id, :from, :to, :channel) x$q$);
