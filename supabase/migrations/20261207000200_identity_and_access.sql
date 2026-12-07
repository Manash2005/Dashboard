-- =============================================================================
-- 0200 Identity and access
--
-- Two separate kinds of user, never the same person:
--
--   Platform admin (developer)  row in platform_admins. Reads logins, activity,
--                               sync/import health through the `admin` schema.
--                               Has NO workspace membership, so RLS gives it
--                               zero tenant rows (enforced by trigger below).
--
--   Workspace member            row in memberships.
--     founder                   every permission in that workspace, now and
--                               for permissions added later.
--     employee                  permissions of its employee_type
--                               (ops, accounts, other; more can be added as
--                               data, globally or per workspace).
--
-- Permissions are data (permissions + employee_type_permissions), so a new
-- employee type or a new permission needs no schema change.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Profiles: one per auth user (created by trigger on auth.users, see 0700)
-- ---------------------------------------------------------------------------
create table public.profiles (
  id            uuid primary key references auth.users (id) on delete cascade,
  email         text,
  full_name     text,
  avatar_url    text,
  timezone      text not null default 'Asia/Kolkata',
  last_seen_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index profiles_email_key on public.profiles (lower(email)) where email is not null;
create trigger profiles_updated_at before update on public.profiles
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------
-- Platform admins (developers operating the product)
-- ---------------------------------------------------------------------------
create table public.platform_admins (
  user_id     uuid primary key references public.profiles (id) on delete cascade,
  granted_by  uuid references public.profiles (id) on delete set null,
  granted_at  timestamptz not null default now(),
  revoked_at  timestamptz,
  note        text
);

-- ---------------------------------------------------------------------------
-- Workspaces (one per company / tenant)
-- ---------------------------------------------------------------------------
create table public.workspaces (
  id                       uuid primary key default gen_random_uuid(),
  name                     text not null check (length(btrim(name)) between 1 and 120),
  slug                     text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  base_currency            char(3) not null default 'INR',
  fiscal_year_start_month  smallint not null default 4 check (fiscal_year_start_month between 1 and 12),
  timezone                 text not null default 'Asia/Kolkata',
  plan                     text not null default 'free' check (plan in ('free','pro','enterprise')),
  status                   text not null default 'active' check (status in ('active','suspended','deleted')),
  settings                 jsonb not null default '{}' check (jsonb_typeof(settings) = 'object'),
  created_by               uuid references public.profiles (id) on delete set null,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  deleted_at               timestamptz
);
create trigger workspaces_updated_at before update on public.workspaces
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------
-- Permissions and employee types (data, not code)
-- ---------------------------------------------------------------------------
create table public.permissions (
  key          text primary key check (key ~ '^[a-z_]+\.[a-z_]+$'),   -- e.g. finance.read
  description  text not null,
  created_at   timestamptz not null default now()
);

create table public.employee_types (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid references public.workspaces (id) on delete cascade,  -- null = built-in for all workspaces
  code          text not null check (code ~ '^[a-z][a-z0-9_]{1,39}$'),
  name          text not null,
  description   text,
  is_system     boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique nulls not distinct (workspace_id, code),
  check (is_system = (workspace_id is null))
);
create trigger employee_types_updated_at before update on public.employee_types
  for each row execute function private.set_updated_at();

create table public.employee_type_permissions (
  employee_type_id  uuid not null references public.employee_types (id) on delete cascade,
  permission_key    text not null references public.permissions (key) on update cascade on delete cascade,
  primary key (employee_type_id, permission_key)
);

-- ---------------------------------------------------------------------------
-- Memberships and invitations
-- ---------------------------------------------------------------------------
create table public.memberships (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  user_id           uuid not null references public.profiles (id) on delete cascade,
  role              text not null check (role in ('founder','employee')),
  employee_type_id  uuid references public.employee_types (id),
  status            text not null default 'active' check (status in ('active','suspended','removed')),
  invited_by        uuid references public.profiles (id) on delete set null,
  joined_at         timestamptz not null default now(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (workspace_id, user_id),
  check ((role = 'founder'  and employee_type_id is null)
      or (role = 'employee' and employee_type_id is not null))
);
create index memberships_user_active_idx on public.memberships (user_id) where status = 'active';
create index memberships_employee_type_idx on public.memberships (employee_type_id);
create trigger memberships_updated_at before update on public.memberships
  for each row execute function private.set_updated_at();

create table public.invitations (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  email             text not null,
  role              text not null check (role in ('founder','employee')),
  employee_type_id  uuid references public.employee_types (id),
  token_hash        text not null unique,          -- sha256 of the emailed token; never the token
  invited_by        uuid references public.profiles (id) on delete set null,
  expires_at        timestamptz not null default now() + interval '7 days',
  accepted_at       timestamptz,
  accepted_by       uuid references public.profiles (id) on delete set null,
  revoked_at        timestamptz,
  created_at        timestamptz not null default now(),
  check ((role = 'founder'  and employee_type_id is null)
      or (role = 'employee' and employee_type_id is not null))
);
create unique index invitations_pending_email_key
  on public.invitations (workspace_id, lower(email))
  where accepted_at is null and revoked_at is null;

-- ---------------------------------------------------------------------------
-- Access helpers. Policies call these as `workspace_id in (select ...)` so the
-- set is computed once per statement, not once per row.
-- ---------------------------------------------------------------------------
create or replace function private.is_platform_admin()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.platform_admins pa
    where pa.user_id = (select auth.uid()) and pa.revoked_at is null
  );
$$;

-- Workspaces the caller belongs to (active membership, workspace not deleted).
create or replace function private.member_workspaces()
returns setof uuid
language sql stable security definer
set search_path = ''
as $$
  select m.workspace_id
  from public.memberships m
  join public.workspaces w on w.id = m.workspace_id
  where m.user_id = (select auth.uid())
    and m.status = 'active'
    and w.status <> 'deleted';
$$;

-- Workspaces where the caller holds a permission. Founders hold all of them.
-- Suspended workspaces grant nothing (read-only access can be added later).
create or replace function private.permitted_workspaces(p_permission text)
returns setof uuid
language sql stable security definer
set search_path = ''
as $$
  select m.workspace_id
  from public.memberships m
  join public.workspaces w on w.id = m.workspace_id
  where m.user_id = (select auth.uid())
    and m.status = 'active'
    and w.status = 'active'
    and (
      m.role = 'founder'
      or exists (
        select 1 from public.employee_type_permissions etp
        where etp.employee_type_id = m.employee_type_id
          and etp.permission_key = p_permission
      )
    );
$$;

create or replace function private.has_permission(p_workspace_id uuid, p_permission text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select p_workspace_id in (select private.permitted_workspaces(p_permission));
$$;

create or replace function private.is_founder(p_workspace_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.workspace_id = p_workspace_id
      and m.user_id = (select auth.uid())
      and m.role = 'founder'
      and m.status = 'active'
  );
$$;

-- Users who share at least one active workspace with the caller.
create or replace function private.co_member_ids()
returns setof uuid
language sql stable security definer
set search_path = ''
as $$
  select distinct m2.user_id
  from public.memberships m1
  join public.memberships m2 on m2.workspace_id = m1.workspace_id and m2.status = 'active'
  where m1.user_id = (select auth.uid()) and m1.status = 'active';
$$;

-- What the caller may do in a workspace; the UI uses it to show/hide screens.
create or replace function public.my_permissions(p_workspace_id uuid)
returns setof text
language sql stable security definer
set search_path = ''
as $$
  select p.key
  from public.permissions p
  where p_workspace_id in (select private.permitted_workspaces(p.key))
  order by p.key;
$$;

revoke all on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated, service_role;
revoke all on function public.my_permissions(uuid) from public, anon;
grant execute on function public.my_permissions(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

-- A platform admin can never be a workspace member, and vice versa, so the
-- admin can never reach tenant data through RLS.
create or replace function private.enforce_role_separation()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'memberships' then
    if new.status = 'active' and exists (
      select 1 from public.platform_admins pa
      where pa.user_id = new.user_id and pa.revoked_at is null
    ) then
      raise exception 'platform admins cannot be workspace members'
        using errcode = '42501';
    end if;
  else -- platform_admins
    if new.revoked_at is null and exists (
      select 1 from public.memberships m
      where m.user_id = new.user_id and m.status = 'active'
    ) then
      raise exception 'workspace members cannot be platform admins'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create trigger memberships_role_separation before insert or update on public.memberships
  for each row execute function private.enforce_role_separation();
create trigger platform_admins_role_separation before insert or update on public.platform_admins
  for each row execute function private.enforce_role_separation();

-- Membership rules:
--  * the employee type must be built-in or belong to the same workspace
--  * only a founder (or the backend, which has no auth.uid()) may grant,
--    change or remove founder access
--  * a workspace always keeps at least one active founder
create or replace function private.guard_membership()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_ws  uuid := coalesce(new.workspace_id, old.workspace_id);
begin
  if tg_op in ('INSERT','UPDATE') and new.employee_type_id is not null and not exists (
    select 1 from public.employee_types et
    where et.id = new.employee_type_id
      and (et.workspace_id is null or et.workspace_id = new.workspace_id)
  ) then
    raise exception 'employee type does not belong to this workspace' using errcode = '23503';
  end if;

  if v_uid is not null
     and ((tg_op <> 'DELETE' and new.role = 'founder') or (tg_op <> 'INSERT' and old.role = 'founder'))
     and not private.is_founder(v_ws)
     -- bootstrap: the creator of a brand-new workspace becomes its first founder
     and not (tg_op = 'INSERT' and new.user_id = v_uid and not exists (
       select 1 from public.memberships m where m.workspace_id = v_ws and m.role = 'founder')) then
    raise exception 'only a founder can grant or change founder access' using errcode = '42501';
  end if;

  if tg_op in ('UPDATE','DELETE')
     and old.role = 'founder' and old.status = 'active'
     and (tg_op = 'DELETE' or new.role <> 'founder' or new.status <> 'active')
     and exists (select 1 from public.workspaces w where w.id = old.workspace_id)  -- skip when the workspace itself is being deleted
     and not exists (
       select 1 from public.memberships m
       where m.workspace_id = old.workspace_id and m.id <> old.id
         and m.role = 'founder' and m.status = 'active'
     ) then
    raise exception 'a workspace must keep at least one active founder' using errcode = '23514';
  end if;

  return coalesce(new, old);
end;
$$;

create trigger memberships_guard before insert or update or delete on public.memberships
  for each row execute function private.guard_membership();
