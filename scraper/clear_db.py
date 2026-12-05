import argparse
from pathlib import Path
from database import ProductRepository


def clear_database(db_path: str | None = None, scope: str = "observations", confirm: bool = False) -> None:
    if not confirm:
        raise SystemExit("Refusing to delete data without --yes")
    repo = ProductRepository(db_path)
    try:
        with repo.conn:
            if scope == "observations":
                repo.conn.execute("DELETE FROM price_history")
            elif scope == "discovered-products":
                repo.conn.execute("DELETE FROM price_history")
                repo.conn.execute("DELETE FROM products")
            elif scope == "search-products":
                repo.conn.execute("DELETE FROM price_history")
                repo.conn.execute("DELETE FROM products")
                repo.conn.execute("DELETE FROM search_products")
            elif scope == "websites":
                repo.conn.execute("DELETE FROM price_history")
                repo.conn.execute("DELETE FROM products")
                repo.conn.execute("DELETE FROM websites")
            elif scope == "all":
                repo.conn.execute("DELETE FROM price_history")
                repo.conn.execute("DELETE FROM products")
                repo.conn.execute("DELETE FROM search_products")
                repo.conn.execute("DELETE FROM websites")
            else:
                raise ValueError(scope)
        print(f"Cleared database scope: {scope}")
    finally:
        repo.close()

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Clear selected scraper database records")
    parser.add_argument("--db", default=None, help="SQLite database path (default: project scraper.db)")
    parser.add_argument("--scope", choices=["observations", "discovered-products", "search-products", "websites", "all"], default="observations")
    parser.add_argument("--yes", action="store_true", help="Confirm deletion")
    args = parser.parse_args()
    clear_database(args.db, args.scope, args.yes)
