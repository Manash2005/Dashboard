from __future__ import annotations

import threading
from concurrent.futures import wait
from datetime import date
from typing import Any

import httpx

from app.connectors import ConnectorError
from app.sync import scheduler as sched
from app.sync.run import ALREADY_RUNNING, Result, Supabase
from tests.conftest import Recorder
from tests.test_sync import SERVICE_KEY, SOURCE_ID, FakePostgrest, shopify_api, source


class FakeDb:
    """The worker's view of the database: the due list plus the run calls."""

    def __init__(self, due: list[dict[str, Any]]) -> None:
        self.due = due
        self.calls: list[tuple[str, dict[str, Any]]] = []

    def rpc(self, name: str, args: dict[str, Any]) -> Any:
        self.calls.append((name, args))
        if name == "connector_due_sources":  # as the database: skip excluded unless requested, then limit
            skip = set(args.get("p_exclude") or [])
            rows = [r for r in self.due if r["source_id"] not in skip or r.get("requested")]
            return rows[: args.get("p_limit", 20)]
        if name == "connector_start_run":
            return "run-x"
        return None


VAULT = "vault:5b0c9d1e-0000-4000-8000-000000000001"


def row(sid: str, *, kind: str = "delhivery", ref: str = VAULT, requested: bool = False) -> dict[str, Any]:
    return {"source_id": sid, "workspace_id": "ws-1", "kind": kind, "credentials_ref": ref, "requested": requested}


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def make(due, sync_fn, *, workers=3, env=None, clock=None):
    events: list[tuple[str, dict[str, Any]]] = []
    db = FakeDb(due)
    s = sched.Scheduler(db, httpx.Client(), env or {}, workers=workers, clock=clock or Clock(),
                        log=lambda event, **f: events.append((event, f)), sync_fn=sync_fn)
    return s, db, events


def ok(_db, _http, sid, env=None):
    return Result(f"run-{sid}", "success", {"orders_new": 1})


def test_runs_every_due_source_once_and_returns():
    seen: list[str] = []
    lock = threading.Lock()

    def fn(db, http, sid, env=None):
        with lock:
            seen.append(sid)
        db.due = [r for r in db.due if r["source_id"] != sid]  # a finished source is no longer due
        return ok(db, http, sid)

    s, _db, events = make([row("a"), row("b"), row("c"), row("d")], fn, workers=2)
    s.run_once()
    s.close()
    assert sorted(seen) == ["a", "b", "c", "d"]
    assert sum(e == "sync_finished" for e, _ in events) == 4
    assert events[0][0] == "run_started" and events[-1] == ("run_finished", {"syncs": 4, "seconds": 0.0})


def test_a_run_with_nothing_due_still_logs_that_it_finished():
    s, db, events = make([], ok)
    s.run_once()
    s.close()
    assert [e for e, _ in events] == ["run_started", "run_finished"]
    assert events[-1][1]["syncs"] == 0 and db.calls[0][0] == "connector_due_sources"


def test_never_runs_a_source_twice_at_once_and_respects_the_worker_limit():
    gate = threading.Event()

    def slow(db, http, sid, env=None):
        gate.wait(5)
        db.due = [r for r in db.due if r["source_id"] != sid]  # its run has started: not due any more
        return ok(db, http, sid)

    s, _db, _ = make([row("a"), row("b"), row("c")], slow, workers=2)
    assert s.tick() == ["a", "b"]
    assert s.tick() == []            # full: a and b still running, c waits
    gate.set()
    wait(list(s.inflight.values()))
    assert s.tick() == ["c"]         # a and b are done and reaped; c starts
    s.close()


def test_one_crashing_source_does_not_stop_the_others():
    def fn(db, http, sid, env=None):
        if sid == "bad":
            raise RuntimeError("boom")
        db.due = [r for r in db.due if r["source_id"] != sid]
        return ok(db, http, sid)

    clock = Clock()
    s, _db, events = make([row("bad"), row("good")], fn, clock=clock)
    s.run_once()
    assert ("sync_crashed", {"source": "bad", "kind": "delhivery", "error": "RuntimeError"}) in events
    assert any(e == "sync_finished" and f["source"] == "good" for e, f in events)
    # the crashed source cools down instead of being retried on every poll
    assert s.tick() == []
    clock.now += sched.COOLDOWN_SECONDS + 1
    assert s.tick() == ["bad"]
    s.close()


def test_scheduled_pass_skips_sources_whose_secret_is_not_here():
    calls: list[str] = []
    s, _db, events = make([row("env1", ref="SOME_TOKEN")], lambda db, h, sid, env=None: calls.append(sid))
    assert s.tick() == [] and calls == []
    assert events[0][0] == "skipped" and events[0][1]["reason"] == "credentials_not_on_this_worker"
    s.close()


def test_sync_now_runs_even_right_after_a_quiet_skip():
    calls: list[str] = []

    def fn(db, http, sid, env=None):
        calls.append(sid)
        return ok(db, http, sid)

    s, db, _ = make([row("env1", ref="SOME_TOKEN")], fn)
    assert s.tick() == []                       # on schedule: skipped quietly
    db.due = [row("env1", ref="SOME_TOKEN", requested=True)]
    assert s.tick() == ["env1"]                 # the founder asked: it runs
    s.close()
    assert calls == ["env1"]


