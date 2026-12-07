# Data Models

Database: PostgreSQL (Supabase). Conventions:

- Every tenant table has `workspace_id uuid not null` and an RLS policy
  restricting rows to workspace members.
- Money is `amount_minor bigint` (paise for INR) plus `currency char(3)`.
  Never floats.
- Every table has `id uuid pk default gen_random_uuid()`, `created_at`,
  `updated_at`.
- Raw data is immutable. Canonical data is derived and can be rebuilt.
- Schema changes only through migrations in `supabase/migrations/`.

## 1. Layer overview

```
raw_files / raw_records   (immutable, as received)
        |
   imports + mappings     (how a workbook or payload maps to canonical)
        |
 canonical ledger         (transactions, orders, shipments, invoices, ...)
        |
   metrics dictionary     (SQL definitions)
        |
 dashboards / widgets     (configuration only)
```

## 2. Tenancy and access

```sql
create table workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  base_currency char(3) not null default 'INR',
  fiscal_year_start_month smallint not null default 4,
  timezone text not null default 'Asia/Kolkata',
  created_at timestamptz not null default now()
);

create type member_role as enum ('admin','accountant','ops','viewer');

create table memberships (
  workspace_id uuid not null references workspaces(id) on delete cascade,
  user_id uuid not null,              -- auth.users.id
  role member_role not null,
  primary key (workspace_id, user_id)
);
```

## 3. Raw layer and imports

```sql
create table raw_files (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  storage_path text not null,
  original_name text not null,
  mime_type text not null,
  sha256 text not null,
  size_bytes bigint not null,
  uploaded_by uuid,
  created_at timestamptz not null default now(),
  unique (workspace_id, sha256)
);

create table raw_records (            -- connector payloads, one per source object
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  source_id uuid not null references sources(id),
  external_id text not null,
  payload jsonb not null,
  fetched_at timestamptz not null default now(),
  unique (workspace_id, source_id, external_id)
);

create type import_status as enum
  ('uploaded','parsed','mapping_proposed','mapping_confirmed',
   'committed','failed','rolled_back');

create table imports (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  raw_file_id uuid not null references raw_files(id),
  status import_status not null default 'uploaded',
  mapping_template_id uuid references mapping_templates(id),
  stats jsonb,                        -- rows read, imported, skipped, errors
  error text,
  created_by uuid,
  created_at timestamptz not null default now(),
  committed_at timestamptz
);

create table import_sheets (
  id uuid primary key default gen_random_uuid(),
  import_id uuid not null references imports(id) on delete cascade,
  sheet_name text not null,
  layout text not null check (layout in ('long','wide','summary','ignore')),
  header_row int,
  data_range text,                    -- e.g. 'A5:H220'
  detected jsonb                      -- columns, samples, merged cells, totals rows
);

create table mapping_templates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  name text not null,
  version int not null default 1,
  definition jsonb not null,          -- see 3.1
  created_by uuid,
  created_at timestamptz not null default now()
);
```

### 3.1 Mapping template definition (jsonb)

```json
{
  "sheets": [
    {
      "match": { "name_regex": "(?i)^expenses?$" },
      "layout": "long",
      "header_row": 3,
      "columns": {
        "date":        { "source": "Date", "format": "DD/MM/YYYY" },
        "amount":      { "source": "Amount" },
        "direction":   { "rule": "negative_is_outflow" },
        "category":    { "source": "Head" },
        "vendor":      { "source": "Party" },
        "payment_method": { "source": "Mode" },
        "notes":       { "source": "Remarks" }
      },
      "extra_columns": "keep_as_attributes",
      "skip_rows_matching": ["(?i)^total"]
    },
    {
      "match": { "name_regex": "(?i)^mis$" },
      "layout": "wide",
      "header_row": 2,
      "period_columns": { "from": "B", "format": "MMM-YY" },
      "line_item_column": "A",
      "hierarchy": "indent"
    }
  ],
  "category_map": { "Packing": "packaging", "Cab": "travel" }
}
```

## 4. Sources and connectors

```sql
create table sources (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  kind text not null,                 -- shopify, razorpay, shadowfax, delhivery,
                                      -- velocity, meta_ads, google_ads, bank_csv, workbook
  display_name text not null,
  status text not null default 'active',
  credentials_ref text,               -- pointer to encrypted secret, never the secret
  config jsonb not null default '{}',
  last_synced_at timestamptz,
  owner_name text
);

create table sync_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  source_id uuid not null references sources(id),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null,               -- running, success, partial, failed
  stats jsonb,
  error text
);
```

