-- Reconnecting clears the flags a failed token refresh or an uninstall left behind,
-- so the Connections page stops asking the founder to reconnect.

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

  if private.vault_id(v_ref) is not null and exists (select 1 from vault.secrets where id = private.vault_id(v_ref)) then
    v_secret := private.vault_id(v_ref);
    perform vault.update_secret(v_secret, p_credentials::text);
  else
    v_secret := vault.create_secret(p_credentials::text, 'source:' || v_src, 'Shopify tokens for ' || s.shop);
  end if;

  update public.sources
  set status = 'active',
      credentials_ref = 'vault:' || v_secret,
      config = (config - 'reauth_required' - 'uninstalled_at') || jsonb_build_object('shop', s.shop, 'connected_via', 'oauth',
                                            'scopes', p_credentials ->> 'scope', 'connected_at', now())
  where id = v_src;
  return v_src;
end;
$$;
