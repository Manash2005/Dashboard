-- =============================================================================
-- 0400 Canonical ledger. Money is always integer minor units + currency.
-- =============================================================================

create table public.categories (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  parent_id     uuid,
  name          text not null,
  kind          text not null check (kind in ('revenue','cogs','opex','tax','transfer','other')),
  system_key    text,           -- stable key for standard categories; metrics use it, users may rename
  mis_label     text,           -- label as it appears in the founder's MIS
  sort_order    int not null default 0,
  is_active     boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (workspace_id, id),
  unique nulls not distinct (workspace_id, parent_id, name),
  foreign key (workspace_id, parent_id) references public.categories (workspace_id, id)
);
create unique index categories_system_key_key on public.categories (workspace_id, system_key)
  where system_key is not null;
create trigger categories_updated_at before update on public.categories
  for each row execute function private.set_updated_at();

create table public.vendors (
  id                   uuid primary key default gen_random_uuid(),
  workspace_id         uuid not null references public.workspaces (id) on delete cascade,
  name                 text not null,
  gstin                text check (gstin ~ '^[0-9]{2}[A-Z0-9]{13}$'),
  aliases              text[] not null default '{}',
  default_category_id  uuid,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (workspace_id, name),
  unique (workspace_id, id),
  foreign key (workspace_id, default_category_id)
    references public.categories (workspace_id, id) on delete set null (default_category_id)
);
create trigger vendors_updated_at before update on public.vendors
  for each row execute function private.set_updated_at();

create table public.payment_methods (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  kind          text not null check (kind in ('bank','card','upi','wallet','cash','gateway')),
  name          text not null,
  masked_ref    text check (masked_ref ~ '^[X*]*[0-9]{0,4}$'),   -- e.g. XXXX4821; never a full number
  is_active     boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (workspace_id, name),
  unique (workspace_id, id)
);
create trigger payment_methods_updated_at before update on public.payment_methods
  for each row execute function private.set_updated_at();

create table public.transactions (
  id                     uuid primary key default gen_random_uuid(),
  workspace_id           uuid not null references public.workspaces (id) on delete cascade,
  occurred_on            date not null,
  amount_minor           bigint not null check (amount_minor >= 0),
  currency               char(3) not null default 'INR',
  direction              text not null check (direction in ('in','out')),
  category_id            uuid,
  category_status        text not null default 'uncategorized'
                           check (category_status in ('uncategorized','suggested','rule','confirmed')),
  vendor_id              uuid,
  payment_method_id      uuid,
  description            text,
  source_id              uuid,
  import_id              uuid,
  raw_record_id          uuid,
  created_via            text not null default 'manual'
                           check (created_via in ('import','connector','manual','assistant')),
  external_ref           text,               -- UTR, order id, invoice no
  dedupe_key             text not null,      -- hash of stable fields
  attributes             jsonb not null default '{}' check (jsonb_typeof(attributes) = 'object'),
  reconciliation_status  text not null default 'unmatched'
                           check (reconciliation_status in ('unmatched','matched','ignored')),
  created_by             uuid references public.profiles (id) on delete set null,
  updated_by             uuid references public.profiles (id) on delete set null,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  unique (workspace_id, dedupe_key),
  unique (workspace_id, id),
  check (category_id is not null or category_status in ('uncategorized','suggested')),
  foreign key (workspace_id, category_id)       references public.categories (workspace_id, id),
  foreign key (workspace_id, vendor_id)         references public.vendors (workspace_id, id)
    on delete set null (vendor_id),
  foreign key (workspace_id, payment_method_id) references public.payment_methods (workspace_id, id)
    on delete set null (payment_method_id),
  foreign key (workspace_id, source_id)         references public.sources (workspace_id, id)
    on delete set null (source_id),
  foreign key (workspace_id, import_id)         references public.imports (workspace_id, id),
  foreign key (workspace_id, raw_record_id)     references public.raw_records (workspace_id, id)
);
create index transactions_ws_date_idx      on public.transactions (workspace_id, occurred_on);
create index transactions_ws_cat_date_idx  on public.transactions (workspace_id, category_id, occurred_on);
create index transactions_ws_vendor_idx    on public.transactions (workspace_id, vendor_id, occurred_on);
create index transactions_import_idx       on public.transactions (workspace_id, import_id) where import_id is not null;
create index transactions_uncategorized_idx on public.transactions (workspace_id, occurred_on)
  where category_status in ('uncategorized','suggested');
create index transactions_unmatched_idx    on public.transactions (workspace_id, occurred_on)
  where reconciliation_status = 'unmatched';
create trigger transactions_updated_at before update on public.transactions
  for each row execute function private.set_updated_at();

