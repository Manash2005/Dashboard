"""Contract check: what the Python connectors produce is what public.connector_ingest
accepts. Normalizes the test fixtures, then prints one SQL script that feeds the
batches to the real database function for the Acme test tenant inside a
transaction that is rolled back, asserting on the rows that land.

  cd api
  uv run python scripts/ingest_contract_check.py | Out-File -Encoding ascii ../supabase/.temp/ingest_check.sql
  cd ..; npx supabase db query --remote -f supabase/.temp/ingest_check.sql
"""

from __future__ import annotations

import json
import sys
from datetime import date
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.connectors import SyncContext  # noqa: E402
from app.connectors.base import RawRecord  # noqa: E402
from app.connectors.meta_ads import MetaAdsConnector  # noqa: E402
from app.connectors.razorpay import RazorpayConnector  # noqa: E402
from app.connectors.shopify import ShopifyConnector  # noqa: E402
from app.connectors.velocity import VelocityConnector  # noqa: E402
from app.connectors.http import json_of  # noqa: E402

ACME = "b0000000-0000-4000-8000-000000000001"
FIXTURES = Path(__file__).resolve().parents[1] / "tests" / "fixtures"


def ctx(config: dict) -> SyncContext:
    return SyncContext(source_id="contract", workspace_id=ACME, config=config, secret="", since=date(2026, 11, 1),
                       until=date(2026, 11, 30), http=httpx.Client())


def load(name: str):
    text = (FIXTURES / name).read_text(encoding="utf-8")
    return json_of(httpx.Response(200, text=text, request=httpx.Request("GET", "https://fixture.test/")))


def batches() -> dict[str, dict]:
    shop = ShopifyConnector()
    nodes = load("shopify_orders_page1.json")["data"]["orders"]["nodes"] + load("shopify_orders_page2.json")["data"]["orders"]["nodes"]
    costs = [RawRecord(f"gid://shopify/ProductVariant/{n}", {"id": f"gid://shopify/ProductVariant/{n}",
                                                            "inventoryItem": {"unitCost": {"amount": a, "currencyCode": "INR"}}})
             for n, a in ((1, "210.50"), (2, "99.00"))]
    shopify = shop.normalize([RawRecord(n["id"], n) for n in nodes] + costs, ctx({"shop": "contract.myshopify.com"}))

    vel = VelocityConnector()
    tracking = load("velocity_tracking.json")["result"]
    records = [RawRecord(f"tracking:{awb}", {"awb": awb, **item}) for awb, item in tracking.items()]
    records.append(RawRecord("charges:84161310011340", {"tracking_number": "84161310011340", "charges": [
        {"event_type": "shipment_debit", "transaction_type": "debit", "amount_without_gst": "62.50", "amount_with_gst": "73.75"}]}))
    velocity = vel.normalize(records, ctx({}))

    razorpay = RazorpayConnector().normalize([RawRecord("setl_contract", {
        "id": "setl_contract", "entity": "settlement", "amount": 97640, "status": "processed", "fees": 2360,
        "tax": 360, "utr": "UTRCONTRACT", "created_at": 1795249800})], ctx({}))  # 2026-11-21 14:00 IST

    meta = MetaAdsConnector().normalize([RawRecord("123:2026-11-01", {
        "spend": "1234.56", "account_currency": "INR", "date_start": "2026-11-01"})], ctx({"ad_account_id": "123"}))
    return {"shopify": shopify.to_json(), "velocity": velocity.to_json(), "razorpay": razorpay.to_json(), "meta_ads": meta.to_json()}


def sql_literal(value: dict) -> str:
    return "$json$" + json.dumps(value) + "$json$::jsonb"