## 5. Canonical ledger

```sql
create table categories (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  parent_id uuid references categories(id),
  name text not null,
  kind text not null check (kind in ('revenue','cogs','opex','tax','transfer','other')),
  mis_label text,                     -- label as it appears in the founder's MIS
  sort_order int not null default 0,
  is_active boolean not null default true,
  unique (workspace_id, parent_id, name)
);

create table vendors (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  name text not null,
  gstin text,
  aliases text[] not null default '{}',
  default_category_id uuid references categories(id),
  unique (workspace_id, name)
);

create table payment_methods (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  kind text not null,                 -- bank, card, upi, wallet, cash, gateway
  name text not null
);

create table transactions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  occurred_on date not null,
  amount_minor bigint not null check (amount_minor >= 0),
  currency char(3) not null default 'INR',
  direction text not null check (direction in ('in','out')),
  category_id uuid references categories(id),
  category_status text not null default 'uncategorized'
    check (category_status in ('uncategorized','suggested','rule','confirmed')),
  vendor_id uuid references vendors(id),
  payment_method_id uuid references payment_methods(id),
  description text,
  source_id uuid references sources(id),
  import_id uuid references imports(id),
  raw_record_id uuid references raw_records(id),
  external_ref text,                  -- UTR, order id, invoice no
  dedupe_key text not null,           -- hash of stable fields; unique per workspace
  attributes jsonb not null default '{}',  -- unmapped workbook columns
  reconciliation_status text not null default 'unmatched'
    check (reconciliation_status in ('unmatched','matched','ignored')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, dedupe_key)
);
create index on transactions (workspace_id, occurred_on);
create index on transactions (workspace_id, category_id, occurred_on);

create table orders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  source_id uuid references sources(id),
  external_id text not null,
  placed_at timestamptz not null,
  gross_minor bigint not null,
  discount_minor bigint not null default 0,
  tax_minor bigint not null default 0,
  shipping_charged_minor bigint not null default 0,
  payment_mode text,                  -- prepaid, cod
  status text not null,
  unique (workspace_id, source_id, external_id)
);

create table shipments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  order_id uuid references orders(id),
  courier text not null,              -- shadowfax, delhivery, velocity
  awb text not null,
  shipped_at timestamptz,
  delivered_at timestamptz,
  status text not null,               -- in_transit, delivered, rto, lost
  freight_minor bigint,
  cod_amount_minor bigint,
  rto_charge_minor bigint,
  unique (workspace_id, courier, awb)
);

create table checkouts (              -- Razorpay Magic Checkout abandoned carts
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  external_id text not null,
  created_at_source timestamptz not null,
  cart_value_minor bigint not null,
  status text not null,               -- abandoned, recovered, converted
  unique (workspace_id, external_id)
);

create table invoices (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  kind text not null check (kind in ('sales','purchase')),
  invoice_no text not null,
  issued_on date not null,
  party_name text,
  party_gstin text,
  taxable_minor bigint not null,
  gst_minor bigint not null,
  total_minor bigint not null,
  file_id uuid references raw_files(id),
  unique (workspace_id, kind, invoice_no, party_gstin)
);

create table recurring_expenses (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  vendor_id uuid references vendors(id),
  name text not null,                 -- e.g. Shopify subscription
  amount_minor bigint,
  cadence text not null,              -- monthly, yearly
  next_due_on date
);
```

## 6. Rules, reconciliation, audit

```sql
create table categorization_rules (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  priority int not null default 100,
  condition jsonb not null,           -- {"vendor_contains":"zomato"}
  category_id uuid not null references categories(id),
  created_from_transaction_id uuid references transactions(id)
);

create table reconciliation_matches (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  bank_transaction_id uuid not null references transactions(id),
  matched_kind text not null,         -- order_payout, courier_remittance, invoice
  matched_id uuid not null,
  confidence numeric(4,3),
  status text not null default 'suggested'
    check (status in ('suggested','confirmed','rejected')),
  decided_by uuid,
  decided_at timestamptz
);

create table ai_suggestions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  subject_type text not null,         -- transaction, mapping, invoice
  subject_id uuid not null,
  suggestion jsonb not null,
  model text not null,
  prompt_version text not null,
  confidence numeric(4,3),
  status text not null default 'pending'
    check (status in ('pending','accepted','rejected')),
  created_at timestamptz not null default now()
);

create table audit_log (
  id bigserial primary key,
  workspace_id uuid not null,
  actor_id uuid,                      -- null for system or AI
  actor_kind text not null,           -- user, system, assistant
  action text not null,
  entity_type text not null,
  entity_id uuid,
  before jsonb,
  after jsonb,
  at timestamptz not null default now()
);
```

