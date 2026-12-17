# Scraper integration

The Python scraper (`scraper/`, now built on [Scrapling](https://scrapling.readthedocs.io)) collects real
offers from Georgian stores. `npm run seed` imports them into the app catalog next to the test data.

```
python scraper/main.py "iphone 17" --category electronics   # 1. scrape -> scraper/scraper.db
npm run seed                                                 # 2. import  -> apps/server/data/ipove.db
npm run dev                                                  # 3. the agent now sees scraped offers
```

Setup for the scraper: `pip install -r scraper/requirements.txt`, then `scrapling install` (downloads browsers).
Run `python scraper/tests.py` for the offline tests.

Use the real API (leave `VITE_MOCK` unset) with SafeFlow's existing `DEMO_TOKEN`, `OPENAI_API_KEY` and
`LLM_MODEL` configured in the ignored root `.env` for chat. The scraper and seed command do not call the model.
Use `--db` and set `SCRAPER_DB_PATH` to the same file to keep live results separate from the tracked sample database.

## What is imported

`apps/server/src/catalog/scraped.ts` reads `scraper.db` read-only and maps every product row to an offer:

| Scraper field | App field | Rule |
| --- | --- | --- |
| `current_price` (GEL, float) | `price` (tetri) | `round(price * 100)`; non-GEL or missing price: skipped |
| `product_url` | `url`, offer id | Rows without a URL are skipped. The id is a hash of the URL, so re-imports update in place. |
| `in_stock` | `stock` | In stock = 1 (a lower bound), out of stock = 0, unknown = null. A larger quantity is rejected, never guessed. |
| `search_products.category` | `category` | One of the app categories, otherwise `electronics` (`--category` sets it). |
| name / brand | `brand`, `model`, `attrs` | Brand is the scraped brand or the first word. Only `memory` (e.g. 256 GB) and a fixed list of colour words are read. |
| (not scraped) | `warrantyMonths`, `gtin` | `null` |
| (not scraped) | `deliveries` | From `apps/server/data/scraped-stores.json`, otherwise none. |

Scraped offers always have `canCheckout = false` and `source = "scraped: <domain>"`. They are for comparison:
the guard blocks any purchase (`CHECKOUT_UNSUPPORTED`).

## Delivery

Zoommer and Alta have no configured delivery rates. Search by product alone to compare unit prices.
Delivery and the delivered total are null until rates are supplied in scraped-stores.json.
Searches with a city, deadline or delivered budget require delivery information.
This import is manual. Chat searches the seeded catalog and does not launch the scraper.
