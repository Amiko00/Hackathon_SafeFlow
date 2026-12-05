"""HTTP + Playwright fetching with retailer-specific search interactions."""
import asyncio
import logging
import random
import hashlib
import re
from pathlib import Path
from typing import Optional
from urllib.parse import urlparse

from curl_cffi import AsyncSession
from playwright.async_api import Browser, async_playwright
from bs4 import BeautifulSoup

from adapters import BaseStoreAdapter, GenericAdapter
from models import ProductOffer
from extractors import page_failure_reason

logger = logging.getLogger(__name__)
BLOCKED_STATUS_CODES = {403, 429, 503}
class HybridScraper:
    def __init__(self, adapters: dict[str, BaseStoreAdapter], max_concurrency: int = 2,
                 min_delay: float = 1.2, max_delay: float = 2.8, retries: int = 2,
                 save_debug_html: bool = True):
        self.adapters = adapters
        self.semaphore = asyncio.Semaphore(max_concurrency)
        self.min_delay, self.max_delay, self.retries = min_delay, max_delay, retries
        self.save_debug_html = save_debug_html
        self._playwright = None
        self._browser: Optional[Browser] = None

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

    async def _ensure_browser(self) -> Browser:
        if self._browser is None:
            self._playwright = await async_playwright().start()
            self._browser = await self._playwright.chromium.launch(headless=True)
        return self._browser

    async def close(self) -> None:
        if self._browser:
            await self._browser.close()
            self._browser = None
        if self._playwright:
            await self._playwright.stop()
            self._playwright = None

    async def _fetch_fast(self, session: AsyncSession, url: str) -> Optional[str]:
        for attempt in range(self.retries + 1):
            try:
                response = await session.get(url, timeout=25, allow_redirects=True)
                if response.status_code in BLOCKED_STATUS_CODES or response.status_code >= 500:
                    logger.warning("HTTP %s for %s", response.status_code, url)
                    if attempt < self.retries:
                        await asyncio.sleep(1.5 * (attempt + 1))
                        continue
                    return None
                if response.status_code >= 400:
                    logger.warning("HTTP %s for %s", response.status_code, url)
                    return None
                html = response.text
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

    async def _new_page(self):
        browser = await self._ensure_browser()
        context = await browser.new_context(
            locale="ka-GE", viewport={"width": 1440, "height": 1000},
            user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36")
        page = await context.new_page()
        async def route_resources(route):
            if route.request.resource_type in {"image", "media", "font"}:
                await route.abort()
            else:
                await route.continue_()
        await page.route("**/*", route_resources)
        return context, page

    async def _fetch_playwright(self, url: str) -> Optional[str]:
        context = None
        try:
            context, page = await self._new_page()
            await page.goto(url, wait_until="domcontentloaded", timeout=45000)
            await page.wait_for_timeout(1600)
            return await page.content()
        except Exception as exc:
            logger.error("Playwright fetch failed on %s: %s", url, exc)
            return None
        finally:
            if context:
                await context.close()

    async def _browser_search(self, adapter: BaseStoreAdapter, query: str) -> tuple[str | None, str]:
        """Search through the visible search form where no stable public route is known."""
        context = None
        try:
            context, page = await self._new_page()
            await page.goto(adapter.search_url_template, wait_until="domcontentloaded", timeout=45000)
            await page.wait_for_timeout(1000)
            found = False
            for selector in adapter.search_form_selectors():
                locator = page.locator(selector).first
                try:
                    if await locator.count() and await locator.is_visible():
                        await locator.fill(query, timeout=5000)
                        await locator.press("Enter", timeout=5000)
                        found = True
                        break
                except Exception:
                    continue
            if not found:
                logger.warning("No usable search input found for %s", adapter.domain)
                return await page.content(), page.url
            try:
                await page.wait_for_load_state("domcontentloaded", timeout=12000)
            except Exception:
                pass
            await page.wait_for_timeout(1800)
            return await page.content(), page.url
        except Exception as exc:
            logger.warning("Browser-form search failed for %s / %s: %s", adapter.domain, query, exc)
            return None, adapter.search_url_template
        finally:
            if context:
                await context.close()

    async def _browser_url_search(self, adapter: BaseStoreAdapter, query: str) -> tuple[str | None, str]:
        """Open the store's search URL for the user's query in a real browser and
        wait for the JavaScript-rendered product links before reading the page."""
        search_url = adapter.build_search_url(query)
        context = None
        try:
            context, page = await self._new_page()
            await page.goto(search_url, wait_until="domcontentloaded", timeout=45000)
            # Give an automatic "Just a moment..." check time to finish on its own.
            # This only waits; it does not try to defeat or bypass the check.
            for _ in range(10):
                if "just a moment" not in (await page.title()).casefold():
                    break
                await page.wait_for_timeout(1500)
            has_products = """(pattern) => {
                const re = new RegExp(pattern, 'i');
                return [...document.querySelectorAll('a[href]')].some(a => {
                    try { return re.test(new URL(a.href, location.href).pathname); }
                    catch (e) { return false; }
                });
            }"""
            try:
                await page.wait_for_function(has_products, arg=adapter.product_url_regex, timeout=20000)
            except Exception:
                logger.info("[%s] No product links appeared for %r (no results, or page too slow)",
                            adapter.website_name, query)
            # Scroll a few times so lazily rendered result cards are in the DOM.
            for _ in range(3):
                await page.mouse.wheel(0, 2500)
                await page.wait_for_timeout(700)
            return await page.content(), page.url
        except Exception as exc:
            logger.warning("Browser URL search failed for %s / %s: %s", adapter.domain, query, exc)
            return None, search_url
        finally:
            if context:
                await context.close()

    async def search_store(self, session: AsyncSession, domain: str, query: str,
                           max_results: int = 30, adapter: Optional[BaseStoreAdapter] = None) -> list[str]:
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
            html = await self._fetch_fast(session, search_url)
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

    async def scrape_url(self, session: AsyncSession, url: str) -> Optional[ProductOffer]:
        adapter = self._get_adapter(url)
        async with self.semaphore:
            await asyncio.sleep(random.uniform(self.min_delay, self.max_delay))
            html = await self._fetch_fast(session, url)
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
                offer.extraction_source = f"{adapter.domain}:playwright"
                return offer
            self._save_debug_html(f"{adapter.domain}_product", url, html)
            # A structured JSON-LD-only fallback for unknown store templates.
            from extractors import extract_json_ld
            offer = extract_json_ld(html, url, adapter.website_name)
            return offer if offer and offer.is_complete else None
