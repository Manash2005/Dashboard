-- =============================================================================
-- 0800 Reference data needed in every environment (production included):
-- permissions, built-in employee types, built-in metric definitions, and the
-- defaults every new workspace gets. Test/demo data lives in supabase/seed.sql.
-- =============================================================================

insert into public.permissions (key, description) values
  ('workspace.manage',  'Edit workspace settings, plan and lifecycle'),
  ('members.manage',    'Invite, change and remove members; manage custom employee types'),
  ('finance.read',      'Read ledger: transactions, categories, vendors, payment methods, rules, recurring expenses, reconciliation'),
  ('finance.write',     'Edit the ledger, categories, vendors, rules and reconciliation decisions'),
  ('invoices.read',     'Read sales and purchase invoices'),
  ('invoices.write',    'Create and edit invoices'),
  ('sales.read',        'Read orders and checkouts'),
  ('sales.write',       'Edit orders and checkouts'),
  ('logistics.read',    'Read shipments, couriers, RTO and COD'),
  ('logistics.write',   'Edit shipments'),
  ('marketing.read',    'Read ad spend, ROAS and CAC metrics'),
  ('imports.read',      'Read uploaded files, raw connector payloads and imports'),
  ('imports.write',     'Upload workbooks, confirm mappings, commit and roll back imports'),
  ('sources.read',      'Read connected sources and sync history'),
  ('sources.manage',    'Connect, configure and disconnect sources'),
  ('dashboards.read',   'View dashboards'),
  ('dashboards.write',  'Create and edit dashboards and widgets'),
  ('ai.review',         'Review and accept or reject AI suggestions'),
  ('audit.read',        'Read the workspace audit log'),
  ('exports.create',    'Generate the CA export pack'),
  ('assistant.use',     'Use the assistant and its channels');

-- Built-in employee types. Workspaces can add their own later (employee_types
-- with workspace_id set) without a migration.
insert into public.employee_types (workspace_id, code, name, description, is_system) values
  (null, 'ops',      'Operations', 'Logistics, orders and inventory. No bank, P&L or ad views.', true),
  (null, 'accounts', 'Accounts',   'Ledger, invoices, reconciliation and exports. No ads or strategy views.', true),
  (null, 'other',    'Other',      'Read-only dashboards.', true);

insert into public.employee_type_permissions (employee_type_id, permission_key)
select et.id, p.key
from public.employee_types et
join (values
  ('ops', 'sales.read'), ('ops', 'logistics.read'), ('ops', 'logistics.write'),
  ('ops', 'sources.read'), ('ops', 'dashboards.read'), ('ops', 'assistant.use'),

  ('accounts', 'finance.read'), ('accounts', 'finance.write'),
  ('accounts', 'invoices.read'), ('accounts', 'invoices.write'),
  ('accounts', 'sales.read'), ('accounts', 'logistics.read'),
  ('accounts', 'imports.read'), ('accounts', 'imports.write'),
  ('accounts', 'sources.read'), ('accounts', 'dashboards.read'),
  ('accounts', 'ai.review'), ('accounts', 'audit.read'),
  ('accounts', 'exports.create'), ('accounts', 'assistant.use'),

  ('other', 'dashboards.read')
) as p(code, key) on p.code = et.code
where et.workspace_id is null;

-- ---------------------------------------------------------------------------
-- Built-in metrics (DATA_MODELS.md section 10). Parameters bound by the API:
-- :workspace_id, :from, :to (and :prev_from, :prev_to for comparisons).
-- The metrics compiler adds GROUP BY for the requested dimension.
-- Changing one of these means inserting a new version, never editing.
-- ---------------------------------------------------------------------------
insert into public.metric_definitions (key, name, description, unit, dimensions, required_permission, sql_template) values
('revenue', 'Revenue',
 'Sum of in transactions in revenue categories, by transaction date.',
 'money', '{category,day,week,month}', 'finance.read',
 $q$select coalesce(sum(t.amount_minor), 0) as value
from transactions t join categories c on c.id = t.category_id
where t.workspace_id = :workspace_id and t.occurred_on between :from and :to
  and t.direction = 'in' and c.kind = 'revenue'$q$),

