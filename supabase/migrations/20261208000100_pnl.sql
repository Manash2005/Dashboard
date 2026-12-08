-- =============================================================================
-- 1100 Channel P&L (GMV to EBITDA), expense entry categories, transaction notes,
-- and a sales-channel parameter for run_metric.
--
-- Every line is computed here, in one place (private.pnl), and exposed through
-- metric definitions, so the app never adds numbers up itself.
--
-- P&L lines, in the founder's order:
--   GMV                      orders placed in the period (gross, before discount)
--   - Discounts              all orders
--   - Returns (RTO)          gross - discount of orders returned or RTO
--   - Cancellations          gross - discount of cancelled orders
--   - GST collected          tax on orders kept (not cancelled, returned or RTO)
--   = Net revenue            = sum over kept orders of (gross - discount - tax)
--   - COGS                   unit cost of kept orders (orders.cogs_minor)
--   = Gross profit
--   - Outward shipping       freight + RTO charges of those orders' shipments
--   - Travel, food and other ledger: travel, food, misc (form entries)
--   = CM1
--   - Marketing              ledger: Meta ads, Google ads, other marketing (form)
--   - Commissions            ledger: commissions and its sub-categories (form)
--   - Payment gateway        ledger: payment gateway fees (Razorpay)
--   - Other variable costs   ledger: other variable costs and sub-categories (form)
--   - Software bills         ledger: software and subscriptions
--   = EBITDA
-- Orders are dated by placed_at in India time; ledger lines by occurred_on.
-- With a sales channel chosen, only lines down to CM1 are returned: costs
-- below CM1 are not split by channel.
-- =============================================================================

-- ---------------------------------------------------------------- schema
alter table public.orders
  add column sales_channel text not null default 'shopify'
    check (sales_channel in ('shopify','offline','amazon','b2b')),
  add column cogs_minor bigint check (cogs_minor >= 0);
comment on column public.orders.sales_channel is
  'Where the sale happened: shopify (online store), offline (events), amazon, b2b. All are billed on Shopify.';
comment on column public.orders.cogs_minor is
  'Cost of goods for the order (Shopify inventory unit cost x quantity).';
create index orders_ws_channel_placed_idx on public.orders (workspace_id, sales_channel, placed_at);

alter table public.transactions add column notes text;

-- ---------------------------------------------------------------- categories
-- New parents for the in-app expense form. Founders add their own
-- sub-categories under them; the P&L rolls children up to the parent.
insert into public.categories (workspace_id, name, kind, system_key, sort_order)
select w.id, c.name, 'opex', c.system_key, c.ord
from public.workspaces w
cross join (values
  ('Marketing (other)',     'marketing_other', 245),
  ('Commissions',           'commissions',     255),
  ('Other variable costs',  'other_variable',  265)
) as c(name, system_key, ord)
on conflict do nothing;

