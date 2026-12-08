from __future__ import annotations

import json
from datetime import date
from typing import Any

import httpx
import pytest

from app.connectors import ConnectorError
from app.sync.run import Supabase, sync
from tests.conftest import Recorder, fixture

SOURCE_ID = "11111111-1111-4111-8111-111111111111"
SERVICE_KEY = "sb_secret_TESTKEY"


class FakePostgrest:
    """Just enough of PostgREST + the connector functions to drive the worker."""

    def __init__(self, source: dict[str, Any], shipments: list[dict[str, str]] | None = None,
                 fail_ingest_after: int | None = None) -> None:
        self.source = source
        self.shipments = shipments or []
        self.fail_ingest_after = fail_ingest_after
        self.calls: list[tuple[str, Any]] = []
        self.vault: str | None = None  # the Vault secret of a source connected in the app

    def __call__(self, req: httpx.Request) -> httpx.Response:
        assert req.headers["apikey"] == SERVICE_KEY and "authorization" not in req.headers
        path = req.url.path
        if path == "/rest/v1/sources":
            assert req.url.params["id"] == f"eq.{SOURCE_ID}"
            return httpx.Response(200, json=[self.source])
        if path == "/rest/v1/shipments":
            self.calls.append(("shipments", dict(req.url.params)))
            return httpx.Response(200, json=self.shipments)
        name = path.removeprefix("/rest/v1/rpc/")
        args = json.loads(req.content)
        self.calls.append((name, args))
        if name == "connector_start_run":
            return httpx.Response(200, json="run-1")
        if name == "connector_ingest":
            n = sum(1 for c in self.calls if c[0] == "connector_ingest")
            if self.fail_ingest_after is not None and n > self.fail_ingest_after:
                return httpx.Response(400, json={"code": "22P02", "message": "bad"})
            b = args["p_batch"]
            return httpx.Response(200, json={"raw_new": len(b["raw"]), "orders_new": len(b["orders"]),
                                             "transactions_new": len(b["transactions"])})
        if name == "connector_finish_run":
            return httpx.Response(204)
        if name == "connector_credentials":
            return httpx.Response(200, json=self.vault)
        if name == "connector_save_credentials":
            self.vault = args["p_secret"]
            return httpx.Response(204)
        if name == "connector_needs_reauth":
            return httpx.Response(204)
        return httpx.Response(404)


def source(kind: str, **kw: Any) -> dict[str, Any]:
    s = {"id": SOURCE_ID, "workspace_id": "ws-1", "kind": kind, "status": "active", "config": {},
         "credentials_ref": "TEST_SOURCE_SECRET", "last_synced_at": None}
    s.update(kw)
    return s


def shopify_api(req: httpx.Request) -> httpx.Response:
    body = json.loads(req.content)
    if "VariantCosts" in body["query"]:
        return httpx.Response(200, json={"data": {"nodes": [
            {"id": i, "inventoryItem": {"unitCost": {"amount": "10.00", "currencyCode": "INR"}}} for i in body["variables"]["ids"]]}})
    page = "shopify_orders_page2.json" if body["variables"]["after"] == "CURSOR1" else "shopify_orders_page1.json"
    return httpx.Response(200, json=fixture(page))


def run(fake: FakePostgrest, api, **kw):
    db = Supabase("https://ref.supabase.test", SERVICE_KEY, Recorder(fake).client(), sleep=lambda s: None)
    api_rec = Recorder(api)
    env = kw.pop("env", {"TEST_SOURCE_SECRET": "shpat_secret_value"})
    return sync(db, api_rec.client(), SOURCE_ID, env=env, sleep=lambda s: None, **kw), api_rec


def test_shopify_sync_end_to_end():
    fake = FakePostgrest(source("shopify", config={"shop": "acme-test.myshopify.com"}))
    result, api = run(fake, shopify_api, since=date(2026, 11, 1), until=date(2026, 11, 30))
    assert result.status == "success" and result.run_id == "run-1"
    assert result.stats == {"raw_new": 6, "orders_new": 3, "transactions_new": 0}
    names = [c[0] for c in fake.calls]
    assert names == ["connector_start_run", "connector_ingest", "connector_finish_run"]
    assert fake.calls[-1][1] == {"p_run_id": "run-1", "p_status": "success"}
    batch = fake.calls[1][1]["p_batch"]
    assert [o["external_id"] for o in batch["orders"]] == ["#1001", "#1002", "#1003"]
    assert batch["shipments"][0]["awb"] == "DLV123456789"
    # the store's token goes to Shopify only, never to the database
    assert all("shpat_secret_value" not in json.dumps(c[1]) for c in fake.calls)
    assert api.requests[0].headers["X-Shopify-Access-Token"] == "shpat_secret_value"