('expenses_total', 'Total expenses',
 'Sum of out transactions in cogs and opex categories, excluding taxes and transfers.',
 'money', '{category,vendor,day,week,month}', 'finance.read',
 $q$select coalesce(sum(t.amount_minor), 0) as value
from transactions t join categories c on c.id = t.category_id
where t.workspace_id = :workspace_id and t.occurred_on between :from and :to
  and t.direction = 'out' and c.kind in ('cogs','opex')$q$),

('net_cash_flow', 'Net cash flow',
 'All in minus all out, excluding transfers, by transaction date.',
 'money', '{day,week,month}', 'finance.read',
 $q$select coalesce(sum(case t.direction when 'in' then t.amount_minor else -t.amount_minor end), 0) as value
from transactions t left join categories c on c.id = t.category_id
where t.workspace_id = :workspace_id and t.occurred_on between :from and :to
  and c.kind is distinct from 'transfer'$q$),

('net_profit', 'Net profit (cash basis)',
 'Revenue minus total expenses.',
 'money', '{day,week,month}', 'finance.read',
 $q$select coalesce(sum(t.amount_minor) filter (where t.direction = 'in'  and c.kind = 'revenue'), 0)
     - coalesce(sum(t.amount_minor) filter (where t.direction = 'out' and c.kind in ('cogs','opex')), 0) as value
from transactions t join categories c on c.id = t.category_id
where t.workspace_id = :workspace_id and t.occurred_on between :from and :to$q$),

('monthly_burn', 'Monthly burn',
 'Total expenses plus tax outflows, per calendar month.',
 'money', '{month}', 'finance.read',
 $q$select coalesce(sum(t.amount_minor), 0) as value
from transactions t join categories c on c.id = t.category_id
where t.workspace_id = :workspace_id and t.occurred_on between :from and :to
  and t.direction = 'out' and c.kind in ('cogs','opex','tax')$q$),

('shipping_cost_per_order', 'Shipping cost per order',
 '(Freight + RTO charges) / shipments dispatched in the period.',
 'money', '{courier,month}', 'logistics.read',
 $q$select coalesce(sum(coalesce(s.freight_minor,0) + coalesce(s.rto_charge_minor,0))::numeric
              / nullif(count(*), 0), 0) as value
from shipments s
where s.workspace_id = :workspace_id and s.shipped_at::date between :from and :to$q$),

('rto_rate', 'RTO rate',
 'RTO shipments / shipments dispatched in the period.',
 'percent', '{courier,month}', 'logistics.read',
 $q$select coalesce(count(*) filter (where s.status = 'rto')::numeric / nullif(count(*), 0), 0) as value
from shipments s
where s.workspace_id = :workspace_id and s.shipped_at::date between :from and :to$q$),

('cod_pending', 'COD pending remittance',
 'COD amount delivered but not yet remitted by the courier (as of :to).',
 'money', '{courier}', 'logistics.read',
 $q$select coalesce(sum(s.cod_amount_minor), 0) as value
from shipments s
where s.workspace_id = :workspace_id and s.status = 'delivered' and s.cod_amount_minor > 0
  and s.delivered_at::date <= :to and (s.cod_remitted_at is null or s.cod_remitted_at::date > :to)$q$),

('roas', 'ROAS',
 'Revenue of ad-attributed orders / ad spend (Meta + Google).',
 'ratio', '{channel,month}', 'marketing.read',
 $q$with rev as (
  select coalesce(sum(o.gross_minor - o.discount_minor), 0) as v from orders o
  where o.workspace_id = :workspace_id and o.placed_at::date between :from and :to
    and o.attributed_channel in ('meta','google') and o.status not in ('cancelled','rto','returned')
), spend as (
  select coalesce(sum(t.amount_minor), 0) as v from transactions t join categories c on c.id = t.category_id
  where t.workspace_id = :workspace_id and t.occurred_on between :from and :to
    and t.direction = 'out' and c.system_key in ('ads_meta','ads_google')
)
select coalesce(rev.v::numeric / nullif(spend.v, 0), 0) as value from rev, spend$q$),

