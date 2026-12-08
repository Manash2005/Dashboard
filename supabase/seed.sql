-- =============================================================================
-- TEST / DEMO DATA. LOCAL AND STAGING ONLY. NEVER RUN AGAINST PRODUCTION.
--
-- `supabase db reset` runs this after the migrations. `supabase db push`
-- (production) runs migrations only, so production starts with reference data
-- (permissions, employee types, metric definitions) and no tenants.
--
-- Deterministic: setseed() makes every run produce the same numbers, so
-- metric golden tests can assert exact values.
--
-- Test logins (password for all: Test@12345, local only):
--   admin@founderos.test      platform admin (developer), no company data
--   founder@acme.test         founder, Acme Naturals
--   ops@acme.test             employee / ops
--   accounts@acme.test        employee / accounts
--   intern@acme.test          employee / other
--   founder@zenwear.test      founder, ZenWear (second tenant, for isolation tests)
-- =============================================================================

begin;

select setseed(0.20261207);

-- -----------------------------------------------------------------------------
-- Users (auth.users -> trigger creates profiles + auth.signup events)
-- -----------------------------------------------------------------------------
create temp table seed_users (id uuid, email text, full_name text, created_days_ago int) on commit drop;
insert into seed_users values
  ('a0000000-0000-4000-8000-000000000001', 'admin@founderos.test',  'Dev Admin',    210),
  ('a0000000-0000-4000-8000-000000000101', 'founder@acme.test',     'Aarav Mehta',  200),
  ('a0000000-0000-4000-8000-000000000102', 'ops@acme.test',         'Priya Nair',   150),
  ('a0000000-0000-4000-8000-000000000103', 'accounts@acme.test',    'Rohan Gupta',  150),
  ('a0000000-0000-4000-8000-000000000104', 'intern@acme.test',      'Sara Khan',     40),
  ('a0000000-0000-4000-8000-000000000201', 'founder@zenwear.test',  'Kabir Shah',    90);

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token
)
select '00000000-0000-0000-0000-000000000000', u.id, 'authenticated', 'authenticated', u.email,
       extensions.crypt('Test@12345', extensions.gen_salt('bf')),
       now() - make_interval(days => u.created_days_ago),
       '{"provider":"email","providers":["email"]}',
       jsonb_build_object('full_name', u.full_name),
       now() - make_interval(days => u.created_days_ago), now(),
       '', '', '', ''
from seed_users u;

insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
select u.id::text, u.id,
       jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true),
       'email', now(), now()
from seed_users u;

insert into public.platform_admins (user_id, note)
values ('a0000000-0000-4000-8000-000000000001', 'Developer account for monitoring');

-- -----------------------------------------------------------------------------
-- Workspaces (trigger adds categories, default dashboard, founder membership)
-- -----------------------------------------------------------------------------
insert into public.workspaces (id, name, slug, plan, created_by, created_at) values
  ('b0000000-0000-4000-8000-000000000001', 'Acme Naturals Pvt Ltd', 'acme-naturals', 'pro',
   'a0000000-0000-4000-8000-000000000101', now() - interval '200 days'),
  ('b0000000-0000-4000-8000-000000000002', 'ZenWear', 'zenwear', 'free',
   'a0000000-0000-4000-8000-000000000201', now() - interval '90 days');

insert into public.memberships (workspace_id, user_id, role, employee_type_id, invited_by)
select 'b0000000-0000-4000-8000-000000000001', e.user_id, 'employee', et.id, 'a0000000-0000-4000-8000-000000000101'
from (values
  ('a0000000-0000-4000-8000-000000000102'::uuid, 'ops'),
  ('a0000000-0000-4000-8000-000000000103'::uuid, 'accounts'),
  ('a0000000-0000-4000-8000-000000000104'::uuid, 'other')
) as e(user_id, code)
join public.employee_types et on et.code = e.code and et.workspace_id is null;

-- A pending invitation (token is a fake hash)
insert into public.invitations (workspace_id, email, role, employee_type_id, token_hash, invited_by)
select 'b0000000-0000-4000-8000-000000000001', 'newhire@acme.test', 'employee', et.id,
       encode(extensions.digest('seed-invite-token', 'sha256'), 'hex'), 'a0000000-0000-4000-8000-000000000101'
from public.employee_types et where et.code = 'ops' and et.workspace_id is null;

-- Lookups used below
create function pg_temp.cat(p_ws uuid, p_key text) returns uuid language sql stable as
  $$ select id from public.categories where workspace_id = p_ws and system_key = p_key $$;
create function pg_temp.src(p_ws uuid, p_kind text) returns uuid language sql stable as
  $$ select id from public.sources where workspace_id = p_ws and kind = p_kind $$;
create function pg_temp.pm(p_ws uuid, p_name text) returns uuid language sql stable as
  $$ select id from public.payment_methods where workspace_id = p_ws and name = p_name $$;
create function pg_temp.ven(p_ws uuid, p_name text) returns uuid language sql stable as
  $$ select id from public.vendors where workspace_id = p_ws and name = p_name $$;

-- =============================================================================
-- ACME NATURALS: 6 months (2026-06-01 .. 2026-11-30) of D2C data
-- =============================================================================

insert into public.sources (workspace_id, kind, display_name, credentials_ref, config, last_synced_at, owner_name)
select 'b0000000-0000-4000-8000-000000000001', s.kind, s.name, s.cred, s.cfg::jsonb, timestamp '2026-11-30 23:00', 'Aarav Mehta'
from (values
  ('shopify',    'Shopify store',              'vault://test/acme/shopify',   '{"shop":"acme-naturals.myshopify.com"}'),
  ('razorpay',   'Razorpay + Magic Checkout',  'vault://test/acme/razorpay',  '{}'),
  ('shadowfax',  'Shadowfax',                  null,                          '{"mode":"csv"}'),
  ('delhivery',  'Delhivery',                  'vault://test/acme/delhivery', '{}'),
  ('velocity',   'Velocity',                   null,                          '{"mode":"csv"}'),
  ('meta_ads',   'Meta Ads',                   'vault://test/acme/meta',      '{"ad_account":"act_000000"}'),
  ('google_ads', 'Google Ads',                 'vault://test/acme/google',    '{}'),
  ('bank_csv',   'HDFC current account (CSV)', null,                          '{"bank":"hdfc"}'),
  ('workbook',   'Monthly MIS workbook',       null,                          '{}')
) as s(kind, name, cred, cfg);

