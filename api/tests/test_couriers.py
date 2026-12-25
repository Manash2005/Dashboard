from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta

import httpx
import pytest

from app.connectors import ConnectorError
from app.connectors.base import RawRecord
from app.connectors.courier_csv import courier_status
from app.connectors.delhivery import DelhiveryConnector
from app.connectors.shadowfax import STATUS as SHADOWFAX_STATUS
from app.connectors.shadowfax import ShadowfaxConnector
from app.connectors.velocity import VelocityConnector
from tests.conftest import fixture

AWBS = ["84161310011340", "84161310011341", "84161310011342"]
NOON = datetime(2026, 11, 30, 6, 30, tzinfo=UTC)   # the last day of make_ctx's range, in IST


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


CONSIGNEE = {"name": "Asha Rao", "phone": "9999900000", "city": "Pune", "zip": "411001"}


def listed(awb: str, status: str, order: str = "#1001", **kw) -> dict:
    """One shipment as POST /shipments returns it (docs: Order Details API, Forward)."""
    a = {"tracking_number": awb, "status": status, "sub_status": None, "created_at": "2026-11-21T10:00:00Z",
         "warehouse_id": "w1", "total_price": 1129.0, "cod_amount": 0.0, "is_cod": False, "zone": "zone_a",
         "carrier": {"id": 12, "name": "Delhivery"}, "shipping_address": CONSIGNEE,
         "order": {"id": "o1", "display_id": order, "external_id": "5001", "channel": "shopify", "store_name": "Acme"},
         "items": [{"name": "Mala", "sku": "RM-5", "quantity": 1}], "shipment_milestones": [], "tracking_details": []}
    return {"id": awb, "type": "shipment", "attributes": {**a, **kw}}


def velocity_handler(req: httpx.Request, shipments: list[dict] = ()) -> httpx.Response:
    body = json.loads(req.content)
    if req.url.path.endswith("/shipments"):
        page = list(shipments)[(body["page"] - 1) * body["per_page"]:body["page"] * body["per_page"]]
        return httpx.Response(200, json={"data": page, "meta": {"current_page": body["page"], "per_page": body["per_page"],
                                                                "total": len(shipments)}})
    awbs = body["awbs"]
    if req.url.path.endswith("/order-tracking"):
        return httpx.Response(200, json=fixture("velocity_tracking.json"))
    if req.url.path.endswith("/shipping-charges"):
        rows = [
            {"tracking_number": AWBS[0], "charges": [
                {"event_type": "shipment_debit", "transaction_type": "debit", "amount_without_gst": 62.5, "amount_with_gst": 73.75},
                {"event_type": "platform_fee", "transaction_type": "debit", "amount_without_gst": 5, "amount_with_gst": 5.9},
                {"event_type": "rto_risk_service_charge", "transaction_type": "debit", "amount_without_gst": 1, "amount_with_gst": 1.18},
                {"event_type": "weight_discrepancy_refund", "transaction_type": "credit", "amount_without_gst": 2.5, "amount_with_gst": 2.95}]},
            {"tracking_number": AWBS[1], "charges": [
                {"event_type": "shipment_debit", "transaction_type": "debit", "amount_without_gst": 55, "amount_with_gst": 64.9},
                {"event_type": "rto_debit", "transaction_type": "debit", "amount_without_gst": 50, "amount_with_gst": 59}]},
            {"tracking_number": AWBS[2], "charges": []}]
        return httpx.Response(200, json={"data": [r for r in rows if r["tracking_number"] in awbs]
                                         + [{"tracking_number": "UNKNOWN", "error": "AWB UNKNOWN does not exist in your account."}]})
    if req.url.path.endswith("/cod-remittance"):
        rows = [
            {"tracking_number": AWBS[0], "delivery_date": "2026-11-24", "cod_amount": 1129, "remittance_date": "2026-12-01", "utr_no": "UTRV1"},
            {"tracking_number": AWBS[1], "error": f"AWB {AWBS[1]} is a prepaid order."},
            {"tracking_number": AWBS[2], "delivery_date": "2026-11-28", "cod_amount": 500, "remittance_date": "2026-12-05", "utr_no": None}]
        return httpx.Response(200, json={"data": [r for r in rows if r["tracking_number"] in awbs]})
    return httpx.Response(404)