create or replace function private.seed_workspace_defaults(p_workspace_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_dash uuid;
begin
  insert into public.categories (workspace_id, name, kind, system_key, sort_order)
  select p_workspace_id, c.name, c.kind, c.system_key, c.ord
  from (values
    ('Product sales',               'revenue',  'product_sales',          10),
    ('Shipping charged',            'revenue',  'shipping_charged',       20),
    ('Other income',                'revenue',  'other_income',           30),
    ('Product purchase',            'cogs',     'product_purchase',      110),
    ('Packaging',                   'cogs',     'packaging',             120),
    ('Inbound freight',             'cogs',     'inbound_freight',       130),
    ('Outbound shipping',           'opex',     'outbound_shipping',     210),
    ('RTO charges',                 'opex',     'rto_charges',           220),
    ('Ads (Meta)',                  'opex',     'ads_meta',              230),
    ('Ads (Google)',                'opex',     'ads_google',            240),
    ('Marketing (other)',           'opex',     'marketing_other',       245),
    ('Payment gateway fees',        'opex',     'payment_gateway_fees',  250),
    ('Commissions',                 'opex',     'commissions',           255),
    ('Software and subscriptions',  'opex',     'software',              260),
    ('Other variable costs',        'opex',     'other_variable',        265),
    ('Food and meals',              'opex',     'food',                  270),
    ('Travel',                      'opex',     'travel',                280),
    ('Salaries and contractors',    'opex',     'salaries',              290),
    ('Rent and utilities',          'opex',     'rent',                  300),
    ('Professional fees',           'opex',     'professional_fees',     310),
    ('Miscellaneous',               'opex',     'misc',                  320),
    ('GST paid',                    'tax',      'gst_paid',              410),
    ('Income tax',                  'tax',      'income_tax',            420),
    ('Owner funding',               'transfer', 'owner_funding',         510),
    ('Inter-account transfer',      'transfer', 'inter_account',         520),
    ('Refunds',                     'transfer', 'refunds',               530)
  ) as c(name, kind, system_key, ord)
  on conflict do nothing;

  if not exists (select 1 from public.dashboards d where d.workspace_id = p_workspace_id and d.is_default) then
    insert into public.dashboards (workspace_id, name, is_default)
    values (p_workspace_id, 'MIS overview', true)
    returning id into v_dash;

    insert into public.widgets (workspace_id, dashboard_id, type, metric_key, dimension, filters, options, position)
    values
      (p_workspace_id, v_dash, 'kpi',  'revenue',         null,       '{"date_range":"this_month"}', '{"compare_to":"previous_period"}', '{"x":0,"y":0,"w":3,"h":2}'),
      (p_workspace_id, v_dash, 'kpi',  'expenses_total',  null,       '{"date_range":"this_month"}', '{"compare_to":"previous_period"}', '{"x":3,"y":0,"w":3,"h":2}'),
      (p_workspace_id, v_dash, 'kpi',  'net_cash_flow',   null,       '{"date_range":"this_month"}', '{"compare_to":"previous_period"}', '{"x":6,"y":0,"w":3,"h":2}'),
      (p_workspace_id, v_dash, 'kpi',  'net_profit',      null,       '{"date_range":"this_month"}', '{"compare_to":"previous_period"}', '{"x":9,"y":0,"w":3,"h":2}'),
      (p_workspace_id, v_dash, 'line', 'net_cash_flow',   'month',    '{"date_range":"this_fy"}',    '{}',                                '{"x":0,"y":2,"w":6,"h":4}'),
      (p_workspace_id, v_dash, 'bar',  'expenses_total',  'category', '{"date_range":"this_month"}', '{"top_n":8,"compare_to":"previous_period"}', '{"x":6,"y":2,"w":6,"h":4}'),
      (p_workspace_id, v_dash, 'kpi',  'uncategorized_count', null,   '{"date_range":"this_month"}', '{}',                                '{"x":0,"y":6,"w":3,"h":2}'),
      (p_workspace_id, v_dash, 'kpi',  'unreconciled_count',  null,   '{"date_range":"this_month"}', '{}',                                '{"x":3,"y":6,"w":3,"h":2}');
  end if;
end;
$$;
revoke all on function private.seed_workspace_defaults(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- helpers
-- Raises (instead of returning a misleading zero) when the caller lacks any
-- of the permissions a cross-table figure reads.
create or replace function private.require_permissions(p_workspace_id uuid, p_permissions text[])
returns boolean
language plpgsql stable
set search_path = ''
as $$
declare p text;
begin
  foreach p in array p_permissions loop
    if not private.has_permission(p_workspace_id, p) then
      raise exception 'not permitted: % is needed for this figure', p using errcode = '42501';
    end if;
  end loop;
  return true;
end;
$$;

-- Each category with the system_key of its top-level parent, so founders'
-- own sub-categories roll up into the right P&L line.
create or replace function private.category_roots(p_workspace_id uuid)
returns table (category_id uuid, root_key text)
language sql stable security invoker
set search_path = ''
as $$
  with recursive t(id, root_key) as (
    select c.id, c.system_key from public.categories c
    where c.workspace_id = p_workspace_id and c.parent_id is null
    union all
    select c.id, t.root_key from public.categories c join t on c.parent_id = t.id
    where c.workspace_id = p_workspace_id
  )
  select id, root_key from t;
$$;

-- The P&L for one period. security invoker: row-level security applies.
create or replace function private.pnl(p_workspace_id uuid, p_from date, p_to date, p_channel text default null)
returns table (sort int, key text, value numeric)
language plpgsql stable security invoker
set search_path = ''
as $$
declare
  o record;
  l record;
  v_shipping numeric;
  v_net numeric; v_gp numeric; v_cm1 numeric; v_ebitda numeric;
begin
  perform private.require_permissions(p_workspace_id, array['finance.read','sales.read','logistics.read']);
  if p_channel is not null and p_channel not in ('shopify','offline','amazon','b2b') then
    raise exception 'unknown sales channel %', p_channel using errcode = '22023';
  end if;

  select coalesce(sum(x.gross_minor), 0)                                                              as gmv,
         coalesce(sum(x.discount_minor), 0)                                                           as discounts,
         coalesce(sum(x.gross_minor - x.discount_minor) filter (where x.status in ('rto','returned')), 0) as returns,
         coalesce(sum(x.gross_minor - x.discount_minor) filter (where x.status = 'cancelled'), 0)        as cancellations,
         coalesce(sum(x.tax_minor) filter (where x.kept), 0)                                          as gst,
         coalesce(sum(x.cogs_minor) filter (where x.kept), 0)                                         as cogs,
         count(*) filter (where x.kept)                                                               as orders
    into o
  from (
    select od.*, od.status not in ('cancelled','rto','returned') as kept
    from public.orders od
    where od.workspace_id = p_workspace_id
      and (od.placed_at at time zone 'Asia/Kolkata')::date between p_from and p_to
      and (p_channel is null or od.sales_channel = p_channel)
  ) x;

  select coalesce(sum(coalesce(s.freight_minor, 0) + coalesce(s.rto_charge_minor, 0)), 0) into v_shipping
  from public.shipments s
  join public.orders od on od.workspace_id = s.workspace_id and od.id = s.order_id
  where s.workspace_id = p_workspace_id
    and (od.placed_at at time zone 'Asia/Kolkata')::date between p_from and p_to
    and (p_channel is null or od.sales_channel = p_channel);

  select coalesce(sum(t.signed) filter (where r.root_key in ('travel','food','misc')), 0)                    as travel_other,
         coalesce(sum(t.signed) filter (where r.root_key in ('ads_meta','ads_google','marketing_other')), 0) as marketing,
         coalesce(sum(t.signed) filter (where r.root_key = 'commissions'), 0)                               as commissions,
         coalesce(sum(t.signed) filter (where r.root_key = 'payment_gateway_fees'), 0)                      as payment_gateway,
         coalesce(sum(t.signed) filter (where r.root_key = 'other_variable'), 0)                            as other_variable,
         coalesce(sum(t.signed) filter (where r.root_key = 'software'), 0)                                  as software
    into l
  from (
    select tr.category_id, case tr.direction when 'out' then tr.amount_minor else -tr.amount_minor end as signed
    from public.transactions tr
    where tr.workspace_id = p_workspace_id and tr.occurred_on between p_from and p_to and tr.category_id is not null
  ) t
  join private.category_roots(p_workspace_id) r on r.category_id = t.category_id;

  v_net := o.gmv - o.discounts - o.returns - o.cancellations - o.gst;
  v_gp  := v_net - o.cogs;
  v_cm1 := v_gp - v_shipping - case when p_channel is null then l.travel_other else 0 end;

  return query values
    (10, 'gmv', o.gmv::numeric),
    (20, 'discounts', o.discounts::numeric),
    (30, 'returns', o.returns::numeric),
    (40, 'cancellations', o.cancellations::numeric),
    (50, 'gst', o.gst::numeric),
    (60, 'net_revenue', v_net),
    (70, 'cogs', o.cogs::numeric),
    (80, 'gross_profit', v_gp),
    (90, 'outward_shipping', v_shipping);

  if p_channel is null then
    v_ebitda := v_cm1 - l.marketing - l.commissions - l.payment_gateway - l.other_variable - l.software;
    return query values
      (100, 'travel_other', l.travel_other),
      (110, 'cm1', v_cm1),
      (120, 'marketing', l.marketing),
      (130, 'commissions', l.commissions),
      (140, 'payment_gateway', l.payment_gateway),
      (150, 'other_variable', l.other_variable),
      (160, 'software', l.software),
      (170, 'ebitda', v_ebitda),
      (210, 'ebitda_margin', coalesce(v_ebitda / nullif(v_net, 0), 0));
  else
    return query values (110, 'cm1', v_cm1);
  end if;

  return query values
    (200, 'orders', o.orders::numeric),
    (201, 'aov', coalesce(v_net / nullif(o.orders, 0), 0)),
    (202, 'cm1_per_order', coalesce(v_cm1 / nullif(o.orders, 0), 0)),
    (203, 'gross_margin', coalesce(v_gp / nullif(v_net, 0), 0)),
    (204, 'cm1_margin', coalesce(v_cm1 / nullif(v_net, 0), 0));
end;
$$;

revoke all on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated, service_role;
-- internal: only the workspace trigger (security definer) may seed defaults
revoke all on function private.seed_workspace_defaults(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- run_metric with a channel
-- Replaced (not overloaded), so PostgREST never sees two candidates.
drop function public.run_metric_monthly(uuid, text, date, date);
drop function public.run_metric(uuid, text, date, date);

create function public.run_metric(
  p_workspace_id uuid,
  p_key          text,
  p_from         date,
  p_to           date,
  p_channel      text default null
)
returns jsonb
language plpgsql stable security invoker
set search_path = public
as $$
declare
  m        record;
  q        text;
  v_months int;
  v_result jsonb;
begin
  select d.sql_template, d.required_permission into m
  from public.metric_definitions d
  where d.key = p_key and d.is_active
    and (d.workspace_id = p_workspace_id or d.workspace_id is null)
  order by d.workspace_id nulls last, d.version desc
  limit 1;

  if not found then
    raise exception 'unknown metric %', p_key using errcode = 'P0002';
  end if;
  if not private.has_permission(p_workspace_id, m.required_permission) then
    raise exception 'not permitted to read metric %', p_key using errcode = '42501';
  end if;
  if p_channel is not null and p_channel not in ('shopify','offline','amazon','b2b') then
    raise exception 'unknown sales channel %', p_channel using errcode = '22023';
  end if;

  if p_from = date_trunc('month', p_from) and p_to + 1 = date_trunc('month', p_to + 1) then
    v_months := (extract(year from age(p_to + 1, p_from)) * 12 + extract(month from age(p_to + 1, p_from)))::int;
  end if;

  q := m.sql_template;
  q := replace(q, ':workspace_id', quote_literal(p_workspace_id) || '::uuid');
  q := replace(q, ':channel', coalesce(quote_literal(p_channel), 'null') || '::text');
  q := replace(q, ':prev_from', quote_literal(case when v_months is not null
         then (p_from - make_interval(months => v_months))::date
         else p_from - (p_to - p_from + 1) end) || '::date');
  q := replace(q, ':prev_to', quote_literal(p_from - 1) || '::date');
  q := replace(q, ':from', quote_literal(p_from) || '::date');
  q := replace(q, ':to', quote_literal(p_to) || '::date');

  execute format('select coalesce(jsonb_agg(to_jsonb(r)), ''[]''::jsonb) from (%s) r', q) into v_result;
  return v_result;
end;
$$;

create function public.run_metric_monthly(
  p_workspace_id uuid,
  p_key          text,
  p_first_month  date,
  p_last_month   date,
  p_channel      text default null
)
returns table (month date, value numeric)
language sql stable security invoker
set search_path = public
as $$
  select g::date,
         (public.run_metric(p_workspace_id, p_key, g::date, (g + interval '1 month - 1 day')::date, p_channel) -> 0 ->> 'value')::numeric
  from generate_series(date_trunc('month', p_first_month::timestamp),
                       date_trunc('month', p_last_month::timestamp),
                       interval '1 month') g
  order by 1;
$$;

revoke all on function public.run_metric(uuid, text, date, date, text) from public, anon;
revoke all on function public.run_metric_monthly(uuid, text, date, date, text) from public, anon;
grant execute on function public.run_metric(uuid, text, date, date, text) to authenticated, service_role;
grant execute on function public.run_metric_monthly(uuid, text, date, date, text) to authenticated, service_role;

-- ---------------------------------------------------------------- metrics
insert into public.metric_definitions (key, name, description, unit, dimensions, required_permission, sql_template) values
('pnl', 'P&L, GMV to EBITDA',
 'Every P&L line for the period (see migration 1100 for each definition). With a channel, lines down to CM1 only. Needs finance, sales and logistics read.',
 'money', '{channel}', 'finance.read',
 $q$select p.sort, p.key, p.value from private.pnl(:workspace_id, :from, :to, :channel) p order by p.sort$q$),

('pnl_monthly', 'P&L by month',
 'The P&L lines for each calendar month in the range.',
 'money', '{month,channel}', 'finance.read',
 $q$select m::date as month, p.sort, p.key, p.value
from generate_series(date_trunc('month', :from::timestamp), date_trunc('month', :to::timestamp), interval '1 month') m
cross join lateral private.pnl(:workspace_id, m::date, (m + interval '1 month - 1 day')::date, :channel) p
order by 1, 2$q$),

('net_revenue_by_channel', 'Net revenue by sales channel',
 'Net revenue (gross - discount - GST of kept orders) per month and sales channel.',
 'money', '{month,channel}', 'sales.read',
 $q$select date_trunc('month', (o.placed_at at time zone 'Asia/Kolkata'))::date as month, o.sales_channel as channel,
       sum(o.gross_minor - o.discount_minor - o.tax_minor) as value,
       count(*) as orders
from orders o
where o.workspace_id = :workspace_id
  and (o.placed_at at time zone 'Asia/Kolkata')::date between :from and :to
  and o.status not in ('cancelled','rto','returned')
group by 1, 2
order by 1, 2$q$),

('marketing_by_platform', 'Marketing by platform',
 'Spend (ledger), attributed revenue (net of discount and GST, kept orders) and new customers per platform: meta, google, other.',
 'money', '{platform}', 'marketing.read',
 $q$with roots as (select * from private.category_roots(:workspace_id)),
spend as (
  select case r.root_key when 'ads_meta' then 'meta' when 'ads_google' then 'google' else 'other' end as platform,
         sum(case t.direction when 'out' then t.amount_minor else -t.amount_minor end) as spend
  from transactions t join roots r on r.category_id = t.category_id
  where t.workspace_id = :workspace_id and t.occurred_on between :from and :to
    and r.root_key in ('ads_meta','ads_google','marketing_other')
  group by 1
),
rev as (
  select o.attributed_channel as platform,
         sum(o.gross_minor - o.discount_minor - o.tax_minor) filter (where o.status not in ('cancelled','rto','returned')) as revenue,
         count(*) filter (where o.is_first_order) as new_customers
  from orders o
  where o.workspace_id = :workspace_id
    and (o.placed_at at time zone 'Asia/Kolkata')::date between :from and :to
    and o.attributed_channel in ('meta','google')
  group by 1
)
select p.platform,
       coalesce(s.spend, 0) as spend,
       coalesce(r.revenue, 0) as revenue,
       coalesce(r.new_customers, 0) as new_customers,
       coalesce(r.revenue::numeric / nullif(s.spend, 0), 0) as roas,
       coalesce(s.spend::numeric / nullif(r.new_customers, 0), 0) as cac
from (values ('meta', 1), ('google', 2), ('other', 3)) p(platform, ord)
left join spend s on s.platform = p.platform
left join rev r on r.platform = p.platform
order by p.ord$q$),

('courier_performance', 'Courier performance',
 'Per courier: shipments dispatched, RTO rate, cost per shipment (freight + RTO charges) and COD awaiting remittance as of the end of the period.',
 'money', '{courier}', 'logistics.read',
 $q$select s.courier,
       count(*) filter (where (s.shipped_at at time zone 'Asia/Kolkata')::date between :from and :to) as shipments,
       coalesce(count(*) filter (where s.status = 'rto' and (s.shipped_at at time zone 'Asia/Kolkata')::date between :from and :to)::numeric
                / nullif(count(*) filter (where (s.shipped_at at time zone 'Asia/Kolkata')::date between :from and :to), 0), 0) as rto_rate,
       coalesce(sum(coalesce(s.freight_minor, 0) + coalesce(s.rto_charge_minor, 0))
                  filter (where (s.shipped_at at time zone 'Asia/Kolkata')::date between :from and :to)::numeric
                / nullif(count(*) filter (where (s.shipped_at at time zone 'Asia/Kolkata')::date between :from and :to), 0), 0) as cost_per_shipment,
       coalesce(sum(s.cod_amount_minor) filter (where s.status = 'delivered' and s.cod_amount_minor > 0
                  and (s.delivered_at at time zone 'Asia/Kolkata')::date <= :to
                  and (s.cod_remitted_at is null or (s.cod_remitted_at at time zone 'Asia/Kolkata')::date > :to)), 0) as cod_pending
from shipments s
where s.workspace_id = :workspace_id
group by s.courier
having count(*) filter (where (s.shipped_at at time zone 'Asia/Kolkata')::date between :from and :to) > 0
order by shipments desc$q$),

('cash_in_out', 'Cash in and out',
 'Money in and money out (excluding transfers) in the period, cash basis.',
 'money', '{month}', 'finance.read',
 $q$select coalesce(sum(t.amount_minor) filter (where t.direction = 'in'), 0) as cash_in,
       coalesce(sum(t.amount_minor) filter (where t.direction = 'out'), 0) as cash_out,
       coalesce(sum(case t.direction when 'in' then t.amount_minor else -t.amount_minor end), 0) as value
from transactions t left join categories c on c.id = t.category_id
where t.workspace_id = :workspace_id and t.occurred_on between :from and :to
  and c.kind is distinct from 'transfer'$q$);
