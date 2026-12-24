"""Shopify: orders (all sales channels billed on the store: web, offline events
via POS, Amazon and B2B by tag), their cost of goods, and the AWBs of their
fulfillments.

API: Admin GraphQL, POST https://{shop}/admin/api/{version}/graphql.json with the
header X-Shopify-Access-Token. Scopes: read_orders (plus read_all_orders for
history older than 60 days), read_products / read_inventory (unit cost),
read_customers (customer id only; it is hashed, no name, email or phone is read).

Source config (sources.config):
  shop            "acme.myshopify.com"                       required
  api_version     "2026-10"                                   Shopify releases quarterly
  channel_rules   [{"match": "tag"|"source_name", "value": "b2b", "channel": "b2b"}, ...]
                  default, first match wins: tag "offline sales" or source quick_sale -> offline,
                  tag b2b -> b2b, tag amazon -> amazon, anything else -> shopify (shown as Online)
  courier_aliases {"delhivery surface": "delhivery", ...}    tracking company -> courier key
  taxes_included  true                                        only used for CSV imports
Secret: the Admin API access token, or (a store connected in the app with Shopify OAuth)
  the JSON {"access_token", "expires_at", "refresh_token", "refresh_token_expires_at", "scope"}.
  Those access tokens expire after an hour: a token that expires within 5 minutes is
  refreshed with the app's SHOPIFY_CLIENT_ID / SHOPIFY_CLIENT_SECRET, and the new pair
  (the refresh token rotates) is saved back at once. When Shopify refuses the refresh
  the source is flagged so the founder reconnects.

Money (all exact, paise):
  gross_minor    = subtotal (after discounts) + discounts (+ tax when prices exclude tax)
                   i.e. GMV including GST, before discounts, without shipping charged
  discount_minor = total discounts
  tax_minor      = total tax (GST collected)
  cogs_minor     = sum(variant unit cost x quantity), costs as read at sync time; null (unknown)
                   unless every line's cost is known, so a partial sum never understates it

Products on each order (Batch.order_lines, saved as public.order_lines), from a second
query per few orders, merged into the order's raw payload. Per line, as ordered:
  gross_minor    = unit price x quantity (+ the line's tax when prices exclude tax)
  discount_minor = sum of discountAllocations (line, code and order-level discounts)
  tax_minor      = sum of the line's taxLines
  net_minor      = gross - discount - tax
  unit_cost_minor= the variant's cost per item (null when Shopify has none)
An order with more lines than one query reads gets no lines (never a partial set).
"""

from __future__ import annotations

import csv
import io
import json
from collections import OrderedDict
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from typing import Any

from .base import Batch, ConnectorError, RawRecord, SyncContext, iso, parse_when
from .http import json_of, request
from .money import to_minor, to_minor_or_none

DEFAULT_API_VERSION = "2026-10"
# Shopify refuses a query whose requested cost passes 1,000 points, and nested
# `first` values multiply: orders x line items x ... So line items carry only the
# variant id (unit costs are read afterwards, 100 variants per query), and the
# page sizes keep one orders query in the high hundreds. Tune with config page_size.
PAGE_SIZE = 10
LINE_ITEMS = 25
VARIANT_BATCH = 100
# line details: Shopify asked 27 points for 3 orders (25 lines each requested) on a live
# store, about 9 an order, so 20 orders ask ~180 of the 1,000 allowed. A query refused as
# too costly is retried one order at a time.
LINES_BATCH = 20
LINES_COST_PER_ORDER = 9
# errors that only cost the line details, never the orders
LINES_OPTIONAL = frozenset({"query_cost", "graphql", "bad_response", "access_denied"})
REFRESH_MARGIN = timedelta(minutes=5)
_now: Callable[[], datetime] = lambda: datetime.now(UTC)  # replaced in tests

# Offline is checked first: an event sale tagged b2b is still an offline sale.
# The database mirrors these in private.default_sales_channel (orders synced before).
DEFAULT_CHANNEL_RULES = [
    {"match": "tag", "value": "offline sales", "channel": "offline"},
    {"match": "source_name", "value": "quick_sale", "channel": "offline"},
    {"match": "tag", "value": "b2b", "channel": "b2b"},
    {"match": "tag", "value": "amazon", "channel": "amazon"},
]
CHANNELS = {"shopify", "offline", "amazon", "b2b"}