def paths(ctx) -> list[str]:
    return [r.url.path.rsplit("/", 1)[1] for r in ctx.recorder.requests]


def synced(ctx) -> dict[str, dict]:
    c = VelocityConnector()
    return {s["awb"]: s for s in c.normalize(c.fetch(ctx), ctx).shipments}


def test_velocity_finds_shipments_nobody_listed(make_ctx):
    """Plug and play: no AWB is known, no courier alias set, and everything still arrives."""
    shipments = [
        listed(AWBS[0], "delivered", is_cod=True, cod_amount=1129.0, shipment_milestones=[
            {"milestone": "ready_for_pickup", "milestone_at": "2026-11-21T10:35:00Z"},
            {"milestone": "in_transit", "milestone_at": "2026-11-21T14:00:00Z"},
            {"milestone": "delivered", "milestone_at": "2026-11-24T07:35:00Z"}]),
        listed(AWBS[1], "rto_in_transit", "#1002", tracking_details=[
            {"id": 1, "status": "in_transit", "last_location": "Delhi Hub", "event_date_time": "2026-11-22T04:00:00Z"}]),
        listed(AWBS[2], "in_transit", "#1003", is_cod=True, cod_amount=500.0),
        listed("NEW1", "pending", "#1004"),
        {"id": "x", "type": "shipment", "attributes": {"tracking_number": None, "status": "pending"}},
    ]
    ctx = make_ctx(secret="vel-key", handler=lambda r: velocity_handler(r, shipments))
    by_awb = synced(ctx)
    assert paths(ctx) == ["shipments", "shipping-charges", "cod-remittance"], "one list answers what tracking would"
    first = ctx.recorder.requests[0]
    assert str(first.url) == "https://shazam.velocity.in/custom/api/v1/shipments"
    assert first.headers["Authorization"] == "Bearer vel-key"
    body = json.loads(first.content)
    assert (body["start_time"], body["end_time"]) == (1790793000, 1796063399), "1 Oct to 30 Nov, whole IST days"
    assert json.loads(ctx.recorder.requests[1].content)["awbs"] == AWBS, "no charges for a parcel not picked up"
    assert json.loads(ctx.recorder.requests[2].content)["awbs"] == [AWBS[0], AWBS[2]], "COD parcels only, not the RTO"

    assert by_awb[AWBS[0]] == {
        "courier": "velocity", "awb": AWBS[0], "status": "delivered", "order_external_id": "#1001",
        "shipped_at": "2026-11-21T14:00:00+00:00", "delivered_at": "2026-11-24T07:35:00+00:00",
        "freight_minor": 6600, "cod_amount_minor": 112900, "cod_remitted_at": "2026-12-01T00:00:00+05:30"}
    assert by_awb[AWBS[1]]["status"] == "rto" and by_awb[AWBS[1]]["shipped_at"] == "2026-11-22T04:00:00+00:00"
    assert by_awb[AWBS[1]]["freight_minor"] == 5500 and by_awb[AWBS[1]]["rto_charge_minor"] == 5000
    assert by_awb[AWBS[1]]["cod_amount_minor"] == 0, "prepaid"
    s2 = by_awb[AWBS[2]]
    assert "freight_minor" not in s2, "not billed yet is not the same as free"
    assert "cod_remitted_at" not in s2, "a planned remittance date without a UTR is not a remittance"
    assert s2["shipped_at"] == "2026-11-21T10:00:00+00:00", "no scan yet: the day it was booked"
    assert by_awb["NEW1"]["status"] == "created" and "shipped_at" not in by_awb["NEW1"]
    assert len(by_awb) == 4 and ctx.notes["shipments_listed"] == 4


