-- =============================================================================
-- 0100 Foundation: schemas, shared trigger functions.
--
-- Schemas
--   public   tables the app reads and writes (exposed to PostgREST, RLS on all)
--   private  helper functions used by RLS policies and triggers (not exposed)
--   admin    developer/admin read models: metadata only, never tenant money,
--            names of counterparties, descriptions, payloads or credentials
-- =============================================================================

create schema if not exists private;
create schema if not exists admin;

revoke all on schema private from public;
revoke all on schema admin from public;
grant usage on schema private to authenticated, service_role;
grant usage on schema admin to authenticated, service_role;

-- Keep updated_at honest on every table that has it.
create or replace function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Raw layer is immutable: rows can be inserted, never changed.
create or replace function private.prevent_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% is immutable; insert a new row instead', tg_table_name
    using errcode = 'P0001';
end;
$$;
