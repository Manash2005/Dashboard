"""Shadowfax: shipment tracking by AWB.

NOT VERIFIED: Shadowfax's developer portal (https://developer.shadowfax.in/)
renders client-side and could not be read, so the endpoint is configuration,
not code. Ask your Shadowfax account manager for the tracking API and set:
  base_url      e.g. "https://dale.shadowfax.in/api/v3/clients/orders/{awb}/track/"
                ({awb} is replaced; without it the AWBs go in the `awb_param` query param)
  auth_scheme   "Token" (header "Authorization: Token <key>")
  fields        where to read each value, dotted paths, defaults below
Until then, use the CSV import (courier_csv) with Shadowfax's MIS / billing report.
"""

from __future__ import annotations

from typing import Any

from .base import ConnectorError, RawRecord, SyncContext, chunked, iso, parse_when
from .courier_csv import CourierCsvMixin, courier_status
from .http import json_of, request
from .money import to_minor_or_none

DEFAULT_FIELDS = {
    "awb": "awb_number",
    "order": "client_order_id",
    "status": "status",
    "shipped_at": "pickup_date",
    "delivered_at": "delivered_date",
    "cod_amount": "cod_amount",
}


def _get(obj: Any, path: str) -> Any:
    for part in path.split("."):
        if not isinstance(obj, dict):
            return None
        obj = obj.get(part)
    return obj


class ShadowfaxConnector(CourierCsvMixin):
    kind = "shadowfax"

    def fetch(self, ctx: SyncContext) -> list[RawRecord]:
        url = ctx.config.get("base_url")
        if not url:
            raise ConnectorError("config", "set the Shadowfax tracking URL in the source config, or import a CSV report")
        headers = {"Authorization": f"{ctx.config.get('auth_scheme') or 'Token'} {ctx.secret}"}
        fields = {**DEFAULT_FIELDS, **(ctx.config.get("fields") or {})}
        out: list[RawRecord] = []
        if "{awb}" in url:
            for awb in ctx.open_awbs:
                body = json_of(request(ctx.http, "GET", url.replace("{awb}", awb), sleep=ctx.sleep, headers=headers))
                data = body.get("data", body) if isinstance(body, dict) else None
                if isinstance(data, dict):
                    out.append(RawRecord(external_id=f"tracking:{awb}", payload={"awb": awb, **data}))
            return out
        param = str(ctx.config.get("awb_param") or "awb_numbers")
        for group in chunked(ctx.open_awbs, 50):
            body = json_of(request(ctx.http, "GET", url, sleep=ctx.sleep, params={param: ",".join(group)}, headers=headers))
            items = body.get("data", []) if isinstance(body, dict) else body
            for item in items or []:
                awb = _get(item, fields["awb"])
                if awb:
                    out.append(RawRecord(external_id=f"tracking:{awb}", payload={"awb": str(awb), **item}))
        return out

    def normalize_api(self, rec: RawRecord, ctx: SyncContext) -> list[dict[str, Any]]:
        fields = {**DEFAULT_FIELDS, **(ctx.config.get("fields") or {})}
        p = rec.payload
        status = courier_status(_get(p, fields["status"]))
        s: dict[str, Any] = {"courier": self.courier(ctx), "awb": p["awb"]}
        if status:
            s["status"] = status
        order = _get(p, fields["order"])
        if order:
            s["order_external_id"] = str(order)
        s["shipped_at"] = iso(parse_when(_get(p, fields["shipped_at"])))
        if status == "delivered":
            s["delivered_at"] = iso(parse_when(_get(p, fields["delivered_at"])))
        cod = _get(p, fields["cod_amount"])
        if cod not in (None, "", 0, "0"):
            s["cod_amount_minor"] = to_minor_or_none(cod, field="cod_amount")
        return [s]