create table public.orders (
  id                      uuid primary key default gen_random_uuid(),
  workspace_id            uuid not null references public.workspaces (id) on delete cascade,
  source_id               uuid,
  raw_record_id           uuid,
  external_id             text not null,
  placed_at               timestamptz not null,
  currency                char(3) not null default 'INR',
  gross_minor             bigint not null check (gross_minor >= 0),
  discount_minor          bigint not null default 0 check (discount_minor >= 0),
  tax_minor               bigint not null default 0 check (tax_minor >= 0),
  shipping_charged_minor  bigint not null default 0 check (shipping_charged_minor >= 0),
  payment_mode            text check (payment_mode in ('prepaid','cod')),
  status                  text not null check (status in ('placed','fulfilled','delivered','cancelled','returned','rto')),
  customer_key            text,              -- hashed customer identifier; no raw PII
  is_first_order          boolean,
  attributed_channel      text,              -- meta, google, organic, direct, ...
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  unique nulls not distinct (workspace_id, source_id, external_id),
  unique (workspace_id, id),
  foreign key (workspace_id, source_id)     references public.sources (workspace_id, id)
    on delete set null (source_id),
  foreign key (workspace_id, raw_record_id) references public.raw_records (workspace_id, id)
);
create index orders_ws_placed_idx on public.orders (workspace_id, placed_at);
create trigger orders_updated_at before update on public.orders
  for each row execute function private.set_updated_at();

create table public.shipments (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  order_id          uuid,
  courier           text not null,           -- shadowfax, delhivery, velocity
  awb               text not null,
  currency          char(3) not null default 'INR',
  shipped_at        timestamptz,
  delivered_at      timestamptz,
  status            text not null check (status in ('created','in_transit','delivered','rto','lost','cancelled')),
  freight_minor     bigint check (freight_minor >= 0),
  cod_amount_minor  bigint check (cod_amount_minor >= 0),
  cod_remitted_at   timestamptz,
  rto_charge_minor  bigint check (rto_charge_minor >= 0),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (workspace_id, courier, awb),
  foreign key (workspace_id, order_id) references public.orders (workspace_id, id)
    on delete set null (order_id)
);
create index shipments_ws_shipped_idx on public.shipments (workspace_id, shipped_at);
create index shipments_ws_courier_idx on public.shipments (workspace_id, courier, shipped_at);
create index shipments_order_idx      on public.shipments (workspace_id, order_id);
create trigger shipments_updated_at before update on public.shipments
  for each row execute function private.set_updated_at();

create table public.checkouts (       -- Razorpay Magic Checkout abandoned carts
  id                 uuid primary key default gen_random_uuid(),
  workspace_id       uuid not null references public.workspaces (id) on delete cascade,
  external_id        text not null,
  created_at_source  timestamptz not null,
  currency           char(3) not null default 'INR',
  cart_value_minor   bigint not null check (cart_value_minor >= 0),
  status             text not null check (status in ('abandoned','recovered','converted')),
  recovered_at       timestamptz,
  customer_key       text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (workspace_id, external_id)
);
create index checkouts_ws_created_idx on public.checkouts (workspace_id, created_at_source);
create trigger checkouts_updated_at before update on public.checkouts
  for each row execute function private.set_updated_at();

create table public.invoices (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  kind          text not null check (kind in ('sales','purchase')),
  invoice_no    text not null,
  issued_on     date not null,
  party_name    text,
  party_gstin   text,
  vendor_id     uuid,
  order_id      uuid,
  currency      char(3) not null default 'INR',
  taxable_minor bigint not null check (taxable_minor >= 0),
  gst_minor     bigint not null check (gst_minor >= 0),
  total_minor   bigint not null check (total_minor >= 0),
  file_id       uuid,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique nulls not distinct (workspace_id, kind, invoice_no, party_gstin),
  foreign key (workspace_id, vendor_id) references public.vendors (workspace_id, id) on delete set null (vendor_id),
  foreign key (workspace_id, order_id)  references public.orders (workspace_id, id)  on delete set null (order_id),
  foreign key (workspace_id, file_id)   references public.raw_files (workspace_id, id)
);
create index invoices_ws_issued_idx on public.invoices (workspace_id, kind, issued_on);
create trigger invoices_updated_at before update on public.invoices
  for each row execute function private.set_updated_at();

create table public.recurring_expenses (
  id                 uuid primary key default gen_random_uuid(),
  workspace_id       uuid not null references public.workspaces (id) on delete cascade,
  vendor_id          uuid,
  category_id        uuid,
  payment_method_id  uuid,
  name               text not null,          -- e.g. Shopify subscription
  currency           char(3) not null default 'INR',
  amount_minor       bigint check (amount_minor >= 0),
  cadence            text not null check (cadence in ('weekly','monthly','quarterly','yearly')),
  next_due_on        date,
  is_active          boolean not null default true,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  foreign key (workspace_id, vendor_id)         references public.vendors (workspace_id, id) on delete set null (vendor_id),
  foreign key (workspace_id, category_id)       references public.categories (workspace_id, id) on delete set null (category_id),
  foreign key (workspace_id, payment_method_id) references public.payment_methods (workspace_id, id) on delete set null (payment_method_id)
);
create trigger recurring_expenses_updated_at before update on public.recurring_expenses
  for each row execute function private.set_updated_at();