ORDERS_QUERY = """
query Orders($first: Int!, $after: String, $query: String) {
  orders(first: $first, after: $after, query: $query, sortKey: UPDATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id name createdAt updatedAt cancelledAt test
      sourceName tags taxesIncluded
      displayFinancialStatus displayFulfillmentStatus
      paymentGatewayNames
      subtotalPriceSet { shopMoney { amount currencyCode } }
      totalDiscountsSet { shopMoney { amount currencyCode } }
      totalTaxSet { shopMoney { amount currencyCode } }
      totalShippingPriceSet { shopMoney { amount currencyCode } }
      customer { id orders(first: 1, sortKey: CREATED_AT) { nodes { id } } }
      customerJourneySummary {
        firstVisit { source utmParameters { source medium } }
        lastVisit { source utmParameters { source medium } }
      }
      lineItems(first: %d) {
        pageInfo { hasNextPage }
        nodes { quantity variant { id } }
      }
      fulfillments(first: 5) {
        createdAt displayStatus
        trackingInfo(first: 3) { company number }
      }
    }
  }
}
""" % LINE_ITEMS

VARIANT_COSTS_QUERY = """
query VariantCosts($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on ProductVariant { id product { id title } inventoryItem { unitCost { amount currencyCode } } }
  }
}
"""

ORDER_LINES_QUERY = """
query OrderLines($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on Order {
      id
      lineItems(first: %d) {
        pageInfo { hasNextPage }
        nodes {
          id title variantTitle sku quantity
          variant { id }
          originalUnitPriceSet { shopMoney { amount currencyCode } }
          discountAllocations { allocatedAmountSet { shopMoney { amount currencyCode } } }
          taxLines { priceSet { shopMoney { amount currencyCode } } }
        }
      }
    }
  }
}
""" % LINE_ITEMS
# Order details read with the same permission (read_orders), merged into each order's payload as
# "orderExtras". Of the checkout's custom attributes only the ad fields are kept (AD_ATTRIBUTES):
# Razorpay Magic Checkout also writes the buyer's IP, device and consent there, which are never stored.
EXTRAS_QUERY = """
query OrderExtras($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on Order {
      id
      discountCodes
      customAttributes { key value }
      taxLines { title rate priceSet { shopMoney { amount currencyCode } } }
      refunds { id createdAt totalRefundedSet { shopMoney { amount currencyCode } } refundLineItems(first: 25) { nodes { quantity } } }
    }
  }
}
"""
AD_ATTRIBUTES = frozenset({"utm_source", "utm_medium", "utm_campaign", "rzp_3p_utm"})
# The shipping region of each order: country, state (province code) and pincode only, never the
# buyer's name, street, phone or email. Its own optional query, as Shopify may refuse address
# fields (protected customer data); refused, the orders and their other details still sync.
REGION_QUERY = """
query OrderRegion($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on Order { id shippingAddress { countryCodeV2 provinceCode zip } }
  }
}
"""
# Online store sessions per day from Shopify analytics (ShopifyQL, needs read_reports). Counts
# only. Optional: refused or unavailable, the orders still sync and the run notes it.
SESSIONS_QUERY = """
query StoreSessions($q: String!) {
  shopifyqlQuery(query: $q) { tableData { columns { name } rows } parseErrors }
}
"""
SESSION_COLUMNS = {"sessions": "sessions", "sessions_with_cart_additions": "cart_sessions",
                   "sessions_that_reached_checkout": "checkout_sessions",
                   "sessions_that_completed_checkout": "completed_sessions"}
VARIANT_PREFIX = "gid://shopify/ProductVariant/"

_META = {"fb", "ig", "meta", "an", "msg", "threads"}       # exact utm_source values; plus *facebook* / *instagram*
_GOOGLE = {"youtube", "yt", "gclid", "adwords", "gads"}    # exact; plus *google*


