from __future__ import annotations

import base64

import httpx
import pytest

from app.connectors import ConnectorError
from app.connectors.base import RawRecord
from app.connectors.razorpay import RazorpayConnector


def settlement(i: int, **kw):
    s = {"id": f"setl_{i:04d}", "entity": "settlement", "amount": 97640, "status": "processed",
         "fees": 2360, "tax": 360, "utr": f"UTR{i:06d}", "created_at": 1763700000}  # 2025-11-21 10:10 IST
    s.update(kw)
    return s


def test_fetch_pages_with_basic_auth(make_ctx):
    def handler(req: httpx.Request) -> httpx.Response:
        skip = int(req.url.params["skip"])
        n = 100 if skip == 0 else 3
        return httpx.Response(200, json={"entity": "collection", "count": n,
                                         "items": [settlement(skip + i) for i in range(n)]})
    ctx = make_ctx(secret="rzp_live_KEY:SECRETVALUE", handler=handler)
    records = RazorpayConnector().fetch(ctx)
    assert len(records) == 103
    first, second = ctx.recorder.requests
    assert first.headers["Authorization"] == "Basic " + base64.b64encode(b"rzp_live_KEY:SECRETVALUE").decode()
    assert first.url.params["from"] == "1793471400"  # 2026-11-01 00:00 IST = 2026-10-31 18:30 UTC
    assert first.url.params["count"] == "100" and second.url.params["skip"] == "100"


def test_secret_shape_is_checked(make_ctx):
    with pytest.raises(ConnectorError) as e:
        RazorpayConnector().fetch(make_ctx(secret="only-a-key"))
    assert e.value.code == "config"


def test_default_books_only_the_fee(make_ctx):
    batch = RazorpayConnector().normalize([RawRecord("setl_0001", settlement(1))], make_ctx())
    [fee] = batch.transactions
    assert fee["category_key"] == "payment_gateway_fees" and fee["amount_minor"] == 2360 and fee["direction"] == "out"


def test_record_gross_books_gross_and_fees(make_ctx):
    ctx = make_ctx({"record_gross": True})
    batch = RazorpayConnector().normalize([
        RawRecord("setl_0001", settlement(1)),
        RawRecord("setl_0002", settlement(2, status="created")),
        RawRecord("setl_0003", settlement(3, fees=0, tax=0)),
    ], ctx)
    assert len(batch.raw) == 3, "every payload is kept, processed or not"
    gross, fee, gross3 = batch.transactions
    assert gross["direction"] == "in" and gross["amount_minor"] == 100000 and gross["category_key"] == "product_sales"
    assert fee["direction"] == "out" and fee["amount_minor"] == 2360 and fee["category_key"] == "payment_gateway_fees"
    assert gross["occurred_on"] == fee["occurred_on"] == "2025-11-21"
    assert gross["dedupe_key"] == "razorpay:setl_0001:gross" and fee["dedupe_key"] == "razorpay:setl_0001:fees"
    assert fee["external_ref"] == "UTR000001" and fee["attributes"]["gst_on_fees_minor"] == 360
    assert gross3["amount_minor"] == 97640, "no fee line when there is no fee"


def test_csv_report_in_rupees(make_ctx):
    csv = ("settlement_id,amount,fees,tax,utr,created_at,status\n"
           "setl_X1,976.40,23.60,3.60,UTR9,21/11/2026 10:10:00,processed\n")
    c = RazorpayConnector()
    ctx = make_ctx()
    batch = c.normalize(c.parse_csv(csv, ctx), ctx)
    [fee] = batch.transactions
    assert fee["amount_minor"] == 2360 and fee["occurred_on"] == "2026-11-21" and fee["external_ref"] == "UTR9"
