"""Read a CSV a founder uploaded on the Connections page into Founder OS.

The browser stores the file in the raw-files bucket and queues it (public.csv_upload_submit).
The scheduler claims queued files (public.csv_upload_claim), and this module reads each one
with the same connector code a sync uses (parse_csv, then normalize), so a file and the API
agree on every number. It writes through connector_ingest inside a run marked 'upload':

  * whatever a sync already brought in is skipped, never counted twice (orders by their name,
    ledger lines by dedupe_key, shipments by courier and AWB); see the migration
    20261214000200_csv_uploads.sql for the rules
  * the source's last-synced time and status stay as they were, so an upload never makes the
    next scheduled sync skip data

Prints nothing itself; the scheduler logs ids, kinds and counts (never file contents).
"""

from __future__ import annotations

import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import httpx

from app.connectors import ConnectorError, SyncContext, connector_for
from app.connectors.base import IST

BUCKET = "raw-files"
CHUNK = 500
ALREADY_RUNNING = "db_55006"
FILE_KINDS = {
    "shopify_orders": "shopify",
    "razorpay_settlements": "razorpay",
    "courier_report": None,  # velocity, delhivery, shadowfax or courier_csv: the claimed source decides
}


@dataclass
class UploadResult:
    import_id: str
    status: str            # committed | failed | queued (a sync of that source was running)
    stats: dict[str, int]
    error_code: str | None = None


def decode(data: bytes) -> str:
    """Exports are UTF-8 (often with a BOM); Excel on Windows saves as cp1252."""
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("cp1252", errors="replace")


def process_upload(db: Any, http: httpx.Client, job: dict[str, Any],
                   sleep: Callable[[float], None] = time.sleep) -> UploadResult:
    import_id = str(job["import_id"])
    file_kind = job.get("file_kind")
    source_kind = job.get("source_kind")

    def finish(status: str, stats: dict[str, int], code: str | None = None, message: str | None = None) -> UploadResult:
        db.rpc("csv_upload_finish", {"p_import_id": import_id, "p_status": status, "p_stats": stats,
                                     "p_error_code": code, "p_error": message})
        return UploadResult(import_id, status, stats, code)

    # read and check the file before opening a run, so a wrong file leaves no trace on the source
    try:
        if file_kind not in FILE_KINDS:
            raise ConnectorError("unknown_kind", "Founder OS cannot read this kind of file yet")
        expected = FILE_KINDS[file_kind]
        if expected and source_kind != expected:
            raise ConnectorError("config", f"a {file_kind} file cannot go to a {source_kind} source")
        text = decode(db.download(BUCKET, str(job["storage_path"])))
        config = dict(job.get("config") or {})
        today = datetime.now(IST).date()
        ctx = SyncContext(source_id=str(job["source_id"]), workspace_id=str(job["workspace_id"]), config=config,
                          secret="", since=today, until=today, http=http, sleep=sleep)
        connector = connector_for(str(source_kind))
        records = connector.parse_csv(text, ctx)
        batch = connector.normalize(records, ctx)
    except ConnectorError as e:
        return finish("failed", {}, e.code, e.message)
    except (KeyError, ValueError, TypeError) as e:  # a malformed file the parser did not foresee
        return finish("failed", {}, "bad_file", f"the file could not be read ({type(e).__name__})")

    useful = len(batch.orders) + len(batch.shipments) + len(batch.transactions)
    if useful == 0:
        return finish("failed", {"rows": len(records)}, "empty",
                      "no rows Founder OS can use were found in this file")

    try:
        run_id = db.rpc("connector_start_upload_run", {"p_source_id": job["source_id"], "p_import_id": import_id})
    except ConnectorError as e:
        if e.code == ALREADY_RUNNING:  # a sync of the same source is writing: try at the next poll
            return finish("queued", {})
        return finish("failed", {}, e.code, e.message)

    totals: dict[str, int] = {"rows": len(records)}
    written = 0
    try:
        for part in batch.chunks(CHUNK):
            counts = db.rpc("connector_ingest", {"p_run_id": run_id, "p_batch": part.to_json()}) or {}
            written += 1
            for k, v in counts.items():
                totals[k] = totals.get(k, 0) + int(v)
    except ConnectorError as e:
        status = "partial" if written else "failed"
        db.rpc("connector_finish_upload_run", {"p_run_id": run_id, "p_status": status, "p_error_code": e.code,
                                               "p_error": e.message})
        message = e.message if not written else f"only part of the file went in ({e.message}); upload it again"
        return finish("failed", totals, e.code, message)
    except Exception as e:
        status = "partial" if written else "failed"
        db.rpc("connector_finish_upload_run", {"p_run_id": run_id, "p_status": status,
                                               "p_error_code": "unexpected", "p_error": type(e).__name__})
        finish("failed", totals, "unexpected", "something went wrong while reading the file; upload it again")
        raise
    db.rpc("connector_finish_upload_run", {"p_run_id": run_id, "p_status": "success"})
    return finish("committed", totals)
