"""Run one source's sync: fetch (or read a CSV), normalize, write through
public.connector_ingest in chunks, and record the run.

  cd api
  uv run python -m app.sync.run --source <source uuid> [--since 2026-11-01] [--until 2026-11-30]
  uv run python -m app.sync.run --source <source uuid> --csv path/to/report.csv
  uv run python -m app.sync.run --source <source uuid> --dry-run      # fetch + normalize, write nothing

Environment:
  SUPABASE_URL                 https://<ref>.supabase.co
  SUPABASE_SERVICE_ROLE_KEY    the service-role (secret) key; never logged
  <credentials_ref>            a source connected in the app has credentials_ref vault:<id> and its
                               tokens are read from Supabase Vault; otherwise its secret lives in the
                               environment variable its credentials_ref names, e.g. SHOPIFY_ACME_TOKEN
  SHOPIFY_CLIENT_ID /          the Founder OS Shopify app's client credentials, used to refresh the
  SHOPIFY_CLIENT_SECRET        expiring tokens of stores connected in the app
Prints counts only.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any

import httpx

from app.connectors import COURIERS, ConnectorError, SyncContext, connector_for
from app.connectors.base import IST
from app.connectors.http import json_of, request

CHUNK = 500
PAGE = 1000
# app-level settings a connector may need (refreshing OAuth tokens), never per source
APP_ENV = ("SHOPIFY_CLIENT_ID", "SHOPIFY_CLIENT_SECRET")
DB_RETRY = frozenset({429, 502, 503, 504})
ALREADY_RUNNING = "db_55006"
MISSING_FUNCTION = "db_PGRST202"   # PostgREST: no such function (a migration not applied yet)
_VAULT_REF = re.compile(r"^vault:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


def is_vault_ref(ref: str | None) -> bool:
    """vault:<uuid>, as public.shopify_connect_finish writes it (private.vault_id is as strict)."""
    return bool(ref and _VAULT_REF.match(ref))


class Supabase:
    """The few PostgREST calls the worker needs, as the service role."""

    def __init__(self, url: str, key: str, client: httpx.Client, sleep: Callable[[float], None] = time.sleep) -> None:
        self.base = url.rstrip("/")
        self.client = client
        self.sleep = sleep
        self.headers = {"apikey": key, "Content-Type": "application/json"}
        if key.startswith("eyJ"):  # legacy JWT keys also go in Authorization; new sb_secret_ keys do not
            self.headers["Authorization"] = f"Bearer {key}"

    def _call(self, method: str, path: str, **kw: Any) -> Any:
        # PostgREST answers 500 for some deliberate refusals (e.g. 55006 "a sync is already
        # running"), so only gateway errors and rate limits are retried here; a refusal with
        # a SQLSTATE becomes ConnectorError("db_<code>") at once.
        resp = request(self.client, method, f"{self.base}{path}", sleep=self.sleep, headers=self.headers,
                       retry_statuses=DB_RETRY, raise_errors=False, **kw)
        if resp.is_error:
            try:
                code = str((resp.json() or {}).get("code") or "")
            except ValueError:
                code = ""
            if code:
                raise ConnectorError(f"db_{code}", f"the database refused {path.rsplit('/', 1)[-1]} ({code})")
            raise ConnectorError(f"http_{resp.status_code}", f"{method} {path} returned {resp.status_code}")
        return json_of(resp) if resp.content else None

    def rpc(self, name: str, args: dict[str, Any]) -> Any:
        return self._call("POST", f"/rest/v1/rpc/{name}", json=args)

    def source(self, source_id: str) -> dict[str, Any]:
        rows = self._call("GET", "/rest/v1/sources", params={
            "id": f"eq.{source_id}",
            "select": "id,workspace_id,kind,status,config,credentials_ref,last_synced_at"})
        if not rows:
            raise ConnectorError("unknown_source", "no such source")
        return rows[0]

    def shipments(self, workspace_id: str, since: date) -> list[dict[str, Any]]:
        """Every shipment saved since then, under any courier's name (an aggregator's parcels are often
        recorded under the carrier's). Read in pages: Supabase returns at most 1,000 rows a call."""
        out: list[dict[str, Any]] = []
        while True:
            rows = self._call("GET", "/rest/v1/shipments", params={
                "select": "awb,courier,order_id,status,freight_minor,cod_amount_minor,cod_remitted_at",
                "workspace_id": f"eq.{workspace_id}",
                "created_at": f"gte.{since.isoformat()}",
                "order": "id",
                "limit": str(PAGE),
                "offset": str(len(out))}) or []
            out.extend(rows)
            if len(rows) < PAGE:
                return out


