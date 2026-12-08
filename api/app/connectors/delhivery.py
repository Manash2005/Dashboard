"""Delhivery (Delhivery One): shipment tracking by AWB.

Docs: https://delhivery-express-api-doc.readme.io/reference/order-tracking-api
  pull API, production https://track.delhivery.com/api/v1/packages/json/
            staging    https://staging-express.delhivery.com/api/v1/packages/json/
  750 requests / 5 minutes per IP.
NOT VERIFIED against the docs (the page we could read lists only the URLs): the
query parameter `waybill` (comma-separated, up to 50), the header
"Authorization: Token <token>", and the response shape
  ShipmentData[].Shipment.{AWB, ReferenceNo, PickUpDate, Status.{Status, StatusType, StatusDateTime}, CODAmount}
come from Delhivery's long-standing public API. Check them with a real token
before relying on the sync; config keys base_url, awb_param and auth_scheme
change them without code.

Freight is not in the tracking API: load Delhivery's billing report with the CSV
import (courier_csv), which matches rows to shipments by AWB.
"""

from __future__ import annotations

from typing import Any

from .base import RawRecord, SyncContext, chunked, iso, parse_when
from .courier_csv import CourierCsvMixin, courier_status
from .http import json_of, request
from .money import to_minor_or_none

BASE = "https://track.delhivery.com/api/v1/packages/json/"


class DelhiveryConnector(CourierCsvMixin):
    kind = "delhivery"

    def fetch(self, ctx: SyncContext) -> list[RawRecord]:
        url = str(ctx.config.get("base_url") or BASE)
        param = str(ctx.config.get("awb_param") or "waybill")
        scheme = str(ctx.config.get("auth_scheme") or "Token")
        out: list[RawRecord] = []
        for group in chunked(ctx.open_awbs, 50):
            body = json_of(request(ctx.http, "GET", url, sleep=ctx.sleep, params={param: ",".join(group)},
                                   headers={"Authorization": f"{scheme} {ctx.secret}"}))
            for item in (body or {}).get("ShipmentData") or []:
                shipment = (item or {}).get("Shipment") or {}
                if shipment.get("AWB"):
                    out.append(RawRecord(external_id=f"tracking:{shipment['AWB']}", payload=shipment))
        return out

    def normalize_api(self, rec: RawRecord, ctx: SyncContext) -> list[dict[str, Any]]:
        p = rec.payload
        st = p.get("Status") or {}
        text = str(st.get("Status") or "")
        # Delhivery closes an RTO as StatusType "DL" with Status "RTO"; "RT" is RTO in transit
        status = courier_status(text)
        if (st.get("StatusType") or "").upper() == "RT" and status not in ("lost", "cancelled"):
            status = "rto"
        s: dict[str, Any] = {"courier": self.courier(ctx), "awb": str(p["AWB"]), "status": status}
        if p.get("ReferenceNo"):
            s["order_external_id"] = str(p["ReferenceNo"])
        s["shipped_at"] = iso(parse_when(p.get("PickUpDate")))
        if status == "delivered":
            s["delivered_at"] = iso(parse_when(st.get("StatusDateTime")))
        cod = to_minor_or_none(p.get("CODAmount") if p.get("CODAmount") not in (0, "0") else None, field="CODAmount")
        if cod:
            s["cod_amount_minor"] = cod
        return [s]
