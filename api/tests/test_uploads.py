from __future__ import annotations

from typing import Any

import httpx
import pytest

from app.connectors import ConnectorError
from app.sync import scheduler as sched
from app.sync.run import ALREADY_RUNNING, Result, Supabase
from app.sync.uploads import UploadResult, decode, process_upload
from tests.conftest import Recorder

SHOPIFY_CSV = (
    "﻿Name,Email,Financial Status,Fulfillment Status,Currency,Subtotal,Shipping,Taxes,Total,Discount Amount,"
    "Created at,Lineitem name,Cancelled at,Payment Method,Tags,Source\n"
    "#1001,a@x.in,paid,fulfilled,INR,950.00,50.00,45.24,1000.00,50.00,2026-09-05 10:00:00 +0530,Soap,,Razorpay,,web\n"
    "#1001,,,,,,,,,,,Shampoo,,,,\n"
    "#1002,b@x.in,refunded,,INR,500.00,0.00,23.81,500.00,0.00,2026-09-06 11:00:00 +0530,Soap,,Cash on Delivery (COD),,web\n"
)


class FakeDb:
    def __init__(self, files: dict[str, bytes], *, ingest: Any = None, start_error: str | None = None) -> None:
        self.files = files
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.ingest = ingest or (lambda batch: {"orders_new": len(batch["orders"])})
        self.start_error = start_error

    def download(self, bucket: str, path: str) -> bytes:
        assert bucket == "raw-files"
        if path not in self.files:
            raise ConnectorError("file_missing", "gone")
        return self.files[path]

    def rpc(self, name: str, args: dict[str, Any]) -> Any:
        self.calls.append((name, args))
        if name == "connector_start_upload_run":
            if self.start_error:
                raise ConnectorError(self.start_error, "busy")
            return "run-1"
        if name == "connector_ingest":
            return self.ingest(args["p_batch"])
        return None

    def names(self) -> list[str]:
        return [c[0] for c in self.calls]

    def finished(self) -> dict[str, Any]:
        return [a for n, a in self.calls if n == "csv_upload_finish"][-1]


def job(kind="shopify_orders", source_kind="shopify", path="ws-1/uploads/a.csv", **kw) -> dict[str, Any]:
    return {"import_id": "imp-1", "workspace_id": "ws-1", "file_kind": kind, "options": {}, "storage_path": path,
            "source_id": "src-1", "source_kind": source_kind, "config": {}, **kw}


def test_shopify_export_goes_through_the_shopify_connector():
    db = FakeDb({"ws-1/uploads/a.csv": SHOPIFY_CSV.encode()})
    r = process_upload(db, httpx.Client(), job())
    assert r.status == "committed"
    assert db.names() == ["connector_start_upload_run", "connector_ingest", "connector_finish_upload_run",
                          "csv_upload_finish"]
    batch = next(a for n, a in db.calls if n == "connector_ingest")["p_batch"]
    first, second = batch["orders"]
    assert first["external_id"] == "#1001" and first["gross_minor"] == 100000 and first["payment_mode"] == "prepaid"
    assert second["status"] == "returned" and second["payment_mode"] == "cod"
    assert db.finished()["p_stats"] == {"rows": 2, "orders_new": 2}


def test_wrong_file_fails_before_any_run_is_opened():
    db = FakeDb({"ws-1/uploads/a.csv": b"Handle,Title,Variant Price\nsoap,Soap,100\n"})
    r = process_upload(db, httpx.Client(), job())
    assert r.status == "failed" and r.error_code == "csv_columns"
    assert db.names() == ["csv_upload_finish"]
    assert "Shopify orders export" in db.finished()["p_error"]


def test_file_with_nothing_usable_fails_as_empty():
    db = FakeDb({"ws-1/uploads/a.csv": b"Name,Created at\n"})
    assert process_upload(db, httpx.Client(), job()).error_code == "empty"


def test_a_running_sync_requeues_the_file():
    db = FakeDb({"ws-1/uploads/a.csv": SHOPIFY_CSV.encode()}, start_error=ALREADY_RUNNING)
    r = process_upload(db, httpx.Client(), job())
    assert r.status == "queued" and db.finished()["p_status"] == "queued"
    assert "connector_ingest" not in db.names()


def test_a_kind_mismatch_is_refused():
    db = FakeDb({"ws-1/uploads/a.csv": SHOPIFY_CSV.encode()})
    assert process_upload(db, httpx.Client(), job(source_kind="razorpay")).error_code == "config"


def test_missing_file():
    db = FakeDb({})
    assert process_upload(db, httpx.Client(), job()).error_code == "file_missing"