('cac_blended', 'Blended CAC',
 'Total ad spend / new customers in the period.',
 'money', '{month}', 'marketing.read',
 $q$with spend as (
  select coalesce(sum(t.amount_minor), 0) as v from transactions t join categories c on c.id = t.category_id
  where t.workspace_id = :workspace_id and t.occurred_on between :from and :to
    and t.direction = 'out' and c.system_key in ('ads_meta','ads_google')
), newc as (
  select count(*) as v from orders o
  where o.workspace_id = :workspace_id and o.placed_at::date between :from and :to and o.is_first_order
)
select coalesce(spend.v::numeric / nullif(newc.v, 0), 0) as value from spend, newc$q$),

('abandoned_checkout_value', 'Abandoned checkout value',
 'Sum of cart value where checkout status = abandoned.',
 'money', '{day,week,month}', 'sales.read',
 $q$select coalesce(sum(k.cart_value_minor), 0) as value
from checkouts k
where k.workspace_id = :workspace_id and k.created_at_source::date between :from and :to
  and k.status = 'abandoned'$q$),

('recovery_rate', 'Checkout recovery rate',
 'Recovered checkouts / (abandoned + recovered) checkouts.',
 'percent', '{month}', 'sales.read',
 $q$select coalesce(count(*) filter (where k.status = 'recovered')::numeric
              / nullif(count(*) filter (where k.status in ('abandoned','recovered')), 0), 0) as value
from checkouts k
where k.workspace_id = :workspace_id and k.created_at_source::date between :from and :to$q$),

('unreconciled_count', 'Unreconciled transactions',
 'Transactions with reconciliation_status = unmatched.',
 'count', '{month}', 'finance.read',
 $q$select count(*) as value from transactions t
where t.workspace_id = :workspace_id and t.occurred_on between :from and :to
  and t.reconciliation_status = 'unmatched'$q$),

('uncategorized_count', 'Uncategorized transactions',
 'Transactions with category_status = uncategorized (or only suggested).',
 'count', '{month}', 'finance.read',
 $q$select count(*) as value from transactions t
where t.workspace_id = :workspace_id and t.occurred_on between :from and :to
  and t.category_status in ('uncategorized','suggested')$q$),

('overspend_vs_prev', 'Overspend vs previous period',
 'Category spend minus the same category in the previous period.',
 'money', '{category}', 'finance.read',
 $q$select c.id as category_id, c.name,
       coalesce(sum(t.amount_minor) filter (where t.occurred_on between :from and :to), 0)
     - coalesce(sum(t.amount_minor) filter (where t.occurred_on between :prev_from and :prev_to), 0) as value
from transactions t join categories c on c.id = t.category_id
where t.workspace_id = :workspace_id and t.direction = 'out' and c.kind in ('cogs','opex')
  and t.occurred_on between :prev_from and :to
group by c.id, c.name$q$);

-- ---------------------------------------------------------------------------
-- Defaults for every new workspace (standard categories + default dashboard),
-- and the creator becomes its first founder.
-- ---------------------------------------------------------------------------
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
    ('Payment gateway fees',        'opex',     'payment_gateway_fees',  250),
    ('Software and subscriptions',  'opex',     'software',              260),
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

create or replace function private.on_workspace_created()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  perform private.seed_workspace_defaults(new.id);
  if new.created_by is not null then
    insert into public.memberships (workspace_id, user_id, role)
    values (new.id, new.created_by, 'founder')
    on conflict (workspace_id, user_id) do nothing;
  end if;
  return new;
end;
$$;

create trigger workspaces_after_insert after insert on public.workspaces
  for each row execute function private.on_workspace_created();
