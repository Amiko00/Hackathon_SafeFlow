import json
import re
from typing import Any, Optional
from bs4 import BeautifulSoup
from models import ProductOffer

IN_STOCK_TOKENS = ("instock", "in_stock", "მარაგშია", "ხელმისაწვდომია")


def clean_price(raw_value: Any) -> Optional[float]:
    if raw_value is None:
        return None
    if isinstance(raw_value, (int, float)):
        return float(raw_value)

    # Strip GEL symbols, spaces, and normalize comma decimals
    cleaned = re.sub(r"[^\d.,]", "", str(raw_value)).replace(",", ".")
    # Handle thousands separators like "1.299.00" -> "1299.00"
    if cleaned.count(".") > 1:
        parts = cleaned.split(".")
        cleaned = "".join(parts[:-1]) + "." + parts[-1]
    try:
        return float(cleaned)
    except ValueError:
        return None


def parse_availability(raw_avail: Any) -> bool:
    if not raw_avail:
        return False
    normalized = str(raw_avail).lower().strip()
    return any(token in normalized for token in IN_STOCK_TOKENS)


def _find_product_nodes(payload: Any) -> list[dict[str, Any]]:
    """Recursively locate all Schema.org Product nodes inside JSON-LD."""
    found: list[dict[str, Any]] = []
    if isinstance(payload, list):
        for item in payload:
            found.extend(_find_product_nodes(item))
    elif isinstance(payload, dict):
        node_type = payload.get("@type", "")
        types = node_type if isinstance(node_type, list) else [node_type]
        if any(str(t).endswith("Product") for t in types):
            found.append(payload)
        if "@graph" in payload:
            found.extend(_find_product_nodes(payload["@graph"]))
    return found


def extract_json_ld(html: str, url: str, store: str) -> Optional[ProductOffer]:
    soup = BeautifulSoup(html, "html.parser")
    scripts = soup.find_all("script", attrs={"type": "application/ld+json"})

    for script in scripts:
        raw_text = script.string or script.get_text()
        if not raw_text:
            continue
        try:
            data = json.loads(raw_text.strip())
        except json.JSONDecodeError:
            continue

        products = _find_product_nodes(data)
        if not products:
            continue

        prod = products[0]
        brand_raw = prod.get("brand")
        brand = (
            brand_raw.get("name")
            if isinstance(brand_raw, dict)
            else str(brand_raw) if brand_raw else None
        )

        offers_raw = prod.get("offers")
        offer_obj = (
            offers_raw[0]
            if isinstance(offers_raw, list) and offers_raw
            else offers_raw if isinstance(offers_raw, dict) else {}
        )

        raw_price = offer_obj.get("price") or offer_obj.get("lowPrice")
        price = clean_price(raw_price)
        currency = offer_obj.get("priceCurrency", "GEL")
        in_stock = parse_availability(offer_obj.get("availability"))

        return ProductOffer(
            url=url,
            store=store,
            title=prod.get("name"),
            price=price,
            currency=currency,
            in_stock=in_stock,
            brand=brand,
            sku=prod.get("sku") or prod.get("mpn"),
        )

    return None
