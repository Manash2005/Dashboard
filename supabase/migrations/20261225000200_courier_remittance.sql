-- =============================================================================
-- COD remittance reports, uploaded on the Connections page.
--
-- Shadowfax's API never says when it paid the cash it collected, so every
-- delivered COD parcel would count as "awaiting remittance" for ever. The founder
-- downloads the courier's remittance report; the browser reads only the AWB, the
-- payment date and the amount from it (no customer details leave the browser), and calls
--   courier_remittance_import(workspace, courier, rows, file name, apply)
-- first with apply = false for a preview, then with apply = true to save.
--
-- Rows: [{"awb": "...", "remitted_on": "YYYY-MM-DD", "amount_minor": 12300 | null}]
--   * a parcel is matched by AWB in this workspace; an unknown AWB is counted, never created
--   * the payment date is saved; the COD amount only fills a gap
--   * uploading the same report again changes nothing
-- The rows are kept in raw_records, and audit_log keeps who did it with the old values.
-- =============================================================================

create or replace function public.courier_remittance_import(
  p_workspace_id uuid, p_courier text, p_rows jsonb, p_file_name text default null, p_apply boolean default false)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_src    uuid;
  v_today  date := (now() at time zone 'Asia/Kolkata')::date;
  v_before bigint;
  v_old    jsonb;
  v_out    jsonb;
begin
  if (select auth.uid()) is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  if not coalesce(private.has_permission(p_workspace_id, 'logistics.write'), false) then
    raise exception 'you are not allowed to change courier payments' using errcode = '42501';
  end if;
  select id into v_src from public.sources
  where workspace_id = p_workspace_id and kind = p_courier and kind in ('shadowfax', 'velocity', 'delhivery')
  order by (credentials_ref is not null) desc, created_at limit 1;
  if v_src is null then
    raise exception 'connect the courier first' using errcode = '22023';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 20000 then
    raise exception 'the report must have between 1 and 20,000 parcels' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_rows) r
             where coalesce(trim(r ->> 'awb'), '') = '' or length(r ->> 'awb') > 64
                or coalesce(r ->> 'remitted_on', '') !~ '^\d{4}-\d{2}-\d{2}$'
                or coalesce(r ->> 'amount_minor', '0') !~ '^\d{1,12}$') then
    raise exception 'the report has a row without a tracking number, date or amount Founder OS can read' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_rows) r where (r ->> 'remitted_on')::date > v_today) then
    raise exception 'the report has a payment date in the future' using errcode = '22023';
  end if;

  -- one upload at a time, so the figures in the answer are the figures saved
  perform pg_advisory_xact_lock(hashtextextended(p_workspace_id::text || ':remittance', 0));

  select coalesce(sum(cod_amount_minor), 0) into v_before from public.shipments
  where workspace_id = p_workspace_id and courier = p_courier and status = 'delivered' and cod_remitted_at is null;

  with report as (   -- a parcel paid in parts counts as paid on the last date
    select upper(trim(r ->> 'awb')) as awb, max((r ->> 'remitted_on')::date) as paid_on, sum((r ->> 'amount_minor')::bigint) as amount
    from jsonb_array_elements(p_rows) r group by 1
  ), hit as (
    select s.id, s.courier, s.status, s.cod_amount_minor, s.cod_remitted_at, r.awb, r.amount, r.paid_on
    from report r join public.shipments s on s.workspace_id = p_workspace_id and upper(s.awb) = r.awb
  )
  select jsonb_build_object(
           'parcels', (select count(*) from report),
           'matched', (select count(distinct awb) from hit),
           'unknown', (select count(*) from report r where not exists (select 1 from hit h where h.awb = r.awb)),
           'newly_paid', count(*) filter (where cod_remitted_at is null),
           'newly_paid_minor', coalesce(sum(coalesce(cod_amount_minor, amount, 0)) filter (where cod_remitted_at is null), 0),
           'amount_differs', count(*) filter (where amount <> cod_amount_minor),
           'awaiting_before_minor', v_before,
           'awaiting_after_minor', v_before - coalesce(sum(cod_amount_minor)
              filter (where cod_remitted_at is null and status = 'delivered' and courier = p_courier), 0)),
         jsonb_agg(jsonb_build_object('id', id, 'cod_remitted_at', cod_remitted_at, 'cod_amount_minor', cod_amount_minor))
           filter (where cod_remitted_at is null or (cod_remitted_at at time zone 'Asia/Kolkata')::date <> paid_on
                         or (cod_amount_minor is null and amount is not null))
    into v_out, v_old
  from hit;

  if not p_apply or v_old is null then
    return v_out || jsonb_build_object('saved', false);
  end if;

  insert into public.raw_records (workspace_id, source_id, external_id, payload, payload_hash)
  select p_workspace_id, v_src, 'remittance:' || upper(trim(r ->> 'awb')), x.payload,
         encode(sha256(convert_to(x.payload::text, 'UTF8')), 'hex')
  from jsonb_array_elements(p_rows) r
  cross join lateral (select jsonb_build_object('awb', upper(trim(r ->> 'awb')), 'remitted_on', r ->> 'remitted_on',
                                                'amount_minor', r -> 'amount_minor') as payload) x
  on conflict (workspace_id, source_id, external_id, payload_hash) do nothing;

  update public.shipments s
  -- noon in India: the same calendar day in India and in UTC
  set cod_remitted_at  = (r.paid_on + time '12:00') at time zone 'Asia/Kolkata',
      cod_amount_minor = coalesce(s.cod_amount_minor, r.amount)
  from (select upper(trim(e ->> 'awb')) as awb, max((e ->> 'remitted_on')::date) as paid_on, sum((e ->> 'amount_minor')::bigint) as amount
        from jsonb_array_elements(p_rows) e group by 1) r
  where s.workspace_id = p_workspace_id and upper(s.awb) = r.awb
    and s.id in (select (o ->> 'id')::uuid from jsonb_array_elements(v_old) o);

  insert into public.audit_log (workspace_id, actor_id, actor_kind, action, entity_type, entity_id, before, after)
  values (p_workspace_id, (select auth.uid()), 'user', 'cod_remittance_import', 'sources', v_src,
          jsonb_build_object('shipments', v_old), v_out || jsonb_build_object('file', left(p_file_name, 255)));
  return v_out || jsonb_build_object('saved', true);
end;
$$;

revoke all on function public.courier_remittance_import(uuid, text, jsonb, text, boolean) from public, anon;
grant execute on function public.courier_remittance_import(uuid, text, jsonb, text, boolean) to authenticated;