insert into public.payment_methods (workspace_id, kind, name, masked_ref) values
  ('b0000000-0000-4000-8000-000000000001', 'bank',    'HDFC Current A/c',     'XXXX4821'),
  ('b0000000-0000-4000-8000-000000000001', 'gateway', 'Razorpay',             null),
  ('b0000000-0000-4000-8000-000000000001', 'card',    'ICICI Corporate Card', 'XXXX1190'),
  ('b0000000-0000-4000-8000-000000000001', 'upi',     'UPI',                  null),
  ('b0000000-0000-4000-8000-000000000001', 'cash',    'Petty cash',           null);

insert into public.vendors (workspace_id, name, gstin, aliases, default_category_id)
select 'b0000000-0000-4000-8000-000000000001', v.name, v.gstin, v.aliases::text[],
       pg_temp.cat('b0000000-0000-4000-8000-000000000001', v.cat)
from (values
  ('Shopify',                    null,              '{SHOPIFY* SUBSCRIPTION}',  'software'),
  ('Google Workspace',           null,              '{GOOGLE*WORKSPACE}',       'software'),
  ('Zoho Books',                 '29AAACZ4322M1Z5', '{ZOHO CORP}',              'software'),
  ('Meta Platforms',             null,              '{FACEBK *ADS}',            'ads_meta'),
  ('Google Ads',                 null,              '{GOOGLE*ADS}',             'ads_google'),
  ('Razorpay',                   '29AAGCR4375J1ZU', '{RAZORPAY SOFTWARE}',      'payment_gateway_fees'),
  ('Shadowfax',                  '29AAPCS9575E1ZR', '{SHADOWFAX TECH}',         'outbound_shipping'),
  ('Delhivery',                  '06AAPCS9575E1ZR', '{DELHIVERY LTD}',          'outbound_shipping'),
  ('Velocity',                   '27AAJCV1234K1Z2', '{VELOCITY EXPRESS}',       'outbound_shipping'),
  ('Herbal Roots Suppliers',     '24AAFFH1234L1Z9', '{HERBAL ROOTS}',           'product_purchase'),
  ('PackRight Packaging',        '29AAKFP5678Q1Z3', '{PACKRIGHT}',              'packaging'),
  ('Koramangala Offices LLP',    '29AAMFK9012R1Z1', '{KORAMANGALA OFFICES}',    'rent'),
  ('Sharma & Associates (CA)',   '29AAPFS3456T1Z7', '{SHARMA ASSOCIATES}',      'professional_fees'),
  ('BlueLine Inbound Logistics', '24AABCB7890U1Z4', '{BLUELINE}',               'inbound_freight'),
  ('Swiggy',                     null,              '{SWIGGY,BUNDL TECH}',      'food'),
  ('Uber',                       null,              '{UBER INDIA}',             'travel')
) as v(name, gstin, aliases, cat);

-- ---------------------------------------------------------------------------
-- Orders, shipments, checkouts
-- ---------------------------------------------------------------------------
create temp table t_orders on commit drop as
select row_number() over (order by d, n) as seq, d::date as day, n,
       random() as r_amt, random() as r_pay, random() as r_status, random() as r_chan,
       random() as r_new, random() as r_courier, random() as r_disc, random() as r_days
from generate_series(date '2026-06-01', date '2026-11-30', interval '1 day') d
cross join generate_series(1, 20) n
where n <= 8 + (abs(hashtext(d::text)) % 13);

alter table t_orders add column gross bigint, add column discount bigint, add column ship_chg bigint,
  add column pay text, add column status text, add column chan text, add column courier text;

update t_orders set
  gross    = (499 + floor(r_amt * 2500))::bigint * 100,
  pay      = case when r_pay < 0.62 then 'prepaid' else 'cod' end,
  chan     = case when r_chan < 0.45 then 'meta' when r_chan < 0.65 then 'google'
                  when r_chan < 0.85 then 'organic' else 'direct' end,
  courier  = case when r_courier < 0.5 then 'shadowfax' when r_courier < 0.85 then 'delhivery' else 'velocity' end,
  status   = case
               when day > date '2026-11-26' then case when r_status < 0.04 then 'cancelled' else 'fulfilled' end
               when r_status < 0.04 then 'cancelled'
               when r_status < 0.14 then 'rto'
               when r_status < 0.17 then 'returned'
               else 'delivered' end;
update t_orders set
  discount = case when r_disc < 0.3 then round(gross * 0.10)::bigint else 0 end,
  ship_chg = case when gross < 99900 then 4900 else 0 end;

insert into public.orders (workspace_id, source_id, external_id, placed_at, gross_minor, discount_minor,
                           tax_minor, shipping_charged_minor, payment_mode, status, customer_key,
                           is_first_order, attributed_channel)
select 'b0000000-0000-4000-8000-000000000001',
       pg_temp.src('b0000000-0000-4000-8000-000000000001', 'shopify'),
       '#' || (10000 + seq),
       (day + time '09:00' + n * interval '41 minutes') at time zone 'Asia/Kolkata',
       gross, discount, round((gross - discount) * 18.0 / 118)::bigint, ship_chg, pay, status,
       md5('acme-customer-' || (seq % 2300)), r_new < 0.42, chan
from t_orders;

insert into public.shipments (workspace_id, order_id, courier, awb, shipped_at, delivered_at, status,
                              freight_minor, cod_amount_minor, cod_remitted_at, rto_charge_minor)
select o.workspace_id, o.id, t.courier,
       upper(left(t.courier, 3)) || lpad(t.seq::text, 9, '0'),
       o.placed_at + interval '1 day',
       case when t.status in ('delivered','returned') then o.placed_at + make_interval(days => 3 + floor(t.r_days * 4)::int) end,
       case t.status when 'fulfilled' then 'in_transit' when 'rto' then 'rto' else 'delivered' end,
       (45 + floor(t.r_amt * 40))::bigint * 100,
       case when t.pay = 'cod' then t.gross - t.discount + t.ship_chg end,
       case when t.pay = 'cod' and t.status in ('delivered','returned')
             and o.placed_at + make_interval(days => 10 + floor(t.r_days * 4)::int) < timestamptz '2026-11-30'
            then o.placed_at + make_interval(days => 10 + floor(t.r_days * 4)::int) end,
       case when t.status = 'rto' then (40 + floor(t.r_amt * 30))::bigint * 100 end
from t_orders t
join public.orders o on o.workspace_id = 'b0000000-0000-4000-8000-000000000001' and o.external_id = '#' || (10000 + t.seq)
where t.status <> 'cancelled';

insert into public.checkouts (workspace_id, external_id, created_at_source, cart_value_minor, status, recovered_at, customer_key)
select 'b0000000-0000-4000-8000-000000000001', 'chk_' || lpad(row_number() over (order by d, n)::text, 6, '0'),
       (d + interval '10 hours' + n * interval '53 minutes') at time zone 'Asia/Kolkata',
       (399 + floor(r1 * 2800))::bigint * 100,
       case when r2 < 0.55 then 'abandoned' when r2 < 0.75 then 'recovered' else 'converted' end,
       case when r2 >= 0.55 and r2 < 0.75 then (d + interval '18 hours') at time zone 'Asia/Kolkata' end,
       md5('acme-checkout-' || n || d)
