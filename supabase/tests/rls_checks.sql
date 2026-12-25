-- =============================================================================
-- Access and integrity checks against the seed data. Read-only: everything
-- runs in one transaction that is rolled back.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls_checks.sql
--
-- Any failure raises an exception starting with FAIL.
-- =============================================================================
begin;

create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims',
                    json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
create function pg_temp.ok(p_cond boolean, p_msg text) returns void language plpgsql as $$
begin
  if not coalesce(p_cond, false) then raise exception 'FAIL: %', p_msg; end if;
end;
$$;

-- One line of Acme's November P&L, run as the current role.
create function pg_temp.line(p_key text) returns numeric language sql as $$
  select (e ->> 'value')::numeric
  from jsonb_array_elements(public.run_metric('b0000000-0000-4000-8000-000000000001', 'pnl', '2026-11-01', '2026-11-30')) e
  where e ->> 'key' = p_key
$$;

-- ids from seed.sql
--   acme    b0000000-0000-4000-8000-000000000001
--   zenwear b0000000-0000-4000-8000-000000000002

set local role authenticated;

-- ---------------------------------------------------------------- founder (Acme)
select pg_temp.login('a0000000-0000-4000-8000-000000000101');
select pg_temp.ok((select count(*) from public.workspaces) = 1, 'founder sees exactly their workspace');
select pg_temp.ok((select count(*) from public.transactions) > 1000, 'founder reads the ledger');
select pg_temp.ok((select count(*) from public.transactions where workspace_id = 'b0000000-0000-4000-8000-000000000002') = 0,
                  'founder cannot read another tenant''s ledger');
select pg_temp.ok((select count(*) from public.audit_log) > 0, 'founder reads the audit log');
select pg_temp.ok((select count(*) from public.my_permissions('b0000000-0000-4000-8000-000000000001'))
                  = (select count(*) from public.permissions), 'founder holds every permission');
select pg_temp.ok((select count(*) from public.my_permissions('b0000000-0000-4000-8000-000000000002')) = 0,
                  'founder holds no permission in another workspace');
select pg_temp.ok((select count(*) from admin.workspaces) = 0, 'founder gets nothing from admin views');
select pg_temp.ok((select count(*) from public.activity_events
                   where user_id is distinct from 'a0000000-0000-4000-8000-000000000101') = 0,
                  'founder sees only their own sign-in events');
select pg_temp.ok((select count(*) from public.profiles) = 4, 'founder sees own + co-member profiles only');
-- MIS and Accounting (20261222000100)
select pg_temp.ok((select value from private.mis('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30') where key = 'net_revenue')
                  = pg_temp.line('net_revenue'), 'MIS net revenue equals the P&L net revenue');
select pg_temp.ok((select value from private.mis('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30') where key = 'sell_shipping')
                  = pg_temp.line('outward_shipping'), 'MIS shipping does not count courier invoices twice');
select pg_temp.ok((select count(*) from public.categories where system_key in ('g_selling','g_marketing','g_opex','g_stock','g_assets','g_money')) = 6,
                  'the MIS groups exist in the workspace');
select pg_temp.ok((select count(*) from public.stock_purchases where workspace_id = 'b0000000-0000-4000-8000-000000000002') = 0,
                  'founder cannot read another tenant''s stock purchases');
select pg_temp.ok((public.record_stock_purchase('b0000000-0000-4000-8000-000000000001', '2026-11-30', 'Supplier', 'INV-1',
                   11800, 1800, true, null, null, 'to_pay', null, 'rls-check-stock') ->> 'stock_minor')::bigint = 10000,
                  'a stock invoice with GST claimed saves the total less the GST as stock');
select pg_temp.ok((select count(*) from public.transactions where dedupe_key like 'rls-check-stock%' and payment_status = 'to_pay') = 2,
                  'the GST paid line is saved beside the stock line');
update public.transactions set payment_status = 'paid', paid_on = '2026-11-30' where dedupe_key = 'rls-check-stock';
select pg_temp.ok((select payment_status from public.transactions where dedupe_key = 'rls-check-stock-gst') = 'paid',
                  'marking a stock invoice paid marks its GST line paid too');
do $$ begin
  perform public.record_stock_purchase('b0000000-0000-4000-8000-000000000001', '2026-11-30', null, null, 100, 100, false, null, null, 'paid', null, 'rls-check-bad');
  raise exception 'FAIL: a stock invoice with GST of the whole total was saved';
exception when invalid_parameter_value then null;
end $$;
-- Products on each order (20261224000100)
select pg_temp.ok((select count(*) from public.order_lines where workspace_id = 'b0000000-0000-4000-8000-000000000002') = 0,
                  'founder cannot read another tenant''s order lines');
select pg_temp.ok((select net_revenue from private.mis_product_coverage('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30'))
                  = (select value from private.mis('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30') where key = 'net_revenue'),
                  'product coverage starts from the MIS net revenue');
select pg_temp.ok((select coalesce(sum(net), 0) from private.mis_products('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30'))
                  = (select net_by_product from private.mis_product_coverage('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30')),
                  'sales by product add up to the part of net revenue split by product');
-- One row per order (20261224000200)
select pg_temp.ok((select coalesce(sum(net), 0) from private.mis_orders('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30') where kept)
                  = (select value from private.mis('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30') where key = 'net_revenue'),
                  'the kept orders in the orders table add up to the MIS net revenue');
-- Order extras (20261224000300)
select pg_temp.ok((select count(*) from public.order_extras where workspace_id = 'b0000000-0000-4000-8000-000000000002')
                  + (select count(*) from public.order_taxes where workspace_id = 'b0000000-0000-4000-8000-000000000002')
                  + (select count(*) from public.order_refunds where workspace_id = 'b0000000-0000-4000-8000-000000000002') = 0,
                  'founder cannot read another tenant''s order extras, taxes or refunds');
select pg_temp.ok((select coalesce(sum(net), 0) from private.mis_payment_modes('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30'))
                  = (select value from private.mis('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30') where key = 'net_revenue'),
                  'COD and prepaid net revenue add up to the MIS net revenue');
select pg_temp.ok((select coalesce(sum(net), 0) from private.mis_customers('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30'))
                  = (select value from private.mis('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30') where key = 'net_revenue'),
                  'new and returning customers add up to the MIS net revenue');
select pg_temp.ok((select value from private.acc_gst('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30') where key = 'collected_total')
                  = (select value from private.mis('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30') where key = 'gst_collected'),
                  'GST collected in Accounting is the MIS GST collected');
select pg_temp.ok((select count(*) from private.mis_order_rows('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30'))
                  = (select count(*) from private.mis_orders('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30')),
                  'the orders table v2 has the same rows as v1');
select pg_temp.ok((select coalesce(sum(net), 0) from private.mis_regions('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30'))
                  = (select value from private.mis('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30') where key = 'net_revenue'),
                  'net revenue by state adds up to the MIS net revenue');
select pg_temp.ok((select count(*) from private.orders_list('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30'))
                  = (select count(*) from private.mis_orders('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30')),
                  'the Orders page lists the same orders as the MIS orders table');
select pg_temp.ok((select bool_and(total = subtotal - discount + shipping) from private.orders_list('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30')),
                  'every order total is subtotal - discount + shipping');
do $$ begin
  perform * from private.orders_list('b0000000-0000-4000-8000-000000000002', '2026-11-01', '2026-11-30');
  raise exception 'FAIL: a founder can list another tenant''s orders';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  perform public.connector_ingest_extras(gen_random_uuid(), '[]');
  raise exception 'FAIL: a signed-in user can call connector_ingest_extras';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  perform public.connector_ingest_lines(gen_random_uuid(), '[]');
  raise exception 'FAIL: a signed-in user can write order lines';
exception when insufficient_privilege then null;
end $$;

-- Store sessions and conversion (20261224000600). Sessions are written as the worker would
-- (service role); every storefront order of the period is marked as coming from "web",
-- one as a draft order (never counted).
reset role;
insert into public.store_sessions (workspace_id, source_id, day, sessions, cart_sessions, checkout_sessions, completed_sessions)
select s.workspace_id, s.id, d::date, 100, 10, 5, 2
from public.sources s, generate_series(date '2026-11-01', date '2026-11-30', interval '1 day') d
where s.kind = 'shopify' and s.workspace_id in ('b0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000002');
update public.order_extras e set order_source = 'web'
from public.orders o where o.workspace_id = e.workspace_id and o.id = e.order_id
  and o.workspace_id = 'b0000000-0000-4000-8000-000000000001' and o.placed_at >= '2026-10-25' and o.placed_at < '2026-12-05';
update public.order_extras e set order_source = 'shopify_draft_order'
where (e.workspace_id, e.order_id) = (select o.workspace_id, o.id from public.orders o
  where o.workspace_id = 'b0000000-0000-4000-8000-000000000001' and o.placed_at >= '2026-11-10' and o.placed_at < '2026-11-20'
  order by o.placed_at limit 1);
select pg_temp.login('a0000000-0000-4000-8000-000000000101');
set local role authenticated;
select pg_temp.ok((select count(*) from public.store_sessions where workspace_id = 'b0000000-0000-4000-8000-000000000002') = 0
                  and (select count(*) from public.store_sessions) = 30,
                  'founder reads their own store sessions only');
select pg_temp.ok((select (days, sessions, cart_sessions, completed_sessions) = (30, 3000, 300, 60)
                   from private.mis_conversion('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30')),
                  'conversion adds up the period''s sessions');
