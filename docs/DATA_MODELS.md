# Data Models

Database: PostgreSQL on Supabase. **The migrations in `supabase/migrations/`
are the source of truth**; this document explains the design. Change the
schema only through a new migration, and update this file in the same change.

| File | Contents |
|---|---|
| `0100_foundation` | schemas `private` and `admin`, shared triggers |
| `0200_identity_and_access` | profiles, platform admins, workspaces, permissions, employee types, memberships, invitations, access helpers |
| `0300_sources_raw_imports` | sources, sync runs, raw files and records, mapping templates, imports |
| `0400_ledger` | categories, vendors, payment methods, transactions, orders, shipments, checkouts, invoices, recurring expenses |
| `0500_rules_reconciliation_ai_audit` | categorization rules, reconciliation matches, AI suggestions, tenant audit log |
| `0600_metrics_dashboards_assistant` | metric definitions, dashboards, widgets, channels, check-ins |
| `0700_activity_and_admin` | platform activity log (partitioned), login tracking, admin views |
| `0800_reference_data` | permissions, built-in employee types, built-in metrics, new-workspace defaults |
| `0900_rls_policies` | row-level security for every table, storage bucket policies |

## 1. Conventions

- Every tenant table has `workspace_id uuid not null` and RLS. No exceptions:
  migration 0900 fails if any public table is missing RLS.
- **Tenant-safe foreign keys.** Parents expose `unique (workspace_id, id)` and
  children reference `(workspace_id, parent_id)`. A row can never point at
  another tenant's category, vendor, import or order, even through a bug in
  the API.
- Money is `*_minor bigint` (paise for INR) plus `currency char(3)`. Never floats.
- `id uuid default gen_random_uuid()`, `created_at`, `updated_at` (kept by
  trigger) on every mutable table. High-volume logs use `bigint identity`.
- Status and kind columns are `text` + `check`, not enums, so adding a value is
  a one-line migration.
- Raw data is immutable (`raw_files`, `raw_records` reject UPDATE). Canonical
  data is derived and can be rebuilt.
- Extensibility lives in data: employee types, permissions, source kinds,
  categories, mapping templates, metrics and widgets need no schema change.

## 2. Users and roles

There are two kinds of user, and one person can never be both (a trigger
enforces it in both directions).

```
                    auth.users  (Supabase Auth)
                         |
                      profiles
              ___________|____________
             |                        |
      platform_admins            memberships ---- workspaces
      (developer/admin)          role: founder | employee
                                          |
                                   employee_types (ops, accounts, other, + custom)
                                          |
                                 employee_type_permissions ---- permissions
```

| Role | Where | Sees |
|---|---|---|
| **Admin** (developer) | `platform_admins` | Logins, sign-ups, API activity, failures, sync and import health, user and workspace lists, row counts. **No tenant financial data**: has no membership, so RLS returns nothing; reads only the `admin.*` views. |
| **Founder** | `memberships.role = 'founder'` | Everything in their workspace, including permissions added in future. A workspace always keeps at least one founder; only a founder can grant founder. |
| **Employee: ops** | `employee_type = ops` | Orders, checkouts, shipments, sources, dashboards, assistant. No ledger, bank, invoices, P&L or ads. |
| **Employee: accounts** | `employee_type = accounts` | Ledger, invoices, reconciliation, imports, AI review, audit log, CA export, orders and shipments (read). No ads/strategy, no member or source management. |
| **Employee: other** | `employee_type = other` | Dashboards (read only). |

### 2.1 Permissions

Founders hold all permissions. Employees hold the permissions of their
employee type. RLS policies check permissions, never role names, so a new
employee type is just rows:

```sql
insert into employee_types (workspace_id, code, name) values (null, 'marketing', 'Marketing');  -- global
insert into employee_type_permissions values ((select id from employee_types where code = 'marketing'), 'marketing.read'), ...;
```

A workspace can also create its own types (`workspace_id` set) with
`members.manage`.

| Permission | Covers |
|---|---|
| `workspace.manage` | workspace settings, plan, status |
| `members.manage` | memberships, invitations, custom employee types |
| `finance.read` / `.write` | transactions, categories, vendors, payment methods, rules, recurring expenses, reconciliation |
| `invoices.read` / `.write` | invoices |
| `sales.read` / `.write` | orders, checkouts |
| `logistics.read` / `.write` | shipments |
| `marketing.read` | ads metrics (ROAS, CAC) |
| `imports.read` / `.write` | raw files, raw records, imports, mapping templates, storage bucket |
| `sources.read` / `sources.manage` | sources, sync runs |
| `dashboards.read` / `.write` | dashboards, widgets |
| `ai.review` | AI suggestions |
| `audit.read` | tenant audit log |
| `exports.create` | CA export pack |
| `assistant.use` | channels, check-ins |