from generate_series(date '2026-06-01', date '2026-11-30', interval '1 day') d
cross join generate_series(1, 12) n
cross join lateral (select random() + 0 * n as r1, random() + 0 * n as r2) r
where n <= 5 + (abs(hashtext('chk' || d::text)) % 8);

-- ---------------------------------------------------------------------------
-- Ledger transactions
-- ---------------------------------------------------------------------------
create temp table t_tx (
  occurred_on date, amount bigint, direction text, cat text, vendor text, pm text,
  source text, descr text, ext_ref text, created_via text default 'connector'
) on commit drop;

-- Razorpay settlements (T+2) for prepaid orders, and gateway fees (2% + 18% GST)
insert into t_tx
select day + 2, sum(gross - discount + ship_chg), 'in', 'product_sales', 'Razorpay', 'HDFC Current A/c', 'razorpay',
       'Razorpay settlement ' || to_char(day, 'DD Mon'), 'setl_' || to_char(day, 'YYYYMMDD'), 'connector'
from t_orders where pay = 'prepaid' and status <> 'cancelled' and day + 2 <= date '2026-11-30'
group by day;

insert into t_tx
select day + 2, round(sum(gross - discount + ship_chg) * 0.0236)::bigint, 'out', 'payment_gateway_fees', 'Razorpay', 'Razorpay', 'razorpay',
       'Razorpay fees ' || to_char(day, 'DD Mon'), 'fee_' || to_char(day, 'YYYYMMDD'), 'connector'
from t_orders where pay = 'prepaid' and status <> 'cancelled' and day + 2 <= date '2026-11-30'
group by day;

-- Weekly COD remittances, freight and RTO charges per courier
insert into t_tx
select (date_trunc('week', s.cod_remitted_at) + interval '4 days')::date, sum(s.cod_amount_minor), 'in', 'product_sales',
       initcap(s.courier), 'HDFC Current A/c', s.courier,
       'COD remittance - ' || initcap(s.courier), upper(s.courier) || '-COD-' || to_char(date_trunc('week', s.cod_remitted_at), 'IYYYIW'), 'connector'
from public.shipments s
where s.workspace_id = 'b0000000-0000-4000-8000-000000000001' and s.cod_remitted_at is not null
  and (date_trunc('week', s.cod_remitted_at) + interval '4 days')::date <= date '2026-11-30'
group by s.courier, date_trunc('week', s.cod_remitted_at);

insert into t_tx
select (date_trunc('week', s.shipped_at) + interval '9 days')::date, sum(s.freight_minor), 'out', 'outbound_shipping',
       initcap(s.courier), 'HDFC Current A/c', s.courier,
       'Freight invoice - ' || initcap(s.courier), upper(s.courier) || '-FRT-' || to_char(date_trunc('week', s.shipped_at), 'IYYYIW'), 'connector'
from public.shipments s
where s.workspace_id = 'b0000000-0000-4000-8000-000000000001'
  and (date_trunc('week', s.shipped_at) + interval '9 days')::date <= date '2026-11-30'
group by s.courier, date_trunc('week', s.shipped_at);

insert into t_tx
select (date_trunc('week', s.shipped_at) + interval '9 days')::date, sum(s.rto_charge_minor), 'out', 'rto_charges',
       initcap(s.courier), 'HDFC Current A/c', s.courier,
       'RTO charges - ' || initcap(s.courier), upper(s.courier) || '-RTO-' || to_char(date_trunc('week', s.shipped_at), 'IYYYIW'), 'connector'
from public.shipments s
where s.workspace_id = 'b0000000-0000-4000-8000-000000000001' and s.rto_charge_minor is not null
  and (date_trunc('week', s.shipped_at) + interval '9 days')::date <= date '2026-11-30'
group by s.courier, date_trunc('week', s.shipped_at);

-- Daily ad spend
insert into t_tx
select d::date, ((3500 + floor(random() * 5500))::bigint) * 100, 'out', 'ads_meta', 'Meta Platforms', 'ICICI Corporate Card', 'meta_ads',
       'FACEBK *ADS ' || to_char(d, 'DDMON'), 'meta_' || to_char(d, 'YYYYMMDD'), 'connector'
from generate_series(date '2026-06-01', date '2026-11-30', interval '1 day') d;
insert into t_tx
select d::date, ((1200 + floor(random() * 2300))::bigint) * 100, 'out', 'ads_google', 'Google Ads', 'ICICI Corporate Card', 'google_ads',
       'GOOGLE*ADS ' || to_char(d, 'DDMON'), 'gads_' || to_char(d, 'YYYYMMDD'), 'connector'
from generate_series(date '2026-06-01', date '2026-11-30', interval '1 day') d;

-- Monthly and twice-monthly bank payments
insert into t_tx
select m::date + (x.dom - 1), x.amt, 'out', x.cat, x.vendor, x.pm, 'bank_csv', x.descr || ' ' || to_char(m, 'Mon YY'),
       x.ref || to_char(m, 'YYYYMM'), 'import'
from generate_series(date '2026-06-01', date '2026-11-01', interval '1 month') m
cross join lateral (values
  ( 5, ((55000 + floor(random() * 70000 + 0 * extract(month from m)))::bigint) * 100, 'product_purchase',  'Herbal Roots Suppliers',     'HDFC Current A/c',     'NEFT HERBAL ROOTS',          'HR-A-'),
  (20, ((55000 + floor(random() * 70000 + 0 * extract(month from m)))::bigint) * 100, 'product_purchase',  'Herbal Roots Suppliers',     'HDFC Current A/c',     'NEFT HERBAL ROOTS',          'HR-B-'),
  ( 6, ((3000 + floor(random() * 3000 + 0 * extract(month from m)))::bigint) * 100,     'inbound_freight',   'BlueLine Inbound Logistics', 'HDFC Current A/c',     'NEFT BLUELINE',              'BL-A-'),
  (21, ((3000 + floor(random() * 3000 + 0 * extract(month from m)))::bigint) * 100,     'inbound_freight',   'BlueLine Inbound Logistics', 'HDFC Current A/c',     'NEFT BLUELINE',              'BL-B-'),
  (10, ((18000 + floor(random() * 12000 + 0 * extract(month from m)))::bigint) * 100,   'packaging',         'PackRight Packaging',        'HDFC Current A/c',     'NEFT PACKRIGHT',             'PR-'),
  ( 3, 249900::bigint,                                     'software',          'Shopify',                    'ICICI Corporate Card', 'SHOPIFY* SUBSCRIPTION',      'SHP-'),
  ( 7, 138000::bigint,                                     'software',          'Google Workspace',           'ICICI Corporate Card', 'GOOGLE*WORKSPACE',           'GWS-'),
  (12, 199900::bigint,                                     'software',          'Zoho Books',                 'ICICI Corporate Card', 'ZOHO CORP',                  'ZOHO-'),
  ( 1, 4500000::bigint,                                    'salaries',          null,                         'HDFC Current A/c',     'SALARY EMP001',              'SAL1-'),
  ( 1, 3800000::bigint,                                    'salaries',          null,                         'HDFC Current A/c',     'SALARY EMP002',              'SAL2-'),
  ( 1, 3000000::bigint,                                    'salaries',          null,                         'HDFC Current A/c',     'SALARY EMP003',              'SAL3-'),
  ( 5, 5500000::bigint,                                    'rent',              'Koramangala Offices LLP',    'HDFC Current A/c',     'NEFT KORAMANGALA OFFICES',   'RENT-'),
  (25, 1500000::bigint,                                    'professional_fees', 'Sharma & Associates (CA)',   'HDFC Current A/c',     'NEFT SHARMA ASSOCIATES',     'CA-'),
  (20, ((35000 + floor(random() * 25000 + 0 * extract(month from m)))::bigint) * 100,   'gst_paid',          null,                         'HDFC Current A/c',     'GST CHALLAN',                'GST-')
) as x(dom, amt, cat, vendor, pm, descr, ref);

