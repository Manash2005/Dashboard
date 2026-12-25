"""Shadowfax: shipment status and COD amount by AWB.

Docs: https://developer.shadowfax.in/docs (Forward Logistics, read 2026-12-25)
  base       https://dale.shadowfax.in/api           (staging: https://dale.staging.shadowfax.in/api)
  auth       header "Authorization: Token <token>"; the founder copies the production token from
             Shadowfax 360 (shadowfax360.in) > Resources. It does not expire.
  tracking   POST /v4/clients/bulk_track/  {"awb_numbers": [...]}  max 50
             -> data[].{awb_number, client_order_id, status, payment_mode, cod_amount,
                tracking_details[].{created, status_id}}; AWBs of other accounts are left out

Which AWBs: Shadowfax has no call that lists an account's shipments, so the sync worker passes the
ones the store recorded. The API has no billed freight and no COD remittance either: those come
from Shadowfax's billing and remittance reports through the CSV import (courier_csv).
"""

from __future__ import annotations

from typing import Any

from .base import RawRecord, SyncContext, chunked, iso
from .courier_api import call, pick, when
from .courier_csv import CourierCsvMixin
from .money import to_minor_or_none

BASE = "https://dale.shadowfax.in/api"
STAGING = "https://dale.staging.shadowfax.in/api"
BATCH = 50
GAP = 1.0   # seconds between calls; Shadowfax publishes no limit

# every status id in the docs' OrderDetails schema -> ours
STATUS = {
    **dict.fromkeys(("new", "assigned_for_pickup", "assigned_for_seller_pickup", "ofp", "qc_failed",
                     "seller_initiated_delay", "seller_not_contactable", "pickup_not_attempted",
                     "pickup_on_hold", "pending_inscan"), "created"),
    **dict.fromkeys(("picked", "received_from_client_warehouse", "recd_at_rev_hub", "recd_at_fwd_hub",
                     "recd_at_fwd_dc", "assigned_for_delivery", "ofd", "cid", "nc", "na", "on_hold",
                     "ewb_on_hold", "pincode_updated", "reopen_ndr"), "in_transit"),
    "delivered": "delivered",
    "partially_delivered": "delivered",
    "cancelled_by_customer": "cancelled",
    **dict.fromkeys(("rts", "rts_in_process", "rts_d", "rts_nd", "rto", "rto_d", "rto_nd"), "rto"),
    "lost": "lost",
}
PICKED_UP = {"picked", "received_from_client_warehouse", "recd_at_rev_hub", "recd_at_fwd_hub", "recd_at_fwd_dc"}


class ShadowfaxConnector(CourierCsvMixin):
    kind = "shadowfax"

    def fetch(self, ctx: SyncContext) -> list[RawRecord]:
        base = STAGING if ctx.config.get("staging") is True else BASE
        out: list[RawRecord] = []
        for i, group in enumerate(chunked(ctx.open_awbs, BATCH)):
            if i:
                ctx.sleep(GAP)
            body = call(ctx, "Shadowfax", "POST", f"{base}/v4/clients/bulk_track/", json={"awb_numbers": group},
                        headers={"Authorization": f"Token {ctx.secret}"})
            for item in body.get("data") or []:
                if not isinstance(item, dict) or not item.get("awb_number"):
                    continue
                kept = pick(item, "awb_number", "client_order_id", "status", "payment_mode", "cod_amount", "order_date")
                kept["tracking_details"] = [pick(e, "created", "status_id") for e in item.get("tracking_details") or []]
                out.append(RawRecord(external_id=f"tracking:{item['awb_number']}", payload=kept))
        ctx.notes["awbs_asked"] = len(ctx.open_awbs)
        ctx.notes["awbs_found"] = len(out)
        return out

    def normalize_api(self, rec: RawRecord, ctx: SyncContext) -> list[dict[str, Any]]:
        p = rec.payload
        awb = str(p["awb_number"])
        s: dict[str, Any] = {"courier": self.courier(ctx), "awb": awb}
        status = STATUS.get(str(p.get("status") or "").strip().lower())
        if status:  # a status Shadowfax adds later leaves the stored one alone
            s["status"] = status
        # the store's own link to its order is kept; Shadowfax's order id only fills a gap
        if p.get("client_order_id") and not (ctx.stored.get(awb) or {}).get("order_id"):
            s["order_external_id"] = str(p["client_order_id"])
        events = [(when(e.get("created")), str(e.get("status_id") or "").lower()) for e in p.get("tracking_details") or []]
        picked = [t for t, sid in events if t and sid in PICKED_UP]
        delivered = [t for t, sid in events if t and STATUS.get(sid) == "delivered"]
        s["shipped_at"] = iso(min(picked)) if picked else None
        if status == "delivered" and delivered:
            s["delivered_at"] = iso(max(delivered))
        if str(p.get("payment_mode") or "").lower() == "prepaid":
            s["cod_amount_minor"] = 0   # known to have nothing to collect
        else:
            s["cod_amount_minor"] = to_minor_or_none(p.get("cod_amount"), field="cod_amount")
        return [s]