select pg_temp.ok((select store_orders from private.mis_conversion('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30'))
                  = (select count(*) from public.orders o join public.sources s on s.id = o.source_id and s.kind = 'shopify'
                     join public.order_extras e on e.workspace_id = o.workspace_id and e.order_id = o.id
                     where o.workspace_id = 'b0000000-0000-4000-8000-000000000001' and e.order_source = 'web'
                       and (o.placed_at at time zone 'Asia/Kolkata')::date between '2026-11-01' and '2026-11-30'),
                  'storefront orders are the store''s web orders of the period, without the draft order');
select pg_temp.ok((select order_rate = round(store_orders::numeric / sessions, 5)
                   from private.mis_conversion('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30')),
                  'orders per session is total orders / total sessions');
select pg_temp.ok((select sum(store_orders) from private.mis_conversion_daily('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30'))
                  = (select store_orders from private.mis_conversion('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30')),
                  'daily storefront orders add up to the period');
select pg_temp.ok((select store_orders from private.mis_conversion('b0000000-0000-4000-8000-000000000001', '2026-10-25', '2026-12-05'))
                  = (select store_orders from private.mis_conversion('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30')),
                  'orders on days without session data are not counted');
select pg_temp.ok((select days = 0 and order_rate is null
                   from private.mis_conversion('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30', 'amazon')),
                  'another sales channel has no store conversion');
do $$ begin
  perform * from private.mis_conversion('b0000000-0000-4000-8000-000000000002', '2026-11-01', '2026-11-30');
  raise exception 'FAIL: a founder can read another tenant''s conversion';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  perform public.connector_ingest_sessions(gen_random_uuid(), '[]');
  raise exception 'FAIL: a signed-in user can call connector_ingest_sessions';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  insert into public.store_sessions (workspace_id, source_id, day, sessions)
  select workspace_id, id, date '2026-12-01', 1 from public.sources where kind = 'shopify' limit 1;
  raise exception 'FAIL: a signed-in user wrote store sessions';
exception when insufficient_privilege then null;
end $$;

-- ---------------------------------------------------------------- employee: ops
select pg_temp.login('a0000000-0000-4000-8000-000000000102');
select pg_temp.ok((select count(*) from public.transactions) = 0, 'ops cannot read bank/ledger');
select pg_temp.ok((select count(*) from public.invoices) = 0, 'ops cannot read invoices');
select pg_temp.ok((select count(*) from public.audit_log) = 0, 'ops cannot read the audit log');
select pg_temp.ok((select count(*) from public.orders) > 0, 'ops reads orders');
select pg_temp.ok((select count(*) from public.shipments) > 0, 'ops reads shipments');
select pg_temp.ok(not exists (select 1 from public.my_permissions('b0000000-0000-4000-8000-000000000001') p
                              where p in ('finance.read','marketing.read','members.manage')),
                  'ops has no finance, marketing or member permissions');
select pg_temp.ok((select count(*) from public.stock_purchases) = 0, 'ops cannot read stock purchases');
do $$ begin
  perform public.record_stock_purchase('b0000000-0000-4000-8000-000000000001', '2026-11-30', null, null, 100, 0, false, null, null, 'paid', null, 'rls-check-ops');
  raise exception 'FAIL: ops recorded a stock purchase without finance access';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  perform * from private.mis('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30');
  raise exception 'FAIL: ops can run the MIS without finance access';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  perform * from private.mis_products('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30');
  raise exception 'FAIL: ops can see product margins without finance access';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  perform * from private.mis_orders('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30');
  raise exception 'FAIL: ops can see order margins without finance access';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  perform * from private.mis_payment_modes('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30');
  raise exception 'FAIL: ops can see COD vs prepaid revenue without finance access';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  perform * from private.acc_gst('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30');
  raise exception 'FAIL: ops can see GST without finance access';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  perform * from private.mis_regions('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30');
  raise exception 'FAIL: ops can see revenue by state without finance access';
exception when insufficient_privilege then null;
end $$;
do $$
begin
  insert into public.transactions (workspace_id, occurred_on, amount_minor, direction, dedupe_key)
  values ('b0000000-0000-4000-8000-000000000001', current_date, 100, 'out', 'rls-test-ops');
  raise exception 'FAIL: ops could insert a transaction';
exception when insufficient_privilege then null;
end $$;
do $$
declare n int;
begin
  update public.shipments set status = status where workspace_id = 'b0000000-0000-4000-8000-000000000001';
  get diagnostics n = row_count;
  perform pg_temp.ok(n > 0, 'ops can update shipments');
end $$;

-- ---------------------------------------------------------------- employee: accounts
select pg_temp.login('a0000000-0000-4000-8000-000000000103');
select pg_temp.ok((select count(*) from public.transactions) > 1000, 'accounts reads the ledger');
select pg_temp.ok((select count(*) from public.invoices) > 0, 'accounts reads invoices');
select pg_temp.ok((select count(*) from public.ai_suggestions) > 0, 'accounts reviews AI suggestions');
select pg_temp.ok(not exists (select 1 from public.my_permissions('b0000000-0000-4000-8000-000000000001') p
                              where p in ('marketing.read','members.manage','workspace.manage','sources.manage')),
                  'accounts has no marketing, member, workspace or source-management permissions');
do $$
declare n int;
begin
  update public.memberships set role = 'founder', employee_type_id = null
  where user_id = 'a0000000-0000-4000-8000-000000000103';
  get diagnostics n = row_count;
  perform pg_temp.ok(n = 0, 'an employee cannot promote themselves to founder');

  update public.sources set status = 'paused' where workspace_id = 'b0000000-0000-4000-8000-000000000001';
  get diagnostics n = row_count;
  perform pg_temp.ok(n = 0, 'accounts cannot change connected sources');
end $$;

-- ---------------------------------------------------------------- employee: other
select pg_temp.login('a0000000-0000-4000-8000-000000000104');
select pg_temp.ok((select count(*) from public.transactions) = 0, 'other cannot read the ledger');
select pg_temp.ok((select count(*) from public.orders) = 0, 'other cannot read orders');
select pg_temp.ok((select count(*) from public.dashboards) > 0, 'other reads dashboards');
select pg_temp.ok((select count(*) from public.widgets) > 0, 'other reads widgets');

-- ---------------------------------------------------------------- founder (ZenWear)
select pg_temp.login('a0000000-0000-4000-8000-000000000201');
select pg_temp.ok((select count(*) from public.transactions) > 0, 'zenwear founder reads own ledger');
select pg_temp.ok((select count(*) from public.transactions where workspace_id = 'b0000000-0000-4000-8000-000000000001') = 0,
                  'zenwear founder cannot read Acme');
select pg_temp.ok((select count(*) from public.profiles) = 1, 'zenwear founder sees no Acme profiles');
do $$
begin
  insert into public.transactions (workspace_id, occurred_on, amount_minor, direction, dedupe_key)
  values ('b0000000-0000-4000-8000-000000000001', current_date, 100, 'out', 'rls-test-cross');
  raise exception 'FAIL: a founder could write into another workspace';
exception when insufficient_privilege then null;
end $$;

-- ---------------------------------------------------------------- platform admin
select pg_temp.login('a0000000-0000-4000-8000-000000000001');
select pg_temp.ok((select count(*) from public.workspaces) = 0, 'admin reads no workspace rows directly');
select pg_temp.ok((select count(*) from public.transactions) = 0, 'admin reads no transactions');
select pg_temp.ok((select count(*) from public.invoices) = 0, 'admin reads no invoices');
select pg_temp.ok((select count(*) from public.audit_log) = 0, 'admin reads no tenant audit log');
select pg_temp.ok((select count(*) from public.sources) = 0, 'admin reads no source configs');
select pg_temp.ok((select count(*) from public.profiles) = 1, 'admin reads only own profile directly');
select pg_temp.ok((select count(*) from admin.workspaces) = 2, 'admin sees every workspace in admin.workspaces');
select pg_temp.ok((select count(*) from admin.users) = 6, 'admin sees every user in admin.users');
select pg_temp.ok((select count(*) from admin.sync_health) > 0, 'admin sees sync health');
select pg_temp.ok((select count(*) from admin.import_health) = 2, 'admin sees import health');
select pg_temp.ok((select count(*) from public.activity_events) > 600, 'admin reads all activity events');
select pg_temp.ok((select count(distinct user_id) from public.activity_events where event_type = 'auth.login') = 6,
                  'admin sees logins of every user');
do $$
begin
  insert into public.workspaces (name, slug, created_by)
  values ('Admin Co', 'admin-co', 'a0000000-0000-4000-8000-000000000001');
  raise exception 'FAIL: platform admin could create a workspace';
exception when insufficient_privilege then null;
end $$;

-- ---------------------------------------------------------------- metric RPC
select pg_temp.login('a0000000-0000-4000-8000-000000000101');
select pg_temp.ok(
  (public.run_metric('b0000000-0000-4000-8000-000000000001', 'expenses_total', '2026-11-01', '2026-11-30') -> 0 ->> 'value')::numeric
  = (select sum((e ->> 'value')::numeric) from jsonb_array_elements(
       public.run_metric('b0000000-0000-4000-8000-000000000001', 'expenses_by_category', '2026-11-01', '2026-11-30')) e),
  'category breakdown adds up to total expenses');
select pg_temp.ok((select count(*) from public.run_metric_monthly('b0000000-0000-4000-8000-000000000001', 'revenue', '2026-06-01', '2026-11-01')) = 6,
                  'monthly series returns one row per month');
do $$
begin
  perform public.run_metric('b0000000-0000-4000-8000-000000000002', 'revenue', '2026-11-01', '2026-11-30');
  raise exception 'FAIL: a founder ran a metric on another workspace';
