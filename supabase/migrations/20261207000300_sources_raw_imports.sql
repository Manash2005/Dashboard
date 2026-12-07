-- =============================================================================
-- 0300 Sources, raw layer (immutable) and workbook imports
--
-- Tenant integrity: parents expose unique (workspace_id, id) and children use
-- composite foreign keys, so a row can never point at another tenant's row.
-- =============================================================================

create table public.sources (
  id              uuid primary key default gen_random_uuid(),
  workspace_id    uuid not null references public.workspaces (id) on delete cascade,
  kind            text not null check (kind ~ '^[a-z][a-z0-9_]{1,39}$'),
                  -- shopify, razorpay, shadowfax, delhivery, velocity, meta_ads,
                  -- google_ads, bank_csv, workbook (new kinds need no migration)
  display_name    text not null,
  status          text not null default 'active' check (status in ('active','paused','error','disconnected')),
  credentials_ref text,            -- pointer into the secret store; never the secret
  config          jsonb not null default '{}' check (jsonb_typeof(config) = 'object'),
  last_synced_at  timestamptz,
  owner_name      text,
  created_by      uuid references public.profiles (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (workspace_id, id)
);
create index sources_workspace_kind_idx on public.sources (workspace_id, kind);
create trigger sources_updated_at before update on public.sources
  for each row execute function private.set_updated_at();

create table public.sync_runs (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  source_id     uuid not null,
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  status        text not null default 'running' check (status in ('running','success','partial','failed')),
  stats         jsonb,                    -- counts only: fetched, inserted, updated, skipped
  error_code    text,                     -- machine code, safe for the admin view
  error         text,                     -- human message, may quote tenant data: tenant-only
  created_at    timestamptz not null default now(),
  foreign key (workspace_id, source_id) references public.sources (workspace_id, id) on delete cascade
);
create index sync_runs_source_started_idx on public.sync_runs (workspace_id, source_id, started_at desc);
create index sync_runs_status_started_idx on public.sync_runs (status, started_at desc);

-- Uploaded files, exactly as received (bytes live in Storage bucket raw-files
-- under <workspace_id>/...).
create table public.raw_files (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null references public.workspaces (id) on delete cascade,
  storage_bucket text not null default 'raw-files',
  storage_path   text not null,
  original_name  text not null,
  mime_type      text not null,
  sha256         text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes     bigint not null check (size_bytes > 0 and size_bytes <= 26214400),  -- 25 MB (FR-1)
  uploaded_by    uuid references public.profiles (id) on delete set null,
  created_at     timestamptz not null default now(),
  unique (workspace_id, sha256),
  unique (workspace_id, id)
);
create trigger raw_files_immutable before update on public.raw_files
  for each row execute function private.prevent_update();

-- Connector payloads, one row per version of a source object.
create table public.raw_records (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  source_id     uuid not null,
  sync_run_id   uuid references public.sync_runs (id) on delete set null,
  external_id   text not null,
  payload       jsonb not null,
  payload_hash  text not null,            -- sha256 of payload; a changed object adds a new version
  fetched_at    timestamptz not null default now(),
  unique (workspace_id, source_id, external_id, payload_hash),
  unique (workspace_id, id),
  foreign key (workspace_id, source_id) references public.sources (workspace_id, id)
);
create index raw_records_lookup_idx on public.raw_records (workspace_id, source_id, external_id, fetched_at desc);
create trigger raw_records_immutable before update on public.raw_records
  for each row execute function private.prevent_update();

create table public.mapping_templates (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  name          text not null,
  version       int not null default 1 check (version >= 1),
  definition    jsonb not null check (jsonb_typeof(definition) = 'object'),   -- DATA_MODELS.md 3.1
  is_active     boolean not null default true,
  created_by    uuid references public.profiles (id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (workspace_id, name, version),
  unique (workspace_id, id)
);
create trigger mapping_templates_updated_at before update on public.mapping_templates
  for each row execute function private.set_updated_at();

create table public.imports (
  id                   uuid primary key default gen_random_uuid(),
  workspace_id         uuid not null references public.workspaces (id) on delete cascade,
  raw_file_id          uuid not null,
  status               text not null default 'uploaded' check (status in
                         ('uploaded','parsed','mapping_proposed','mapping_confirmed',
                          'committed','failed','rolled_back')),
  mapping_template_id  uuid,
  mapping              jsonb,                 -- the confirmed mapping used for this import
  stats                jsonb,                 -- counts only: rows_read, imported, skipped, errors
  error_code           text,
  error                text,
  created_by           uuid references public.profiles (id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  committed_at         timestamptz,
  rolled_back_at       timestamptz,
  unique (workspace_id, id),
  foreign key (workspace_id, raw_file_id) references public.raw_files (workspace_id, id),
  foreign key (workspace_id, mapping_template_id)
    references public.mapping_templates (workspace_id, id) on delete set null (mapping_template_id)
);
create index imports_workspace_created_idx on public.imports (workspace_id, created_at desc);
create trigger imports_updated_at before update on public.imports
  for each row execute function private.set_updated_at();

create table public.import_sheets (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null,
  import_id     uuid not null,
  sheet_name    text not null,
  layout        text not null check (layout in ('long','wide','summary','ignore')),
  header_row    int,
  data_range    text,                       -- e.g. 'A5:H220'
  detected      jsonb,                      -- columns, samples, merged cells, totals rows
  unique (import_id, sheet_name),
  foreign key (workspace_id, import_id) references public.imports (workspace_id, id) on delete cascade
);
