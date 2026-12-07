-- =============================================================================
-- 0600 Metrics dictionary, dashboards (configuration only), assistant channels
-- =============================================================================

-- workspace_id null = built-in definition. Workspace overrides are written by
-- the backend only (sql_template is executed by the API, so users must never
-- be able to write it).
create table public.metric_definitions (
  id                   uuid primary key default gen_random_uuid(),
  key                  text not null check (key ~ '^[a-z][a-z0-9_]*$'),
  workspace_id         uuid references public.workspaces (id) on delete cascade,
  name                 text not null,
  description          text not null,
  sql_template         text not null,        -- parameterized, reads canonical tables only
  unit                 text not null check (unit in ('money','percent','count','ratio')),
  dimensions           text[] not null default '{}',
  required_permission  text not null references public.permissions (key),
  version              int not null default 1 check (version >= 1),
  is_active            boolean not null default true,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique nulls not distinct (key, workspace_id, version)
);
create trigger metric_definitions_updated_at before update on public.metric_definitions
  for each row execute function private.set_updated_at();

create table public.dashboards (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  name          text not null,
  is_default    boolean not null default false,
  layout        jsonb not null default '[]',
  created_by    uuid references public.profiles (id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (workspace_id, id)
);
create unique index dashboards_one_default_key on public.dashboards (workspace_id) where is_default;
create trigger dashboards_updated_at before update on public.dashboards
  for each row execute function private.set_updated_at();

create table public.widgets (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null,
  dashboard_id  uuid not null,
  type          text not null check (type in ('kpi','line','bar','stacked_bar','table','pie','waterfall')),
  metric_key    text not null,
  dimension     text,
  filters       jsonb not null default '{}',
  options       jsonb not null default '{}',
  position      jsonb not null,             -- {"x":0,"y":0,"w":4,"h":3}
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  foreign key (workspace_id, dashboard_id) references public.dashboards (workspace_id, id) on delete cascade
);
create index widgets_dashboard_idx on public.widgets (workspace_id, dashboard_id);
create trigger widgets_updated_at before update on public.widgets
  for each row execute function private.set_updated_at();

-- Assistant (V1.5)
create table public.channels (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  user_id           uuid references public.profiles (id) on delete cascade,   -- who this channel reaches
  kind              text not null check (kind in ('slack','whatsapp','telegram')),
  external_user_id  text not null,
  config            jsonb not null default '{}',
  is_active         boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (workspace_id, kind, external_user_id),
  unique (workspace_id, id)
);
create trigger channels_updated_at before update on public.channels
  for each row execute function private.set_updated_at();

create table public.checkins (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null,
  channel_id     uuid not null,
  scheduled_for  timestamptz not null,
  kind           text not null,             -- daily_expense, inventory_alert, overspend
  payload        jsonb not null,
  status         text not null default 'scheduled' check (status in ('scheduled','sent','answered','expired')),
  response       jsonb,
  sent_at        timestamptz,
  answered_at    timestamptz,
  created_at     timestamptz not null default now(),
  foreign key (workspace_id, channel_id) references public.channels (workspace_id, id) on delete cascade
);
create index checkins_due_idx on public.checkins (scheduled_for) where status = 'scheduled';
create index checkins_ws_idx on public.checkins (workspace_id, scheduled_for desc);