## 7. Metrics and dashboards (configuration, not code)

```sql
create table metric_definitions (
  key text not null,                  -- e.g. net_cash_flow
  workspace_id uuid,                  -- null = built-in default
  name text not null,
  description text not null,
  sql_template text not null,         -- parameterized, reads canonical tables only
  unit text not null,                 -- money, percent, count, ratio
  dimensions text[] not null default '{}',   -- category, vendor, courier, day, month
  version int not null default 1,
  primary key (key, coalesce(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid), version)
);

create table dashboards (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  name text not null,
  is_default boolean not null default false,
  layout jsonb not null default '[]'
);

create table widgets (
  id uuid primary key default gen_random_uuid(),
  dashboard_id uuid not null references dashboards(id) on delete cascade,
  type text not null,                 -- kpi, line, bar, stacked_bar, table, pie, waterfall
  metric_key text not null,
  dimension text,
  filters jsonb not null default '{}',
  options jsonb not null default '{}',
  position jsonb not null             -- {"x":0,"y":0,"w":4,"h":3}
);
```

Widget JSON example:

```json
{
  "type": "bar",
  "metric_key": "expenses_total",
  "dimension": "category",
  "filters": { "date_range": "this_month", "direction": "out" },
  "options": { "top_n": 8, "compare_to": "previous_period" }
}
```

## 8. Assistant and notifications (V1.5)

```sql
create table channels (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  kind text not null,                 -- slack, whatsapp, telegram
  external_user_id text not null,
  config jsonb not null default '{}'
);

create table checkins (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  channel_id uuid not null references channels(id),
  scheduled_for timestamptz not null,
  kind text not null,                 -- daily_expense, inventory_alert, overspend
  payload jsonb not null,
  status text not null default 'scheduled',  -- scheduled, sent, answered, expired
  response jsonb
);
```

## 9. Standard category seed (editable per workspace)

| Kind | Categories |
|---|---|
| revenue | Product sales, Shipping charged, Other income |
| cogs | Product purchase, Packaging, Inbound freight |
| opex | Outbound shipping, RTO charges, Ads (Meta), Ads (Google), Payment gateway fees, Software and subscriptions, Food and meals, Travel, Salaries and contractors, Rent and utilities, Professional fees, Miscellaneous |
| tax | GST paid, Income tax |
| transfer | Owner funding, Inter-account transfer, Refunds |

When a workbook is imported, its own heads are created as categories (with
`mis_label`) and mapped to the nearest seed category through `category_map`.

## 10. Metrics dictionary (to confirm with the founder)

| Key | Definition |
|---|---|
| `revenue` | Sum of `in` transactions in revenue categories, excluding taxes collected, by transaction date |
| `expenses_total` | Sum of `out` transactions in cogs and opex categories, excluding taxes and transfers |
| `net_cash_flow` | All `in` minus all `out` excluding transfers, by transaction date |
| `net_profit` | `revenue` minus `expenses_total` (cash basis in V1) |
| `monthly_burn` | `expenses_total` plus tax outflows, per calendar month |
| `shipping_cost_per_order` | (freight + RTO charges) / orders shipped in the period |
| `rto_rate` | RTO shipments / shipments dispatched in the period |
| `cod_pending` | COD delivered but not yet remitted |
| `roas` | Revenue attributed to ads orders / ad spend (Meta + Google) |
| `cac_blended` | Total ad spend / new customers |
| `abandoned_checkout_value` | Sum of cart value where checkout status = abandoned |
| `recovery_rate` | Recovered checkouts / abandoned checkouts |
| `unreconciled_count` | Transactions with `reconciliation_status = 'unmatched'` |
| `uncategorized_count` | Transactions with `category_status = 'uncategorized'` |
| `overspend_vs_prev` | Category spend minus same category previous period, flagged above a threshold |
