-- =============================================================================
-- CSV uploads: a founder uploads an export (Shopify orders, Razorpay
-- settlements, a courier report) on the Connections page, and the sync worker
-- reads it with the same connector code as a sync, so a file and an API agree
-- on every number.
--
-- Flow
--   1. The browser stores the file, unchanged, in the private bucket raw-files at
--      <workspace>/uploads/<sha256>.csv, then calls csv_upload_submit(...).
--      The same file twice (same sha256) is refused as a duplicate at once.
--   2. The worker calls csv_upload_claim(), which picks the oldest queued upload
--      and the source it belongs to (the connected Shopify store, the Razorpay
--      account, the courier), creating a source without credentials if there is
--      none; connecting later adopts that source.
--   3. connector_start_upload_run(source, import) opens a run marked 'upload'.
--      connector_ingest writes the batch; connector_finish_upload_run and
--      csv_upload_finish close it with counts.
--
-- No double counting. An upload never overrides what a sync brought in, and a
-- later sync always overrides what an upload brought in:
--   * orders: an upload skips an order (by its name, with or without #) that a sync
--     already wrote, or that another source holds; the upload's own orders are
--     marked origin = 'upload'. When a sync then writes the same order, it takes the
--     row over (origin = 'sync'), and an uploaded copy in another source is removed
--     (its shipments move to the synced order).
--   * ledger lines: the same dedupe_key as the API (e.g. razorpay:<settlement>:fees).
--     An upload skips a key a sync already wrote; its own lines are created_via
--     'import' with import_id, so an upload can be traced and rolled back.
--   * shipments: one row per (courier, AWB) as before; an upload only fills fields.
-- Upload runs do not move sources.last_synced_at or the source's status, and the
-- schedule ignores them, so an upload never makes a sync skip data.
-- =============================================================================

-- ---------------------------------------------------------------- schema
alter table public.imports
  add column file_kind   text check (file_kind in ('shopify_orders', 'razorpay_settlements', 'courier_report')),
  add column options     jsonb not null default '{}' check (jsonb_typeof(options) = 'object'),
  add column source_id   uuid,
  add column sync_run_id uuid references public.sync_runs (id) on delete set null,
  add column attempts    int not null default 0,
  add foreign key (workspace_id, source_id) references public.sources (workspace_id, id) on delete set null (source_id);
alter table public.imports drop constraint imports_status_check;
alter table public.imports add constraint imports_status_check check (status in
  ('uploaded','queued','processing','parsed','mapping_proposed','mapping_confirmed','committed','failed','rolled_back'));
create index imports_queued_idx on public.imports (created_at) where status = 'queued';
create index imports_raw_file_idx on public.imports (workspace_id, raw_file_id);

alter table public.sync_runs
  add column trigger text not null default 'sync' check (trigger in ('sync', 'upload'));

alter table public.orders
  add column origin text not null default 'sync' check (origin in ('sync', 'upload')),
  add column import_id uuid,
  add foreign key (workspace_id, import_id) references public.imports (workspace_id, id) on delete set null (import_id);
create index orders_ws_external_idx on public.orders (workspace_id, external_id);

-- People change an upload only through csv_upload_submit: RLS lets imports.write update
-- imports (for the workbook flow), which must not re-label or re-queue an upload.
create or replace function private.guard_upload_edit()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (select auth.uid()) is not null and (old.file_kind is not null or new.file_kind is not null) then
    raise exception 'uploads are changed by Founder OS only' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger imports_upload_guard before update on public.imports
  for each row execute function private.guard_upload_edit();

-- ---------------------------------------------------------------- submit (the founder)
create or replace function public.csv_upload_submit(
  p_workspace_id uuid, p_file_kind text, p_options jsonb, p_storage_path text,
  p_name text, p_sha256 text, p_size bigint)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_perm    text;
  v_file    uuid;
  v_prev    record;
  v_import  uuid;
  v_courier text := lower(trim(coalesce(p_options ->> 'courier', '')));
begin
  if (select auth.uid()) is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  v_perm := case p_file_kind when 'shopify_orders' then 'sales.write'
                             when 'razorpay_settlements' then 'finance.write'
                             when 'courier_report' then 'logistics.write' end;
  if v_perm is null then
    raise exception 'unknown kind of file' using errcode = '22023';
  end if;
  if not private.has_permission(p_workspace_id, 'imports.write') or not private.has_permission(p_workspace_id, v_perm) then
    raise exception 'you are not allowed to upload this kind of file' using errcode = '42501';
  end if;
  if p_file_kind = 'courier_report' and v_courier !~ '^[a-z][a-z0-9_]{1,39}$' then
    raise exception 'choose the courier this report is from' using errcode = '22023';
  end if;
  if p_sha256 !~ '^[0-9a-f]{64}$' or p_storage_path <> p_workspace_id::text || '/uploads/' || p_sha256 || '.csv' then
    raise exception 'unexpected file location' using errcode = '22023';
  end if;
  if p_size is null or p_size <= 0 or p_size > 26214400 then
    raise exception 'the file must be under 25 MB' using errcode = '22023';
  end if;

  select id into v_file from public.raw_files where workspace_id = p_workspace_id and sha256 = p_sha256;
  if v_file is not null then
    -- the same bytes again: only worth reading if every earlier attempt failed
    select i.id, i.status, i.created_at, f.original_name into v_prev
    from public.imports i join public.raw_files f on f.id = i.raw_file_id
    where i.workspace_id = p_workspace_id and i.raw_file_id = v_file
      and i.status in ('queued', 'processing', 'committed')
    order by i.created_at desc limit 1;
    if v_prev.id is not null then
      return jsonb_build_object('status', 'duplicate', 'import_id', v_prev.id, 'import_status', v_prev.status,
                                'uploaded_at', v_prev.created_at, 'name', v_prev.original_name);
    end if;
  else
    insert into public.raw_files (workspace_id, storage_path, original_name, mime_type, sha256, size_bytes, uploaded_by)
    values (p_workspace_id, p_storage_path, left(coalesce(nullif(trim(p_name), ''), 'upload.csv'), 255), 'text/csv',
            p_sha256, p_size, (select auth.uid()))
    returning id into v_file;
  end if;

  insert into public.imports (workspace_id, raw_file_id, status, file_kind, options, created_by)
  values (p_workspace_id, v_file, 'queued', p_file_kind,
          case when p_file_kind = 'courier_report' then jsonb_build_object('courier', v_courier) else '{}'::jsonb end,
          (select auth.uid()))
  returning id into v_import;
  return jsonb_build_object('status', 'queued', 'import_id', v_import);
end;
$$;

-- ---------------------------------------------------------------- the worker's side
-- Which source an upload belongs to; creates one without credentials when there is none.
create or replace function private.upload_source(p_workspace_id uuid, p_file_kind text, p_options jsonb, p_user uuid)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_kind    text;
  v_courier text := lower(coalesce(p_options ->> 'courier', ''));
  v_src     uuid;
begin
  v_kind := case p_file_kind
              when 'shopify_orders' then 'shopify'
              when 'razorpay_settlements' then 'razorpay'
              when 'courier_report' then case when v_courier in ('velocity','delhivery','shadowfax') then v_courier else 'courier_csv' end
            end;
  if v_kind is null then
    raise exception 'unknown kind of file %', p_file_kind using errcode = '22023';
  end if;
  -- connected first (where synced data already lives), then the oldest of that kind
  select id into v_src from public.sources
  where workspace_id = p_workspace_id and kind = v_kind
    and (v_kind <> 'courier_csv' or config ->> 'courier' = v_courier)
  order by (status = 'active' and credentials_ref is not null) desc, (config ? 'shop') desc, created_at
  limit 1;
  if v_src is null then
    insert into public.sources (workspace_id, kind, display_name, config, created_by)
    values (p_workspace_id, v_kind,
            case v_kind when 'shopify' then 'Shopify' when 'razorpay' then 'Razorpay'
                        else initcap(replace(v_courier, '_', ' ')) end,
            case when v_kind = 'courier_csv' then jsonb_build_object('courier', v_courier) else '{}'::jsonb end,
            p_user)
    returning id into v_src;
  end if;
  return v_src;
end;
$$;
revoke all on function private.upload_source(uuid, text, jsonb, uuid) from public, anon, authenticated;

-- The oldest queued upload whose source is free, marked processing. Null when none.
create or replace function public.csv_upload_claim()
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  i     record;
  v_src uuid;
  s     public.sources;
begin
  -- a worker that died mid-file: try again
  update public.imports set status = 'queued'
  where status = 'processing' and updated_at < now() - interval '2 hours';

  for i in select im.id, im.workspace_id, im.file_kind, im.options, im.created_by, f.storage_path, f.original_name
           from public.imports im join public.raw_files f on f.id = im.raw_file_id
           where im.status = 'queued' and im.file_kind is not null
           order by im.created_at
           limit 20
           for update of im skip locked loop
    v_src := private.upload_source(i.workspace_id, i.file_kind, i.options, i.created_by);
    -- a sync of that source is writing right now: leave the file for the next poll
    continue when exists (select 1 from public.sync_runs r where r.source_id = v_src and r.status = 'running'
                          and r.started_at > now() - interval '2 hours');
    select * into s from public.sources where id = v_src;
    update public.imports set status = 'processing', source_id = v_src, attempts = attempts + 1,
                              error_code = null, error = null
    where id = i.id;
    return jsonb_build_object('import_id', i.id, 'workspace_id', i.workspace_id, 'file_kind', i.file_kind,
                              'options', i.options, 'storage_path', i.storage_path, 'name', i.original_name,
                              'source_id', s.id, 'source_kind', s.kind, 'config', s.config);
  end loop;
  return null;
end;
$$;

-- A run for an upload: does not need the source to be connected, and is marked 'upload'.
create or replace function public.connector_start_upload_run(p_source_id uuid, p_import_id uuid)
returns uuid
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_ws  uuid;
  v_run uuid;
begin
  select s.workspace_id into v_ws from public.sources s where s.id = p_source_id for update;
  if not found then
    raise exception 'unknown source %', p_source_id using errcode = 'P0002';
  end if;
  update public.sync_runs set status = 'failed', finished_at = now(), error_code = 'abandoned'
  where source_id = p_source_id and status = 'running' and started_at < now() - interval '2 hours';
  if exists (select 1 from public.sync_runs where source_id = p_source_id and status = 'running') then
    raise exception 'a sync is already running for this source' using errcode = '55006';
  end if;
  insert into public.sync_runs (workspace_id, source_id, stats, trigger)
  values (v_ws, p_source_id, '{}'::jsonb, 'upload')
  returning id into v_run;
  update public.imports set sync_run_id = v_run where id = p_import_id and workspace_id = v_ws;
  return v_run;
end;
$$;

-- Closes an upload run. Unlike connector_finish_run, leaves the source's watermark and status alone.
create or replace function public.connector_finish_upload_run(
  p_run_id uuid, p_status text, p_error_code text default null, p_error text default null)
returns void
language plpgsql security invoker
set search_path = ''
as $$
begin
  if p_status not in ('success', 'partial', 'failed') then
    raise exception 'unknown run status %', p_status using errcode = '22023';
  end if;
  update public.sync_runs
  set status = p_status, finished_at = now(), error_code = p_error_code, error = p_error
  where id = p_run_id and status = 'running' and trigger = 'upload';
  if not found then
    raise exception 'upload run % is not running', p_run_id using errcode = '55000';
  end if;
end;
$$;

-- committed | failed | queued (try again later). Stats: counts only.
create or replace function public.csv_upload_finish(
  p_import_id uuid, p_status text, p_stats jsonb default null, p_error_code text default null, p_error text default null)
returns void
language plpgsql security invoker
set search_path = ''
as $$
begin
  if p_status not in ('committed', 'failed', 'queued') then
    raise exception 'unknown upload status %', p_status using errcode = '22023';
  end if;
  update public.imports
  set status = case when p_status = 'queued' and attempts >= 20 then 'failed' else p_status end,
      stats = coalesce(p_stats, stats),
      error_code = case when p_status = 'queued' and attempts >= 20 then 'busy' else p_error_code end,
      error = left(p_error, 500),
      committed_at = case when p_status = 'committed' then now() else committed_at end
  where id = p_import_id;
end;
$$;

-- ---------------------------------------------------------------- ingest (same as 0600, plus uploads)
create or replace function public.connector_ingest(p_run_id uuid, p_batch jsonb)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_ws     uuid;
  v_src    uuid;
  v_upload boolean;
  v_import uuid;
  x        jsonb;
  v_n      jsonb := '{}'::jsonb;
  v_id     uuid;
  v_new    boolean;
  v_cat    uuid;
  v_ord    uuid;
  v_stat   text;
  v_cnt    int;
  v_names  text[];
  bump     text;
begin
  select r.workspace_id, r.source_id, r.trigger = 'upload' into v_ws, v_src, v_upload
  from public.sync_runs r where r.id = p_run_id and r.status = 'running';
  if not found then
    raise exception 'sync run % is not running', p_run_id using errcode = '55000';
  end if;
  if jsonb_typeof(p_batch) is distinct from 'object' then
    raise exception 'batch must be a json object' using errcode = '22023';
  end if;
  if v_upload then
    select i.id into v_import from public.imports i where i.sync_run_id = p_run_id;
  end if;

  -- raw payloads, exactly as received
  with ins as (
    insert into public.raw_records (workspace_id, source_id, sync_run_id, external_id, payload, payload_hash)
    select v_ws, v_src, p_run_id, r ->> 'external_id', r -> 'payload',
           encode(sha256(convert_to((r -> 'payload')::text, 'UTF8')), 'hex')
    from jsonb_array_elements(coalesce(p_batch -> 'raw', '[]')) r
    on conflict (workspace_id, source_id, external_id, payload_hash) do nothing
    returning 1
  )
  select count(*) into v_cnt from ins;
  v_n := v_n || jsonb_build_object('raw_new', v_cnt);

  -- orders
  for x in select * from jsonb_array_elements(coalesce(p_batch -> 'orders', '[]')) loop
    -- stores and couriers write an order name with or without the leading #
    v_names := array[x ->> 'external_id', '#' || ltrim(x ->> 'external_id', '#'), ltrim(x ->> 'external_id', '#')];
    if v_upload and exists (
         select 1 from public.orders o
         where o.workspace_id = v_ws and o.external_id = any (v_names)
           and (o.origin = 'sync' or o.source_id is distinct from v_src)) then
      -- already in Founder OS from a sync (or another source): the upload adds nothing
      v_n := v_n || jsonb_build_object('orders_skipped_existing', coalesce((v_n ->> 'orders_skipped_existing')::int, 0) + 1);
      continue;
    end if;
    insert into public.orders as o (
      workspace_id, source_id, raw_record_id, external_id, placed_at, currency,
      gross_minor, discount_minor, tax_minor, shipping_charged_minor, payment_mode, status,
      customer_key, is_first_order, attributed_channel, sales_channel, cogs_minor, origin, import_id)
    values (
      v_ws, v_src,
      (select rr.id from public.raw_records rr
        where rr.workspace_id = v_ws and rr.source_id = v_src and rr.external_id = coalesce(x ->> 'raw_external_id', x ->> 'external_id')
        order by rr.fetched_at desc limit 1),
      x ->> 'external_id', (x ->> 'placed_at')::timestamptz, coalesce(x ->> 'currency', 'INR'),
      (x ->> 'gross_minor')::bigint, coalesce((x ->> 'discount_minor')::bigint, 0), coalesce((x ->> 'tax_minor')::bigint, 0),
      coalesce((x ->> 'shipping_charged_minor')::bigint, 0), x ->> 'payment_mode', x ->> 'status',
      x ->> 'customer_key', (x ->> 'is_first_order')::boolean, x ->> 'attributed_channel',
      coalesce(x ->> 'sales_channel', 'shopify'), (x ->> 'cogs_minor')::bigint,
      case when v_upload then 'upload' else 'sync' end, v_import)
    on conflict (workspace_id, source_id, external_id) do update set
      raw_record_id          = coalesce(excluded.raw_record_id, o.raw_record_id),
      placed_at              = excluded.placed_at,
      currency               = excluded.currency,
      gross_minor            = excluded.gross_minor,
      discount_minor         = excluded.discount_minor,
      tax_minor              = excluded.tax_minor,
      shipping_charged_minor = excluded.shipping_charged_minor,
      payment_mode           = coalesce(excluded.payment_mode, o.payment_mode),
      -- a courier's RTO outranks the store's "fulfilled"
      status                 = case when o.status = 'rto' and excluded.status in ('placed','fulfilled','delivered')
                                    then o.status else excluded.status end,
      customer_key           = coalesce(excluded.customer_key, o.customer_key),
      is_first_order         = coalesce(excluded.is_first_order, o.is_first_order),
      attributed_channel     = coalesce(excluded.attributed_channel, o.attributed_channel),
      sales_channel          = excluded.sales_channel,
      cogs_minor             = coalesce(excluded.cogs_minor, o.cogs_minor),
      -- a sync takes over an uploaded order; an upload only ever updates its own
      origin                 = excluded.origin,
      import_id              = coalesce(excluded.import_id, o.import_id)
    returning (xmax = 0), o.id into v_new, v_id;
    bump := case when v_new then 'orders_new' else 'orders_updated' end;
    v_n := v_n || jsonb_build_object(bump, coalesce((v_n ->> bump)::int, 0) + 1);
    if not v_upload then
      -- the same order uploaded earlier under another source: the synced copy replaces it
      update public.shipments set order_id = v_id
      where workspace_id = v_ws and order_id in (
        select o.id from public.orders o
        where o.workspace_id = v_ws and o.origin = 'upload' and o.source_id is distinct from v_src
          and o.external_id = any (v_names));
      delete from public.orders o
      where o.workspace_id = v_ws and o.origin = 'upload' and o.source_id is distinct from v_src
        and o.external_id = any (v_names);
      get diagnostics v_cnt = row_count;
      if v_cnt > 0 then
        v_n := v_n || jsonb_build_object('orders_replaced_upload', coalesce((v_n ->> 'orders_replaced_upload')::int, 0) + v_cnt);
      end if;
    end if;
  end loop;

  -- shipments
  for x in select * from jsonb_array_elements(coalesce(p_batch -> 'shipments', '[]')) loop
    v_ord := null;
    if x ->> 'order_external_id' is not null then
      select o.id into v_ord from public.orders o
      -- couriers quote the store's order name with or without the leading #
      where o.workspace_id = v_ws
        and o.external_id in (x ->> 'order_external_id', '#' || ltrim(x ->> 'order_external_id', '#'), ltrim(x ->> 'order_external_id', '#'))
      order by (o.origin = 'sync') desc, o.placed_at desc limit 1;
    end if;
    insert into public.shipments as s (
      workspace_id, order_id, courier, awb, shipped_at, delivered_at, status,
      freight_minor, cod_amount_minor, cod_remitted_at, rto_charge_minor)
    values (
      v_ws, v_ord, lower(x ->> 'courier'), x ->> 'awb', (x ->> 'shipped_at')::timestamptz, (x ->> 'delivered_at')::timestamptz,
      coalesce(x ->> 'status', 'created'), (x ->> 'freight_minor')::bigint, (x ->> 'cod_amount_minor')::bigint,
      (x ->> 'cod_remitted_at')::timestamptz, (x ->> 'rto_charge_minor')::bigint)
    on conflict (workspace_id, courier, awb) do update set
      order_id         = coalesce(excluded.order_id, s.order_id),
      shipped_at       = coalesce(excluded.shipped_at, s.shipped_at),
      delivered_at     = coalesce(excluded.delivered_at, s.delivered_at),
      -- a feed without a status keeps the stored one; a final status never goes back to in transit
      status           = case
                           when x ->> 'status' is null then s.status
                           -- RTO is final: some courier apps report an RTO handed back to the seller as "delivered"
                           when s.status = 'rto' then s.status
                           when s.status in ('delivered','rto','lost','cancelled') and excluded.status in ('created','in_transit') then s.status
                           else excluded.status end,
      freight_minor    = coalesce(excluded.freight_minor, s.freight_minor),
      cod_amount_minor = coalesce(excluded.cod_amount_minor, s.cod_amount_minor),
      cod_remitted_at  = coalesce(excluded.cod_remitted_at, s.cod_remitted_at),
      rto_charge_minor = coalesce(excluded.rto_charge_minor, s.rto_charge_minor)
    returning (xmax = 0), s.status, s.order_id into v_new, v_stat, v_ord;
    bump := case when v_new then 'shipments_new' else 'shipments_updated' end;
    v_n := v_n || jsonb_build_object(bump, coalesce((v_n ->> bump)::int, 0) + 1);
    if v_stat = 'rto' and v_ord is not null then
      update public.orders set status = 'rto'
      where id = v_ord and status not in ('cancelled', 'returned', 'rto');
    end if;
  end loop;

  -- ledger lines
  for x in select * from jsonb_array_elements(coalesce(p_batch -> 'transactions', '[]')) loop
    if exists (select 1 from public.deleted_transaction_keys d
               where d.workspace_id = v_ws and d.dedupe_key = x ->> 'dedupe_key') then
      v_n := v_n || jsonb_build_object('transactions_skipped_deleted', coalesce((v_n ->> 'transactions_skipped_deleted')::int, 0) + 1);
      continue;
    end if;
    if v_upload and exists (select 1 from public.transactions t
                            where t.workspace_id = v_ws and t.dedupe_key = x ->> 'dedupe_key' and t.created_via <> 'import') then
      -- a sync (or a person) already booked this line: the upload adds nothing
      v_n := v_n || jsonb_build_object('transactions_skipped_existing', coalesce((v_n ->> 'transactions_skipped_existing')::int, 0) + 1);
      continue;
    end if;
    v_cat := null;
    v_new := null;
    if x ->> 'category_key' is not null then
      select c.id into v_cat from public.categories c
      where c.workspace_id = v_ws and c.system_key = x ->> 'category_key';
    end if;
    insert into public.transactions as t (
      workspace_id, occurred_on, amount_minor, currency, direction, category_id, category_status,
      description, source_id, import_id, created_via, external_ref, dedupe_key, attributes, reconciliation_status)
    values (
      v_ws, (x ->> 'occurred_on')::date, (x ->> 'amount_minor')::bigint, coalesce(x ->> 'currency', 'INR'), x ->> 'direction',
      v_cat, case when v_cat is null then 'uncategorized' else 'rule' end,
      x ->> 'description', v_src, v_import, case when v_upload then 'import' else 'connector' end,
      x ->> 'external_ref', x ->> 'dedupe_key', coalesce(x -> 'attributes', '{}'::jsonb), 'unmatched')
    on conflict (workspace_id, dedupe_key) do update set
      occurred_on  = excluded.occurred_on,
      amount_minor = excluded.amount_minor,
      currency     = excluded.currency,
      direction    = excluded.direction,
      description  = coalesce(t.description, excluded.description),
      external_ref = excluded.external_ref
    where t.created_via in ('connector', 'import')
      and (t.occurred_on, t.amount_minor, t.currency, t.direction, t.external_ref)
          is distinct from (excluded.occurred_on, excluded.amount_minor, excluded.currency, excluded.direction, excluded.external_ref)
    returning (xmax = 0) into v_new;
    bump := case when v_new is null then 'transactions_unchanged' when v_new then 'transactions_new' else 'transactions_updated' end;
    v_n := v_n || jsonb_build_object(bump, coalesce((v_n ->> bump)::int, 0) + 1);
    v_new := null;
  end loop;

  -- running totals on the run (counts only)
  update public.sync_runs r
  set stats = (select coalesce(jsonb_object_agg(k, coalesce((r.stats ->> k)::int, 0) + coalesce((v_n ->> k)::int, 0)), '{}'::jsonb)
               from (select jsonb_object_keys(coalesce(r.stats, '{}'::jsonb) || v_n) k) keys)
  where r.id = p_run_id;
  return v_n;
end;
$$;

-- ---------------------------------------------------------------- the schedule ignores upload runs
create or replace function public.connector_due_sources(p_limit int default 20, p_exclude uuid[] default '{}')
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
    where x.workspace_id = s.workspace_id and x.source_id = s.id and x.trigger = 'sync'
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

-- ---------------------------------------------------------------- grants
revoke all on function public.csv_upload_submit(uuid, text, jsonb, text, text, text, bigint) from public, anon;
grant execute on function public.csv_upload_submit(uuid, text, jsonb, text, text, text, bigint) to authenticated;

revoke all on function public.csv_upload_claim() from public, anon, authenticated;
revoke all on function public.connector_start_upload_run(uuid, uuid) from public, anon, authenticated;
revoke all on function public.connector_finish_upload_run(uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.csv_upload_finish(uuid, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.csv_upload_claim() to service_role;
grant execute on function public.connector_start_upload_run(uuid, uuid) to service_role;
grant execute on function public.connector_finish_upload_run(uuid, text, text, text) to service_role;
grant execute on function public.csv_upload_finish(uuid, text, jsonb, text, text) to service_role;
