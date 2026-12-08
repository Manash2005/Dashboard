-- =============================================================================
-- 0600 A shipment marked RTO stays RTO. Some courier apps report an RTO that
-- reached the seller as "delivered" to the store, so a later Shopify sync must
-- not turn it back into a delivered shipment.
-- Same function as 0500 with that one rule added; grants are unchanged.
-- =============================================================================

create or replace function public.connector_ingest(p_run_id uuid, p_batch jsonb)
returns jsonb
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_ws   uuid;
  v_src  uuid;
  x      jsonb;
  v_n    jsonb := '{}'::jsonb;
  v_id   uuid;
  v_new  boolean;
  v_cat  uuid;
  v_ord  uuid;
  v_stat text;
  v_cnt  int;
  bump   text;
begin
  select r.workspace_id, r.source_id into v_ws, v_src
  from public.sync_runs r where r.id = p_run_id and r.status = 'running';
  if not found then
    raise exception 'sync run % is not running', p_run_id using errcode = '55000';
  end if;
  if jsonb_typeof(p_batch) is distinct from 'object' then
    raise exception 'batch must be a json object' using errcode = '22023';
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
    insert into public.orders as o (
      workspace_id, source_id, raw_record_id, external_id, placed_at, currency,
      gross_minor, discount_minor, tax_minor, shipping_charged_minor, payment_mode, status,
      customer_key, is_first_order, attributed_channel, sales_channel, cogs_minor)
    values (
      v_ws, v_src,
      (select rr.id from public.raw_records rr
        where rr.workspace_id = v_ws and rr.source_id = v_src and rr.external_id = coalesce(x ->> 'raw_external_id', x ->> 'external_id')
        order by rr.fetched_at desc limit 1),
      x ->> 'external_id', (x ->> 'placed_at')::timestamptz, coalesce(x ->> 'currency', 'INR'),
      (x ->> 'gross_minor')::bigint, coalesce((x ->> 'discount_minor')::bigint, 0), coalesce((x ->> 'tax_minor')::bigint, 0),
      coalesce((x ->> 'shipping_charged_minor')::bigint, 0), x ->> 'payment_mode', x ->> 'status',
      x ->> 'customer_key', (x ->> 'is_first_order')::boolean, x ->> 'attributed_channel',
      coalesce(x ->> 'sales_channel', 'shopify'), (x ->> 'cogs_minor')::bigint)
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
      cogs_minor             = coalesce(excluded.cogs_minor, o.cogs_minor)
    returning (xmax = 0) into v_new;
    bump := case when v_new then 'orders_new' else 'orders_updated' end;
    v_n := v_n || jsonb_build_object(bump, coalesce((v_n ->> bump)::int, 0) + 1);
  end loop;

  -- shipments
  for x in select * from jsonb_array_elements(coalesce(p_batch -> 'shipments', '[]')) loop
    v_ord := null;
    if x ->> 'order_external_id' is not null then
      select o.id into v_ord from public.orders o
      -- couriers quote the store's order name with or without the leading #
      where o.workspace_id = v_ws
        and o.external_id in (x ->> 'order_external_id', '#' || ltrim(x ->> 'order_external_id', '#'), ltrim(x ->> 'order_external_id', '#'))
      order by o.placed_at desc limit 1;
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
                           when s.status in ('delivered','rto','lost','cancelled') and excluded.status in ('created','in_transit') then s.status
                           -- RTO is final: some courier apps report an RTO handed back to the seller as "delivered"
                           when s.status = 'rto' then s.status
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
    v_cat := null;
    v_new := null;
    if x ->> 'category_key' is not null then
      select c.id into v_cat from public.categories c
      where c.workspace_id = v_ws and c.system_key = x ->> 'category_key';
    end if;
    insert into public.transactions as t (
      workspace_id, occurred_on, amount_minor, currency, direction, category_id, category_status,
      description, source_id, created_via, external_ref, dedupe_key, attributes, reconciliation_status)
    values (
      v_ws, (x ->> 'occurred_on')::date, (x ->> 'amount_minor')::bigint, coalesce(x ->> 'currency', 'INR'), x ->> 'direction',
      v_cat, case when v_cat is null then 'uncategorized' else 'rule' end,
      x ->> 'description', v_src, 'connector', x ->> 'external_ref', x ->> 'dedupe_key',
      coalesce(x -> 'attributes', '{}'::jsonb), 'unmatched')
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