def test_ingest_failure_part_way_is_reported_as_partial():
    calls = {"n": 0}

    def ingest(batch):
        calls["n"] += 1
        if calls["n"] == 2:
            raise ConnectorError("db_23514", "refused")
        return {"shipments_new": len(batch["shipments"])}

    rows = "AWB,Order ID,Freight Charges\n" + "".join(f"A{i},#{i},50\n" for i in range(600))
    db = FakeDb({"ws-1/uploads/a.csv": rows.encode()}, ingest=ingest)
    r = process_upload(db, httpx.Client(), job("courier_report", "courier_csv", config={"courier": "bluedart"}))
    assert r.status == "failed"
    run_end = next(a for n, a in db.calls if n == "connector_finish_upload_run")
    assert run_end["p_status"] == "partial"
    assert "only part of the file" in db.finished()["p_error"]


def test_courier_report_for_a_courier_without_api():
    rows = "AWB Number,Order ID,Status,Freight Charges,RTO Charges\nX1,1001,Delivered,62.50,\nX2,1002,RTO Delivered,58,40\n"
    seen = {}

    def ingest(batch):
        seen.update(batch)
        return {"shipments_new": 2}

    db = FakeDb({"ws-1/uploads/a.csv": rows.encode()}, ingest=ingest)
    r = process_upload(db, httpx.Client(), job("courier_report", "courier_csv", config={"courier": "bluedart"}))
    assert r.status == "committed"
    x1, x2 = sorted(seen["shipments"], key=lambda s: s["awb"])
    assert x1["courier"] == "bluedart" and x1["freight_minor"] == 6250 and x1["status"] == "delivered"
    assert x2["status"] == "rto" and x2["rto_charge_minor"] == 4000


def test_excel_saved_csv_is_read():
    assert decode("Name,Amount\n#1,₹1,000\n".encode("utf-8-sig")).startswith("Name")
    assert decode("Café".encode("cp1252")) == "Café"


def test_storage_download_uses_the_service_key_and_maps_404():
    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path.endswith("missing.csv"):
            return httpx.Response(400, json={"error": "not_found"})
        assert req.url.raw_path == b"/storage/v1/object/raw-files/ws-1/uploads/a%20b.csv"
        assert req.headers["apikey"] == "sb_secret_x" and "authorization" not in req.headers
        return httpx.Response(200, content=b"data")

    db = Supabase("https://p.supabase.co", "sb_secret_x", Recorder(handler).client(), sleep=lambda s: None)
    assert db.download("raw-files", "ws-1/uploads/a b.csv") == b"data"
    with pytest.raises(ConnectorError) as e:
        db.download("raw-files", "ws-1/uploads/missing.csv")
    assert e.value.code == "file_missing"


# ------------------------------------------------------------------ scheduler


class SchedDb:
    def __init__(self, jobs: list[dict[str, Any]], due: list[dict[str, Any]] | None = None) -> None:
        self.jobs = list(jobs)
        self.due = due or []
        self.calls: list[tuple[str, dict[str, Any]]] = []

    def rpc(self, name: str, args: dict[str, Any]) -> Any:
        self.calls.append((name, args))
        if name == "connector_due_sources":  # due once; after its run it is not due any more
            due, self.due = self.due, []
            return due
        if name == "csv_upload_claim":
            return self.jobs.pop(0) if self.jobs else None
        return None


def test_scheduler_reads_queued_uploads_and_keeps_them_out_of_the_source_skip_list():
    done: list[str] = []

    def upload(_db, _http, j):
        done.append(j["import_id"])
        return UploadResult(j["import_id"], "committed", {"orders_new": 1})

    def ok(_db, _http, sid, env=None):
        return Result("r", "success", {})

    events: list[tuple[str, dict[str, Any]]] = []
    db = SchedDb([job(import_id="i1"), job(import_id="i2")],
                 due=[{"source_id": "00000000-0000-4000-8000-000000000001", "workspace_id": "w", "kind": "delhivery",
                       "credentials_ref": "vault:5b0c9d1e-0000-4000-8000-000000000001", "requested": False}])
    s = sched.Scheduler(db, httpx.Client(), {}, log=lambda e, **f: events.append((e, f)), sync_fn=ok, upload_fn=upload)
    s.run_once()
    s.close()
    assert sorted(done) == ["i1", "i2"]
    for name, args in db.calls:
        if name == "connector_due_sources":
            assert not any(str(x).startswith("upload:") for x in args["p_exclude"])
    assert ("upload_finished", {"upload": "i1", "kind": "shopify_orders", "status": "committed",
                                "error_code": None, "stats": {"orders_new": 1}}) in events


def test_scheduler_keeps_syncing_when_uploads_are_not_set_up():
    class NoUploads(SchedDb):
        def rpc(self, name, args):
            if name == "csv_upload_claim":
                raise ConnectorError("db_PGRST202", "no such function")
            return super().rpc(name, args)

    events: list[tuple[str, dict[str, Any]]] = []
    s = sched.Scheduler(NoUploads([]), httpx.Client(), {}, log=lambda e, **f: events.append((e, f)))
    s.run_once()
    s.close()
    assert ("upload_claim_failed", {"error_code": "db_PGRST202"}) in events and s.uploads is False
