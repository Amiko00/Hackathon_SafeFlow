import json
import re
from typing import Any, Optional
from urllib.parse import urljoin
from scrapling import Selector
from models import ProductOffer

IN_STOCK_TOKENS = ("instock", "in_stock", "in stock", "available in stores", "available", "მარაგშია", "მარაგში", "ხელმისაწვდომია")
OUT_OF_STOCK_TOKENS = ("out of stock", "unavailable", "not available", "არ არის მარაგში", "ამოწურულია", "არ არის ხელმისაწვდომი")


def parse_html(html: Optional[str]) -> Selector:
    """Parse markup with Scrapling; an empty document is still a valid (empty) page."""
    return Selector(html or "<html></html>")


def node_text(node: Any) -> str:
    """Visible text of a node with whitespace collapsed (scripts and styles excluded)."""
    return " ".join(node.get_all_text(separator=" ", strip=True).split())


def node_attr(node: Any, name: str) -> Optional[str]:
    value = node.attrib.get(name)
    return str(value) if value else None


PAGE_CHALLENGE_MARKERS = ("cf-browser-verification", "Just a moment...", "Access denied")
PAGE_MAINTENANCE_MARKERS = (
    "ტექნიკური სამუშაოები",
    "მიმდინარეობს ტექნიკური სამუშაოები",
    "under maintenance",
    "maintenance mode",
)


def page_failure_reason(html: Optional[str]) -> Optional[str]:
    """Identify common non-content pages before treating them as empty results."""
    if not html:
        return "empty response"
    lowered = html.casefold()
    if any(marker.casefold() in lowered for marker in PAGE_CHALLENGE_MARKERS):
        return "anti-bot/security challenge"
    if any(marker.casefold() in lowered for marker in PAGE_MAINTENANCE_MARKERS):
        return "retailer maintenance page"
    return None

CATEGORY_PREFIXES = (
    r"^მობილური\s+ტელეფონი\s+",
    r"^სმარტფონი\s+",
    r"^ტელეფონი\s+",
    r"^mobile\s+phone\s+",
    r"^smartphone\s+",
)

GEORGIAN_COLOR_MAP = {
    "შავი": "Black",
    "თეთრი": "White",
    "ლურჯი": "Blue",
    "ცისფერი": "Blue",
    "მწვანე": "Green",
    "ვარდისფერი": "Pink",
    "ყვითელი": "Yellow",
    "იასამნისფერი": "Purple",
    "წითელი": "Red",
    "ნაცრისფერი": "Gray",
    "ოქროსფერი": "Gold",
    "ვერცხლისფერი": "Silver",
    "ტიტანის": "Titanium",
}

IMPLIED_BRAND_PREFIXES = {
    "iphone": "Apple",
    "ipad": "Apple",
    "macbook": "Apple",
    "airpods": "Apple",
    "galaxy": "Samsung",
    "redmi": "Xiaomi",
    "poco": "Xiaomi",
    "pixel": "Google",
}


def normalize_product_name(raw_title: Optional[str], brand: Optional[str] = None) -> Optional[str]:
    """Convert noisy store titles into a clean, general product name
    (e.g. 'მობილური ტელეფონი iPhone 15 128 GB შავი (MTP03HX/A)' -> 'Apple iPhone 15 128GB Black').
    """
    if not raw_title:
        return None

    text = " ".join(raw_title.strip().split())

    # 1. Strip Georgian/English category prefixes
    for pattern in CATEGORY_PREFIXES:
        text = re.sub(pattern, "", text, flags=re.IGNORECASE).strip()

    # 2. Remove parenthetical SKU/model codes like "(MTP03HX/A)" or "(SM-S928B)"
    text = re.sub(r"\s*\([A-Z0-9\-/]{4,}\)\s*", " ", text).strip()

    # 3. Remove trailing hyphenated SKU codes like " - MTP03HX/A"
    text = re.sub(r"\s+-\s+[A-Z0-9\-/]{4,}$", "", text).strip()

    # 4. Normalize storage/memory formatting ("128 GB" -> "128GB", "1 TB" -> "1TB")
    text = re.sub(r"(\d+)\s*(GB|TB|MB)\b", lambda m: f"{m.group(1)}{m.group(2).upper()}", text, flags=re.IGNORECASE)

    # 5. Translate common Georgian color tokens to standard English names
    tokens = text.split()
    normalized_tokens = [GEORGIAN_COLOR_MAP.get(tok.lower(), tok) for tok in tokens]
    text = " ".join(normalized_tokens)

    # 6. Prepend canonical brand if missing from the general name
    lower_text = text.lower()
    if brand and brand.strip().lower() not in lower_text:
        text = f"{brand.strip()} {text}"
    else:
        first_word = lower_text.split()[0] if lower_text else ""
        if first_word in IMPLIED_BRAND_PREFIXES:
            text = f"{IMPLIED_BRAND_PREFIXES[first_word]} {text}"

    return " ".join(text.split())


