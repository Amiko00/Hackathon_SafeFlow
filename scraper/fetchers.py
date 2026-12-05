import asyncio
import logging
import random
from typing import Optional
from urllib.parse import urlparse

from bs4 import BeautifulSoup
from curl_cffi import AsyncSession
from playwright.async_api import Browser, async_playwright

from adapters import BaseStoreAdapter, GeorgianRetailAdapter
from extractors import extract_json_ld
from models import ProductOffer

logger = logging.getLogger(__name__)

BLOCKED_STATUS_CODES = {403, 429, 503}
CHALLENGE_MARKERS = ("cf-browser-verification", "Just a moment...", "Access denied")


class HybridScraper:
    def __init__(
        self,
        adapters: dict[str, BaseStoreAdapter],
        max_concurrency: int = 4,
        min_delay: float = 0.5,
        max_delay: float = 1.5,
    ):
        self.adapters = adapters
        self.semaphore = asyncio.Semaphore(max_concurrency)
        self.min_delay = min_delay
        self.max_delay = max_delay
        self._playwright = None
        self._browser: Optional[Browser] = None

    def get_adapter_for_domain(self, domain: str) -> BaseStoreAdapter:
        host = domain.removeprefix("www.")
        return self.adapters.get(
            host, GeorgianRetailAdapter(domain=host, website_name=host)
        )

    def _get_adapter(self, url: str) -> BaseStoreAdapter:
        host = urlparse(url).netloc.removeprefix("www.")
        return self.get_adapter_for_domain(host)

    async def _ensure_browser(self) -> Browser:
        if self._browser is None:
            self._playwright = await async_playwright().start()
            self._browser = await self._playwright.chromium.launch(headless=True)
        return self._browser

    async def close(self) -> None:
        if self._browser:
            await self._browser.close()
        if self._playwright:
            await self._playwright.stop()

    async def _fetch_fast(self, session: AsyncSession, url: str) -> Optional[str]:
        try:
            resp = await session.get(url, timeout=15)
            if resp.status_code in BLOCKED_STATUS_CODES:
                logger.info("Fast fetch blocked (%s) for %s", resp.status_code, url)
                return None
            html = resp.text
            if any(marker in html for marker in CHALLENGE_MARKERS):
                logger.info("Bot challenge detected for %s", url)
                return None
            return html
        except Exception as exc:
            logger.warning("curl_cffi error on %s: %s", url, exc)
            return None

    async def _fetch_playwright(self, url: str) -> Optional[str]:
        browser = await self._ensure_browser()
        context = await browser.new_context(
            locale="ka-GE",
            viewport={"width": 1366, "height": 768},
        )
        page = await context.new_page()

        await page.route(
            "**/*",
            lambda route: route.abort()
            if route.request.resource_type in {"image", "media", "font"}
            else route.continue_(),
        )

        try:
            await page.goto(url, wait_until="domcontentloaded", timeout=25000)
            await page.wait_for_timeout(1500)
            return await page.content()
        except Exception as exc:
            logger.error("Playwright fallback failed on %s: %s", url, exc)
            return None
        finally:
            await context.close()

    async def search_store(
        self,
        session: AsyncSession,
        domain: str,
        query: str,
        max_results: int = 5,
    ) -> list[str]:
        """Search a website for a product query and return matching product URLs."""
        adapter = self.get_adapter_for_domain(domain)
        search_url = adapter.build_search_url(query)

        async with self.semaphore:
            await asyncio.sleep(random.uniform(self.min_delay, self.max_delay))

            html = await self._fetch_fast(session, search_url)
            if html:
                urls = adapter.extract_search_result_urls(
                    html, base_url=search_url, limit=max_results
                )
                if urls:
                    logger.info(
                        "[%s] Found %d product URLs via fast search for '%s'",
                        adapter.website_name,
                        len(urls),
                        query,
                    )
                    return urls

            logger.info(
                "[%s] Escalating search to Playwright for '%s'",
                adapter.website_name,
                query,
            )
            rendered_html = await self._fetch_playwright(search_url)
            if not rendered_html:
                return []

            urls = adapter.extract_search_result_urls(
                rendered_html, base_url=search_url, limit=max_results
            )
            logger.info(
                "[%s] Found %d product URLs via Playwright for '%s'",
                adapter.website_name,
                len(urls),
                query,
            )
            return urls

    async def scrape_url(self, session: AsyncSession, url: str) -> Optional[ProductOffer]:
        adapter = self._get_adapter(url)

        async with self.semaphore:
            await asyncio.sleep(random.uniform(self.min_delay, self.max_delay))

            # Tier 1: curl_cffi + JSON-LD
            html = await self._fetch_fast(session, url)
            if html:
                offer = extract_json_ld(html, url=url, website=adapter.website_name)
                if offer and offer.is_complete:
                    offer.extraction_source = "curl_cffi+json_ld"
                    return offer

            # Tier 2: Playwright fallback
            logger.info("Escalating to Playwright for %s", url)
            rendered_html = await self._fetch_playwright(url)
            if not rendered_html:
                return None

            offer = extract_json_ld(rendered_html, url=url, website=adapter.website_name)
            if offer and offer.is_complete:
                offer.extraction_source = "playwright+json_ld"
                return offer

            soup = BeautifulSoup(rendered_html, "html.parser")
            dom_offer = adapter.parse_dom_fallback(soup, url)
            dom_offer.extraction_source = "playwright+dom"
            return dom_offer if dom_offer.is_complete else None
