"""One file per source. Each connector implements fetch(), normalize() and parse_csv()."""

from __future__ import annotations

from .base import Batch, Connector, ConnectorError, RawRecord, SyncContext
from .courier_csv import CourierCsvConnector
from .delhivery import DelhiveryConnector
from .google_ads import GoogleAdsConnector
from .meta_ads import MetaAdsConnector
from .razorpay import RazorpayConnector
from .shadowfax import ShadowfaxConnector
from .shopify import ShopifyConnector
from .velocity import VelocityConnector

REGISTRY: dict[str, type] = {
    "shopify": ShopifyConnector,
    "razorpay": RazorpayConnector,
    "velocity": VelocityConnector,
    "shadowfax": ShadowfaxConnector,
    "delhivery": DelhiveryConnector,
    "meta_ads": MetaAdsConnector,
    "google_ads": GoogleAdsConnector,
    "courier_csv": CourierCsvConnector,  # upload-only
}
COURIERS = {"velocity", "shadowfax", "delhivery"}


def connector_for(kind: str) -> Connector:
    cls = REGISTRY.get(kind)
    if cls is None:
        raise ConnectorError("unknown_kind", f"no connector for source kind {kind!r}")
    return cls()


__all__ = ["Batch", "COURIERS", "Connector", "ConnectorError", "RawRecord", "REGISTRY", "SyncContext", "connector_for"]