def awbs_to_track(kind: str, rows: list[dict[str, Any]], config: dict[str, Any]) -> list[str]:
    """The saved AWBs a courier should be asked about."""
    couriers = set(config.get("tracks_couriers") or [config.get("courier") or kind])
    out = []
    for r in rows:
        due = r["status"] in ("created", "in_transit")
        ours = r["courier"] in couriers
        if kind == "velocity":
            due = due or r.get("freight_minor") is None
        elif kind == "shadowfax":
            # once at least, even if the store already says delivered (it may be an RTO): the COD amount
            # is empty until Shadowfax has answered. Its AWBs start with SF, whatever name the store used.
            due = due or r.get("cod_amount_minor") is None
            ours = ours or r["awb"].upper().startswith("SF")
        if due and ours:
            out.append(r["awb"])
    return list(dict.fromkeys(out))


def estimate_shipping(db: Supabase, connector: Any, ctx: SyncContext) -> dict[str, int]:
    """Quotes for parcels the courier shares no charge for. An extra: a refused quote never fails the sync."""
    try:
        due = db.rpc("connector_estimates_due", {"p_source_id": ctx.source_id}) or []
        if not due:
            return {}
        quotes = connector.quotes(ctx, [r["pincode"] for r in due])
        saved = db.rpc("connector_save_estimates", {"p_source_id": ctx.source_id, "p_quotes": quotes}) if quotes else 0
    except ConnectorError:
        return {"quotes_failed": 1}
    return {"quotes_asked": len(due), "shipping_estimated": int(saved or 0)}


@dataclass
class Result:
    run_id: str | None
    status: str
    stats: dict[str, int]
    error_code: str | None = None


def _today() -> date:
    return datetime.now(IST).date()