def clean_price(raw_value: Any) -> Optional[float]:
    """Parse GEL prices without treating thousands separators as decimals.

    Examples: "1,299 ₾" -> 1299, "1.299,50" -> 1299.50,
    "1299.00 GEL" -> 1299.00.
    """
    if raw_value is None:
        return None
    if isinstance(raw_value, (int, float)):
        return float(raw_value)
    text = str(raw_value).strip().replace("\u00a0", " ")
    # Select the first contiguous amount; some product cards concatenate the
    # current and crossed-out prices in one text node (e.g. 6499₾6999₾).
    match = re.search(r"\d[\d,. ]*\d|\d", text)
    if not match:
        return None
    cleaned = re.sub(r"\s+", "", match.group(0))
    if not cleaned:
        return None
    if "," in cleaned and "." in cleaned:
        # The rightmost punctuation is the decimal separator.
        decimal = "," if cleaned.rfind(",") > cleaned.rfind(".") else "."
        thousands = "." if decimal == "," else ","
        cleaned = cleaned.replace(thousands, "").replace(decimal, ".")
    elif "," in cleaned:
        left, right = cleaned.rsplit(",", 1)
        cleaned = left.replace(",", "") + ("." + right if len(right) in (1, 2) else right)
    elif "." in cleaned:
        left, right = cleaned.rsplit(".", 1)
        cleaned = left.replace(".", "") + ("." + right if len(right) in (1, 2) else right)
    try:
        value = float(cleaned)
        return value if value > 0 else None
    except ValueError:
        return None


def parse_availability(raw_avail: Any) -> bool:
    if not raw_avail:
        return False
    normalized = str(raw_avail).lower().strip()
    if any(token in normalized for token in OUT_OF_STOCK_TOKENS):
        return False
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


def extract_json_ld(html: str, url: str, website: str) -> Optional[ProductOffer]:
    page = parse_html(html)
    scripts = page.css('script[type="application/ld+json"]')

    for script in scripts:
        raw_text = script.text
        if not raw_text:
            continue
        try:
            data = json.loads(raw_text.strip())
        except json.JSONDecodeError:
            continue

        products = _find_product_nodes(data)
        if not products:
            continue

        for prod in products:
            brand_raw = prod.get("brand")
            brand = (brand_raw.get("name") if isinstance(brand_raw, dict)
                     else str(brand_raw) if brand_raw else None)
            offers_raw = prod.get("offers")
            offer_list = offers_raw if isinstance(offers_raw, list) else [offers_raw] if isinstance(offers_raw, dict) else [{}]
            for offer_obj in offer_list:
                if not isinstance(offer_obj, dict):
                    continue
                raw_price = offer_obj.get("price") or offer_obj.get("lowPrice")
                price = clean_price(raw_price)
                raw_title = prod.get("name")
                general_name = normalize_product_name(raw_title, brand=brand)
                candidate = ProductOffer(
                    url=url, website=website, raw_title=raw_title, name=general_name,
                    price=price, currency=offer_obj.get("priceCurrency", "GEL"),
                    in_stock=parse_availability(offer_obj.get("availability")), brand=brand,
                )
                if candidate.is_complete:
                    return candidate

    return None


def extract_itemlist_urls(html: str, base_url: str) -> list[str]:
    """Extract product URLs if a search/category page embeds Schema.org ItemList JSON-LD."""
    page = parse_html(html)
    urls: list[str] = []

    for script in page.css('script[type="application/ld+json"]'):
        raw_text = script.text
        if not raw_text:
            continue
        try:
            data = json.loads(raw_text.strip())
        except json.JSONDecodeError:
            continue

        nodes = data if isinstance(data, list) else [data]
        expanded = []
        for node in nodes:
            if isinstance(node, dict):
                expanded.append(node)
                graph = node.get("@graph")
                if isinstance(graph, list):
                    expanded.extend(graph)
        for node in expanded:
            if not isinstance(node, dict):
                continue
            items = node.get("itemListElement", [])
            if not isinstance(items, list):
                continue
            for entry in items:
                if not isinstance(entry, dict):
                    continue
                target = entry.get("url") or (
                    entry.get("item", {}).get("url")
                    if isinstance(entry.get("item"), dict)
                    else None
                )
                if target:
                    urls.append(urljoin(base_url, str(target)))

    return list(dict.fromkeys(urls))
