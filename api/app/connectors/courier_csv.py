"""Courier reports as CSV: the fallback for every courier connector, and the way
to load freight invoices and COD remittance reports from couriers whose API
does not expose charges.

Each row updates one shipment by (courier, AWB). Columns are matched by the
names below (case and spacing ignored), or by sources.config.csv_columns, e.g.
  {"awb": "Waybill", "freight": "Total Freight", "cod_remitted_at": "Remitted On"}
A column that is missing or empty leaves the stored value alone.
"""

from __future__ import annotations

import csv
import io
import re
from typing import Any

from .base import Batch, ConnectorError, RawRecord, SyncContext, iso, parse_when
from .money import to_minor_or_none

DEFAULT_COLUMNS: dict[str, list[str]] = {
    "awb": ["awb", "awb number", "awb no", "waybill", "tracking number", "tracking id"],
    "order": ["order id", "order number", "order no", "reference no", "client order id", "order"],
    "status": ["status", "current status", "shipment status"],
    "shipped_at": ["pickup date", "picked up on", "shipped date", "manifest date"],
    "delivered_at": ["delivered date", "delivery date", "delivered on"],
    "freight": ["freight", "freight charges", "shipping charges", "forward charges", "total freight"],
    "rto_charge": ["rto charges", "rto freight", "return charges"],
    "cod_amount": ["cod amount", "cod value", "collectable amount"],
    "cod_remitted_at": ["remittance date", "remitted on", "cod remittance date"],
}


def _norm(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", name.lower()).strip()


def courier_status(text: object) -> str | None:
    """Map a courier's status words to ours. None means 'say nothing' (e.g. a
    customer return after delivery, which the store's refund records)."""
    if text is None:
        return None
    s = _norm(str(text))
    if not s:
        return None
    if s.startswith("return") or "customer return" in s or "reverse" in s:
        return None
    if s in ("rto cancelled", "rto canceled"):
        return "in_transit"
    if s.startswith("rto") or "returned to origin" in s or "return to origin" in s or "rto" in s.split():
        return "lost" if "lost" in s else "rto"
    if "lost" in s or "damaged" in s or "destroyed" in s:
        return "lost"
    if "cancel" in s or "rejected" in s:
        return "cancelled"
    if "delivered" in s and "undelivered" not in s and "not delivered" not in s:
        return "delivered"
    if s in ("pending", "processing", "manifested", "created", "ready for pickup", "pickup scheduled",
             "not picked", "booked", "order placed", "pickup pending", "open"):
        return "created"
    return "in_transit"


def parse_courier_csv(text: str, ctx: SyncContext, courier: str) -> list[RawRecord]:
    reader = csv.DictReader(io.StringIO(text.lstrip("﻿")))
    headers = {_norm(h): h for h in (reader.fieldnames or []) if h}
    overrides = {k: _norm(v) for k, v in (ctx.config.get("csv_columns") or {}).items()}
    columns: dict[str, str] = {}
    for key, names in DEFAULT_COLUMNS.items():
        for name in ([overrides[key]] if key in overrides else names):
            if name in headers:
                columns[key] = headers[name]
                break
    if "awb" not in columns:
        raise ConnectorError("csv_columns", "the courier report needs an AWB column")
    out = []
    for row in reader:
        awb = (row.get(columns["awb"]) or "").strip()
        if not awb:
            continue
        picked = {key: (row.get(col) or "").strip() for key, col in columns.items()}
        out.append(RawRecord(external_id=f"csv:{courier}:{awb}", payload={"courier": courier, "row": picked}))
    return out


def normalize_courier_csv(rec: RawRecord) -> dict[str, Any]:
    p = rec.payload["row"]
    shipment: dict[str, Any] = {"courier": rec.payload["courier"], "awb": p["awb"]}
    if p.get("order"):
        shipment["order_external_id"] = p["order"]
    status = courier_status(p.get("status"))
    if status:
        shipment["status"] = status
    for key in ("shipped_at", "delivered_at", "cod_remitted_at"):
        when = parse_when(p.get(key))
        if when:
            shipment[key] = iso(when)
    for key, target in (("freight", "freight_minor"), ("rto_charge", "rto_charge_minor"), ("cod_amount", "cod_amount_minor")):
        amount = to_minor_or_none(p.get(key), field=key)
        if amount is not None:
            if amount < 0:
                raise ConnectorError("bad_amount", f"{key} is negative for AWB {p['awb']}")
            shipment[target] = amount
    return shipment


class CourierCsvMixin:
    """parse_csv / CSV-aware normalize for the courier connectors."""

    kind: str

    def courier(self, ctx: SyncContext) -> str:
        return str(ctx.config.get("courier") or self.kind)

    def parse_csv(self, text: str, ctx: SyncContext) -> list[RawRecord]:
        return parse_courier_csv(text, ctx, self.courier(ctx))

    def normalize(self, records: list[RawRecord], ctx: SyncContext) -> Batch:
        batch = Batch()
        merged: dict[str, dict[str, Any]] = {}
        for rec in records:
            batch.raw.append(rec)
            if "row" in rec.payload:
                shipments = [normalize_courier_csv(rec)]
            else:
                shipments = self.normalize_api(rec, ctx)
            for s in shipments:
                # tracking, charges and COD can arrive as separate records for one AWB
                merged.setdefault(s["awb"], {}).update({k: v for k, v in s.items() if v is not None})
        # an aggregator (Velocity) tracks AWBs the store recorded under the carrier's name:
        # write back under the courier key the shipment already has
        for awb, s in merged.items():
            s["courier"] = ctx.awb_courier.get(awb, s["courier"])
        batch.shipments = list(merged.values())
        return batch

    def normalize_api(self, rec: RawRecord, ctx: SyncContext) -> list[dict[str, Any]]:
        raise NotImplementedError


class CourierCsvConnector(CourierCsvMixin):
    """Reports from a courier Founder OS has no API connector for (Bluedart, Xpressbees, ...),
    uploaded on the Connections page. Source kind courier_csv, config {"courier": "<key>"};
    import-only, so it is never scheduled."""

    kind = "courier_csv"

    def courier(self, ctx: SyncContext) -> str:
        courier = str(ctx.config.get("courier") or "").strip().lower()
        if not courier:
            raise ConnectorError("config", "the courier report source has no courier name")
        return courier

    def fetch(self, ctx: SyncContext) -> list[RawRecord]:
        raise ConnectorError("upload_only", "this courier has no API connection; upload its reports instead")
