"""Meta Ads: daily spend per ad account, for the marketing line of the P&L.

API: GET https://graph.facebook.com/{version}/act_{ad_account_id}/insights
  level=account, time_increment=1, time_range={"since","until"}, fields=spend,account_currency
  header "Authorization: Bearer <token>" (a system-user token with ads_read)
  paging.next for more pages.
Spend is in the account currency, major units, before GST (Meta India invoices
18% GST on top, which is input credit).

One ledger line per account per day: out, "Meta Ads", dedupe meta_ads:<account>:<day>.
Meta restates recent days, so each sync re-reads from `since` and the line's amount
follows. The card or bank charge that pays Meta is then a transfer, not a second
marketing cost: categorize those lines "Inter-account transfer".

Config: ad_account_id (digits, without act_), api_version (default below).
"""

from __future__ import annotations

import csv
import io
import json
from typing import Any

from .base import Batch, ConnectorError, RawRecord, SyncContext, parse_when
from .http import json_of, request
from .money import to_minor

DEFAULT_VERSION = "v23.0"


class MetaAdsConnector:
    kind = "meta_ads"

    def _account(self, ctx: SyncContext) -> str:
        account = str(ctx.config.get("ad_account_id", "")).strip().removeprefix("act_")
        if not account.isdigit():
            raise ConnectorError("config", "the Meta Ads source needs ad_account_id (digits)")
        return account

    def fetch(self, ctx: SyncContext) -> list[RawRecord]:
        account = self._account(ctx)
        version = ctx.config.get("api_version", DEFAULT_VERSION)
        url: str | None = f"https://graph.facebook.com/{version}/act_{account}/insights"
        params: dict[str, Any] | None = {
            "level": "account", "time_increment": 1, "fields": "spend,account_currency", "limit": 100,
            "time_range": json.dumps({"since": ctx.since.isoformat(), "until": ctx.until.isoformat()}),
        }
        out: list[RawRecord] = []
        while url:
            body = json_of(request(ctx.http, "GET", url, sleep=ctx.sleep, params=params,
                                   headers={"Authorization": f"Bearer {ctx.secret}"}))
            for row in body.get("data") or []:
                out.append(RawRecord(external_id=f"{account}:{row['date_start']}", payload=row))
            url = (body.get("paging") or {}).get("next")
            params = None  # the next link carries its own query
        return out

    def parse_csv(self, text: str, ctx: SyncContext) -> list[RawRecord]:
        """Ads Manager export by day: needs columns 'Day' (or 'Reporting starts') and 'Amount spent (INR)'."""
        account = self._account(ctx)
        out = []
        for row in csv.DictReader(io.StringIO(text.lstrip("﻿"))):
            r = {k.strip().lower(): (v or "").strip() for k, v in row.items() if k}
            day = r.get("day") or r.get("reporting starts") or r.get("date")
            spend = next((v for k, v in r.items() if k.startswith("amount spent")), None) or r.get("spend")
            if not day or spend is None:
                raise ConnectorError("csv_columns", "the Meta export needs Day and Amount spent columns")
            when = parse_when(day)
            assert when is not None
            out.append(RawRecord(external_id=f"{account}:{when.date().isoformat()}",
                                 payload={"date_start": when.date().isoformat(), "spend": spend, "_from_csv": True}))
        return out

    def normalize(self, records: list[RawRecord], ctx: SyncContext) -> Batch:
        account = self._account(ctx)
        batch = Batch()
        for rec in records:
            batch.raw.append(rec)
            row = rec.payload
            amount = to_minor(row.get("spend") or "0", field="spend")
            day = row["date_start"]
            batch.transactions.append({
                "dedupe_key": f"meta_ads:{account}:{day}", "occurred_on": day, "amount_minor": amount,
                "currency": row.get("account_currency") or "INR", "direction": "out", "category_key": "ads_meta",
                "description": f"Meta Ads spend, account {account}", "external_ref": f"act_{account}",
                "attributes": {"ad_account_id": account},
            })
        return batch