class ShopifyConnector:
    kind = "shopify"

    # ------------------------------------------------------------------ fetch
    def fetch(self, ctx: SyncContext) -> list[RawRecord]:
        shop = str(ctx.config.get("shop", "")).strip().removeprefix("https://").rstrip("/")
        if not shop:
            raise ConnectorError("config", "the Shopify source has no shop domain")
        version = ctx.config.get("api_version", DEFAULT_API_VERSION)
        url = f"https://{shop}/admin/api/{version}/graphql.json"
        # updated_at catches cancellations and refunds of older orders. A scheduled sync reads
        # only what changed since the last one (with an overlap); an explicit range reads by date.
        if ctx.changed_since is not None:
            search = f"updated_at:>='{ctx.changed_since.astimezone(UTC).strftime('%Y-%m-%dT%H:%M:%SZ')}'"
        else:
            since = ctx.since - timedelta(days=1)
            search = f"updated_at:>='{since.isoformat()}' AND updated_at:<='{(ctx.until + timedelta(days=1)).isoformat()}'"
        page_size = int(ctx.config.get("page_size", PAGE_SIZE))
        out: list[RawRecord] = []
        variants: dict[str, None] = {}
        after: str | None = None
        while True:
            body = {"query": ORDERS_QUERY, "variables": {"first": page_size, "after": after, "query": search}}
            data = self._graphql(ctx, url, body, shop)
            orders = data["orders"]
            for node in orders["nodes"]:
                out.append(RawRecord(external_id=node["id"], payload=node))
                for li in ((node.get("lineItems") or {}).get("nodes") or []):
                    vid = (li.get("variant") or {}).get("id")
                    if vid:
                        variants[vid] = None
            if not orders["pageInfo"]["hasNextPage"]:
                break
            after = orders["pageInfo"]["endCursor"]
        self._merge_lines(ctx, url, shop, out, variants)
        self._merge_extras(ctx, url, shop, out)
        self._merge_regions(ctx, url, shop, out)
        self._sessions(ctx, url, shop)
        # unit costs, kept as their own raw records (the cost as read on this day)
        ids = list(variants)
        for i in range(0, len(ids), VARIANT_BATCH):
            data = self._graphql(ctx, url, {"query": VARIANT_COSTS_QUERY, "variables": {"ids": ids[i : i + VARIANT_BATCH]}},
                                 shop)
            for node in data.get("nodes") or []:
                if node and node.get("id"):
                    out.append(RawRecord(external_id=node["id"], payload=node))
        return out

    def _merge_lines(self, ctx: SyncContext, url: str, shop: str, out: list[RawRecord], variants: dict[str, None]) -> None:
        """Line details (price, discounts, tax per product), merged into each order's payload.
        Optional: if Shopify refuses this query (too costly, or a field it does not know), the
        orders still sync without products; the count lands on the run as lines_unavailable.
        Auth, IP, network and throttling errors still stop the run."""
        by_id = {r.external_id: r for r in out}

        def apply(node: dict[str, Any]) -> None:
            if isinstance(node.get("lineItems"), dict):
                by_id[node["id"]].payload["lineItems"] = node["lineItems"]
                for li in node["lineItems"].get("nodes") or []:
                    vid = (li.get("variant") or {}).get("id")
                    if vid:
                        variants[vid] = None

        self._merge_optional(ctx, url, shop, by_id, ORDER_LINES_QUERY, apply, "lines_unavailable")

    def _merge_extras(self, ctx: SyncContext, url: str, shop: str, out: list[RawRecord]) -> None:
        """Discount codes, checkout ad fields, GST lines and refunds, merged into each order's
        payload as "orderExtras". Optional like the lines: refused, the run notes extras_unavailable."""
        by_id = {r.external_id: r for r in out}

        def apply(node: dict[str, Any]) -> None:
            if "discountCodes" not in node:
                return
            attrs = [a for a in node.get("customAttributes") or []
                     if isinstance(a, dict) and str(a.get("key") or "").strip().lower() in AD_ATTRIBUTES]
            by_id[node["id"]].payload["orderExtras"] = {
                "discountCodes": node.get("discountCodes") or [],
                "adAttributes": [{"key": a.get("key"), "value": a.get("value")} for a in attrs],
                "taxLines": node.get("taxLines") or [],
                "refunds": node.get("refunds") or [],
            }

        self._merge_optional(ctx, url, shop, by_id, EXTRAS_QUERY, apply, "extras_unavailable")

    def _merge_regions(self, ctx: SyncContext, url: str, shop: str, out: list[RawRecord]) -> None:
        """Shipping country, state and pincode, merged into each order's payload as "orderRegion"."""
        by_id = {r.external_id: r for r in out}

        def apply(node: dict[str, Any]) -> None:
            if "shippingAddress" not in node:
                return
            a = node.get("shippingAddress") or {}
            by_id[node["id"]].payload["orderRegion"] = {
                "countryCodeV2": a.get("countryCodeV2"), "provinceCode": a.get("provinceCode"), "zip": a.get("zip")}

        self._merge_optional(ctx, url, shop, by_id, REGION_QUERY, apply, "region_unavailable")

    def _sessions(self, ctx: SyncContext, url: str, shop: str) -> None:
        """Sessions per day of the sync's range into ctx.store_sessions; any refusal is noted, not raised."""
        q = (f"FROM sessions SHOW {', '.join(SESSION_COLUMNS)} TIMESERIES day "
             f"SINCE {ctx.since.isoformat()} UNTIL {ctx.until.isoformat()}")
        try:
            data = self._graphql(ctx, url, {"query": SESSIONS_QUERY, "variables": {"q": q}}, shop)
        except ConnectorError as e:
            if e.code not in LINES_OPTIONAL and e.code != "throttled":
                raise
            ctx.notes["sessions_unavailable"] = 1
            return
        result = data.get("shopifyqlQuery") or {}
        rows = (result.get("tableData") or {}).get("rows")
        if result.get("parseErrors") or not isinstance(rows, list):
            ctx.notes["sessions_unavailable"] = 1
            return
        days: list[dict[str, Any]] = []
        for row in rows:
            try:
                day = date.fromisoformat(str(row.get("day"))[:10])
                counts = {k: max(0, int(float(row.get(col) or 0))) for col, k in SESSION_COLUMNS.items()}
            except (TypeError, ValueError, AttributeError):
                continue
            if ctx.since <= day <= ctx.until:
                days.append({"day": day.isoformat(), **counts})
        ctx.store_sessions = days

    def _merge_optional(self, ctx: SyncContext, url: str, shop: str, by_id: dict[str, RawRecord], query: str,
                        apply: Any, note: str) -> None:
        """Ask Shopify for more fields of the orders in batches (nodes by id) and hand each order
        node to apply(). Too costly: retried one order at a time; refused (an unknown field, a bad
        reply): stops asking this run. Either way the orders still sync; skipped ones count in note."""
        ids = list(by_id)
        skipped = 0
        schema_ok = True

        def read(batch: list[str]) -> None:
            data = self._graphql(ctx, url, {"query": query, "variables": {"ids": batch}}, shop)
            for node in data.get("nodes") or []:
                if node and node.get("id") in by_id:
                    apply(node)

        for i in range(0, len(ids), LINES_BATCH):
            batch = ids[i : i + LINES_BATCH]
            if not schema_ok:
                skipped += len(batch)
                continue
            try:
                read(batch)
            except ConnectorError as e:
                if e.code not in LINES_OPTIONAL:
                    raise
                if e.code != "query_cost":
                    schema_ok = False  # the query itself is refused: no point asking again this run
                    skipped += len(batch)
                    continue
                for one in batch:  # too costly for a few orders at once: one at a time
                    try:
                        read([one])
                    except ConnectorError as e1:
                        if e1.code not in LINES_OPTIONAL:
                            raise
                        skipped += 1
        if skipped:
            ctx.notes[note] = ctx.notes.get(note, 0) + skipped

    def _graphql(self, ctx: SyncContext, url: str, body: dict[str, Any], shop: str) -> dict[str, Any]:
        for _attempt in range(10):
            try:
                resp = request(ctx.http, "POST", url, sleep=ctx.sleep, json=body,
                               headers={"X-Shopify-Access-Token": self._token(ctx, shop),
                                        "Content-Type": "application/json"})
            except ConnectorError as e:
                if e.code == "auth" and _oauth(ctx):  # revoked or uninstalled: only reconnecting helps
                    _reauth(ctx)
                raise
            payload = json_of(resp)
            errors = payload.get("errors") or []
            if any((e.get("extensions") or {}).get("code") == "THROTTLED" for e in errors if isinstance(e, dict)):
                ctx.sleep(_throttle_wait(payload))
                continue
            if errors:
                codes = sorted({str((e.get("extensions") or {}).get("code", "error")) for e in errors if isinstance(e, dict)})
                # ACCESS_DENIED in a GraphQL reply is a field or scope the app may not read (for example
                # protected customer data), not a revoked token: that is an HTTP 401, handled above
                code = ("access_denied" if "ACCESS_DENIED" in codes
                        else "query_cost" if "MAX_COST_EXCEEDED" in codes else "graphql")
                raise ConnectorError(code, f"Shopify GraphQL errors: {', '.join(codes) or 'unknown'}")
            if not isinstance(payload.get("data"), dict):
                raise ConnectorError("bad_response", "Shopify returned no data")
            return payload["data"]
        raise ConnectorError("throttled", "Shopify kept throttling the orders query")

    # ------------------------------------------------------------------ tokens
    def _token(self, ctx: SyncContext, shop: str) -> str:
        if not _oauth(ctx):
            return ctx.secret.strip()
        cred = _credentials(ctx)
        expires = cred.get("expires_at")
        if not expires or datetime.fromisoformat(str(expires)) - _now() > REFRESH_MARGIN:
            return str(cred.get("access_token") or "")
        return self._refresh(ctx, shop, cred)

    def _refresh(self, ctx: SyncContext, shop: str, cred: dict[str, Any]) -> str:
        client_id = ctx.app_env.get("SHOPIFY_CLIENT_ID")
        client_secret = ctx.app_env.get("SHOPIFY_CLIENT_SECRET")
        if not client_id or not client_secret:
            raise ConnectorError("missing_credentials",
                                 "set SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET so the worker can refresh Shopify tokens")
        if not cred.get("refresh_token"):
            _reauth(ctx)
        try:
            resp = request(ctx.http, "POST", f"https://{shop}/admin/oauth/access_token", sleep=ctx.sleep,
                           data={"client_id": client_id, "client_secret": client_secret,
                                 "grant_type": "refresh_token", "refresh_token": cred["refresh_token"]},
                           headers={"Accept": "application/json"})
        except ConnectorError as e:
            if e.code in ("auth", "http_400"):  # the refresh token expired or was revoked
                _reauth(ctx)
            raise
        data = json_of(resp)
        if not isinstance(data, dict) or not data.get("access_token"):
            raise ConnectorError("bad_response", "Shopify returned no access token on refresh")
        now = _now()
        fresh = {
            "access_token": data["access_token"],
            "scope": data.get("scope", cred.get("scope")),
            "expires_at": (now + timedelta(seconds=int(data["expires_in"]))).isoformat() if data.get("expires_in") else None,
            "refresh_token": data.get("refresh_token", cred.get("refresh_token")),
            "refresh_token_expires_at": (now + timedelta(seconds=int(data["refresh_token_expires_in"]))).isoformat()
            if data.get("refresh_token_expires_in") else cred.get("refresh_token_expires_at"),
        }
        ctx.secret = json.dumps(fresh)
        if ctx.save_secret:  # the old refresh token no longer works: save before anything else can fail
            ctx.save_secret(ctx.secret)
        return str(fresh["access_token"])

    # ------------------------------------------------------------------ csv fallback
    def parse_csv(self, text: str, ctx: SyncContext) -> list[RawRecord]:
        """Shopify admin > Orders > Export (one row per line item; order fields on the first row)."""
        rows = list(csv.DictReader(io.StringIO(text.lstrip("﻿"))))
        if rows and "Name" not in rows[0]:
            raise ConnectorError("csv_columns", "this is not a Shopify orders export (no Name column)")
        grouped: OrderedDict[str, list[dict[str, str]]] = OrderedDict()
        for row in rows:
            name = (row.get("Name") or "").strip()
            if name:
                grouped.setdefault(name, []).append(row)
        return [RawRecord(external_id=f"csv:{name}", payload={"csv_rows": items}) for name, items in grouped.items()]

    # ------------------------------------------------------------------ normalize
    def normalize(self, records: list[RawRecord], ctx: SyncContext) -> Batch:
        batch = Batch()
        costs: dict[str, int] = {}
        products: dict[str, dict[str, Any]] = {}
        for rec in records:
            if rec.external_id.startswith(VARIANT_PREFIX):
                batch.raw.append(rec)
                amount = (((rec.payload.get("inventoryItem") or {}).get("unitCost") or {}).get("amount"))
                if amount is not None:
                    costs[rec.external_id] = to_minor(amount, field="unit cost")
                if isinstance(rec.payload.get("product"), dict) and rec.payload["product"].get("id"):
                    products[rec.external_id] = rec.payload["product"]
        for rec in records:
            if rec.external_id.startswith(VARIANT_PREFIX):
                continue
            if "csv_rows" in rec.payload:
                order = self._order_from_csv(rec, ctx)
                if order:
                    batch.raw.append(rec)
                    batch.orders.append(order)
                continue
            node = rec.payload
            if node.get("test"):
                continue
            batch.raw.append(rec)
            batch.orders.append(self._order_from_api(rec, ctx, costs))
            batch.shipments.extend(self._shipments(node, ctx))
            lines = _lines(node, costs, products)
            if lines is not None:
                batch.order_lines.append({"order_external_id": node["name"], "lines": lines})
            if isinstance(node.get("orderExtras"), dict):
                extras = {"order_external_id": node["name"], **_extras(node["orderExtras"])}
                if isinstance(node.get("orderRegion"), dict):
                    extras["region"] = _region(node["orderRegion"])
                extras["order_source"] = (str(node.get("sourceName") or "").strip()[:100] or None)
                batch.order_extras.append(extras)
        batch.store_sessions = list(ctx.store_sessions)
        return batch

    def _order_from_api(self, rec: RawRecord, ctx: SyncContext, costs: dict[str, int]) -> dict[str, Any]:
        n = rec.payload
        subtotal = _money(n, "subtotalPriceSet")
        discounts = _money(n, "totalDiscountsSet")
        tax = _money(n, "totalTaxSet")
        shipping = _money(n, "totalShippingPriceSet")
        gross = subtotal + discounts + (0 if n.get("taxesIncluded", True) else tax)
        currency = (((n.get("subtotalPriceSet") or {}).get("shopMoney") or {}).get("currencyCode")) or "INR"

        # COGS only when every line's cost is known: a partial sum would understate it
        line_items = n.get("lineItems") or {}
        cogs: int | None = 0
        if (line_items.get("pageInfo") or {}).get("hasNextPage"):
            cogs = None  # more lines than one query reads
        for li in line_items.get("nodes") or []:
            if cogs is None:
                break
            vid = (li.get("variant") or {}).get("id")
            qty = int(li.get("quantity") or 0)
            if qty == 0:
                continue
            if vid not in costs:
                cogs = None  # a custom item or a variant without a cost
                break
            cogs += costs[vid] * qty
        if cogs == 0 and not line_items.get("nodes"):
            cogs = None

        customer = (n.get("customer") or {}).get("id")
        # first order = this order is the customer's earliest; unknown without a customer
        first_nodes = (((n.get("customer") or {}).get("orders") or {}).get("nodes")) or []
        is_first = (first_nodes[0].get("id") == n["id"]) if first_nodes else None
        return {
            "external_id": n["name"],
            "raw_external_id": rec.external_id,
            "placed_at": n["createdAt"],
            "currency": currency,
            "gross_minor": gross,
            "discount_minor": min(discounts, gross),
            "tax_minor": tax,
            "shipping_charged_minor": shipping,
            "payment_mode": _payment_mode(n.get("paymentGatewayNames") or []),
            "status": _status(n),
            "customer_key": ctx.hashed(customer) if customer else None,
            "is_first_order": is_first,
            "attributed_channel": _attribution(n.get("customerJourneySummary")),
            "sales_channel": sales_channel(n.get("tags") or [], n.get("sourceName"), ctx.config),
            "cogs_minor": cogs,
        }

    def _order_from_csv(self, rec: RawRecord, ctx: SyncContext) -> dict[str, Any] | None:
        rows: list[dict[str, str]] = rec.payload["csv_rows"]
        first = rows[0]
        placed = parse_when(first.get("Created at"))
        if placed is None:
            return None
        subtotal = to_minor_or_none(first.get("Subtotal"), field="Subtotal") or 0
        discounts = to_minor_or_none(first.get("Discount Amount"), field="Discount Amount") or 0
        tax = to_minor_or_none(first.get("Taxes"), field="Taxes") or 0
        shipping = to_minor_or_none(first.get("Shipping"), field="Shipping") or 0
        included = bool(ctx.config.get("taxes_included", True))
        gross = subtotal + discounts + (0 if included else tax)
        financial = (first.get("Financial Status") or "").strip().lower()
        fulfillment = (first.get("Fulfillment Status") or "").strip().lower()
        if (first.get("Cancelled at") or "").strip():
            status = "cancelled"
        elif financial == "refunded":
            status = "returned"
        elif fulfillment in ("fulfilled", "partial"):
            status = "fulfilled"
        else:
            status = "placed"
        tags = [t.strip() for t in (first.get("Tags") or "").split(",") if t.strip()]
        return {
            "external_id": first["Name"].strip(),
            "raw_external_id": rec.external_id,
            "placed_at": iso(placed),
            "currency": (first.get("Currency") or "INR").strip() or "INR",
            "gross_minor": gross,
            "discount_minor": min(discounts, gross),
            "tax_minor": tax,
            "shipping_charged_minor": shipping,
            "payment_mode": _payment_mode([first.get("Payment Method") or ""]),
            "status": status,
            "sales_channel": sales_channel(tags, first.get("Source"), ctx.config),
        }

    def _shipments(self, n: dict[str, Any], ctx: SyncContext) -> list[dict[str, Any]]:
        aliases = {k.lower(): v for k, v in (ctx.config.get("courier_aliases") or {}).items()}
        out = []
        for f in n.get("fulfillments") or []:
            display = (f.get("displayStatus") or "").upper()
            status = {"DELIVERED": "delivered", "CANCELED": "cancelled", "CANCELLED": "cancelled"}.get(display, "in_transit")
            for t in f.get("trackingInfo") or []:
                number = (t.get("number") or "").strip()
                company = (t.get("company") or "").strip()
                if not number or not company:
                    continue
                out.append({
                    "courier": courier_key(company, aliases),
                    "awb": number,
                    "order_external_id": n["name"],
                    "shipped_at": f.get("createdAt"),
                    "status": status,
                })
        return out


