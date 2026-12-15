-- =============================================================================
-- Connect Razorpay from the Connections page, two ways:
--
--   1. One click (OAuth), like Shopify. Needs Founder OS to be a Razorpay
--      Technology Partner with an OAuth application; the web app turns the
--      button on once RAZORPAY_CLIENT_ID / RAZORPAY_CLIENT_SECRET are set.
--        razorpay_connect_start(workspace)            -> one-time state
--        razorpay_connect_finish(state, credentials)  -> source id
--      credentials: {access_token, refresh_token, expires_at, public_token,
--                    razorpay_account_id, scope, mode}
--   2. API keys the founder copies from their Razorpay dashboard. The web app
--      checks them against Razorpay before calling
--        razorpay_connect_keys(workspace, key_id, key_secret) -> source id
--      stored as "key_id:key_secret", which the connector reads as before.
--
-- Either way the secret goes to Supabase Vault (credentials_ref vault:<id>);
-- nobody but the sync worker (service role) reads it back. Connecting again
-- with the same Razorpay account (or key) updates the same source; a
-- workspace's Razorpay source with no saved access (one that so far held
-- uploaded settlement reports) is adopted, so its data stays in one place.
-- =============================================================================

alter table private.oauth_states drop constraint if exists oauth_states_provider_check;
alter table private.oauth_states add constraint oauth_states_provider_check
  check (provider in ('shopify', 'razorpay'));
alter table private.oauth_states alter column shop drop not null;   -- Razorpay has no store address

-- Saves the secret and points a Razorpay source at it. p_match names the config key that
-- identifies "the same Razorpay account" (account_id for OAuth, key_id for API keys).
create or replace function private.razorpay_save(
  p_workspace_id uuid, p_user_id uuid, p_secret text, p_config jsonb, p_match text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_src    uuid;
  v_ref    text;
  v_secret uuid;
  v_value  text := p_config ->> p_match;
begin
  -- the same account (or key) again
  if v_value is not null then
    select id, credentials_ref into v_src, v_ref from public.sources
    where workspace_id = p_workspace_id and kind = 'razorpay' and config ->> p_match = v_value
    order by created_at limit 1;
  end if;
  -- else a Razorpay source without live access: uploads only, disconnected, or keys being upgraded
  if v_src is null then
    select id, credentials_ref into v_src, v_ref from public.sources
    where workspace_id = p_workspace_id and kind = 'razorpay'
      and (credentials_ref is null or status = 'disconnected' or not (config ? 'account_id'))
    order by (credentials_ref is null) desc, created_at limit 1;
  end if;
  if v_src is null then
    insert into public.sources (workspace_id, kind, display_name, created_by)
    values (p_workspace_id, 'razorpay', 'Razorpay', p_user_id)
    returning id into v_src;
  end if;

  if private.vault_id(v_ref) is not null and exists (select 1 from vault.secrets where id = private.vault_id(v_ref)) then
    v_secret := private.vault_id(v_ref);
    perform vault.update_secret(v_secret, p_secret);
  else
    v_secret := vault.create_secret(p_secret, 'source:' || v_src, 'Razorpay access');
  end if;

  update public.sources
  set status = 'active',
      credentials_ref = 'vault:' || v_secret,
      config = (config - 'reauth_required' - 'key_id' - 'account_id' - 'connected_via' - 'mode')
               || p_config || jsonb_build_object('connected_at', now())
  where id = v_src;
  return v_src;
end;
$$;
revoke all on function private.razorpay_save(uuid, uuid, text, jsonb, text) from public, anon, authenticated;

-- 1a. OAuth start: a one-time state for this founder and workspace.
create or replace function public.razorpay_connect_start(p_workspace_id uuid)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare v_state text;
begin
  if (select auth.uid()) is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  if not private.has_permission(p_workspace_id, 'sources.manage') then
    raise exception 'only the founder can connect Razorpay' using errcode = '42501';
  end if;
  delete from private.oauth_states where expires_at < now();
  v_state := encode(extensions.gen_random_bytes(24), 'hex');
  insert into private.oauth_states (state, workspace_id, user_id, provider)
  values (v_state, p_workspace_id, (select auth.uid()), 'razorpay');
  return v_state;
end;
$$;

-- 1b. OAuth finish: the web server has swapped Razorpay's code for tokens; keep them.
create or replace function public.razorpay_connect_finish(p_state text, p_credentials jsonb)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  s private.oauth_states;
begin
  delete from private.oauth_states where state = p_state and provider = 'razorpay' returning * into s;
  if s.state is null or s.user_id is distinct from (select auth.uid()) then
    raise exception 'this connection link is not valid; start again' using errcode = '42501';
  end if;
  if s.expires_at < now() then
    raise exception 'this connection link expired; start again' using errcode = '42501';
  end if;
  if not private.has_permission(s.workspace_id, 'sources.manage') then
    raise exception 'only the founder can connect Razorpay' using errcode = '42501';
  end if;
  if jsonb_typeof(p_credentials) is distinct from 'object'
     or coalesce(p_credentials ->> 'access_token', '') = '' then
    raise exception 'no access token' using errcode = '22023';
  end if;
  return private.razorpay_save(
    s.workspace_id, s.user_id, p_credentials::text,
    jsonb_strip_nulls(jsonb_build_object(
      'connected_via', 'oauth',
      'account_id', p_credentials ->> 'razorpay_account_id',
      'mode', coalesce(p_credentials ->> 'mode', 'live'),
      'scopes', p_credentials ->> 'scope')),
    'account_id');
end;
$$;

-- 2. API keys. The web server has already checked them against Razorpay.
create or replace function public.razorpay_connect_keys(p_workspace_id uuid, p_key_id text, p_key_secret text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_id text := trim(p_key_id);
  v_secret text := trim(p_key_secret);
begin
  if (select auth.uid()) is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  if not private.has_permission(p_workspace_id, 'sources.manage') then
    raise exception 'only the founder can connect Razorpay' using errcode = '42501';
  end if;
  if v_id !~ '^rzp_(live|test)_[A-Za-z0-9]{6,40}$' then
    raise exception 'that is not a Razorpay Key ID (it starts with rzp_live_)' using errcode = '22023';
  end if;
  if v_secret !~ '^[A-Za-z0-9]{10,80}$' then
    raise exception 'that is not a Razorpay Key Secret' using errcode = '22023';
  end if;
  return private.razorpay_save(
    p_workspace_id, (select auth.uid()), v_id || ':' || v_secret,
    jsonb_build_object('connected_via', 'api_keys', 'key_id', v_id,
                       'mode', case when v_id like 'rzp_test_%' then 'test' else 'live' end),
    'key_id');
end;
$$;

revoke all on function public.razorpay_connect_start(uuid) from public, anon;
revoke all on function public.razorpay_connect_finish(text, jsonb) from public, anon;
revoke all on function public.razorpay_connect_keys(uuid, text, text) from public, anon;
grant execute on function public.razorpay_connect_start(uuid) to authenticated;
grant execute on function public.razorpay_connect_finish(text, jsonb) to authenticated;
grant execute on function public.razorpay_connect_keys(uuid, text, text) to authenticated;
