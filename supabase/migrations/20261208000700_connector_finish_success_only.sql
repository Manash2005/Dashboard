-- =============================================================================
-- 0700 Only a successful run moves a source's last_synced_at forward.
-- The next sync starts a few days before last_synced_at, so moving it after a
-- partial run would leave the unwritten days unfetched for good. A partial or
-- failed run marks the source 'error' and keeps the old watermark, so the next
-- run covers the same window again (ingest is idempotent).
-- Same function as 0500 otherwise; grants are unchanged.
-- =============================================================================

create or replace function public.connector_finish_run(
  p_run_id uuid, p_status text, p_error_code text default null, p_error text default null)
returns void
language plpgsql security invoker
set search_path = ''
as $$
declare v_src uuid;
begin
  if p_status not in ('success', 'partial', 'failed') then
    raise exception 'unknown run status %', p_status using errcode = '22023';
  end if;
  update public.sync_runs
  set status = p_status, finished_at = now(), error_code = p_error_code, error = p_error
  where id = p_run_id and status = 'running'
  returning source_id into v_src;
  if v_src is null then
    raise exception 'sync run % is not running', p_run_id using errcode = '55000';
  end if;
  update public.sources
  set last_synced_at = case when p_status = 'success' then now() else last_synced_at end,
      status = case when p_status = 'success' then 'active' else 'error' end
  where id = v_src and status in ('active', 'error');
end;
$$;