# ---------------------------------------------------------------------- helpers

def _oauth(ctx: SyncContext) -> bool:
    return ctx.secret.lstrip().startswith("{")


def _credentials(ctx: SyncContext) -> dict[str, Any]:
    try:
        cred = json.loads(ctx.secret)
    except ValueError:
        cred = None
    if not isinstance(cred, dict):
        raise ConnectorError("missing_credentials", "the stored Shopify credentials cannot be read")
    return cred


def _reauth(ctx: SyncContext) -> None:
    if ctx.needs_reauth:
        ctx.needs_reauth()
    raise ConnectorError("reauth_required", "Shopify needs the founder to reconnect the store")


def _throttle_wait(payload: dict[str, Any]) -> float:
    """Seconds until the bucket refills enough for the query, from extensions.cost when Shopify sends it."""
    cost = (payload.get("extensions") or {}).get("cost") or {}
    status = cost.get("throttleStatus") or {}
    try:
        needed = float(cost["requestedQueryCost"]) - float(status["currentlyAvailable"])
        return min(max(needed / float(status["restoreRate"]), 0.0) + 1.0, 60.0)
    except (KeyError, TypeError, ValueError, ZeroDivisionError):
        return 2.0


def _lines(n: dict[str, Any], costs: dict[str, int], products: dict[str, dict[str, Any]]) -> list[dict[str, Any]] | None:
    """The order's products, or None when the payload has no line details (an older raw
    record, the CSV fallback) or more lines than one query reads: never a partial set."""
    items = n.get("lineItems") or {}
    nodes = items.get("nodes") or []
    if (items.get("pageInfo") or {}).get("hasNextPage") or not nodes:
        return None
    if any("originalUnitPriceSet" not in li or not li.get("id") for li in nodes):
        return None
    taxes_included = n.get("taxesIncluded", True)
    out: list[dict[str, Any]] = []
    for li in nodes:
        qty = int(li.get("quantity") or 0)
        if qty <= 0:
            continue
        price = _money(li, "originalUnitPriceSet")
        discount = sum(_money(d, "allocatedAmountSet") for d in li.get("discountAllocations") or [])
        tax = sum(_money(t, "priceSet") for t in li.get("taxLines") or [])
        gross = price * qty + (0 if taxes_included else tax)
        discount = min(discount, gross)
        vid = (li.get("variant") or {}).get("id")
        product = products.get(vid) if vid else None
        title = str((product or {}).get("title") or li.get("title") or "Untitled item").strip()[:300] or "Untitled item"
        key = str(product["id"]) if product else f"custom:{title.lower()}"[:300]
        out.append({
            "line_key": str(li["id"]),
            "product_key": key,
            "product_title": title,
            "variant_title": (str(li["variantTitle"]).strip()[:300] or None) if li.get("variantTitle") else None,
            "sku": (str(li["sku"]).strip()[:200] or None) if li.get("sku") else None,
            "quantity": qty,
            "gross_minor": gross,
            "discount_minor": discount,
            "tax_minor": tax,
            "net_minor": gross - discount - tax,
            "unit_cost_minor": costs.get(vid) if vid else None,
        })
    return out


