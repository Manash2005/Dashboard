# Product Requirements Document: Founder OS (working name)

Status: Draft v0.1 | Owner: (you) | First customer: a solo D2C founder

## 1. Summary

A single place where a founder sees the monthly MIS of the business without
spending hours matching bank statements, invoices and platform exports.
Data comes in two ways: **(a) uploading the MIS workbook (CSV/Excel) the
founder already maintains**, and **(b) connectors** to the tools he uses.
The dashboard adapts to whatever structure the founder's workbook has. An AI
assistant later reaches out (Slack first) for missing information.

## 2. Problem

- Money and logistics data is spread across Shopify, Razorpay (incl. Magic
  Checkout), Shadowfax, Delhivery, Velocity, Meta/Google Ads, bank statements,
  supplier GST invoices, and an Excel MIS.
- Preparing the MIS each month costs 4-5 hours of manual matching.
- Small cash expenses (food, travel, packaging, roughly INR 1,000-2,000/month)
  go unrecorded.
- No known tax or cash-flow incident yet, but visibility into where costs can
  be cut is missing.

"Fixed" means: month-end MIS is ready in under 30 minutes, with no
unaccounted expenses and numbers he trusts.

## 3. Users and roles

| Role | V1 status | Sees |
|---|---|---|
| Founder | Active | Everything in their workspace, can edit, manages members |
| Employee: accounts | Schema + RLS | Ledger, invoices, reconciliation, exports; no ads or strategy views |
| Employee: ops | Schema + RLS | Orders, logistics, inventory; no bank or P&L views |
| Employee: other | Schema + RLS | Read-only dashboards |
| Admin (developer) | Active | Logins, activity, sync/import health across workspaces; **never** tenant financial data |

Founder and admin are different roles, and the same person can never hold
both. Employee types are data, so more can be added later (globally or per
workspace) without a schema change. See `DATA_MODELS.md` section 2.

Product is multi-tenant from day one (`workspace_id` everywhere) so other
founders can use it later.

## 4. Goals and success metrics

| Goal | Metric | Target |
|---|---|---|
| Cut MIS effort | Time from "month closed" to "MIS ready" | < 30 min |
| Completeness | Transactions in "needs review" at month-end | 0 after review |
| Accuracy | Dashboard totals vs founder's manual MIS (pilot month) | exact match, or every difference explained |
| Adoption of import | A new workbook mapped and imported | < 15 min, no code changes |
| Cash leak | Cash expenses captured via check-in | tracked from V1.5 |

## 5. Core concept: workbook-driven flexibility

The founder's workbook is the source of truth for **his structure**. We do not
force him into a fixed template.

1. **Upload** one or more CSV/XLSX files.
2. **Detect structure**: sheets, header row, data region, merged cells, totals
   rows, month columns (wide format) vs transaction rows (long format).
3. **Propose mapping** (heuristics + LLM): columns to canonical fields (date,
   amount, direction, category, vendor, payment method, notes), plus
   his categories and line-item hierarchy.
4. **Review and confirm**: the founder sees a preview and corrects mappings.
5. **Save as a mapping template** so next month's upload needs no mapping.
6. **Commit**: rows are normalized into the canonical ledger; unknown columns
   are kept as custom attributes so nothing is lost.
7. **Render**: dashboards are configured from metric definitions plus his
   categories, so his MIS lines appear as he knows them.

Idempotent: re-uploading the same or an updated workbook never duplicates rows
(dedupe key per row). Every import can be rolled back.

## 6. Scope

### V1 (MVP): the MIS dashboard and its backend
- Workspace, auth, founder role and developer admin console (employee roles in schema and RLS)
- Workbook import with mapping flow and saved templates
- Seed/dummy data generator for demos and development
- Canonical ledger: transactions, categories, vendors, orders, shipments
- Category management and bulk re-categorization (rules + manual edit)
- Metrics layer with a metrics dictionary (see section 8)
- Dashboards: monthly and custom date range; cash flow, expense breakdown,
  loss-making periods or lines, overspend vs previous period, logistics (cost
  per shipment, RTO rate, by courier), ads spend vs revenue, checkout
  recovery
- Connectors, first one: Shopify; bank statement CSV import
- Reconciliation queue (match bank rows to platform payouts and invoices)
- CA export pack: GST sales invoices plus bank statement
- Audit log of all edits

