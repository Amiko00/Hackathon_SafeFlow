import asyncio
import json
import logging
from dataclasses import asdict
from curl_cffi import AsyncSession

from adapters import GeorgianRetailAdapter
from fetchers import HybridScraper

logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")


async def run() -> None:
    adapters = {
        "veli.store": GeorgianRetailAdapter("veli.store", "Veli.store"),
        "zoommer.ge": GeorgianRetailAdapter("zoommer.ge", "Zoommer"),
        "alta.ge": GeorgianRetailAdapter("alta.ge", "Alta"),
    }

    urls = [
        "https://veli.store/details/example-product-1/",
        "https://zoommer.ge/example-product-2",
        "https://alta.ge/example-product-3.html",
    ]

    scraper = HybridScraper(adapters=adapters, max_concurrency=3)

    try:
        async with AsyncSession(impersonate="chrome") as session:
            tasks = [scraper.scrape_url(session, url) for url in urls]
            results = await asyncio.gather(*tasks)

        valid_offers = [asdict(item) for item in results if item is not None]
        print(json.dumps(valid_offers, ensure_ascii=False, indent=2))
    finally:
        await scraper.close()


if __name__ == "__main__":
    asyncio.run(run())