exception when insufficient_privilege then null;
end $$;

select pg_temp.login('a0000000-0000-4000-8000-000000000102');
select pg_temp.ok(jsonb_array_length(public.run_metric('b0000000-0000-4000-8000-000000000001', 'rto_rate', '2026-11-01', '2026-11-30')) = 1,
                  'ops runs logistics metrics');
do $$
begin
  perform public.run_metric('b0000000-0000-4000-8000-000000000001', 'revenue', '2026-11-01', '2026-11-30');
  raise exception 'FAIL: ops ran a finance metric';
exception when insufficient_privilege then null;
end $$;

-- ---------------------------------------------------------------- channel P&L
select pg_temp.login('a0000000-0000-4000-8000-000000000101');
select pg_temp.ok(pg_temp.line('gmv') > 0, 'P&L has GMV');
select pg_temp.ok(pg_temp.line('net_revenue') = pg_temp.line('gmv') - pg_temp.line('discounts') - pg_temp.line('returns')
                  - pg_temp.line('cancellations') - pg_temp.line('gst'), 'net revenue bridges from GMV');
select pg_temp.ok(pg_temp.line('net_revenue') = (
    select sum(o.gross_minor - o.discount_minor - o.tax_minor) from public.orders o
    where o.workspace_id = 'b0000000-0000-4000-8000-000000000001'
      and (o.placed_at at time zone 'Asia/Kolkata')::date between '2026-11-01' and '2026-11-30'
      and o.status not in ('cancelled','rto','returned')),
  'net revenue equals kept orders net of discount and GST');
select pg_temp.ok(pg_temp.line('gross_profit') = pg_temp.line('net_revenue') - pg_temp.line('cogs'), 'gross profit');
select pg_temp.ok(pg_temp.line('cm1') = pg_temp.line('gross_profit') - pg_temp.line('outward_shipping') - pg_temp.line('travel_other'), 'CM1');
select pg_temp.ok(pg_temp.line('ebitda') = pg_temp.line('cm1') - pg_temp.line('marketing') - pg_temp.line('commissions')
                  - pg_temp.line('payment_gateway') - pg_temp.line('other_variable') - pg_temp.line('software'), 'EBITDA');
select pg_temp.ok(pg_temp.line('commissions') > 0 and pg_temp.line('other_variable') > 0,
                  'sub-categories roll up into their P&L line');
select pg_temp.ok((select sum((e ->> 'value')::numeric) from jsonb_array_elements(
                     public.run_metric('b0000000-0000-4000-8000-000000000001', 'net_revenue_by_channel', '2026-11-01', '2026-11-30')) e)
                  = pg_temp.line('net_revenue'), 'channels add up to net revenue');
select pg_temp.ok((select count(*) from jsonb_array_elements(
                     public.run_metric('b0000000-0000-4000-8000-000000000001', 'pnl', '2026-11-01', '2026-11-30', 'b2b')) e
                   where e ->> 'key' in ('ebitda','marketing')) = 0
                  and (select count(*) from jsonb_array_elements(
                     public.run_metric('b0000000-0000-4000-8000-000000000001', 'pnl', '2026-11-01', '2026-11-30', 'b2b')) e
                   where e ->> 'key' = 'cm1') = 1,
                  'a channel P&L stops at CM1');
select pg_temp.ok((select count(*) from public.run_metric_monthly('b0000000-0000-4000-8000-000000000001', 'revenue', '2026-06-01', '2026-11-01', 'amazon')) = 6,
                  'monthly series accepts a channel');
select pg_temp.ok((select sum((e ->> 'value')::numeric) from jsonb_array_elements(
                     public.run_metric('b0000000-0000-4000-8000-000000000001', 'pnl_monthly', '2026-10-15', '2026-11-10')) e
                   where e ->> 'key' = 'net_revenue')
                  = (select (e ->> 'value')::numeric from jsonb_array_elements(
                     public.run_metric('b0000000-0000-4000-8000-000000000001', 'pnl', '2026-10-15', '2026-11-10')) e
                   where e ->> 'key' = 'net_revenue'),
                  'monthly P&L bars add up to the P&L for a mid-month range');
select pg_temp.ok((select sum((e ->> 'value')::numeric) from jsonb_array_elements(
                     public.run_metric('b0000000-0000-4000-8000-000000000001', 'cash_monthly', '2026-10-15', '2026-11-10')) e)
                  = (select (e ->> 'value')::numeric from jsonb_array_elements(
                     public.run_metric('b0000000-0000-4000-8000-000000000001', 'cash_in_out', '2026-10-15', '2026-11-10')) e),
                  'monthly cash adds up to the period''s net cash flow');
do $$
begin
  perform public.run_metric('b0000000-0000-4000-8000-000000000001', 'pnl', '2026-11-01', '2026-11-30', 'x''; drop table t; --');
  raise exception 'FAIL: an unknown channel was accepted';
exception when invalid_parameter_value then null;
end $$;

select pg_temp.login('a0000000-0000-4000-8000-000000000103');
select pg_temp.ok(jsonb_array_length(public.run_metric('b0000000-0000-4000-8000-000000000001', 'pnl', '2026-11-01', '2026-11-30')) > 10,
                  'accounts reads the P&L');
select pg_temp.login('a0000000-0000-4000-8000-000000000102');
do $$
begin
  perform public.run_metric('b0000000-0000-4000-8000-000000000001', 'pnl', '2026-11-01', '2026-11-30');
  raise exception 'FAIL: ops read the P&L';
exception when insufficient_privilege then null;
end $$;
do $$
begin
  perform private.pnl('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30');
  raise exception 'FAIL: ops called the P&L function directly';
exception when insufficient_privilege then null;
end $$;
select pg_temp.login('a0000000-0000-4000-8000-000000000104');
do $$
begin
  perform private.pnl('b0000000-0000-4000-8000-000000000001', '2026-11-01', '2026-11-30');
  raise exception 'FAIL: an "other" employee called the P&L function';
exception when insufficient_privilege then null;
end $$;
select pg_temp.login('a0000000-0000-4000-8000-000000000101');

-- ---------------------------------------------------------------- founder edits the ledger
-- The in-app expense form, edit and delete, as the app sends them.
do $$
declare
  v_before numeric := pg_temp.line('commissions');
  v_cat    uuid;
  v_id     uuid;
  v_src    uuid;
  n        int;
begin
  select c.id into v_cat from public.categories c
  where c.workspace_id = 'b0000000-0000-4000-8000-000000000001' and c.name = 'Sales agent commission';

  insert into public.transactions (workspace_id, occurred_on, amount_minor, direction, category_id, category_status,
                                   description, created_via, dedupe_key, reconciliation_status, created_by, notes)
  values ('b0000000-0000-4000-8000-000000000001', '2026-11-20', 123456, 'out', v_cat, 'confirmed',
          'Test commission', 'manual', 'manual-rls-test', 'ignored', 'a0000000-0000-4000-8000-000000000101', 'from the form')
  returning id into v_id;
  perform pg_temp.ok(pg_temp.line('commissions') = v_before + 123456, 'a form expense moves its P&L line by its amount');

  update public.transactions set amount_minor = 100000, notes = 'corrected' where id = v_id;
  perform pg_temp.ok(pg_temp.line('commissions') = v_before + 100000, 'editing a manual expense moves the P&L');
  perform pg_temp.ok((select updated_by from public.transactions where id = v_id) = 'a0000000-0000-4000-8000-000000000101',
                     'an edit records who made it');
  perform pg_temp.ok(exists (select 1 from public.audit_log where entity_id = v_id and action = 'update'
                             and actor_id = 'a0000000-0000-4000-8000-000000000101'
                             and (before ->> 'amount_minor')::bigint = 123456 and (after ->> 'amount_minor')::bigint = 100000),
                     'an edit is in the audit log with before and after');

  begin
    update public.transactions set dedupe_key = 'other' where id = v_id;
    raise exception 'FAIL: a dedupe key was rewritten';
  exception when insufficient_privilege then null;
  end;

  select t.id into v_src from public.transactions t
  where t.workspace_id = 'b0000000-0000-4000-8000-000000000001' and t.created_via in ('import','connector') limit 1;
  begin
    update public.transactions set amount_minor = amount_minor + 1 where id = v_src;
    raise exception 'FAIL: the amount of an imported line was edited';
  exception when insufficient_privilege then null;
  end;
  update public.transactions set description = description where id = v_src;
  update public.transactions set notes = 'checked' where id = v_src;
  get diagnostics n = row_count;
  perform pg_temp.ok(n = 1, 'notes on an imported line can be edited');

  delete from public.transactions where id = v_id;
  get diagnostics n = row_count;
  perform pg_temp.ok(n = 1, 'founder deletes a transaction');
  perform pg_temp.ok(pg_temp.line('commissions') = v_before, 'deleting an expense takes it out of the P&L');
  perform pg_temp.ok(exists (select 1 from public.audit_log where entity_id = v_id and action = 'delete'),
                     'a delete is in the audit log');
  perform pg_temp.ok(exists (select 1 from public.deleted_transaction_keys
                             where workspace_id = 'b0000000-0000-4000-8000-000000000001' and dedupe_key = 'manual-rls-test'),
                     'a deleted line is remembered so syncs do not bring it back');
end $$;
select pg_temp.login('a0000000-0000-4000-8000-000000000102');
do $$
declare n int;
begin
  delete from public.transactions where workspace_id = 'b0000000-0000-4000-8000-000000000001';
  get diagnostics n = row_count;
  perform pg_temp.ok(n = 0, 'ops cannot delete ledger lines');
