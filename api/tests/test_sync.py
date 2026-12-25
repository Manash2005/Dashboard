from __future__ import annotations

import json
from datetime import date
from typing import Any

import httpx
import pytest

from app.connectors import ConnectorError
from app.sync.run import Supabase, awbs_to_track, sync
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
        if name == "connector_ingest_lines":
            if getattr(self, "lines_missing", False):  # a database without the order_lines migration
                return httpx.Response(404, json={"code": "PGRST202", "message": "Could not find the function"})
            return httpx.Response(200, json={"lines_new": sum(len(o["lines"]) for o in args["p_orders"])})
        if name == "connector_ingest_extras":
            if getattr(self, "extras_missing", False):  # a database without the order_extras migration
                return httpx.Response(404, json={"code": "PGRST202", "message": "Could not find the function"})
            return httpx.Response(200, json={"extras_new": len(args["p_orders"])})
        if name == "connector_ingest_sessions":
            if getattr(self, "sessions_missing", False):  # a database without the store_sessions migration
                return httpx.Response(404, json={"code": "PGRST202", "message": "Could not find the function"})
            return httpx.Response(200, json={"session_days_new": len(args["p_days"])})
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


def _m(amount: str) -> dict[str, Any]:
    return {"shopMoney": {"amount": amount, "currencyCode": "INR"}}


# Line details for the fixture orders. #1001 (prices include GST): 2 x 500 + 1 x 180 = 1,180
# before a 100 discount spread over both lines, GST 164.75 in all; a removed line (quantity 0).
# #1002 (prices exclude GST): one custom item of 500 plus 90 GST.
ORDER_LINES = {
    "gid://shopify/Order/5001": {"pageInfo": {"hasNextPage": False}, "nodes": [
        {"id": "gid://shopify/LineItem/11", "title": "Rudraksha mala", "variantTitle": "5 mukhi", "sku": "RM-5",
         "quantity": 2, "variant": {"id": "gid://shopify/ProductVariant/1"}, "originalUnitPriceSet": _m("500.00"),
         "discountAllocations": [{"allocatedAmountSet": _m("80.00")}], "taxLines": [{"priceSet": _m("140.34")}]},
        {"id": "gid://shopify/LineItem/12", "title": "Incense", "variantTitle": None, "sku": "",
         "quantity": 1, "variant": {"id": "gid://shopify/ProductVariant/2"}, "originalUnitPriceSet": _m("180.00"),
         "discountAllocations": [{"allocatedAmountSet": _m("20.00")}], "taxLines": [{"priceSet": _m("24.41")}]},
        {"id": "gid://shopify/LineItem/13", "title": "Removed", "variantTitle": None, "sku": None,
         "quantity": 0, "variant": {"id": "gid://shopify/ProductVariant/9"}, "originalUnitPriceSet": _m("50.00"),
         "discountAllocations": [], "taxLines": []}]},
    "gid://shopify/Order/5002": {"pageInfo": {"hasNextPage": False}, "nodes": [
        {"id": "gid://shopify/LineItem/21", "title": "Custom reading", "variantTitle": None, "sku": None,
         "quantity": 1, "variant": None, "originalUnitPriceSet": _m("500.00"),
         "discountAllocations": [], "taxLines": [{"priceSet": _m("90.00")}]}]},
}


def order_lines_nodes(ids: list[str]) -> list[dict[str, Any]]:
    return [{"id": i, "lineItems": ORDER_LINES.get(i, {"pageInfo": {"hasNextPage": False}, "nodes": []})} for i in ids]