def sync(db: Supabase, http: httpx.Client, source_id: str, *, since: date | None = None, until: date | None = None,
         csv_text: str | None = None, dry_run: bool = False, env: dict[str, str] | None = None,
         sleep: Callable[[float], None] = time.sleep) -> Result:
    env = dict(os.environ) if env is None else env
    src = db.source(source_id)
    if src["status"] in ("paused", "disconnected"):
        raise ConnectorError("source_off", f"the source is {src['status']}")
    connector = connector_for(src["kind"])
    config = src.get("config") or {}

    if config.get("reauth_required") and csv_text is None:
        raise ConnectorError("reauth_required", "the founder must reconnect this source on the Connections page")

    secret = ""
    if csv_text is None:
        ref = src.get("credentials_ref") or ""
        if is_vault_ref(ref):  # connected in the app (OAuth): the tokens live in Supabase Vault
            secret = db.rpc("connector_credentials", {"p_source_id": src["id"]}) or ""
        else:
            secret = env.get(ref, "")
        if not ref or not secret:
            raise ConnectorError("missing_credentials",
                                 "the source has no stored credentials (connect it, or set the variable "
                                 "its credentials_ref names)")

    until = until or _today()
    changed_since = None
    if since is None:
        last = src.get("last_synced_at")
        since = (datetime.fromisoformat(last).astimezone(IST).date() - timedelta(days=3)) if last \
            else until - timedelta(days=int(config.get("initial_days", 30)))
        if last:  # connectors that can ask for "changed since" (Shopify) read only that, with an overlap
            changed_since = datetime.fromisoformat(last) - timedelta(minutes=int(config.get("overlap_minutes", 120)))
    if since > until:
        raise ConnectorError("bad_range", "since is after until")

    ctx = SyncContext(source_id=src["id"], workspace_id=src["workspace_id"], config=config, secret=secret,
                      since=since, until=until, http=http, sleep=sleep, changed_since=changed_since,
                      app_env={k: env[k] for k in APP_ENV if env.get(k)},
                      save_secret=lambda value: db.rpc("connector_save_credentials",
                                                       {"p_source_id": src["id"], "p_secret": value}),
                      needs_reauth=lambda: db.rpc("connector_needs_reauth", {"p_source_id": src["id"]}))
    if src["kind"] in COURIERS and csv_text is None:
        window = min(since, until - timedelta(days=int(config.get("track_days", 60))))
        # rows linked to an order last, so they win when an AWB was saved twice
        rows = sorted(db.shipments(src["workspace_id"], window), key=lambda r: r.get("order_id") is not None)
        ctx.stored = {r["awb"]: r for r in rows}
        ctx.awb_courier = {r["awb"]: r["courier"] for r in rows}
        ctx.open_awbs = awbs_to_track(src["kind"], rows, config)

    if dry_run:
        records = connector.parse_csv(csv_text, ctx) if csv_text is not None else connector.fetch(ctx)
        batch = connector.normalize(records, ctx)
        return Result(None, "dry_run", {"raw": len(batch.raw), "orders": len(batch.orders),
                                        "shipments": len(batch.shipments), "transactions": len(batch.transactions),
                                        "order_lines": sum(len(o["lines"]) for o in batch.order_lines),
                                        "order_extras": len(batch.order_extras),
                                        "session_days": len(batch.store_sessions), **ctx.notes})

    run_id = db.rpc("connector_start_run", {"p_source_id": src["id"]})
    totals: dict[str, int] = {}
    written = 0
    try:
        records = connector.parse_csv(csv_text, ctx) if csv_text is not None else connector.fetch(ctx)
        batch = connector.normalize(records, ctx)
        for part in batch.chunks(CHUNK):
            counts = db.rpc("connector_ingest", {"p_run_id": run_id, "p_batch": part.to_json()}) or {}
            written += 1
            for k, v in counts.items():
                totals[k] = totals.get(k, 0) + int(v)
        for k, v in ctx.notes.items():
            totals[k] = totals.get(k, 0) + int(v)
        # products on each order, once every order of the run is saved
        for i in range(0, len(batch.order_lines), CHUNK // 5):
            try:
                counts = db.rpc("connector_ingest_lines",
                                {"p_run_id": run_id, "p_orders": batch.order_lines[i : i + CHUNK // 5]}) or {}
            except ConnectorError as e:
                if e.code != MISSING_FUNCTION:
                    raise
                totals["lines_not_saved"] = sum(len(o["lines"]) for o in batch.order_lines)
                break  # the database does not have order_lines yet: the orders still count
            for k, v in counts.items():
                totals[k] = totals.get(k, 0) + int(v)
        # discount codes, ad source, GST by type and refunds, likewise after the orders
        for i in range(0, len(batch.order_extras), CHUNK // 5):
            try:
                counts = db.rpc("connector_ingest_extras",
                                {"p_run_id": run_id, "p_orders": batch.order_extras[i : i + CHUNK // 5]}) or {}
            except ConnectorError as e:
                if e.code != MISSING_FUNCTION:
                    raise
                totals["extras_not_saved"] = len(batch.order_extras)
                break  # the database does not have order_extras yet: the orders still count
            for k, v in counts.items():
                totals[k] = totals.get(k, 0) + int(v)
        # online store sessions per day
        for i in range(0, len(batch.store_sessions), CHUNK):
            try:
                counts = db.rpc("connector_ingest_sessions",
                                {"p_run_id": run_id, "p_days": batch.store_sessions[i : i + CHUNK]}) or {}
            except ConnectorError as e:
                if e.code != MISSING_FUNCTION:
                    raise
                totals["sessions_not_saved"] = len(batch.store_sessions)
                break  # the database does not have store_sessions yet: the orders still count
            for k, v in counts.items():
                totals[k] = totals.get(k, 0) + int(v)
        if src["kind"] == "shadowfax" and csv_text is None and config.get("pickup_pincode"):
            totals.update(estimate_shipping(db, connector, ctx))
    except ConnectorError as e:
        status = "partial" if written else "failed"
        db.rpc("connector_finish_run", {"p_run_id": run_id, "p_status": status, "p_error_code": e.code, "p_error": e.message})
        return Result(run_id, status, totals, e.code)
    except Exception as e:  # noqa: BLE001 - record the failure, then re-raise for the scheduler
        status = "partial" if written else "failed"
        db.rpc("connector_finish_run", {"p_run_id": run_id, "p_status": status, "p_error_code": "unexpected",
                                        "p_error": type(e).__name__})
        raise
    db.rpc("connector_finish_run", {"p_run_id": run_id, "p_status": "success"})
    return Result(run_id, "success", totals)


def http_client() -> httpx.Client:
    """The worker's HTTP client. SYNC_IPV4_ONLY=1 makes every request leave over IPv4, for a host
    whose IPv4 address is on Shopify's IP allowlist but whose IPv6 address changes (home broadband)."""
    ipv4_only = os.environ.get("SYNC_IPV4_ONLY", "").strip().lower() in ("1", "true", "yes")
    transport = httpx.HTTPTransport(local_address="0.0.0.0") if ipv4_only else None
    return httpx.Client(timeout=60, transport=transport)


def load_dotenv(path: str = ".env") -> None:
    """KEY=VALUE lines from api/.env; variables already set in the environment win."""
    if not os.path.exists(path):
        return
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            value = value.strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
                value = value[1:-1]
            if value:
                os.environ.setdefault(key.strip(), value)


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="Sync one source into Founder OS")
    p.add_argument("--source", required=True, help="sources.id")
    p.add_argument("--since", type=date.fromisoformat)
    p.add_argument("--until", type=date.fromisoformat)
    p.add_argument("--csv", help="import this CSV export instead of calling the API")
    p.add_argument("--dry-run", action="store_true")
    args = p.parse_args(argv)

    load_dotenv()
    url = os.environ.get("SUPABASE_URL", "").strip()
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    if not url or not key:
        print("set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY", file=sys.stderr)
        return 2
    csv_text = None
    if args.csv:
        with open(args.csv, encoding="utf-8-sig") as f:
            csv_text = f.read()
    with http_client() as http:
        db = Supabase(url, key, http)
        try:
            result = sync(db, http, args.source, since=args.since, until=args.until, csv_text=csv_text,
                          dry_run=args.dry_run)
        except ConnectorError as e:
            print(json.dumps({"status": "failed", "error_code": e.code, "error": e.message}))
            return 1
    print(json.dumps({"run_id": result.run_id, "status": result.status, "error_code": result.error_code,
                      "stats": result.stats}))
    return 0 if result.status in ("success", "dry_run") else 1


if __name__ == "__main__":
    raise SystemExit(main())
