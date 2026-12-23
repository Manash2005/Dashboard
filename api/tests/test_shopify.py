from __future__ import annotations

import json

import httpx
import pytest

from app.connectors import ConnectorError
from app.connectors.shopify import ShopifyConnector, courier_key, sales_channel
from tests.conftest import fixture

CONFIG = {"shop": "acme-test.myshopify.com"}
UNIT_COSTS = {"gid://shopify/ProductVariant/1": "210.50", "gid://shopify/ProductVariant/2": "99.00",
              "gid://shopify/ProductVariant/9": None}


def variant_nodes(ids):
    return [{"id": i, "inventoryItem": {"unitCost": None if UNIT_COSTS.get(i) is None
                                         else {"amount": UNIT_COSTS[i], "currencyCode": "INR"}}} for i in ids]


def pages_handler(throttle_first: bool = False):
    state = {"throttled": not throttle_first}

    def handler(req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content)
        if not state["throttled"]:
            state["throttled"] = True
            return httpx.Response(200, json={"errors": [{"message": "Throttled", "extensions": {"code": "THROTTLED"}}]})
        if "VariantCosts" in body["query"]:
            return httpx.Response(200, json={"data": {"nodes": variant_nodes(body["variables"]["ids"])}})
        page = "shopify_orders_page2.json" if body["variables"]["after"] == "CURSOR1" else "shopify_orders_page1.json"
        return httpx.Response(200, json=fixture(page))
    return handler


def test_fetch_pages_through_orders_and_retries_throttling(make_ctx):
    waits: list[float] = []
    ctx = make_ctx(CONFIG, secret="shpat_test", handler=pages_handler(throttle_first=True), sleep=waits.append)
    records = ShopifyConnector().fetch(ctx)
    assert [r.external_id for r in records] == [f"gid://shopify/Order/{n}" for n in (5001, 5002, 5003, 5004)] + [
        f"gid://shopify/ProductVariant/{n}" for n in (1, 2, 9)]
    reqs = ctx.recorder.requests
    assert len(reqs) == 4 and waits == [2.0], "throttled, page 1, page 2, one unit-cost query"
    assert str(reqs[0].url) == "https://acme-test.myshopify.com/admin/api/2026-10/graphql.json"
    assert reqs[0].headers["X-Shopify-Access-Token"] == "shpat_test"
    v = json.loads(reqs[1].content)["variables"]
    assert v["query"] == "updated_at:>='2026-10-31' AND updated_at:<='2026-12-01'"
    assert v["first"] == 10


def test_query_stays_within_shopifys_cost_limit():
    from app.connectors import shopify
    # nested `first` values multiply; keep orders x line items well under 1,000 points
    assert shopify.PAGE_SIZE * shopify.LINE_ITEMS <= 250
    assert "lineItems(first: 25)" in shopify.ORDERS_QUERY and "inventoryItem" not in shopify.ORDERS_QUERY
    assert "pageInfo { hasNextPage }" in shopify.ORDERS_QUERY


def test_throttle_waits_for_the_bucket_to_refill():
    from app.connectors.shopify import _throttle_wait
    payload = {"errors": [{"extensions": {"code": "THROTTLED"}}], "extensions": {"cost": {
        "requestedQueryCost": 852, "throttleStatus": {"maximumAvailable": 2000, "currentlyAvailable": 152, "restoreRate": 100}}}}
    assert _throttle_wait(payload) == 8.0  # (852 - 152) / 100 + 1
    assert _throttle_wait({"errors": []}) == 2.0


def test_query_cost_error_has_its_own_code(make_ctx):
    ctx = make_ctx(CONFIG, handler=lambda r: httpx.Response(200, json={
        "errors": [{"message": "Query cost is 1250, which exceeds the single query max cost limit (1000).",
                    "extensions": {"code": "MAX_COST_EXCEEDED"}}]}))
    with pytest.raises(ConnectorError) as e:
        ShopifyConnector().fetch(ctx)
    assert e.value.code == "query_cost"


def test_cogs_is_left_empty_when_not_every_line_is_known(make_ctx):
    from app.connectors.base import RawRecord
    node = fixture("shopify_orders_page1.json")["data"]["orders"]["nodes"][0]
    costs = [RawRecord(i, n) for i, n in ((n["id"], n) for n in variant_nodes(list(UNIT_COSTS)))]
    c = ShopifyConnector()
    ctx = make_ctx(CONFIG)
    truncated = {**node, "lineItems": {**node["lineItems"], "pageInfo": {"hasNextPage": True}}}
    assert c.normalize([RawRecord(node["id"], truncated), *costs], ctx).orders[0]["cogs_minor"] is None
    no_cost = {**node, "lineItems": {"pageInfo": {"hasNextPage": False},
                                     "nodes": [{"quantity": 1, "variant": {"id": "gid://shopify/ProductVariant/9"}}]}}
    assert c.normalize([RawRecord(node["id"], no_cost), *costs], ctx).orders[0]["cogs_minor"] is None
    assert c.normalize([RawRecord(node["id"], node), *costs], ctx).orders[0]["cogs_minor"] == 52000


