-- =============================================================================
-- 0900 Row-level security
--
-- Every public table has RLS on. Tenant tables get policies from one helper so
-- all of them follow the same rule:
--   read  -> workspace_id in permitted_workspaces(<read permission>)
--   write -> workspace_id in permitted_workspaces(<write permission>)
-- The service role (backend workers) bypasses RLS. Platform admins hold no
-- memberships, so these policies return nothing to them.
-- =============================================================================

create or replace function private.apply_tenant_rls(
  p_table text,
  p_read  text,
  p_write text,
  p_ops   text[] default array['insert','update','delete']
)
returns void
language plpgsql
set search_path = ''
as $$
begin
  execute format('alter table public.%I enable row level security', p_table);

  execute format(
    'create policy %I on public.%I for select to authenticated
       using (workspace_id in (select private.permitted_workspaces(%L)))',
    p_table || '_read', p_table, p_read);

  if 'insert' = any (p_ops) then
    execute format(
      'create policy %I on public.%I for insert to authenticated
         with check (workspace_id in (select private.permitted_workspaces(%L)))',
      p_table || '_insert', p_table, p_write);
  end if;

  if 'update' = any (p_ops) then
    execute format(
      'create policy %I on public.%I for update to authenticated
         using (workspace_id in (select private.permitted_workspaces(%L)))
         with check (workspace_id in (select private.permitted_workspaces(%L)))',
      p_table || '_update', p_table, p_write, p_write);
  end if;

  if 'delete' = any (p_ops) then
    execute format(
      'create policy %I on public.%I for delete to authenticated
         using (workspace_id in (select private.permitted_workspaces(%L)))',
      p_table || '_delete', p_table, p_write);
  end if;
end;
$$;

--                                  table                     read               write              allowed writes
select private.apply_tenant_rls('sources',                'sources.read',    'sources.manage');
select private.apply_tenant_rls('sync_runs',              'sources.read',    'sources.manage',  '{}');            -- written by workers
select private.apply_tenant_rls('raw_files',              'imports.read',    'imports.write',   '{insert}');      -- immutable
select private.apply_tenant_rls('raw_records',            'imports.read',    'imports.write',   '{}');            -- written by workers
select private.apply_tenant_rls('mapping_templates',      'imports.read',    'imports.write');
select private.apply_tenant_rls('imports',                'imports.read',    'imports.write',   '{insert,update}');
select private.apply_tenant_rls('import_sheets',          'imports.read',    'imports.write');
select private.apply_tenant_rls('categories',             'finance.read',    'finance.write',   '{insert,update}'); -- deactivate, don't delete
select private.apply_tenant_rls('vendors',                'finance.read',    'finance.write');
select private.apply_tenant_rls('payment_methods',        'finance.read',    'finance.write');
select private.apply_tenant_rls('transactions',           'finance.read',    'finance.write');
select private.apply_tenant_rls('recurring_expenses',     'finance.read',    'finance.write');
select private.apply_tenant_rls('categorization_rules',   'finance.read',    'finance.write');
select private.apply_tenant_rls('reconciliation_matches', 'finance.read',    'finance.write');
select private.apply_tenant_rls('orders',                 'sales.read',      'sales.write');
select private.apply_tenant_rls('checkouts',              'sales.read',      'sales.write');
select private.apply_tenant_rls('shipments',              'logistics.read',  'logistics.write');
select private.apply_tenant_rls('invoices',               'invoices.read',   'invoices.write');
select private.apply_tenant_rls('ai_suggestions',         'ai.review',       'ai.review',       '{update}');      -- created by workers
select private.apply_tenant_rls('audit_log',              'audit.read',      'audit.read',      '{}');            -- append-only via trigger
select private.apply_tenant_rls('dashboards',             'dashboards.read', 'dashboards.write');
select private.apply_tenant_rls('widgets',                'dashboards.read', 'dashboards.write');
select private.apply_tenant_rls('channels',               'assistant.use',   'assistant.use');
select private.apply_tenant_rls('checkins',               'assistant.use',   'assistant.use',   '{update}');
select private.apply_tenant_rls('invitations',            'members.manage',  'members.manage',  '{insert,update}');

-- ---------------------------------------------------------------------------
-- Identity tables
-- ---------------------------------------------------------------------------
alter table public.profiles enable row level security;
create policy profiles_read on public.profiles for select to authenticated
  using (id = (select auth.uid()) or id in (select private.co_member_ids()));
create policy profiles_update_self on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

alter table public.platform_admins enable row level security;
create policy platform_admins_read on public.platform_admins for select to authenticated
  using (user_id = (select auth.uid()) or (select private.is_platform_admin()));
-- granting/revoking admin is done with the service role only

alter table public.workspaces enable row level security;
create policy workspaces_read on public.workspaces for select to authenticated
  using (id in (select private.member_workspaces()));
create policy workspaces_insert on public.workspaces for insert to authenticated
  with check (created_by = (select auth.uid()) and not (select private.is_platform_admin()));
