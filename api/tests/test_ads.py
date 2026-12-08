from __future__ import annotations

import json
from urllib.parse import parse_qs

import httpx
import pytest

from app.connectors import ConnectorError
from app.connectors.google_ads import GoogleAdsConnector
from app.connectors.meta_ads import MetaAdsConnector


def test_meta_insights_paging_and_lines(make_ctx):
    def handler(req: httpx.Request) -> httpx.Response:
        assert req.headers["Authorization"] == "Bearer meta-token"
        assert "access_token" not in str(req.url), "the token never goes in the URL"
        if "after=" not in str(req.url):
            assert req.url.params["time_increment"] == "1" and req.url.params["level"] == "account"
            assert json.loads(req.url.params["time_range"]) == {"since": "2026-11-01", "until": "2026-11-30"}
            return httpx.Response(200, json={
                "data": [{"spend": "1234.56", "account_currency": "INR", "date_start": "2026-11-01", "date_stop": "2026-11-01"}],
                "paging": {"next": "https://graph.facebook.com/v23.0/act_123/insights?after=XYZ"}})
        return httpx.Response(200, json={"data": [
            {"spend": "0", "account_currency": "INR", "date_start": "2026-11-02", "date_stop": "2026-11-02"}]})
    ctx = make_ctx({"ad_account_id": "act_123"}, secret="meta-token", handler=handler)
    c = MetaAdsConnector()
    batch = c.normalize(c.fetch(ctx), ctx)
    assert str(ctx.recorder.requests[0].url).startswith("https://graph.facebook.com/v23.0/act_123/insights?")
    t1, t2 = batch.transactions
    assert t1 == {"dedupe_key": "meta_ads:123:2026-11-01", "occurred_on": "2026-11-01", "amount_minor": 123456,
                  "currency": "INR", "direction": "out", "category_key": "ads_meta",
                  "description": "Meta Ads spend, account 123", "external_ref": "act_123",
                  "attributes": {"ad_account_id": "123"}}
    assert t2["amount_minor"] == 0


def test_meta_needs_an_account(make_ctx):
    with pytest.raises(ConnectorError):
        MetaAdsConnector().fetch(make_ctx({"ad_account_id": "acme"}))


def test_meta_csv(make_ctx):
    csv = "Day,Campaign name,Amount spent (INR)\n2026-11-03,All,\"2,000.10\"\n"
    ctx = make_ctx({"ad_account_id": "123"})
    c = MetaAdsConnector()
    [t] = c.normalize(c.parse_csv(csv, ctx), ctx).transactions
    assert t["amount_minor"] == 200010 and t["occurred_on"] == "2026-11-03"


GOOGLE_SECRET = json.dumps({"developer_token": "DEV", "client_id": "cid", "client_secret": "cs", "refresh_token": "rt"})


def test_google_token_refresh_and_search_stream(make_ctx):
    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.host == "oauth2.googleapis.com":
            form = parse_qs(req.content.decode())
            assert form["grant_type"] == ["refresh_token"] and form["refresh_token"] == ["rt"]
            return httpx.Response(200, json={"access_token": "ya29.token", "expires_in": 3599})
        assert req.url.path == "/v22/customers/1234567890/googleAds:searchStream"
        assert req.headers["Authorization"] == "Bearer ya29.token" and req.headers["developer-token"] == "DEV"
        assert req.headers["login-customer-id"] == "9876543210"
        q = json.loads(req.content)["query"]
        assert "BETWEEN '2026-11-01' AND '2026-11-30'" in q
        return httpx.Response(200, json=[
            {"results": [{"customer": {"currencyCode": "INR"}, "segments": {"date": "2026-11-01"}, "metrics": {"costMicros": "1500125000"}}]},
            {"results": [{"segments": {"date": "2026-11-02"}, "metrics": {}}]}])
    ctx = make_ctx({"customer_id": "123-456-7890", "login_customer_id": "987-654-3210"}, secret=GOOGLE_SECRET, handler=handler)
    c = GoogleAdsConnector()
    t1, t2 = c.normalize(c.fetch(ctx), ctx).transactions
    assert t1["amount_minor"] == 150013 and t1["category_key"] == "ads_google" and t1["dedupe_key"] == "google_ads:1234567890:2026-11-01"
    assert t1["description"] == "Google Ads spend, account 123-456-7890"
    assert t2["amount_minor"] == 0


def test_google_bad_secret_and_customer(make_ctx):
    with pytest.raises(ConnectorError) as e:
        GoogleAdsConnector().fetch(make_ctx({"customer_id": "1234567890"}, secret="not json"))
    assert e.value.code == "config" and "not json" not in e.value.message
    with pytest.raises(ConnectorError):
        GoogleAdsConnector().fetch(make_ctx({"customer_id": "123"}, secret=GOOGLE_SECRET))


def test_google_csv_report(make_ctx):
    csv = "Campaign performance\nNovember 1, 2026 - November 30, 2026\nDay,Cost\n2026-11-01,\"1,500.13\"\nTotal: Account,1500.13\n"
    ctx = make_ctx({"customer_id": "1234567890"})
    c = GoogleAdsConnector()
    [t] = c.normalize(c.parse_csv(csv, ctx), ctx).transactions
    assert t["amount_minor"] == 150013
