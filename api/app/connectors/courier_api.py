"""What the courier connectors that talk to an API share: one call helper that knows when the
founder has to reconnect, and timestamps that never fail a sync."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from .base import ConnectorError, SyncContext, parse_when
from .http import json_of, request


def call(ctx: SyncContext, who: str, method: str, url: str, **kw: Any) -> Any:
    """The JSON answer. A 401 means the saved key expired or was revoked, so the source is flagged
    and the Connections page asks for a new one; anything else is retried at the next sync."""
    resp = request(ctx.http, method, url, sleep=ctx.sleep, raise_errors=False, **kw)
    if resp.status_code == 401:
        if ctx.needs_reauth:
            ctx.needs_reauth()
        raise ConnectorError("reauth_required", f"{who} no longer accepts the saved key; the founder must reconnect it")
    if resp.status_code == 403:
        raise ConnectorError("auth", f"{who} refused the request (403)")
    if resp.is_error:
        raise ConnectorError(f"http_{resp.status_code}", f"{who} returned {resp.status_code} for {resp.request.url.path}")
    body = json_of(resp)
    if not isinstance(body, dict):
        raise ConnectorError("bad_response", f"{who} answered in an unexpected shape")
    return body


def when(value: object) -> datetime | None:
    """A courier's timestamp, or None when it is missing or unreadable."""
    try:
        return parse_when(value)
    except (ConnectorError, ValueError, OverflowError):
        return None


def pick(obj: Any, *keys: str) -> dict[str, Any]:
    """Only these fields: courier answers carry customers' names, phones and addresses, which
    Founder OS does not store."""
    return {k: obj[k] for k in keys if k in obj} if isinstance(obj, dict) else {}