`public.my_permissions(workspace_id)` returns the caller's permissions so the
UI can show or hide screens. Each metric has a `required_permission`; the
metrics API must check it before running the metric.

### 2.2 How RLS is evaluated

```sql
-- every tenant table, generated by private.apply_tenant_rls()
using (workspace_id in (select private.permitted_workspaces('finance.read')))
```

`permitted_workspaces()` is evaluated once per statement (not per row), so
policies stay cheap as tables grow. It returns nothing for suspended or
deleted workspaces. The backend's service role bypasses RLS and is used only
by workers (sync, import commit, AI suggestions). Ideally, user-facing API
requests run as the user, with the Supabase JWT, so RLS applies to them too.

## 3. Admin (developer) visibility

The admin console reads only these, all in schema `admin`, which PostgREST
doesn't expose:

| View | Columns |
|---|---|
| `admin.workspaces` | name, slug, plan, status, member counts, source count, transaction row count, failed syncs (7d), last activity |
| `admin.users` | email, name, created, last seen, is admin, active workspaces, logins (30d), failed logins (7d) |
| `admin.memberships` | who belongs to which workspace, role, employee type |
| `admin.sync_health` | source kind, status, duration, `error_code` |
| `admin.import_health` | status, mime type, size, row counts, `error_code` |
| `admin.daily_active_users` | DAU, logins, failed logins, failures per day |

They never contain amounts, counterparties, descriptions, file names, storage
paths, payloads, connector config, credentials or free-text error messages
(a test enforces this). Free-text `error` columns stay tenant-only because
they can quote tenant data, and the admin sees `error_code` instead.

### 3.1 Activity log

`activity_events` records platform activity: `auth.signup`, `auth.login`
(written by a trigger on `auth.users`), `auth.login_failed`, `api.request`,
`import.*`, `sync.*` and `client.page_view` (written by the API). Rules:

- No financial data. Routes are stored as templates
  (`/v1/workspaces/{workspaceId}/transactions`) without query strings;
  `metadata` holds ids, counts and codes only (max 4 KB).
- Partitioned by month. `private.ensure_activity_partitions()` creates
  partitions ahead, and `private.drop_activity_partitions_before()` applies
  retention. With `pg_cron` enabled, both run monthly with 13-month retention.
- Readers: platform admins (everything); each user (their own `auth.*` events).

`audit_log` is different: it is the **tenant's** record of edits to ledger
data, with before and after values. Founders and accounts read it. The admin
never does.

## 4. Layers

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

### 4.1 Sources and raw layer

- `sources.kind` is free text (`shopify`, `razorpay`, `bank_csv`, ...), so a
  new connector needs no migration. `credentials_ref` points into the secret
  store and is never the secret.
- `raw_records` keeps every version of a source object:
  `unique (workspace_id, source_id, external_id, payload_hash)`.
- `raw_files` bytes live in the private Storage bucket `raw-files` under
  `<workspace_id>/...`. Storage policies use the same `imports.*` permissions
  and are insert-only.

### 4.2 Imports

`imports.status`: `uploaded → parsed → mapping_proposed → mapping_confirmed →
committed`, or `failed` / `rolled_back`. The confirmed mapping is copied into
`imports.mapping`, so the import can be replayed even if its template changes
later. Rollback deletes the transactions where `import_id = <id>`.

Mapping template definition (jsonb):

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

### 4.3 Canonical ledger

- `transactions`: amount, direction, category (+ `category_status`), vendor,
  payment method, source, import, raw record, `created_via`
  (import/connector/manual/assistant), `dedupe_key` (unique per workspace),
  `attributes` (unmapped workbook columns), `reconciliation_status`.
  Partial indexes serve the review queues (uncategorized, unmatched).
- `categories.system_key` is a stable key for standard categories
  (`ads_meta`, `salaries`, ...). Metrics use it, so a founder can rename a
  category without breaking a metric.
- `orders` carry `customer_key` (a hash, never raw PII), `is_first_order`
  and `attributed_channel` for CAC and ROAS.
- `shipments.cod_remitted_at` drives `cod_pending`.
- `payment_methods.masked_ref` stores at most the last 4 digits.

### 4.4 Audit

Triggers on transactions, categories, vendors, payment methods, invoices,
recurring expenses, rules, reconciliation matches, memberships, sources and
mapping templates write `audit_log` rows with before and after values. An
insert is logged only when a user or the assistant makes it; bulk imports and
syncs are traced through `import_id` and `sync_runs` instead. The API sets
`app.actor_kind = 'assistant'` for assistant actions.

