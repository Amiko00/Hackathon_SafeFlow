# Retailer inspection notes (2026-12-05)

This file records observed URL conventions and page content used to implement the retailer adapters. It is not a guarantee that the sites will keep the same markup.

## Zoommer

- Search result URL observed: `https://zoommer.ge/search/<query>`.
- A live search results page showed product cards and product names/prices.
- Product URL observed: `/mobiluri-telefonebi/oneplus-nord-5-8-256gb-5g-phantom-grey-p48903`.
- Product page text exposed the product name, current price, previous price and technical attributes.
- Adapter uses `/search/{query}` and filters same-domain links ending in `-p` plus digits.

## Alta

- Homepage exposes a visible search input labelled `What are you looking for?...` in English.
- Product URL observed: `/en/laptop/msi-prestige-14-flip-vincent-van-gogh-edition-14-oled-9s7-14t234-413-starry-ni-p50961`.
- Product page text exposed product code, title, brand, model/part number, current price and previous price.
- Adapter uses Playwright to submit the visible search form and filters product links ending in `-p` plus digits.

## Veli

- Homepage exposes a visible search input labelled `რას ეძებ?`.
- A product link observed on the homepage used `/details/<slug>/?sku=<code>`.
- The selected product-detail URL returned a maintenance page during inspection. The adapter therefore has a verified product-link rule but detail-page extraction still needs a live run after the site is available.
- Adapter uses Playwright to submit the visible search form and retains the product URL query string (including SKU).

## Validation boundary

The original database had five previously scraped product names and an empty search-target table; migration version 3 now seeds those five existing names as initial search targets only when the search-target table is empty. The project has offline parser and database tests. The execution environment used to prepare the ZIP did not have outbound DNS/network access, so a live end-to-end run from Python against the retailers could not be performed. The scraper writes diagnostic HTML into `logs/debug/` when it cannot find product links or parse a product page; those files should be used to tune selectors against the exact response from the user's network.

## Fetching layer

Fetching and parsing now use Scrapling (`AsyncFetcher` for HTTP, `AsyncStealthySession` for browser pages, `Selector` for HTML). Cloudflare solving is intentionally not enabled: challenge and maintenance pages are logged and skipped.