-- Small cash expenses from the founder's MIS workbook (linked to an import below)
insert into t_tx
select m::date + floor(random() * 27 + 0 * k)::int, ((150 + floor(random() * 750))::bigint) * 100, 'out',
       case when k % 2 = 0 then 'food' else 'travel' end,
       case when k % 2 = 0 then 'Swiggy' else 'Uber' end,
       'Petty cash', 'workbook',
       case when k % 2 = 0 then 'Team lunch' else 'Cab to warehouse' end,
       'WB-' || to_char(m, 'YYYYMM') || '-' || k, 'import'
from generate_series(date '2026-06-01', date '2026-11-01', interval '1 month') m
cross join generate_series(1, 6) k;

-- Owner funding
insert into t_tx values
  (date '2026-06-02', 50000000, 'in', 'owner_funding', null, 'HDFC Current A/c', 'bank_csv', 'NEFT FROM AARAV MEHTA', 'OWNFUND-1', 'import');

-- Unreviewed bank rows in late November (review queue)
insert into t_tx
select date '2026-11-14' + k, ((200 + floor(random() * 8000))::bigint) * 100, 'out', null, null, 'HDFC Current A/c', 'bank_csv',
       (array['UPI/9876543210@ybl/misc','NEFT AMAZON SELLER SVCS','POS 4821 DMART','UPI/swiggy@icici','IMPS P2A 0912','ATM WDL KORAMANGALA',
              'UPI/uber@axis','NEFT URBAN COMPANY'])[1 + (k % 8)],
       'BANKQ-' || k, 'import'
from generate_series(1, 14) k;

insert into public.transactions (workspace_id, occurred_on, amount_minor, direction, category_id, category_status,
                                 vendor_id, payment_method_id, description, source_id, created_via, external_ref,
                                 dedupe_key, reconciliation_status)
select 'b0000000-0000-4000-8000-000000000001', t.occurred_on, t.amount, t.direction,
       pg_temp.cat('b0000000-0000-4000-8000-000000000001', t.cat),
       case when t.cat is null then 'uncategorized'
            when t.vendor is not null then 'rule'
            else 'confirmed' end,
       pg_temp.ven('b0000000-0000-4000-8000-000000000001', t.vendor),
       pg_temp.pm('b0000000-0000-4000-8000-000000000001', t.pm),
       t.descr,
       pg_temp.src('b0000000-0000-4000-8000-000000000001', t.source),
       t.created_via, t.ext_ref,
       encode(extensions.digest(concat_ws('|', t.source, t.occurred_on, t.amount, t.direction, t.ext_ref), 'sha256'), 'hex'),
       case when t.source in ('bank_csv','razorpay','shadowfax','delhivery','velocity') and t.occurred_on < date '2026-11-15' then 'matched'
            when t.source = 'workbook' then 'ignored'
            else 'unmatched' end
from t_tx t
where t.amount > 0;

-- ---------------------------------------------------------------------------
-- Workbook import (committed) + a failed bank CSV import
-- ---------------------------------------------------------------------------
insert into public.mapping_templates (id, workspace_id, name, definition, created_by) values
('c0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001', 'Monthly MIS workbook',
 '{"sheets":[{"match":{"name_regex":"(?i)^expenses?$"},"layout":"long","header_row":3,
   "columns":{"date":{"source":"Date","format":"DD/MM/YYYY"},"amount":{"source":"Amount"},
              "direction":{"rule":"negative_is_outflow"},"category":{"source":"Head"},
              "vendor":{"source":"Party"},"payment_method":{"source":"Mode"},"notes":{"source":"Remarks"}},
   "extra_columns":"keep_as_attributes","skip_rows_matching":["(?i)^total"]},
  {"match":{"name_regex":"(?i)^mis$"},"layout":"wide","header_row":2,
   "period_columns":{"from":"B","format":"MMM-YY"},"line_item_column":"A","hierarchy":"indent"}],
  "category_map":{"Food":"food","Cab":"travel","Packing":"packaging"}}',
 'a0000000-0000-4000-8000-000000000101');

insert into public.raw_files (id, workspace_id, storage_path, original_name, mime_type, sha256, size_bytes, uploaded_by, created_at) values
('c1000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001',
 'b0000000-0000-4000-8000-000000000001/2026/12/mis_jun_nov_2026.xlsx', 'MIS Jun-Nov 2026.xlsx',
 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
 encode(extensions.digest('seed-file-1', 'sha256'), 'hex'), 48213, 'a0000000-0000-4000-8000-000000000101', timestamptz '2026-12-01 10:00+05:30'),
('c1000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-000000000001',
 'b0000000-0000-4000-8000-000000000001/2026/12/hdfc_nov_2026.csv', 'HDFC statement Nov 2026.csv', 'text/csv',
 encode(extensions.digest('seed-file-2', 'sha256'), 'hex'), 18442, 'a0000000-0000-4000-8000-000000000103', timestamptz '2026-12-02 11:00+05:30');

insert into public.imports (id, workspace_id, raw_file_id, status, mapping_template_id, mapping, stats, created_by, created_at, committed_at) values
('c2000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001',
 'committed', 'c0000000-0000-4000-8000-000000000001',
 (select definition from public.mapping_templates where id = 'c0000000-0000-4000-8000-000000000001'),
 '{"rows_read":42,"imported":36,"skipped":6,"errors":0}', 'a0000000-0000-4000-8000-000000000101',
 timestamptz '2026-12-01 10:00+05:30', timestamptz '2026-12-01 10:06+05:30');
