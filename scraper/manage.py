"""Add and manage scraper websites and search products in SQLite."""
import argparse
import json
from database import ProductRepository

DEFAULTS = {
    "veli.store": ("Veli", "https://veli.store", "https://veli.store/", "veli"),
    "zoommer.ge": ("Zoommer", "https://zoommer.ge", "https://zoommer.ge/search/{query}", "zoommer"),
    "alta.ge": ("Alta", "https://alta.ge", "https://alta.ge/en", "alta"),
}


def main():
    parser = argparse.ArgumentParser(description="Manage scraper database configuration")
    parser.add_argument("--db", default=None, help="SQLite database path (default: project scraper.db)")
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("add-website", help="Add or update a website")
    p.add_argument("domain"); p.add_argument("--name"); p.add_argument("--base-url")
    p.add_argument("--search-url", help="For generic URL-based stores, include {query}; supported retailer adapters can use their own search forms")
    p.add_argument("--adapter", default="generic")
    p.add_argument("--config-json", help="Optional JSON object with product URL regex, selectors, currency, etc.")
    p = sub.add_parser("add-product", help="Add or update a product search term")
    p.add_argument("name"); p.add_argument("--query"); p.add_argument("--category")
    p = sub.add_parser("list-websites")
    p = sub.add_parser("list-products")
    p = sub.add_parser("disable-website"); p.add_argument("domain")
    p = sub.add_parser("enable-website"); p.add_argument("domain")
    p = sub.add_parser("disable-product"); p.add_argument("id", type=int)
    p = sub.add_parser("enable-product"); p.add_argument("id", type=int)
    p = sub.add_parser("seed-default-websites", help="Add Veli, Zoommer and Alta with retailer-specific search settings")
    args = parser.parse_args()
    repo = ProductRepository(args.db)
    try:
        if args.command == "add-website":
            domain = args.domain.lower().removeprefix("https://").removeprefix("http://").strip("/")
            known = DEFAULTS.get(domain)
            name = args.name or (known[0] if known else domain)
            base = args.base_url or (known[1] if known else f"https://{domain}")
            search = args.search_url or (known[2] if known else None)
            adapter = args.adapter if args.adapter != "generic" or not known else known[3]
            if not search:
                parser.error("Unknown website: provide --search-url containing {query}")
            try:
                config = json.loads(args.config_json) if args.config_json else None
            except json.JSONDecodeError as exc:
                parser.error(f"Invalid --config-json: {exc}")
            if config is not None and not isinstance(config, dict):
                parser.error("--config-json must be a JSON object")
            print(f"Website saved with id {repo.add_website(name, domain, base, search, adapter, config=config)}")
        elif args.command == "add-product":
            print(f"Search product saved with id {repo.add_search_product(args.name, args.query, args.category)}")
        elif args.command == "list-websites":
            for row in repo.list_websites(): print(row)
        elif args.command == "list-products":
            for row in repo.list_search_products(): print(row)
        elif args.command in ("enable-website", "disable-website"):
            print("Updated" if repo.set_website_active(args.domain, args.command == "enable-website") else "Website not found")
        elif args.command in ("enable-product", "disable-product"):
            print("Updated" if repo.set_search_product_active(args.id, args.command == "enable-product") else "Product not found")
        elif args.command == "seed-default-websites":
            for domain, (name, base, search, adapter) in DEFAULTS.items():
                repo.add_website(name, domain, base, search, adapter)
                print(f"Configured {domain}")
    finally:
        repo.close()

if __name__ == "__main__":
    main()
