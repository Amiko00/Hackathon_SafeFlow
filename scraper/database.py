import sqlite3
from datetime import datetime, timezone
from pathlib import Path

from models import ProductOffer, UpsertResult


def _current_timestamp() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


class ProductRepository:
    """Stores a single current price per (name, website) pair.

    Schema:
        id            INTEGER PRIMARY KEY AUTOINCREMENT
        name          TEXT NOT NULL
        price         REAL NOT NULL
        website       TEXT NOT NULL
        date_gathered TEXT NOT NULL
    """

    def __init__(self, db_path: str = "scraper.db"):
        self.db_path = Path(db_path)
        self.conn = sqlite3.connect(self.db_path)
        self.conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self.conn:
            self.conn.executescript(
                """
                PRAGMA journal_mode = WAL;

                CREATE TABLE IF NOT EXISTS products (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    price REAL NOT NULL,
                    website TEXT NOT NULL,
                    date_gathered TEXT NOT NULL,
                    UNIQUE(name, website)
                );
                """
            )

    def upsert_offer(self, offer: ProductOffer) -> UpsertResult:
        """If (name, website) matches an existing row, update price and date_gathered.
        Otherwise, insert a new entry.
        """
        if not offer.is_complete or offer.name is None or offer.price is None:
            raise ValueError(f"Cannot store incomplete offer: {offer}")

        now = _current_timestamp()
        new_price = round(float(offer.price), 2)

        with self.conn:
            cur = self.conn.execute(
                "SELECT id FROM products WHERE name = ? AND website = ?",
                (offer.name, offer.website),
            )
            existing = cur.fetchone()

            if existing is not None:
                row_id = int(existing["id"])
                self.conn.execute(
                    """
                    UPDATE products
                    SET price = ?,
                        date_gathered = ?
                    WHERE id = ?
                    """,
                    (new_price, now, row_id),
                )
                return UpsertResult(
                    id=row_id,
                    name=offer.name,
                    price=new_price,
                    website=offer.website,
                    date_gathered=now,
                    action="updated",
                )

            cur = self.conn.execute(
                """
                INSERT INTO products (name, price, website, date_gathered)
                VALUES (?, ?, ?, ?)
                """,
                (offer.name, new_price, offer.website, now),
            )
            return UpsertResult(
                id=int(cur.lastrowid),
                name=offer.name,
                price=new_price,
                website=offer.website,
                date_gathered=now,
                action="inserted",
            )

    def get_all_products(self) -> list[dict]:
        cur = self.conn.execute(
            """
            SELECT id, name, price, website, date_gathered
            FROM products
            ORDER BY name ASC, price ASC
            """
        )
        return [dict(row) for row in cur.fetchall()]

    def close(self) -> None:
        self.conn.close()