insert into public.imports (id, workspace_id, raw_file_id, status, stats, error_code, error, created_by, created_at) values
('c2000000-0000-4000-8000-000000000002', 'b0000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000002',
 'failed', '{"rows_read":0,"imported":0,"skipped":0,"errors":1}', 'header_not_found',
 'Could not find a header row with Date and Amount in the first 30 rows', 'a0000000-0000-4000-8000-000000000103',
 timestamptz '2026-12-02 11:00+05:30');

insert into public.import_sheets (workspace_id, import_id, sheet_name, layout, header_row, data_range, detected) values
('b0000000-0000-4000-8000-000000000001', 'c2000000-0000-4000-8000-000000000001', 'Expenses', 'long', 3, 'A3:G45',
 '{"columns":["Date","Amount","Head","Party","Mode","Remarks","Bill no"],"totals_rows":[45]}'),
('b0000000-0000-4000-8000-000000000001', 'c2000000-0000-4000-8000-000000000001', 'MIS', 'wide', 2, 'A2:G30',
 '{"columns":["Line item","Jun-26","Jul-26","Aug-26","Sep-26","Oct-26","Nov-26"]}'),
('b0000000-0000-4000-8000-000000000001', 'c2000000-0000-4000-8000-000000000001', 'Notes', 'ignore', null, null, null);

update public.transactions t
set import_id = 'c2000000-0000-4000-8000-000000000001',
    attributes = jsonb_build_object('Bill no', 'PC-' || right(t.external_ref, 1))
where t.workspace_id = 'b0000000-0000-4000-8000-000000000001'
  and t.source_id = pg_temp.src('b0000000-0000-4000-8000-000000000001', 'workbook');

-- A few raw connector payloads (last orders), linked to their orders
insert into public.raw_records (workspace_id, source_id, external_id, payload, payload_hash, fetched_at)
select o.workspace_id, o.source_id, o.external_id,
       jsonb_build_object('name', o.external_id, 'total_price', (o.gross_minor / 100.0)::text,
                          'financial_status', case o.payment_mode when 'prepaid' then 'paid' else 'pending' end,
                          'created_at', o.placed_at),
       encode(extensions.digest(o.external_id || o.gross_minor, 'sha256'), 'hex'),
       o.placed_at + interval '5 minutes'
from public.orders o
where o.workspace_id = 'b0000000-0000-4000-8000-000000000001' and o.placed_at >= timestamptz '2026-11-29 00:00+05:30';

update public.orders o set raw_record_id = r.id
from public.raw_records r
where r.workspace_id = o.workspace_id and r.external_id = o.external_id
  and o.workspace_id = 'b0000000-0000-4000-8000-000000000001';

-- Sync history: Shopify daily in November, three failures
insert into public.sync_runs (workspace_id, source_id, started_at, finished_at, status, stats, error_code, error)
select 'b0000000-0000-4000-8000-000000000001', pg_temp.src('b0000000-0000-4000-8000-000000000001', 'shopify'),
       d + interval '2 hours', d + interval '2 hours' + make_interval(secs => 20 + (abs(hashtext(d::text)) % 90)),
       case when extract(day from d) in (9, 17, 26) then 'failed' else 'success' end,
       case when extract(day from d) in (9, 17, 26) then '{"fetched":0}'::jsonb
            else jsonb_build_object('fetched', 8 + abs(hashtext(d::text)) % 13, 'inserted', 8 + abs(hashtext(d::text)) % 13) end,
       case extract(day from d)::int when 9 then 'rate_limited' when 17 then 'upstream_timeout' when 26 then 'auth_expired' end,
       case extract(day from d)::int when 9 then 'Shopify 429 after 3 retries' when 17 then 'Shopify API timed out'
                                     when 26 then 'Access token rejected (401)' end
from generate_series(timestamp '2026-11-01', timestamp '2026-11-30', interval '1 day') d;

-- ---------------------------------------------------------------------------
-- Invoices: purchase invoices for supplier payments, sales invoices for
-- delivered November orders
-- ---------------------------------------------------------------------------
insert into public.invoices (workspace_id, kind, invoice_no, issued_on, party_name, party_gstin, vendor_id,
                             taxable_minor, gst_minor, total_minor)
select t.workspace_id, 'purchase', 'HR/26-27/' || lpad(row_number() over (order by t.occurred_on)::text, 4, '0'),
       t.occurred_on - 3, v.name, v.gstin, v.id,
       round(t.amount_minor / 1.18)::bigint, t.amount_minor - round(t.amount_minor / 1.18)::bigint, t.amount_minor
from public.transactions t
join public.vendors v on v.id = t.vendor_id
where t.workspace_id = 'b0000000-0000-4000-8000-000000000001' and v.name = 'Herbal Roots Suppliers';

insert into public.invoices (workspace_id, kind, invoice_no, issued_on, party_name, order_id,
                             taxable_minor, gst_minor, total_minor)
select o.workspace_id, 'sales', 'ACME/26-27/' || lpad(row_number() over (order by o.placed_at)::text, 5, '0'),
       o.placed_at::date, 'Customer ' || left(o.customer_key, 8), o.id,
       o.gross_minor - o.discount_minor - o.tax_minor, o.tax_minor, o.gross_minor - o.discount_minor
from public.orders o
where o.workspace_id = 'b0000000-0000-4000-8000-000000000001' and o.status = 'delivered'
  and o.placed_at >= timestamptz '2026-11-01 00:00+05:30';

insert into public.recurring_expenses (workspace_id, vendor_id, category_id, payment_method_id, name, amount_minor, cadence, next_due_on)
select 'b0000000-0000-4000-8000-000000000001', pg_temp.ven('b0000000-0000-4000-8000-000000000001', r.vendor),
       pg_temp.cat('b0000000-0000-4000-8000-000000000001', r.cat), pg_temp.pm('b0000000-0000-4000-8000-000000000001', r.pm),
       r.name, r.amt, 'monthly', r.due
from (values
  ('Shopify',                 'software', 'ICICI Corporate Card', 'Shopify subscription',      249900::bigint,  date '2026-12-03'),
  ('Google Workspace',        'software', 'ICICI Corporate Card', 'Google Workspace (3 seats)', 138000::bigint,  date '2026-12-07'),
  ('Zoho Books',              'software', 'ICICI Corporate Card', 'Zoho Books',                199900::bigint,  date '2026-12-12'),
  ('Koramangala Offices LLP', 'rent',     'HDFC Current A/c',     'Office rent',               5500000::bigint, date '2026-12-05')
) as r(vendor, cat, pm, name, amt, due);