# Order details. #1001: a code, utm attributes (plus the buyer's IP, which must never be kept),
# IGST and a partial refund of 1 unit. #1002: Razorpay's rzp_3p_utm only, CGST + SGST.
ORDER_EXTRAS = {
    "gid://shopify/Order/5001": {
        "discountCodes": ["NAMASTE", "NAMASTE"],
        "customAttributes": [{"key": "utm_source", "value": "Google"}, {"key": "utm_medium", "value": "Organic"},
                             {"key": "utm_campaign", "value": "Diwali"}, {"key": "Device_details_IP", "value": "203.0.113.9"},
                             {"key": "SMS_consent", "value": "true"}],
        "taxLines": [{"title": "IGST", "rate": 0.03, "priceSet": _m("164.75")}],
        "refunds": [{"id": "gid://shopify/Refund/1", "createdAt": "2026-11-09T10:00:00Z", "totalRefundedSet": _m("100.00"),
                     "refundLineItems": {"nodes": [{"quantity": 1}]}}]},
    "gid://shopify/Order/5002": {
        "discountCodes": [],
        "customAttributes": [{"key": "rzp_3p_utm", "value": "utm_source:(direct)||utm_medium:(none)"}],
        "taxLines": [{"title": "CGST", "rate": 0.025, "priceSet": _m("45.00")}, {"title": "SGST", "rate": 0.025, "priceSet": _m("45.00")}],
        "refunds": []},
}


ORDER_REGIONS = {
    "gid://shopify/Order/5001": {"countryCodeV2": "IN", "provinceCode": "MH", "zip": "411 001"},
    "gid://shopify/Order/5002": None,  # no shipping address (pickup)
}


def order_region_nodes(ids: list[str]) -> list[dict[str, Any]]:
    return [{"id": i, "shippingAddress": ORDER_REGIONS[i]} if i in ORDER_REGIONS else {"id": i} for i in ids]


SESSION_ROWS = [  # Shopify analytics, as strings; one day outside a November sync
    {"day": "2026-11-10", "sessions": "42", "sessions_with_cart_additions": "3",
     "sessions_that_reached_checkout": "6", "sessions_that_completed_checkout": "1"},
    {"day": "2026-11-11", "sessions": "55", "sessions_with_cart_additions": "0",
     "sessions_that_reached_checkout": "19", "sessions_that_completed_checkout": "0"},
    {"day": "2026-12-05", "sessions": "9", "sessions_with_cart_additions": "0",
     "sessions_that_reached_checkout": "0", "sessions_that_completed_checkout": "0"},
]


def sessions_reply() -> dict[str, Any]:
    return {"data": {"shopifyqlQuery": {"tableData": {"columns": [{"name": "day"}], "rows": SESSION_ROWS},
                                        "parseErrors": []}}}


def order_extras_nodes(ids: list[str]) -> list[dict[str, Any]]:
    return [{"id": i, **ORDER_EXTRAS[i]} if i in ORDER_EXTRAS else {"id": i} for i in ids]