### V1.5: the assistant
- Slack bot (channel adapter, WhatsApp later)
- Nightly check-in: "These are the transactions I recorded today. Anything
  else?" for cash expenses
- Natural-language questions answered from the metrics API
- Inventory and overspend alerts

### Later
- Calendar-triggered event prompts, AI savings suggestions, receipt
  attachments, approvals, multi-currency, GST filing helpers, more connectors.

### Out of scope for now
- Polished frontend (sample screens only, built after backend works)
- Payments, payroll, filing taxes on behalf of users
- Writing to any third-party system

## 7. Functional requirements

**Import**
- FR-1 Accept .csv, .xlsx, .xls up to 25 MB, multiple sheets.
- FR-2 Detect header row and data region; ignore blank rows, totals and notes.
- FR-3 Support long (one row per transaction) and wide (months as columns) layouts.
- FR-4 Propose a column mapping with confidence; user can edit every mapping.
- FR-5 Show a preview of the first 50 normalized rows and validation errors
  before commit.
- FR-6 Save, list and reuse mapping templates per workspace.
- FR-7 Idempotent commit via dedupe keys; rollback an import.
- FR-8 Keep unmapped columns as custom attributes.

**Ledger**
- FR-9 Every transaction has amount (minor units), currency, direction,
  date, category, source, and a link to its raw record.
- FR-10 Users can edit category, vendor, notes; each edit is audited.
- FR-11 Rules: "vendor contains X means category Y"; corrections can become rules.

**Metrics and dashboards**
- FR-12 Every number is defined once in the metrics dictionary and computed in SQL.
- FR-13 Dashboards are stored as configuration (widgets referencing metrics,
  dimensions, filters, chart type); users can add, remove and reorder widgets.
- FR-14 Date ranges: monthly, weekly, custom.
- FR-15 Dashboards use the workspace's own categories and MIS line items.

**Reconciliation and export**
- FR-16 Suggest matches between bank rows and platform payouts or invoices;
  user confirms or rejects.
- FR-17 Anything unmatched appears in a review queue.
- FR-18 Export CA pack (GST sales invoices plus bank statement) as ZIP/CSV/PDF.

**AI behaviour (hard rules)**
- FR-19 The LLM never computes totals and never writes to the ledger without
  user confirmation. It proposes mappings, categories and explanations.
- FR-20 Every AI suggestion stores model, prompt version and confidence.

## 8. Questions the dashboard must answer

1. What were revenue, expenses and net cash flow this month or range?
2. Where did expenses go, by category and by vendor?
3. Which months or lines were loss-making, and why?
4. Where am I overspending compared with last period?
5. What does shipping cost per order, and what is my RTO rate, by courier?
6. What is my ad spend against revenue (ROAS) on Meta and Google?
7. How many checkouts are abandoned or recoverable in Razorpay Magic Checkout?
8. Which expenses are unreconciled or uncategorized?
9. What recurring subscriptions am I paying (Shopify and others)?
10. What is the cash position and trend?

Metric definitions live in `DATA_MODELS.md` (section "Metrics dictionary") and
must be agreed with the founder before building widgets.

## 9. Non-functional requirements

- Accuracy over speed; all money stored as integer minor units.
- Tenant isolation enforced in the database (row-level security).
- Secrets encrypted at rest; never logged; never sent to the LLM.
- Financial data sent to LLMs is minimized (column headers and a few sample
  rows for mapping; never full statements unless the user opts in).
- Daily backups; raw files and raw payloads retained so everything can be re-derived.
- Free-tier friendly: OpenRouter with key rotation, Supabase free plan.

## 10. Risks

| Risk | Mitigation |
|---|---|
| Messy, inconsistent workbooks | Preview and confirm step; mapping templates; never silently drop data |
| Courier APIs unavailable | CSV export fallback built into every connector |
| LLM errors in categorization | Suggestions only; user confirmation; rules take priority |
| Free-tier limits | Key rotation; cache; batch LLM calls; degrade to rules-only |
| Scope creep into "everything" | V1 = import + ledger + MIS dashboard |

## 11. Open questions

- Reference dashboard image (needed to finalize widgets).
- Exact format the CA / compliance team expects for the export.
- How far back should historical data go?
- Slack vs WhatsApp for first channel.
- Sample of the founder's real MIS workbook (anonymized) to test the importer.
