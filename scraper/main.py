import argparse
import asyncio
import logging
import re
from collections import Counter

from adapters import adapter_from_website
from database import ProductRepository
from models import ProductOffer

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger(__name__)


def _search_tokens(value: str) -> list[str]:
    text = (value or "").casefold()
    text = re.sub(r"(\d+)\s*(gb|tb|mb)\b", r"\1\2", text)
    text = re.sub(r"e[\s-]*sim\b", "esim", text)
    text = re.sub(r"wi[\s-]*fi\b", "wifi", text)
    tokens = re.findall(r"[^\W_]+", text, flags=re.UNICODE)
    stop_words = {"only", "game", "code", "in", "box", "uk", "version"}
    return [token for token in tokens if token not in stop_words and (len(token) > 1 or token.isdigit())]


def matches_search(offer: ProductOffer, query: str) -> bool:
    """Conservative title check to avoid storing unrelated retailer search hits."""
    title_tokens = set(_search_tokens(offer.raw_title or offer.name or ""))
    terms = _search_tokens(query)
    aliases = {
        "playstation": {"playstation", "ps5"}, "ps5": {"ps5", "playstation"},
        "აიფონი": {"აიფონი", "iphone"}, "აიპადი": {"აიპადი", "ipad"},
        "სამსუნგი": {"სამსუნგი", "samsung"}, "შაომი": {"შაომი", "xiaomi"},
        "პლეისტეიშენი": {"პლეისტეიშენი", "playstation", "ps5"},
    }
    if not terms:
        return True
    if not all(aliases.get(term, {term}) & title_tokens for term in terms):
        return False
    variant_tokens = {"max", "ultra", "plus", "mini"}
    query_tokens = set(terms)
    for modifier in variant_tokens - query_tokens:
        if modifier in title_tokens:
            return False
    return True


async def search_product_online(product: str, url: str | None = None,
                                db_path: str | None = None, max_results_per_store: int = 5,
                                category: str | None = None) -> list[dict]:
    """Search for the requested product, persist offers, and return DB matches.

    `url` may be a configured store's domain or full URL. If omitted, every
    active store in the database is searched. Results include all previously
    stored matches for this search term, including stores not searched in this
    invocation.
    """
    if not isinstance(product, str) or not product.strip():
        raise ValueError("product must be a non-empty product name or search phrase")
    if max_results_per_store < 1:
        raise ValueError("max_results_per_store must be at least 1")

    from fetchers import HybridScraper

    query = product.strip()
    repo = ProductRepository(db_path)
    scraper = None
    try:
        websites = repo.get_websites_for_url(url)
        if not websites:
            raise RuntimeError("No active websites are configured in the database")

        # This row represents the user's current request; old seeded terms are
        # never iterated automatically.
        search_product_id = repo.add_search_product(query, query, category, active=True)
        adapters = {website.domain: adapter_from_website(website) for website in websites}
        scraper = HybridScraper(adapters, max_concurrency=3)
        stats = Counter()

        for website in websites:
            adapter = adapters[website.domain]
            logger.info("Searching %s for user-requested product %r", website.domain, query)
            try:
                urls = await scraper.search_store(website.domain, query, max_results_per_store, adapter)
            except Exception:
                logger.exception("Search failed for %s / %s", website.domain, query)
                stats["search_failures"] += 1
                continue

            stats["urls_found"] += len(urls)
            for product_url in urls:
                try:
                    offer = await scraper.scrape_url(product_url)
                    if not offer:
                        stats["extraction_failures"] += 1
                        continue
                    if not matches_search(offer, query):
                        logger.info("Rejected unrelated result %s (title=%r)", product_url,
                                    offer.raw_title or offer.name)
                        stats["rejected"] += 1
                        continue
                    result = repo.upsert_offer(offer, search_product_id, website.id)
                    stats[result.action] += 1
                    logger.info("%s %s | %.2f %s | %s", result.action.upper(), result.name,
                                result.price, offer.currency, product_url)
                except Exception:
                    logger.exception("Failed to process product URL %s", product_url)
                    stats["processing_failures"] += 1

        logger.info("Search completed for %r: %s", query, dict(stats))
        return repo.get_products_for_search(search_product_id)
    finally:
        if scraper:
            await scraper.close()
        repo.close()


def search_product(product: str, url: str | None = None, db_path: str | None = None,
                   max_results_per_store: int = 5, category: str | None = None) -> list[dict]:
    """Synchronous entry point for application code; see async variant for async apps."""
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(search_product_online(product, url, db_path, max_results_per_store, category))
    raise RuntimeError("search_product() cannot run inside an active event loop; await search_product_online() instead")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Search retailer websites for a user-requested product")
    parser.add_argument("product", help="Product name or search phrase to look for")
    parser.add_argument("--url", help="Optional configured store URL/domain; default: all active database stores")
    parser.add_argument("--db", default=None, help="SQLite database path (default: project scraper.db)")
    parser.add_argument("--max-results", type=int, default=5, help="Maximum product URLs per store")
    parser.add_argument("--category", choices=["headphones", "kitchen", "cosmetics", "electronics"], default=None,
                        help="App category for the results (default: electronics when importing into the app)")
    args = parser.parse_args()
    found = search_product(args.product, args.url, args.db, args.max_results, args.category)
    print(f"\nFound {len(found)} matching product record(s):")
    for item in found:
        print(f"- [{item['website_name']}] {item['name']} | {item['latest_price']} {item['latest_currency']} | {item['product_url']}")
