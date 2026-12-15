-- A founder may start "Connect Shopify" with a store name that is not the store's permanent
-- address: a renamed myshopify subdomain, or the brand name from their admin URL. Shopify
-- approves it and answers with the permanent *.myshopify.com address, which then failed the
-- "store does not match" check. The callback route has already verified Shopify's signature on
-- that answer and swapped the code for tokens with it, so the answer is the store the founder
-- approved: keep it. The state still binds the founder and the workspace, single use, 15 minutes.

create or replace function public.shopify_connect_finish(p_state text, p_shop text, p_credentials jsonb)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  s        private.oauth_states;
  v_shop   text := lower(trim(p_shop));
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
  if not private.valid_shop(v_shop) then
    raise exception 'Shopify answered with an invalid store address' using errcode = '22023';
  end if;
  if not private.has_permission(s.workspace_id, 'sources.manage') then
    raise exception 'only the founder can connect a store' using errcode = '42501';
  end if;
  if jsonb_typeof(p_credentials) is distinct from 'object' or coalesce(p_credentials ->> 'access_token', '') = '' then
    raise exception 'no access token' using errcode = '22023';
  end if;

  -- the same store again (by its permanent address, or the name it was started with),
  -- else the workspace's Shopify source that has no store yet, else a new one
  select id, credentials_ref into v_src, v_ref from public.sources
  where workspace_id = s.workspace_id and kind = 'shopify' and config ->> 'shop' in (v_shop, s.shop)
  order by (config ->> 'shop' = v_shop) desc, created_at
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
    v_secret := vault.create_secret(p_credentials::text, 'source:' || v_src, 'Shopify tokens for ' || v_shop);
  end if;

  update public.sources
  set status = 'active',
      credentials_ref = 'vault:' || v_secret,
      config = (config - 'reauth_required' - 'uninstalled_at') || jsonb_build_object('shop', v_shop, 'connected_via', 'oauth',
                                            'scopes', p_credentials ->> 'scope', 'connected_at', now())
  where id = v_src;
  return v_src;
end;
$$;