TAX_TYPES = ("IGST", "CGST", "SGST", "UTGST", "CESS")


def _extras(x: dict[str, Any]) -> dict[str, Any]:
    """Discount codes, ad source, GST by type and rate, and refunds of one order."""
    codes: list[str] = []
    for c in x.get("discountCodes") or []:
        c = str(c or "").strip()[:200]
        if c and c not in codes:
            codes.append(c)
    source, medium, campaign = _ad_source(x.get("adAttributes") or [])
    taxes: dict[tuple[str, float], int] = {}
    for t in x.get("taxLines") or []:
        title = str(t.get("title") or "").upper()
        kind = next((k for k in TAX_TYPES if k in title), "OTHER")
        rate = round(float(t.get("rate") or 0), 5)
        amount = _money(t, "priceSet")
        if amount > 0:
            taxes[(kind, rate)] = taxes.get((kind, rate), 0) + amount
    refunds = [{
        "refund_key": str(r["id"]),
        "refunded_at": r.get("createdAt"),
        "amount_minor": _money(r, "totalRefundedSet"),
        "quantity": sum(int(li.get("quantity") or 0) for li in ((r.get("refundLineItems") or {}).get("nodes") or [])),
    } for r in x.get("refunds") or [] if r and r.get("id")]
    return {
        "discount_codes": codes,
        "ad_source": source, "ad_medium": medium, "ad_campaign": campaign,
        "taxes": [{"tax_type": k, "rate": r, "amount_minor": a} for (k, r), a in sorted(taxes.items())],
        "refunds": refunds,
    }


