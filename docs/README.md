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
| Frontend (later) | Next.js, TypeScript, Recharts | Typed client generated from the OpenAPI spec |

## Repo layout

```
api/        FastAPI service (routes, services, connectors, importer, metrics, assistant)
web/        Next.js app (later)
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

## Environment variables

| Name | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection string |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_KEY` | Auth and storage |
| `OPENROUTER_API_KEYS` | Comma-separated keys, rotated on rate limit |
| `LLM_MODEL_DEFAULT` | Default OpenRouter model id |
| `ENCRYPTION_KEY` | Encrypts connector credentials |
| `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET` | Assistant channel (V1.5) |

Never commit `.env`.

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
- [Claude Code instructions](CLAUDE.md)