create policy workspaces_update on public.workspaces for update to authenticated
  using (id in (select private.permitted_workspaces('workspace.manage')))
  with check (id in (select private.permitted_workspaces('workspace.manage')));
-- hard delete is a backend job (service role); founders set status = 'deleted'

alter table public.memberships enable row level security;
create policy memberships_read on public.memberships for select to authenticated
  using (workspace_id in (select private.member_workspaces()));
create policy memberships_insert on public.memberships for insert to authenticated
  with check (workspace_id in (select private.permitted_workspaces('members.manage')));
create policy memberships_update on public.memberships for update to authenticated
  using (workspace_id in (select private.permitted_workspaces('members.manage')))
  with check (workspace_id in (select private.permitted_workspaces('members.manage')));
create policy memberships_delete on public.memberships for delete to authenticated
  using (workspace_id in (select private.permitted_workspaces('members.manage')));

alter table public.permissions enable row level security;
create policy permissions_read on public.permissions for select to authenticated using (true);

alter table public.employee_types enable row level security;
create policy employee_types_read on public.employee_types for select to authenticated
  using (workspace_id is null or workspace_id in (select private.member_workspaces()));
create policy employee_types_insert on public.employee_types for insert to authenticated
  with check (workspace_id in (select private.permitted_workspaces('members.manage')));
create policy employee_types_update on public.employee_types for update to authenticated
  using (workspace_id in (select private.permitted_workspaces('members.manage')))
  with check (workspace_id in (select private.permitted_workspaces('members.manage')));
create policy employee_types_delete on public.employee_types for delete to authenticated
  using (workspace_id in (select private.permitted_workspaces('members.manage')));

alter table public.employee_type_permissions enable row level security;
create policy employee_type_permissions_read on public.employee_type_permissions for select to authenticated
  using (employee_type_id in (
    select et.id from public.employee_types et
    where et.workspace_id is null or et.workspace_id in (select private.member_workspaces())));
create policy employee_type_permissions_write on public.employee_type_permissions for all to authenticated
  using (employee_type_id in (
    select et.id from public.employee_types et
    where et.workspace_id in (select private.permitted_workspaces('members.manage'))))
  with check (employee_type_id in (
    select et.id from public.employee_types et
    where et.workspace_id in (select private.permitted_workspaces('members.manage'))));

-- Built-in metrics are readable by everyone signed in; workspace overrides by
-- members. No write policies: sql_template is executable, backend-only.
alter table public.metric_definitions enable row level security;
create policy metric_definitions_read on public.metric_definitions for select to authenticated
  using (workspace_id is null or workspace_id in (select private.member_workspaces()));

-- ---------------------------------------------------------------------------
-- Activity log: platform admins read everything; a user reads their own
-- sign-in history; the client may log its own page views.
-- ---------------------------------------------------------------------------
alter table public.activity_events enable row level security;
create policy activity_events_admin_read on public.activity_events for select to authenticated
  using ((select private.is_platform_admin()));
create policy activity_events_own_auth_read on public.activity_events for select to authenticated
  using (user_id = (select auth.uid()) and event_type like 'auth.%');
create policy activity_events_client_insert on public.activity_events for insert to authenticated
  with check (user_id = (select auth.uid()) and event_type like 'client.%');

-- ---------------------------------------------------------------------------
-- Storage: raw-files bucket, objects under <workspace_id>/..., insert-only.
-- (Skipped when the storage schema does not exist, e.g. plain Postgres.)
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regclass('storage.objects') is not null then
    insert into storage.buckets (id, name, public)
    values ('raw-files', 'raw-files', false)
    on conflict (id) do nothing;

    execute $p$
      create policy raw_files_read on storage.objects for select to authenticated
      using (bucket_id = 'raw-files'
             and (storage.foldername(name))[1] in (select ws::text from private.permitted_workspaces('imports.read') ws))
    $p$;
    execute $p$
      create policy raw_files_insert on storage.objects for insert to authenticated
      with check (bucket_id = 'raw-files'
             and (storage.foldername(name))[1] in (select ws::text from private.permitted_workspaces('imports.write') ws))
    $p$;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Grants for functions created after 0200, and a guard that fails the
-- migration if any public table was left without RLS.
-- ---------------------------------------------------------------------------
revoke all on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated, service_role;
revoke execute on function private.seed_workspace_defaults(uuid) from authenticated;
revoke execute on function private.ensure_activity_partitions(date, int) from authenticated;
revoke execute on function private.drop_activity_partitions_before(date) from authenticated;
revoke execute on function private.apply_tenant_rls(text, text, text, text[]) from authenticated;

do $$
declare missing text;
begin
  select string_agg(c.relname, ', ') into missing
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r','p') and not c.relrowsecurity;
  if missing is not null then
    raise exception 'RLS is not enabled on: %', missing;
  end if;
end $$;
