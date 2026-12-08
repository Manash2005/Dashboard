from __future__ import annotations

from decimal import Decimal

import httpx
import pytest

from app.connectors import ConnectorError
from app.connectors.base import Batch, RawRecord, parse_when
from app.connectors.http import json_of, request
from app.connectors.money import micros_to_minor, to_minor, to_minor_or_none


@pytest.mark.parametrize("value, paise", [
    ("1180.00", 118000), ("1,180.50", 118050), ("0.005", 1), ("0.004", 0), ("₹ 99", 9900),
    (Decimal("45.1"), 4510), (12, 1200), ("-12.5", -1250), ("164.75", 16475),
])
def test_to_minor_is_exact(value, paise):
    assert to_minor(value) == paise


@pytest.mark.parametrize("bad", [None, "", "abc", "NaN", "inf", 1.1])
def test_to_minor_rejects(bad):
    with pytest.raises(ConnectorError):
        to_minor(bad)


def test_optional_and_micros():
    assert to_minor_or_none("") is None and to_minor_or_none("-") is None
    assert micros_to_minor("123450000") == 12345
    assert micros_to_minor("5000") == 1  # 0.005 rupee rounds half up
    assert micros_to_minor(4999) == 0


def test_json_keeps_decimals_exact():
    resp = httpx.Response(200, text='{"a": 45.1, "b": 3}', request=httpx.Request("GET", "https://x.test/"))
    body = json_of(resp)
    assert body == {"a": Decimal("45.1"), "b": 3} and isinstance(body["a"], Decimal)
    # and raw payloads serialize back to plain JSON numbers
    assert Batch(raw=[RawRecord("r", body)]).to_json()["raw"][0]["payload"] == {"a": 45.1, "b": 3}


def test_dates():
    assert parse_when("05/11/2026").isoformat() == "2026-11-05T00:00:00+05:30"  # day first
    assert parse_when("2026-07-30 16:20:31").isoformat() == "2026-07-30T16:20:31+05:30"
    assert parse_when("2026-11-20T04:30:00Z").isoformat() == "2026-11-20T04:30:00+00:00"
    assert parse_when("") is None and parse_when("NA") is None
    with pytest.raises(ConnectorError):
        parse_when("someday")


def _client(responses):
    seq = iter(responses)
    seen = []

    def handler(req):
        seen.append(req)
        return next(seq)
    return httpx.Client(transport=httpx.MockTransport(handler)), seen


def test_retry_after_429_then_success():
    waits = []
    client, seen = _client([httpx.Response(429, headers={"retry-after": "7"}), httpx.Response(503), httpx.Response(200, json={})])
    resp = request(client, "GET", "https://api.test/x", sleep=waits.append)
    assert resp.status_code == 200 and len(seen) == 3 and waits == [7.0, 4.0]


def test_errors_never_carry_the_query_string():
    client, _ = _client([httpx.Response(401)])
    with pytest.raises(ConnectorError) as e:
        request(client, "GET", "https://graph.test/insights?access_token=SECRET123", sleep=lambda s: None)
    assert e.value.code == "auth" and "SECRET123" not in str(e.value) and "graph.test/insights" in str(e.value)
    client, _ = _client([httpx.Response(404)])
    with pytest.raises(ConnectorError) as e:
        request(client, "GET", "https://graph.test/x?token=SECRET123", sleep=lambda s: None)
    assert e.value.code == "http_404" and "SECRET123" not in e.value.message


def test_gives_up_after_attempts():
    client, seen = _client([httpx.Response(500)] * 5)
    with pytest.raises(ConnectorError) as e:
        request(client, "GET", "https://api.test/x", sleep=lambda s: None)
    assert e.value.code == "http_500" and len(seen) == 5


def test_batch_chunks_keep_dependency_order():
    b = Batch(raw=[RawRecord(str(i), {}) for i in range(3)], orders=[{"o": i} for i in range(3)],
              shipments=[{"s": 1}], transactions=[{"t": 1}, {"t": 2}])
    parts = list(b.chunks(4))
    assert [len(p) for p in parts] == [4, 4, 1]
    assert len(parts[0].raw) == 3 and len(parts[0].orders) == 1
    assert parts[1].orders and parts[1].shipments and parts[1].transactions
