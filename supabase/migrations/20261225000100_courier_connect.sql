-- =============================================================================
-- Connect Velocity and Shadowfax from the Connections page.
--
-- Neither courier offers a sign-in-and-approve (OAuth) flow to other apps, so the
-- founder pastes one key. The web app checks it with the courier first, then calls
--   courier_connect_key(workspace, courier, key, auth_scheme) -> source id
-- as the signed-in founder. The key goes to Supabase Vault (credentials_ref
-- vault:<id>); only the sync worker (service role) reads it back. Connecting the
-- same courier again replaces the key on the same source, and the first sync is
-- queued at once.
--
-- Also here: one row per parcel when an aggregator is involved. Velocity ships
-- through other carriers, so the store may record a parcel as "delhivery" while
-- Velocity reports the same AWB as its own. Whichever arrives second joins the
-- first instead of counting the parcel twice.
-- =============================================================================

create or replace function public.courier_connect_key(
  p_workspace_id uuid, p_courier text, p_key text, p_auth_scheme text default null)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_key    text := trim(p_key);
  v_src    uuid;
  v_ref    text;
  v_secret uuid;
begin
  if (select auth.uid()) is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  if not coalesce(private.has_permission(p_workspace_id, 'sources.manage'), false) then
    raise exception 'only the founder can connect a courier' using errcode = '42501';
  end if;
  if p_courier is null or p_courier not in ('velocity', 'shadowfax') then
    raise exception 'this courier cannot be connected with a key' using errcode = '22023';
  end if;
  if v_key is null or length(v_key) not between 8 and 4096 or v_key !~ '^[\x21-\x7e]+$' then
    raise exception 'that does not look like an API key' using errcode = '22023';
  end if;
  if p_auth_scheme is not null and p_auth_scheme not in ('bearer', 'raw') then
    raise exception 'unknown key format' using errcode = '22023';
  end if;

  -- two clicks at once must not make two sources
  perform pg_advisory_xact_lock(hashtextextended(p_workspace_id::text || ':' || p_courier, 0));
  select id, credentials_ref into v_src, v_ref from public.sources
  where workspace_id = p_workspace_id and kind = p_courier
  order by (credentials_ref is not null) desc, created_at limit 1;
  if v_src is null then
    insert into public.sources (workspace_id, kind, display_name, created_by)
    values (p_workspace_id, p_courier, initcap(p_courier), (select auth.uid()))
    returning id into v_src;
  end if;

  if private.vault_id(v_ref) is not null and exists (select 1 from vault.secrets where id = private.vault_id(v_ref)) then
    v_secret := private.vault_id(v_ref);
    perform vault.update_secret(v_secret, v_key);
  else
    v_secret := vault.create_secret(v_key, 'source:' || v_src, initcap(p_courier) || ' API key');
  end if;

  update public.sources
  set status = 'active',
      credentials_ref = 'vault:' || v_secret,
      config = '{"initial_days": 90}'::jsonb   -- how far back the first sync looks
               || (config - 'reauth_required' - 'auth_scheme' - 'base_url' - 'staging')
               || jsonb_strip_nulls(jsonb_build_object(
                    'connected_via', 'api_key', 'connected_at', now(), 'sync_requested_at', now(),
                    'key_hint', right(v_key, 4), 'auth_scheme', p_auth_scheme))
  where id = v_src;
  return v_src;
end;
$$;

revoke all on function public.courier_connect_key(uuid, text, text, text) from public, anon;
grant execute on function public.courier_connect_key(uuid, text, text, text) to authenticated;

create index shipments_ws_awb_idx on public.shipments (workspace_id, awb);

-- Runs before the upsert looks for a conflict, so the incoming row updates the stored one.
create or replace function private.shipment_join_aggregator()
returns trigger
language plpgsql
set search_path = ''
as $$
declare v_courier text;
begin
  select s.courier into v_courier
  from public.shipments s
  where s.workspace_id = new.workspace_id and s.awb = new.awb
    and (new.courier = 'velocity' or s.courier in ('velocity', new.courier))
  order by (s.courier = new.courier) desc, s.created_at
  limit 1;
  new.courier := coalesce(v_courier, new.courier);
  return new;
end;
$$;
create trigger shipments_join_aggregator before insert on public.shipments
  for each row execute function private.shipment_join_aggregator();