end $$;
select pg_temp.login('a0000000-0000-4000-8000-000000000101');

-- ---------------------------------------------------------------- anonymous
reset role;
select set_config('request.jwt.claims', '', true);
set local role anon;
select pg_temp.ok((select count(*) from public.transactions) = 0, 'anon reads nothing');
do $$
begin
  perform count(*) from admin.workspaces;
  raise exception 'FAIL: anon can query admin views';
exception when insufficient_privilege then null;
end $$;

-- ---------------------------------------------------------------- integrity (as owner)
reset role;

select pg_temp.ok(not exists (
  select 1 from information_schema.columns
  where table_schema = 'admin'
    and column_name ~ '(minor|amount|payload|description|credential|config|original_name|storage_path|^error$|^before$|^after$)'),
  'admin views expose no money, payloads, descriptions, file names, secrets or error text');

select pg_temp.ok(not exists (
  select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r','p') and not c.relrowsecurity),
  'RLS enabled on every public table, partitions included');

-- A connector (no signed-in user) may restate an imported line's amount.
do $$
declare n int;
begin
  update public.transactions set amount_minor = amount_minor + 1
  where id = (select id from public.transactions
              where workspace_id = 'b0000000-0000-4000-8000-000000000001' and created_via in ('import','connector') limit 1);
  get diagnostics n = row_count;
  perform pg_temp.ok(n = 1, 'a sync job can correct an imported amount');
end $$;

-- Connector ingestion (what api/app/sync calls with the service key).
select pg_temp.ok(not has_function_privilege('authenticated', 'public.connector_ingest(uuid, jsonb)', 'execute')
              and not has_function_privilege('anon', 'public.connector_ingest(uuid, jsonb)', 'execute')
              and not has_function_privilege('authenticated', 'public.connector_start_run(uuid)', 'execute')
              and not has_function_privilege('authenticated', 'public.connector_finish_run(uuid, text, text, text)', 'execute')
              and has_function_privilege('service_role', 'public.connector_ingest(uuid, jsonb)', 'execute'),
                  'only the service role can call the connector functions');
do $$
declare
  ws  constant uuid := 'b0000000-0000-4000-8000-000000000001';
  src uuid;
  run uuid;
  b   jsonb;
  r   jsonb;
  n   int;
  tx  record;
begin
  insert into public.sources (workspace_id, kind, display_name, credentials_ref)
  values (ws, 'shopify', 'Connector test store', 'SHOPIFY_TEST_TOKEN') returning id into src;
  insert into public.deleted_transaction_keys (workspace_id, dedupe_key) values (ws, 'conn-test:deleted');
  run := public.connector_start_run(src);

  b := jsonb_build_object(
    'raw', jsonb_build_array(jsonb_build_object('external_id', 'order/T-1', 'payload', '{"name":"#T-1","total":"1180.00"}'::jsonb)),
    'orders', jsonb_build_array(jsonb_build_object(
      'external_id', '#T-1', 'raw_external_id', 'order/T-1', 'placed_at', '2026-11-20T10:00:00+05:30',
      'gross_minor', 118000, 'discount_minor', 10000, 'tax_minor', 16475, 'payment_mode', 'cod', 'status', 'fulfilled',
      'sales_channel', 'b2b', 'cogs_minor', 40000)),
    'shipments', jsonb_build_array(jsonb_build_object(
      'courier', 'Velocity', 'awb', 'CONNTEST1', 'order_external_id', 'T-1', 'status', 'in_transit', 'freight_minor', 5000)),
    'transactions', jsonb_build_array(
      jsonb_build_object('dedupe_key', 'conn-test:fee', 'occurred_on', '2026-11-21', 'amount_minor', 2360,
                         'direction', 'out', 'category_key', 'payment_gateway_fees', 'description', 'Razorpay fees'),
      jsonb_build_object('dedupe_key', 'conn-test:deleted', 'occurred_on', '2026-11-21', 'amount_minor', 999,
                         'direction', 'out', 'category_key', 'payment_gateway_fees')));

  r := public.connector_ingest(run, b);
  perform pg_temp.ok((r->>'raw_new')::int = 1 and (r->>'orders_new')::int = 1 and (r->>'shipments_new')::int = 1
                     and (r->>'transactions_new')::int = 1 and (r->>'transactions_skipped_deleted')::int = 1,
                     'first batch lands: ' || r::text);
  perform pg_temp.ok((select o.raw_record_id is not null and o.sales_channel = 'b2b' and o.cogs_minor = 40000
                      from public.orders o where o.source_id = src and o.external_id = '#T-1'),
                     'order keeps its raw record, channel and cost');
  perform pg_temp.ok((select s.order_id is not null and s.courier = 'velocity' from public.shipments s
                      where s.workspace_id = ws and s.awb = 'CONNTEST1'), 'shipment links to the order without the #');
  perform pg_temp.ok((select t.category_status = 'rule' and t.created_via = 'connector' and t.source_id = src
                      from public.transactions t where t.workspace_id = ws and t.dedupe_key = 'conn-test:fee'),
                     'connector line is categorized by rule');
  perform pg_temp.ok(not exists (select 1 from public.transactions where workspace_id = ws and dedupe_key = 'conn-test:deleted'),
                     'a line a person deleted is not brought back');

  -- the same batch again changes nothing
  r := public.connector_ingest(run, b);
  perform pg_temp.ok(coalesce((r->>'raw_new')::int, 0) = 0 and (r->>'transactions_unchanged')::int = 1
                     and coalesce((r->>'transactions_new')::int, 0) = 0 and (r->>'orders_updated')::int = 1,
                     're-sending a batch is idempotent: ' || r::text);
  select count(*) into n from public.raw_records where source_id = src;
  perform pg_temp.ok(n = 1, 'raw payload stored once');

  -- a tracking update without freight: keeps the freight, marks the order RTO
  r := public.connector_ingest(run, jsonb_build_object('shipments', jsonb_build_array(jsonb_build_object(
         'courier', 'velocity', 'awb', 'CONNTEST1', 'status', 'rto'))));
  perform pg_temp.ok((select s.freight_minor = 5000 and s.status = 'rto' from public.shipments s
                      where s.workspace_id = ws and s.awb = 'CONNTEST1'), 'tracking update keeps freight');
  perform pg_temp.ok((select o.status = 'rto' from public.orders o where o.source_id = src and o.external_id = '#T-1'),
                     'RTO shipment marks its order RTO');
  -- a late store update and a stale tracking event do not undo it
  perform public.connector_ingest(run, b);
  perform pg_temp.ok((select o.status = 'rto' from public.orders o where o.source_id = src and o.external_id = '#T-1'),
                     'store "fulfilled" does not undo RTO');
  perform pg_temp.ok((select s.status = 'rto' from public.shipments s where s.workspace_id = ws and s.awb = 'CONNTEST1'),
                     'stale in-transit event does not undo RTO');
  perform public.connector_ingest(run, jsonb_build_object('shipments', jsonb_build_array(jsonb_build_object(
         'courier', 'velocity', 'awb', 'CONNTEST1', 'status', 'delivered'))));
  perform pg_temp.ok((select s.status = 'rto' from public.shipments s where s.workspace_id = ws and s.awb = 'CONNTEST1'),
                     'a later "delivered" does not undo RTO');

  -- a person recategorizes the line; the source then restates the amount
  update public.transactions set category_id = (select id from public.categories where workspace_id = ws and system_key = 'other_variable'),
         category_status = 'confirmed'
  where workspace_id = ws and dedupe_key = 'conn-test:fee';
  r := public.connector_ingest(run, jsonb_build_object('transactions', jsonb_build_array(
         jsonb_build_object('dedupe_key', 'conn-test:fee', 'occurred_on', '2026-11-21', 'amount_minor', 2400,
                            'direction', 'out', 'category_key', 'payment_gateway_fees'))));
  select * into tx from public.transactions where workspace_id = ws and dedupe_key = 'conn-test:fee';
  perform pg_temp.ok(tx.amount_minor = 2400 and tx.category_status = 'confirmed'
                     and tx.category_id = (select id from public.categories where workspace_id = ws and system_key = 'other_variable'),
                     'restated amount lands, the person''s category stays');

  -- an unknown category key leaves the line uncategorized
  r := public.connector_ingest(run, jsonb_build_object('transactions', jsonb_build_array(
         jsonb_build_object('dedupe_key', 'conn-test:unknown', 'occurred_on', '2026-11-21', 'amount_minor', 100,
                            'direction', 'in', 'category_key', 'no_such_category'))));
  perform pg_temp.ok((select category_id is null and category_status = 'uncategorized' from public.transactions
                      where workspace_id = ws and dedupe_key = 'conn-test:unknown'), 'unknown category key stays uncategorized');

  perform public.connector_finish_run(run, 'success');
  perform pg_temp.ok((select r2.status = 'success' and r2.finished_at is not null and (r2.stats->>'transactions_new')::int = 2
                      from public.sync_runs r2 where r2.id = run), 'run closes with running totals');
  perform pg_temp.ok((select last_synced_at is not null from public.sources where id = src), 'source shows last sync');
  begin
    perform public.connector_ingest(run, b);
    raise exception 'FAIL: ingest into a finished run';
  exception when object_not_in_prerequisite_state then null;
  end;
  -- a partial run keeps the old watermark so the next run refetches the window
  update public.sources set last_synced_at = '2026-11-01T00:00:00+05:30' where id = src;
  run := public.connector_start_run(src);
  perform public.connector_finish_run(run, 'partial', 'http_500', 'chunk 2 failed');
  perform pg_temp.ok((select last_synced_at = '2026-11-01T00:00:00+05:30' and status = 'error' from public.sources where id = src),
                     'a partial run does not move last_synced_at');
  run := public.connector_start_run(src);
  perform public.connector_finish_run(run, 'success');
  perform pg_temp.ok((select last_synced_at > '2026-11-01T00:00:00+05:30' and status = 'active' from public.sources where id = src),
                     'the next successful run moves it and clears the error');
  update public.sources set status = 'paused' where id = src;
  begin
    perform public.connector_start_run(src);
    raise exception 'FAIL: a paused source started a run';
  exception when object_not_in_prerequisite_state then null;
  end;
end $$;

do $$
begin
  insert into public.memberships (workspace_id, user_id, role, employee_type_id)
  select 'b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'employee', id
  from public.employee_types where code = 'other' and workspace_id is null;
  raise exception 'FAIL: platform admin was added to a workspace';
exception when insufficient_privilege then null;
end $$;

do $$
begin
  insert into public.platform_admins (user_id) values ('a0000000-0000-4000-8000-000000000103');
  raise exception 'FAIL: a workspace member became platform admin';
exception when insufficient_privilege then null;
end $$;

do $$
begin
  update public.memberships set role = 'employee',
         employee_type_id = (select id from public.employee_types where code = 'ops' and workspace_id is null)
  where user_id = 'a0000000-0000-4000-8000-000000000101';
  raise exception 'FAIL: the last founder was demoted';
exception when check_violation then null;
end $$;

do $$
begin
  insert into public.transactions (workspace_id, occurred_on, amount_minor, direction, category_id, category_status, dedupe_key)
  select 'b0000000-0000-4000-8000-000000000001', current_date, 100, 'out', c.id, 'confirmed', 'rls-test-fk'
  from public.categories c where c.workspace_id = 'b0000000-0000-4000-8000-000000000002' and c.system_key = 'food';
  raise exception 'FAIL: a transaction referenced another tenant''s category';
exception when foreign_key_violation then null;
end $$;

do $$
begin
  update public.raw_files set original_name = 'changed.xlsx';
  raise exception 'FAIL: raw_files was modified';
exception when raise_exception then
  if sqlerrm like 'FAIL%' then raise; end if;
end $$;

-- ---------------------------------------------------------------- one-click Shopify connection
set local role authenticated;
select pg_temp.login('a0000000-0000-4000-8000-000000000102');
do $$
begin
  perform public.shopify_connect_start('b0000000-0000-4000-8000-000000000001', 'acme-naturals.myshopify.com');
  raise exception 'FAIL: ops started a store connection';
exception when insufficient_privilege then null;
end $$;

select pg_temp.login('a0000000-0000-4000-8000-000000000101');
create temp table oauth_t (src uuid, ref text, st text);
do $$
declare
  ws constant uuid := 'b0000000-0000-4000-8000-000000000001';
  st text; st2 text; src uuid; src2 uuid; ref text;
begin
  begin
    perform public.shopify_connect_start(ws, 'evil.com/x.myshopify.com');
    raise exception 'FAIL: a non-Shopify address was accepted';
  exception when invalid_parameter_value then null;
  end;
  st := public.shopify_connect_start(ws, 'Acme-Naturals.myshopify.com');
  perform pg_temp.ok(length(st) = 48, 'start returns a random state');
  begin
    perform public.shopify_connect_finish(st, 'someone-else.myshopify.com', '{"access_token": "x"}');
    raise exception 'FAIL: a different store finished the connection';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.shopify_connect_finish('not-a-state', 'acme-naturals.myshopify.com', '{"access_token": "x"}');
    raise exception 'FAIL: an unknown state finished the connection';
  exception when insufficient_privilege then null;
  end;
  src := public.shopify_connect_finish(st, 'acme-naturals.myshopify.com',
           '{"access_token": "shpat_one", "refresh_token": "shprt_one", "scope": "read_orders,read_all_orders"}');
  perform pg_temp.ok(src = (select id from public.sources where workspace_id = ws and kind = 'shopify' and display_name = 'Shopify store'),
                     'connecting adopts the workspace''s existing Shopify source');
  select credentials_ref into ref from public.sources where id = src;
  perform pg_temp.ok((select ref like 'vault:%' and status = 'active' and config ->> 'shop' = 'acme-naturals.myshopify.com'
                             and config ->> 'connected_via' = 'oauth' from public.sources where id = src),
                     'the source points at a Vault secret and names the store');
  begin
    perform public.shopify_connect_finish(st, 'acme-naturals.myshopify.com', '{"access_token": "again"}');
    raise exception 'FAIL: a state was used twice';
  exception when insufficient_privilege then null;
  end;
  update public.sources set config = config || '{"reauth_required": true}' where id = src;
  perform pg_temp.ok((select (config ->> 'reauth_required')::boolean from public.sources where id = src),
                     'a source can be flagged for reconnecting');
  st2 := public.shopify_connect_start(ws, 'acme-naturals.myshopify.com');
  src2 := public.shopify_connect_finish(st2, 'acme-naturals.myshopify.com', '{"access_token": "shpat_two", "refresh_token": "shprt_two"}');
  perform pg_temp.ok(src2 = src and (select credentials_ref from public.sources where id = src) = ref,
                     'reconnecting the same store updates the same source and secret');
  perform pg_temp.ok((select not (config ? 'reauth_required') from public.sources where id = src),
                     'reconnecting clears the reconnect flag');
  insert into oauth_t values (src, ref, public.shopify_connect_start(ws, 'acme-naturals.myshopify.com'));
end $$;

do $$
begin
  perform count(*) from vault.decrypted_secrets;
  raise exception 'FAIL: a signed-in user read Vault';
exception when insufficient_privilege then null;
end $$;
do $$
begin
  perform public.connector_credentials((select src from oauth_t));
  raise exception 'FAIL: a signed-in user read connector credentials';
exception when insufficient_privilege then null;
end $$;

-- another user cannot finish the founder's connection
select pg_temp.login('a0000000-0000-4000-8000-000000000201');
do $$
begin
  perform public.shopify_connect_finish((select st from oauth_t), 'acme-naturals.myshopify.com', '{"access_token": "x"}');
  raise exception 'FAIL: another user finished the founder''s connection';
exception when insufficient_privilege then null;
end $$;

reset role;
select set_config('request.jwt.claims', '', true);
select pg_temp.ok(not has_function_privilege('authenticated', 'public.connector_credentials(uuid)', 'execute')
              and not has_function_privilege('authenticated', 'public.connector_save_credentials(uuid, text)', 'execute')
              and has_function_privilege('service_role', 'public.connector_credentials(uuid)', 'execute')
              and has_function_privilege('anon', 'public.shopify_webhook(text, text, text, text)', 'execute')
              and not has_function_privilege('anon', 'public.shopify_connect_start(uuid, text)', 'execute'),
                  'credentials functions are for the worker only; the webhook is public but signed');
select pg_temp.ok(public.connector_credentials((select src from oauth_t))::jsonb ->> 'access_token' = 'shpat_two',
                  'the worker reads the latest tokens from Vault');
select public.connector_save_credentials((select src from oauth_t), '{"access_token": "shpat_three"}');
select pg_temp.ok(public.connector_credentials((select src from oauth_t))::jsonb ->> 'access_token' = 'shpat_three',
                  'the worker saves refreshed tokens');

-- an expired state is refused
update private.oauth_states set expires_at = now() - interval '1 minute' where state = (select st from oauth_t);
select pg_temp.login('a0000000-0000-4000-8000-000000000101');
do $$
begin
  perform public.shopify_connect_finish((select st from oauth_t), 'acme-naturals.myshopify.com', '{"access_token": "x"}');
  raise exception 'FAIL: an expired state finished the connection';
exception when insufficient_privilege then null;
end $$;
select set_config('request.jwt.claims', '', true);

-- webhooks: signed with the app's client secret (a test one when Vault has none)
do $$
declare
  ws  constant uuid := 'b0000000-0000-4000-8000-000000000001';
  src uuid := (select src from oauth_t);
  key text;
  body text;
  gid text := 'gid://shopify/Customer/4242';
  rr  uuid;
begin
  select decrypted_secret into key from vault.decrypted_secrets where name = 'shopify_client_secret';
  if key is null then
    perform vault.create_secret('rls-test-client-secret', 'shopify_client_secret');
    key := 'rls-test-client-secret';
  end if;

  -- a customer erasure request clears that customer's hash and raw payloads
  insert into public.raw_records (workspace_id, source_id, external_id, payload, payload_hash)
  values (ws, src, 'gid://shopify/Order/9001', jsonb_build_object('id', 'gid://shopify/Order/9001', 'customer', jsonb_build_object('id', gid)), 'h9001')
  returning id into rr;
  insert into public.orders (workspace_id, source_id, raw_record_id, external_id, placed_at, gross_minor, status, customer_key)
  values (ws, src, rr, '#9001', now(), 1000, 'placed', encode(extensions.digest(ws::text || ':' || gid, 'sha256'), 'hex'));

  body := '{"shop_domain":"acme-naturals.myshopify.com","customer":{"id":4242},"orders_to_redact":[9001]}';
  perform pg_temp.ok(not public.shopify_webhook('customers/redact', 'acme-naturals.myshopify.com', body, 'bm90LXRoZS1zaWduYXR1cmU='),
                     'a webhook with a wrong signature is refused');
  perform pg_temp.ok((select customer_key is not null from public.orders where source_id = src and external_id = '#9001'),
                     'and changes nothing');
  perform pg_temp.ok(public.shopify_webhook('customers/redact', 'acme-naturals.myshopify.com', body,
                       encode(extensions.hmac(convert_to(body, 'UTF8'), convert_to(key, 'UTF8'), 'sha256'), 'base64')),
                     'a signed webhook is accepted');
  perform pg_temp.ok((select customer_key is null and raw_record_id is null from public.orders where source_id = src and external_id = '#9001')
                     and not exists (select 1 from public.raw_records where id = rr),
                     'customers/redact removes the customer''s hash and raw payload');

  body := '{"id":1,"myshopify_domain":"acme-naturals.myshopify.com"}';
  perform public.shopify_webhook('app/uninstalled', 'acme-naturals.myshopify.com', body,
            encode(extensions.hmac(convert_to(body, 'UTF8'), convert_to(key, 'UTF8'), 'sha256'), 'base64'));
  perform pg_temp.ok((select status = 'disconnected' and credentials_ref is null from public.sources where id = src)
                     and not exists (select 1 from vault.secrets where id = substr((select ref from oauth_t), 7)::uuid),
                     'app/uninstalled disconnects the source and deletes its tokens');
end $$;

-- one sync at a time per source
do $$
declare src uuid; r uuid;
begin
  insert into public.sources (workspace_id, kind, display_name) values ('b0000000-0000-4000-8000-000000000001', 'velocity', 'Run guard test')
  returning id into src;
  r := public.connector_start_run(src);
  begin
    perform public.connector_start_run(src);
    raise exception 'FAIL: two syncs ran at once';
  exception when object_in_use then null;
  end;
  update public.sync_runs set started_at = now() - interval '3 hours' where id = r;
  perform public.connector_start_run(src);
  perform pg_temp.ok((select status = 'failed' and error_code = 'abandoned' from public.sync_runs where id = r),
                     'a run stuck for hours is closed so the next can start');
end $$;

-- scheduled syncs: which sources are due, and "Sync now"
create temp table sched_t (name text primary key, id uuid);
grant select on sched_t to authenticated;
do $$
declare
  ws constant uuid := 'b0000000-0000-4000-8000-000000000001';
  v uuid;
begin
  insert into public.sources (workspace_id, kind, display_name, credentials_ref)
  values (ws, 'delhivery', 'Sched never ran', 'SCHED_A') returning id into v;
  insert into sched_t values ('never', v);

  insert into public.sources (workspace_id, kind, display_name, credentials_ref)
  values (ws, 'delhivery', 'Sched recent', 'SCHED_B') returning id into v;
  insert into public.sync_runs (workspace_id, source_id, started_at, finished_at, status)
  values (ws, v, now() - interval '30 minutes', now() - interval '29 minutes', 'success');
  insert into sched_t values ('recent', v);

  insert into public.sources (workspace_id, kind, display_name, credentials_ref, status)
  values (ws, 'delhivery', 'Sched failed long ago', 'SCHED_C', 'error') returning id into v;
  insert into public.sync_runs (workspace_id, source_id, started_at, finished_at, status, error_code)
  values (ws, v, now() - interval '4 hours', now() - interval '4 hours', 'failed', 'network');
  insert into sched_t values ('failed_old', v);

  insert into public.sources (workspace_id, kind, display_name, credentials_ref)
  values (ws, 'delhivery', 'Sched running', 'SCHED_D') returning id into v;
  insert into public.sync_runs (workspace_id, source_id, started_at, status)
  values (ws, v, now() - interval '10 minutes', 'running');
  insert into sched_t values ('running', v);

  insert into public.sources (workspace_id, kind, display_name, credentials_ref, status, config)
  values (ws, 'shopify', 'Sched reauth', 'SCHED_E', 'error', '{"reauth_required": true}') returning id into v;
  insert into sched_t values ('reauth', v);

  insert into public.sources (workspace_id, kind, display_name, credentials_ref)
  values (ws, 'bank_csv', 'Sched import only', 'SCHED_F') returning id into v;
  insert into sched_t values ('import_only', v);

  insert into public.sources (workspace_id, kind, display_name)
  values (ws, 'delhivery', 'Sched no credentials') returning id into v;
  insert into sched_t values ('no_creds', v);

  insert into public.sources (workspace_id, kind, display_name, credentials_ref, status)
  values (ws, 'delhivery', 'Sched paused', 'SCHED_G', 'paused') returning id into v;
  insert into sched_t values ('paused', v);
end $$;

create function pg_temp.due(p_name text) returns boolean language sql as $$
  select exists (select 1 from public.connector_due_sources(200) d join sched_t t on t.id = d.source_id where t.name = p_name)
$$;
select pg_temp.ok(pg_temp.due('never') and pg_temp.due('failed_old'),
                  'a source that never ran, or whose last run is older than its interval, is due');
select pg_temp.ok(not pg_temp.due('recent') and not pg_temp.due('running') and not pg_temp.due('reauth')
                  and not pg_temp.due('import_only') and not pg_temp.due('no_creds') and not pg_temp.due('paused'),
                  'recent, running, reconnect-needed, import-only, credential-less and paused sources are not due');
select pg_temp.ok(not exists (select 1 from public.connector_due_sources(200, array[(select id from sched_t where name = 'never')]) d
                              where d.source_id = (select id from sched_t where name = 'never')),
                  'the worker can exclude sources it is skipping');
select pg_temp.ok(not has_function_privilege('authenticated', 'public.connector_due_sources(int, uuid[])', 'execute')
              and has_function_privilege('service_role', 'public.connector_due_sources(int, uuid[])', 'execute')
              and not has_function_privilege('anon', 'public.source_request_sync(uuid)', 'execute'),
                  'only the worker lists due sources');

set local role authenticated;
select pg_temp.login('a0000000-0000-4000-8000-000000000102');
do $$
begin
  perform public.source_request_sync((select id from sched_t where name = 'recent'));
  raise exception 'FAIL: ops asked for a sync';
exception when insufficient_privilege then null;
end $$;
select pg_temp.login('a0000000-0000-4000-8000-000000000101');
select public.source_request_sync((select id from sched_t where name = 'recent'));
do $$
begin
  perform public.source_request_sync((select id from sched_t where name = 'import_only'));
  raise exception 'FAIL: an import-only source was queued';
exception when invalid_parameter_value then null;
end $$;
do $$
begin
  perform public.source_request_sync((select id from sched_t where name = 'reauth'));
  raise exception 'FAIL: a source waiting for reconnect was queued';
exception when invalid_parameter_value then null;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

select pg_temp.ok(pg_temp.due('recent') and (select requested from public.connector_due_sources(1)),
                  'Sync now makes a recent source due, ahead of the rest');
select pg_temp.ok(exists (select 1 from public.connector_due_sources(200, array[(select id from sched_t where name = 'recent')]) d
                          where d.source_id = (select id from sched_t where name = 'recent')),
                  'an excluded source still runs when the founder asks');
do $$
declare src uuid := (select id from sched_t where name = 'recent');
begin
  perform public.connector_finish_run(public.connector_start_run(src), 'success');
  perform pg_temp.ok(not pg_temp.due('recent'), 'the run that follows answers the request');
  update public.sources set config = (config - 'sync_requested_at') || '{"sync_every_minutes": 1}' where id = src;
  update public.sync_runs set started_at = now() - interval '20 minutes' where source_id = src;
  perform pg_temp.ok(pg_temp.due('recent'), 'a per-source interval applies, with a 15-minute floor');
  update public.sync_runs set started_at = now() - interval '10 minutes' where source_id = src;
  perform pg_temp.ok(not pg_temp.due('recent'), 'nothing syncs more often than every 15 minutes');
end $$;

-- sign-up: a new account names its company and becomes its founder
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, raw_app_meta_data, raw_user_meta_data,
                        created_at, updated_at, confirmation_token, email_change, email_change_token_new, recovery_token)
