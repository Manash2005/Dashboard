"""Velocity Shipping: tracking, shipping charges and COD remittance by AWB.

Docs: https://shipping-faq.vercel.app/shipping-faq/api/ (read 2026-12-08)
  base           https://shazam.velocity.in
  auth           API key from dashboard Settings > API Keys, header
                 "Authorization: Bearer <key>" (the docs' curl samples send the bare key;
                 set config {"auth_scheme": "raw"} if Bearer is refused)
  tracking       POST /custom/api/v1/order-tracking      {"awbs": [...]}  max 50, 50 req / 5 min
                 -> result.<AWB>.tracking_data.shipment_status (authoritative), shipment_track[]
  charges        POST /custom/api/v1/shipping-charges    {"awbs": [...]}  max 100, 5 req / min
                 -> data[].tracking_number, charges[].{event_type, transaction_type, amount_without_gst, amount_with_gst}
  cod            POST /custom/api/v1/cod-remittance      {"awbs": [...]}  max 100, 5 req / min
                 -> data[].tracking_number, cod_amount, remittance_date, utr_no

Which AWBs: the sync worker passes the open ones (not final, or without freight).
Freight is the shipment's debits less credits, without GST (GST on freight is input
credit); set {"include_gst": true} to book it with GST. Charges whose event_type
mentions "rto" go to the RTO charge.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any

from .base import ConnectorError, RawRecord, SyncContext, chunked, iso, parse_when
from .courier_csv import CourierCsvMixin, courier_status
from .http import json_of, request
from .money import to_minor, to_minor_or_none

BASE = "https://shazam.velocity.in/custom/api/v1"
TRACKING_GAP = 6.0   # seconds between tracking calls: 50 per 5 minutes
FINANCE_GAP = 12.0   # seconds between finance calls: 5 per minute


class VelocityConnector(CourierCsvMixin):
    kind = "velocity"

    def _headers(self, ctx: SyncContext) -> dict[str, str]:
        raw = ctx.config.get("auth_scheme") == "raw"
        return {"Authorization": ctx.secret if raw else f"Bearer {ctx.secret}", "Content-Type": "application/json"}

    def _post(self, ctx: SyncContext, path: str, awbs: list[str]) -> Any:
        base = str(ctx.config.get("base_url") or BASE).rstrip("/")
        return json_of(request(ctx.http, "POST", f"{base}/{path}", sleep=ctx.sleep, json={"awbs": awbs},
                               headers=self._headers(ctx)))

    def fetch(self, ctx: SyncContext) -> list[RawRecord]:
        # Velocity's limits: tracking 50 requests / 5 min, finance 5 requests / min (charges and
        # COD treated as one budget). Pace the calls rather than run into 429s.
        track_gap = float(ctx.config.get("tracking_interval_seconds", TRACKING_GAP))
        finance_gap = float(ctx.config.get("finance_interval_seconds", FINANCE_GAP))
        out: list[RawRecord] = []
        for i, group in enumerate(chunked(ctx.open_awbs, 50)):
            if i:
                ctx.sleep(track_gap)
            body = self._post(ctx, "order-tracking", group)
            for awb, item in ((body or {}).get("result") or {}).items():
                out.append(RawRecord(external_id=f"tracking:{awb}", payload={"awb": awb, **(item or {})}))
        finance_calls = 0
        for path, prefix in (("shipping-charges", "charges"), ("cod-remittance", "cod")):
            for group in chunked(ctx.open_awbs, 100):
                if finance_calls:
                    ctx.sleep(finance_gap)
                finance_calls += 1
                body = self._post(ctx, path, group)
                for item in (body or {}).get("data") or []:
                    if item.get("tracking_number") and not item.get("error"):
                        out.append(RawRecord(external_id=f"{prefix}:{item['tracking_number']}", payload=item))
        return out

    def normalize_api(self, rec: RawRecord, ctx: SyncContext) -> list[dict[str, Any]]:
        courier = self.courier(ctx)
        kind = rec.external_id.split(":", 1)[0]
        p = rec.payload
        if kind == "tracking":
            data = p.get("tracking_data") or {}
            track = (data.get("shipment_track") or [{}])[0] or {}
            s: dict[str, Any] = {"courier": courier, "awb": p["awb"]}
            status = courier_status(data.get("shipment_status"))
            if status:
                s["status"] = status
            if track.get("order_id"):
                s["order_external_id"] = str(track["order_id"])
            s["shipped_at"] = iso(parse_when(track.get("pickup_date")))
            if status == "delivered":
                s["delivered_at"] = iso(parse_when(track.get("delivered_date")))
            return [s]
        if kind == "charges":
            gst = bool(ctx.config.get("include_gst", False))
            freight = rto = 0
            for c in p.get("charges") or []:
                amount = to_minor(c.get("amount_with_gst" if gst else "amount_without_gst") or Decimal(0),
                                  field="charge amount")
                sign = -1 if str(c.get("transaction_type", "")).lower() == "credit" else 1
                if "rto" in str(c.get("event_type", "")).lower():
                    rto += sign * amount
                else:
                    freight += sign * amount
            return [{"courier": courier, "awb": p["tracking_number"],
                     "freight_minor": max(freight, 0), "rto_charge_minor": max(rto, 0) or None}]
        if kind == "cod":
            return [{"courier": courier, "awb": p["tracking_number"],
                     "cod_amount_minor": to_minor_or_none(p.get("cod_amount"), field="cod_amount"),
                     "cod_remitted_at": iso(parse_when(p.get("remittance_date"))) if p.get("utr_no") else None}]
        raise ConnectorError("bad_record", f"unknown Velocity record {kind}")
