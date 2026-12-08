-- =============================================================================
-- 1400 Self-serve sign-up, the admin console's read model, and feedback.
--
--   create_workspace(name)        a new user names their company and becomes its
--                                 founder (default categories and dashboard come
--                                 from the on-insert trigger in 0800)
--   admin_overview()              everything the admin console shows, from the
--                                 admin.* views only (no amounts, descriptions,
--                                 payloads, error text or secrets); platform
--                                 admins only
--   send_feedback(...)            any signed-in user writes to the Founder OS team
--   admin_set_feedback_status()   the admin marks feedback read or done
-- Also turns on pg_cron so the activity-log partitions are kept (see 0700).
-- =============================================================================

-- ---------------------------------------------------------------- sign-up
create or replace function public.create_workspace(p_name text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_name text := btrim(coalesce(p_name, ''));
  v_slug text;
  v_ws   uuid;
begin
  if v_uid is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  if private.is_platform_admin() then
    raise exception 'the platform admin account cannot own a company; sign up with another email' using errcode = '42501';
  end if;
  if length(v_name) not between 1 and 120 then
    raise exception 'Enter your company name (up to 120 characters).' using errcode = '22023';
  end if;
  if (select count(*) from public.workspaces where created_by = v_uid and status <> 'deleted') >= 3 then
    raise exception 'You can create up to 3 companies. Write to us if you need more.' using errcode = '22023';
  end if;

  v_slug := left(btrim(regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'), '-'), 40);
  if length(v_slug) < 2 then
    v_slug := 'company';
  end if;
  v_slug := v_slug || '-' || encode(extensions.gen_random_bytes(3), 'hex');

  -- the on-insert trigger (0800) adds the default categories and dashboard, and makes the
  -- creator the first founder
  insert into public.workspaces (name, slug, created_by) values (v_name, v_slug, v_uid) returning id into v_ws;
  insert into public.activity_events (user_id, workspace_id, event_type) values (v_uid, v_ws, 'workspace.created');
  return v_ws;
end;
$$;
revoke all on function public.create_workspace(text) from public, anon;
grant execute on function public.create_workspace(text) to authenticated;

-- ---------------------------------------------------------------- feedback
create table public.feedback (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references public.profiles (id) on delete cascade,
  workspace_id  uuid references public.workspaces (id) on delete set null,
  page          text check (page is null or length(page) <= 200),
  message       text not null check (length(btrim(message)) between 1 and 4000),
  status        text not null default 'new' check (status in ('new', 'read', 'done')),
  created_at    timestamptz not null default now()
);
create index feedback_created_idx on public.feedback (created_at desc);
create index feedback_user_idx on public.feedback (user_id, created_at desc);
-- written and read only through the functions below; a user sends feedback to the
-- Founder OS team on purpose, so the platform admin may read it
alter table public.feedback enable row level security;

create or replace function public.send_feedback(p_message text, p_page text default null, p_workspace_id uuid default null)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_id  uuid;
begin
  if v_uid is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_message, ''))) not between 1 and 4000 then
    raise exception 'Write up to 4,000 characters.' using errcode = '22023';
  end if;
  if p_workspace_id is not null and p_workspace_id not in (select private.member_workspaces()) then
    raise exception 'not a member of that company' using errcode = '42501';
  end if;
  if (select count(*) from public.feedback where user_id = v_uid and created_at > now() - interval '1 day') >= 30 then
    raise exception 'That is a lot of feedback for one day. Thank you! Try again tomorrow.' using errcode = '22023';
  end if;
  insert into public.feedback (user_id, workspace_id, page, message)
  values (v_uid, p_workspace_id, left(nullif(btrim(p_page), ''), 200), btrim(p_message))
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.send_feedback(text, text, uuid) from public, anon;
grant execute on function public.send_feedback(text, text, uuid) to authenticated;