insert into public.categorization_rules (workspace_id, priority, condition, category_id, created_by)
select 'b0000000-0000-4000-8000-000000000001', r.pri, r.cond::jsonb,
       pg_temp.cat('b0000000-0000-4000-8000-000000000001', r.cat), 'a0000000-0000-4000-8000-000000000101'
from (values
  (10, '{"description_contains":"FACEBK"}',    'ads_meta'),
  (10, '{"description_contains":"GOOGLE*ADS"}', 'ads_google'),
  (20, '{"vendor_contains":"swiggy"}',          'food'),
  (20, '{"vendor_contains":"uber"}',            'travel'),
  (30, '{"description_contains":"SALARY"}',     'salaries')
) as r(pri, cond, cat);

-- Reconciliation: COD remittances matched to a shipment of that week
insert into public.reconciliation_matches (workspace_id, bank_transaction_id, matched_kind, matched_id, confidence, status, decided_by, decided_at)
select t.workspace_id, t.id, 'courier_remittance', s.id,
       0.950,
       case when t.occurred_on < date '2026-11-15' then 'confirmed' else 'suggested' end,
       case when t.occurred_on < date '2026-11-15' then 'a0000000-0000-4000-8000-000000000103'::uuid end,
       case when t.occurred_on < date '2026-11-15' then (t.occurred_on + 1)::timestamptz end
from public.transactions t
cross join lateral (
  select s.id from public.shipments s
  where s.workspace_id = t.workspace_id and s.cod_remitted_at is not null
    and t.description = 'COD remittance - ' || initcap(s.courier)
    and (date_trunc('week', s.cod_remitted_at) + interval '4 days')::date = t.occurred_on
  order by s.awb limit 1
) s
where t.workspace_id = 'b0000000-0000-4000-8000-000000000001' and t.description like 'COD remittance%';

-- Purchase payments matched to their invoices
insert into public.reconciliation_matches (workspace_id, bank_transaction_id, matched_kind, matched_id, confidence, status, decided_by, decided_at)
select t.workspace_id, t.id, 'invoice', i.id, 0.990, 'confirmed', 'a0000000-0000-4000-8000-000000000103', t.occurred_on::timestamptz
from public.transactions t
join public.invoices i on i.workspace_id = t.workspace_id and i.kind = 'purchase' and i.total_minor = t.amount_minor
                       and i.issued_on = t.occurred_on - 3
where t.workspace_id = 'b0000000-0000-4000-8000-000000000001';

-- AI suggestions for half of the review queue
update public.transactions t set category_status = 'suggested'
where t.workspace_id = 'b0000000-0000-4000-8000-000000000001' and t.category_status = 'uncategorized'
  and t.description ~ '(swiggy|uber|DMART|AMAZON)';

insert into public.ai_suggestions (workspace_id, subject_type, subject_id, suggestion, model, prompt_version, confidence)
select t.workspace_id, 'transaction', t.id,
       jsonb_build_object('category_id', c.id, 'category_system_key', c.system_key,
                          'reason', 'Description matches a known ' || c.name || ' merchant'),
       'meta-llama/llama-3.3-70b-instruct:free', 'categorize@v1',
       case when t.description ~* 'swiggy|uber' then 0.930 else 0.640 end
from public.transactions t
join public.categories c on c.workspace_id = t.workspace_id and c.system_key =
  case when t.description ~* 'swiggy' then 'food' when t.description ~* 'uber' then 'travel'
       when t.description ~* 'dmart' then 'misc' else 'product_purchase' end
where t.workspace_id = 'b0000000-0000-4000-8000-000000000001' and t.category_status = 'suggested';

-- Extra dashboard for ops
with d as (
  insert into public.dashboards (workspace_id, name, created_by)
  values ('b0000000-0000-4000-8000-000000000001', 'Logistics', 'a0000000-0000-4000-8000-000000000101')
  returning id, workspace_id
)
insert into public.widgets (workspace_id, dashboard_id, type, metric_key, dimension, filters, options, position)
select d.workspace_id, d.id, w.type, w.metric, w.dim, w.filters::jsonb, '{}', w.pos::jsonb
from d cross join (values
  ('kpi',  'shipping_cost_per_order', null,      '{"date_range":"this_month"}', '{"x":0,"y":0,"w":4,"h":2}'),
  ('kpi',  'rto_rate',                null,      '{"date_range":"this_month"}', '{"x":4,"y":0,"w":4,"h":2}'),
  ('kpi',  'cod_pending',             null,      '{"date_range":"this_month"}', '{"x":8,"y":0,"w":4,"h":2}'),
  ('bar',  'rto_rate',                'courier', '{"date_range":"last_30_days"}', '{"x":0,"y":2,"w":6,"h":4}'),
  ('line', 'shipping_cost_per_order', 'month',   '{"date_range":"this_fy"}',    '{"x":6,"y":2,"w":6,"h":4}')
) as w(type, metric, dim, filters, pos);

-- Assistant channel and recent check-ins
insert into public.channels (workspace_id, user_id, kind, external_user_id, config)
values ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000101', 'slack', 'U0TESTFOUNDER',
        '{"team_id":"T0TEST","dm_channel":"D0TEST"}');

insert into public.checkins (workspace_id, channel_id, scheduled_for, kind, payload, status, response, sent_at, answered_at)
select c.workspace_id, c.id, d + interval '21 hours', 'daily_expense',
       jsonb_build_object('recorded_count', 3 + (abs(hashtext(d::text)) % 6)),
       case when d < timestamp '2026-12-04' then (case when extract(dow from d) in (0, 6) then 'expired' else 'answered' end)
            when d < timestamp '2026-12-07' then 'sent' else 'scheduled' end,
       case when d < timestamp '2026-12-04' and extract(dow from d) not in (0, 6)
            then '{"text":"Paid 400 for courier packing tape in cash"}'::jsonb end,
       case when d < timestamp '2026-12-07' then d + interval '21 hours' end,
       case when d < timestamp '2026-12-04' and extract(dow from d) not in (0, 6) then d + interval '21 hours 20 minutes' end
from public.channels c
cross join generate_series(timestamp '2026-11-28', timestamp '2026-12-07', interval '1 day') d
where c.workspace_id = 'b0000000-0000-4000-8000-000000000001';

-- =============================================================================
-- ZENWEAR: small second tenant (Oct-Nov 2026) used to prove isolation
-- =============================================================================
insert into public.sources (workspace_id, kind, display_name, owner_name)
values ('b0000000-0000-4000-8000-000000000002', 'shopify', 'Shopify store', 'Kabir Shah'),
       ('b0000000-0000-4000-8000-000000000002', 'bank_csv', 'ICICI current account (CSV)', 'Kabir Shah');
