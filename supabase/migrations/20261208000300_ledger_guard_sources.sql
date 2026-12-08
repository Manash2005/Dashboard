-- =============================================================================
-- 0300 The amount/date lock on imported lines applies to people only. A
-- connector or import job (no signed-in user) must still be able to correct a
-- line when its source restates it. Origin and dedupe key stay locked for all.
-- =============================================================================

create or replace function private.guard_transaction_edit()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.workspace_id is distinct from old.workspace_id
     or new.created_via is distinct from old.created_via
     or new.dedupe_key is distinct from old.dedupe_key
     or new.created_by is distinct from old.created_by then
    raise exception 'workspace, origin and dedupe key of a transaction cannot change'
      using errcode = '42501';
  end if;

  if auth.uid() is not null then
    if old.created_via in ('import', 'connector')
       and (new.amount_minor is distinct from old.amount_minor
            or new.occurred_on is distinct from old.occurred_on
            or new.direction is distinct from old.direction
            or new.currency is distinct from old.currency) then
      raise exception 'amount, date and direction of an imported line come from its source and cannot be edited'
        using errcode = '42501';
    end if;
    new.updated_by := auth.uid();
  end if;
  return new;
end;
$$;

-- Lines a person deleted, by dedupe key, so a connector or a re-import never
-- brings them back. Written by trigger; read by the sync writer.
create table public.deleted_transaction_keys (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  dedupe_key   text not null,
  deleted_by   uuid references public.profiles (id) on delete set null,
  deleted_at   timestamptz not null default now(),
  primary key (workspace_id, dedupe_key)
);
alter table public.deleted_transaction_keys enable row level security;
create policy deleted_transaction_keys_select on public.deleted_transaction_keys for select to authenticated
  using (workspace_id in (select private.permitted_workspaces('finance.read')));

create or replace function private.remember_deleted_transaction()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- only deletes made by a person; workspace deletion cascades are not tombstoned
  if auth.uid() is not null and exists (select 1 from public.workspaces w where w.id = old.workspace_id) then
    insert into public.deleted_transaction_keys (workspace_id, dedupe_key, deleted_by)
    values (old.workspace_id, old.dedupe_key, auth.uid())
    on conflict (workspace_id, dedupe_key) do nothing;
  end if;
  return old;
end;
$$;
revoke all on function private.remember_deleted_transaction() from public, anon, authenticated;

create trigger transactions_remember_delete after delete on public.transactions
  for each row execute function private.remember_deleted_transaction();
