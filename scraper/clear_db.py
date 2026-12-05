import argparse
import sqlite3
from pathlib import Path


def clear_database(db_path: str = "scraper.db", delete_file: bool = False) -> None:
    path = Path(db_path)

    if not path.exists():
        print(f"Database file not found: {path}")
        return

    if delete_file:
        for suffix in ("", "-wal", "-shm"):
            target = Path(f"{path}{suffix}")
            if target.exists():
                target.unlink()
        print(f"Deleted database file: {path}")
        return

    with sqlite3.connect(path) as conn:
        table_exists = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='products'"
        ).fetchone()

        if not table_exists:
            print(f"No 'products' table found in {path}.")
            return

        deleted_count = conn.execute("DELETE FROM products").rowcount

        # Reset AUTOINCREMENT counter so new test entries start at id = 1
        seq_exists = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='sqlite_sequence'"
        ).fetchone()
        if seq_exists:
            conn.execute("DELETE FROM sqlite_sequence WHERE name='products'")

    print(f"Cleared {deleted_count} row(s) from '{path}' and reset ID counter.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Clear the scraper SQLite database for testing.")
    parser.add_argument(
        "--db",
        default="scraper.db",
        help="Path to the SQLite database file (default: scraper.db).",
    )
    parser.add_argument(
        "--delete-file",
        action="store_true",
        help="Delete the .db file completely instead of just emptying the table.",
    )
    args = parser.parse_args()
    clear_database(db_path=args.db, delete_file=args.delete_file)