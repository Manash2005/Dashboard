"""Velocity Shipping: every shipment of the account, with shipping charges and COD remittance.

Docs: https://www.velocity.in/shipping-faq/api/ (read 2026-12-25)
  base        https://shazam.velocity.in
  auth        API key from dashboard.velocity.in/shipping/settings/api-keys (valid up to 365 days),
              header "Authorization: Bearer <key>"; some of the docs' samples send the bare key, so the
              Connections page tries both and saves config {"auth_scheme": "raw"} for the bare form
  shipments   POST /custom/api/v1/shipments  {page, per_page (max 100), date_field, start_time, end_time}
              500 requests / 5 min -> data[].attributes, meta.total. Forward shipments only.
  tracking    POST /custom/api/v1/order-tracking    {"awbs": [...]}  max 50, 24 req / min
              -> result.<AWB>.tracking_data.shipment_status (authoritative), shipment_track[]
  charges     POST /custom/api/v1/shipping-charges  {"awbs": [...]}  max 100, 5 req / min
              -> data[].tracking_number, charges[].{event_type, transaction_type, amount_without_gst, amount_with_gst}
  cod         POST /custom/api/v1/cod-remittance    {"awbs": [...]}  max 100, 5 req / min
              -> data[].tracking_number, cod_amount, remittance_date (the planned date until utr_no is set)

A sync lists the account's shipments of the last `track_days` (60; `initial_days` on the first sync), so
nothing has to be set up: it finds them whichever carrier's name the store recorded them under. Open
shipments the list leaves out (older, or not in the list) are tracked by AWB.
Charges are read when they can have changed (shipment open, just closed, or without freight) and, once
a day, for the whole window, because weight corrections and RTO charges arrive after delivery.
Remittance is read for COD parcels until Velocity gives the bank reference.

Freight is the shipment's debits less credits, without GST (GST on freight is input credit); set
{"include_gst": true} to book it with GST. Charges whose event_type is an RTO go to the RTO charge.
"""

from __future__ import annotations

from collections.abc import Iterator
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from typing import Any

from .base import IST, ConnectorError, RawRecord, SyncContext, chunked, iso, ist_date
from .courier_api import call, pick, when
from .courier_csv import CourierCsvMixin
from .money import to_minor, to_minor_or_none

BASE = "https://shazam.velocity.in/custom/api/v1"
PAGE = 100
LIST_GAP = 0.6       # seconds between list calls: 500 per 5 minutes
TRACKING_GAP = 3.0   # 24 per minute
FINANCE_GAP = 12.0   # 5 per minute
MAX_RESULTS = 10_000  # page numbers past this are unreliable in most search back ends: ask for fewer days

# https://www.velocity.in/shipping-faq/api/shipment-status -> ours. Not here: return_* (a customer
# return after delivery, which the store's refund records) and externally_fulfilled, others.
STATUS = {
    **dict.fromkeys(("pending", "processing", "ready_for_pickup", "pickup_scheduled", "not_picked"), "created"),
    **dict.fromkeys(("in_transit", "out_for_delivery", "ndr_raised", "need_attention", "reattempt_delivery",
                     "rto_cancelled"), "in_transit"),
    "delivered": "delivered",
    **dict.fromkeys(("rejected", "cancelled"), "cancelled"),
    **dict.fromkeys(("rto_initiated", "rto_in_transit", "rto_need_attention", "rto_delivered"), "rto"),
    **dict.fromkeys(("lost", "rto_lost"), "lost"),
}
OPEN = {"created", "in_transit"}


def _status(*words: object) -> str | None:
    for word in words:
        ours = STATUS.get(str(word or "").strip().lower().replace(" ", "_"))
        if ours:
            return ours
    return None


