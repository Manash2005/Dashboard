-- =============================================================================
-- 1100 Scheduled syncs: which sources are due, and "Sync now".
--
-- A source is due when its latest run started at least one interval ago (or it
-- never ran), or when the founder asked for a sync after that run started.
-- Measuring from the latest run start (not last_synced_at, which only success
-- moves) gives failing sources the same back-off as healthy ones.
-- A request stays pending while config.sync_requested_at is later than the
-- latest run start, so nothing has to clear it.
-- =============================================================================

-- How often a kind syncs; config.sync_every_minutes (15 to 10080) overrides it.
-- Null: the kind is import-only (workbook, bank_csv, courier_csv, ...) and never scheduled.
create or replace function private.sync_interval(p_kind text, p_config jsonb)
returns interval
language sql immutable
set search_path = ''
as $$
  select make_interval(mins => case
    when p_config ->> 'sync_every_minutes' ~ '^[0-9]{1,5}$'
      then least(greatest((p_config ->> 'sync_every_minutes')::int, 15), 10080)
    else case p_kind
      when 'shopify'    then 60     -- orders: hourly, reading only what changed since the last sync
      when 'velocity'   then 180    -- tracking and freight
      when 'delhivery'  then 180
      when 'shadowfax'  then 180
      when 'razorpay'   then 360    -- settlements are daily
      when 'meta_ads'   then 360    -- spend is restated through the day
      when 'google_ads' then 360
    end
  end)
$$;

-- The worker's list (service role only). Requested sources first, then the longest waiting.
create or replace function public.connector_due_sources(p_limit int default 20)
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
    and s.credentials_ref is not null
    and coalesce(s.config ->> 'reauth_required', '') <> 'true'
    and private.sync_interval(s.kind, s.config) is not null
    and not (r.status = 'running' and r.started_at > now() - interval '2 hours')
    and (r.started_at is null
         or r.started_at <= now() - private.sync_interval(s.kind, s.config)
         or (s.config ->> 'sync_requested_at' ~ '^\d{4}-'
             and r.started_at < (s.config ->> 'sync_requested_at')::timestamptz))
  order by 5 desc, r.started_at nulls first
  limit greatest(least(coalesce(p_limit, 20), 200), 1)
$$;

-- "Sync now": the founder asks the worker to sync a source at its next poll.
create or replace function public.source_request_sync(p_source_id uuid)
returns timestamptz
language plpgsql security definer
set search_path = ''
as $$
declare
  s public.sources;
  v_at timestamptz := now();
begin
  select * into s from public.sources where id = p_source_id;
  if s.id is null or not private.has_permission(s.workspace_id, 'sources.manage') then
    raise exception 'only the founder can start a sync' using errcode = '42501';
  end if;
  if s.status not in ('active', 'error') or s.credentials_ref is null
     or private.sync_interval(s.kind, s.config) is null then
    raise exception 'this source is not connected for automatic syncs' using errcode = '22023';
  end if;
  if coalesce(s.config ->> 'reauth_required', '') = 'true' then
    raise exception 'reconnect this source first' using errcode = '22023';
  end if;
  update public.sources
  set config = config || jsonb_build_object('sync_requested_at', v_at)
  where id = p_source_id;
  return v_at;
end;
$$;

revoke all on function private.sync_interval(text, jsonb) from public;
grant execute on function private.sync_interval(text, jsonb) to authenticated, service_role;
revoke all on function public.connector_due_sources(int) from public, anon, authenticated;
grant execute on function public.connector_due_sources(int) to service_role;
revoke all on function public.source_request_sync(uuid) from public, anon;
grant execute on function public.source_request_sync(uuid) to authenticated;