def shopify_api(req: httpx.Request) -> httpx.Response:
    body = json.loads(req.content)
    if "OrderLines" in body["query"]:
        return httpx.Response(200, json={"data": {"nodes": order_lines_nodes(body["variables"]["ids"])}})
    if "OrderExtras" in body["query"]:
        return httpx.Response(200, json={"data": {"nodes": order_extras_nodes(body["variables"]["ids"])}})
    if "OrderRegion" in body["query"]:
        return httpx.Response(200, json={"data": {"nodes": order_region_nodes(body["variables"]["ids"])}})
    if "StoreSessions" in body["query"]:
        return httpx.Response(200, json=sessions_reply())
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
    assert result.stats == {"raw_new": 6, "orders_new": 3, "transactions_new": 0, "lines_new": 3, "extras_new": 2,
                            "session_days_new": 2}
    names = [c[0] for c in fake.calls]
    assert names == ["connector_start_run", "connector_ingest", "connector_ingest_lines", "connector_ingest_extras",
                     "connector_ingest_sessions", "connector_finish_run"]
    extras = {o["order_external_id"]: o for o in fake.calls[3][1]["p_orders"]}
    assert extras["#1001"] == {
        "order_external_id": "#1001", "discount_codes": ["NAMASTE"], "ad_source": "google", "ad_medium": "organic",
        "ad_campaign": "Diwali", "region": {"country": "IN", "state": "MH", "pincode": "411001"},
        "order_source": "web", "taxes": [{"tax_type": "IGST", "rate": 0.03, "amount_minor": 16475}],
        "refunds": [{"refund_key": "gid://shopify/Refund/1", "refunded_at": "2026-11-09T10:00:00Z", "amount_minor": 10000, "quantity": 1}]}
    assert extras["#1002"]["ad_source"] == "direct" and extras["#1002"]["ad_medium"] is None
    assert extras["#1002"]["region"] == {"country": None, "state": None, "pincode": None}, "no address: region cleared"
    assert sum(t["amount_minor"] for t in extras["#1002"]["taxes"]) == 9000 and len(extras["#1002"]["taxes"]) == 2
    lines = fake.calls[2][1]["p_orders"]
    assert [o["order_external_id"] for o in lines] == ["#1001", "#1002"], "orders without line details send none"
    # the order's raw payload carries the line details it was built from
    raw = {r["external_id"]: r["payload"] for r in fake.calls[1][1]["p_batch"]["raw"]}
    assert raw["gid://shopify/Order/5001"]["lineItems"]["nodes"][0]["originalUnitPriceSet"]["shopMoney"]["amount"] == "500.00"
    # only the ad fields of the checkout attributes are kept: never the buyer's IP or consent flags
    assert raw["gid://shopify/Order/5001"]["orderExtras"]["adAttributes"] == [
        {"key": "utm_source", "value": "Google"}, {"key": "utm_medium", "value": "Organic"}, {"key": "utm_campaign", "value": "Diwali"}]
    assert "203.0.113.9" not in json.dumps(fake.calls) and "SMS_consent" not in json.dumps(fake.calls)
    assert raw["gid://shopify/Order/5001"]["orderRegion"] == {"countryCodeV2": "IN", "provinceCode": "MH", "zip": "411 001"}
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


def saved(awb: str, courier: str, status: str = "in_transit", **kw: Any) -> dict[str, Any]:
    return {"awb": awb, "courier": courier, "order_id": None, "status": status, "freight_minor": None,
            "cod_amount_minor": None, "cod_remitted_at": None, **kw}


def test_courier_sync_joins_saved_shipments():
    fake = FakePostgrest(source("velocity"), shipments=[
        saved("A1", "delhivery", order_id="o-1"), saved("A2", "velocity"), saved("A3", "bluedart")])

    def velocity(req):
        name, body = req.url.path.rsplit("/", 1)[1], json.loads(req.content)
        if name == "shipments":  # Velocity lists A1; A2 is older than its list; A3 is not Velocity's
            return httpx.Response(200, json={"meta": {"total": 1}, "data": [{"attributes": {
                "tracking_number": "A1", "status": "rto_in_transit", "is_cod": False, "order": {"display_id": "1002"}}}]})
        if name == "order-tracking":
            assert body["awbs"] == ["A2"]
            return httpx.Response(200, json={"result": {"A2": {"tracking_data": {"shipment_status": "delivered"}}}})
        return httpx.Response(200, json={"data": []})
    result, _ = run(fake, velocity, until=date(2026, 11, 30))
    assert result.status == "success" and result.stats["shipments_listed"] == 1
    params = fake.calls[0][1]
    assert params["workspace_id"] == "eq.ws-1" and params["created_at"] == "gte.2026-10-01" and "courier" not in params
    batch = next(c[1]["p_batch"] for c in fake.calls if c[0] == "connector_ingest")
    assert batch["shipments"] == [{"courier": "delhivery", "awb": "A1", "status": "rto", "cod_amount_minor": 0},
                                  {"courier": "velocity", "awb": "A2", "status": "delivered"}]


def test_saved_shipments_are_read_past_the_first_thousand():
    rows = [saved(f"S{i}", "shadowfax") for i in range(2300)]

    def pages(req):
        start = int(req.url.params["offset"])
        return httpx.Response(200, json=rows[start:start + int(req.url.params["limit"])])
    db = Supabase("https://ref.supabase.test", SERVICE_KEY, Recorder(pages).client(), sleep=lambda s: None)
    assert db.shipments("ws-1", date(2026, 11, 1)) == rows


