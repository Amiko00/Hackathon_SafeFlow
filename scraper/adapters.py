import re
from urllib.parse import quote_plus, urljoin, urlparse
from bs4 import BeautifulSoup
from extractors import (
    clean_price,
    extract_itemlist_urls,
    normalize_product_name,
    parse_availability,
)
from models import ProductOffer


class BaseStoreAdapter:
    domain: str = ""
    website_name: str = ""
    search_url_template: str = ""
    product_url_regex: str = r"/(product|details|p)/"

    def build_search_url(self, query: str) -> str:
        encoded = quote_plus(query.strip())
        return self.search_url_template.format(query=encoded)

    def extract_search_result_urls(
        self, html: str, base_url: str, limit: int = 10
    ) -> list[str]:
        urls = extract_itemlist_urls(html, base_url)

        soup = BeautifulSoup(html, "html.parser")
        pattern = re.compile(self.product_url_regex, re.IGNORECASE)
        base_host = urlparse(base_url).netloc.removeprefix("www.")

        for anchor in soup.find_all("a", href=True):
            full_url = urljoin(base_url, anchor["href"]).split("#")[0]
            parsed = urlparse(full_url)
            host = parsed.netloc.removeprefix("www.")
            if host != base_host:
                continue
            if pattern.search(parsed.path):
                urls.append(full_url)

        return list(dict.fromkeys(urls))[:limit]

    def parse_dom_fallback(self, soup: BeautifulSoup, url: str) -> ProductOffer:
        raise NotImplementedError


class GeorgianRetailAdapter(BaseStoreAdapter):
    """Configurable adapter for Georgian e-commerce websites."""

    def __init__(
        self,
        domain: str,
        website_name: str,
        search_url_template: str = "",
        product_url_regex: str = r"/(product|details|p)/",
    ):
        self.domain = domain
        self.website_name = website_name
        self.search_url_template = (
            search_url_template or f"https://{domain}/search?q={{query}}"
        )
        self.product_url_regex = product_url_regex

    def parse_dom_fallback(self, soup: BeautifulSoup, url: str) -> ProductOffer:
        title_el = soup.select_one("h1.product-title, h1")
        price_el = soup.select_one("[data-price], .product-price .current, .price")
        stock_el = soup.select_one(".stock-status, .availability")

        raw_title = title_el.get_text(strip=True) if title_el else None
        general_name = normalize_product_name(raw_title)

        return ProductOffer(
            url=url,
            website=self.website_name,
            raw_title=raw_title,
            name=general_name,
            price=clean_price(price_el.get_text()) if price_el else None,
            in_stock=parse_availability(stock_el.get_text()) if stock_el else False,
        )


def build_default_adapters() -> dict[str, GeorgianRetailAdapter]:
    return {
        "veli.store": GeorgianRetailAdapter(
            domain="veli.store",
            website_name="veli.store",
            search_url_template="https://veli.store/search/?q={query}",
            product_url_regex=r"/details/",
        ),
        "zoommer.ge": GeorgianRetailAdapter(
            domain="zoommer.ge",
            website_name="zoommer.ge",
            search_url_template="https://zoommer.ge/search?q={query}",
            product_url_regex=r"-p\d+$",
        ),
        "alta.ge": GeorgianRetailAdapter(
            domain="alta.ge",
            website_name="alta.ge",
            search_url_template="https://alta.ge/search?q={query}",
            product_url_regex=r"(/product/|-[a-z0-9]+\.html$)",
        ),
    }
