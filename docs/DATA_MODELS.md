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
| `1000_metric_rpc` | `run_metric` / `run_metric_monthly` and the `expenses_by_category` metric |
| `20261222000100_mis_accounting` | MIS account structure, expense channel / event / To pay fields, stock left and stock purchases, `private.mis` and its metrics (section 7.2) |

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
  store and is never the secret: `vault:<uuid>` for a source connected in the
  app (Supabase Vault), otherwise the name of an environment variable.
- `raw_records` keeps every version of a source object:
  `unique (workspace_id, source_id, external_id, payload_hash)`.
- `raw_files` bytes live in the private Storage bucket `raw-files` under
  `<workspace_id>/...`. Storage policies use the same `imports.*` permissions
  and are insert-only.

### 4.1.1 Connector ingestion (migrations 0500–0700)

The sync worker (`api/app/sync/run.py`) writes only through three functions,
callable by `service_role` alone:

| Function | Does |
|---|---|
| `connector_start_run(source)` | Opens a `sync_runs` row; refuses paused or disconnected sources |
| `connector_ingest(run, batch)` | Writes one batch `{raw, orders, shipments, transactions}`; returns counts |
| `connector_finish_run(run, status, code, error)` | Closes the run. Only `success` moves `sources.last_synced_at`; `partial`/`failed` set the source to `error` |

Ingest rules, all idempotent (re-sending a batch changes nothing):

- raw payloads: insert once per `payload_hash`, never updated.
- orders: upsert on `(workspace_id, source_id, external_id)` (the store's order
  name, e.g. `#1001`). A courier's `rto` is never undone by the store's
  placed/fulfilled/delivered.
- shipments: upsert on `(workspace_id, courier, awb)`. Fields a feed leaves out
  keep their value, so tracking, freight and COD can come from different feeds.
  Velocity ships through other carriers, so before an insert the trigger
  `shipments_join_aggregator` gives a parcel the courier name its AWB is already
  saved under when either side is `velocity`; the parcel is never counted twice.
  A final status never goes back to in transit, `rto` is final, and an `rto`
  shipment marks its order `rto`. The order is found by its name with or without `#`.
- transactions: upsert on `dedupe_key`; `category_key` (a `system_key`) sets the
  category with status `rule`. A person's category choice is kept, and only
  connector/import rows have their amount restated. Keys in
  `deleted_transaction_keys` are skipped.

`sources.config` holds each connector's settings (shop domain, ad account,
channel rules, courier aliases, API version); `credentials_ref` names the
environment variable that holds the secret, or the Vault secret. See `api/app/connectors/*.py`.

### 4.1.1a One-click connections (migrations 0800–1000)

- `private.oauth_states (state, workspace_id, user_id, provider, shop, expires_at)`:
  one-time OAuth states, 15 minutes, deleted when used.
- `shopify_connect_start(workspace, shop)` and `shopify_connect_finish(state, shop, credentials)`
  run as the signed-in founder (`sources.manage`). Finish stores the token JSON
  (`access_token`, `expires_at`, `refresh_token`, `refresh_token_expires_at`, `scope`)
  as the Vault secret `source:<source id>` and sets `status = 'active'`,
  `credentials_ref = 'vault:<secret id>'`, `config.shop`, `config.connected_via = 'oauth'`,
  `config.scopes`, `config.connected_at`; it clears `reauth_required` and `uninstalled_at`.
- `source_disconnect(source)` (`sources.manage`): deletes the secret, `status = 'disconnected'`.
- Service role only: `connector_credentials(source)` (read), `connector_save_credentials(source, secret)`
  (rotated tokens), `connector_needs_reauth(source)` (`status = 'error'`, `config.reauth_required`).
  Signed-in users can never read a secret.
- `shopify_webhook(topic, shop, body, hmac)` checks the HMAC with the Vault secret
  `shopify_client_secret`. `app/uninstalled` deletes the tokens and disconnects;
  `customers/redact` clears that customer's `customer_key` and raw order payloads;
  `shop/redact` clears all customer keys and raw records of the store;
  `customers/data_request` needs nothing (no names, emails or phones are stored).