def main() -> None:
    b = batches()
    print("begin;")
    print(f"""
create function pg_temp.ok(p_cond boolean, p_msg text) returns void language plpgsql as $$
begin
  if not coalesce(p_cond, false) then raise exception 'FAIL: %', p_msg; end if;
end;
$$;
create temp table runs (kind text primary key, run uuid);
do $$
declare s uuid; k text;
begin
  foreach k in array array['shopify','velocity','razorpay','meta_ads'] loop
    insert into public.sources (workspace_id, kind, display_name, credentials_ref)
    values ('{ACME}', k, 'Contract check ' || k, 'CONTRACT_' || upper(k)) returning id into s;
    insert into runs values (k, public.connector_start_run(s));
  end loop;
end $$;
""")
    for kind, batch in b.items():
        print(f"select public.connector_ingest((select run from runs where kind = '{kind}'), {sql_literal(batch)});")
    print(f"""
do $$
declare ws constant uuid := '{ACME}';
begin
  perform pg_temp.ok((select count(*) = 3 from public.orders o join public.sources s on s.id = o.source_id
                      where s.display_name = 'Contract check shopify'), 'three Shopify orders landed');
  perform pg_temp.ok((select o.gross_minor = 118000 and o.tax_minor = 16475 and o.cogs_minor = 52000
                             and o.raw_record_id is not null and o.attributed_channel = 'meta' and o.is_first_order
                      from public.orders o where o.workspace_id = ws and o.external_id = '#1001'), 'order #1001 money');
  perform pg_temp.ok((select o.sales_channel = 'offline' and o.payment_mode = 'cod' from public.orders o
                      where o.workspace_id = ws and o.external_id = '#1002'), 'order #1002 is an offline COD sale');
  perform pg_temp.ok((select o.status = 'cancelled' and o.sales_channel = 'b2b' from public.orders o
                      where o.workspace_id = ws and o.external_id = '#1003'), 'order #1003 is a cancelled B2B order');
  perform pg_temp.ok((select s.order_id is not null and s.status = 'in_transit' from public.shipments s
                      where s.workspace_id = ws and s.courier = 'delhivery' and s.awb = 'DLV123456789'),
                     'Shopify fulfillment created the shipment');
  perform pg_temp.ok((select s.status = 'delivered' and s.freight_minor = 6250 and s.order_id = (select id from public.orders where workspace_id = ws and external_id = '#1001')
                      from public.shipments s where s.workspace_id = ws and s.courier = 'velocity' and s.awb = '84161310011340'),
                     'Velocity shipment: delivered, freight, linked to #1001 by "1001"');
  perform pg_temp.ok((select s.status = 'rto' from public.shipments s where s.workspace_id = ws and s.awb = '84161310011341'),
                     'Velocity RTO shipment');
  perform pg_temp.ok((select o.status = 'rto' from public.orders o where o.workspace_id = ws and o.external_id = '#1002'),
                     'its order #1002 is now RTO');
  perform pg_temp.ok((select s.status = 'created' from public.shipments s where s.workspace_id = ws and s.awb = '84161310011342'),
                     'a shipment with only a return status starts as created');
  perform pg_temp.ok((select count(*) = 1 and sum(amount_minor) filter (where direction = 'out') = 2360
                         and bool_and(category_status = 'rule') and min(occurred_on) = '2026-11-21'
                      from public.transactions where workspace_id = ws and dedupe_key like 'razorpay:setl_contract:%'),
                     'Razorpay settlement: one fee line, categorized');
  perform pg_temp.ok((select t.amount_minor = 123456 and c.system_key = 'ads_meta' from public.transactions t
                      join public.categories c on c.id = t.category_id
                      where t.workspace_id = ws and t.dedupe_key = 'meta_ads:123:2026-11-01'), 'Meta spend line');
  perform pg_temp.ok((select count(*) = 4 from runs r join public.sync_runs sr on sr.id = r.run
                      where sr.status = 'running' and sr.stats <> '{{}}'::jsonb), 'runs carry their counts');
end $$;
select 'connector contract check passed' as result;
rollback;""")


if __name__ == "__main__":
    main()