values ('00000000-0000-0000-0000-000000000000', 'a0000000-0000-4000-8000-000000000301', 'authenticated', 'authenticated',
        'newfounder@pilot.test', '', '{"provider":"email"}', '{"full_name":"New Founder"}', now(), now(), '', '', '', '');
set local role authenticated;
select pg_temp.login('a0000000-0000-4000-8000-000000000301');
create temp table signup_t (ws uuid);
grant all on signup_t to authenticated;
insert into signup_t select public.create_workspace('  Pilot Foods & Co.  ');
select pg_temp.ok((select name = 'Pilot Foods & Co.' and slug ~ '^pilot-foods-co-[0-9a-f]{6}$' from public.workspaces where id = (select ws from signup_t)),
                  'a new account creates its company');
select pg_temp.ok((select role = 'founder' and status = 'active' from public.memberships
                   where workspace_id = (select ws from signup_t) and user_id = 'a0000000-0000-4000-8000-000000000301'),
                  'and becomes its founder');
select pg_temp.ok('finance.read' in (select public.my_permissions((select ws from signup_t))),
                  'with the founder''s permissions');
select pg_temp.ok((select count(*) > 0 from public.categories where workspace_id = (select ws from signup_t)),
                  'and the standard categories');
do $$
begin
  perform public.create_workspace('   ');
  raise exception 'FAIL: a blank company name was accepted';