- `connector_start_run` refuses a second run while one is running (`55006`) and
  marks a run stuck for 2 hours as failed (`abandoned`).
- `courier_connect_key(workspace, courier, key)` (20261225000100): Velocity and
  Shadowfax, run as the founder after the web server has checked the key. Same Vault storage;
  sets `config.connected_via = 'api_key'`, `key_hint` (last 4 characters) and `sync_requested_at`. The same courier again replaces the key.
- `courier_remittance_import(workspace, courier, rows, file_name, apply)` marks COD parcels as paid from a
  courier's remittance report, for people with `logistics.write`. `apply = false` only previews. It sets
  `cod_remitted_at`, fills a missing `cod_amount_minor`, keeps the rows in `raw_records` and the old values
  in `audit_log`.
- Estimates (20261225000300): `shipments.freight_estimate_minor` is a courier's quoted price, used while
  `freight_minor` is null; `private.cod_paid_on(...)` gives the day a COD payout counts as received, and
  `cod_due_on` holds the next day to ask after a "Not yet". `cod_payout_checks` lists payouts to confirm,
  `cod_payout_answer` saves the answer, `courier_set_estimates` the pickup pincode and weight. The worker
  reads `connector_estimates_due` and writes `connector_save_estimates` (service role).
- `courier_month_spend` (20261225000400): real courier spend per finished month, typed by the founder through
  `courier_set_month_spend`. `private.courier_spend_adjust(...)` adds it to shipping figures and takes off the
  estimates it replaces; it belongs to the month, not to parcels.
- Category `mm_courier_wallet` (Money movement): courier wallet recharges, outside the MIS.

### 4.1.1b Scheduled syncs (migrations 1100–1200)

- `private.sync_interval(kind, config)`: minutes between syncs per kind
  (Shopify 60, couriers 180, Razorpay and ads 360), or `config.sync_every_minutes`
  (15 to 10080). Null for import-only kinds.
- `connector_due_sources(limit)` (service role only): sources that are active or
  in error, have credentials, are not waiting for a reconnect, have no run going
  (younger than 2 hours), and whose latest run started one interval ago, never
  ran, or started before `config.sync_requested_at`. Requested sources come
  first, then the longest waiting. Due-ness counts from the latest run start,
  not `last_synced_at`, so a failing source backs off like a healthy one.
- `source_request_sync(source)` (`sources.manage`): sets
  `config.sync_requested_at`. A request is pending while it is later than the
  latest run start, so nothing clears it.
- When a sync the founder asked for cannot start (for example, no stored
  credentials), the worker records a failed run with that code, so the page
  shows why.

### 4.1.2 Ledger edits by the founder (migrations 0200–0300)

- RLS `finance.write` covers insert, update and delete of `transactions`.
- `transactions_edit_guard`: origin, `dedupe_key`, workspace and `created_by`
  never change. A signed-in person cannot change amount, date, direction or
  currency of an `import`/`connector` row (a sync job, with no user, can).
  Every edit sets `updated_by`; the audit trigger logs before and after.
- `deleted_transaction_keys (workspace_id, dedupe_key, deleted_by, deleted_at)`:
  filled by trigger when a person deletes a line, so a later sync does not
  bring it back. Readable with `finance.read`.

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
- `order_lines` (migration 20261224000100): the products on each order, one row
  per Shopify line item as ordered (`quantity` includes units refunded later,
  the same basis as `orders.cogs_minor`). Per line: `gross_minor` (unit price ×
  quantity, plus the line's GST when prices exclude tax), `discount_minor` (every
  discount allocated to the line: line, code and order-level), `tax_minor`,
  `net_minor` = gross − discount − tax, and `unit_cost_minor` (Shopify cost per
  item, kept as first read like `orders.cogs_minor`; `app.recompute_cogs = 'on'`
  lets an admin fix rewrite it). `product_key` is the Shopify Product id, or
  `custom:<title>` for a custom item. Read with `sales.read`; only the worker
  writes, through `public.connector_ingest_lines(run, orders)` after
  `connector_ingest` has saved the run's orders. It replaces the lines of the
  orders it is given and touches no other order, so an older worker, a CSV
  import or a payload without line details never removes lines. An order with
  more line items than one query reads gets no lines, never a partial set.
  Orders synced before this migration have no lines until they are synced again.
