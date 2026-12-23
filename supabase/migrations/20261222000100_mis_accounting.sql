-- =============================================================================
-- 20261222 MIS and Accounting.
--
-- Additive only: nothing existing is dropped, renamed or recomputed, and the
-- old P&L (private.pnl, metric "pnl") keeps working for code still deployed.
--
--   1. A fixed account structure for costs: group -> option -> the founder's
--      own sub-categories. Totals add up by option, never by sub-category.
--   2. New expense fields: channel, event name, Paid / To pay (+ paid date),
--      and a suggested new home (empty for lines already in the ledger).
--   3. Stock purchases: a supplier invoice (total, GST, credit claimed or
--      not) saved as ledger lines. Order COGS is kept as first read.
--   4. The MIS calculation (private.mis) and the metrics the MIS, Accounting
--      and Dashboard pages read. Cash metrics skip bills that are still To pay.
--   5. Sales channels: Offline = tag "offline sales" or source quick_sale
--      (checked first), B2B = tag b2b, Amazon = tag amazon, else Online,
--      for orders synced from now on.
-- =============================================================================

-- ---------------------------------------------------------------- 1. account structure
-- Groups and options carry system keys (the MIS reads those); sub-categories do not.
-- Stock, assets and money movement are kind other/tax, so the older cash-basis expense
-- metrics (kind cogs/opex) do not count them as costs either.
create or replace function private.seed_mis_structure(p_workspace_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  -- groups (top level)
  insert into public.categories (workspace_id, name, kind, system_key, sort_order)
  select p_workspace_id, g.name, g.kind, g.key, g.ord
  from (values
    ('Fulfilment & Selling Expenses',     'opex',  'g_selling',   1000),
    ('Marketing & Customer Acquisition',  'opex',  'g_marketing', 1100),
    ('Operating Expenses',                'opex',  'g_opex',      1200),
    ('Stock purchase',                    'other', 'g_stock',     1300),
    ('Assets',                            'other', 'g_assets',    1400),
    ('Money movement',                    'other', 'g_money',     1500)
  ) as g(name, kind, key, ord)
  on conflict do nothing;

  -- options (fixed, under their group)
  insert into public.categories (workspace_id, parent_id, name, kind, system_key, sort_order)
  select p_workspace_id, p.id, o.name, o.kind, o.key, o.ord
  from (values
    ('g_selling',   'Shipping',                   'opex',  'sell_shipping',      1010),
    ('g_selling',   'Payment & platform fees',    'opex',  'sell_payment_fees',  1020),
    ('g_selling',   'Packaging',                  'opex',  'sell_packaging',     1030),
    ('g_marketing', 'Ads & content',              'opex',  'mkt_ads',            1110),
    ('g_marketing', 'Partner commission',         'opex',  'mkt_partner',        1120),
    ('g_marketing', 'Offline events',             'opex',  'mkt_offline_events', 1130),
    ('g_opex',      'Team',                       'opex',  'opx_team',           1210),
    ('g_opex',      'Software & tools',           'opex',  'opx_software',       1220),
    ('g_opex',      'Compliance & professional',  'opex',  'opx_compliance',     1230),
    ('g_opex',      'Office & admin',             'opex',  'opx_office',         1240),
    ('g_stock',     'Stock purchase',             'other', 'stock_purchase',     1310),
    ('g_assets',    'Assets',                     'other', 'asset_purchase',     1410),
    ('g_money',     'GST paid',                   'tax',   'mm_gst_paid',        1510),
    ('g_money',     'Owner drawings',             'other', 'mm_drawings',        1520),
    ('g_money',     'Loan repayment',             'other', 'mm_loan_repayment',  1530),
    ('g_money',     'Income tax',                 'tax',   'mm_income_tax',      1540),
    ('g_money',     'Capital put in',             'other', 'mm_capital_in',      1550)
  ) as o(grp, name, kind, key, ord)
  join public.categories p on p.workspace_id = p_workspace_id and p.system_key = o.grp
  on conflict do nothing;

  -- starter sub-categories; founders rename them or add their own
  insert into public.categories (workspace_id, parent_id, name, kind, sort_order)
  select p_workspace_id, p.id, s.name, p.kind, p.sort_order
  from (values
    ('sell_shipping',      'Forward shipping'),
    ('sell_shipping',      'RTO & reverse shipping'),
    ('sell_shipping',      'COD charges'),
    ('sell_payment_fees',  'Payment gateway fees'),
    ('sell_payment_fees',  'Marketplace fees'),
    ('sell_payment_fees',  'Shopify transaction fees'),
    ('sell_packaging',     'Online packaging'),
    ('sell_packaging',     'Offline packaging'),
    ('mkt_ads',            'Meta ads'),
    ('mkt_ads',            'Google ads'),
    ('mkt_ads',            'Creatives & photoshoots'),
    ('mkt_ads',            'Gifting & sampling'),
    ('mkt_partner',        'Influencers'),
    ('mkt_partner',        'Affiliates'),
    ('mkt_partner',        'Referral partners'),
    ('mkt_offline_events', 'Stall rent'),
    ('mkt_offline_events', 'Event travel'),
    ('mkt_offline_events', 'Stay'),
    ('mkt_offline_events', 'Food'),
    ('mkt_offline_events', 'Helper pay'),
    ('mkt_offline_events', 'Local transport'),
    ('mkt_offline_events', 'Setup & collateral'),
    ('opx_team',           'Salaries'),
    ('opx_team',           'Interns & freelancers'),
    ('opx_team',           'Founder salary'),
    ('opx_software',       'Shopify plan'),
    ('opx_software',       'Apps & tools'),
    ('opx_software',       'Domain & hosting'),
    ('opx_compliance',     'CA & accounting'),
    ('opx_compliance',     'Legal & trademark'),
    ('opx_compliance',     'MCA / ROC filings'),
    ('opx_compliance',     'Bank charges'),
    ('opx_compliance',     'Insurance'),
    ('opx_office',         'Mobile & internet'),
    ('opx_office',         'Stationery'),
    ('opx_office',         'Business travel'),
    ('opx_office',         'Sourcing trips'),
    ('opx_office',         'Miscellaneous')
  ) as s(opt, name)
  join public.categories p on p.workspace_id = p_workspace_id and p.system_key = s.opt
  on conflict do nothing;
end;
$$;
revoke all on function private.seed_mis_structure(uuid) from public, anon, authenticated;

select private.seed_mis_structure(w.id) from public.workspaces w;

-- New workspaces get it too (after the standard categories from workspaces_after_insert).
create or replace function private.workspace_mis_structure()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform private.seed_mis_structure(new.id);
  return new;
end;
$$;
revoke all on function private.workspace_mis_structure() from public, anon, authenticated;
create trigger workspaces_after_insert_mis after insert on public.workspaces
  for each row execute function private.workspace_mis_structure();

-- The option a category belongs to: the nearest system key at or above it.
create or replace function private.category_options(p_workspace_id uuid)
returns table (category_id uuid, option_key text)
language sql stable security invoker
set search_path = ''
as $$
  with recursive up(start_id, next_id, key, depth) as (
    select c.id, c.parent_id, c.system_key, 0
    from public.categories c where c.workspace_id = p_workspace_id
    union all
    select up.start_id, p.parent_id, p.system_key, up.depth + 1
    from up join public.categories p on p.workspace_id = p_workspace_id and p.id = up.next_id
    where up.key is null and up.depth < 12
  )
  select start_id, key from up where key is not null;
$$;

-- The MIS line an option (or an older standard category) counts in. Older
-- categories whose meaning is unclear (travel, food, misc, other variable)
-- count in "opx_to_confirm" until the founder moves them.
create or replace function private.mis_line(p_option_key text)
returns text
language sql immutable
set search_path = ''
as $$
  select case
    when p_option_key in ('sell_shipping','outbound_shipping','rto_charges')            then 'sell_shipping'
    when p_option_key in ('sell_payment_fees','payment_gateway_fees')                   then 'sell_payment_fees'
    when p_option_key in ('sell_packaging','packaging')                                 then 'sell_packaging'
    when p_option_key in ('mkt_ads','ads_meta','ads_google','marketing_other')          then 'mkt_ads'
    when p_option_key in ('mkt_partner','commissions')                                  then 'mkt_partner'
    when p_option_key =  'mkt_offline_events'                                           then 'mkt_offline_events'
    when p_option_key in ('opx_team','salaries')                                        then 'opx_team'
    when p_option_key in ('opx_software','software')                                    then 'opx_software'
    when p_option_key in ('opx_compliance','professional_fees')                         then 'opx_compliance'
    when p_option_key in ('opx_office','rent')                                          then 'opx_office'
    when p_option_key in ('stock_purchase','product_purchase','inbound_freight')        then 'stock_purchase'
    when p_option_key =  'asset_purchase'                                               then 'asset_purchase'
    when p_option_key in ('mm_gst_paid','gst_paid')                                     then 'mm_gst_paid'
    when p_option_key in ('mm_income_tax','income_tax')                                 then 'mm_income_tax'
    when p_option_key =  'mm_drawings'                                                  then 'mm_drawings'
    when p_option_key =  'mm_loan_repayment'                                            then 'mm_loan_repayment'
    when p_option_key in ('mm_capital_in','owner_funding')                              then 'mm_capital_in'
    when p_option_key in ('product_sales','shipping_charged','other_income','refunds','inter_account') then 'not_cost'
    else 'opx_to_confirm'
  end;
$$;

-- Courier connectors write their freight invoices to the ledger, and the same
-- charges already sit on the shipments, which the MIS counts per order. So
-- connector shipping lines are left out of the shipping line; shipping added by
-- hand or imported from a bank statement still counts.
create or replace function private.mis_shipping_dedup(p_line text, p_created_via text)
returns text
language sql immutable
set search_path = ''
as $$
  select case when p_line = 'sell_shipping' and p_created_via = 'connector' then 'courier_invoice' else p_line end;
$$;
grant execute on function private.mis_shipping_dedup(text, text) to authenticated, service_role;

-- ---------------------------------------------------------------- 2. expense fields
alter table public.transactions
  add column channel text not null default 'common'
    check (channel in ('shopify','offline','amazon','b2b','common')),
  add column event_name text check (event_name is null or length(event_name) between 1 and 120),
  add column payment_status text not null default 'paid' check (payment_status in ('paid','to_pay')),
  add column paid_on date,
  -- No foreign key on purpose: a second key to categories would make the API's categories(...)
  -- embed ambiguous and break the app versions already deployed. The screens look the id up
  -- among the workspace's own categories and ignore it when it is gone.
  add column suggested_category_id uuid;
comment on column public.transactions.channel is
  'Sales channel a cost belongs to (shopify = Online). common: shared, not split by channel.';
comment on column public.transactions.payment_status is
  'to_pay: a bill not paid yet. It counts in the MIS when incurred (occurred_on) and in cash when paid (paid_on). paid_on is set only when a To pay bill is marked paid; a line paid when entered counts in cash on occurred_on.';
comment on column public.transactions.suggested_category_id is
  'Proposed home in the new account structure for a line filed under an older category; the founder confirms it.';
create index transactions_to_pay_idx on public.transactions (workspace_id, occurred_on) where payment_status = 'to_pay';

-- Lines already in the ledger are not touched: they keep their category and get
-- the column defaults (paid, common). The founder moves them on Transactions ->
-- To move, one by one, when they edit them.

-- ---------------------------------------------------------------- 3. stock purchases
-- A stock purchase is one supplier invoice: who it was from, the invoice total,
-- the GST on it and whether the GST credit is claimed. Its money-out lines are
-- normal ledger lines: "Stock purchase" for the stock, and "GST paid" for the
-- GST when the credit is claimed. Cost of goods in the MIS comes from Shopify's
-- cost per item on each order, never from these invoices.
create table public.stock_purchases (
  id                   uuid primary key default gen_random_uuid(),
  workspace_id         uuid not null references public.workspaces (id) on delete cascade,
  transaction_id       uuid not null,               -- the Stock purchase money-out line
  gst_transaction_id   uuid,                        -- the GST paid line, when the credit is claimed
  purchased_on         date not null,
  supplier             text check (length(supplier) <= 200),
  invoice_no           text check (length(invoice_no) <= 60),
  invoice_total_minor  bigint not null check (invoice_total_minor > 0),  -- everything paid, GST included
  gst_minor            bigint not null default 0 check (gst_minor >= 0),
  gst_claimed          boolean not null default false,
  created_by           uuid references public.profiles (id) on delete set null,
  created_at           timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, transaction_id),
  foreign key (workspace_id, transaction_id) references public.transactions (workspace_id, id) on delete cascade,
  foreign key (workspace_id, gst_transaction_id) references public.transactions (workspace_id, id) on delete cascade,
  check (gst_minor < invoice_total_minor),
  check (not gst_claimed or gst_minor > 0)
);
create index stock_purchases_ws_date_idx on public.stock_purchases (workspace_id, purchased_on);
select private.apply_tenant_rls('stock_purchases', 'finance.read', 'finance.write', '{insert,delete}');

