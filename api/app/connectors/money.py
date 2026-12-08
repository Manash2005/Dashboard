"""Exact money conversion. Amounts arrive as decimal strings in major units
(rupees) or as integer micros; the ledger stores integer minor units (paise).
Never goes through float."""

from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from .base import ConnectorError

_ONE = Decimal(1)


def to_minor(value: object, *, field: str = "amount") -> int:
    """'1,180.50' -> 118050. Rounds half up at the paisa."""
    if value is None:
        raise ConnectorError("bad_amount", f"{field} is missing")
    if isinstance(value, float):
        raise ConnectorError("bad_amount", f"{field} arrived as a float; pass the source's string")
    text = str(value).strip().replace(",", "").replace("₹", "").replace("INR", "").strip()
    if text in ("", "-"):
        raise ConnectorError("bad_amount", f"{field} is empty")
    try:
        d = Decimal(text)
    except InvalidOperation as e:
        raise ConnectorError("bad_amount", f"{field} is not a number") from e
    if not d.is_finite():
        raise ConnectorError("bad_amount", f"{field} is not a finite number")
    return int((d * 100).quantize(_ONE, rounding=ROUND_HALF_UP))


def to_minor_or_none(value: object, *, field: str = "amount") -> int | None:
    if value is None or (isinstance(value, str) and value.strip() in ("", "-")):
        return None
    return to_minor(value, field=field)


def micros_to_minor(micros: object, *, field: str = "cost_micros") -> int:
    """Google Ads cost_micros (1,000,000 per rupee) -> paise, half up."""
    try:
        m = int(str(micros))
    except ValueError as e:
        raise ConnectorError("bad_amount", f"{field} is not an integer") from e
    return int((Decimal(m) / Decimal(10_000)).quantize(_ONE, rounding=ROUND_HALF_UP))
