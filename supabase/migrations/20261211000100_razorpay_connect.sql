-- =============================================================================
-- Self-serve Razorpay: a founder pastes a Key ID and Key Secret on the
-- Connections page. The server route (web/src/app/api/connect/razorpay) first
-- checks the keys against Razorpay, then calls razorpay_connect() as that
-- founder. The keys go into Vault as 'key_id:key_secret' (what
-- api/app/connectors/razorpay.py reads); sources.credentials_ref = 'vault:<id>'.
-- The sync worker then fetches settlements every 6 hours (private.sync_interval).
-- Disconnecting uses public.source_disconnect, as for Shopify.
-- =============================================================================

create or replace function public.razorpay_connect(p_workspace_id uuid, p_key_id text, p_key_secret text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_key    text := trim(coalesce(p_key_id, ''));
  v_secret text := trim(coalesce(p_key_secret, ''));
  v_mode   text;
  v_src    uuid;
  v_ref    text;
  v_vault  uuid;
begin
  if (select auth.uid()) is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  if not private.has_permission(p_workspace_id, 'sources.manage') then
    raise exception 'only the founder can connect Razorpay' using errcode = '42501';
  end if;
  if v_key !~ '^rzp_(live|test)_[A-Za-z0-9]{6,40}$' then
    raise exception 'that is not a Razorpay Key ID (it starts with rzp_live_ or rzp_test_)' using errcode = '22023';
  end if;
  if v_secret = '' or length(v_secret) > 200 or v_secret ~ '[:\s]' then
    raise exception 'enter the Key Secret shown when the key was generated' using errcode = '22023';
  end if;
  v_mode := case when v_key like 'rzp_live_%' then 'live' else 'test' end;

  -- one Razorpay source per workspace: reuse it (connected before, or loaded from CSV)
  select id, credentials_ref into v_src, v_ref from public.sources
  where workspace_id = p_workspace_id and kind = 'razorpay'
  order by (status <> 'disconnected') desc, created_at
  limit 1;
  if v_src is null then
    insert into public.sources (workspace_id, kind, display_name, created_by)
    values (p_workspace_id, 'razorpay', 'Razorpay', (select auth.uid()))
    returning id into v_src;
  end if;

  v_vault := private.vault_id(v_ref);
  if v_vault is not null and exists (select 1 from vault.secrets where id = v_vault) then
    perform vault.update_secret(v_vault, v_key || ':' || v_secret);
  else
    v_vault := vault.create_secret(v_key || ':' || v_secret, 'source:' || v_src, 'Razorpay API key');
  end if;

  update public.sources
  set status = 'active',
      credentials_ref = 'vault:' || v_vault,
      config = (config - 'reauth_required')
               || jsonb_build_object('key_id', v_key, 'mode', v_mode, 'connected_via', 'api_key',
                                     'connected_at', now(), 'sync_requested_at', now())
  where id = v_src;
  return v_src;
end;
$$;

revoke all on function public.razorpay_connect(uuid, text, text) from public, anon;
grant execute on function public.razorpay_connect(uuid, text, text) to authenticated;
