"""Razorpay: settlements, for the payment gateway line of the P&L.

API: GET https://api.razorpay.com/v1/settlements?from=&to=&count=100&skip=
(HTTP basic auth, key id and key secret). Amounts are already in paise.
A settlement carries `amount` (what reached the bank), `fees` (Razorpay's fee,
GST included) and `tax` (the GST part of the fee).

Each processed settlement becomes one ledger line, dated the settlement day:
  out  fees   "Payment gateway fees"   the P&L's payment gateway line (GST included)
The sale itself is already on the P&L from Shopify orders, and the bank statement
already carries the net settlement credit, so by default nothing else is booked.

With config {"record_gross": true} it also books
  in   amount + fees   "Product sales"   what customers paid through Razorpay
so the pair nets to what reached the bank; use that only when the bank's settlement
credit (same UTR) is categorized "Inter-account transfer", or cash-in doubles.

Secret: "key_id:key_secret".
"""

from __future__ import annotations

import csv
import io
from datetime import datetime, time
from typing import Any

from .base import IST, Batch, ConnectorError, RawRecord, SyncContext, ist_date, parse_when
from .http import json_of, request
from .money import to_minor

BASE = "https://api.razorpay.com/v1"
PAGE = 100


class RazorpayConnector:
    kind = "razorpay"

    def fetch(self, ctx: SyncContext) -> list[RawRecord]:
        key_id, _, key_secret = ctx.secret.partition(":")
        if not key_id or not key_secret:
            raise ConnectorError("config", "the Razorpay secret must be key_id:key_secret")
        start = int(datetime.combine(ctx.since, time.min, IST).timestamp())
        end = int(datetime.combine(ctx.until, time.max, IST).timestamp())
        out: list[RawRecord] = []
        skip = 0
        while True:
            resp = request(ctx.http, "GET", f"{BASE}/settlements", sleep=ctx.sleep, auth=(key_id, key_secret),
                           params={"from": start, "to": end, "count": PAGE, "skip": skip})
            items = json_of(resp).get("items") or []
            out.extend(RawRecord(external_id=s["id"], payload=s) for s in items)
            if len(items) < PAGE:
                return out
            skip += PAGE

    def parse_csv(self, text: str, ctx: SyncContext) -> list[RawRecord]:
        """Dashboard > Reports > Settlements export (columns settlement_id/id, amount, fees, tax, utr, created_at,
        status). Amounts in that report are rupees."""
        out = []
        for row in csv.DictReader(io.StringIO(text.lstrip("﻿"))):
            r = {k.strip().lower(): (v or "").strip() for k, v in row.items() if k}
            sid = r.get("settlement_id") or r.get("id")
            if not sid:
                raise ConnectorError("csv_columns", "the settlements report needs a settlement_id column")
            when = parse_when(r.get("created_at") or r.get("settled_at"))
            out.append(RawRecord(external_id=sid, payload={
                "id": sid, "entity": "settlement", "status": r.get("status") or "processed",
                "amount": to_minor(r.get("amount"), field="amount"),
                "fees": to_minor(r.get("fees") or "0", field="fees"),
                "tax": to_minor(r.get("tax") or "0", field="tax"),
                "utr": r.get("utr") or None,
                "created_at": int(when.timestamp()) if when else None,
                "_from_csv": True,
            }))
        return out

    def normalize(self, records: list[RawRecord], ctx: SyncContext) -> Batch:
        record_gross = bool(ctx.config.get("record_gross", False))
        batch = Batch()
        for rec in records:
            s = rec.payload
            batch.raw.append(rec)
            if s.get("status") != "processed" or s.get("created_at") is None:
                continue
            amount = _paise(s.get("amount"), "amount")
            fees = _paise(s.get("fees"), "fees")
            tax = _paise(s.get("tax"), "tax")
            day = ist_date(datetime.fromtimestamp(int(s["created_at"]), IST)).isoformat()
            ref = s.get("utr") or s["id"]
            attrs: dict[str, Any] = {"settlement_id": s["id"], "utr": s.get("utr"), "settled_minor": amount,
                                     "fees_minor": fees, "gst_on_fees_minor": tax}
            if record_gross and amount + fees > 0:
                batch.transactions.append({
                    "dedupe_key": f"razorpay:{s['id']}:gross", "occurred_on": day, "amount_minor": amount + fees,
                    "direction": "in", "category_key": "product_sales", "external_ref": ref,
                    "description": "Razorpay settlement, before fees", "attributes": attrs,
                })
            if fees > 0:
                batch.transactions.append({
                    "dedupe_key": f"razorpay:{s['id']}:fees", "occurred_on": day, "amount_minor": fees,
                    "direction": "out", "category_key": "payment_gateway_fees", "external_ref": ref,
                    "description": "Razorpay fees (GST included)", "attributes": attrs,
                })
        return batch


def _paise(value: object, field: str) -> int:
    if value is None:
        return 0
    if isinstance(value, bool) or not isinstance(value, int):
        try:
            value = int(str(value))
        except ValueError as e:
            raise ConnectorError("bad_amount", f"Razorpay {field} is not whole paise") from e
    if value < 0:
        raise ConnectorError("bad_amount", f"Razorpay {field} is negative")
    return value
