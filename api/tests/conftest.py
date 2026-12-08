from __future__ import annotations

import json
from collections.abc import Callable
from datetime import date
from pathlib import Path
from typing import Any

import httpx
import pytest

from app.connectors import SyncContext

FIXTURES = Path(__file__).parent / "fixtures"


def fixture(name: str) -> Any:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


class Recorder:
    """A MockTransport that answers with a handler and keeps every request."""

    def __init__(self, handler: Callable[[httpx.Request], httpx.Response]) -> None:
        self.handler = handler
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self.handler(request)

    def client(self) -> httpx.Client:
        return httpx.Client(transport=httpx.MockTransport(self))


@pytest.fixture
def make_ctx() -> Callable[..., SyncContext]:
    def make(config: dict[str, Any] | None = None, *, secret: str = "test-secret", handler=None,
             since: date = date(2026, 11, 1), until: date = date(2026, 11, 30), **kw: Any) -> SyncContext:
        rec = Recorder(handler or (lambda r: httpx.Response(500)))
        ctx = SyncContext(source_id="src-1", workspace_id="ws-1", config=config or {}, secret=secret,
                          since=since, until=until, http=rec.client(), **kw)
        ctx.recorder = rec  # type: ignore[attr-defined]
        return ctx
    return make
