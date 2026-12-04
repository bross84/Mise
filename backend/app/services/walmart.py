"""Walmart details for the shopping list's add-to-cart link: turning what the user pastes (a
product page address or a bare item number) into Walmart's item number, and working out how
many packages of a linked product a recipe amount needs."""
import math
import re
from urllib.parse import urlparse

_ITEM_ID = re.compile(r"^\d{5,15}$")
# Product pages look like /ip/<slug>/<item number>, sometimes without the slug.
_PRODUCT_PATH = re.compile(r"^/ip/(?:[^/]+/)?(\d{5,15})/?$")


def parse_item_id(value: str | None) -> str | None:
    """Return the item number, or None when the value is blank (which clears the link).

    Raises ValueError for anything that isn't a Walmart product page or an item number.
    """
    text = (value or "").strip()
    if not text:
        return None
    if _ITEM_ID.match(text):
        return text

    parsed = urlparse(text if "://" in text else f"https://{text}")
    host = (parsed.hostname or "").lower()
    if host == "walmart.com" or host.endswith(".walmart.com"):
        match = _PRODUCT_PATH.match(parsed.path)
        if match:
            return match.group(1)
    raise ValueError("Paste a Walmart product page address (walmart.com/ip/…) or its item number.")


# --- Package sizes ----------------------------------------------------------------------------
# A linked product's package size ("1 lb", "12 count") lets the cart link ask for the right
# number of packs instead of one of each. Stored normalised as "<amount> <unit>".

# Spelling -> (canonical unit, kind, size of one unit). Weight and volume share the grams
# scale the rest of Mise uses (1 ml counts as 1 g), so either can cover a recipe's grams.
_PACKAGE_UNITS: dict[str, tuple[str, str, float]] = {}
for _canonical, _kind, _factor, _spellings in (
    ("g", "grams", 1.0, ("g", "gram", "grams")),
    ("kg", "grams", 1000.0, ("kg", "kilogram", "kilograms")),
    ("oz", "grams", 28.35, ("oz", "ounce", "ounces")),
    ("lb", "grams", 453.6, ("lb", "lbs", "pound", "pounds")),
    ("fl oz", "grams", 29.57, ("fl oz", "fl. oz", "fl. oz.", "fluid ounce", "fluid ounces", "floz")),
    ("ml", "grams", 1.0, ("ml", "milliliter", "milliliters", "millilitre", "millilitres")),
    ("L", "grams", 1000.0, ("l", "liter", "liters", "litre", "litres")),
    ("qt", "grams", 946.4, ("qt", "quart", "quarts")),
    ("gal", "grams", 3785.4, ("gal", "gallon", "gallons")),
    ("count", "count", 1.0, ("count", "ct", "pack", "pk", "each", "ea", "piece", "pieces", "pc", "pcs")),
):
    for _spelling in _spellings:
        _PACKAGE_UNITS[_spelling] = (_canonical, _kind, _factor)

_UNIT_PATTERN = "|".join(sorted((re.escape(s) for s in _PACKAGE_UNITS), key=len, reverse=True))
_PACKAGE_SIZE = re.compile(rf"^(\d+(?:\.\d+)?)\s*({_UNIT_PATTERN})$", re.IGNORECASE)


def _fmt(value: float) -> str:
    return str(int(value)) if value == int(value) else f"{value:g}"


def _split_size(text: str) -> tuple[float, str, str, float] | None:
    """(amount, canonical unit, kind, factor) for a size like "1.5 lb", else None."""
    match = _PACKAGE_SIZE.match(re.sub(r"\s+", " ", text.strip()))
    if not match:
        return None
    amount = float(match.group(1))
    if amount <= 0:
        return None
    canonical, kind, factor = _PACKAGE_UNITS[match.group(2).lower()]
    return amount, canonical, kind, factor


def parse_package_size(value: str | None) -> str | None:
    """Normalise a package size ("16 OZ" -> "16 oz"); None when blank, which clears it.

    Raises ValueError for anything that isn't an amount and a known unit.
    """
    text = (value or "").strip()
    if not text:
        return None
    parts = _split_size(text)
    if parts is None:
        raise ValueError('Enter the package size as an amount and unit, like "1 lb", "16 oz" or "12 count".')
    amount, canonical, _, _ = parts
    return f"{_fmt(amount)} {canonical}"


def packs_needed(package_size: str | None, need_grams: float | None, need_count: float | None) -> int | None:
    """How many packages cover the need, rounded up; None when it can't be worked out
    (no size, or a size that doesn't measure the same way as the recipe amount)."""
    parts = _split_size(package_size or "")
    if parts is None:
        return None
    amount, _, kind, factor = parts
    if kind == "count":
        need, per_pack = need_count, amount
    else:
        need, per_pack = need_grams, amount * factor
    if not need or need <= 0:
        return None
    # Rounded first so floating-point noise (2.0000001 packs) doesn't add a whole package.
    return max(1, math.ceil(round(need / per_pack, 6)))