- `order_extras` (one row per order: `discount_codes text[]`, `ad_source`,
  `ad_medium`, `ad_campaign`), `order_taxes` (GST per order by `tax_type`
  CGST/SGST/IGST/UTGST/CESS/OTHER and `rate`, `amount_minor`; their sum is
  `orders.tax_minor`) and `order_refunds` (`refund_key`, `refunded_at`,
  `amount_minor`, which can include shipping and GST, `quantity`) come from a
  second optional Shopify query per batch of orders (read_orders). The ad source is
  the checkout's `utm_source/utm_medium/utm_campaign` attributes, else Razorpay's
  `rzp_3p_utm`; no other checkout attribute is stored (Magic Checkout also writes the
  buyer's IP, device and consent flags there). Read with `sales.read`; only the worker
  writes, through `public.connector_ingest_extras(run, orders)`, which, like the lines,
  replaces the taxes and refunds of the orders it is given and touches no other.
  `order_extras.ship_country`, `ship_state` (Shopify province code) and `ship_pincode`
  (20261224000400) come from a third optional query: only these three address fields,
  never name, street, phone or email. A payload without a `region` key keeps the stored
  region. A GraphQL `ACCESS_DENIED` (a field the app may not read) is `access_denied`,
  not a revoked login, and an optional query skips it.
- `order_extras.order_source` (20261224000600): Shopify's `sourceName` of the order
  (`web`, a checkout app's id, `shopify_draft_order`, `quick_sale`, `pos`). A payload
  without the key keeps the stored value.
- `store_sessions` (20261224000600): one row per Shopify source and day (the store's own
  day, IST): `sessions`, `cart_sessions`, `checkout_sessions`, `completed_sessions`, as
  Shopify analytics reports them (ShopifyQL `FROM sessions`, needs `read_reports`). Counts
  only. Written only by the worker through `public.connector_ingest_sessions(run, days)`,
  which upserts (Shopify revises recent days). The query is optional: refused or not
  parsed, the orders still sync and the run notes `sessions_unavailable`.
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

### 5.1 Running metrics

The web app gets every total from `public.run_metric(workspace, key, from, to)`
(returns the definition's rows as jsonb) or `public.run_metric_monthly(...)`.
Both are `security invoker`, so RLS applies, and both refuse (rather than
return zero) when the caller lacks the metric's `required_permission`.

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
| revenue | Product sales (`product_sales`), Shipping charged (`shipping_charged`), Other income (`other_income`) |
| cogs | Product purchase (`product_purchase`), Packaging (`packaging`), Inbound freight (`inbound_freight`) |
| opex | Outbound shipping (`outbound_shipping`), RTO charges (`rto_charges`), Ads (Meta) (`ads_meta`), Ads (Google) (`ads_google`), Marketing (other) (`marketing_other`), Payment gateway fees (`payment_gateway_fees`), Commissions (`commissions`), Software and subscriptions (`software`), Other variable costs (`other_variable`), Food and meals (`food`), Travel (`travel`), Salaries and contractors (`salaries`), Rent and utilities (`rent`), Professional fees (`professional_fees`), Miscellaneous (`misc`) |
| tax | GST paid (`gst_paid`), Income tax (`income_tax`) |
| transfer | Owner funding (`owner_funding`), Inter-account transfer (`inter_account`), Refunds (`refunds`) |

Sub-categories the founder adds (e.g. "Influencer payouts" under Marketing
(other), "Distributor commission" under Commissions) roll up to their root's
`system_key`, which is what the P&L reads.

### 7.1 P&L lines and where each comes from

`private.pnl(workspace, from, to, channel)` (metric `pnl`) needs
`finance.read`, `sales.read` and `logistics.read`. Orders count by the date
they were placed (IST); ledger lines by their date.

| Line | Source |
|---|---|
| GMV | `orders.gross_minor`: incl. GST, before discounts, without shipping charged (Shopify; channel from `orders.sales_channel`: shopify, offline, amazon, b2b) |
| Discounts | `orders.discount_minor` |
| Returns (RTO) | gross − discount of orders with status `rto` or `returned` |
| Cancellations | gross − discount of `cancelled` orders |
| GST collected | `orders.tax_minor` of kept orders |
| **Net revenue** | GMV − discounts − returns − cancellations − GST |
| COGS | `orders.cogs_minor` of kept orders (Shopify unit cost × quantity) |
| **Gross profit** | Net revenue − COGS |
| Outward shipping | `shipments.freight_minor + rto_charge_minor` (Velocity / courier reports) |
| Travel, food and other | ledger roots `travel`, `food`, `misc` (in-app form) |
| **CM1** | Gross profit − outward shipping − travel/food/other |
| Marketing | roots `ads_meta`, `ads_google` (connectors), `marketing_other` (in-app form) |
| Commissions | root `commissions` (in-app form, with sub-category) |
| Payment gateway | root `payment_gateway_fees` (Razorpay) |
| Other variable cost | root `other_variable` (in-app form, with sub-category) |
| Software | root `software` |
| **EBITDA** | CM1 − marketing − commissions − payment gateway − other variable − software |

Salaries, rent and professional fees are not in this EBITDA (they are not in
the founder's line list). A channel P&L stops at CM1, without the ledger lines.
Also returned: `orders`, `aov`, `cm1_per_order`, `gross_margin`, `cm1_margin`,
`ebitda_margin`.

When a workbook is imported, its own heads are created as categories (with
`mis_label`) and mapped to the nearest seed category through `category_map`.

### 7.2 The MIS account structure (migration 20261222000100)

Costs are filed group → option → the founder's own sub-categories. Groups and
options are fixed categories with system keys; founders add sub-categories
only, and totals add up by option, never by sub-category.

| Group (`system_key`) | Options | MIS line |
|---|---|---|
| Fulfilment & Selling Expenses (`g_selling`) | Shipping, Payment & platform fees, Packaging | above CM1 |
| Marketing & Customer Acquisition (`g_marketing`) | Ads & content, Partner commission, Offline events | above CM2 |
| Operating Expenses (`g_opex`) | Team, Software & tools, Compliance & professional, Office & admin | above EBITDA |
| Stock purchase (`g_stock`) | Stock purchase | not in the MIS (COGS comes from Shopify cost per item) |
| Assets (`g_assets`) | Assets | not in the MIS |
| Money movement (`g_money`) | GST paid, Owner drawings, Loan repayment, Income tax, Capital put in (money in) | not in the MIS |

`private.mis_line(key)` maps each option, and each older standard category, to
its line: e.g. `outbound_shipping` and `rto_charges` → Shipping, `salaries` →
Team, `product_purchase` → Stock purchase. Older categories with no clear home
(travel, food, misc, other variable and their subs) count under
`opx_to_confirm` ("Older categories (to confirm)") until the founder moves them.
The migration proposed a home for each such hand-added line in
`transactions.suggested_category_id` (no foreign key, on purpose: a second key
to categories makes the API's `categories(...)` embed ambiguous). Nothing moves
until the founder confirms in the Edit form.

`private.mis(workspace, from, to, channel)`:

- Net Revenue = Gross Sales − Discounts − Cancellations − Returns & RTO − GST collected (same as `pnl`)
- COGS from Shopify cost per item; `cogs_missing` counts kept orders without it
- Shipping = shipment freight + RTO charges + ledger Shipping lines, except
  courier-connector invoice lines (the same charges as the shipments)
- CM1 = Gross Profit − Fulfilment & Selling; CM2 = CM1 − Marketing; EBITDA = CM2 − Operating Expenses
- With a channel: orders of that channel and ledger lines tagged with it;
  Operating Expenses are not split, so the view stops at CM2
- Key numbers: orders, AOV, RTO, cancellation, discount %, repeat rate,
  online CAC, offline cost per order, ROAS, break-even revenue; null when the
  denominator is zero (shown as "Not available")

New `transactions` columns: `channel` (shopify = Online, offline, b2b, amazon,
common), `event_name`, `payment_status` (paid / to_pay) with `paid_on`, and
`suggested_category_id`. A To pay bill counts in the MIS on its date and in cash
on the day it is paid.

Stock purchases are supplier invoices. `stock_purchases` holds the supplier,
invoice no, date, `invoice_total_minor` (GST included), `gst_minor` and
`gst_claimed`. `record_stock_purchase(ws, date, supplier, invoice_no, total, gst,
claimed, vendor, method, status, notes, dedupe)` (needs finance.write) saves a
Stock purchase line of total − GST when the credit is claimed (the whole total
otherwise), plus a GST paid line for the GST when claimed. Marking either line
paid (status, paid date, account) updates the other (`transactions_stock_purchase_paid`);
deleting either deletes the purchase and the other line. A stock purchase never
counts in the MIS: cost of goods is Shopify's cost per item on each order.

`orders.cogs_minor` is kept as first read: a trigger (`orders_keep_cogs`) stops
later syncs rewriting it after a Shopify cost change. An admin fix sets
`app.recompute_cogs = 'on'` in its transaction.

Sales channels (Shopify connector default rules, first match wins): tag
"offline sales" or source `quick_sale` → offline; tag b2b → b2b; tag
amazon → amazon; anything else → shopify (Online). They apply to orders
synced after the migration; orders already synced keep their channel.
`private.default_sales_channel` mirrors the rules in SQL. The migration writes
nothing to existing ledger lines or orders: they take the new columns'
defaults (paid, common), and `suggested_category_id` stays empty for them.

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
| `expenses_by_category` | finance.read | `out` spend per category (incl. salaries and rent), excluding taxes and transfers |
| `pnl` | finance + sales + logistics | The P&L above, one row per line (section 7.1). Kept for older app versions; the MIS page reads `mis` |
| `pnl_monthly` (v2) | finance + sales + logistics | The P&L per calendar month; the first and last month are clipped to the range |
| `net_revenue_by_channel` | sales.read | Net revenue (gross − discount − GST of kept orders) per month and sales channel |
| `marketing_by_platform` | marketing.read | Spend, attributed revenue, ROAS, new customers and CAC for Meta, Google, other |
| `courier_performance` | logistics.read | Per courier: shipments, RTO rate, cost per shipment, COD awaiting remittance |
| `cash_in_out` (v2) | finance.read | Cash in and out, excluding transfers and unpaid (To pay) bills, by the date paid |
| `cash_monthly` (v2) | finance.read | `cash_in_out` per month, clipped to the range |
| `net_cash_flow` (v2) | finance.read | As v1, but unpaid bills are left out and paid ones count on `paid_on` |
| `mis` | finance + sales + logistics | The MIS (section 7.2): one row per line with `n`, the records behind it |
| `mis_monthly` | finance + sales + logistics | `mis` per calendar month, clipped to the range |
| `mis_breakdown` | finance.read | Ledger costs per MIS line and category (sub-categories by name) |
| `mis_line_totals` | finance.read | `mis_breakdown` totalled per MIS line |
| `mis_events` | finance.read | Offline events spend per `event_name` |
| `money_out` | finance.read | Stock purchases, assets and money movements paid in the period |
| `stock_monthly` | finance.read | Paid Stock purchase lines per month (cash basis, like `money_out`), for the Accounting chart |
| `mis_products` | finance.read (+ sales.read) | Per product, kept orders in the period: units, net revenue, cost of goods (unit cost × quantity), gross profit and margin; cost, profit and margin are null when any unit has no Shopify cost |
| `mis_product_coverage` | finance.read (+ sales.read) | Kept orders, orders with product lines, MIS net revenue, the part split by product, `net_without_lines` (kept orders with no product details) and `order_level` (on orders with lines: order net less its products', e.g. GST or discounts on shipping; can be negative). net_revenue = net_by_product + net_without_lines + order_level |
| `mis_payment_modes` | finance.read + sales.read | Per payment mode (cod, prepaid, unknown): orders placed, kept, cancelled, RTO/returned, shipped, net revenue of kept orders, cancel rate (cancelled ÷ placed) and RTO rate (RTO and returned ÷ shipped), as in the MIS |
| `mis_couriers` | finance.read + sales.read + logistics.read | Per courier, shipments of the period's orders: delivered, RTO, in transit, RTO rate = RTO ÷ (delivered + RTO), freight with RTO charges |
| `mis_customers` | finance.read + sales.read | Kept orders by new (first order), returning or unknown customer: orders, customers, net revenue, AOV |
| `mis_shipping` | finance.read + sales.read + logistics.read | Shipping charged to customers on kept orders (not in net revenue) against the MIS `sell_shipping` cost; recovered = charged ÷ cost |
| `mis_product_returns` | finance.read + sales.read | Per product, units on all the period's orders: shipped, returned (RTO or returned), cancelled; return rate = returned ÷ shipped |
| `mis_refunds` | finance.read + sales.read | Refunds on the period's orders: `partial` (kept orders, not taken off net revenue) and `returned_cancelled` (already off as whole orders) |
| `mis_discount_codes` | finance.read + sales.read | Per code on kept orders: orders, discount and net revenue; an order with several codes is split evenly |
| `mis_ad_sources` | finance.read + sales.read | Orders placed and kept, and net revenue of kept orders, per ad source and medium (checkout utm, else `attributed_channel`, else unknown) |
| `acc_gst` | finance.read + sales.read | GST collected on kept orders by type and rate, `not_split` (kept orders without tax details), `collected_total` (= MIS GST collected), `gst_paid` (paid GST paid lines by the date paid, as in money_out) and `payable_estimate` = collected − paid |
| `mis_regions` | finance.read + sales.read | Per shipping state (unknown = no region): placed, kept, cancelled, RTO/returned, shipped, RTO rate and net revenue of kept orders |
| `mis_pincodes` | finance.read + sales.read | Pincodes with RTO or returned orders in the period: shipped, RTO/returned, RTO rate; most first, at most 100 |
| `mis_conversion` | sales.read | Online store sessions in the period and storefront orders (any status; not draft orders, quick sales or POS) placed on days with session data, from the same source: orders per session (the conversion rate, totals over totals), and the share of sessions that added to cart, reached checkout and completed Shopify's checkout. Another sales channel: no days. `unknown_orders`: orders whose source is not stored yet |
| `mis_conversion_daily` | sales.read | The same per day, with orders per session |
| `orders_list` | sales.read | The Orders page: every order placed in the period (IST), newest first, at most 2,000, with date and time, status, payment, new/returning, subtotal (= gross), discount, shipping, GST (included), total = subtotal − discount + shipping, refunded, items (title, variant, SKU, qty, unit price, gross, discount), codes, courier, tracking number, latest delivery status and shipping state. No costs or margins (`private.orders_list`, 20261224000500) |
| `mis_orders` v2 | finance.read + sales.read | The v1 columns plus customer (new/returning), couriers, discount codes, ad source, refunded and shipping charged (`private.mis_order_rows`) |
| `mis_orders` | finance.read + sales.read | One row per order placed in the period (IST date), newest first, at most 2,000: order name, date, channel, status, payment mode, `kept` (counts in the MIS: not cancelled, RTO or returned), its products ("title × qty", one entry per product), units, net (gross − discount − GST), cost of goods (null with no Shopify cost), and for kept orders with a cost: gross profit and margin. The kept rows' net adds up to the MIS net revenue |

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
