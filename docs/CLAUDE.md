# CLAUDE.md

Guidance for Claude Code working in this repo. Read `docs/PRD.md`,
`docs/DATA_MODELS.md` and `docs/API_SPEC.yaml` before changing behaviour.

## What this is

Founder OS: a multi-tenant MIS dashboard for founders. Users upload their
existing CSV/Excel MIS workbook (or connect tools), data is normalized into a
canonical ledger, and dashboards are rendered from metric definitions and
stored widget configuration. An AI assistant (V1.5) talks to the founder over Slack.

Current phase: **backend and AI first, UI later** (sample screens only).

## Stack

- API: Python 3.12, FastAPI, Pydantic v2, SQLAlchemy 2 + Alembic (or Supabase migrations), pytest
- Workbook parsing: openpyxl, pandas, python-calamine for speed on large files
- DB: PostgreSQL via Supabase (RLS on, storage for raw files, Auth for JWT)
- Jobs: pg-boss style queue on Postgres, or Supabase cron plus a worker process
- LLM: OpenRouter (key rotation in `llm/keys.py`), LangGraph for the assistant
- Web (later): Next.js, TypeScript, Tailwind, Recharts; typed client generated from `docs/API_SPEC.yaml`

## Repo layout

```
api/
  app/
    routes/            thin HTTP handlers, no business logic
    services/          business logic (imports, ledger, metrics, reconciliation)
    connectors/        one file per source; implements the Connector protocol
    importer/          workbook detection, mapping, normalization
    metrics/           metric definitions (SQL) and the query compiler
    assistant/         tools, graphs, channel adapters (slack.py, whatsapp.py)
    llm/               client, key rotation, prompts (versioned)
    db/                models, session, migrations
  tests/
web/                   Next.js app (later)
docs/                  PRD, DATA_MODELS, API_SPEC
supabase/migrations/
seed/                  demo data generator
```

## Architecture rules (do not break these)

1. **Layers only call downward**: routes -> services -> db. Connectors and the
   importer produce canonical objects; they never touch metrics or dashboards.
2. **Every tenant table has `workspace_id`** and RLS. Every query is scoped by
   workspace. Never write a query without it.
3. **Raw is immutable.** Store uploaded files and connector payloads exactly as
   received; derive everything else so it can be rebuilt.
4. **Money is integer minor units** (`amount_minor`) plus currency. No floats.
5. **Metrics are defined once**, in `metrics/`, as parameterized SQL reading
   canonical tables. Dashboards, exports and the assistant all call the same
   metrics service. Never compute totals in the frontend or in Python loops.
6. **The LLM never does arithmetic and never writes to the ledger
   unsupervised.** It proposes mappings, categories and explanations; results
   go to `ai_suggestions` and need user confirmation. Store model, prompt
   version, confidence.
7. **Flexibility lives in configuration**: mapping templates, categories,
   widget definitions are data (jsonb), not code branches. A new workbook
   layout should need no code change.
8. **Idempotency**: imports and syncs dedupe through `dedupe_key`; re-running
   must not duplicate rows. Every import is rollback-able.
9. **Connectors**: each implements `fetch()` and `normalize()`; always provide
   a CSV-import fallback. Prefer plain API clients over MCP for scheduled
   ingestion (deterministic, testable). MCP is for the assistant and for dev.
10. **Secrets**: never commit, log, or send to the LLM. Store encrypted;
    reference by `credentials_ref`. Send the LLM only headers and a few sample
    rows for mapping, never full statements by default.
11. **Audit every user-facing edit** to ledger data (`audit_log`).
12. **Access is permission-based.** RLS checks permissions (`finance.read`,
    `logistics.write`, ...), never role names. Founders hold all permissions;
    employees hold their employee type's. New tables use
    `private.apply_tenant_rls()`. The platform admin never gets a membership
    and reads only `admin.*` views. Never add tenant money, descriptions,
    payloads or free-text errors to those views or to `activity_events`.

## Commands

```bash
# setup
cp .env.example .env
cd api && uv sync            # or: pip install -e ".[dev]"
supabase start               # local Postgres, Auth, Storage

# run
uvicorn app.main:app --reload --port 8000

# database
supabase db reset            # local: migrations + supabase/seed.sql (test data)
supabase db push             # production: migrations only, never the seed
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/rls_checks.sql

# quality
pytest -q
ruff check . && ruff format .
mypy app
```

## Testing expectations

- Importer: fixture workbooks in `api/tests/fixtures/` (long layout, wide
  layout, merged headers, totals rows, DD/MM vs MM/DD dates, negative-as-outflow).
  Add a fixture for every bug.
- Metrics: golden tests against the seed dataset with hand-verified numbers.
- RLS: tests proving workspace A cannot read workspace B.
- LLM calls are mocked in tests; assert on stored suggestion metadata.

## Working style

- Plan before large changes; for anything touching the schema, update
  `docs/DATA_MODELS.md` and add a migration in the same change.
- When an endpoint changes, update `docs/API_SPEC.yaml` first.
- Small PRs, one vertical slice at a time (see build order in README).
- Prefer boring, explicit code. No clever abstractions until two connectors
  need them.
- If a requirement is ambiguous (metric definition, category mapping), ask
  rather than guess; money logic must be exact.

## Do not

- Add features outside the current phase without asking.
- Commit real customer data or workbooks; use anonymized fixtures.
- Add a dependency without noting why in the PR description.
- Change a metric definition without bumping its `version`.
