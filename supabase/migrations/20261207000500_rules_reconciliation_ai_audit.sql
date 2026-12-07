-- =============================================================================
-- 0500 Categorization rules, reconciliation, AI suggestions, tenant audit log
-- =============================================================================

create table public.categorization_rules (
  id                           uuid primary key default gen_random_uuid(),
  workspace_id                 uuid not null references public.workspaces (id) on delete cascade,
  priority                     int not null default 100,
  condition                    jsonb not null check (jsonb_typeof(condition) = 'object'),  -- {"vendor_contains":"zomato"}
  category_id                  uuid not null,
  is_active                    boolean not null default true,
  created_from_transaction_id  uuid,
  created_by                   uuid references public.profiles (id) on delete set null,
  created_at                   timestamptz not null default now(),
  updated_at                   timestamptz not null default now(),
  foreign key (workspace_id, category_id) references public.categories (workspace_id, id),
  foreign key (workspace_id, created_from_transaction_id)
    references public.transactions (workspace_id, id) on delete set null (created_from_transaction_id)
);
create index categorization_rules_ws_priority_idx on public.categorization_rules (workspace_id, priority) where is_active;
create trigger categorization_rules_updated_at before update on public.categorization_rules
  for each row execute function private.set_updated_at();

create table public.reconciliation_matches (
  id                   uuid primary key default gen_random_uuid(),
  workspace_id         uuid not null references public.workspaces (id) on delete cascade,
  bank_transaction_id  uuid not null,
  matched_kind         text not null check (matched_kind in ('order_payout','courier_remittance','invoice','transaction')),
  matched_id           uuid not null,          -- id in the table named by matched_kind
  confidence           numeric(4,3) check (confidence between 0 and 1),
  status               text not null default 'suggested' check (status in ('suggested','confirmed','rejected')),
  decided_by           uuid references public.profiles (id) on delete set null,
  decided_at           timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (bank_transaction_id, matched_kind, matched_id),
  foreign key (workspace_id, bank_transaction_id)
    references public.transactions (workspace_id, id) on delete cascade
);
create index reconciliation_matches_queue_idx on public.reconciliation_matches (workspace_id, status, created_at);
create trigger reconciliation_matches_updated_at before update on public.reconciliation_matches
  for each row execute function private.set_updated_at();

create table public.ai_suggestions (
  id              uuid primary key default gen_random_uuid(),
  workspace_id    uuid not null references public.workspaces (id) on delete cascade,
  subject_type    text not null check (subject_type in ('transaction','mapping','invoice','reconciliation')),
  subject_id      uuid not null,
  suggestion      jsonb not null,
  model           text not null,
  prompt_version  text not null,
  confidence      numeric(4,3) check (confidence between 0 and 1),
  status          text not null default 'pending' check (status in ('pending','accepted','rejected')),
  decided_by      uuid references public.profiles (id) on delete set null,
  decided_at      timestamptz,
  created_at      timestamptz not null default now()
);
create index ai_suggestions_pending_idx on public.ai_suggestions (workspace_id, status, created_at);
create index ai_suggestions_subject_idx on public.ai_suggestions (workspace_id, subject_type, subject_id);

-- Tenant audit log: who changed what in a workspace, with before/after values.
-- Contains financial data, so only workspace members with audit.read see it;
-- the platform admin never does (they use activity_events instead).
create table public.audit_log (
  id           bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  actor_id     uuid,                        -- null for system or AI
  actor_kind   text not null check (actor_kind in ('user','system','assistant')),
  action       text not null,               -- insert, update, delete, or a verb from the API
  entity_type  text not null,
  entity_id    uuid,
  before       jsonb,
  after        jsonb,
  at           timestamptz not null default now()
);
create index audit_log_ws_at_idx on public.audit_log (workspace_id, at desc);
create index audit_log_entity_idx on public.audit_log (workspace_id, entity_type, entity_id);

-- Generic row audit. Bulk loads by the backend (imports, syncs) are traced by
-- import_id / sync_runs instead, so inserts are logged only when a user or the
-- assistant makes them. The API may set `app.actor_kind = 'assistant'`.
create or replace function private.audit_row_change()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_kind  text := coalesce(nullif(current_setting('app.actor_kind', true), ''),
                           case when auth.uid() is null then 'system' else 'user' end);
  v_ws    uuid;
  v_id    uuid;
begin
  if tg_op = 'INSERT' and v_actor is null and v_kind <> 'assistant' then
    return new;
  end if;

  if tg_op = 'DELETE' then
    v_ws := old.workspace_id; v_id := old.id;
    -- whole workspace being deleted: nothing left to audit against
    if not exists (select 1 from public.workspaces w where w.id = v_ws) then
      return old;
    end if;
  else
    v_ws := new.workspace_id; v_id := new.id;
  end if;

  if tg_op = 'UPDATE' and (to_jsonb(new) - 'updated_at') = (to_jsonb(old) - 'updated_at') then
    return new;
  end if;

  insert into public.audit_log (workspace_id, actor_id, actor_kind, action, entity_type, entity_id, before, after)
  values (
    v_ws, v_actor, v_kind, lower(tg_op), tg_table_name, v_id,
    case when tg_op <> 'INSERT' then to_jsonb(old) end,
    case when tg_op <> 'DELETE' then to_jsonb(new) end
  );
  return coalesce(new, old);
end;
$$;

do $$
declare t text;
begin
  foreach t in array array[
    'transactions','categories','vendors','payment_methods','invoices','recurring_expenses',
    'categorization_rules','reconciliation_matches','memberships','sources','mapping_templates'
  ] loop
    execute format(
      'create trigger %I after insert or update or delete on public.%I
         for each row execute function private.audit_row_change()',
      t || '_audit', t);
  end loop;
end $$;