def _region(a: dict[str, Any]) -> dict[str, str | None]:
    """Country code, state code and pincode (digits and letters only), or None each."""
    def clean(v: Any, n: int) -> str | None:
        s = "".join(ch for ch in str(v or "").upper() if ch.isalnum())[:n]
        return s or None
    country = clean(a.get("countryCodeV2"), 3)
    pincode = clean(a.get("zip"), 12)
    return {"country": country if country and len(country) >= 2 else None,
            "state": clean(a.get("provinceCode"), 10),
            "pincode": pincode if pincode and len(pincode) >= 3 else None}


def _ad_value(v: Any) -> str | None:
    s = str(v or "").strip()
    if s.lower() in ("", "undefined", "null", "none", "(none)", "(not set)"):
        return None
    return "direct" if s.lower() == "(direct)" else s


def _ad_source(attrs: list[dict[str, Any]]) -> tuple[str | None, str | None, str | None]:
    """(source, medium, campaign) from the checkout's utm attributes, else Razorpay's
    rzp_3p_utm ("utm_source:google||utm_medium:organic"). Source and medium lower case."""
    a = {str(x.get("key") or "").strip().lower(): x.get("value") for x in attrs}
    source, medium, campaign = _ad_value(a.get("utm_source")), _ad_value(a.get("utm_medium")), _ad_value(a.get("utm_campaign"))
    if not source and a.get("rzp_3p_utm"):
        parts = dict(p.split(":", 1) for p in str(a["rzp_3p_utm"]).split("||") if ":" in p)
        source = _ad_value(parts.get("utm_source"))
        medium = medium or _ad_value(parts.get("utm_medium"))
        campaign = campaign or _ad_value(parts.get("utm_campaign"))
    return ((source or "").lower()[:200] or None, (medium or "").lower()[:200] or None, (campaign or "")[:300] or None)