def test_sources_it_cannot_run_never_crowd_out_the_rest():
    stuck = [row(f"stuck{i:02d}", ref="NOT_HERE") for i in range(15)]   # sorted first, like never-ran sources
    ran: list[str] = []

    def fn(db, http, sid, env=None):
        ran.append(sid)
        db.due = [r for r in db.due if r["source_id"] != sid]
        return ok(db, http, sid)

    s, _db, _ = make([*stuck, row("healthy")], fn)
    s.run_once()
    s.close()
    assert ran == ["healthy"]


def test_placeholder_refs_are_not_mistaken_for_vault_secrets():
    calls: list[str] = []
    s, _db, events = make([row("seed", ref="vault://test/acme/shopify")], lambda db, h, sid, env=None: calls.append(sid))
    assert s.tick() == [] and calls == [] and events[0][0] == "skipped"
    s.close()


def test_sync_now_on_such_a_source_leaves_a_failed_run_the_founder_can_see():
    def refuse(db, http, sid, env=None):
        raise ConnectorError("missing_credentials", "no stored credentials")

    s, db, _ = make([row("env1", ref="SOME_TOKEN", requested=True)], refuse)
    s.run_once()
    s.close()
    names = [c[0] for c in db.calls]
    i = names.index("connector_start_run")
    assert names[i + 1] == "connector_finish_run"
    assert db.calls[i + 1][1] == {"p_run_id": "run-x", "p_status": "failed", "p_error_code": "missing_credentials",
                               "p_error": "no stored credentials"}


def test_a_run_already_going_elsewhere_is_left_alone():
    def busy(db, http, sid, env=None):
        raise ConnectorError(ALREADY_RUNNING, "busy")

    s, db, events = make([row("a", requested=True)], busy)
    s.run_once()
    s.close()
    assert ("skipped", {"source": "a", "kind": "delhivery", "reason": "already_running"}) in events
    assert "connector_finish_run" not in [c[0] for c in db.calls]


def test_forever_loop_polls_until_stopped_and_survives_a_db_outage():
    polls = {"n": 0}
    stop = threading.Event()

    class FlakyDb(FakeDb):
        def rpc(self, name, args):
            if name != "connector_due_sources":  # a poll also asks for uploads
                return None
            polls["n"] += 1
            if polls["n"] == 1:
                raise ConnectorError("network", "down")
            stop.set()
            return []

    events: list[tuple[str, dict[str, Any]]] = []
    s = sched.Scheduler(FlakyDb([]), httpx.Client(), {}, log=lambda e, **f: events.append((e, f)), sync_fn=ok)
    s.run_forever(stop, poll=0.01)
    s.close()
    assert polls["n"] == 2 and ("poll_failed", {"error_code": "network"}) in events


# ---------------------------------------------------------------- with the real sync and PostgREST shapes

class DuePostgrest(FakePostgrest):
    def __call__(self, req: httpx.Request) -> httpx.Response:
        if req.url.path == "/rest/v1/rpc/connector_due_sources":
            self.calls.append(("connector_due_sources", {}))
            done = any(c[0] == "connector_finish_run" for c in self.calls)
            return httpx.Response(200, json=[] if done else [
                {"source_id": SOURCE_ID, "workspace_id": "ws-1", "kind": "shopify",
                 "credentials_ref": "TEST_SOURCE_SECRET", "requested": False}])
        if req.url.path == "/rest/v1/rpc/connector_start_run" and getattr(self, "busy", False):
            return httpx.Response(500, json={"code": "55006", "message": "a sync is already running for this source"})
        return super().__call__(req)


def test_scheduler_drives_a_real_sync_end_to_end(monkeypatch):
    monkeypatch.setattr("app.sync.run._today", lambda: date(2026, 11, 30))
    fake = DuePostgrest(source("shopify", config={"shop": "acme-test.myshopify.com"}))
    db = Supabase("https://ref.supabase.test", SERVICE_KEY, Recorder(fake).client(), sleep=lambda s: None)
    events: list[tuple[str, dict[str, Any]]] = []
    s = sched.Scheduler(db, Recorder(shopify_api).client(), {"TEST_SOURCE_SECRET": "shpat_secret_value"},
                        log=lambda e, **f: events.append((e, f)))
    s.run_once()
    s.close()
    finished = [f for e, f in events if e == "sync_finished"]
    assert finished and finished[0]["status"] == "success" and finished[0]["stats"]["orders_new"] == 3
    assert all("shpat_secret_value" not in repr(f) for _, f in events)


def test_already_running_is_not_retried_by_the_http_layer():
    fake = DuePostgrest(source("shopify", config={"shop": "acme-test.myshopify.com"}))
    fake.busy = True
    waits: list[float] = []
    db = Supabase("https://ref.supabase.test", SERVICE_KEY, Recorder(fake).client(), sleep=waits.append)
    try:
        db.rpc("connector_start_run", {"p_source_id": SOURCE_ID})
        raise AssertionError("expected a refusal")
    except ConnectorError as e:
        assert e.code == ALREADY_RUNNING
    assert waits == []   # one call, no back-off
