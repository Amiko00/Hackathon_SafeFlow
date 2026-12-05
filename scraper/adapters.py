from bs4 import BeautifulSoup
from extractors import clean_price, parse_availability
from models import ProductOffer


class BaseStoreAdapter:
    domain: str = ""
    store_name: str = ""

    def parse_dom_fallback(self, soup: BeautifulSoup, url: str) -> ProductOffer:
        """Override per store when JSON-LD is missing or incomplete."""
        raise NotImplementedError


class GeorgianRetailAdapter(BaseStoreAdapter):
    """Example adapter for a typical Georgian electronics storefront."""

    def __init__(self, domain: str, store_name: str):
        self.domain = domain
        self.store_name = store_name

    def parse_dom_fallback(self, soup: BeautifulSoup, url: str) -> ProductOffer:
        title_el = soup.select_one("h1.product-title, h1")
        price_el = soup.select_one("[data-price], .product-price .current, .price")
        stock_el = soup.select_one(".stock-status, .availability")
        installment_el = soup.select_one(".installment-price, .ganvadeba-monthly")

        extra = {}
        if installment_el:
            extra["monthly_installment_text"] = installment_el.get_text(strip=True)

        return ProductOffer(
            url=url,
            store=self.store_name,
            title=title_el.get_text(strip=True) if title_el else None,
            price=clean_price(price_el.get_text()) if price_el else None,
            in_stock=parse_availability(stock_el.get_text()) if stock_el else False,
            extra=extra,
        )