-- Removing either money-out line removes the whole purchase and the other line.
create or replace function private.stock_purchase_after_delete() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  delete from public.transactions t
  where t.workspace_id = old.workspace_id and t.id in (old.transaction_id, old.gst_transaction_id);
  return old;
end;
$$;
create trigger stock_purchases_after_delete after delete on public.stock_purchases
  for each row execute function private.stock_purchase_after_delete();

-- One invoice is one bill: marking either line paid (date, account) marks the
-- other too. It stops by itself: the second update finds nothing different.
create or replace function private.stock_purchase_sync_paid() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  update public.transactions t
     set payment_status = new.payment_status, paid_on = new.paid_on, payment_method_id = new.payment_method_id
  from public.stock_purchases sp
  where sp.workspace_id = new.workspace_id
    and new.id in (sp.transaction_id, sp.gst_transaction_id)
    and t.workspace_id = sp.workspace_id
    and t.id in (sp.transaction_id, sp.gst_transaction_id) and t.id <> new.id
    and (t.payment_status, t.paid_on, t.payment_method_id)
        is distinct from (new.payment_status, new.paid_on, new.payment_method_id);
  return new;
end;
$$;
create trigger transactions_stock_purchase_paid after update of payment_status, paid_on, payment_method_id on public.transactions
  for each row when (new.attributes ? 'stock_purchase')
  execute function private.stock_purchase_sync_paid();

