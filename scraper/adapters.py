"""Retailer-specific search and extraction adapters for Georgian stores.

The supported retailers do not share one URL or HTML convention.  Keep their
search behavior and product URL rules separate; the generic adapter is only a
fallback for user-added stores.
"""
from __future__ import annotations

import re
from urllib.parse import quote, quote_plus, urljoin, urlparse
from bs4 import BeautifulSoup

from extractors import (
    clean_price, extract_itemlist_urls, extract_json_ld,
    normalize_product_name, parse_availability,
)
from models import ProductOffer, Website


def _host(url: str) -> str:
    return urlparse(url).netloc.lower().removeprefix("www.")


class BaseStoreAdapter:
    search_mode = "url"
    search_selectors: tuple[str, ...] = ()
    product_url_regex = r"/(product|details|p)/"
    product_link_selectors: tuple[str, ...] = ()
    currency = "GEL"

    def __init__(self, domain: str, website_name: str, search_url_template: str,
                 product_url_regex: str | None = None, config=None):
        self.domain = domain.lower().removeprefix("www.")
        self.website_name = website_name
        self.search_url_template = search_url_template
        self.config = config or {}
        self.product_url_regex = product_url_regex or self.product_url_regex
        self.currency = self.config.get("currency", self.currency)

    def build_search_url(self, query: str) -> str:
        return self.search_url_template.format(query=quote(query.strip(), safe=""))

    def extract_search_result_urls(self, html: str, base_url: str, limit: int = 30) -> list[str]:
        soup = BeautifulSoup(html or "", "html.parser")
        candidates = extract_itemlist_urls(html or "", base_url)
        pattern = re.compile(self.product_url_regex, re.IGNORECASE)
        anchors = []
        for selector in (*self.product_link_selectors, *self.config.get("product_link_selectors", [])):
            try:
                anchors.extend(soup.select(selector))
            except Exception:
                continue
        anchors.extend(soup.find_all("a", href=True))
        for anchor in anchors:
            href = anchor.get("href")
            if not href:
                continue
            full = urljoin(base_url, href.split("#", 1)[0])
            parsed = urlparse(full)
            if parsed.scheme in ("http", "https") and _host(full) == self.domain and pattern.search(parsed.path):
                candidates.append(full)
        result = []
        for url in dict.fromkeys(candidates):
            parsed = urlparse(url)
            if parsed.scheme in ("http", "https") and _host(url) == self.domain and pattern.search(parsed.path):
                result.append(url)
        return result[:limit]

    def search_form_selectors(self) -> tuple[str, ...]:
        return self.search_selectors

    def parse_product_page(self, html: str, url: str) -> ProductOffer | None:
        structured = extract_json_ld(html, url, self.website_name)
        if structured and structured.is_complete:
            return structured
        soup = BeautifulSoup(html or "", "html.parser")
        selectors = self.config.get("selectors", {})
        title_el = None
        for selector in (selectors.get("title"), "h1", "meta[property='og:title']", "meta[name='twitter:title']"):
            if not selector:
                continue
            try:
                title_el = soup.select_one(selector)
            except Exception:
                title_el = None
            if title_el:
                break
        raw_title = (title_el.get("content") if title_el and title_el.name == "meta"
                     else title_el.get_text(" ", strip=True) if title_el else None)
        brand = self._brand_from_page(soup)
        if not raw_title:
            raw_title = soup.title.get_text(" ", strip=True) if soup.title else None

        price = self._price_from_page(soup, raw_title)
        stock = self._stock_from_page(soup)
        if not raw_title or price is None:
            return None
        return ProductOffer(
            url=url, website=self.website_name, raw_title=raw_title,
            name=normalize_product_name(raw_title, brand=brand), price=price,
            currency=self._currency_from_page(soup), in_stock=stock, brand=brand,
            extraction_source=f"{self.domain}:store-dom",
        )

    def _brand_from_page(self, soup: BeautifulSoup) -> str | None:
        for selector in ("[itemprop='brand']", ".product-brand", "[class*='brand']"):
            el = soup.select_one(selector)
            if el:
                value = el.get("content") or el.get_text(" ", strip=True)
                if value and len(value) < 80:
                    return value
        return None

    def _price_from_page(self, soup: BeautifulSoup, title: str | None) -> float | None:
        selectors = self.config.get("selectors", {})
        candidates = []
        for selector in (
            selectors.get("price"), "meta[property='product:price:amount']",
            "meta[itemprop='price']", "[itemprop='price']", "[data-price]",
            ".special-price", ".current-price", ".product-price", ".price",
        ):
            if not selector:
                continue
            try:
                elements = soup.select(selector)
            except Exception:
                continue
            for el in elements[:8]:
                value = el.get("content") or el.get("data-price") or el.get_text(" ", strip=True)
                parsed = clean_price(value)
                if parsed and parsed > 0:
                    candidates.append(parsed)
            if candidates:
                return candidates[0]
        # Store pages often render the current price as plain text without
        # semantic markup. Restrict fallback to the first portion of the page,
        # where the primary product price is displayed, not recommendations.
        text = soup.get_text(" ", strip=True)
        if title and title in text:
            text = text[max(0, text.find(title) - 500): text.find(title) + 1200]
        else:
            text = text[:1800]
        matches = re.findall(r"(?<!\d)(\d{1,3}(?:[ .\u00a0]\d{3})+|\d{2,6})(?:[,.]\d{1,2})?\s*(?:₾|GEL)", text, re.I)
        for match in matches:
            parsed = clean_price(match)
            if parsed and parsed > 0:
                return parsed
        return None

    def _currency_from_page(self, soup: BeautifulSoup) -> str:
        meta = soup.select_one("meta[property='product:price:currency'], meta[itemprop='priceCurrency']")
        if meta and meta.get("content"):
            return meta["content"].upper()
        return self.currency

    def _stock_from_page(self, soup: BeautifulSoup) -> bool:
        for selector in ("[itemprop='availability']", ".stock-status", ".availability", "[class*='stock']"):
            el = soup.select_one(selector)
            if el:
                value = el.get("href") or el.get("content") or el.get_text(" ", strip=True)
                return parse_availability(value)
        return parse_availability(soup.get_text(" ", strip=True)[:2500])


