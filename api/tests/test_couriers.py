from __future__ import annotations

import json

import httpx
import pytest

from app.connectors import ConnectorError
from app.connectors.base import RawRecord
from app.connectors.courier_csv import courier_status
from app.connectors.delhivery import DelhiveryConnector
from app.connectors.shadowfax import ShadowfaxConnector
from app.connectors.velocity import VelocityConnector
from tests.conftest import fixture

AWBS = ["84161310011340", "84161310011341", "84161310011342"]


@pytest.mark.parametrize("text, ours", [
    ("delivered", "delivered"), ("DELIVERED", "delivered"), ("Undelivered", "in_transit"),
    ("rto_in_transit", "rto"), ("rto_delivered", "rto"), ("RTO", "rto"), ("rto_lost", "lost"),
    ("rto_cancelled", "in_transit"), ("return_in_transit", None), ("lost", "lost"),
    ("cancelled", "cancelled"), ("rejected", "cancelled"), ("pending", "created"),
    ("ready_for_pickup", "created"), ("Manifested", "created"), ("out_for_delivery", "in_transit"),
    ("ndr_raised", "in_transit"), (None, None), ("", None),
])
def test_status_words(text, ours):
    assert courier_status(text) == ours


def velocity_handler(req: httpx.Request) -> httpx.Response:
    awbs = json.loads(req.content)["awbs"]
    if req.url.path.endswith("/order-tracking"):
        return httpx.Response(200, json=fixture("velocity_tracking.json"))
    if req.url.path.endswith("/shipping-charges"):
        return httpx.Response(200, json={"data": [
            {"tracking_number": AWBS[0], "charges": [
                {"event_type": "shipment_debit", "transaction_type": "debit", "amount_without_gst": 62.5, "amount_with_gst": 73.75},
                {"event_type": "platform_fee", "transaction_type": "debit", "amount_without_gst": 5, "amount_with_gst": 5.9},
                {"event_type": "weight_discrepancy_refund", "transaction_type": "credit", "amount_without_gst": 2.5, "amount_with_gst": 2.95}]},
            {"tracking_number": AWBS[1], "charges": [
                {"event_type": "shipment_debit", "transaction_type": "debit", "amount_without_gst": 55, "amount_with_gst": 64.9},
                {"event_type": "rto_debit", "transaction_type": "debit", "amount_without_gst": 50, "amount_with_gst": 59}]},
            {"tracking_number": "UNKNOWN", "error": "AWB not found"}]})
    if req.url.path.endswith("/cod-remittance"):
        assert awbs == AWBS
        return httpx.Response(200, json={"data": [
            {"tracking_number": AWBS[0], "delivery_date": "2026-11-24", "cod_amount": 1129, "remittance_date": "2026-12-01", "utr_no": "UTRV1"},
            {"tracking_number": AWBS[1], "error": "prepaid order"}]})
    return httpx.Response(404)


def test_velocity_tracking_charges_and_cod(make_ctx):
    ctx = make_ctx(secret="vel-key", handler=velocity_handler, open_awbs=AWBS,
                   awb_courier={AWBS[0]: "velocity", AWBS[1]: "delhivery"})
    c = VelocityConnector()
    records = c.fetch(ctx)
    assert {r.external_id.split(":")[0] for r in records} == {"tracking", "charges", "cod"}
    req = ctx.recorder.requests[0]
    assert str(req.url) == "https://shazam.velocity.in/custom/api/v1/order-tracking"
    assert req.headers["Authorization"] == "Bearer vel-key"

    by_awb = {s["awb"]: s for s in c.normalize(records, ctx).shipments}
    s0, s1, s2 = by_awb[AWBS[0]], by_awb[AWBS[1]], by_awb[AWBS[2]]
    assert s0 == {"courier": "velocity", "awb": AWBS[0], "status": "delivered", "order_external_id": "1001",
                  "shipped_at": "2026-11-21T16:20:31+05:30", "delivered_at": "2026-11-24T13:05:00+05:30",
                  "freight_minor": 6500, "cod_amount_minor": 112900, "cod_remitted_at": "2026-12-01T00:00:00+05:30"}
    assert s1["status"] == "rto" and s1["freight_minor"] == 5500 and s1["rto_charge_minor"] == 5000
    assert s1["courier"] == "delhivery", "written back under the courier the shipment is stored with"
    assert "status" not in s2, "a customer return after delivery leaves the shipment status alone"


def test_velocity_gst_and_raw_auth(make_ctx):
    ctx = make_ctx({"include_gst": True, "auth_scheme": "raw"}, secret="vel-key", handler=velocity_handler, open_awbs=AWBS)
    c = VelocityConnector()
    by_awb = {s["awb"]: s for s in c.normalize(c.fetch(ctx), ctx).shipments}
    assert by_awb[AWBS[0]]["freight_minor"] == 7670  # 73.75 + 5.90 - 2.95
    assert ctx.recorder.requests[0].headers["Authorization"] == "vel-key"


