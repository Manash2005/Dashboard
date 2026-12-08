-- =============================================================================
-- 0400 Metrics for the Analytics page's custom date ranges.
-- pnl_monthly v2 clips the first and last month to the range, so monthly bars
-- for 15 Oct - 10 Nov add up to the P&L for 15 Oct - 10 Nov. v1 stays as it was.
-- =============================================================================

insert into public.metric_definitions (key, name, description, unit, dimensions, required_permission, version, sql_template) values
('pnl_monthly', 'P&L by month',
 'The P&L lines for each calendar month in the range; the first and last month are clipped to the range.',
 'money', '{month,channel}', 'finance.read', 2,
 $q$select m::date as month, p.sort, p.key, p.value
from generate_series(date_trunc('month', :from::timestamp), date_trunc('month', :to::timestamp), interval '1 month') m
cross join lateral private.pnl(:workspace_id, greatest(m::date, :from), least((m + interval '1 month - 1 day')::date, :to), :channel) p
order by 1, 2$q$),

('cash_monthly', 'Cash in and out by month',
 'Money in, money out and the net (excluding transfers) per calendar month, cash basis, within the range.',
 'money', '{month}', 'finance.read', 1,
 $q$select m::date as month,
       coalesce(sum(t.amount_minor) filter (where t.direction = 'in'), 0) as cash_in,
       coalesce(sum(t.amount_minor) filter (where t.direction = 'out'), 0) as cash_out,
       coalesce(sum(case t.direction when 'in' then t.amount_minor else -t.amount_minor end), 0) as value
from generate_series(date_trunc('month', :from::timestamp), date_trunc('month', :to::timestamp), interval '1 month') m
left join (transactions t left join categories c on c.id = t.category_id)
  on t.workspace_id = :workspace_id
 and t.occurred_on between greatest(m::date, :from) and least((m + interval '1 month - 1 day')::date, :to)
 and c.kind is distinct from 'transfer'
group by 1
order by 1$q$);