def test_default_window_from_last_sync():
    fake = FakePostgrest(source("shopify", config={"shop": "s.myshopify.com"}, last_synced_at="2026-11-20T18:45:00+00:00"))
    _result, api = run(fake, shopify_api, until=date(2026, 11, 30))
    q = json.loads(api.requests[0].content)["variables"]["query"]
    assert q == "updated_at:>='2026-11-20T16:45:00Z'", "only what changed since the last sync, less 2 hours of overlap"


def test_explicit_range_reads_by_date():
    fake = FakePostgrest(source("shopify", config={"shop": "s.myshopify.com"}, last_synced_at="2026-11-20T18:45:00+00:00"))
    _result, api = run(fake, shopify_api, since=date(2026, 11, 1), until=date(2026, 11, 30))
    q = json.loads(api.requests[0].content)["variables"]["query"]
    assert q == "updated_at:>='2026-10-31' AND updated_at:<='2026-12-01'"


def test_missing_credentials_never_starts_a_run():
    fake = FakePostgrest(source("shopify", config={"shop": "s.myshopify.com"}))
    with pytest.raises(ConnectorError) as e:
        run(fake, shopify_api, env={})
    assert e.value.code == "missing_credentials" and fake.calls == []


def test_paused_source_is_refused():
    fake = FakePostgrest(source("shopify", status="paused"))
    with pytest.raises(ConnectorError) as e:
        run(fake, shopify_api)
    assert e.value.code == "source_off"


def test_api_failure_closes_the_run_as_failed():
    fake = FakePostgrest(source("shopify", config={"shop": "s.myshopify.com"}))
    result, _ = run(fake, lambda r: httpx.Response(401))
    assert result.status == "failed" and result.error_code == "auth"
    finish = fake.calls[-1]
    assert finish[0] == "connector_finish_run" and finish[1]["p_status"] == "failed" and finish[1]["p_error_code"] == "auth"
    assert "shpat_secret_value" not in finish[1]["p_error"]


def test_failure_after_a_written_chunk_is_partial(monkeypatch):
    monkeypatch.setattr("app.sync.run.CHUNK", 2)
    fake = FakePostgrest(source("shopify", config={"shop": "s.myshopify.com"}), fail_ingest_after=1)
    result, _ = run(fake, shopify_api)
    assert result.status == "partial" and result.error_code == "db_22P02"


def test_courier_sync_tracks_open_awbs():
    fake = FakePostgrest(source("velocity", config={"tracks_couriers": ["velocity", "delhivery"]}),
                         shipments=[{"awb": "A1", "courier": "velocity"}, {"awb": "A2", "courier": "delhivery"}])

    def velocity(req):
        assert json.loads(req.content)["awbs"] == ["A1", "A2"]
        if req.url.path.endswith("order-tracking"):
            return httpx.Response(200, json={"result": {
                "A2": {"tracking_data": {"shipment_status": "rto_delivered", "shipment_track": [{"order_id": "1002"}]}}}})
        return httpx.Response(200, json={"data": []})
    result, _ = run(fake, velocity, until=date(2026, 11, 30))
    assert result.status == "success"
    params = fake.calls[0][1]
    assert params["courier"] == "in.(velocity,delhivery)" and params["or"] == "(status.in.(created,in_transit),freight_minor.is.null)"
    assert params["created_at"] == "gte.2026-10-01"
    batch = next(c[1]["p_batch"] for c in fake.calls if c[0] == "connector_ingest")
    assert batch["shipments"] == [{"courier": "delhivery", "awb": "A2", "status": "rto", "order_external_id": "1002"}]


def test_csv_import_needs_no_credentials():
    fake = FakePostgrest(source("delhivery", credentials_ref=None))
    result, api = run(fake, lambda r: httpx.Response(500), csv_text="AWB,Freight\nD1,55.00\n", env={})
    assert result.status == "success" and api.requests == []
    batch = next(c[1]["p_batch"] for c in fake.calls if c[0] == "connector_ingest")
    assert batch["shipments"] == [{"courier": "delhivery", "awb": "D1", "freight_minor": 5500}]


def test_dry_run_writes_nothing():
    fake = FakePostgrest(source("shopify", config={"shop": "s.myshopify.com"}))
    result, _ = run(fake, shopify_api, dry_run=True)
    assert result.status == "dry_run" and result.stats["orders"] == 3 and fake.calls == []