-- ---------------------------------------------------------------- admin console
create or replace function public.admin_overview()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'admins only' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'generated_at', now(),
    'workspaces', (select coalesce(jsonb_agg(to_jsonb(w) order by w.created_at desc), '[]') from admin.workspaces w),
    'users', (select coalesce(jsonb_agg(to_jsonb(u) order by u.created_at desc), '[]') from admin.users u),
    'memberships', (select coalesce(jsonb_agg(to_jsonb(m) order by m.joined_at desc), '[]') from admin.memberships m),
    'daily', (select coalesce(jsonb_agg(to_jsonb(d) order by d.day), '[]')
              from admin.daily_active_users d where d.day > current_date - 30),
    'sync_summary', (select coalesce(jsonb_agg(to_jsonb(s) order by s.runs desc), '[]') from (
        select h.source_kind, count(*) as runs,
               count(*) filter (where h.status = 'success') as succeeded,
               count(*) filter (where h.status in ('failed', 'partial')) as failed,
               max(h.started_at) as last_run_at,
               percentile_disc(0.5) within group (order by h.duration_s) as median_duration_s
        from admin.sync_health h where h.started_at > now() - interval '7 days'
        group by h.source_kind) s),
    'sync_failures', (select coalesce(jsonb_agg(to_jsonb(f) order by f.started_at desc), '[]') from (
        select h.id, h.workspace_id, w.name as workspace_name, h.source_kind, h.status, h.error_code, h.started_at
        from admin.sync_health h left join admin.workspaces w on w.id = h.workspace_id
        where h.status in ('failed', 'partial') and h.started_at > now() - interval '7 days'
        order by h.started_at desc limit 50) f),
    'imports', (select coalesce(jsonb_agg(to_jsonb(i) order by i.created_at desc), '[]') from (
        select i.id, i.workspace_id, w.name as workspace_name, i.status, i.mime_type, i.size_bytes, i.created_at,
               i.rows_read, i.rows_imported, i.row_errors, i.error_code
        from admin.import_health i left join admin.workspaces w on w.id = i.workspace_id
        order by i.created_at desc limit 50) i),
    'feedback', (select coalesce(jsonb_agg(to_jsonb(f) order by f.created_at desc), '[]') from (
        select f.id, f.created_at, f.status, f.page, f.message, p.email, w.name as workspace_name
        from public.feedback f
        join public.profiles p on p.id = f.user_id
        left join public.workspaces w on w.id = f.workspace_id
        order by f.created_at desc limit 200) f)
  );
end;
$$;
revoke all on function public.admin_overview() from public, anon;
grant execute on function public.admin_overview() to authenticated;

create or replace function public.admin_set_feedback_status(p_id uuid, p_status text)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'admins only' using errcode = '42501';
  end if;
  if p_status not in ('new', 'read', 'done') then
    raise exception 'unknown status %', p_status using errcode = '22023';
  end if;
  update public.feedback set status = p_status where id = p_id;
end;
$$;
revoke all on function public.admin_set_feedback_status(uuid, text) from public, anon;
grant execute on function public.admin_set_feedback_status(uuid, text) to authenticated;

-- ---------------------------------------------------------------- pg_cron
-- Keeps the activity-log partitions ahead and drops ones older than 13 months.
-- If the extension cannot be enabled here, enable pg_cron in the dashboard and
-- run the two cron.schedule calls from 0700 by hand.
do $$
begin
  begin
    create extension if not exists pg_cron with schema pg_catalog;
  exception when others then
    raise notice 'pg_cron not enabled: %', sqlerrm;
  end;
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    -- dynamic SQL: the cron schema exists only once the extension does
    execute $sql$
      select cron.schedule('activity-partitions', '0 3 1 * *',
        'select private.ensure_activity_partitions(current_date, 3)')
      where not exists (select 1 from cron.job where jobname = 'activity-partitions')
    $sql$;
    execute $sql$
      select cron.schedule('activity-retention', '30 3 1 * *',
        'select private.drop_activity_partitions_before((current_date - interval ''13 months'')::date)')
      where not exists (select 1 from cron.job where jobname = 'activity-retention')
    $sql$;
  end if;
end $$;