## 5. Metrics and dashboards

- `metric_definitions`: `workspace_id null` = built-in. Unique per
  `(key, workspace_id, version)`. Never edit a definition: insert a new
  version. Users have **no write access**, because `sql_template` is
  executed by the API. Workspace overrides are created by the backend.
- `dashboards` (one `is_default` per workspace) and `widgets` are
  configuration only. A new workspace gets the standard categories and an
  "MIS overview" dashboard from `private.seed_workspace_defaults()`. Its
  creator becomes the founder, both done by trigger.

## 6. Scaling notes

- Every hot query path is indexed with `workspace_id` first.
- `activity_events` is partitioned by month. Partition `transactions` (hash on
  `workspace_id`) and `audit_log` (range on `at`) the same way if they pass
  roughly 50M rows.
- RLS helpers are `stable security definer` set-returning functions, so they
  are evaluated once per query.
- Text + check statuses, jsonb config and data-driven roles and permissions
  let new features ship as migrations that add rows, not rewrite tables.

## 7. Standard category seed (editable per workspace)

| Kind | Categories (`system_key`) |
|---|---|
| revenue | Product sales (`product_sales`), Shipping charged, Other income |
| cogs | Product purchase, Packaging, Inbound freight |
| opex | Outbound shipping, RTO charges, Ads (Meta) (`ads_meta`), Ads (Google) (`ads_google`), Payment gateway fees, Software and subscriptions (`software`), Food and meals (`food`), Travel, Salaries and contractors (`salaries`), Rent and utilities (`rent`), Professional fees, Miscellaneous (`misc`) |
| tax | GST paid, Income tax |
| transfer | Owner funding, Inter-account transfer, Refunds |

When a workbook is imported, its own heads are created as categories (with
`mis_label`) and mapped to the nearest seed category through `category_map`.

## 8. Metrics dictionary (to confirm with the founder)

Built-in definitions are inserted by migration 0800, along with the permission
each one requires.

| Key | Permission | Definition |
|---|---|---|
| `revenue` | finance.read | Sum of `in` transactions in revenue categories, by transaction date |
| `expenses_total` | finance.read | Sum of `out` transactions in cogs and opex categories, excluding taxes and transfers |
| `net_cash_flow` | finance.read | All `in` minus all `out` excluding transfers, by transaction date |
| `net_profit` | finance.read | `revenue` minus `expenses_total` (cash basis in V1) |
| `monthly_burn` | finance.read | `expenses_total` plus tax outflows, per calendar month |
| `shipping_cost_per_order` | logistics.read | (freight + RTO charges) / shipments dispatched in the period |
| `rto_rate` | logistics.read | RTO shipments / shipments dispatched in the period |
| `cod_pending` | logistics.read | COD delivered but not yet remitted |
| `roas` | marketing.read | Revenue of ad-attributed orders / ad spend (Meta + Google) |
| `cac_blended` | marketing.read | Total ad spend / new customers |
| `abandoned_checkout_value` | sales.read | Sum of cart value where checkout status = abandoned |
| `recovery_rate` | sales.read | Recovered / (abandoned + recovered) checkouts |
| `unreconciled_count` | finance.read | Transactions with `reconciliation_status = 'unmatched'` |
| `uncategorized_count` | finance.read | Transactions with `category_status` uncategorized or suggested |
| `overspend_vs_prev` | finance.read | Category spend minus same category previous period |

## 9. Environments and test data

| | Local / staging | Production |
|---|---|---|
| Schema | `supabase db reset` (migrations) | `supabase db push` (migrations only) |
| Reference data | permissions, employee types, metrics (migration 0800) | same |
| Tenant data | `supabase/seed.sql` (demo tenants, users, 6 months of data) | real sign-ups only |

`supabase/seed.sql` is deterministic (`setseed`), so metric golden tests can
assert exact numbers. It creates:

| Login (password `Test@12345`, local only) | Role |
|---|---|
| `admin@founderos.test` | platform admin |
| `founder@acme.test` | founder, Acme Naturals (6 months: ~2.8k orders, ~2.5k shipments, ~1.2k ledger rows, invoices, reconciliation, AI suggestions, imports, sync history) |
| `ops@acme.test` | employee / ops |
| `accounts@acme.test` | employee / accounts |
| `intern@acme.test` | employee / other |
| `founder@zenwear.test` | founder, ZenWear (second tenant for isolation tests) |

`supabase/tests/rls_checks.sql` proves the access rules against this seed:
tenant isolation, each role's reach, that the admin sees no tenant data,
role separation, last-founder protection, tenant-safe foreign keys, raw
immutability, that every metric template runs, and that deleting a workspace
cascades.