def test_normalize_orders(make_ctx):
    ctx = make_ctx(CONFIG, handler=pages_handler())
    c = ShopifyConnector()
    batch = c.normalize(c.fetch(ctx), ctx)
    assert len(batch.raw) == 6, "three orders (the test order is skipped) and three unit costs"
    o1, o2, o3 = batch.orders

    # taxes included: GMV = subtotal after discounts + discounts
    assert (o1["gross_minor"], o1["discount_minor"], o1["tax_minor"], o1["shipping_charged_minor"]) == (118000, 10000, 16475, 4900)
    assert o1["cogs_minor"] == 2 * 21050 + 9900, "unit cost x quantity; zero-quantity lines ignored"
    assert o1["status"] == "fulfilled" and o1["payment_mode"] == "prepaid" and o1["sales_channel"] == "shopify"
    assert o1["attributed_channel"] == "meta", "last visit utm_source IG"
    assert o1["external_id"] == "#1001" and o1["raw_external_id"] == "gid://shopify/Order/5001"
    assert len(o1["customer_key"]) == 64 and "77" not in o1["customer_key"]

    # taxes excluded: GMV adds the tax back
    assert o2["gross_minor"] == 59000 and o2["tax_minor"] == 9000
    assert o2["sales_channel"] == "offline" and o2["payment_mode"] == "cod" and o2["status"] == "placed"
    assert o2["cogs_minor"] is None and o2["customer_key"] is None and o2["attributed_channel"] is None

    assert o3["status"] == "cancelled" and o3["sales_channel"] == "b2b", "tag match ignores case"

    # new customer = this order is the customer's earliest
    assert o1["is_first_order"] is True and o3["is_first_order"] is False and o2["is_first_order"] is None

    assert batch.shipments == [{"courier": "delhivery", "awb": "DLV123456789", "order_external_id": "#1001",
                                "shipped_at": "2026-11-21T06:00:00Z", "status": "in_transit"}]
    assert batch.transactions == []


def test_customer_key_is_per_workspace(make_ctx):
    a = make_ctx(CONFIG, handler=pages_handler())
    b = make_ctx(CONFIG, handler=pages_handler())
    b.workspace_id = "ws-2"
    c = ShopifyConnector()
    assert c.normalize(c.fetch(a), a).orders[0]["customer_key"] != c.normalize(c.fetch(b), b).orders[0]["customer_key"]


def test_channel_rules():
    assert sales_channel(["Amazon"], "web", {}) == "amazon"
    assert sales_channel([], "pos", {}) == "shopify", "only quick_sale and the offline sales tag mark offline"
    assert sales_channel(["Offline Sales"], "web", {}) == "offline"
    assert sales_channel([], "quick_sale", {}) == "offline"
    assert sales_channel(["b2b", "offline sales"], "web", {}) == "offline", "offline is checked first"
    assert sales_channel(["B2B"], "shopify_draft_order", {}) == "b2b"
    assert sales_channel([], "shopify_draft_order", {}) == "shopify", "untagged draft orders are online"
    rules = {"channel_rules": [{"match": "source_name", "value": "shopify_draft_order", "channel": "b2b"}]}
    assert sales_channel([], "shopify_draft_order", rules) == "b2b"
    assert sales_channel(["b2b"], "web", rules) == "shopify", "custom rules replace the defaults"
    with pytest.raises(ConnectorError):
        sales_channel([], "web", {"channel_rules": [{"match": "tag", "value": "x", "channel": "flipkart"}]})


def test_courier_keys():
    assert courier_key("Delhivery") == "delhivery"
    assert courier_key("Shadow Fax") == "shadowfax"
    assert courier_key("Blue Dart") == "bluedart"
    assert courier_key("Delhivery Surface", {"delhivery surface": "velocity"}) == "velocity"


def test_graphql_access_denied_is_an_auth_error(make_ctx):
    ctx = make_ctx(CONFIG, handler=lambda r: httpx.Response(200, json={
        "errors": [{"message": "Access denied for customer field.", "extensions": {"code": "ACCESS_DENIED"}}]}))
    with pytest.raises(ConnectorError) as e:
        ShopifyConnector().fetch(ctx)
    assert e.value.code == "auth"


def test_missing_shop_is_a_config_error(make_ctx):
    with pytest.raises(ConnectorError) as e:
        ShopifyConnector().fetch(make_ctx({}))
    assert e.value.code == "config"


CSV = """﻿Name,Email,Financial Status,Paid at,Fulfillment Status,Fulfilled at,Currency,Subtotal,Shipping,Taxes,Total,Discount Code,Discount Amount,Created at,Lineitem quantity,Lineitem name,Payment Method,Cancelled at,Tags,Source
#2001,a@example.test,paid,2026-11-05 10:00:00 +0530,fulfilled,,INR,"1,080.00",49.00,164.75,1129.00,DIWALI,100.00,2026-11-05 10:00:00 +0530,2,Tee,Razorpay,,,web
#2001,,,,,,,,,,,,,,1,Cap,,,,
#2002,b@example.test,refunded,,unfulfilled,,INR,500.00,0.00,76.27,500.00,,0.00,2026-11-06 11:00:00 +0530,1,Tee,Cash on Delivery (COD),,B2B,web
"""


def test_csv_fallback_uses_the_same_rules(make_ctx):
    ctx = make_ctx(CONFIG)
    c = ShopifyConnector()
    records = c.parse_csv(CSV, ctx)
    assert [r.external_id for r in records] == ["csv:#2001", "csv:#2002"]
    assert len(records[0].payload["csv_rows"]) == 2
    batch = c.normalize(records, ctx)
    o1, o2 = batch.orders
    assert (o1["gross_minor"], o1["discount_minor"], o1["tax_minor"], o1["shipping_charged_minor"]) == (118000, 10000, 16475, 4900)
    assert o1["status"] == "fulfilled" and o1["payment_mode"] == "prepaid" and o1["placed_at"] == "2026-11-05T10:00:00+05:30"
    assert o2["status"] == "returned" and o2["payment_mode"] == "cod" and o2["sales_channel"] == "b2b"
    with pytest.raises(ConnectorError):
        c.parse_csv("Order,Total\n1,2\n", ctx)