def test_velocity_never_stores_customer_details(make_ctx):
    ctx = make_ctx(handler=lambda r: velocity_handler(r, [listed(AWBS[0], "delivered")]), open_awbs=[AWBS[1]])
    c = VelocityConnector()
    kept = json.dumps([r.payload for r in c.normalize(c.fetch(ctx), ctx).raw], default=str)
    assert "tracking:" not in kept and AWBS[1] in kept
    for private in ("Asha", "9999900000", "411001", "consignee_name", "delivered_to", "total_price"):
        assert private not in kept


def test_velocity_joins_the_shipment_the_store_recorded(make_ctx):
    stored = {AWBS[0]: {"awb": AWBS[0], "courier": "delhivery", "order_id": "o-uuid", "status": "in_transit"}}
    ctx = make_ctx(handler=lambda r: velocity_handler(r, [listed(AWBS[0], "delivered", "MANUAL-7")]),
                   stored=stored, awb_courier={AWBS[0]: "delhivery"})
    s = synced(ctx)[AWBS[0]]
    assert s["courier"] == "delhivery", "written back under the courier the shipment is stored with"
    assert "order_external_id" not in s, "the store's own link to its order wins"


@pytest.mark.parametrize("row, last, charges, cod", [
    ({"status": "delivered", "freight_minor": 6600, "cod_remitted_at": "2026-11-28"}, NOON, False, False),  # settled
    ({"status": "delivered", "freight_minor": 6600, "cod_remitted_at": None}, NOON, False, True),   # money still out
    ({"status": "delivered", "freight_minor": None, "cod_remitted_at": None}, NOON, True, True),    # not billed yet
    ({"status": "in_transit", "freight_minor": 6600, "cod_remitted_at": None}, NOON, True, True),   # just delivered
    ({"status": "delivered", "freight_minor": 6600, "cod_remitted_at": "2026-11-28"}, NOON - timedelta(days=1), True, False),
])
def test_velocity_asks_for_money_only_when_it_can_change(make_ctx, row, last, charges, cod):
    ctx = make_ctx(handler=lambda r: velocity_handler(r, [listed(AWBS[0], "delivered", is_cod=True, cod_amount=1129.0)]),
                   stored={AWBS[0]: row}, changed_since=last)
    synced(ctx)
    assert ("shipping-charges" in paths(ctx), "cod-remittance" in paths(ctx)) == (charges, cod)


def test_velocity_reads_every_page_and_splits_huge_ranges(make_ctx):
    many = [listed(f"V{i:04d}", "pending") for i in range(250)]
    ctx = make_ctx(handler=lambda r: velocity_handler(r, many))
    assert len(synced(ctx)) == 250 and paths(ctx) == ["shipments"] * 3

    asked: list[tuple[int, int]] = []

    def busy(req):  # 12,000 in the whole range, fewer than 10,000 in each half
        b = json.loads(req.content)
        asked.append((b["start_time"], b["end_time"]))
        total = 12000 if len(asked) == 1 else 1
        return httpx.Response(200, json={"data": [listed(f"H{len(asked)}", "pending")], "meta": {"total": total}})
    ctx = make_ctx(handler=busy)
    assert set(synced(ctx)) == {"H2", "H3"}
    whole, left, right = asked
    assert left[0] == whole[0] and right[1] == whole[1] and right[0] == left[1] + 1, "no gap and no overlap"


