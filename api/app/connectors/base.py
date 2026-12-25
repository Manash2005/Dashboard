"""The Connector protocol and the canonical batch every connector produces.

A connector does two things:
  fetch(ctx)              -> list[RawRecord]   source objects exactly as received
  normalize(records, ctx) -> Batch             canonical orders / shipments / ledger lines

and, as the fallback when an API is unavailable, parse_csv(text, ctx) -> list[RawRecord]
so a CSV export flows through the same normalize().

The batch is written by public.connector_ingest (supabase/migrations/..._connector_ingest.sql),
which is idempotent: re-running a sync never duplicates rows.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Protocol

import httpx

IST = timezone(timedelta(hours=5, minutes=30), "IST")


class ConnectorError(Exception):
    """A failure with a machine code (safe for the admin view) and a message that
    never contains secrets."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class RawRecord:
    external_id: str
    payload: dict[str, Any]


@dataclass
class Batch:
    raw: list[RawRecord] = field(default_factory=list)
    orders: list[dict[str, Any]] = field(default_factory=list)
    shipments: list[dict[str, Any]] = field(default_factory=list)
    transactions: list[dict[str, Any]] = field(default_factory=list)
    # products on each order: [{"order_external_id", "lines": [...]}], saved after the orders
    # by connector_ingest_lines (not part of chunks(): every order must be saved first)
    order_lines: list[dict[str, Any]] = field(default_factory=list)
    # discount codes, checkout ad source, GST by type and refunds per order:
    # [{"order_external_id", ...}], saved after the orders by connector_ingest_extras
    order_extras: list[dict[str, Any]] = field(default_factory=list)
    # online store sessions per day (Shopify analytics): [{"day", "sessions", "cart_sessions",
    # "checkout_sessions", "completed_sessions"}], saved by connector_ingest_sessions
    store_sessions: list[dict[str, Any]] = field(default_factory=list)

    def __len__(self) -> int:
        return len(self.raw) + len(self.orders) + len(self.shipments) + len(self.transactions)

    def to_json(self) -> dict[str, Any]:
        return {
            "raw": [{"external_id": r.external_id, "payload": _plain(r.payload)} for r in self.raw],
            "orders": self.orders,
            "shipments": self.shipments,
            "transactions": self.transactions,
        }

    def chunks(self, size: int = 500) -> Iterator[Batch]:
        """Split for transport. Raw goes first so an order can find its raw record,
        orders before shipments so a shipment can find its order."""
        items: list[tuple[str, Any]] = (
            [("raw", r) for r in self.raw]
            + [("orders", o) for o in self.orders]
            + [("shipments", s) for s in self.shipments]
            + [("transactions", t) for t in self.transactions]
        )
        for i in range(0, len(items), size):
            part = Batch()
            for kind, item in items[i : i + size]:
                getattr(part, kind).append(item)
            yield part


@dataclass
class SyncContext:
    """Everything a connector may use. `secret` is the resolved credential; never log it."""

    source_id: str
    workspace_id: str
    config: dict[str, Any]
    secret: str
    since: date
    until: date
    http: httpx.Client
    open_awbs: list[str] = field(default_factory=list)          # couriers: AWBs to refresh
    awb_courier: dict[str, str] = field(default_factory=dict)   # AWB -> courier key stored on the shipment
    stored: dict[str, dict[str, Any]] = field(default_factory=dict)  # couriers: AWB -> the shipment as saved
    sleep: Callable[[float], None] = lambda _s: None
    changed_since: datetime | None = None                       # incremental syncs: objects changed after this
    app_env: dict[str, str] = field(default_factory=dict)       # app-level OAuth client id / secret
    save_secret: Callable[[str], None] | None = None            # store a rotated credential at once
    needs_reauth: Callable[[], None] | None = None              # flag that the founder must reconnect
    notes: dict[str, int] = field(default_factory=dict)         # counts the connector reports on the run
    store_sessions: list[dict[str, Any]] = field(default_factory=list)  # read by fetch, put in the batch

    def hashed(self, value: str) -> str:
        """A per-workspace hash for identifiers such as customer ids (no raw PII)."""
        return hashlib.sha256(f"{self.workspace_id}:{value}".encode()).hexdigest()


class Connector(Protocol):
    kind: str

    def fetch(self, ctx: SyncContext) -> list[RawRecord]: ...

    def normalize(self, records: list[RawRecord], ctx: SyncContext) -> Batch: ...

    def parse_csv(self, text: str, ctx: SyncContext) -> list[RawRecord]: ...


# ----------------------------------------------------------------- shared helpers

def _plain(value: Any) -> Any:
    """Raw payloads go back to JSON as received: exact decimals become JSON numbers again."""
    if isinstance(value, Decimal):
        return float(value)  # only JSON numbers with a fraction or exponent become Decimal
    if isinstance(value, dict):
        return {k: _plain(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_plain(v) for v in value]
    return value


def ist_date(moment: datetime) -> date:
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=IST)
    return moment.astimezone(IST).date()


def parse_when(value: object) -> datetime | None:
    """Timestamps as couriers and exports write them. Naive times are IST.
    Day-first for slashed dates (Indian exports)."""
    if value is None:
        return None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return datetime.fromtimestamp(int(value), UTC)
    text = str(value).strip()
    if text in ("", "-", "null", "None", "NA", "N/A"):
        return None
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=IST)
    except ValueError:
        pass
    for fmt in (
        "%Y-%m-%d %H:%M:%S %z",  # Shopify exports: 2026-11-05 10:00:00 +0530
        "%d/%m/%Y %H:%M:%S", "%d/%m/%Y %H:%M", "%d/%m/%Y",
        "%d-%m-%Y %H:%M:%S", "%d-%m-%Y %H:%M", "%d-%m-%Y",
        "%d-%b-%Y %H:%M:%S", "%d-%b-%Y", "%d %b %Y", "%d %b %Y %H:%M",
        "%Y/%m/%d %H:%M:%S", "%Y/%m/%d",
    ):
        try:
            dt = datetime.strptime(text, fmt)
            return dt if dt.tzinfo else dt.replace(tzinfo=IST)
        except ValueError:
            continue
    raise ConnectorError("bad_date", f"cannot read the date {text[:40]!r}")


def iso(moment: datetime | None) -> str | None:
    return moment.isoformat() if moment else None


def chunked(items: list[str], size: int) -> Iterator[list[str]]:
    for i in range(0, len(items), size):
        yield items[i : i + size]
