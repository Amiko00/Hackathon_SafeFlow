"""HTTP + browser fetching built on Scrapling, with retailer-specific search interactions.

Fast path: Scrapling's ``AsyncFetcher`` (browser-like TLS/headers over plain HTTP).
Slow path: one shared ``AsyncStealthySession`` browser for JavaScript-rendered pages.
Anti-bot *solving* is deliberately left off (``solve_cloudflare`` is never enabled):
if a store serves a challenge or maintenance page we log it and skip the page.
"""
import asyncio
import hashlib
import logging
import random
import re
from pathlib import Path
from typing import Awaitable, Callable, Optional
from urllib.parse import urlparse

from scrapling.fetchers import AsyncFetcher, AsyncStealthySession

from adapters import BaseStoreAdapter, GenericAdapter
from models import ProductOffer
from extractors import page_failure_reason

logger = logging.getLogger(__name__)
BLOCKED_STATUS_CODES = {403, 429, 503}
PageAction = Callable[..., Awaitable[None]]


def _response_html(response) -> str:
    """Raw markup of a Scrapling response (keeps JSON-LD scripts byte-for-byte)."""
    body = response.body or b""
    if isinstance(body, str):
        return body
    return body.decode(response.encoding or "utf-8", errors="replace")


class HybridScraper:
    def __init__(self, adapters: dict[str, BaseStoreAdapter], max_concurrency: int = 2,
                 min_delay: float = 1.2, max_delay: float = 2.8, retries: int = 2,
                 save_debug_html: bool = True):
        self.adapters = adapters
        self.max_concurrency = max_concurrency
        self.semaphore = asyncio.Semaphore(max_concurrency)
        self.min_delay, self.max_delay, self.retries = min_delay, max_delay, retries
        self.save_debug_html = save_debug_html
        self._browser: Optional[AsyncStealthySession] = None

    def get_adapter_for_domain(self, domain: str) -> BaseStoreAdapter:
        host = domain.lower().removeprefix("www.")
        return self.adapters.get(host) or GenericAdapter(
            domain=host, website_name=host, search_url_template=f"https://{host}/search?q={{query}}")

    def _get_adapter(self, url: str) -> BaseStoreAdapter:
        return self.get_adapter_for_domain(urlparse(url).netloc)

    def _save_debug_html(self, label: str, url: str, html: str | None) -> None:
        if not self.save_debug_html or not html:
            return
        try:
            debug_dir = Path(__file__).resolve().parent / "logs" / "debug"
            debug_dir.mkdir(parents=True, exist_ok=True)
            safe = re.sub(r"[^a-zA-Z0-9_-]+", "_", label)[:50] or "page"
            digest = hashlib.sha1(url.encode("utf-8")).hexdigest()[:10]
            path = debug_dir / f"{safe}_{digest}.html"
            path.write_text(html, encoding="utf-8")
            logger.warning("Saved diagnostic HTML to %s", path)
        except Exception as exc:
            logger.debug("Could not save diagnostic HTML: %s", exc)

    async def _ensure_browser(self) -> AsyncStealthySession:
        if self._browser is None:
            session = AsyncStealthySession(
                headless=True, disable_resources=True, locale="ka-GE",
                timeout=45000, max_pages=self.max_concurrency,
            )
            await session.start()
            self._browser = session
        return self._browser

    async def close(self) -> None:
        if self._browser is not None:
            try:
                await self._browser.close()
            finally:
                self._browser = None

    async def _fetch_fast(self, url: str) -> Optional[str]:
        for attempt in range(self.retries + 1):
            try:
                response = await AsyncFetcher.get(
                    url, impersonate="chrome", stealthy_headers=True,
                    timeout=25, follow_redirects=True, retries=1,
                )
                status = response.status
                if status in BLOCKED_STATUS_CODES or status >= 500:
                    logger.warning("HTTP %s for %s", status, url)
                    if attempt < self.retries:
                        await asyncio.sleep(1.5 * (attempt + 1))
                        continue
                    return None
                if status >= 400:
                    logger.warning("HTTP %s for %s", status, url)
                    return None
                html = _response_html(response)
                failure = page_failure_reason(html)
                if failure:
                    logger.warning("Received %s from %s", failure, url)
                    return None
                return html
            except Exception as exc:
                logger.warning("Request attempt %d failed for %s: %s", attempt + 1, url, exc)
                if attempt < self.retries:
                    await asyncio.sleep(1.5 * (attempt + 1))
        return None

    async def _fetch_browser(self, url: str, page_action: Optional[PageAction] = None) -> tuple[Optional[str], str]:
        """Render ``url`` in the shared browser; returns (html, final_url)."""
        final_url = url

        async def action(page):
            nonlocal final_url
            if page_action is not None:
                await page_action(page)
            final_url = page.url

        try:
            browser = await self._ensure_browser()
            response = await browser.fetch(url, page_action=action, wait_selector_state="attached")
            return _response_html(response), final_url
        except Exception as exc:
            logger.error("Browser fetch failed on %s: %s", url, exc)
            return None, final_url

    async def _fetch_playwright(self, url: str) -> Optional[str]:
        async def settle(page):
            # Give an automatic "Just a moment..." check time to finish on its own.
            # This only waits; it does not try to defeat or bypass the check.
            for _ in range(10):
                if "just a moment" not in (await page.title()).casefold():
                    break
                await page.wait_for_timeout(1500)
            await page.wait_for_timeout(1600)

        html, _ = await self._fetch_browser(url, settle)
        return html

    async def _browser_search(self, adapter: BaseStoreAdapter, query: str) -> tuple[str | None, str]:
        """Search through the visible search form where no stable public route is known."""
        async def submit_search(page):
            await page.wait_for_timeout(1000)
            for selector in adapter.search_form_selectors():
                locator = page.locator(selector).first
                try:
                    if await locator.count() and await locator.is_visible():
                        await locator.fill(query, timeout=5000)
                        await locator.press("Enter", timeout=5000)
                        try:
                            await page.wait_for_load_state("domcontentloaded", timeout=12000)
                        except Exception:
                            pass
                        await page.wait_for_timeout(1800)
                        return
                except Exception:
                    continue
            logger.warning("No usable search input found for %s", adapter.domain)

        html, final_url = await self._fetch_browser(adapter.search_url_template, submit_search)
        return html, final_url if html else adapter.search_url_template

    async def _browser_url_search(self, adapter: BaseStoreAdapter, query: str) -> tuple[str | None, str]:
        """Open the store's search URL for the user's query in a real browser and
        wait for the JavaScript-rendered product links before reading the page."""
        search_url = adapter.build_search_url(query)
        has_products = """(pattern) => {
            const re = new RegExp(pattern, 'i');
            return [...document.querySelectorAll('a[href]')].some(a => {
                try { return re.test(new URL(a.href, location.href).pathname); }
                catch (e) { return false; }
            });
        }"""

        async def wait_for_results(page):
            for _ in range(10):
                if "just a moment" not in (await page.title()).casefold():
                    break
                await page.wait_for_timeout(1500)
            try:
                await page.wait_for_function(has_products, arg=adapter.product_url_regex, timeout=20000)
            except Exception:
                logger.info("[%s] No product links appeared for %r (no results, or page too slow)",
                            adapter.website_name, query)
            # Scroll a few times so lazily rendered result cards are in the DOM.
            for _ in range(3):
                await page.mouse.wheel(0, 2500)
                await page.wait_for_timeout(700)

        html, final_url = await self._fetch_browser(search_url, wait_for_results)
        return html, final_url if html else search_url

    async def search_store(self, domain: str, query: str, max_results: int = 30,
                           adapter: Optional[BaseStoreAdapter] = None) -> list[str]:
        adapter = adapter or self.get_adapter_for_domain(domain)
        async with self.semaphore:
            await asyncio.sleep(random.uniform(self.min_delay, self.max_delay))
            if adapter.search_mode in ("browser_form", "browser_url"):
                if adapter.search_mode == "browser_url":
                    html, result_url = await self._browser_url_search(adapter, query)
                else:
                    html, result_url = await self._browser_search(adapter, query)
                failure = page_failure_reason(html)
                if failure:
                    logger.warning("[%s] Search unavailable (%s): %s", adapter.website_name, failure, result_url)
                urls = adapter.extract_search_result_urls(html or "", result_url, max_results)
                logger.info("[%s] Browser search found %d product links for %r", adapter.website_name, len(urls), query)
                if not urls:
                    self._save_debug_html(f"{adapter.domain}_search_{query}", result_url, html)
                return urls
            search_url = adapter.build_search_url(query)
            html = await self._fetch_fast(search_url)
            if html:
                urls = adapter.extract_search_result_urls(html, search_url, max_results)
                if urls:
                    logger.info("[%s] Found %d URLs for %r", adapter.website_name, len(urls), query)
                    return urls
            logger.info("[%s] Retrying URL search with browser for %r", adapter.website_name, query)
            html = await self._fetch_playwright(search_url)
            urls = adapter.extract_search_result_urls(html or "", search_url, max_results)
            logger.info("[%s] Found %d URLs via browser for %r", adapter.website_name, len(urls), query)
            if not urls:
                self._save_debug_html(f"{adapter.domain}_search_{query}", search_url, html)
            return urls

    async def scrape_url(self, url: str) -> Optional[ProductOffer]:
        adapter = self._get_adapter(url)
        async with self.semaphore:
            await asyncio.sleep(random.uniform(self.min_delay, self.max_delay))
            html = await self._fetch_fast(url)
            if html:
                failure = page_failure_reason(html)
                if failure:
                    logger.warning("Skipping product extraction for %s: %s", url, failure)
                    self._save_debug_html(f"{adapter.domain}_unavailable", url, html)
                    return None
                offer = adapter.parse_product_page(html, url)
                if offer and offer.is_complete:
                    offer.extraction_source = f"{adapter.domain}:http"
                    return offer
            logger.info("Using browser fallback for %s", url)
            html = await self._fetch_playwright(url)
            if not html:
                return None
            failure = page_failure_reason(html)
            if failure:
                logger.warning("Browser fallback unavailable for %s: %s", url, failure)
                self._save_debug_html(f"{adapter.domain}_unavailable", url, html)
                return None
            offer = adapter.parse_product_page(html, url)
            if offer and offer.is_complete:
                offer.extraction_source = f"{adapter.domain}:browser"
                return offer
            self._save_debug_html(f"{adapter.domain}_product", url, html)
            # A structured JSON-LD-only fallback for unknown store templates.
            from extractors import extract_json_ld
            offer = extract_json_ld(html, url, adapter.website_name)
            return offer if offer and offer.is_complete else None
