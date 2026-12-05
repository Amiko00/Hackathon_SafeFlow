import argparse
import asyncio
import logging

from adapters import build_default_adapters
from database import ProductRepository
from models import ProductOffer

logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
logger = logging.getLogger(__name__)


async def crawl_and_sync(
    queries: list[str],
    domains: list[str],
    db_path: str = "scraper.db",
    max_results_per_store: int = 5,
) -> None:
    """Search given websites for products, extract general product names & prices,
    and insert or update rows in SQLite.
    """
    from curl_cffi import AsyncSession
    from fetchers import HybridScraper

    adapters = build_default_adapters()
    scraper = HybridScraper(adapters=adapters, max_concurrency=3)
    repo = ProductRepository(db_path=db_path)

    try:
        async with AsyncSession(impersonate="chrome") as session:
            discovered_urls: list[str] = []
            for query in queries:
                search_tasks = [
                    scraper.search_store(
                        session,
                        domain=domain,
                        query=query,
                        max_results=max_results_per_store,
                    )
                    for domain in domains
                ]
                results_per_store = await asyncio.gather(*search_tasks)
                for url_list in results_per_store:
                    discovered_urls.extend(url_list)

            unique_urls = list(dict.fromkeys(discovered_urls))
            logger.info("Total unique product URLs to scrape: %d", len(unique_urls))

            scrape_tasks = [scraper.scrape_url(session, url) for url in unique_urls]
            offers = await asyncio.gather(*scrape_tasks)

        stats = {"inserted": 0, "updated": 0}
        for offer in offers:
            if offer is None:
                continue
            outcome = repo.upsert_offer(offer)
            stats[outcome.action] += 1
            tag = "[INSERTED]" if outcome.action == "inserted" else "[UPDATED] "
            print(
                f"{tag} id={outcome.id} | {outcome.name} | "
                f"{outcome.price:.2f} GEL | {outcome.website} | {outcome.date_gathered}"
            )

        print(
            f"\nSync complete: {stats['inserted']} inserted, {stats['updated']} updated."
        )
    finally:
        await scraper.close()
        repo.close()


def run_demo(db_path: str = "demo_scraper.db") -> None:
    """Offline demo verifying insert vs. update on matching (name, website)."""
    from extractors import normalize_product_name

    repo = ProductRepository(db_path=db_path)
    try:
        # 1. First scrape from zoommer.ge -> inserts a new entry
        raw_1 = "მობილური ტელეფონი Apple iPhone 15 128 GB შავი (MTP03HX/A)"
        offer_1 = ProductOffer(
            url="https://zoommer.ge/en/mobile-phones/apple-iphone-15-128gb-black-p38001",
            website="zoommer.ge",
            raw_title=raw_1,
            name=normalize_product_name(raw_1, brand="Apple"),
            price=2499.00,
        )
        res_1 = repo.upsert_offer(offer_1)
        print("Step 1:", res_1)

        # 2. Same phone on alta.ge -> inserts a separate entry because website differs
        raw_2 = "iPhone 15 128GB Black"
        offer_2 = ProductOffer(
            url="https://alta.ge/phones/apple-iphone-15-128gb-black.html",
            website="alta.ge",
            raw_title=raw_2,
            name=normalize_product_name(raw_2),
            price=2549.00,
        )
        res_2 = repo.upsert_offer(offer_2)
        print("Step 2:", res_2)

        # 3. Re-scraped on zoommer.ge with a new price -> updates existing row & date_gathered
        offer_3 = ProductOffer(
            url="https://zoommer.ge/en/mobile-phones/apple-iphone-15-128gb-black-p38001",
            website="zoommer.ge",
            raw_title="Apple iPhone 15 128GB Black",
            name=normalize_product_name("Apple iPhone 15 128GB Black"),
            price=2349.00,
        )
        res_3 = repo.upsert_offer(offer_3)
        print("Step 3:", res_3)

        print("\nCurrent rows in products table:")
        for row in repo.get_all_products():
            print(row)
    finally:
        repo.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Georgian E-Commerce Price Scraper")
    parser.add_argument(
        "--demo",
        action="store_true",
        help="Run offline demonstration of insert and update behavior.",
    )
    parser.add_argument(
        "--query",
        nargs="+",
        default=["iPhone 15"],
        help="Product search queries (e.g. --query 'iPhone 15' 'Galaxy S24').",
    )
    parser.add_argument(
        "--stores",
        nargs="+",
        default=["veli.store", "zoommer.ge", "alta.ge"],
        help="Target store domains to search.",
    )
    parser.add_argument(
        "--db",
        default="scraper.db",
        help="Path to SQLite database file.",
    )
    args = parser.parse_args()

    if args.demo:
        run_demo(db_path=args.db)
    else:
        asyncio.run(
            crawl_and_sync(
                queries=args.query,
                domains=args.stores,
                db_path=args.db,
            )
        )