exception when invalid_parameter_value then null;
end $$;
select public.create_workspace('Second Co');
select public.create_workspace('Third Co');
do $$
begin
  perform public.create_workspace('Fourth Co');
  raise exception 'FAIL: one account created a fourth company';
exception when invalid_parameter_value then null;
end $$;

-- feedback: sent by members, read only by the platform admin
select public.send_feedback('The dashboard is great', '/dashboard', (select ws from signup_t));
do $$
begin
  perform public.send_feedback('x', null, 'b0000000-0000-4000-8000-000000000001');
  raise exception 'FAIL: feedback was filed under a company the sender is not in';
exception when insufficient_privilege then null;
end $$;
select pg_temp.ok(not exists (select 1 from public.feedback), 'users cannot read the feedback table');
do $$
begin
  perform public.admin_overview();
  raise exception 'FAIL: a founder opened the admin console';
exception when insufficient_privilege then null;
end $$;

select pg_temp.login('a0000000-0000-4000-8000-000000000001');
do $$
begin
  perform public.create_workspace('Admin Co');
  raise exception 'FAIL: the platform admin created a company';
exception when insufficient_privilege then null;
end $$;
do $$
declare o jsonb := public.admin_overview(); f uuid;
begin
  perform pg_temp.ok(jsonb_array_length(o -> 'workspaces') >= 3 and jsonb_array_length(o -> 'users') >= 6,
                     'the admin console lists companies and users');
  perform pg_temp.ok((o -> 'feedback' -> 0 ->> 'message') = 'The dashboard is great'
                     and (o -> 'feedback' -> 0 ->> 'email') = 'newfounder@pilot.test',
                     'the admin reads feedback with who sent it');
  perform pg_temp.ok(o::text !~* '(amount_minor|description|payload|credentials|"error":)',
                     'the admin console carries no amounts, descriptions, payloads, credentials or error text');
  f := (o -> 'feedback' -> 0 ->> 'id')::uuid;
  perform public.admin_set_feedback_status(f, 'done');
  perform pg_temp.ok((public.admin_overview() -> 'feedback' -> 0 ->> 'status') = 'done', 'the admin marks feedback done');
