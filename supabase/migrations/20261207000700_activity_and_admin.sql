-- =============================================================================
-- 0700 Platform activity log and the admin (developer) read models
--
-- activity_events is the platform admin's window into the product: logins,
-- sign-ups, API calls, failures. It is partitioned by month so it can grow to
-- billions of rows and old months can be dropped cheaply.
--
-- RULE: nothing financial goes in activity_events. Routes are stored as
-- templates (/v1/workspaces/{id}/transactions), never with query strings;
-- metadata holds ids, counts and codes only.
-- =============================================================================

create table public.activity_events (
  id            bigint generated always as identity,
  occurred_at   timestamptz not null default now(),
  user_id       uuid,                 -- no FK: logs outlive users and workspaces
  workspace_id  uuid,
  event_type    text not null check (event_type ~ '^[a-z_]+\.[a-z_]+$'),
                -- auth.signup, auth.login, auth.logout, auth.login_failed,
                -- api.request, import.started, import.committed, import.failed,
                -- sync.failed, client.page_view, admin.viewed_users, ...
  outcome       text not null default 'success' check (outcome in ('success','failure')),
  ip_address    inet,
  user_agent    text,
  request_id    text,
  method        text,
  route         text,
  http_status   smallint,
  duration_ms   int check (duration_ms >= 0),
  error_code    text,
  metadata      jsonb not null default '{}' check (jsonb_typeof(metadata) = 'object' and pg_column_size(metadata) <= 4096),
  primary key (id, occurred_at)
) partition by range (occurred_at);

create index activity_events_at_idx        on public.activity_events (occurred_at desc);
create index activity_events_user_idx      on public.activity_events (user_id, occurred_at desc);
create index activity_events_workspace_idx on public.activity_events (workspace_id, occurred_at desc);
create index activity_events_type_idx      on public.activity_events (event_type, occurred_at desc);