def test_velocity_tracks_what_the_list_leaves_out(make_ctx):
    ctx = make_ctx({"include_gst": True}, secret="vel-key", handler=velocity_handler, open_awbs=AWBS,
                   awb_courier={AWBS[0]: "velocity", AWBS[1]: "delhivery"})
    by_awb = synced(ctx)
    assert paths(ctx) == ["shipments", "order-tracking", "shipping-charges", "cod-remittance"]
    assert all(r.headers["Authorization"] == "Bearer vel-key" for r in ctx.recorder.requests)
    s0, s1, s2 = (by_awb[a] for a in AWBS)
    assert s0 == {"courier": "velocity", "awb": AWBS[0], "status": "delivered", "order_external_id": "1001",
                  "shipped_at": "2026-11-21T16:20:31+05:30", "delivered_at": "2026-11-24T13:05:00+05:30",
                  "freight_minor": 7788,  # 73.75 + 5.90 + 1.18 - 2.95
                  "cod_amount_minor": 112900, "cod_remitted_at": "2026-12-01T00:00:00+05:30"}
    assert s1["status"] == "rto" and s1["courier"] == "delhivery"
    assert "status" not in s2, "a customer return after delivery leaves the shipment status alone"


def test_velocity_is_paced_to_its_limits(make_ctx):
    many = [f"AWB{i:05d}" for i in range(120)]
    seen = []

    def handler(req):
        body = json.loads(req.content)
        if req.url.path.endswith("/shipments"):
            return httpx.Response(200, json={"data": [], "meta": {"total": 0}})
        seen.append((req.url.path.rsplit("/", 1)[1], len(body["awbs"])))
        if "tracking" in req.url.path:
            return httpx.Response(200, json={"result": {a: {"tracking_data": {"shipment_status": "in_transit"}} for a in body["awbs"]}})
        return httpx.Response(200, json={"data": []})
    waits: list[float] = []
    VelocityConnector().fetch(make_ctx(handler=handler, open_awbs=many, sleep=waits.append))
    assert seen == [("order-tracking", 50), ("order-tracking", 50), ("order-tracking", 20),
                    ("shipping-charges", 100), ("shipping-charges", 20), ("cod-remittance", 100), ("cod-remittance", 20)]
    assert waits == [3.0, 3.0, 12.0, 12.0, 12.0]  # 24 tracking calls a minute, 5 finance calls a minute


@pytest.mark.parametrize("connector, awbs", [(VelocityConnector, []), (ShadowfaxConnector, ["SF1"])])
def test_an_expired_key_asks_the_founder_to_reconnect(make_ctx, connector, awbs):
    flagged = []
    ctx = make_ctx(handler=lambda r: httpx.Response(401, json={"message": "Unauthorized"}), open_awbs=awbs, secret="old-key",
                   needs_reauth=lambda: flagged.append(True))
    with pytest.raises(ConnectorError) as e:
        connector().fetch(ctx)
    assert e.value.code == "reauth_required" and flagged == [True] and "old-key" not in e.value.message

    ctx = make_ctx(handler=lambda r: httpx.Response(403), open_awbs=awbs, needs_reauth=lambda: flagged.append(True))
    with pytest.raises(ConnectorError) as e:
        connector().fetch(ctx)
    assert e.value.code == "auth" and flagged == [True], "a 403 may be a firewall: keep the key and try again"


def test_velocity_unexpected_list_fails_loudly(make_ctx):
    with pytest.raises(ConnectorError) as e:
        VelocityConnector().fetch(make_ctx(handler=lambda r: httpx.Response(200, json={"message": "ok"})))
    assert e.value.code == "bad_response"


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


def sfx(awb: str, status: str, **kw) -> dict:
    """One order as POST /v4/clients/bulk_track/ returns it."""
    return {"id": 1, "client_name": "Acme", "client_order_id": "#1001", "awb_number": awb, "product_value": 1129,
            "cod_amount": 0, "payment_mode": "prepaid", "order_date": "2026-11-21", "status": status,
            "status_display": status, "delivery_details": CONSIGNEE, "tracking_details": [], **kw}