end $$;
reset role;
select set_config('request.jwt.claims', '', true);

-- Connecting a courier with a key (20261225000100)
set local role authenticated;
select pg_temp.login('a0000000-0000-4000-8000-000000000101');
do $$
declare
  ws constant uuid := 'b0000000-0000-4000-8000-000000000001';
  before int := (select count(*) from public.sources where workspace_id = ws);
  v uuid; v2 uuid; s public.sources; ref text;
begin
  v := public.courier_connect_key(ws, 'velocity', '  vel-key-0001  ');
  select * into s from public.sources where id = v;
  ref := s.credentials_ref;
  perform pg_temp.ok(s.kind = 'velocity' and s.status = 'active' and ref like 'vault:%'
                     and s.config ->> 'connected_via' = 'api_key' and s.config ->> 'key_hint' = '0001'
                     and s.config ? 'sync_requested_at', 'connecting a courier saves the key and queues the first sync');
  perform pg_temp.ok((select count(*) from public.sources where workspace_id = ws) = before,
                     'connecting adopts the source that so far held uploads');
  update public.sources set config = config || '{"reauth_required": true}' where id = v;
  v2 := public.courier_connect_key(ws, 'velocity', 'vel-key-0002');
  select * into s from public.sources where id = v;
  perform pg_temp.ok(v2 = v and s.credentials_ref = ref and not s.config ? 'reauth_required'
                     and s.config ->> 'key_hint' = '0002', 'a new key replaces the old one on the same source');
  begin
    perform public.courier_connect_key(ws, 'velocity', E'two\nlines-of-text');
    raise exception 'FAIL: a key with a line break was saved';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.courier_connect_key(ws, 'shopify', 'some-other-key');
    raise exception 'FAIL: a store was connected as a courier';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.courier_connect_key('b0000000-0000-4000-8000-000000000002', 'velocity', 'vel-key-0003');
    raise exception 'FAIL: a founder connected a courier to another workspace';
  exception when insufficient_privilege then null;
  end;
end $$;
select pg_temp.login('a0000000-0000-4000-8000-000000000103');   -- accounts: no sources.manage
do $$
begin
  perform public.courier_connect_key('b0000000-0000-4000-8000-000000000001', 'shadowfax', 'sfx-token-1');
  raise exception 'FAIL: an employee connected a courier';
exception when insufficient_privilege then null;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);
select pg_temp.ok(not has_function_privilege('anon', 'public.courier_connect_key(uuid, text, text)', 'execute'),
                  'connecting a courier needs a sign-in');
select pg_temp.ok(exists (select 1 from public.sources
                          where workspace_id = 'b0000000-0000-4000-8000-000000000001' and kind = 'velocity'
                            and public.connector_credentials(id) = 'vel-key-0002'),
                  'the worker reads the latest courier key');

-- An aggregator and the carrier it uses share one row per parcel, whoever reports it first
insert into public.shipments (workspace_id, courier, awb, status) values
  ('b0000000-0000-4000-8000-000000000001', 'delhivery', 'JOINTEST1', 'in_transit'),
  ('b0000000-0000-4000-8000-000000000001', 'velocity',  'JOINTEST2', 'in_transit'),
  ('b0000000-0000-4000-8000-000000000001', 'delhivery', 'JOINTEST3', 'in_transit');
insert into public.shipments (workspace_id, courier, awb, status) values
  ('b0000000-0000-4000-8000-000000000001', 'velocity',  'JOINTEST1', 'delivered'),
  ('b0000000-0000-4000-8000-000000000001', 'bluedart',  'JOINTEST2', 'delivered'),
  ('b0000000-0000-4000-8000-000000000001', 'bluedart',  'JOINTEST3', 'delivered'),
  ('b0000000-0000-4000-8000-000000000002', 'velocity',  'JOINTEST1', 'created')
on conflict (workspace_id, courier, awb) do update set status = excluded.status;
select pg_temp.ok((select string_agg(courier || ' ' || awb || ' ' || status, ', ' order by awb, courier) from public.shipments
                   where awb like 'JOINTEST%' and workspace_id = 'b0000000-0000-4000-8000-000000000001')
                  = 'delhivery JOINTEST1 delivered, velocity JOINTEST2 delivered, bluedart JOINTEST3 delivered, delhivery JOINTEST3 in_transit',
                  'an aggregator''s parcel is saved once; two ordinary couriers stay apart');

-- A courier's COD remittance report (20261225000200)
insert into public.shipments (workspace_id, courier, awb, status, delivered_at, cod_amount_minor) values
  ('b0000000-0000-4000-8000-000000000001', 'shadowfax', 'SFREMIT1', 'delivered', now(), 100000),
  ('b0000000-0000-4000-8000-000000000001', 'shadowfax', 'SFREMIT2', 'delivered', now(), 50000),
  ('b0000000-0000-4000-8000-000000000001', 'shadowfax', 'SFREMIT3', 'delivered', now(), null),
  ('b0000000-0000-4000-8000-000000000002', 'shadowfax', 'SFREMIT2', 'delivered', '2026-11-01T10:00Z', 70000);
set local role authenticated;
select pg_temp.login('a0000000-0000-4000-8000-000000000101');
do $$
declare
  ws constant uuid := 'b0000000-0000-4000-8000-000000000001';
  report constant jsonb := '[{"awb": "sfremit1 ", "remitted_on": "2026-11-10", "amount_minor": 100000},
                             {"awb": "SFREMIT3", "remitted_on": "2026-11-10", "amount_minor": 30000},
                             {"awb": "NOTOURS", "remitted_on": "2026-11-10", "amount_minor": null}]';
  a jsonb; b jsonb;
begin
  a := public.courier_remittance_import(ws, 'shadowfax', report, 'nov.csv');
  perform pg_temp.ok(not (a ->> 'saved')::boolean and (a ->> 'matched')::int = 2 and (a ->> 'unknown')::int = 1
                     and (a ->> 'newly_paid')::int = 2 and (a ->> 'newly_paid_minor')::int = 130000
                     and (a ->> 'awaiting_before_minor')::int - (a ->> 'awaiting_after_minor')::int = 100000
                     and not exists (select 1 from public.shipments where awb like 'SFREMIT%' and cod_remitted_at is not null),
                     'a remittance report is previewed without saving');
  b := public.courier_remittance_import(ws, 'shadowfax', report, 'nov.csv', true);
  perform pg_temp.ok((b ->> 'saved')::boolean and b - 'saved' = a - 'saved'
                     and (select string_agg(awb || ' ' || coalesce((cod_remitted_at at time zone 'Asia/Kolkata')::date::text, '-') || ' '
                                            || cod_amount_minor, ', ' order by awb)
                          from public.shipments where workspace_id = ws and awb like 'SFREMIT%')
                         = 'SFREMIT1 2026-11-10 100000, SFREMIT2 - 50000, SFREMIT3 2026-11-10 30000',
                     'saving it marks the parcels paid and fills a missing COD amount');
  a := public.courier_remittance_import(ws, 'shadowfax', report, 'nov.csv', true);
  perform pg_temp.ok((a ->> 'newly_paid')::int = 0 and not (a ->> 'saved')::boolean, 'the same report again changes nothing');
  begin
    perform public.courier_remittance_import(ws, 'shadowfax', '[{"awb": "SFREMIT2", "remitted_on": "2999-01-01"}]', null, true);
    raise exception 'FAIL: a payment date in the future was saved';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.courier_remittance_import('b0000000-0000-4000-8000-000000000002', 'shadowfax', report, null, true);
    raise exception 'FAIL: a founder changed another workspace''s courier payments';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
select set_config('request.jwt.claims', '', true);
select pg_temp.ok((select cod_remitted_at is null from public.shipments
                   where awb = 'SFREMIT2' and workspace_id = 'b0000000-0000-4000-8000-000000000002')
                  and (select count(*) from public.audit_log where action = 'cod_remittance_import') = 1,
                  'a remittance report stays in its workspace and is in the audit log');