class VelocityConnector(CourierCsvMixin):
    kind = "velocity"

    def _post(self, ctx: SyncContext, path: str, body: dict[str, Any]) -> dict[str, Any]:
        base = str(ctx.config.get("base_url") or BASE).rstrip("/")
        auth = ctx.secret if ctx.config.get("auth_scheme") == "raw" else f"Bearer {ctx.secret}"
        return call(ctx, "Velocity", "POST", f"{base}/{path}", json=body, headers={"Authorization": auth})

    # ------------------------------------------------------------------ fetch
    def fetch(self, ctx: SyncContext) -> list[RawRecord]:
        start = min(ctx.since, ctx.until - timedelta(days=int(ctx.config.get("track_days", 60))))
        out = list(self._list(ctx, start, ctx.until))
        statuses: dict[str, str | None] = {}
        cod: dict[str, bool] = {}
        for rec in out:
            awb = rec.payload["tracking_number"]
            statuses[awb] = _status(rec.payload.get("sub_status"), rec.payload.get("status"))
            cod[awb] = bool(rec.payload.get("is_cod")) or bool(rec.payload.get("cod_amount"))
        ctx.notes["shipments_listed"] = len(statuses)

        unlisted = [a for a in ctx.open_awbs if a not in statuses]
        for i, group in enumerate(chunked(unlisted, 50)):
            if i:
                ctx.sleep(float(ctx.config.get("tracking_interval_seconds", TRACKING_GAP)))
            for awb, item in (self._post(ctx, "order-tracking", {"awbs": group}).get("result") or {}).items():
                rec = _tracking_record(awb, item)
                out.append(rec)
                statuses[awb] = _status(rec.payload["tracking_data"].get("shipment_status"))

        # what the first sync of each day re-reads
        daily = ctx.changed_since is None or ist_date(ctx.changed_since) < ctx.until
        charges = [a for a, st in statuses.items() if self._charges_due(ctx.stored.get(a), st, daily)]
        remits = [a for a, st in statuses.items() if cod.get(a, True) and st not in ("created", "cancelled", "rto", "lost")
                  and not (ctx.stored.get(a) or {}).get("cod_remitted_at")]
        calls = 0
        for path, prefix, awbs in (("shipping-charges", "charges", charges), ("cod-remittance", "cod", remits)):
            for group in chunked(awbs, 100):
                if calls:  # charges and COD treated as one budget
                    ctx.sleep(float(ctx.config.get("finance_interval_seconds", FINANCE_GAP)))
                calls += 1
                for item in self._post(ctx, path, {"awbs": group}).get("data") or []:
                    if item.get("tracking_number") and not item.get("error"):
                        out.append(RawRecord(external_id=f"{prefix}:{item['tracking_number']}", payload=item))
        return out

    @staticmethod
    def _charges_due(row: dict[str, Any] | None, status: str | None, daily: bool) -> bool:
        if status == "created":
            return False
        return daily or status in OPEN or row is None or row.get("freight_minor") is None or row.get("status") != status

    def _list(self, ctx: SyncContext, start: date, end: date) -> Iterator[RawRecord]:
        """The account's shipments created from start to end (IST days), each once."""
        span = {"date_field": "created_at", "per_page": PAGE, "sort_order": "asc",
                "start_time": int(datetime.combine(start, time.min, IST).timestamp()),
                "end_time": int(datetime.combine(end, time.max, IST).timestamp())}
        page, read = 1, 0
        while True:
            body = self._post(ctx, "shipments", {**span, "page": page})
            items = body.get("data")
            if not isinstance(items, list):
                raise ConnectorError("bad_response", "Velocity's shipment list came back in an unexpected shape")
            total = int((body.get("meta") or {}).get("total") or 0)
            if page == 1 and total > MAX_RESULTS and start < end:
                middle = start + (end - start) // 2
                yield from self._list(ctx, start, middle)
                yield from self._list(ctx, middle + timedelta(days=1), end)
                return
            read += len(items)
            for item in items:
                rec = _listed_record(item)
                if rec:
                    yield rec
            if not items or read >= total:
                return
            page += 1
            ctx.sleep(LIST_GAP)

    # ------------------------------------------------------------------ normalize
    def normalize_api(self, rec: RawRecord, ctx: SyncContext) -> list[dict[str, Any]]:
        kind = rec.external_id.split(":", 1)[0]
        p = rec.payload
        if kind not in ("shipment", "tracking", "charges", "cod"):
            raise ConnectorError("bad_record", f"unknown Velocity record {kind}")
        awb = str(p["awb"] if kind == "tracking" else p["tracking_number"])
        s: dict[str, Any] = {"courier": self.courier(ctx), "awb": awb}
        row = ctx.stored.get(awb) or {}
        order = None
        if kind == "shipment":
            s["status"] = status = _status(p.get("sub_status"), p.get("status"))
            order = (p.get("order") or {}).get("display_id")
            s["shipped_at"] = iso(_shipped_at(p, status, known=bool(row)))
            if status == "delivered":
                s["delivered_at"] = iso(_moment(p, {"delivered"}, last=True))
            s["cod_amount_minor"] = 0 if p.get("is_cod") is False else to_minor_or_none(p.get("cod_amount"), field="cod_amount")
        elif kind == "tracking":
            data = p.get("tracking_data") or {}
            track = (data.get("shipment_track") or [{}])[0] or {}
            s["status"] = status = _status(data.get("shipment_status"))
            order = track.get("order_id")
            s["shipped_at"] = iso(when(track.get("pickup_date")))
            if status == "delivered":
                s["delivered_at"] = iso(when(track.get("delivered_date")))
        elif kind == "charges":
            if not p.get("charges"):
                return []  # not billed yet: that is not the same as free
            field = "amount_with_gst" if ctx.config.get("include_gst") else "amount_without_gst"
            totals = {"freight_minor": 0}
            for c in p["charges"]:
                line = "rto_charge_minor" if _is_rto(c.get("event_type")) else "freight_minor"
                sign = -1 if str(c.get("transaction_type", "")).lower() == "credit" else 1
                totals[line] = totals.get(line, 0) + sign * to_minor(c.get(field) or Decimal(0), field="charge amount")
            s.update({k: max(v, 0) for k, v in totals.items()})
        else:
            s["cod_amount_minor"] = to_minor_or_none(p.get("cod_amount"), field="cod_amount")
            s["cod_remitted_at"] = iso(when(p.get("remittance_date"))) if p.get("utr_no") else None
        # the store's own link to its order is kept; Velocity's order id only fills a gap
        if order and not row.get("order_id"):
            s["order_external_id"] = str(order)
        return [s]