insert into public.payment_methods (workspace_id, kind, name, masked_ref)
values ('b0000000-0000-4000-8000-000000000002', 'bank', 'ICICI Current A/c', 'XXXX7710');

insert into public.orders (workspace_id, source_id, external_id, placed_at, gross_minor, tax_minor, payment_mode, status, is_first_order, attributed_channel)
select 'b0000000-0000-4000-8000-000000000002', pg_temp.src('b0000000-0000-4000-8000-000000000002', 'shopify'),
       'ZW' || (5000 + row_number() over (order by d, n)), (d + interval '12 hours' + n * interval '2 hours') at time zone 'Asia/Kolkata',
       ((799 + floor(random() * 1500))::bigint) * 100, 0, 'prepaid', 'delivered', random() < 0.5, 'meta'
from generate_series(date '2026-10-01', date '2026-11-30', interval '1 day') d
cross join generate_series(1, 4) n;

insert into public.transactions (workspace_id, occurred_on, amount_minor, direction, category_id, category_status,
                                 payment_method_id, description, source_id, created_via, dedupe_key)
select 'b0000000-0000-4000-8000-000000000002', x.d, x.amt, x.dir,
       pg_temp.cat('b0000000-0000-4000-8000-000000000002', x.cat), 'confirmed',
       pg_temp.pm('b0000000-0000-4000-8000-000000000002', 'ICICI Current A/c'), x.descr,
       pg_temp.src('b0000000-0000-4000-8000-000000000002', 'bank_csv'), 'import',
       md5('zw|' || x.d || '|' || x.cat || '|' || x.descr)
from (
  select o.placed_at::date as d, sum(o.gross_minor) as amt, 'in' as dir, 'product_sales' as cat, 'Shopify payout' as descr
  from public.orders o where o.workspace_id = 'b0000000-0000-4000-8000-000000000002' group by o.placed_at::date
  union all
  select d::date, ((1500 + floor(random() * 2500))::bigint) * 100, 'out', 'ads_meta', 'FACEBK *ADS'
  from generate_series(date '2026-10-01', date '2026-11-30', interval '1 day') d
  union all
  select m::date, 2500000, 'out', 'salaries', 'SALARY ' || to_char(m, 'Mon')
  from generate_series(date '2026-10-01', date '2026-11-01', interval '1 month') m
  union all
  select m::date + 4, 1800000, 'out', 'rent', 'RENT ' || to_char(m, 'Mon')
  from generate_series(date '2026-10-01', date '2026-11-01', interval '1 month') m
) x;

-- =============================================================================
-- Simulated user edits, so the audit log has real before/after rows
-- =============================================================================
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000101","role":"authenticated"}', true);

update public.transactions t
set category_id = pg_temp.cat(t.workspace_id, 'food'), category_status = 'confirmed',
    updated_by = 'a0000000-0000-4000-8000-000000000101'
where t.workspace_id = 'b0000000-0000-4000-8000-000000000001' and t.description = 'UPI/swiggy@icici';

update public.categories set mis_label = 'Marketing - Facebook'
where workspace_id = 'b0000000-0000-4000-8000-000000000001' and system_key = 'ads_meta';

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000103","role":"authenticated"}', true);

update public.vendors set aliases = aliases || '{HERBAL ROOTS SUPP}'
where workspace_id = 'b0000000-0000-4000-8000-000000000001' and name = 'Herbal Roots Suppliers';

update public.reconciliation_matches set status = 'confirmed', decided_by = 'a0000000-0000-4000-8000-000000000103', decided_at = now()
where id = (select id from public.reconciliation_matches
            where workspace_id = 'b0000000-0000-4000-8000-000000000001' and status = 'suggested'
            order by created_at, id limit 1);

select set_config('request.jwt.claims', '', true);

-- =============================================================================
-- Platform activity for the admin console (relative to now, last 60 days)
-- =============================================================================
insert into public.activity_events (occurred_at, user_id, workspace_id, event_type, outcome, ip_address, user_agent, metadata)
select now() - make_interval(days => d, hours => (abs(hashtext(u.email || d)) % 10)),
       u.id, u.ws, 'auth.login', 'success',
       ('203.0.113.' || (10 + abs(hashtext(u.email)) % 200))::inet,
       'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0', '{"provider":"email"}'
from (values
  ('a0000000-0000-4000-8000-000000000001'::uuid, 'admin@founderos.test',  null::uuid,                              1),
  ('a0000000-0000-4000-8000-000000000101',       'founder@acme.test',     'b0000000-0000-4000-8000-000000000001', 1),
  ('a0000000-0000-4000-8000-000000000102',       'ops@acme.test',         'b0000000-0000-4000-8000-000000000001', 2),
  ('a0000000-0000-4000-8000-000000000103',       'accounts@acme.test',    'b0000000-0000-4000-8000-000000000001', 2),
  ('a0000000-0000-4000-8000-000000000104',       'intern@acme.test',      'b0000000-0000-4000-8000-000000000001', 5),
  ('a0000000-0000-4000-8000-000000000201',       'founder@zenwear.test',  'b0000000-0000-4000-8000-000000000002', 3)
) as u(id, email, ws, every)
cross join generate_series(0, 60) d
where d % u.every = 0;

insert into public.activity_events (occurred_at, user_id, event_type, outcome, ip_address, user_agent, error_code, metadata)
select now() - make_interval(days => d, mins => 3), 'a0000000-0000-4000-8000-000000000104', 'auth.login_failed', 'failure',
       '198.51.100.23', 'Mozilla/5.0 (Android 14) Chrome/131.0', 'invalid_credentials', '{"provider":"email"}'
from generate_series(1, 4) d;

insert into public.activity_events (occurred_at, user_id, workspace_id, event_type, outcome, request_id, method, route, http_status, duration_ms, error_code)
select now() - make_interval(days => (k % 30), mins => k), r.uid, 'b0000000-0000-4000-8000-000000000001', 'api.request',
       case when r.status >= 400 then 'failure' else 'success' end,
       'req_' || lpad(k::text, 6, '0'), r.method, r.route, r.status, 40 + (abs(hashtext(k::text)) % 900),
       case r.status when 403 then 'forbidden' when 422 then 'validation_failed' end