-- Saves an invoice and its money-out line(s). security invoker: row-level
-- security decides who may write.
--   stock line = invoice total - GST when the credit is claimed, else the total
create or replace function public.record_stock_purchase(
  p_workspace_id        uuid,
  p_purchased_on        date,
  p_supplier            text,
  p_invoice_no          text,
  p_invoice_total_minor bigint,
  p_gst_minor           bigint,
  p_gst_claimed         boolean,
  p_vendor_id           uuid,
  p_payment_method_id   uuid,
  p_payment_status      text,
  p_notes               text,
  p_dedupe_key          text
)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_gst    bigint := coalesce(p_gst_minor, 0);
  v_claim  boolean := coalesce(p_gst_claimed, false);
  v_stock  bigint;
  v_cat    uuid;
  v_gstcat uuid;
  v_tx     uuid;
  v_gsttx  uuid;
  v_id     uuid;
  v_inv    text := nullif(trim(p_invoice_no), '');
  v_supp   text := nullif(trim(p_supplier), '');
  v_ref    text;
begin
  perform private.require_permissions(p_workspace_id, array['finance.write']);
  if p_purchased_on is null or p_purchased_on > (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'the purchase date is missing or in the future' using errcode = '22023';
  end if;
  if coalesce(p_invoice_total_minor, 0) <= 0 then
    raise exception 'Enter the invoice total.' using errcode = '22023';
  end if;
  if v_gst < 0 or v_gst >= p_invoice_total_minor then
    raise exception 'The GST must be less than the invoice total.' using errcode = '22023';
  end if;
  if v_claim and v_gst = 0 then
    raise exception 'Enter the GST on the invoice to claim its credit.' using errcode = '22023';
  end if;
  select c.id into v_cat from public.categories c where c.workspace_id = p_workspace_id and c.system_key = 'stock_purchase';
  select c.id into v_gstcat from public.categories c where c.workspace_id = p_workspace_id and c.system_key = 'mm_gst_paid';
  if v_cat is null or v_gstcat is null then
    raise exception 'this workspace has no Stock purchase or GST paid option' using errcode = 'P0002';
  end if;

  v_stock := p_invoice_total_minor - case when v_claim then v_gst else 0 end;
  v_ref := concat_ws(' ', case when v_supp is not null then 'from ' || v_supp end,
                     case when v_inv is not null then '(invoice ' || v_inv || ')' end);

  insert into public.transactions (workspace_id, occurred_on, amount_minor, direction, category_id, category_status,
    vendor_id, payment_method_id, description, notes, created_via, dedupe_key, reconciliation_status, created_by,
    channel, payment_status, paid_on, attributes)
  values (p_workspace_id, p_purchased_on, v_stock, 'out', v_cat, 'confirmed',
    p_vendor_id, p_payment_method_id, left(trim('Stock purchase ' || coalesce(v_ref, '')), 200), nullif(trim(p_notes), ''),
    'manual', p_dedupe_key, 'ignored', auth.uid(), 'common', coalesce(p_payment_status, 'paid'),
    null,  -- paid_on: set only when a To pay bill is marked paid; a paid line counts on its date
    jsonb_build_object('stock_purchase', true))
  returning id into v_tx;

  if v_claim then
    insert into public.transactions (workspace_id, occurred_on, amount_minor, direction, category_id, category_status,
      vendor_id, payment_method_id, description, created_via, dedupe_key, reconciliation_status, created_by,
      channel, payment_status, paid_on, attributes)
    values (p_workspace_id, p_purchased_on, v_gst, 'out', v_gstcat, 'confirmed',
      p_vendor_id, p_payment_method_id, left(trim('GST on stock purchase ' || coalesce(v_ref, '')), 200),
      'manual', p_dedupe_key || '-gst', 'ignored', auth.uid(), 'common', coalesce(p_payment_status, 'paid'), null,
      jsonb_build_object('stock_purchase', true))
    returning id into v_gsttx;
  end if;

  insert into public.stock_purchases (workspace_id, transaction_id, gst_transaction_id, purchased_on, supplier, invoice_no,
    invoice_total_minor, gst_minor, gst_claimed, created_by)
  values (p_workspace_id, v_tx, v_gsttx, p_purchased_on, v_supp, v_inv, p_invoice_total_minor, v_gst, v_claim, auth.uid())
  returning id into v_id;

  return jsonb_build_object('id', v_id, 'transaction_id', v_tx, 'gst_transaction_id', v_gsttx,
    'stock_minor', v_stock, 'gst_minor', case when v_claim then v_gst else 0 end, 'invoice_total_minor', p_invoice_total_minor);
end;
$$;
revoke all on function public.record_stock_purchase(uuid, date, text, text, bigint, bigint, boolean, uuid, uuid, text, text, text) from public, anon;
grant execute on function public.record_stock_purchase(uuid, date, text, text, bigint, bigint, boolean, uuid, uuid, text, text, text) to authenticated;

-- Order cost of goods is kept as first read ("captured at the time of sale"):
-- a later sync, after the Shopify cost per item changed, does not rewrite it.
-- An admin fix can set app.recompute_cogs = 'on' for its transaction.
create or replace function private.orders_keep_cogs() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.cogs_minor is not null and new.cogs_minor is distinct from old.cogs_minor
     and coalesce(current_setting('app.recompute_cogs', true), '') <> 'on' then
    new.cogs_minor := old.cogs_minor;
  end if;
  return new;
end;
$$;
create trigger orders_keep_cogs before update of cogs_minor on public.orders
  for each row execute function private.orders_keep_cogs();

-- ---------------------------------------------------------------- 4. sales channels
create or replace function private.default_sales_channel(p_tags jsonb, p_source text)
returns text
language sql immutable
set search_path = ''
as $$
  select case
    when exists (select 1 from jsonb_array_elements_text(coalesce(p_tags, '[]')) t where lower(trim(t)) = 'offline sales')
      or lower(coalesce(p_source, '')) = 'quick_sale'                                                    then 'offline'
    when exists (select 1 from jsonb_array_elements_text(coalesce(p_tags, '[]')) t where lower(trim(t)) = 'b2b')    then 'b2b'
    when exists (select 1 from jsonb_array_elements_text(coalesce(p_tags, '[]')) t where lower(trim(t)) = 'amazon') then 'amazon'
    else 'shopify'
  end;
$$;

-- Orders already synced keep their channel; the rules apply to orders synced from now on.

-- ---------------------------------------------------------------- 5. the MIS
-- One period of the MIS. Every line comes back with n, the number of records
-- behind it, so the page can tell "no data" from a real zero. Ratios are null
-- when their denominator is zero (the page shows "Not available").
-- With a channel chosen, ledger costs tagged to that channel count; costs
-- tagged "common" and Operating Expenses are not split by channel.
create or replace function private.mis(p_workspace_id uuid, p_from date, p_to date, p_channel text default null)
returns table (sort int, key text, value numeric, n bigint)
language plpgsql stable security invoker
set search_path = ''
as $$
declare
  o record;
  s record;
  l record;
  v_net numeric; v_gp numeric; v_sell numeric; v_cm1 numeric; v_mkt numeric; v_cm2 numeric; v_opex numeric; v_ebitda numeric;
  v_online_ads numeric;
begin
  perform private.require_permissions(p_workspace_id, array['finance.read','sales.read','logistics.read']);
  if p_channel is not null and p_channel not in ('shopify','offline','amazon','b2b') then
    raise exception 'unknown sales channel %', p_channel using errcode = '22023';
  end if;

  select coalesce(sum(x.gross_minor), 0)                                                                as gross,
         coalesce(sum(x.discount_minor), 0)                                                             as discounts,
         coalesce(sum(x.gross_minor - x.discount_minor) filter (where x.status = 'cancelled'), 0)        as cancellations,
         coalesce(sum(x.gross_minor - x.discount_minor) filter (where x.status in ('rto','returned')), 0) as returns,
         coalesce(sum(x.tax_minor) filter (where x.kept), 0)                                            as gst,
         coalesce(sum(x.cogs_minor) filter (where x.kept), 0)                                           as cogs,
         count(*) filter (where x.kept and x.cogs_minor is null)                                        as cogs_missing,
         count(*)                                                                                       as placed,
         count(*) filter (where x.kept)                                                                 as kept,
         count(*) filter (where x.status = 'cancelled')                                                 as cancelled,
         count(*) filter (where x.status in ('rto','returned'))                                         as rto,
         count(*) filter (where x.status in ('fulfilled','delivered','rto','returned'))                 as shipped,
         count(*) filter (where x.kept and x.is_first_order)                                            as new_customers,
         count(*) filter (where x.kept and x.is_first_order = false)                                    as returning,
         count(*) filter (where x.kept and x.is_first_order is not null)                                as known_customer,
         count(*) filter (where x.kept and x.sales_channel = 'offline')                                 as offline_orders,
         count(*) filter (where x.kept and x.sales_channel = 'shopify' and x.is_first_order)            as new_online,
         coalesce(sum(x.gross_minor - x.discount_minor - x.tax_minor) filter (where x.kept and x.sales_channel = 'shopify'), 0) as online_net
    into o
  from (
    select od.*, od.status not in ('cancelled','rto','returned') as kept
    from public.orders od
    where od.workspace_id = p_workspace_id
      and (od.placed_at at time zone 'Asia/Kolkata')::date between p_from and p_to
      and (p_channel is null or od.sales_channel = p_channel)
  ) x;

  select coalesce(sum(coalesce(sh.freight_minor, 0) + coalesce(sh.rto_charge_minor, 0)), 0) as freight,
         count(*) filter (where sh.freight_minor is not null or sh.rto_charge_minor is not null) as billed
    into s
  from public.shipments sh
  join public.orders od on od.workspace_id = sh.workspace_id and od.id = sh.order_id
  where sh.workspace_id = p_workspace_id
    and (od.placed_at at time zone 'Asia/Kolkata')::date between p_from and p_to
    and (p_channel is null or od.sales_channel = p_channel);

  select
    coalesce(sum(t.signed) filter (where t.in_view and t.line = 'sell_shipping'), 0)      as ship,      count(*) filter (where t.in_view and t.line = 'sell_shipping')      as ship_n,
    coalesce(sum(t.signed) filter (where t.in_view and t.line = 'sell_payment_fees'), 0)  as fees,      count(*) filter (where t.in_view and t.line = 'sell_payment_fees')  as fees_n,
    coalesce(sum(t.signed) filter (where t.in_view and t.line = 'sell_packaging'), 0)     as pack,      count(*) filter (where t.in_view and t.line = 'sell_packaging')     as pack_n,
    coalesce(sum(t.signed) filter (where t.in_view and t.line = 'mkt_ads'), 0)            as ads,       count(*) filter (where t.in_view and t.line = 'mkt_ads')            as ads_n,
    -- online ad spend is Online plus Common ads, whichever channel is in view
    coalesce(sum(t.signed) filter (where t.line = 'mkt_ads' and t.channel in ('shopify','common')), 0) as online_ads,
    count(*) filter (where t.line = 'mkt_ads' and t.channel in ('shopify','common'))                  as online_ads_n,
    -- order and marketing costs shared by every channel: left out of a channel's view
    coalesce(sum(t.signed) filter (where t.channel = 'common' and t.line in
      ('sell_shipping','sell_payment_fees','sell_packaging','mkt_ads','mkt_partner','mkt_offline_events')), 0) as common_cost,
    coalesce(sum(t.signed) filter (where t.in_view and t.line = 'mkt_partner'), 0)        as partner,   count(*) filter (where t.in_view and t.line = 'mkt_partner')        as partner_n,
    coalesce(sum(t.signed) filter (where t.in_view and t.line = 'mkt_offline_events'), 0) as events,    count(*) filter (where t.in_view and t.line = 'mkt_offline_events') as events_n,
    coalesce(sum(t.signed) filter (where t.in_view and t.line = 'opx_team'), 0)           as team,      count(*) filter (where t.in_view and t.line = 'opx_team')           as team_n,
    coalesce(sum(t.signed) filter (where t.in_view and t.line = 'opx_software'), 0)       as software,  count(*) filter (where t.in_view and t.line = 'opx_software')       as software_n,
    coalesce(sum(t.signed) filter (where t.in_view and t.line = 'opx_compliance'), 0)     as compliance,count(*) filter (where t.in_view and t.line = 'opx_compliance')     as compliance_n,
    coalesce(sum(t.signed) filter (where t.in_view and t.line = 'opx_office'), 0)         as office,    count(*) filter (where t.in_view and t.line = 'opx_office')         as office_n,
    coalesce(sum(t.signed) filter (where t.in_view and t.line = 'opx_to_confirm'), 0)     as confirm,   count(*) filter (where t.in_view and t.line = 'opx_to_confirm')     as confirm_n
    into l
  from (
    select private.mis_shipping_dedup(private.mis_line(coalesce(op.option_key, 'unknown')), tr.created_via) as line, tr.channel,
           (p_channel is null or tr.channel = p_channel) as in_view,
           case tr.direction when 'out' then tr.amount_minor else -tr.amount_minor end as signed
    from public.transactions tr
    left join private.category_options(p_workspace_id) op on op.category_id = tr.category_id
    where tr.workspace_id = p_workspace_id and tr.occurred_on between p_from and p_to and tr.category_id is not null
  ) t;

  v_net  := o.gross - o.discounts - o.cancellations - o.returns - o.gst;
  v_gp   := v_net - o.cogs;
  v_sell := (s.freight + l.ship) + l.fees + l.pack;
  v_cm1  := v_gp - v_sell;
  v_mkt  := l.ads + l.partner + l.events;
  v_cm2  := v_cm1 - v_mkt;
  v_online_ads := l.online_ads;

  return query values
    (10,  'gross_sales',        o.gross::numeric,         o.placed),
    (20,  'discounts',          o.discounts::numeric,     o.placed),
    (30,  'cancellations',      o.cancellations::numeric, o.cancelled),
    (40,  'returns_rto',        o.returns::numeric,       o.rto),
    (50,  'gst_collected',      o.gst::numeric,           o.kept),
    (60,  'net_revenue',        v_net,                    o.placed),
    (70,  'cogs',               o.cogs::numeric,          o.kept - o.cogs_missing),
    (75,  'cogs_missing',       o.cogs_missing::numeric,  o.cogs_missing),
    (80,  'gross_profit',       v_gp,                     o.placed),
    (100, 'sell_shipping',      (s.freight + l.ship)::numeric, s.billed + l.ship_n),
    (110, 'sell_payment_fees',  l.fees::numeric,          l.fees_n),
    (120, 'sell_packaging',     l.pack::numeric,          l.pack_n),
    (130, 'selling_total',      v_sell,                   s.billed + l.ship_n + l.fees_n + l.pack_n),
    (140, 'cm1',                v_cm1,                    o.placed),
    (200, 'mkt_ads',            l.ads::numeric,           l.ads_n),
    (210, 'mkt_partner',        l.partner::numeric,       l.partner_n),
    (220, 'mkt_offline_events', l.events::numeric,        l.events_n),
    (230, 'marketing_total',    v_mkt,                    l.ads_n + l.partner_n + l.events_n),
    (240, 'cm2',                v_cm2,                    o.placed);

  if p_channel is null then
    v_opex := l.team + l.software + l.compliance + l.office + l.confirm;
    v_ebitda := v_cm2 - v_opex;
    return query values
      (300, 'opx_team',        l.team::numeric,       l.team_n),
      (310, 'opx_software',    l.software::numeric,   l.software_n),
      (320, 'opx_compliance',  l.compliance::numeric, l.compliance_n),
      (330, 'opx_office',      l.office::numeric,     l.office_n),
      (340, 'opx_to_confirm',  l.confirm::numeric,    l.confirm_n),
      (350, 'opex_total',      v_opex,                l.team_n + l.software_n + l.compliance_n + l.office_n + l.confirm_n),
      (360, 'ebitda',          v_ebitda,              o.placed),
      (520, 'breakeven_net_revenue', case when v_cm2 > 0 and v_net > 0 then round(v_opex / (v_cm2 / v_net)) end, o.placed);
  end if;

  return query values
    (400, 'orders',            o.kept::numeric,          o.kept),
    (401, 'orders_placed',     o.placed::numeric,        o.placed),
    (402, 'cancelled_orders',  o.cancelled::numeric,     o.cancelled),
    (403, 'rto_orders',        o.rto::numeric,           o.rto),
    (404, 'shipped_orders',    o.shipped::numeric,       o.shipped),
    (405, 'new_customers',     o.new_customers::numeric, o.new_customers),
    (406, 'returning_orders',  o.returning::numeric,     o.returning),
    (407, 'offline_orders',    o.offline_orders::numeric, o.offline_orders),
    (408, 'new_online_customers', o.new_online::numeric, o.new_online),
    (409, 'online_net_revenue', o.online_net::numeric,   o.kept),
    (410, 'online_ads',        v_online_ads,             l.online_ads_n),
    (411, 'common_cost',       case when p_channel is not null then l.common_cost::numeric end, 0),
    (500, 'aov',               round(v_net / nullif(o.kept, 0)),                         o.kept),
    (501, 'rto_rate',          o.rto::numeric / nullif(o.shipped, 0),                    o.shipped),
    (502, 'cancel_rate',       o.cancelled::numeric / nullif(o.placed, 0),               o.placed),
    (503, 'discount_pct',      o.discounts::numeric / nullif(o.gross, 0),                o.placed),
    (504, 'repeat_rate',       o.returning::numeric / nullif(o.known_customer, 0),       o.known_customer),
    -- online figures only in the All and Online views, offline ones only in All and Offline
    (505, 'cac_online',        case when coalesce(p_channel, 'shopify') = 'shopify' then round(v_online_ads / nullif(o.new_online, 0)) end, o.new_online),
    (506, 'offline_cost_per_order', case when coalesce(p_channel, 'offline') = 'offline' then round(l.events / nullif(o.offline_orders, 0)) end, o.offline_orders),
    (507, 'roas',              case when coalesce(p_channel, 'shopify') = 'shopify' and o.online_net > 0 then o.online_net::numeric / nullif(v_online_ads, 0) end, l.online_ads_n);
end;
$$;

-- Ledger costs by MIS line and category, for row breakdowns and Accounting.
create or replace function private.mis_breakdown(p_workspace_id uuid, p_from date, p_to date, p_channel text default null)
returns table (line text, category_id uuid, label text, value numeric, n bigint)
language sql stable security invoker
set search_path = ''
as $$
  select private.mis_shipping_dedup(private.mis_line(coalesce(op.option_key, 'unknown')), tr.created_via) as line, c.id, c.name,
         sum(case tr.direction when 'out' then tr.amount_minor else -tr.amount_minor end)::numeric, count(*)
  from public.transactions tr
  join public.categories c on c.id = tr.category_id
  left join private.category_options(p_workspace_id) op on op.category_id = tr.category_id
  where tr.workspace_id = p_workspace_id and tr.occurred_on between p_from and p_to
    and (p_channel is null or tr.channel = p_channel)
  group by 1, 2, 3
  order by 1, 4 desc;
$$;

revoke all on function private.mis(uuid, date, date, text) from public, anon;
revoke all on function private.mis_breakdown(uuid, date, date, text) from public, anon;
revoke all on function private.category_options(uuid) from public, anon;
grant execute on function private.mis(uuid, date, date, text) to authenticated, service_role;
grant execute on function private.mis_breakdown(uuid, date, date, text) to authenticated, service_role;
grant execute on function private.category_options(uuid) to authenticated, service_role;
grant execute on function private.mis_line(text) to authenticated, service_role;
grant execute on function private.default_sales_channel(jsonb, text) to authenticated, service_role;

insert into public.metric_definitions (key, name, description, unit, dimensions, required_permission, version, sql_template) values
('mis', 'MIS',
 'Net revenue to EBITDA for the period: Fulfilment & Selling (CM1), Marketing & Customer Acquisition (CM2), Operating Expenses (EBITDA), with key numbers. n is the count of records behind each line.',
 'money', '{channel}', 'finance.read', 1,
 $q$select p.sort, p.key, p.value, p.n from private.mis(:workspace_id, :from, :to, :channel) p order by p.sort$q$),

('mis_monthly', 'MIS by month',
 'The MIS lines for each calendar month in the range; the first and last month are clipped to the range.',
 'money', '{month,channel}', 'finance.read', 1,
 $q$select m::date as month, p.sort, p.key, p.value, p.n
from generate_series(date_trunc('month', :from::timestamp), date_trunc('month', :to::timestamp), interval '1 month') m
cross join lateral private.mis(:workspace_id, greatest(m::date, :from), least((m + interval '1 month - 1 day')::date, :to), :channel) p
order by 1, 2$q$),

('mis_breakdown', 'MIS lines by category',
 'Ledger costs per MIS line and category (sub-categories under their own name), incurred in the period.',
 'money', '{category,channel}', 'finance.read', 1,
 $q$select b.line, b.category_id, b.label, b.value, b.n from private.mis_breakdown(:workspace_id, :from, :to, :channel) b$q$),

('mis_line_totals', 'MIS lines totalled',
 'Ledger costs per MIS line incurred in the period (the totals of mis_breakdown), for Accounting.',
 'money', '{channel}', 'finance.read', 1,
 $q$select b.line, sum(b.value) as value, sum(b.n) as n from private.mis_breakdown(:workspace_id, :from, :to, :channel) b group by b.line$q$),

('mis_events', 'Offline event costs',
 'Offline events costs per event name in the period.',
 'money', '{event}', 'finance.read', 1,
 $q$select coalesce(nullif(trim(t.event_name), ''), 'No event name') as event, sum(t.amount_minor) as value, count(*) as n
from transactions t
join private.category_options(:workspace_id) op on op.category_id = t.category_id
where t.workspace_id = :workspace_id and t.occurred_on between :from and :to and t.direction = 'out'
  and private.mis_line(op.option_key) = 'mkt_offline_events'
group by 1
order by 2 desc$q$),

('money_out', 'Money out outside the P&L',
 'Stock purchases, assets and money movements (GST paid, drawings, loan repayment, income tax, capital put in), cash basis: paid lines by the date paid.',
 'money', '{category}', 'finance.read', 1,
 $q$select private.mis_line(op.option_key) as line,
       sum(case t.direction when 'out' then t.amount_minor else 0 end) as money_out,
       sum(case t.direction when 'in' then t.amount_minor else 0 end) as money_in,
       count(*) as n
from transactions t
join private.category_options(:workspace_id) op on op.category_id = t.category_id
where t.workspace_id = :workspace_id and t.payment_status = 'paid'
  and coalesce(t.paid_on, t.occurred_on) between :from and :to
  and private.mis_line(op.option_key) in ('stock_purchase','asset_purchase','mm_gst_paid','mm_drawings','mm_loan_repayment','mm_income_tax','mm_capital_in')
group by 1$q$),

('stock_monthly', 'Stock purchases by month',
 'Money paid for stock per calendar month within the range, cash basis like money_out: paid Stock purchase lines by the date paid (GST claimed as credit is not stock).',
 'money', '{month}', 'finance.read', 1,
 $q$select m::date as month, coalesce(sum(x.amount_minor), 0) as value, count(x.id) as n
from generate_series(date_trunc('month', :from::timestamp), date_trunc('month', :to::timestamp), interval '1 month') m
left join (
  select t.id, t.amount_minor, coalesce(t.paid_on, t.occurred_on) as on_date
  from transactions t
  join private.category_options(:workspace_id) op on op.category_id = t.category_id
  where t.workspace_id = :workspace_id and t.payment_status = 'paid' and t.direction = 'out'
    and private.mis_line(op.option_key) = 'stock_purchase'
) x on x.on_date between greatest(m::date, :from) and least((m + interval '1 month - 1 day')::date, :to)
group by 1
order by 1$q$),

-- Cash figures: a bill still To pay is not cash out yet; a paid bill counts on the day it was paid.
('net_cash_flow', 'Net cash flow',
 'All in minus all out, excluding transfers and unpaid bills, by the date the money moved.',
 'money', '{day,week,month}', 'finance.read', 2,
 $q$select coalesce(sum(case t.direction when 'in' then t.amount_minor else -t.amount_minor end), 0) as value
from transactions t left join categories c on c.id = t.category_id
where t.workspace_id = :workspace_id and t.payment_status = 'paid'
  and coalesce(t.paid_on, t.occurred_on) between :from and :to
  and c.kind is distinct from 'transfer'$q$),

('cash_in_out', 'Cash in and out',
 'Money in and money out (excluding transfers and unpaid bills) in the period, cash basis.',
 'money', '{month}', 'finance.read', 2,
 $q$select coalesce(sum(t.amount_minor) filter (where t.direction = 'in'), 0) as cash_in,
       coalesce(sum(t.amount_minor) filter (where t.direction = 'out'), 0) as cash_out,
       coalesce(sum(case t.direction when 'in' then t.amount_minor else -t.amount_minor end), 0) as value
from transactions t left join categories c on c.id = t.category_id
where t.workspace_id = :workspace_id and t.payment_status = 'paid'
  and coalesce(t.paid_on, t.occurred_on) between :from and :to
  and c.kind is distinct from 'transfer'$q$),

('cash_monthly', 'Cash in and out by month',
 'Money in, money out and the net (excluding transfers and unpaid bills) per calendar month, cash basis, within the range.',
 'money', '{month}', 'finance.read', 2,
 $q$select m::date as month,
       coalesce(sum(t.amount_minor) filter (where t.direction = 'in'), 0) as cash_in,
       coalesce(sum(t.amount_minor) filter (where t.direction = 'out'), 0) as cash_out,
       coalesce(sum(case t.direction when 'in' then t.amount_minor else -t.amount_minor end), 0) as value
from generate_series(date_trunc('month', :from::timestamp), date_trunc('month', :to::timestamp), interval '1 month') m
left join (transactions t left join categories c on c.id = t.category_id)
  on t.workspace_id = :workspace_id and t.payment_status = 'paid'
 and coalesce(t.paid_on, t.occurred_on) between greatest(m::date, :from) and least((m + interval '1 month - 1 day')::date, :to)
 and c.kind is distinct from 'transfer'
group by 1
order by 1$q$);
