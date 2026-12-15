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

Secret, either
  "key_id:key_secret"   API keys the founder pasted on the Connections page (HTTP basic auth), or
  {"access_token", "refresh_token", "expires_at", ...}   a "Connect with Razorpay" (OAuth) grant:
                        Bearer token; refreshed with the app's RAZORPAY_CLIENT_ID / RAZORPAY_CLIENT_SECRET
                        a day before it expires (or when Razorpay refuses it), and the new pair, whose
                        refresh token rotates, is saved back at once.
When Razorpay refuses the saved access for good, the source is flagged so the founder reconnects.
"""

from __future__ import annotations

import csv
import io
import json
from collections.abc import Callable
from datetime import UTC, datetime, time, timedelta
from typing import Any

from .base import IST, Batch, ConnectorError, RawRecord, SyncContext, ist_date, parse_when
from .http import json_of, request
from .money import to_minor

BASE = "https://api.razorpay.com/v1"
TOKEN_URL = "https://auth.razorpay.com/token"
PAGE = 100
REFRESH_MARGIN = timedelta(days=1)
_now: Callable[[], datetime] = lambda: datetime.now(UTC)  # replaced in tests


class RazorpayConnector:
    kind = "razorpay"

    def fetch(self, ctx: SyncContext) -> list[RawRecord]:
        start = int(datetime.combine(ctx.since, time.min, IST).timestamp())
        end = int(datetime.combine(ctx.until, time.max, IST).timestamp())
        out: list[RawRecord] = []
        skip = 0
        while True:
            params = {"from": start, "to": end, "count": PAGE, "skip": skip}
            resp = self._get(ctx, f"{BASE}/settlements", params)
            items = json_of(resp).get("items") or []
            out.extend(RawRecord(external_id=s["id"], payload=s) for s in items)
            if len(items) < PAGE:
                return out
            skip += PAGE

    # ------------------------------------------------------------------ auth
    def _get(self, ctx: SyncContext, url: str, params: dict[str, Any]) -> Any:
        if not _oauth(ctx):
            key_id, _, key_secret = ctx.secret.strip().partition(":")
            if not key_id or not key_secret:
                raise ConnectorError("config", "the Razorpay secret must be key_id:key_secret")
            try:
                return request(ctx.http, "GET", url, sleep=ctx.sleep, auth=(key_id, key_secret), params=params)
            except ConnectorError as e:
                if e.code == "auth":  # keys deleted or regenerated in the Razorpay dashboard
                    _reauth(ctx, "Razorpay no longer accepts the saved API keys")
                raise
        for attempt in (1, 2):
            token = self._token(ctx, force_refresh=attempt == 2)
            try:
                return request(ctx.http, "GET", url, sleep=ctx.sleep, params=params,
                               headers={"Authorization": f"Bearer {token}"})
            except ConnectorError as e:
                if e.code != "auth" or attempt == 2:
                    if e.code == "auth":
                        _reauth(ctx, "Razorpay refused the saved access")
                    raise
        raise AssertionError("unreachable")

    def _token(self, ctx: SyncContext, *, force_refresh: bool = False) -> str:
        cred = _credentials(ctx)
        expires = cred.get("expires_at")
        if not force_refresh and (not expires or datetime.fromisoformat(str(expires)) - _now() > REFRESH_MARGIN):
            return str(cred.get("access_token") or "")
        return self._refresh(ctx, cred)

    def _refresh(self, ctx: SyncContext, cred: dict[str, Any]) -> str:
        client_id = ctx.app_env.get("RAZORPAY_CLIENT_ID")
        client_secret = ctx.app_env.get("RAZORPAY_CLIENT_SECRET")
        if not client_id or not client_secret:
            raise ConnectorError("missing_credentials",
                                 "set RAZORPAY_CLIENT_ID and RAZORPAY_CLIENT_SECRET so the worker can refresh Razorpay access")
        if not cred.get("refresh_token"):
            _reauth(ctx, "Razorpay gave no refresh token")
        try:
            resp = request(ctx.http, "POST", TOKEN_URL, sleep=ctx.sleep,
                           json={"client_id": client_id, "client_secret": client_secret,
                                 "grant_type": "refresh_token", "refresh_token": cred["refresh_token"]},
                           headers={"Accept": "application/json"})
        except ConnectorError as e:
            if e.code in ("auth", "http_400"):  # refresh token expired (180 days) or access revoked
                _reauth(ctx, "Razorpay refused to renew the saved access")
            raise
        data = json_of(resp)
        if not isinstance(data, dict) or not data.get("access_token"):
            raise ConnectorError("bad_response", "Razorpay returned no access token on refresh")
        fresh = {**cred,
                 "access_token": data["access_token"],
                 "refresh_token": data.get("refresh_token", cred.get("refresh_token")),
                 "public_token": data.get("public_token", cred.get("public_token")),
                 "expires_at": (_now() + timedelta(seconds=int(data["expires_in"]))).isoformat()
                 if data.get("expires_in") else None}
        ctx.secret = json.dumps(fresh)
        if ctx.save_secret:  # the old refresh token stops working now: save before anything else can fail
            ctx.save_secret(ctx.secret)
        return str(fresh["access_token"])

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


def _oauth(ctx: SyncContext) -> bool:
    return ctx.secret.lstrip().startswith("{")


def _credentials(ctx: SyncContext) -> dict[str, Any]:
    try:
        cred = json.loads(ctx.secret)
    except ValueError:
        cred = None
    if not isinstance(cred, dict) or not cred.get("access_token"):
        raise ConnectorError("missing_credentials", "the stored Razorpay access cannot be read")
    return cred


def _reauth(ctx: SyncContext, why: str) -> None:
    if ctx.needs_reauth:
        ctx.needs_reauth()
    raise ConnectorError("reauth_required", f"{why}; the founder must reconnect Razorpay")
