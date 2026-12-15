# Founder OS

One place for a founder to see the monthly MIS of their business. Upload the
CSV/Excel workbook you already keep, connect your tools, and get dashboards
that adapt to your own categories and structure. An AI assistant checks in
over Slack for the things software can't see (like cash expenses).

> Status: early development. Phase 1 is backend and AI with dummy data;
> the polished UI comes later.

## How it works

```
workbook upload / connectors
        -> raw store (immutable)
        -> mapping (detected, proposed, user-confirmed, saved as template)
        -> canonical ledger (transactions, orders, shipments, invoices)
        -> metrics layer (SQL definitions, one source of truth)
        -> dashboards (widget configuration) and assistant tools
```

## Tech stack

| Concern | Choice | Why |
|---|---|---|
| API | Python, FastAPI | Best ecosystem for Excel parsing and LLM work |
| Workbook parsing | openpyxl, pandas | Handles messy sheets, merged cells, offsets |
| Database | Postgres on Supabase | Transactions, constraints, RLS for multi-tenancy, free tier |
| Auth and files | Supabase Auth and Storage | Less to build and secure |
| LLM | OpenRouter with key rotation | Free models first, swap freely |
| Assistant | LangGraph, Slack adapter | Stateful check-ins, tool calling over the metrics API |
| Frontend | Next.js, TypeScript, Tailwind, motion; charts are plain HTML pill bars (`src/components/viz.tsx`) | Reads Supabase under RLS now; typed client from the OpenAPI spec once the API exists |
| Connectors | Python, httpx, pytest | Plain API clients, one file per source, each with a CSV fallback |

## Repo layout

```
api/        FastAPI service (routes, services, connectors, importer, metrics, assistant)
web/        Next.js app: sign-in, Analytics, Dashboard, Transactions
design/     brand, tokens and UI rules
docs/       PRD.md, DATA_MODELS.md, API_SPEC.yaml
supabase/   migrations
seed/       demo data generator
CLAUDE.md   instructions for Claude Code
```

## Quickstart

Prerequisites: Python 3.12, `uv`, Docker, Supabase CLI.

```bash
git clone <repo> && cd founder-os
cp .env.example .env            # fill in values below
supabase start
cd api && uv sync
supabase db reset               # applies supabase/migrations + supabase/seed.sql (test data)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls_checks.sql
uvicorn app.main:app --reload --port 8000
```

API docs: http://localhost:8000/docs. OpenAPI source: `docs/API_SPEC.yaml`.

## Web app

```bash
cd web
cp .env.example .env.local      # project URL and publishable key only
npm install
npm run dev                     # http://localhost:3000
```

It reads Supabase directly under row-level security; it does not need the API
yet. `/preview?page=analytics` (or `dashboard`, `transactions`; development
only) shows the screens with made-up figures.

The web app only has V1 screens (PRD section 6). Pages, in nav order:

| Page | Shows | Needs |
|---|---|---|
| Analytics | The in-depth view: GMV-to-EBITDA statement, margins, per-order economics, sales channels, net revenue and EBITDA by month, spending by category, marketing (ROAS, CAC), couriers, net cash flow. Filters in one row: period (month, last 3/6/12 months, financial year to date, custom range), compare (previous period, same period last year), sales channel | `dashboards.read`, plus each area's read permission (the P&L needs finance, sales and logistics) |
| Dashboard | The business at a glance: net revenue, gross profit, EBITDA and net cash flow vs last month, net revenue trend, what is left to categorise or reconcile, recurring payments due, RTO, COD | `dashboards.read` |
| Transactions | The month's ledger with the review queue and the reconciliation queue. With `finance.write`: add an expense (travel/food/other, marketing, commission, other variable cost, each with a category) and edit or delete lines. Imported and connector lines keep their amount and date; a deleted connector line is not brought back by the next sync | `finance.read` |
| Connections | Connect Shopify in one click (type the store name, approve on Shopify, come back) and Razorpay (one click once the partner app exists, else paste API keys), each source's sync state (syncing, queued, failed and why, last synced) and schedule, Sync now, disconnect. **Upload CSV**: Shopify orders exports, Razorpay settlement reports and courier reports, with what each upload added and skipped. Refreshes itself while a sync or upload is queued or running. Others can see it; only the founder connects or syncs | `sources.read`; connecting and Sync now need `sources.manage`; uploading needs `imports.write` plus the area's write permission (sales, finance or logistics) |