# ---------------------------------------------------------------------- helpers

def _is_rto(event_type: object) -> bool:
    """rto_risk_service_charge is a fee for scoring an order before it ships, not a return."""
    words = str(event_type or "").lower().split("_")
    return "rto" in words and "risk" not in words


def _listed_record(item: Any) -> RawRecord | None:
    a = item.get("attributes", item) if isinstance(item, dict) else None
    if not isinstance(a, dict) or not a.get("tracking_number"):
        return None  # not handed to a carrier yet
    kept = pick(a, "tracking_number", "status", "sub_status", "created_at", "cod_amount", "is_cod", "zone", "applied_weight")
    kept["carrier"] = pick(a.get("carrier"), "name")
    kept["order"] = pick(a.get("order"), "display_id", "external_id", "channel")
    kept["shipment_milestones"] = [pick(m, "milestone", "milestone_at") for m in a.get("shipment_milestones") or []]
    kept["tracking_details"] = [pick(e, "status", "event_date_time") for e in a.get("tracking_details") or []]
    kept["tracking_number"] = str(a["tracking_number"])
    return RawRecord(external_id=f"shipment:{a['tracking_number']}", payload=kept)


def _tracking_record(awb: str, item: Any) -> RawRecord:
    data = (item or {}).get("tracking_data") or {}
    kept = pick(data, "shipment_status")
    kept["shipment_track"] = [pick(t, "order_id", "pickup_date", "delivered_date") for t in data.get("shipment_track") or []]
    return RawRecord(external_id=f"tracking:{awb}", payload={"awb": awb, "tracking_data": kept})


def _moment(p: dict[str, Any], names: set[str], *, last: bool = False) -> datetime | None:
    """When the shipment reached one of these stages, from its milestones, else its scan history."""
    for key, name, at in (("shipment_milestones", "milestone", "milestone_at"),
                          ("tracking_details", "status", "event_date_time")):
        times = [t for e in p.get(key) or [] if str(e.get(name) or "").lower() in names and (t := when(e.get(at)))]
        if times:
            return max(times) if last else min(times)
    return None


def _shipped_at(p: dict[str, Any], status: str | None, *, known: bool) -> datetime | None:
    found = _moment(p, {"picked_up", "in_transit"})
    if found or known or status in (None, "created", "cancelled"):
        return found
    return when(p.get("created_at"))  # on its way without a pickup scan: the day it was booked