def test_which_saved_awbs_each_courier_is_asked_about():
    rows = [saved("SF1", "shadowfax"), saved("SF2", "shadowfax", "delivered"),
            saved("SF3", "shadowfax", "delivered", cod_amount_minor=0), saved("SF4", "other"),
            saved("D1", "delhivery"), saved("D2", "delhivery", "delivered"),
            saved("V1", "velocity", "delivered"), saved("V2", "velocity", "delivered", freight_minor=6500)]
    assert awbs_to_track("shadowfax", rows, {}) == ["SF1", "SF2", "SF4"], "SF3 is finished; SF2 was never confirmed"
    assert awbs_to_track("delhivery", rows, {}) == ["D1"]
    assert awbs_to_track("velocity", rows, {}) == ["V1"]
    assert awbs_to_track("velocity", rows, {"tracks_couriers": ["velocity", "delhivery"]}) == ["D1", "D2", "V1"]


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


def test_a_database_without_order_lines_still_saves_the_orders():
    """Code deployed before the migration: the run succeeds and says the lines were not saved."""
    fake = FakePostgrest(source("shopify", config={"shop": "acme-test.myshopify.com"}))
    fake.lines_missing = True
    result, _ = run(fake, shopify_api, since=date(2026, 11, 1), until=date(2026, 11, 30))
    assert result.status == "success" and result.stats["orders_new"] == 3 and result.stats["lines_not_saved"] == 3
    assert fake.calls[-1][1] == {"p_run_id": "run-1", "p_status": "success"}


def test_a_database_without_order_extras_still_saves_the_orders_and_lines():
    fake = FakePostgrest(source("shopify", config={"shop": "acme-test.myshopify.com"}))
    fake.extras_missing = True
    result, _ = run(fake, shopify_api, since=date(2026, 11, 1), until=date(2026, 11, 30))
    assert result.status == "success" and result.stats["lines_new"] == 3 and result.stats["extras_not_saved"] == 2
    assert fake.calls[-1][1] == {"p_run_id": "run-1", "p_status": "success"}


def test_a_refused_address_keeps_the_other_details_and_sends_no_region():
    def api(req):
        if "OrderRegion" in json.loads(req.content)["query"]:
            return httpx.Response(200, json={"errors": [{"message": "Access denied for shippingAddress field",
                                                         "extensions": {"code": "ACCESS_DENIED"}}]})
        return shopify_api(req)
    fake = FakePostgrest(source("shopify", config={"shop": "acme-test.myshopify.com"}))
    result, _ = run(fake, api, since=date(2026, 11, 1), until=date(2026, 11, 30))
    extras = next(c[1]["p_orders"] for c in fake.calls if c[0] == "connector_ingest_extras")
    assert result.status == "success" and result.stats["region_unavailable"] == 4
    assert all("region" not in o for o in extras), "no region key: the stored region is kept"


def test_orders_still_sync_when_shopify_refuses_the_order_extras():
    def api(req):
        if "OrderExtras" in json.loads(req.content)["query"]:
            return httpx.Response(200, json={"errors": [{"message": "refused", "extensions": {"code": "undefinedField"}}]})
        return shopify_api(req)
    fake = FakePostgrest(source("shopify", config={"shop": "acme-test.myshopify.com"}))
    result, _ = run(fake, api, since=date(2026, 11, 1), until=date(2026, 11, 30))
    assert result.status == "success" and result.stats["lines_new"] == 3 and result.stats["extras_unavailable"] == 4
    assert "connector_ingest_extras" not in [c[0] for c in fake.calls]