To test from another machine on the network, open `http://<this PC's IP>:3000`
and add that IP to `allowedDevOrigins` in `web/next.config.ts`; otherwise Next
blocks its dev scripts and the page never gets past "Loading your workspace".

`src/components/ui/` holds vendored components in the shadcn layout (so
`@/components/ui/...` imports work; `@/*` maps to `src/*`). The Fernly
component there is the reference for the look only, not a source of features;
the app builds from `src/components/kit.tsx`. `motion` drives the page and
nav animations and respects reduced motion.

## Environment variables

| Name | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection string |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_KEY` | Auth and storage |
| `OPENROUTER_API_KEYS` | Comma-separated keys, rotated on rate limit |
| `LLM_MODEL_DEFAULT` | Default OpenRouter model id |
| `ENCRYPTION_KEY` | Encrypts connector credentials |
| `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET` | Assistant channel (V1.5) |

Web app (`web/.env.local`, server-only unless prefixed `NEXT_PUBLIC_`):

| Name | Purpose |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Project URL and publishable key |
| `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET` | The Founder OS Shopify app (one for all founders); the secret stays on the server |
| `APP_URL` | Public origin, e.g. `https://app.founderos.in`; required in production (connecting refuses to start without it) |
| `SHOPIFY_DEV_OAUTH_BASE` | Development only: send the OAuth flow to a local stand-in for Shopify. Ignored in production |

The sync worker (`api/.env`) needs the same `SHOPIFY_CLIENT_ID` and
`SHOPIFY_CLIENT_SECRET` to refresh the stores' hourly tokens.

Never commit `.env`.

## Connectors

`api/app/connectors/` has one file per source; each implements `fetch()`,
`normalize()` and `parse_csv()` (the fallback). They write only through
`connector_ingest` (see [Data models](DATA_MODELS.md) 4.1.1), so re-running a
sync never duplicates rows.

| Source (`sources.kind`) | Feeds | API status |
|---|---|---|
| `shopify` | Orders for all channels (web, offline/POS, Amazon and B2B by tag), discounts, GST, COGS from unit costs, new customers, attribution, AWBs | Admin GraphQL; version `2026-10` by default (set `api_version`) |
| `razorpay` | Payment gateway fees per settlement | Settlements API |
| `velocity` | Shipment status, freight, RTO charges, COD remittance | Documented API (tracking, shipping-charges, cod-remittance) |
| `delhivery` | Shipment status, COD amount | Tracking pull API; parameter and response shape **not verified** |
| `shadowfax` | Shipment status | Endpoint is configuration only (portal unreadable); use the CSV report |
| `meta_ads` | Daily ad spend | Insights API `v23.0` by default |
| `google_ads` | Daily ad spend | `googleAds:searchStream` `v22` by default |

Travel/food/other costs, influencer and other marketing, commissions and other
variable costs come from the in-app "Add expense" form.

### Connecting Shopify in one click

Founders never create API keys. On Connections they type their store name
(or paste its admin URL) and select **Connect Shopify**; Shopify shows its own
approve screen, like "Sign in with Google", and sends them back connected.
Installing from Shopify's side (the App Store or an install link) works the
same way. Under the hood:

1. `POST /api/connect/shopify/start` (founder's session) calls
   `shopify_connect_start`, which checks `sources.manage` and issues a one-time
   `state` (15 minutes, tied to the user, workspace and store).
2. Shopify redirects to `/connections/shopify/callback`. The server checks
   Shopify's HMAC signature, the store name and the state, exchanges the code
   for an expiring offline token (`expiring=1`: 1-hour access token,
   90-day rotating refresh token) and calls `shopify_connect_finish`, which
   keeps the tokens in Supabase Vault and points the source at them
   (`credentials_ref = vault:<id>`). Reconnecting the same store updates the
   same source; a workspace's Shopify source with no store yet is adopted.
3. The worker reads the tokens through `connector_credentials` (service role
   only), refreshes them 5 minutes before they expire and saves the new pair at
   once. If Shopify refuses the refresh, the source is flagged
   (`config.reauth_required`) and the founder is asked to reconnect.
4. Disconnecting deletes the tokens; data already synced stays.

One-time setup by the Founder OS team (not by founders), in the Shopify Dev
Dashboard:

- Create one app. Allowed redirection URL: `<APP_URL>/connections/shopify/callback`.
  App URL: `<APP_URL>/api/connect/shopify/install`.
- Scopes as below; request `read_all_orders` and protected customer data
  (level 1, customer id only) under access requests.
- Webhooks to `<APP_URL>/api/webhooks/shopify` for `app/uninstalled` and the
  mandatory privacy topics `customers/data_request`, `customers/redact` and
  `shop/redact`. The route checks the signature with `SHOPIFY_CLIENT_SECRET`;
  the database checks it again with the same secret kept in Vault, so store it
  there once (SQL editor):
  `select vault.create_secret('<client secret>', 'shopify_client_secret');`
  Until then genuine webhooks get 500 and Shopify retries them.
- Set `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET` and `APP_URL` in the web
  app and the worker.
- Distribution: with custom distribution it installs on development stores
  and one merchant's store. Any founder's store needs public distribution,
  which means Shopify App Store review (Shopify prefers an embedded app
  launched from the Shopify admin; the install route is the entry point for that).

Shopify app scopes: `read_orders`, `read_all_orders` (without it Shopify shows
only 60 days and returning customers count as new), `read_customers` (the
orders query is refused without it; only the customer id is read, then
hashed), `read_products` and `read_inventory` (unit cost). Velocity calls are
paced to its limits (6 s between tracking calls, 12 s between finance calls),
so 5,000 open AWBs take about half an hour.

### Connecting Razorpay

The Razorpay card offers two ways, and both keep the secret in Supabase Vault:

- **Connect with Razorpay** (OAuth, like Shopify): the founder signs in on Razorpay and
  approves read-only access (`scope[]=read_only`). Needs Founder OS to be a Razorpay
  Technology Partner (apply through Razorpay support), with an OAuth application in the
  Partner dashboard: redirect URL `<APP_URL>/connections/razorpay/callback`. Set
  `RAZORPAY_CLIENT_ID` / `RAZORPAY_CLIENT_SECRET` in the web app and the worker; the
  button appears once they are set. Access tokens last about 90 days and refresh tokens
  180; the worker refreshes a day early and saves the rotated pair.
- **API keys** (until then, or by choice): the founder copies the Key ID and Key Secret
  from Razorpay › Account & Settings › API Keys. `POST /api/connect/razorpay/keys` tries
  them against Razorpay before `razorpay_connect_keys` saves them. Razorpay keys are not
  read-only, so the page says so; disconnecting deletes them.

Connecting adopts a Razorpay source that so far only held uploaded reports, and
queues the first sync. If Razorpay refuses the saved access, the source is flagged and
the card asks the founder to connect again.

### Uploading CSV exports

Connections › **Upload CSV** takes a Shopify orders export, a Razorpay settlements
report or a courier report (Velocity, Delhivery, Shadowfax or any courier by name). The
browser detects the kind from the header row, stores the file unchanged in the
`raw-files` bucket (`<workspace>/uploads/<sha256>.csv`) and calls `csv_upload_submit`.
The worker picks it up on its next poll (`csv_upload_claim`), reads it with the same
connector code as a sync, and writes through `connector_ingest` in a run marked
`upload`. Nothing is counted twice:

- the exact same file again is refused at once (same sha256);
- an order a sync already brought in is skipped (matched by order name, with or without
  `#`); a ledger line whose `dedupe_key` a sync already wrote is skipped; shipments are
  one row per courier and AWB, so a report only fills in fields;
- when a sync later brings in an uploaded order or settlement, the sync's figures
  replace the file's (and an uploaded copy under another source is removed);
- an upload never moves a source's last-synced time, so it never makes a sync skip data.

Each upload lists what it added and skipped. Uploaded orders have `origin = 'upload'` and
`import_id`; uploaded ledger lines are `created_via = 'import'` with `import_id`.

### Keeping sources in sync

The scheduler syncs every connected source on its own; founders never press a
button. The database decides what is due (`connector_due_sources`):

| Kind | Every | Reads |
|---|---|---|
| `shopify` | hour | only orders changed since the last sync, plus 2 hours of overlap (`overlap_minutes`) |
| `velocity`, `delhivery`, `shadowfax` | 3 hours | open shipments |
| `razorpay`, `meta_ads`, `google_ads` | 6 hours | from 3 days before the last sync |

`config.sync_every_minutes` overrides it per source (15 minutes at least).
Import-only kinds (`workbook`, `bank_csv`, CSV) are never scheduled. A failed
sync is retried one interval later; one waiting for the founder to reconnect is
not retried. Connecting Shopify and **Sync now** queue a sync for the next run
(within 5 minutes in production, where Railway runs `--once` every 5 minutes;
within 30 seconds with the always-on form). If nothing picks a queued sync up
within 20 minutes, the Connections page says the sync service is not running.

Run it (from `api/`, with `api/.env` filled from `api/.env.example`):

```bash
uv run python -m app.sync.scheduler           # always on: polls every 30 s, 3 sources at once
uv run python -m app.sync.scheduler --once    # sync what is due, wait, exit
```

In production it runs as a Railway cron service (`api/Dockerfile`, `--once`
every 5 minutes); see [docs/DEPLOY.md](docs/DEPLOY.md).
Railway skips a run while the previous one is still going, and the database
refuses a second concurrent sync of the same source anyway.
It prints one JSON line per event (ids, kinds, counts, codes; never a secret).

Run one sync by hand:

```bash
uv run python -m app.sync.run --source <sources.id>                  # API
uv run python -m app.sync.run --source <sources.id> --csv report.csv # CSV fallback
uv run python -m app.sync.run --source <sources.id> --dry-run        # fetch and normalize only
uv run pytest -q                                                     # fixture tests
uv run python scripts/ingest_contract_check.py | Out-File -Encoding ascii check.sql   # PowerShell; then run check.sql against the DB (rolled back)
```

Shopify is connected from the Connections page. Other sources are added in SQL
for now (their secret in the environment variable `credentials_ref` names), e.g.:

```sql
insert into public.sources (workspace_id, kind, display_name, credentials_ref, config)
values ('<workspace id>', 'shopify', 'Shopify store', 'SHOPIFY_STORE_TOKEN',
        '{"shop": "yourstore.myshopify.com"}');
```

Avoid double counting: when the ads connectors run, the card or bank lines that
pay Meta and Google are transfers, not a second marketing cost. Razorpay books
only its fees by default, since the bank statement already has the settlement.

## Importing a workbook

1. `POST /v1/workspaces/{id}/imports` with the file.
2. `POST .../imports/{importId}/propose-mapping` to get a suggested mapping.
3. Review, then `PUT .../mapping` (optionally save as a template).
4. `GET .../preview`, then `POST .../commit`.

Next month, upload with `mapping_template_id` and skip straight to commit.
Mistake? `POST .../rollback`.

## Build order

1. Schema, workspace model, seed data
2. Metrics layer and API returning MIS numbers from dummy data
3. Workbook importer with mapping templates, plus bank CSV import
4. Shopify connector, categorization rules, reconciliation queue
5. Logistics and ads connectors (CSV fallback first)
6. Assistant: nightly check-in and questions over metrics
7. CA export pack, roles, hardening, then UI

## Security notes

Financial data. Row-level security on every tenant table, encrypted
credentials, no secrets in logs or LLM prompts, audit log on edits, daily
backups. Roles: founder, employee (ops, accounts, other; extensible) and a
separate developer admin who sees activity and health but never tenant
financial data. Production gets migrations only (`supabase db push`); test
data in `supabase/seed.sql` is for local and staging. See
[Data models](DATA_MODELS.md) sections 2, 3 and 9.

## Docs

- [PRD](docs/PRD.md)
- [Data models and metrics dictionary](docs/DATA_MODELS.md)
- [API spec](docs/API_SPEC.yaml)
- [Deploying to production](docs/DEPLOY.md)
- [Claude Code instructions](CLAUDE.md)