def test_velocity_batches_of_50(make_ctx):
    many = [f"AWB{i:05d}" for i in range(120)]
    seen = []

    def handler(req):
        body = json.loads(req.content)
        seen.append((req.url.path.rsplit("/", 1)[1], len(body["awbs"])))
        return httpx.Response(200, json={"result": {}} if "tracking" in req.url.path else {"data": []})
    waits: list[float] = []
    VelocityConnector().fetch(make_ctx(handler=handler, open_awbs=many, sleep=waits.append))
    assert seen == [("order-tracking", 50), ("order-tracking", 50), ("order-tracking", 20),
                    ("shipping-charges", 100), ("shipping-charges", 20), ("cod-remittance", 100), ("cod-remittance", 20)]
    # paced to Velocity's limits: 6 s between tracking calls, 12 s between finance calls (one shared budget)
    assert waits == [6.0, 6.0, 12.0, 12.0, 12.0]
    waits.clear()
    VelocityConnector().fetch(make_ctx({"tracking_interval_seconds": 1, "finance_interval_seconds": 2},
                                       handler=handler, open_awbs=many[:60], sleep=waits.append))
    assert waits == [1.0, 2.0], "two tracking calls, one charges and one COD call"


def test_no_open_awbs_means_no_calls(make_ctx):
    ctx = make_ctx(open_awbs=[])
    assert VelocityConnector().fetch(ctx) == [] and ctx.recorder.requests == []


def test_delhivery(make_ctx):
    def handler(req):
        assert req.url.params["waybill"] == "D1,D2,D3" and req.headers["Authorization"] == "Token dl-token"
        return httpx.Response(200, json={"ShipmentData": [
            {"Shipment": {"AWB": "D1", "ReferenceNo": "#1001", "PickUpDate": "2026-11-21T10:00:00",
                          "Status": {"Status": "Delivered", "StatusType": "DL", "StatusDateTime": "2026-11-24T12:00:00"},
                          "CODAmount": 0}},
            {"Shipment": {"AWB": "D2", "ReferenceNo": "1002", "PickUpDate": "2026-11-22T10:00:00",
                          "Status": {"Status": "In Transit", "StatusType": "RT", "StatusDateTime": "2026-11-25T12:00:00"},
                          "CODAmount": 1129.0}},
            {"Shipment": {"AWB": "D3", "Status": {"Status": "RTO", "StatusType": "DL"}}}]})
    ctx = make_ctx(secret="dl-token", handler=handler, open_awbs=["D1", "D2", "D3"])
    c = DelhiveryConnector()
    by_awb = {s["awb"]: s for s in c.normalize(c.fetch(ctx), ctx).shipments}
    assert by_awb["D1"]["status"] == "delivered" and by_awb["D1"]["delivered_at"] == "2026-11-24T12:00:00+05:30"
    assert "cod_amount_minor" not in by_awb["D1"]
    assert by_awb["D2"]["status"] == "rto" and by_awb["D2"]["cod_amount_minor"] == 112900
    assert by_awb["D3"]["status"] == "rto" and by_awb["D3"]["courier"] == "delhivery"


def test_shadowfax_needs_its_endpoint(make_ctx):
    with pytest.raises(ConnectorError) as e:
        ShadowfaxConnector().fetch(make_ctx(open_awbs=["S1"]))
    assert e.value.code == "config"


def test_shadowfax_per_awb_url_and_field_mapping(make_ctx):
    def handler(req):
        assert req.url.path == "/track/SF1/" and req.headers["Authorization"] == "Token sf"
        return httpx.Response(200, json={"data": {"order": {"id": "1001"}, "current_status": "Delivered",
                                                  "pickup": "21/11/2026 10:00", "delivered_on": "24/11/2026 12:00"}})
    cfg = {"base_url": "https://sfx.test/track/{awb}/",
           "fields": {"order": "order.id", "status": "current_status", "shipped_at": "pickup", "delivered_at": "delivered_on"}}
    ctx = make_ctx(cfg, secret="sf", handler=handler, open_awbs=["SF1"])
    c = ShadowfaxConnector()
    [s] = c.normalize(c.fetch(ctx), ctx).shipments
    assert s == {"courier": "shadowfax", "awb": "SF1", "status": "delivered", "order_external_id": "1001",
                 "shipped_at": "2026-11-21T10:00:00+05:30", "delivered_at": "2026-11-24T12:00:00+05:30"}


def test_courier_csv_fallback(make_ctx):
    csv = ("Waybill,Order ID,Status,Pickup Date,Total Freight,RTO Charges,COD Amount,Remittance Date\n"
           "SF1,#1001,Delivered,21/11/2026,\"1,062.50\",,1129,01/12/2026\n"
           "SF2,1002,RTO Delivered,22/11/2026,55,50,,\n"
           ",,,,,,,\n")
    ctx = make_ctx({"csv_columns": {"freight": "Total Freight"}})
    c = ShadowfaxConnector()
    records = c.parse_csv(csv, ctx)
    assert [r.external_id for r in records] == ["csv:shadowfax:SF1", "csv:shadowfax:SF2"]
    s1, s2 = c.normalize(records, ctx).shipments
    assert s1["freight_minor"] == 106250 and s1["cod_amount_minor"] == 112900 and s1["order_external_id"] == "#1001"
    assert s1["cod_remitted_at"] == "2026-12-01T00:00:00+05:30" and s1["status"] == "delivered"
    assert s2["status"] == "rto" and s2["rto_charge_minor"] == 5000 and "cod_amount_minor" not in s2
    with pytest.raises(ConnectorError):
        c.parse_csv("Order,Total\n1,2\n", ctx)


def test_courier_csv_negative_freight_is_refused(make_ctx):
    c = DelhiveryConnector()
    ctx = make_ctx()
    with pytest.raises(ConnectorError):
        c.normalize(c.parse_csv("AWB,Freight\nD1,-5\n", ctx), ctx)


def test_unknown_velocity_record(make_ctx):
    with pytest.raises(ConnectorError):
        VelocityConnector().normalize([RawRecord("weird:1", {})], make_ctx())
