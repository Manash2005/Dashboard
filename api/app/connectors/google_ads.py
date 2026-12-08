"""Google Ads: daily cost per customer account, for the marketing line of the P&L.

API: refresh an OAuth access token at https://oauth2.googleapis.com/token, then
  POST https://googleads.googleapis.com/{version}/customers/{customer_id}/googleAds:searchStream
  headers: Authorization Bearer, developer-token, login-customer-id (manager account, optional)
  GAQL:    SELECT segments.date, metrics.cost_micros, customer.currency_code FROM customer
           WHERE segments.date BETWEEN '<since>' AND '<until>'
Response: a JSON array of batches, each {"results": [{"segments": {"date"}, "metrics": {"costMicros"}}]}.
cost_micros is exact (1,000,000 per rupee), before GST.

One ledger line per account per day: out, "Google Ads", dedupe google_ads:<customer>:<day>.
As with Meta, the card or bank charge that pays Google is a transfer.

Config: customer_id (10 digits, dashes allowed), login_customer_id (optional),
api_version (Google retires versions about a year after release; default below).
Secret: JSON {"developer_token", "client_id", "client_secret", "refresh_token"}.
"""

from __future__ import annotations

import csv
import io
import json
from typing import Any

from .base import Batch, ConnectorError, RawRecord, SyncContext, parse_when
from .http import json_of, request
from .money import micros_to_minor, to_minor

DEFAULT_VERSION = "v22"
TOKEN_URL = "https://oauth2.googleapis.com/token"


def _digits(value: object) -> str:
    return "".join(ch for ch in str(value or "") if ch.isdigit())


class GoogleAdsConnector:
    kind = "google_ads"

    def _customer(self, ctx: SyncContext) -> str:
        cid = _digits(ctx.config.get("customer_id"))
        if len(cid) != 10:
            raise ConnectorError("config", "the Google Ads source needs a 10-digit customer_id")
        return cid

    def fetch(self, ctx: SyncContext) -> list[RawRecord]:
        cid = self._customer(ctx)
        try:
            creds = json.loads(ctx.secret)
            dev_token = creds["developer_token"]
        except (ValueError, KeyError, TypeError) as e:
            raise ConnectorError("config", "the Google Ads secret must be JSON with developer_token, client_id, "
                                           "client_secret and refresh_token") from e
        token = json_of(request(ctx.http, "POST", TOKEN_URL, sleep=ctx.sleep, data={
            "grant_type": "refresh_token", "client_id": creds.get("client_id"),
            "client_secret": creds.get("client_secret"), "refresh_token": creds.get("refresh_token")}))
        access = token.get("access_token")
        if not access:
            raise ConnectorError("auth", "Google did not return an access token")
        headers = {"Authorization": f"Bearer {access}", "developer-token": dev_token}
        login = _digits(ctx.config.get("login_customer_id"))
        if login:
            headers["login-customer-id"] = login
        version = ctx.config.get("api_version", DEFAULT_VERSION)
        query = ("SELECT segments.date, metrics.cost_micros, customer.currency_code FROM customer "
                 f"WHERE segments.date BETWEEN '{ctx.since.isoformat()}' AND '{ctx.until.isoformat()}'")
        body = json_of(request(ctx.http, "POST",
                               f"https://googleads.googleapis.com/{version}/customers/{cid}/googleAds:searchStream",
                               sleep=ctx.sleep, json={"query": query}, headers=headers))
        out: list[RawRecord] = []
        for chunk in body if isinstance(body, list) else [body]:
            for row in (chunk or {}).get("results") or []:
                day = (row.get("segments") or {}).get("date")
                if day:
                    out.append(RawRecord(external_id=f"{cid}:{day}", payload=row))
        return out

    def parse_csv(self, text: str, ctx: SyncContext) -> list[RawRecord]:
        """Google Ads report download by day: columns 'Day' and 'Cost' (rupees)."""
        cid = self._customer(ctx)
        lines = text.lstrip("﻿").splitlines()
        # report downloads start with a title and a date-range line before the header
        start = next((i for i, line in enumerate(lines) if line.lower().startswith(("day,", '"day"'))), 0)
        out = []
        for row in csv.DictReader(io.StringIO("\n".join(lines[start:]))):
            r = {k.strip().lower(): (v or "").strip() for k, v in row.items() if k}
            if not r.get("day") or r["day"].lower().startswith("total"):
                continue
            when = parse_when(r["day"])
            assert when is not None
            day = when.date().isoformat()
            out.append(RawRecord(external_id=f"{cid}:{day}",
                                 payload={"segments": {"date": day}, "cost": r.get("cost", "0"), "_from_csv": True}))
        return out

    def normalize(self, records: list[RawRecord], ctx: SyncContext) -> Batch:
        cid = self._customer(ctx)
        batch = Batch()
        for rec in records:
            batch.raw.append(rec)
            row: dict[str, Any] = rec.payload
            day = row["segments"]["date"]
            if "cost" in row:
                amount = to_minor(row["cost"] or "0", field="cost")
            else:
                amount = micros_to_minor((row.get("metrics") or {}).get("costMicros", "0"))
            batch.transactions.append({
                "dedupe_key": f"google_ads:{cid}:{day}", "occurred_on": day, "amount_minor": amount,
                "currency": (row.get("customer") or {}).get("currencyCode") or "INR",
                "direction": "out", "category_key": "ads_google",
                "description": f"Google Ads spend, account {cid[:3]}-{cid[3:6]}-{cid[6:]}",
                "external_ref": cid, "attributes": {"customer_id": cid},
            })
        return batch
