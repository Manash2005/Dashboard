-- The worker passes the sources it is skipping (running here, cooling down, or holding no
-- secret for), so they cannot fill every page of the due list and starve the rest.

drop function public.connector_due_sources(int);

create function public.connector_due_sources(p_limit int default 20, p_exclude uuid[] default '{}')
returns table (source_id uuid, workspace_id uuid, kind text, credentials_ref text, requested boolean)
language sql stable security invoker
set search_path = ''
as $$
  select s.id, s.workspace_id, s.kind, s.credentials_ref,
         coalesce(s.config ->> 'sync_requested_at' ~ '^\d{4}-'
                  and (r.started_at is null or r.started_at < (s.config ->> 'sync_requested_at')::timestamptz), false)
  from public.sources s
  left join lateral (
    select x.started_at, x.status from public.sync_runs x
    where x.workspace_id = s.workspace_id and x.source_id = s.id
    order by x.started_at desc limit 1
  ) r on true
  where s.status in ('active', 'error')
    and (not (s.id = any (coalesce(p_exclude, '{}')))       -- skipped by the worker, unless the founder asked
         or (s.config ->> 'sync_requested_at' ~ '^\d{4}-'
             and (r.started_at is null or r.started_at < (s.config ->> 'sync_requested_at')::timestamptz)))
    and s.credentials_ref is not null
    and coalesce(s.config ->> 'reauth_required', '') <> 'true'
    and private.sync_interval(s.kind, s.config) is not null
    and not coalesce(r.status = 'running' and r.started_at > now() - interval '2 hours', false)
    and (r.started_at is null
         or r.started_at <= now() - private.sync_interval(s.kind, s.config)
         or (s.config ->> 'sync_requested_at' ~ '^\d{4}-'
             and r.started_at < (s.config ->> 'sync_requested_at')::timestamptz))
  order by 5 desc, r.started_at nulls first
  limit greatest(least(coalesce(p_limit, 20), 200), 1)
$$;

revoke all on function public.connector_due_sources(int, uuid[]) from public, anon, authenticated;
grant execute on function public.connector_due_sources(int, uuid[]) to service_role;
