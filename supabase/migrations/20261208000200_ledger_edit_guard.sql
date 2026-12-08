-- =============================================================================
-- 0200 Ledger edit guard. Founders can edit and delete transactions from the
-- app (RLS: finance.write). Lines that came from a bank import or a connector
-- keep the amount, date, direction and currency the source reported: only the
-- classification (category, vendor, description, notes) is editable on them.
-- Nobody may rewrite how a row was created or its dedupe key.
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

  if old.created_via in ('import', 'connector')
     and (new.amount_minor is distinct from old.amount_minor
          or new.occurred_on is distinct from old.occurred_on
          or new.direction is distinct from old.direction
          or new.currency is distinct from old.currency) then
    raise exception 'amount, date and direction of an imported line come from its source and cannot be edited'
      using errcode = '42501';
  end if;

  if auth.uid() is not null then
    new.updated_by := auth.uid();
  end if;
  return new;
end;
$$;

create trigger transactions_edit_guard before update on public.transactions
  for each row execute function private.guard_transaction_edit();
