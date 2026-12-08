-- =============================================================================
-- 1000 Run metric definitions from the app.
--
-- Totals are computed only here, from metric_definitions. Both functions are
-- SECURITY INVOKER, so row-level security applies to everything they read.
-- They also check the metric's required_permission, so a user without access
-- gets an error instead of a misleading zero.
-- sql_template is writable by the backend only; the substituted values are a
-- uuid and dates, quoted as literals.
-- =============================================================================

create or replace function public.run_metric(
  p_workspace_id uuid,
  p_key          text,
  p_from         date,
  p_to           date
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

  -- previous period: the same number of whole months for month-aligned ranges,
  -- otherwise the same number of days
  if p_from = date_trunc('month', p_from) and p_to + 1 = date_trunc('month', p_to + 1) then
    v_months := (extract(year from age(p_to + 1, p_from)) * 12 + extract(month from age(p_to + 1, p_from)))::int;
  end if;

  q := m.sql_template;
  q := replace(q, ':workspace_id', quote_literal(p_workspace_id) || '::uuid');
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

-- One value per calendar month, for single-value metrics.
create or replace function public.run_metric_monthly(
  p_workspace_id uuid,
  p_key          text,
  p_first_month  date,
  p_last_month   date
)
returns table (month date, value numeric)
language sql stable security invoker
set search_path = public
as $$
  select g::date,
         (public.run_metric(p_workspace_id, p_key, g::date, (g + interval '1 month - 1 day')::date) -> 0 ->> 'value')::numeric
  from generate_series(date_trunc('month', p_first_month::timestamp),
                       date_trunc('month', p_last_month::timestamp),
                       interval '1 month') g
  order by 1;
$$;

revoke all on function public.run_metric(uuid, text, date, date) from public, anon;
revoke all on function public.run_metric_monthly(uuid, text, date, date) from public, anon;
grant execute on function public.run_metric(uuid, text, date, date) to authenticated, service_role;
grant execute on function public.run_metric_monthly(uuid, text, date, date) to authenticated, service_role;

insert into public.metric_definitions (key, name, description, unit, dimensions, required_permission, sql_template) values
('expenses_by_category', 'Expenses by category',
 'Total expenses (same rule as expenses_total) grouped by category, largest first.',
 'money', '{category}', 'finance.read',
 $q$select c.id as category_id, c.name as label, sum(t.amount_minor) as value
from transactions t join categories c on c.id = t.category_id
where t.workspace_id = :workspace_id and t.occurred_on between :from and :to
  and t.direction = 'out' and c.kind in ('cogs','opex')
group by c.id, c.name
order by value desc$q$);