def test_sessions_of_the_range_are_saved_and_each_order_says_where_it_came_from():
    fake = FakePostgrest(source("shopify", config={"shop": "acme-test.myshopify.com"}))
    result, api = run(fake, shopify_api, since=date(2026, 11, 1), until=date(2026, 11, 30))
    q = next(json.loads(r.content) for r in api.requests if "StoreSessions" in json.loads(r.content)["query"])
    assert q["variables"]["q"].endswith("TIMESERIES day SINCE 2026-11-01 UNTIL 2026-11-30")
    days = next(c[1]["p_days"] for c in fake.calls if c[0] == "connector_ingest_sessions")
    assert days == [  # December's row is outside the sync's range
        {"day": "2026-11-10", "sessions": 42, "cart_sessions": 3, "checkout_sessions": 6, "completed_sessions": 1},
        {"day": "2026-11-11", "sessions": 55, "cart_sessions": 0, "checkout_sessions": 19, "completed_sessions": 0}]
    extras = {o["order_external_id"]: o for o in next(c[1]["p_orders"] for c in fake.calls if c[0] == "connector_ingest_extras")}
    assert extras["#1001"]["order_source"] == "web" and extras["#1002"]["order_source"] == "quick_sale"


def test_refused_analytics_still_sync_the_orders_and_save_no_sessions():
    def api(req):
        if "StoreSessions" in json.loads(req.content)["query"]:
            return httpx.Response(200, json={"errors": [{"message": "Access denied for shopifyqlQuery field",
                                                         "extensions": {"code": "ACCESS_DENIED"}}]})
        return shopify_api(req)
    fake = FakePostgrest(source("shopify", config={"shop": "acme-test.myshopify.com"}))
    result, _ = run(fake, api, since=date(2026, 11, 1), until=date(2026, 11, 30))
    assert result.status == "success" and result.stats["sessions_unavailable"] == 1 and result.stats["orders_new"] == 3
    assert "connector_ingest_sessions" not in [c[0] for c in fake.calls]


def test_a_query_shopify_cannot_parse_saves_no_sessions():
    def api(req):
        if "StoreSessions" in json.loads(req.content)["query"]:
            return httpx.Response(200, json={"data": {"shopifyqlQuery": {"tableData": None,
                                                                         "parseErrors": ["unknown column"]}}})
        return shopify_api(req)
    fake = FakePostgrest(source("shopify", config={"shop": "acme-test.myshopify.com"}))
    result, _ = run(fake, api, since=date(2026, 11, 1), until=date(2026, 11, 30))
    assert result.status == "success" and result.stats["sessions_unavailable"] == 1
    assert "connector_ingest_sessions" not in [c[0] for c in fake.calls]


def test_a_database_without_store_sessions_still_saves_everything_else():
    fake = FakePostgrest(source("shopify", config={"shop": "acme-test.myshopify.com"}))
    fake.sessions_missing = True
    result, _ = run(fake, shopify_api, since=date(2026, 11, 1), until=date(2026, 11, 30))
    assert result.status == "success" and result.stats["sessions_not_saved"] == 2 and result.stats["extras_new"] == 2


@pytest.mark.parametrize(("status", "stats"), [(200, {"quotes_asked": 1, "shipping_estimated": 3}), (503, {"quotes_failed": 1})])
def test_shadowfax_shipping_is_estimated_and_never_fails_the_sync(status, stats):
    saved = []

    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path.endswith("connector_estimates_due"):
            return httpx.Response(200, json=[{"pincode": "110001", "parcels": 3}])
        if req.url.path.endswith("connector_save_estimates"):
            saved.append(json.loads(req.content)["p_quotes"])
            return httpx.Response(200, json=3)
        if req.url.host == "dale.shadowfax.in":
            return httpx.Response(status, json={"message": "Success", "shipping_rate": "59.00", "gst": "10.62"})
        return db(req)

    db = FakePostgrest(source("shadowfax", config={"pickup_pincode": "560001", "parcel_weight_kg": 0.5}))
    http = Recorder(handler).client()
    r = sync(Supabase("https://p.supabase.co", SERVICE_KEY, http, sleep=lambda _s: None), http, SOURCE_ID,
             env={"TEST_SOURCE_SECRET": "t"}, sleep=lambda _s: None)
    assert r.status == "success" and stats.items() <= r.stats.items()
    assert saved == ([[{"pincode": "110001", "amount_minor": 5900}]] if status == 200 else [])