class ZoommerAdapter(BaseStoreAdapter):
    """Zoommer uses /search/<query> and product slugs ending in -pNNNNN."""
    product_url_regex = r"-p\d+$"
    product_link_selectors = ("a[href*='-p']", "a.product-item-link", "a.product-link")

    def __init__(self, website_name="Zoommer", config=None):
        super().__init__("zoommer.ge", website_name, "https://zoommer.ge/search/{query}", config=config)

    def _price_from_page(self, soup: BeautifulSoup, title: str | None) -> float | None:
        # Zoommer product pages show the sale/current price before the crossed-out
        # old price. Prefer semantic selectors, then the first GEL amount near H1.
        price = super()._price_from_page(soup, title)
        if price is not None:
            return price
        text = soup.get_text(" ", strip=True)
        matches = re.findall(r"(?<!\d)(\d{2,5}(?:[,.]\d{1,2})?)\s*₾", text[:2200])
        return clean_price(matches[0]) if matches else None


class AltaAdapter(BaseStoreAdapter):
    """Alta product pages use /<locale>/<category>/<slug>-pNNNNN."""
    # Alta is a client-side (Next.js) app: /en/search/<query> is a real, shareable
    # URL, but the result cards are only rendered by JavaScript after the page
    # loads. The browser therefore opens that URL for the user's exact query and
    # waits until product links actually exist before reading the page.
    search_mode = "browser_url"
    product_url_regex = r"-p\d+$"
    product_link_selectors = ("a[href*='-p']",)

    def __init__(self, website_name="Alta", config=None):
        super().__init__("alta.ge", website_name, "https://alta.ge/en/search/{query}", config=config)

    def _price_from_page(self, soup: BeautifulSoup, title: str | None) -> float | None:
        # Alta's page shows current price first and previous price second.
        for selector in ("[itemprop='price']", "meta[property='product:price:amount']",
                         ".special-price", ".price-new", ".product-price", ".price"):
            elements = soup.select(selector)
            for el in elements[:6]:
                value = el.get("content") or el.get("data-price") or el.get_text(" ", strip=True)
                parsed = clean_price(value)
                if parsed and parsed > 0:
                    return parsed
        text = soup.get_text(" ", strip=True)
        if title and title in text:
            pos = text.find(title)
            text = text[max(0, pos - 300):pos + 900]
        else:
            text = text[:1500]
        matches = re.findall(r"(?<!\d)(\d{1,3}(?:[ .\u00a0]\d{3})+|\d{2,6})(?:[,.]\d{1,2})?\s*₾", text)
        return clean_price(matches[0]) if matches else None


class VeliAdapter(BaseStoreAdapter):
    """Veli uses an interactive search box and /details/<slug>/?sku=... links."""
    search_mode = "browser_form"
    search_selectors = (
        "input[placeholder*='რას ეძებ']", "input[placeholder*='What are you looking for' i]",
        "input[type='search']", "input[name='q']",
    )
    product_url_regex = r"/details/[^?#]+"
    product_link_selectors = ("a[href*='/details/']",)

    def __init__(self, website_name="Veli", config=None):
        super().__init__("veli.store", website_name, "https://veli.store/", config=config)

    def _price_from_page(self, soup: BeautifulSoup, title: str | None) -> float | None:
        for selector in ("[itemprop='price']", "meta[property='product:price:amount']",
                         "[data-price]", ".product-price", ".price"):
            for el in soup.select(selector)[:8]:
                value = el.get("content") or el.get("data-price") or el.get_text(" ", strip=True)
                parsed = clean_price(value)
                if parsed and parsed > 0:
                    return parsed
        text = soup.get_text(" ", strip=True)
        if title and title in text:
            pos = text.find(title)
            text = text[max(0, pos - 300):pos + 900]
        else:
            text = text[:1500]
        matches = re.findall(r"(?<!\d)(\d{1,3}(?:[ .\u00a0]\d{3})+|\d{2,6})(?:[,.]\d{1,2})?\s*(?:₾|GEL)", text, re.I)
        return clean_price(matches[0]) if matches else None


class GenericAdapter(BaseStoreAdapter):
    pass


# Kept for compatibility with existing imports.
GeorgianRetailAdapter = GenericAdapter


def build_default_adapters() -> dict[str, BaseStoreAdapter]:
    return {
        "zoommer.ge": ZoommerAdapter(),
        "alta.ge": AltaAdapter(),
        "veli.store": VeliAdapter(),
    }


def adapter_from_website(website: Website) -> BaseStoreAdapter:
    config = dict(website.config or {})
    domain = website.domain.lower().removeprefix("www.")
    factories = {
        "zoommer.ge": ZoommerAdapter,
        "alta.ge": AltaAdapter,
        "veli.store": VeliAdapter,
    }
    if domain in factories:
        # For supported stores, the inspected retailer-specific route is more
        # reliable than the stale generic URL saved in older database versions.
        return factories[domain](website.name, config)
    return GenericAdapter(domain, website.name, website.search_url,
                          config.get("product_url_regex", r"/(product|details|p)/"), config)
