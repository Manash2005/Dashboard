-- =============================================================================
-- TEST / DEMO DATA ONLY. Adds the channel P&L data to the Acme Naturals demo
-- tenant: sales channel and COGS on orders, sub-categories under the new
-- expense parents, and six months of form-entered expenses.
--
-- Idempotent and scoped to workspace b0000000-...-0001. The same statements
-- run at the end of supabase/seed.sql, so `supabase db reset` includes them;
-- this file is for databases seeded before migration 1100.
-- =============================================================================

begin;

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