def test_shadowfax_status_cod_and_dates(make_ctx):
    def event(at, sid):
        return {"created": at, "location": "Pune", "status_id": sid, "status": sid.upper(), "remarks": "Asha Rao", "awb_number": "SF1"}

    def handler(req):
        assert str(req.url) == "https://dale.shadowfax.in/api/v4/clients/bulk_track/"
        assert req.method == "POST" and req.headers["Authorization"] == "Token sf-token"
        assert json.loads(req.content) == {"awb_numbers": ["SF1", "SF2", "SF3", "SF9"]}
        return httpx.Response(200, json={"message": "Success", "data": [  # SF9 is not this account's: left out
            sfx("SF1", "delivered", payment_mode="cod", cod_amount=1129.5, tracking_details=[
                event("2026-11-21T05:00:00Z", "new"), event("2026-11-21T10:00:00Z", "picked"),
                event("2026-11-22T03:00:00Z", "recd_at_fwd_hub"), event("2026-11-24T06:30:00Z", "delivered")]),
            sfx("SF2", "rts_in_process"), sfx("SF3", "a_status_added_next_year")]})
    ctx = make_ctx(secret="sf-token", handler=handler, open_awbs=["SF1", "SF2", "SF3", "SF9"],
                   stored={"SF2": {"order_id": "o-uuid"}}, awb_courier={"SF3": "other"})
    c = ShadowfaxConnector()
    batch = c.normalize(c.fetch(ctx), ctx)
    s1, s2, s3 = batch.shipments
    assert s1 == {"courier": "shadowfax", "awb": "SF1", "status": "delivered", "order_external_id": "#1001",
                  "shipped_at": "2026-11-21T10:00:00+00:00", "delivered_at": "2026-11-24T06:30:00+00:00", "cod_amount_minor": 112950}
    assert s2 == {"courier": "shadowfax", "awb": "SF2", "status": "rto", "cod_amount_minor": 0}
    assert "status" not in s3 and s3["courier"] == "other"
    assert ctx.notes == {"awbs_asked": 4, "awbs_found": 3}
    kept = json.dumps([r.payload for r in batch.raw], default=str)
    assert "Asha" not in kept and "99999" not in kept


def test_shadowfax_batches_and_staging(make_ctx):
    sizes = []

    def handler(req):
        assert req.url.host == "dale.staging.shadowfax.in"
        sizes.append(len(json.loads(req.content)["awb_numbers"]))
        return httpx.Response(200, json={"message": "Success", "data": []})
    ctx = make_ctx({"staging": True}, handler=handler, open_awbs=[f"SF{i}" for i in range(120)])
    assert ShadowfaxConnector().fetch(ctx) == [] and sizes == [50, 50, 20]
    assert ShadowfaxConnector().fetch(make_ctx(open_awbs=[])) == [], "nothing to track: no call"


@pytest.mark.parametrize("status, ours", [
    ("new", "created"), ("ofp", "created"), ("picked", "in_transit"), ("ofd", "in_transit"), ("nc", "in_transit"),
    ("delivered", "delivered"), ("cancelled_by_customer", "cancelled"), ("rts", "rto"), ("rto_d", "rto"),
    ("rts_nd", "rto"), ("lost", "lost")])
def test_shadowfax_statuses(status, ours):
    assert SHADOWFAX_STATUS[status] == ours
    assert len(SHADOWFAX_STATUS) == 35, "every status in Shadowfax's docs"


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


def test_shadowfax_quotes_shipping_by_pincode(make_ctx):
    def handler(req):
        assert str(req.url) == "https://dale.shadowfax.in/api/v1/clients/rate_calculator/"
        body = json.loads(req.content)
        assert (body["origin_pincode"], body["weight"], body["service"]) == (560001, 0.5, "forward")
        if body["destination_pincode"] == 110001:
            return httpx.Response(200, json={"message": "Success", "zone": "CD", "shipping_rate": "59.00", "gst": "10.62"})
        if body["destination_pincode"] == 999999:
            return httpx.Response(400, json={"message": "bad pincode"})
        return httpx.Response(200, json={"message": "Rate not available", "zone": None, "shipping_rate": None, "gst": None})

    ctx = make_ctx({"pickup_pincode": "560001", "parcel_weight_kg": 0.5}, handler=handler)
    assert ShadowfaxConnector().quotes(ctx, ["110001", "999999", "744301"]) == [{"pincode": "110001", "amount_minor": 5900}]
