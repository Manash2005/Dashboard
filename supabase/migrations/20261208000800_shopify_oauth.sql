-- =============================================================================
-- 0800 One-click Shopify connection (OAuth), with tokens kept in Supabase Vault.
--
-- Flow (web/src/app/api/connect/shopify/*):
--   1. A founder clicks Connect Shopify. The server route calls
--      shopify_connect_start(workspace, shop) as that user and gets a one-time
--      state, then sends the browser to Shopify's approval screen.
--   2. Shopify sends the browser back. The server route checks the HMAC,
--      exchanges the code for tokens (with the app's client secret, which only
--      the server has), and calls shopify_connect_finish(state, shop, tokens)
--      as the same user.
--   3. The tokens go into Vault; sources.credentials_ref = 'vault:<secret id>'.
--      Nobody reads them back except the sync worker (service role).
-- Webhooks (app/uninstalled and Shopify's three privacy topics) go through
-- shopify_webhook(), which verifies Shopify's signature itself with the app's
-- client secret stored in Vault under the name 'shopify_client_secret'.
-- =============================================================================

create table private.oauth_states (
  state         text primary key,
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  user_id       uuid not null,
  provider      text not null check (provider in ('shopify')),
  shop          text not null,
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null default now() + interval '15 minutes'
);
create index oauth_states_expires_idx on private.oauth_states (expires_at);

create or replace function private.valid_shop(p_shop text)
returns boolean language sql immutable
set search_path = ''
as $$ select coalesce(p_shop ~ '^[a-z0-9][a-z0-9\-]*\.myshopify\.com$', false) $$;

-- 1. Start: a one-time state for this user, workspace and store.
create or replace function public.shopify_connect_start(p_workspace_id uuid, p_shop text)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  v_shop  text := lower(trim(p_shop));
  v_state text;
begin
  if (select auth.uid()) is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  if not private.has_permission(p_workspace_id, 'sources.manage') then
    raise exception 'only the founder can connect a store' using errcode = '42501';
  end if;
  if not private.valid_shop(v_shop) then
    raise exception 'not a Shopify store address' using errcode = '22023';
  end if;
  delete from private.oauth_states where expires_at < now();
  v_state := encode(extensions.gen_random_bytes(24), 'hex');
  insert into private.oauth_states (state, workspace_id, user_id, provider, shop)
  values (v_state, p_workspace_id, (select auth.uid()), 'shopify', v_shop);
  return v_state;
end;
$$;

-- 2. Finish: check the state, keep the tokens in Vault, create or update the source.
create or replace function public.shopify_connect_finish(p_state text, p_shop text, p_credentials jsonb)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  s        private.oauth_states;
  v_src    uuid;
  v_ref    text;
  v_secret uuid;
begin
  -- single use: the state is gone once this succeeds
  delete from private.oauth_states where state = p_state returning * into s;
  if s.state is null or s.user_id is distinct from (select auth.uid()) then
    raise exception 'this connection link is not valid; start again' using errcode = '42501';
  end if;
  if s.expires_at < now() then
    raise exception 'this connection link expired; start again' using errcode = '42501';
  end if;
  if s.shop <> lower(trim(p_shop)) then
    raise exception 'the store does not match the one you started with' using errcode = '42501';
  end if;
  if not private.has_permission(s.workspace_id, 'sources.manage') then
    raise exception 'only the founder can connect a store' using errcode = '42501';
  end if;
  if jsonb_typeof(p_credentials) is distinct from 'object' or coalesce(p_credentials ->> 'access_token', '') = '' then
    raise exception 'no access token' using errcode = '22023';
  end if;

  -- the same store again, else the workspace's Shopify source that has no store yet
  -- (e.g. one that so far held workbook or CSV orders), else a new one
  select id, credentials_ref into v_src, v_ref from public.sources
  where workspace_id = s.workspace_id and kind = 'shopify' and config ->> 'shop' = s.shop
  limit 1;
  if v_src is null then
    select id, credentials_ref into v_src, v_ref from public.sources
    where workspace_id = s.workspace_id and kind = 'shopify' and not (config ? 'shop')
    order by created_at limit 1;
  end if;
  if v_src is null then
    insert into public.sources (workspace_id, kind, display_name, created_by)
    values (s.workspace_id, 'shopify', split_part(s.shop, '.', 1), s.user_id)
    returning id into v_src;
  end if;

  if v_ref like 'vault:%' and exists (select 1 from vault.secrets where id = substr(v_ref, 7)::uuid) then
    v_secret := substr(v_ref, 7)::uuid;
    perform vault.update_secret(v_secret, p_credentials::text);
  else
    v_secret := vault.create_secret(p_credentials::text, 'source:' || v_src, 'Shopify tokens for ' || s.shop);
  end if;

  update public.sources
  set status = 'active',
      credentials_ref = 'vault:' || v_secret,
      config = config || jsonb_build_object('shop', s.shop, 'connected_via', 'oauth',
                                            'scopes', p_credentials ->> 'scope', 'connected_at', now())
  where id = v_src;
  return v_src;
end;
$$;

-- Disconnect: forget the tokens; the data already synced stays.
create or replace function public.source_disconnect(p_source_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare v_ws uuid; v_ref text;
begin
  select workspace_id, credentials_ref into v_ws, v_ref from public.sources where id = p_source_id;
  if v_ws is null or not private.has_permission(v_ws, 'sources.manage') then
    raise exception 'only the founder can disconnect a source' using errcode = '42501';
  end if;
  if v_ref like 'vault:%' then
    delete from vault.secrets where id = substr(v_ref, 7)::uuid;
  end if;
  update public.sources set status = 'disconnected', credentials_ref = null where id = p_source_id;
end;
$$;

-- The sync worker's read and write of a source's secret (service role only).
create or replace function public.connector_credentials(p_source_id uuid)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare v_ref text; v_secret text;
begin
  select credentials_ref into v_ref from public.sources where id = p_source_id;
  if v_ref is null or v_ref not like 'vault:%' then
    return null;
  end if;
  select decrypted_secret into v_secret from vault.decrypted_secrets where id = substr(v_ref, 7)::uuid;
  return v_secret;
end;
$$;

create or replace function public.connector_save_credentials(p_source_id uuid, p_secret text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare v_ref text;
begin
  select credentials_ref into v_ref from public.sources where id = p_source_id;
  if v_ref is null or v_ref not like 'vault:%' then
    raise exception 'source % keeps no secret in Vault', p_source_id using errcode = '55000';
  end if;
  perform vault.update_secret(substr(v_ref, 7)::uuid, p_secret);
end;
$$;

-- A source whose tokens were refused needs the founder to reconnect.
create or replace function public.connector_needs_reauth(p_source_id uuid)
returns void
language sql security definer
set search_path = ''
as $$
  update public.sources set status = 'error',
         config = config || jsonb_build_object('reauth_required', true)
  where id = p_source_id;
$$;

-- Webhooks from Shopify. Verifies X-Shopify-Hmac-Sha256 (base64 HMAC-SHA256 of
-- the raw body with the app's client secret) before acting. Returns false when
-- the signature does not match (the route answers 401).
create or replace function public.shopify_webhook(p_topic text, p_shop text, p_body text, p_hmac text)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  v_key   text;
  v_shop  text := lower(trim(p_shop));
  v_body  jsonb;
  src     record;
  v_gid   text;
begin
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'shopify_client_secret';
  if v_key is null then
    raise exception 'the Shopify client secret is not in Vault' using errcode = '55000';
  end if;
  if p_hmac is null or encode(extensions.hmac(convert_to(p_body, 'UTF8'), convert_to(v_key, 'UTF8'), 'sha256'), 'base64') <> p_hmac then
    return false;
  end if;
  v_body := p_body::jsonb;
  v_shop := coalesce(nullif(v_shop, ''), lower(v_body ->> 'shop_domain'), lower(v_body ->> 'myshopify_domain'));

  for src in select id, workspace_id, credentials_ref from public.sources
             where kind = 'shopify' and config ->> 'shop' = v_shop loop
    if p_topic = 'app/uninstalled' then
      if src.credentials_ref like 'vault:%' then
        delete from vault.secrets where id = substr(src.credentials_ref, 7)::uuid;
      end if;
      update public.sources set status = 'disconnected', credentials_ref = null,
             config = config || jsonb_build_object('uninstalled_at', now())
      where id = src.id;
    elsif p_topic = 'customers/redact' then
      -- Founder OS keeps no customer names, emails or phones: only a hash of the
      -- customer id (orders.customer_key) and the raw order payload with that id
      v_gid := 'gid://shopify/Customer/' || (v_body -> 'customer' ->> 'id');
      update public.orders set customer_key = null
      where workspace_id = src.workspace_id and source_id = src.id
        and customer_key = encode(extensions.digest(src.workspace_id::text || ':' || v_gid, 'sha256'), 'hex');
      update public.orders o set raw_record_id = null
      from public.raw_records r
      where o.raw_record_id = r.id and r.source_id = src.id and r.payload -> 'customer' ->> 'id' = v_gid;
      delete from public.raw_records r where r.source_id = src.id and r.payload -> 'customer' ->> 'id' = v_gid;
    elsif p_topic = 'shop/redact' then
      -- 48 hours after uninstall: drop the store's raw payloads and customer hashes;
      -- the founder's own order totals stay in their books
      update public.orders set customer_key = null, raw_record_id = null where source_id = src.id;
      delete from public.raw_records where source_id = src.id;
    end if;
    -- customers/data_request: nothing personal is stored to hand over; acknowledged
  end loop;
  return true;
end;
$$;

revoke all on function public.shopify_connect_start(uuid, text) from public, anon;
revoke all on function public.shopify_connect_finish(text, text, jsonb) from public, anon;
revoke all on function public.source_disconnect(uuid) from public, anon;
grant execute on function public.shopify_connect_start(uuid, text) to authenticated;
grant execute on function public.shopify_connect_finish(text, text, jsonb) to authenticated;
grant execute on function public.source_disconnect(uuid) to authenticated;

revoke all on function public.connector_credentials(uuid) from public, anon, authenticated;
revoke all on function public.connector_save_credentials(uuid, text) from public, anon, authenticated;
revoke all on function public.connector_needs_reauth(uuid) from public, anon, authenticated;
grant execute on function public.connector_credentials(uuid) to service_role;
grant execute on function public.connector_save_credentials(uuid, text) to service_role;
grant execute on function public.connector_needs_reauth(uuid) to service_role;

-- anyone may call it (Shopify has no Supabase login); the signature check inside is the gate
revoke all on function public.shopify_webhook(text, text, text, text) from public;
grant execute on function public.shopify_webhook(text, text, text, text) to anon, authenticated, service_role;

-- One sync at a time per source: Shopify rotates the refresh token on every
-- refresh, so two overlapping runs would invalidate each other's tokens. A run
-- left 'running' for over two hours (a crashed worker) is closed as failed.
create or replace function public.connector_start_run(p_source_id uuid)
returns uuid
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_ws uuid;
  v_status text;
  v_run uuid;
begin
  select s.workspace_id, s.status into v_ws, v_status from public.sources s where s.id = p_source_id for update;
  if not found then
    raise exception 'unknown source %', p_source_id using errcode = 'P0002';
  end if;
  if v_status in ('paused', 'disconnected') then
    raise exception 'source is %', v_status using errcode = '55000';
  end if;
  update public.sync_runs set status = 'failed', finished_at = now(), error_code = 'abandoned'
  where source_id = p_source_id and status = 'running' and started_at < now() - interval '2 hours';
  if exists (select 1 from public.sync_runs where source_id = p_source_id and status = 'running') then
    raise exception 'a sync is already running for this source' using errcode = '55006';
  end if;
  insert into public.sync_runs (workspace_id, source_id, stats)
  values (v_ws, p_source_id, '{}'::jsonb)
  returning id into v_run;
  return v_run;
end;
$$;
