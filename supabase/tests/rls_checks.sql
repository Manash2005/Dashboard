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

-- Every built-in metric template compiles and runs against the seed.
do $$
declare
  m record;
  q text;
begin
  for m in select key, sql_template from public.metric_definitions where workspace_id is null loop
    q := replace(m.sql_template, ':workspace_id', '''b0000000-0000-4000-8000-000000000001''::uuid');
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

-- Deleting a workspace removes all its data and nothing else.
delete from public.workspaces where id = 'b0000000-0000-4000-8000-000000000002';
select pg_temp.ok((select count(*) from public.transactions where workspace_id = 'b0000000-0000-4000-8000-000000000002') = 0,
                  'workspace delete cascades');
select pg_temp.ok((select count(*) from public.transactions where workspace_id = 'b0000000-0000-4000-8000-000000000001') > 1000,
                  'other workspaces untouched by delete');

select 'all access and integrity checks passed' as result;

rollback;
