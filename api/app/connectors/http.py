"""HTTP with retry and backoff. Error messages name the host and path only:
query strings can carry tokens, so they never reach a message or a log."""

from __future__ import annotations

import json
from collections.abc import Callable
from decimal import Decimal
from typing import Any

import httpx

from .base import ConnectorError

RETRY_STATUSES = {429, 500, 502, 503, 504}
MAX_WAIT_SECONDS = 120.0


def _where(url: httpx.URL) -> str:
    return f"{url.host}{url.path}"


def _wait(resp: httpx.Response | None, attempt: int) -> float:
    if resp is not None:
        retry_after = resp.headers.get("retry-after")
        if retry_after:
            try:
                return min(float(retry_after), MAX_WAIT_SECONDS)
            except ValueError:
                pass
    return min(2.0 ** attempt, MAX_WAIT_SECONDS)


def request(
    client: httpx.Client,
    method: str,
    url: str,
    *,
    sleep: Callable[[float], None],
    attempts: int = 5,
    retry_statuses: frozenset[int] | set[int] = RETRY_STATUSES,
    raise_errors: bool = True,
    **kwargs: Any,
) -> httpx.Response:
    """retry_statuses: answers worth another attempt. raise_errors=False hands any other
    error response back to the caller (to read an error body), after the retries."""
    last: httpx.Response | None = None
    for attempt in range(1, attempts + 1):
        try:
            resp = client.request(method, url, **kwargs)
        except httpx.TransportError as e:
            if attempt == attempts:
                raise ConnectorError("network", f"{method} {_where(httpx.URL(url))} failed: {type(e).__name__}") from e
            sleep(_wait(None, attempt))
            continue
        last = resp
        if resp.status_code in retry_statuses and attempt < attempts:
            sleep(_wait(resp, attempt))
            continue
        if not raise_errors:
            return resp
        if resp.status_code == 403 and "IP restrictions" in resp.text[:500]:
            # Shopify's app IP allowlist refused this computer's address: the credentials are fine,
            # reconnecting would not help; add the address to the allowlist (or set SYNC_IPV4_ONLY)
            raise ConnectorError("ip_blocked", f"{_where(resp.request.url)} refused this server's IP address "
                                               "(not on the app's IP allowlist)")
        if resp.status_code in (401, 403):
            raise ConnectorError("auth", f"{_where(resp.request.url)} refused the credentials ({resp.status_code})")
        if resp.is_error:
            raise ConnectorError(f"http_{resp.status_code}", f"{method} {_where(resp.request.url)} returned {resp.status_code}")
        return resp
    assert last is not None
    raise ConnectorError(f"http_{last.status_code}", f"{method} {_where(last.request.url)} kept returning {last.status_code}")


def json_of(resp: httpx.Response) -> Any:
    """JSON with decimals kept exact: 45.1 arrives as Decimal('45.1'), never a float."""
    try:
        return json.loads(resp.text, parse_float=Decimal)
    except ValueError as e:
        raise ConnectorError("bad_response", f"{_where(resp.request.url)} did not return JSON") from e