select pg_temp.ok(not has_function_privilege('anon', 'public.courier_remittance_import(uuid, text, jsonb, text, boolean)', 'execute'),
                  'importing a remittance report needs a sign-in');

-- Estimated COD payouts, shipping quotes and wallet recharges (20261225000300)
select pg_temp.ok(private.add_business_days('2026-12-24', 2) = '2026-12-28' and private.add_business_days('2026-12-26', 2) = '2026-12-29',
                  'a payout is expected 2 business days after delivery');
insert into public.orders (workspace_id, source_id, external_id, placed_at, gross_minor, status, sales_channel)
select workspace_id, id, '#EST-1', '2020-06-10T10:00Z', 100000, 'delivered', 'shopify' from public.sources
where workspace_id = 'b0000000-0000-4000-8000-000000000001' and kind = 'shopify' limit 1;
insert into public.order_extras (workspace_id, order_id, ship_pincode)
select workspace_id, id, '110001' from public.orders where external_id = '#EST-1';
insert into public.shipments (workspace_id, order_id, courier, awb, status, delivered_at, cod_amount_minor, freight_minor)
select o.workspace_id, o.id, 'shadowfax', v.awb, 'delivered', '2020-06-15T10:00Z', 100000, v.freight
from public.orders o, (values ('SFEST1', null), ('SFEST2', 4700)) v(awb, freight) where o.external_id = '#EST-1';
select pg_temp.ok((select public.connector_save_estimates(id, '[{"pincode": "110001", "amount_minor": 5900}]') = 1
                   from public.sources where kind = 'shadowfax' and workspace_id = 'b0000000-0000-4000-8000-000000000001'),
                  'a quote is saved only for a parcel without a real charge');
select pg_temp.ok(not exists (select 1 from public.sources s, public.connector_estimates_due(s.id) d where d.pincode = '110001'),
                  'a priced pincode is not asked about again');
set local role authenticated;
select pg_temp.login('a0000000-0000-4000-8000-000000000101');
do $$
declare
  ws constant uuid := 'b0000000-0000-4000-8000-000000000001';
  today date := (now() at time zone 'Asia/Kolkata')::date;
  c record; pending bigint; src uuid;
begin
  perform pg_temp.ok((select value from private.mis(ws, '2020-06-01', '2020-06-30') where key = 'sell_shipping') = 10600
                     and (public.run_metric(ws, 'shipping_estimated', '2020-06-01', '2020-06-30') -> 0 ->> 'value')::int = 5900,
                     'the MIS counts a quote until there is a real charge, and says how much is estimated');
  select * into c from public.cod_payout_checks(ws) x where x.due_on = '2020-06-17';
  perform pg_temp.ok(c.parcels = 1 and c.amount_minor = 100000 and not c.asked_before,
                     'a payout counted as received is asked about; a parcel with real charges is not');
  pending := (public.run_metric(ws, 'cod_pending', today, today + 40) -> 0 ->> 'value')::bigint;
  perform public.cod_payout_answer(ws, c.shipment_ids, false);
  perform pg_temp.ok((public.run_metric(ws, 'cod_pending', today, today + 40) -> 0 ->> 'value')::bigint = pending + 100000
                     and (select cod_due_on = today + 2 from public.shipments where awb = 'SFEST1')
                     and not exists (select 1 from public.cod_payout_checks(ws) x where x.shipment_ids && c.shipment_ids),
                     'not come: back in COD awaiting for 2 days');
  perform pg_temp.ok(public.cod_payout_answer(ws, c.shipment_ids, true) = 0, 'an answer to a question no longer asked changes nothing');
  update public.shipments set cod_due_on = today where awb = 'SFEST1';
  perform pg_temp.ok((select x.asked_before from public.cod_payout_checks(ws) x where x.shipment_ids && c.shipment_ids),
                     'after 2 days it is asked again');
  perform public.cod_payout_answer(ws, c.shipment_ids, true);
  perform pg_temp.ok((select (cod_remitted_at at time zone 'Asia/Kolkata')::date = today from public.shipments where awb = 'SFEST1'),
                     'yes saves the date');
  select id into src from public.sources where workspace_id = ws and kind = 'shadowfax';
  -- a month's real spend (20261225000400): 4700 is SFEST2's own charge, 5900 SFEST1's quote
  perform public.courier_set_month_spend(src, '2020-06-01', 11800, true);
  perform pg_temp.ok((select value from private.mis(ws, '2020-06-01', '2020-06-30') where key = 'sell_shipping') = 4700 + 10000
                     and (select value from private.pnl(ws, '2020-06-01', '2020-06-30') where key = 'outward_shipping') = 14700
                     and (select freight from private.mis_couriers(ws, '2020-06-01', '2020-06-30') where courier = 'shadowfax') = 14700
                     and (public.run_metric(ws, 'shipping_estimated', '2020-06-01', '2020-06-30') -> 0 ->> 'value')::int = 0,
                     'a month''s real spend, before GST, replaces its estimates and keeps real charges');
  perform pg_temp.ok((select value from private.mis(ws, '2020-06-01', '2020-06-30', 'shopify') where key = 'sell_shipping') = 14700
                     and (select value from private.mis(ws, '2020-06-01', '2020-06-30', 'offline') where key = 'sell_shipping') = 0
                     and (select value from private.mis(ws, '2020-06-01', '2020-06-09') where key = 'sell_shipping') = 3000
                     and (select value from private.mis(ws, '2020-06-10', '2020-07-31') where key = 'sell_shipping') = 4700 + 7000,
                     'the spend counts for Online, and part of a month takes its share by days');
  perform public.courier_set_month_spend(src, '2020-07-01', 6500, false);
  perform pg_temp.ok((select value from private.mis(ws, '2020-07-01', '2020-07-31') where key = 'sell_shipping') = 6500,
                     'spend counts in a month without parcels');
  perform public.courier_set_month_spend(src, '2020-07-01', null, null);
  perform public.courier_set_month_spend(src, '2020-06-01', null, null);
  perform pg_temp.ok((select value from private.mis(ws, '2020-06-01', '2020-07-31') where key = 'sell_shipping') = 10600,
                     'removing the spend brings the estimates back');
  begin
    perform public.courier_set_month_spend(src, today, 100, true);
    raise exception 'FAIL: spend was saved for a month that has not ended';
  exception when invalid_parameter_value then null;
  end;
  begin
    insert into public.courier_month_spend (workspace_id, courier, month, entered_minor, includes_gst) values (ws, 'shadowfax', '2020-08-01', 1, false);
    raise exception 'FAIL: courier spend was written directly';
  exception when insufficient_privilege then null;
  end;
  perform public.courier_set_estimates(src, '560001', 0.5);
  perform pg_temp.ok((select config ->> 'pickup_pincode' = '560001' and config ? 'sync_requested_at' from public.sources where id = src)
                     and (select freight_estimate_minor is null from public.shipments where awb = 'SFEST1'),
                     'a new pickup pincode asks for new quotes');
  begin
    perform public.courier_set_estimates(src, '56001', 0.5);
    raise exception 'FAIL: a 5-digit pincode was saved';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.cod_payout_answer('b0000000-0000-4000-8000-000000000002', c.shipment_ids, true);
    raise exception 'FAIL: a founder answered for another workspace';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.ok((select private.mis_line(o.option_key) from public.categories k join private.category_options(ws) o on o.category_id = k.id
                      where k.workspace_id = ws and k.system_key = 'mm_courier_wallet') = 'mm_courier_wallet',
                     'a courier wallet recharge stays out of the MIS');
end $$;
reset role;
select set_config('request.jwt.claims', '', true);
select pg_temp.ok(not has_function_privilege('authenticated', 'public.connector_save_estimates(uuid, jsonb)', 'execute')
                  and not has_function_privilege('anon', 'public.cod_payout_answer(uuid, uuid[], boolean)', 'execute'),
                  'only the worker saves quotes, and answers need a sign-in');

-- Every built-in metric template compiles and runs against the seed (as the
-- founder, since cross-table figures check the caller's permissions).
select pg_temp.login('a0000000-0000-4000-8000-000000000101');
do $$
declare
  m record;
  q text;
begin
  for m in select key, sql_template from public.metric_definitions where workspace_id is null loop
    q := replace(m.sql_template, ':workspace_id', '''b0000000-0000-4000-8000-000000000001''::uuid');
    q := replace(q, ':channel',   'null::text');
    q := replace(q, ':prev_from', 'date ''2026-10-01''');
    q := replace(q, ':prev_to',   'date ''2026-10-31''');
    q := replace(q, ':from',      'date ''2026-11-01''');
    q := replace(q, ':to',        'date ''2026-11-30''');
    begin
      execute q;
    exception when others then
      raise exception 'FAIL: metric % does not run: %', m.key, sqlerrm;
    end;
  end loop;
end $$;

select set_config('request.jwt.claims', '', true);

-- Deleting a workspace removes all its data and nothing else.
delete from public.workspaces where id = 'b0000000-0000-4000-8000-000000000002';
select pg_temp.ok((select count(*) from public.transactions where workspace_id = 'b0000000-0000-4000-8000-000000000002') = 0,
                  'workspace delete cascades');
select pg_temp.ok((select count(*) from public.transactions where workspace_id = 'b0000000-0000-4000-8000-000000000001') > 1000,
                  'other workspaces untouched by delete');

select 'all access and integrity checks passed' as result;

rollback;
