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

## What is imported

`apps/server/src/catalog/scraped.ts` reads `scraper.db` read-only and maps every product row to an offer:

| Scraper field | App field | Rule |
| --- | --- | --- |
| `current_price` (GEL, float) | `price` (tetri) | `round(price * 100)`; non-GEL or missing price: skipped |
| `product_url` | `url`, offer id | Rows without a URL are skipped. The id is a hash of the URL, so re-imports update in place. |
| `in_stock` | `stock` | in stock = 1 (a lower bound), otherwise 0. A larger quantity is rejected, never guessed. |
| `search_products.category` | `category` | One of the app categories, otherwise `electronics` (`--category` sets it). |
| name / brand | `brand`, `model`, `attrs` | Brand is the scraped brand or the first word. Only `memory` (e.g. 256 GB) and a fixed list of colour words are read. |
| (not scraped) | `warrantyMonths`, `gtin` | `null` |
| (not scraped) | `deliveries` | From `apps/server/data/scraped-stores.json`, otherwise none. |

Scraped offers always have `canCheckout = false` and `source = "scraped: <domain>"`. They are for comparison:
the guard blocks any purchase (`CHECKOUT_UNSUPPORTED`).

## Needs your decision

`scraped-stores.json` ships with **placeholder deliveries: fee 0, ETA unknown, `verified: false`** for Zoommer and
Alta. The scraper does not read delivery data, and without any delivery entry an offer cannot match a city.
Fee 0 therefore means "not known", and totals for scraped offers exclude delivery. This bends AGENTS.md rule 9;
replace the values with the stores' real fees and ETAs (and set `verified: true`) once you have them.