def _money(node: dict[str, Any], key: str) -> int:
    amount = (((node.get(key) or {}).get("shopMoney") or {}).get("amount"))
    return 0 if amount is None else to_minor(amount, field=key)


def _status(n: dict[str, Any]) -> str:
    if n.get("cancelledAt"):
        return "cancelled"
    if (n.get("displayFinancialStatus") or "").upper() == "REFUNDED":
        return "returned"
    if any((f.get("displayStatus") or "").upper() == "DELIVERED" for f in n.get("fulfillments") or []):
        return "delivered"
    if (n.get("displayFulfillmentStatus") or "").upper() in ("FULFILLED", "PARTIALLY_FULFILLED"):
        return "fulfilled"
    return "placed"


def _payment_mode(gateways: list[str]) -> str | None:
    names = [g.lower() for g in gateways if g and g.strip()]
    if not names:
        return None
    if any("cod" in g or "cash on delivery" in g or "cash_on_delivery" in g for g in names):
        return "cod"
    return "prepaid"


def _attribution(journey: dict[str, Any] | None) -> str | None:
    if not journey:
        return None
    for visit_key in ("lastVisit", "firstVisit"):
        visit = journey.get(visit_key) or {}
        utm = (visit.get("utmParameters") or {}).get("source")
        for candidate in (utm, visit.get("source")):
            if candidate:
                c = str(candidate).strip().lower()
                if c in _META or "facebook" in c or "instagram" in c:
                    return "meta"
                if c in _GOOGLE or "google" in c:
                    return "google"
                return c[:40]
    return None


def sales_channel(tags: list[str], source_name: str | None, config: dict[str, Any]) -> str:
    rules = config.get("channel_rules") or DEFAULT_CHANNEL_RULES
    tagset = {t.strip().lower() for t in tags}
    source = (source_name or "").strip().lower()
    for rule in rules:
        value = str(rule.get("value", "")).lower()
        channel = rule.get("channel")
        if channel not in CHANNELS:
            raise ConnectorError("config", f"channel rule names an unknown channel {channel!r}")
        if rule.get("match") == "tag" and value in tagset:
            return channel
        if rule.get("match") == "source_name" and value == source:
            return channel
    return "shopify"


def courier_key(company: str, aliases: dict[str, str] | None = None) -> str:
    c = company.strip().lower()
    if aliases and c in aliases:
        return aliases[c]
    for key in ("delhivery", "shadowfax", "velocity", "bluedart", "xpressbees", "ekart", "dtdc", "ecom"):
        if key in c.replace(" ", ""):
            return key
    return "".join(ch for ch in c if ch.isalnum() or ch == "_")[:40] or "other"