from generate_series(1, 400) k
cross join lateral (
  select * from (values
    (0, 'a0000000-0000-4000-8000-000000000101'::uuid, 'POST', '/v1/workspaces/{workspaceId}/dashboards/{dashboardId}/render', 200),
    (1, 'a0000000-0000-4000-8000-000000000101'::uuid, 'GET',  '/v1/workspaces/{workspaceId}/transactions', 200),
    (2, 'a0000000-0000-4000-8000-000000000103'::uuid, 'PATCH','/v1/workspaces/{workspaceId}/transactions/{transactionId}', 200),
    (3, 'a0000000-0000-4000-8000-000000000103'::uuid, 'GET',  '/v1/workspaces/{workspaceId}/reconciliation/queue', 200),
    (4, 'a0000000-0000-4000-8000-000000000102'::uuid, 'POST', '/v1/workspaces/{workspaceId}/metrics/{metricKey}/query', 200),
    (5, 'a0000000-0000-4000-8000-000000000102'::uuid, 'GET',  '/v1/workspaces/{workspaceId}/transactions', 403),
    (6, 'a0000000-0000-4000-8000-000000000101'::uuid, 'POST', '/v1/workspaces/{workspaceId}/imports/{importId}/commit', 200),
    (7, 'a0000000-0000-4000-8000-000000000104'::uuid, 'POST', '/v1/workspaces/{workspaceId}/dashboards/{dashboardId}/render', 200),
    (8, 'a0000000-0000-4000-8000-000000000103'::uuid, 'POST', '/v1/workspaces/{workspaceId}/imports/{importId}/commit', 422)
  ) v(slot, uid, method, route, status)
  where v.slot = k % 9
) r;

insert into public.activity_events (occurred_at, user_id, workspace_id, event_type, outcome, error_code, metadata) values
  (timestamptz '2026-12-01 10:06+05:30', 'a0000000-0000-4000-8000-000000000101', 'b0000000-0000-4000-8000-000000000001',
   'import.committed', 'success', null, '{"import_id":"c2000000-0000-4000-8000-000000000001","rows":36}'),
  (timestamptz '2026-12-02 11:00+05:30', 'a0000000-0000-4000-8000-000000000103', 'b0000000-0000-4000-8000-000000000001',
   'import.failed', 'failure', 'header_not_found', '{"import_id":"c2000000-0000-4000-8000-000000000002"}');

-- Most recent sign-in for each user (fires the login trigger once per user)
update auth.users u set last_sign_in_at = now() - make_interval(hours => (abs(hashtext(u.email)) % 20))
where u.id in (select id from seed_users);

-- ---------------------------------------------------------------------------
-- Channel P&L data (same as supabase/patches/20261208_acme_pnl.sql)
-- ---------------------------------------------------------------------------

-- Sales channel: about 70% online store, 12% Amazon, 10% B2B, 8% offline events
update public.orders o
set sales_channel = case
      when h < 70 then 'shopify' when h < 82 then 'amazon' when h < 92 then 'b2b' else 'offline' end,
    cogs_minor = round((o.gross_minor - o.discount_minor) * (0.30 + (abs(hashtext(o.external_id || 'cogs')) % 9) / 100.0))::bigint
from (select id, abs(hashtext(external_id)) % 100 as h from public.orders
      where workspace_id = 'b0000000-0000-4000-8000-000000000001') x
where o.id = x.id and o.workspace_id = 'b0000000-0000-4000-8000-000000000001';

-- Sub-categories the founder created under the form's parent categories
insert into public.categories (workspace_id, parent_id, name, kind, sort_order)
select p.workspace_id, p.id, s.name, 'opex', p.sort_order
from public.categories p
join (values
  ('marketing_other', 'Influencer payouts'),
  ('commissions',     'Sales agent commission'),
  ('commissions',     'Amazon referral fee'),
  ('other_variable',  'Warehouse handling'),
  ('other_variable',  'Packaging labour')
) s(parent_key, name) on s.parent_key = p.system_key
where p.workspace_id = 'b0000000-0000-4000-8000-000000000001'
on conflict do nothing;

-- Six months of expenses entered through the in-app form
with months as (
  select m::date as m from generate_series(date '2026-06-01', date '2026-11-01', interval '1 month') m
),
chan as (
  select date_trunc('month', (o.placed_at at time zone 'Asia/Kolkata'))::date as m, o.sales_channel,
         sum(o.gross_minor - o.discount_minor - o.tax_minor) as net
  from public.orders o
  where o.workspace_id = 'b0000000-0000-4000-8000-000000000001' and o.status not in ('cancelled','rto','returned')
  group by 1, 2
),
rows as (
  select m.m + 9 as day, 'Influencer payouts' as cat, 'Creator collab, ' || to_char(m.m, 'Mon') as descr,
         ((15000 + abs(hashtext('inf1' || m.m)) % 25000)::bigint) * 100 as amount, 'inf1-' || m.m as k from months m
  union all
  select m.m + 22, 'Influencer payouts', 'Reel campaign, ' || to_char(m.m, 'Mon'),
         ((12000 + abs(hashtext('inf2' || m.m)) % 20000)::bigint) * 100, 'inf2-' || m.m from months m
  union all
  select (m.m + interval '1 month - 1 day')::date, 'Sales agent commission', 'B2B agent commission (5%), ' || to_char(m.m, 'Mon'),
         round(coalesce(c.net, 0) * 0.05)::bigint, 'agent-' || m.m
  from months m left join chan c on c.m = m.m and c.sales_channel = 'b2b'
  union all
  select (m.m + interval '1 month - 1 day')::date, 'Amazon referral fee', 'Amazon referral fees, ' || to_char(m.m, 'Mon'),
         round(coalesce(c.net, 0) * 0.12)::bigint, 'amzfee-' || m.m
  from months m left join chan c on c.m = m.m and c.sales_channel = 'amazon'
  union all
  select m.m + 27, 'Warehouse handling', 'Warehouse handling, ' || to_char(m.m, 'Mon'),
         ((18000 + abs(hashtext('wh' || m.m)) % 7000)::bigint) * 100, 'wh-' || m.m from months m
  union all
  select m.m + 27, 'Packaging labour', 'Packing staff (contract), ' || to_char(m.m, 'Mon'),
         ((8000 + abs(hashtext('pl' || m.m)) % 4000)::bigint) * 100, 'pl-' || m.m from months m
)
insert into public.transactions (workspace_id, occurred_on, amount_minor, direction, category_id, category_status,
                                 payment_method_id, description, created_via, dedupe_key, reconciliation_status, created_by)
select 'b0000000-0000-4000-8000-000000000001', r.day, r.amount, 'out', c.id, 'confirmed',
       (select id from public.payment_methods where workspace_id = 'b0000000-0000-4000-8000-000000000001' and name = 'HDFC Current A/c'),
       r.descr, 'manual', 'manual-seed-' || r.k, 'matched', 'a0000000-0000-4000-8000-000000000101'
from rows r
join public.categories c on c.workspace_id = 'b0000000-0000-4000-8000-000000000001' and c.name = r.cat and c.parent_id is not null
where r.amount > 0 and r.day <= date '2026-11-30'
on conflict (workspace_id, dedupe_key) do nothing;

commit;

analyze;
