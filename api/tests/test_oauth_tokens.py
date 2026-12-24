"""Stores connected in the app (Shopify OAuth): tokens come from Vault, expiring
access tokens are refreshed and saved back, and a refused refresh asks the founder
to reconnect."""

from __future__ import annotations

import json
from datetime import UTC, date, datetime
from urllib.parse import parse_qs

import httpx
import pytest

from app.connectors import shopify
from tests.test_sync import FakePostgrest, run, shopify_api, source

NOW = datetime(2026, 12, 8, 10, 0, tzinfo=UTC)
APP_ENV = {"SHOPIFY_CLIENT_ID": "client-id", "SHOPIFY_CLIENT_SECRET": "client-secret"}
SHOP = "acme-test.myshopify.com"


@pytest.fixture(autouse=True)
def frozen_clock(monkeypatch):
    monkeypatch.setattr(shopify, "_now", lambda: NOW)


def oauth_source(**config):
    return source("shopify", credentials_ref="vault:5b0c9d1e-0000-4000-8000-000000000001",
                  config={"shop": SHOP, "connected_via": "oauth", **config})


def stored(access="shpat_old", expires="2026-12-08T11:00:00.000Z", refresh="shprt_old"):
    return json.dumps({"access_token": access, "scope": "read_orders", "expires_at": expires,
                       "refresh_token": refresh, "refresh_token_expires_at": "2027-03-08T10:00:00.000Z"})


def with_refresh(status=200):
    """Shopify: the token endpoint plus the GraphQL API (which wants the new token)."""
    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/admin/oauth/access_token":
            if status != 200:
                return httpx.Response(status, json={"error": "invalid_request"})
            return httpx.Response(200, json={"access_token": "shpat_new", "scope": "read_orders",
                                             "expires_in": 3600, "refresh_token": "shprt_new",
                                             "refresh_token_expires_in": 7776000})
        assert req.headers["X-Shopify-Access-Token"] == "shpat_new"
        return shopify_api(req)
    return handler


def test_vault_token_is_used_without_any_environment_variable():
    fake = FakePostgrest(oauth_source())
    fake.vault = stored()
    result, api = run(fake, shopify_api, env={}, since=date(2026, 11, 1), until=date(2026, 11, 30))
    assert result.status == "success"
    assert api.requests[0].headers["X-Shopify-Access-Token"] == "shpat_old"
    assert all(r.url.path != "/admin/oauth/access_token" for r in api.requests)
    assert fake.calls[0][0] == "connector_credentials"
    assert "connector_save_credentials" not in [c[0] for c in fake.calls]


def test_expiring_token_is_refreshed_and_saved_before_syncing():
    fake = FakePostgrest(oauth_source())
    fake.vault = stored(expires="2026-12-08T10:03:00Z")  # 3 minutes left
    result, api = run(fake, with_refresh(), env=APP_ENV, since=date(2026, 11, 1), until=date(2026, 11, 30))
    assert result.status == "success"
    first = api.requests[0]
    assert first.url == httpx.URL(f"https://{SHOP}/admin/oauth/access_token")
    assert parse_qs(first.content.decode()) == {"client_id": ["client-id"], "client_secret": ["client-secret"],
                                                "grant_type": ["refresh_token"], "refresh_token": ["shprt_old"]}
    saved = json.loads(fake.vault)
    assert saved["access_token"] == "shpat_new" and saved["refresh_token"] == "shprt_new"
    assert saved["expires_at"] == "2026-12-08T11:00:00+00:00"
    names = [c[0] for c in fake.calls]
    assert names.index("connector_save_credentials") < names.index("connector_ingest")
    # only one refresh for the whole sync
    assert sum(r.url.path == "/admin/oauth/access_token" for r in api.requests) == 1
    # tokens never reach the run log
    assert all("shpat" not in json.dumps(c[1]) and "shprt" not in json.dumps(c[1])
               for c in fake.calls if c[0] not in ("connector_save_credentials",))


def test_refused_refresh_asks_the_founder_to_reconnect():
    fake = FakePostgrest(oauth_source())
    fake.vault = stored(expires="2026-12-08T09:00:00Z")
    result, _ = run(fake, with_refresh(status=401), env=APP_ENV, since=date(2026, 11, 1), until=date(2026, 11, 30))
    assert result.status == "failed" and result.error_code == "reauth_required"
    names = [c[0] for c in fake.calls]
    assert "connector_needs_reauth" in names and "connector_save_credentials" not in names
    assert fake.calls[-1][1]["p_error_code"] == "reauth_required"


def test_revoked_token_asks_the_founder_to_reconnect():
    fake = FakePostgrest(oauth_source())
    fake.vault = stored()
    result, _ = run(fake, lambda r: httpx.Response(401), env=APP_ENV, since=date(2026, 11, 1), until=date(2026, 11, 30))
    assert result.error_code == "reauth_required"
    assert "connector_needs_reauth" in [c[0] for c in fake.calls]


def test_refresh_needs_the_app_credentials():
    fake = FakePostgrest(oauth_source())
    fake.vault = stored(expires="2026-12-08T09:00:00Z")
    result, api = run(fake, with_refresh(), env={}, since=date(2026, 11, 1), until=date(2026, 11, 30))
    assert result.error_code == "missing_credentials" and not api.requests


def test_a_source_waiting_for_reconnect_never_starts_a_run():
    fake = FakePostgrest(oauth_source(reauth_required=True))
    fake.vault = stored()
    from app.connectors import ConnectorError
    with pytest.raises(ConnectorError) as e:
        run(fake, shopify_api, env=APP_ENV)
    assert e.value.code == "reauth_required" and fake.calls == []


def test_empty_vault_is_missing_credentials():
    fake = FakePostgrest(oauth_source())
    from app.connectors import ConnectorError
    with pytest.raises(ConnectorError) as e:
        run(fake, shopify_api, env={})
    assert e.value.code == "missing_credentials"
    assert [c[0] for c in fake.calls] == ["connector_credentials"]


def test_an_ip_allowlist_refusal_does_not_ask_the_founder_to_reconnect():
    """Shopify's app IP allowlist answers 403 too, but the token is fine: only our side can fix it."""
    fake = FakePostgrest(oauth_source())
    fake.vault = stored()
    blocked = {"errors": "[API] This app's IP restrictions don't allow requests from 192.0.2.1."}
    result, _ = run(fake, lambda r: httpx.Response(403, json=blocked), env=APP_ENV,
                    since=date(2026, 11, 1), until=date(2026, 11, 30))
    assert result.status == "failed" and result.error_code == "ip_blocked"
    assert "connector_needs_reauth" not in [c[0] for c in fake.calls]


def test_a_revoked_token_still_asks_the_founder_to_reconnect():
    """A plain 403 (app uninstalled, access revoked) is still a reconnect."""
    fake = FakePostgrest(oauth_source())
    fake.vault = stored()
    result, _ = run(fake, lambda r: httpx.Response(403, json={"errors": "Forbidden"}), env=APP_ENV,
                    since=date(2026, 11, 1), until=date(2026, 11, 30))
    assert result.status == "failed" and result.error_code == "reauth_required"
    assert "connector_needs_reauth" in [c[0] for c in fake.calls]


def test_sync_ipv4_only_binds_requests_to_ipv4(monkeypatch):
    from app.sync.run import http_client
    monkeypatch.setenv("SYNC_IPV4_ONLY", "1")
    with http_client() as c:
        assert c._transport._pool._local_address == "0.0.0.0"
    monkeypatch.delenv("SYNC_IPV4_ONLY")
    with http_client() as c:
        assert c._transport._pool._local_address is None
