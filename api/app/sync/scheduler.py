"""Keep every connected source in sync, so founders never press a button.

  cd api
  uv run python -m app.sync.scheduler             # runs until stopped (Ctrl+C); polls every 30 s
  uv run python -m app.sync.scheduler --once      # sync whatever is due, wait for it, exit (for cron)

Which sources are due, and how often each kind syncs, is decided by the database
(public.connector_due_sources): a source syncs when its last run started one
interval ago (Shopify hourly, couriers every 3 hours, payments and ads every 6),
or soon after the founder selects "Sync now" or connects it. Runs go through
app.sync.run.sync, so they are recorded and idempotent like a manual run.

A few sources sync at once (--workers, default 3), so a long courier run never
holds up Shopify. Prints one JSON line per event: ids, kinds, counts and codes,
never a secret. Environment: as app.sync.run (SUPABASE_URL,
SUPABASE_SERVICE_ROLE_KEY, SHOPIFY_CLIENT_ID / SHOPIFY_CLIENT_SECRET, and the
variables that env-ref sources name).
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import sys
import threading
import time
from collections.abc import Callable
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait
from datetime import UTC, datetime
from typing import Any

import httpx

from app.connectors import ConnectorError
from app.sync.run import ALREADY_RUNNING, Result, Supabase, http_client, is_vault_ref, load_dotenv, sync
from app.sync.uploads import UploadResult, process_upload

POLL_SECONDS = 30
UPLOAD = "upload:"   # in-flight key prefix for CSV uploads (sources use their uuid)
WORKERS = 3
# a source that fails before its run starts (missing credentials, a run already going
# elsewhere, an unexpected error) waits this long before the next attempt
COOLDOWN_SECONDS = 15 * 60

_print_lock = threading.Lock()


def log_line(event: str, **fields: Any) -> None:
    line = json.dumps({"at": datetime.now(UTC).isoformat(timespec="seconds"), "event": event, **fields},
                      default=str)
    with _print_lock:
        print(line, flush=True)


class Scheduler:
    def __init__(self, db: Supabase, http: httpx.Client, env: dict[str, str], *, workers: int = WORKERS,
                 clock: Callable[[], float] = time.monotonic, log: Callable[..., None] = log_line,
                 sync_fn: Callable[..., Result] = sync,
                 upload_fn: Callable[..., UploadResult] = process_upload, uploads: bool = True) -> None:
        self.db = db
        self.http = http
        self.env = env
        self.workers = max(1, workers)
        self.clock = clock
        self.log = log
        self.sync_fn = sync_fn
        self.upload_fn = upload_fn
        self.uploads = uploads   # also read CSV files founders uploaded (public.csv_upload_claim)
        self.pool = ThreadPoolExecutor(max_workers=self.workers, thread_name_prefix="sync")
        self.inflight: dict[str, Future[None]] = {}
        self.cooldown: dict[str, float] = {}   # failed attempts: wait before any retry
        self.quiet: dict[str, float] = {}      # skipped on schedule: an explicit request still runs
        self._lock = threading.Lock()

    # ------------------------------------------------------------------ one poll
    def tick(self) -> list[str]:
        """Start the due sources there is room for. Returns the ids started."""
        self._reap()
        if len(self.inflight) >= self.workers:
            return []
        now = self.clock()
        with self._lock:  # sources this worker would skip anyway must not fill the page
            skip = ({s for s in self.inflight if not s.startswith(UPLOAD)}
                    | {s for s, t in self.cooldown.items() if t > now}
                    | {s for s, t in self.quiet.items() if t > now})
        rows = self.db.rpc("connector_due_sources",
                           {"p_limit": max(self.workers * 4, 10), "p_exclude": sorted(skip)}) or []
        started: list[str] = []
        for row in rows:
            sid = str(row["source_id"])
            requested = bool(row.get("requested"))
            with self._lock:
                if sid in self.inflight or self.cooldown.get(sid, 0) > now                         or (not requested and self.quiet.get(sid, 0) > now):
                    continue
            ref = str(row.get("credentials_ref") or "")
            if not requested and not is_vault_ref(ref) and not self.env.get(ref):
                # a source whose secret this worker does not hold: skip quietly on schedule; an
                # explicit "Sync now" still runs, so the founder sees the failure on the page
                with self._lock:
                    self.quiet[sid] = now + COOLDOWN_SECONDS
                self.log("skipped", source=sid, kind=row.get("kind"), reason="credentials_not_on_this_worker")
                continue
            if len(self.inflight) >= self.workers:
                break
            with self._lock:
                self.inflight[sid] = self.pool.submit(self._run, row)
            started.append(sid)
        started.extend(self._claim_uploads())
        return started

    def _claim_uploads(self) -> list[str]:
        """Queued CSV uploads, while there is room. The database hands out one file at a time and
        skips files whose source is syncing right now."""
        started: list[str] = []
        while self.uploads and len(self.inflight) < self.workers:
            try:
                job = self.db.rpc("csv_upload_claim", {})
            except ConnectorError as e:  # e.g. the migration is not applied yet: keep syncing
                self.log("upload_claim_failed", error_code=e.code)
                self.uploads = False
                break
            if not job:
                break
            key = f"{UPLOAD}{job['import_id']}"
            with self._lock:
                self.inflight[key] = self.pool.submit(self._run_upload, job)
            started.append(key)
        return started

    def _run_upload(self, job: dict[str, Any]) -> None:
        iid, kind = str(job["import_id"]), job.get("file_kind")
        self.log("upload_started", upload=iid, kind=kind, source=job.get("source_id"))
        try:
            r = self.upload_fn(self.db, self.http, job)
            self.log("upload_finished", upload=iid, kind=kind, status=r.status, error_code=r.error_code, stats=r.stats)
        except Exception as e:  # noqa: BLE001 - one file must never stop the syncs
            self.log("upload_crashed", upload=iid, kind=kind, error=type(e).__name__)

    def _run(self, row: dict[str, Any]) -> None:
        sid, kind = str(row["source_id"]), row.get("kind")
        self.log("sync_started", source=sid, kind=kind, requested=bool(row.get("requested")))
        try:
            r = self.sync_fn(self.db, self.http, sid, env=self.env)
            self.log("sync_finished", source=sid, kind=kind, run=r.run_id, status=r.status,
                     error_code=r.error_code, stats=r.stats)
        except ConnectorError as e:
            self._cool(sid)
            if e.code == ALREADY_RUNNING:
                self.log("skipped", source=sid, kind=kind, reason="already_running")
                return
            self.log("sync_not_started", source=sid, kind=kind, error_code=e.code)
            if row.get("requested"):
                self._record_refusal(sid, e)
        except Exception as e:  # noqa: BLE001 - one source must never stop the others
            self._cool(sid)
            self.log("sync_crashed", source=sid, kind=kind, error=type(e).__name__)

    def _record_refusal(self, sid: str, e: ConnectorError) -> None:
        """The founder asked for this sync: leave a failed run so the page shows why."""
        try:
            run_id = self.db.rpc("connector_start_run", {"p_source_id": sid})
            self.db.rpc("connector_finish_run", {"p_run_id": run_id, "p_status": "failed",
                                                 "p_error_code": e.code, "p_error": e.message})
        except ConnectorError as again:
            self.log("record_failed", source=sid, error_code=again.code)

    def _cool(self, sid: str) -> None:
        with self._lock:
            self.cooldown[sid] = self.clock() + COOLDOWN_SECONDS

    def _reap(self) -> None:
        with self._lock:
            for sid in [s for s, f in self.inflight.items() if f.done()]:
                del self.inflight[sid]

    # ------------------------------------------------------------------ loops
    def run_once(self) -> None:
        """Sync everything due now, wait for it, return. Logs a start and a finish line, so
        a cron run that had nothing to do still shows it reached the database."""
        started, syncs = self.clock(), 0
        self.log("run_started", workers=self.workers)
        while True:
            with self._lock:
                known = len(self.cooldown) + len(self.quiet)
            syncs += len(self.tick())
            with self._lock:
                pending = list(self.inflight.values())
                learned = len(self.cooldown) + len(self.quiet) > known  # more to skip: the next page may differ
            if not pending and not learned:
                self.log("run_finished", syncs=syncs, seconds=round(self.clock() - started, 1))
                return
            if pending:
                wait(pending, return_when=FIRST_COMPLETED)

    def run_forever(self, stop: threading.Event, poll: float = POLL_SECONDS) -> None:
        self.log("scheduler_started", workers=self.workers, poll_seconds=poll)
        while not stop.is_set():
            try:
                self.tick()
            except ConnectorError as e:  # the database was unreachable: try again next poll
                self.log("poll_failed", error_code=e.code)
            stop.wait(poll)
        self._reap()
        if self.inflight:
            self.log("stopping", waiting_for=len(self.inflight))

    def close(self) -> None:
        self.pool.shutdown(wait=True)


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="Keep connected sources in sync")
    p.add_argument("--once", action="store_true", help="sync what is due, wait, exit")
    p.add_argument("--poll", type=float, default=POLL_SECONDS, help="seconds between polls")
    p.add_argument("--workers", type=int, default=WORKERS, help="sources synced at once")
    args = p.parse_args(argv)

    load_dotenv()
    url = os.environ.get("SUPABASE_URL", "").strip()
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    if not url or not key:
        print("set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY", file=sys.stderr)
        return 2
    with http_client() as http:
        scheduler = Scheduler(Supabase(url, key, http), http, dict(os.environ), workers=args.workers)
        try:
            if args.once:
                scheduler.run_once()
            else:
                stop = threading.Event()
                for sig in (signal.SIGINT, signal.SIGTERM):
                    signal.signal(sig, lambda *_: stop.set())
                scheduler.run_forever(stop, args.poll)
        finally:
            scheduler.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