-- Monthly partitions. Each partition gets RLS with no policies, so it cannot
-- be read directly (bypassing the parent's policies) through the API.
create or replace function private.ensure_activity_partitions(p_from date, p_months int)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  m date;
  part text;
begin
  for i in 0 .. p_months - 1 loop
    m := (date_trunc('month', p_from) + make_interval(months => i))::date;
    part := format('activity_events_%s', to_char(m, 'YYYY_MM'));
    if to_regclass('public.' || part) is null then
      execute format(
        'create table public.%I partition of public.activity_events for values from (%L) to (%L)',
        part, m, (m + interval '1 month')::date);
      execute format('alter table public.%I enable row level security', part);
      execute format('revoke all on public.%I from anon, authenticated', part);
    end if;
  end loop;
end;
$$;

create or replace function private.drop_activity_partitions_before(p_before date)
returns int
language plpgsql security definer
set search_path = ''
as $$
declare
  r record;
  n int := 0;
begin
  for r in
    select c.relname
    from pg_inherits i
    join pg_class c on c.oid = i.inhrelid
    join pg_class p on p.oid = i.inhparent
    where p.relname = 'activity_events'
      and c.relname ~ '^activity_events_\d{4}_\d{2}$'
      and to_date(substring(c.relname from '\d{4}_\d{2}$'), 'YYYY_MM') < date_trunc('month', p_before)::date
  loop
    execute format('drop table public.%I', r.relname);
    n := n + 1;
  end loop;
  return n;
end;
$$;

select private.ensure_activity_partitions((date_trunc('month', now()) - interval '12 months')::date, 16);

create table public.activity_events_default partition of public.activity_events default;
alter table public.activity_events_default enable row level security;
revoke all on public.activity_events_default from anon, authenticated;

-- Keep partitions ahead of time and retention at 13 months when pg_cron exists
-- (enable pg_cron in the Supabase dashboard for production).
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('activity-partitions', '0 3 1 * *',
      $job$select private.ensure_activity_partitions(current_date, 3)$job$);
    perform cron.schedule('activity-retention', '30 3 1 * *',
      $job$select private.drop_activity_partitions_before((current_date - interval '13 months')::date)$job$);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- auth.users hooks: profile creation and login tracking
-- ---------------------------------------------------------------------------
create or replace function private.handle_auth_user_change()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.profiles (id, email, full_name, avatar_url)
    values (new.id, new.email, new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'avatar_url')
    on conflict (id) do nothing;

    insert into public.activity_events (occurred_at, user_id, event_type, metadata)
    values (coalesce(new.created_at, now()), new.id, 'auth.signup',
            jsonb_build_object('provider', new.raw_app_meta_data ->> 'provider'));
    return new;
  end if;

  if new.email is distinct from old.email then
    update public.profiles set email = new.email where id = new.id;
  end if;

  if new.last_sign_in_at is not null and new.last_sign_in_at is distinct from old.last_sign_in_at then
    update public.profiles set last_seen_at = new.last_sign_in_at where id = new.id;
    insert into public.activity_events (occurred_at, user_id, event_type, metadata)
    values (new.last_sign_in_at, new.id, 'auth.login',
            jsonb_build_object('provider', new.raw_app_meta_data ->> 'provider'));
  end if;
  return new;
end;
$$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_auth_user_change();
create trigger on_auth_user_updated after update of last_sign_in_at, email on auth.users
  for each row execute function private.handle_auth_user_change();

-- ---------------------------------------------------------------------------
-- Admin read models. Views run as their owner (bypassing RLS) but return rows
-- only to platform admins. They expose metadata and counts, never amounts,
-- counterparties, descriptions, file names, payloads, error text or secrets.
-- ---------------------------------------------------------------------------
create view admin.workspaces with (security_barrier = true) as
select
  w.id, w.name, w.slug, w.plan, w.status, w.base_currency, w.timezone,
  w.created_at, w.deleted_at,
  (select count(*) from public.memberships m where m.workspace_id = w.id and m.status = 'active' and m.role = 'founder')  as founders,
  (select count(*) from public.memberships m where m.workspace_id = w.id and m.status = 'active' and m.role = 'employee') as employees,
  (select count(*) from public.sources s where s.workspace_id = w.id)                                                    as sources,
  (select count(*) from public.transactions t where t.workspace_id = w.id)                                               as transaction_rows,
  (select count(*) from public.sync_runs r where r.workspace_id = w.id and r.status = 'failed'
                                              and r.started_at > now() - interval '7 days')                             as failed_syncs_7d,
  (select max(a.occurred_at) from public.activity_events a where a.workspace_id = w.id)                                  as last_activity_at
from public.workspaces w
where private.is_platform_admin();

create view admin.users with (security_barrier = true) as
select
  p.id, p.email, p.full_name, p.created_at, p.last_seen_at,
  exists (select 1 from public.platform_admins pa where pa.user_id = p.id and pa.revoked_at is null) as is_platform_admin,
  (select count(*) from public.memberships m where m.user_id = p.id and m.status = 'active')          as active_workspaces,
  (select count(*) from public.activity_events a where a.user_id = p.id and a.event_type = 'auth.login'
                                               and a.occurred_at > now() - interval '30 days')         as logins_30d,
  (select count(*) from public.activity_events a where a.user_id = p.id and a.event_type = 'auth.login_failed'
                                               and a.occurred_at > now() - interval '7 days')          as failed_logins_7d
from public.profiles p
where private.is_platform_admin();

create view admin.memberships with (security_barrier = true) as
select m.id, m.workspace_id, w.name as workspace_name, m.user_id, p.email, m.role,
       et.code as employee_type, m.status, m.joined_at
from public.memberships m
join public.workspaces w on w.id = m.workspace_id
join public.profiles p on p.id = m.user_id
left join public.employee_types et on et.id = m.employee_type_id
where private.is_platform_admin();

create view admin.sync_health with (security_barrier = true) as
select r.id, r.workspace_id, s.kind as source_kind, r.status, r.started_at, r.finished_at,
       extract(epoch from (r.finished_at - r.started_at))::int as duration_s, r.error_code
from public.sync_runs r
join public.sources s on s.id = r.source_id
where private.is_platform_admin();

create view admin.import_health with (security_barrier = true) as
select i.id, i.workspace_id, i.status, f.mime_type, f.size_bytes, i.created_at, i.committed_at,
       i.rolled_back_at, i.error_code,
       (i.stats ->> 'rows_read')::int as rows_read,
       (i.stats ->> 'imported')::int  as rows_imported,
       (i.stats ->> 'errors')::int    as row_errors
from public.imports i
join public.raw_files f on f.id = i.raw_file_id
where private.is_platform_admin();

create view admin.daily_active_users with (security_barrier = true) as
select date_trunc('day', a.occurred_at)::date as day,
       count(distinct a.user_id) as active_users,
       count(*) filter (where a.event_type = 'auth.login')        as logins,
       count(*) filter (where a.event_type = 'auth.login_failed') as failed_logins,
       count(*) filter (where a.outcome = 'failure')               as failures
from public.activity_events a
where private.is_platform_admin()
group by 1;

revoke all on all tables in schema admin from public, anon;
grant select on all tables in schema admin to authenticated, service_role;
