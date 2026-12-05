"""SQLite repository for scraper configuration, discovered products and price history."""
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional
from urllib.parse import urlparse

from models import ProductOffer, SearchProduct, UpsertResult, Website

# A stable default path prevents different working directories from silently
# creating separate databases when the scripts are launched from an IDE/CLI.
PROJECT_DIR = Path(__file__).resolve().parent
DEFAULT_DB_PATH = PROJECT_DIR / "scraper.db"
DEFAULT_WEBSITES = (
    ("Zoommer", "zoommer.ge", "https://zoommer.ge", "https://zoommer.ge/search/{query}", "zoommer"),
    ("Alta", "alta.ge", "https://alta.ge", "https://alta.ge/en/search/{query}", "alta"),
)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _domain(value: str) -> str:
    value = value.strip()
    parsed = urlparse(value if "://" in value else "//" + value)
    return (parsed.netloc or parsed.path).lower().removeprefix("www.").strip("/")


class ProductRepository:
    def __init__(self, db_path: str | Path | None = None):
        self.db_path = Path(db_path).expanduser() if db_path is not None else DEFAULT_DB_PATH
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(self.db_path)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys = ON")
        self._init_schema()

    def _init_schema(self) -> None:
        # Preserve the original scraper's products table before creating the expanded schema.
        with self.conn:
            existing = self.conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
            names = {r[0] for r in existing}
            if "products" in names:
                cols = {r[1] for r in self.conn.execute("PRAGMA table_info(products)")}
                if not {"product_url", "website_id", "search_product_id"}.issubset(cols):
                    legacy = "legacy_products"
                    if legacy not in names:
                        self.conn.execute("ALTER TABLE products RENAME TO legacy_products")
                    else:
                        # A prior migration already preserved a legacy copy.
                        self.conn.execute("ALTER TABLE products RENAME TO legacy_products_backup")
            self.conn.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS schema_migrations (
                    version INTEGER PRIMARY KEY,
                    applied_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS websites (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    domain TEXT NOT NULL UNIQUE,
                    base_url TEXT NOT NULL,
                    search_url TEXT NOT NULL,
                    adapter TEXT NOT NULL DEFAULT 'generic',
                    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
                    config_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS search_products (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    search_query TEXT NOT NULL,
                    category TEXT,
                    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
                    created_at TEXT NOT NULL,
                    UNIQUE(search_query)
                );
                CREATE TABLE IF NOT EXISTS products (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    search_product_id INTEGER REFERENCES search_products(id) ON DELETE SET NULL,
                    website_id INTEGER NOT NULL REFERENCES websites(id) ON DELETE CASCADE,
                    name TEXT NOT NULL,
                    normalized_name TEXT NOT NULL,
                    raw_title TEXT,
                    product_url TEXT,
                    brand TEXT,
                    extraction_source TEXT,
                    current_price REAL CHECK(current_price IS NULL OR current_price > 0),
                    currency TEXT NOT NULL DEFAULT 'GEL',
                    in_stock INTEGER NOT NULL DEFAULT 0 CHECK(in_stock IN (0,1)),
                    created_at TEXT NOT NULL,
                    last_seen_at TEXT NOT NULL,
                    UNIQUE(website_id, product_url)
                );
                CREATE TABLE IF NOT EXISTS price_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
                    price REAL NOT NULL CHECK(price > 0),
                    currency TEXT NOT NULL DEFAULT 'GEL',
                    in_stock INTEGER NOT NULL DEFAULT 0 CHECK(in_stock IN (0,1)),
                    date_gathered TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_products_search ON products(search_product_id);
                CREATE INDEX IF NOT EXISTS idx_history_product_date ON price_history(product_id,date_gathered);
            """)
            # Import original observations; migration v3 can seed initial search targets from their names.
            migrated = self.conn.execute("SELECT 1 FROM schema_migrations WHERE version=1").fetchone()
            if not migrated:
                legacy_tables = [r[0] for r in self.conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'legacy_products%'")]
                for table in legacy_tables:
                    rows = self.conn.execute(f'SELECT name, price, website, date_gathered FROM "{table}"').fetchall()
                    for row in rows:
                        domain = _domain(row["website"])
                        if not domain:
                            continue
                        website_id = self._ensure_website_row(row["website"], domain)
                        self.conn.execute("""INSERT OR IGNORE INTO products
                            (search_product_id,website_id,name,normalized_name,raw_title,product_url,created_at,last_seen_at)
                            VALUES(NULL,?,?,?,?,NULL,?,?)""",
                            (website_id,row["name"],row["name"],row["name"],row["date_gathered"],row["date_gathered"]))
                        product = self.conn.execute("SELECT id FROM products WHERE website_id=? AND name=? AND product_url IS NULL",(website_id,row["name"])).fetchone()
                        if product:
                            self.conn.execute("INSERT INTO price_history(product_id,price,currency,in_stock,date_gathered) VALUES(?,?,?,?,?)",
                                (product["id"],row["price"],"GEL",0,row["date_gathered"]))
                self.conn.execute("INSERT INTO schema_migrations(version,applied_at) VALUES(1,?)",(_now(),))
                # Legacy tables remain as backups; no original data is discarded.
            retailer_migration = self.conn.execute("SELECT 1 FROM schema_migrations WHERE version=2").fetchone()
            if not retailer_migration:
                # Correct the previously generic/stale routes for the three stores
                # whose live search behavior has been inspected.
                self.conn.execute("UPDATE websites SET search_url=?,adapter=? WHERE domain=?",
                    ("https://zoommer.ge/search/{query}", "zoommer", "zoommer.ge"))
                self.conn.execute("UPDATE websites SET search_url=?,adapter=? WHERE domain=?",
                    ("https://alta.ge/en", "alta", "alta.ge"))
                self.conn.execute("INSERT INTO schema_migrations(version,applied_at) VALUES(2,?)", (_now(),))
            search_seed_migration = self.conn.execute("SELECT 1 FROM schema_migrations WHERE version=3").fetchone()
            if not search_seed_migration:
                configured = self.conn.execute("SELECT COUNT(*) FROM search_products").fetchone()[0]
                if configured == 0:
                    legacy_tables = [r[0] for r in self.conn.execute(
                        "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'legacy_products%'")]
                    for table in legacy_tables:
                        rows = self.conn.execute(f"SELECT DISTINCT name FROM \"{table}\" WHERE name IS NOT NULL AND TRIM(name) <> ''").fetchall()
                        for row in rows:
                            name = str(row[0]).strip()
                            self.conn.execute("INSERT OR IGNORE INTO search_products(name,search_query,active,created_at) VALUES(?,?,1,?)",
                                (name, name, _now()))
                    # Link imported historical records to the newly seeded search targets.
                    self.conn.execute("""UPDATE products SET search_product_id=(
                        SELECT sp.id FROM search_products sp WHERE sp.search_query=products.name LIMIT 1)
                        WHERE search_product_id IS NULL""")
                self.conn.execute("INSERT INTO schema_migrations(version,applied_at) VALUES(3,?)", (_now(),))
            # Version 4: old imported product names are historical data, not a
            # standing instruction to search for those products on every run.
            user_driven_search = self.conn.execute("SELECT 1 FROM schema_migrations WHERE version=4").fetchone()
            if not user_driven_search:
                self.conn.execute("UPDATE search_products SET active=0")
                self.conn.execute("INSERT INTO schema_migrations(version,applied_at) VALUES(4,?)", (_now(),))
            # Version 5 repairs databases whose website rows were cleared while
            # migration history remained. It also makes a brand-new database
            # immediately usable without requiring a separate seed command.
            defaults_migration = self.conn.execute(
                "SELECT 1 FROM schema_migrations WHERE version=5"
            ).fetchone()
            if not defaults_migration:
                if self.conn.execute("SELECT COUNT(*) FROM websites").fetchone()[0] == 0:
                    for name, domain, base_url, search_url, adapter in DEFAULT_WEBSITES:
                        self.conn.execute(
                            """INSERT OR IGNORE INTO websites
                            (name,domain,base_url,search_url,adapter,active,config_json,created_at)
                            VALUES(?,?,?,?,?,1,'{}',?)""",
                            (name, domain, base_url, search_url, adapter, _now()),
                        )
                self.conn.execute(
                    "INSERT INTO schema_migrations(version,applied_at) VALUES(5,?)", (_now(),)
                )
            # Also repair an already-v5 database if its website rows were
            # subsequently deleted by the clear-database utility.
            if self.conn.execute("SELECT COUNT(*) FROM websites").fetchone()[0] == 0:
                for name, domain, base_url, search_url, adapter in DEFAULT_WEBSITES:
                    self.conn.execute(
                        """INSERT OR IGNORE INTO websites
                        (name,domain,base_url,search_url,adapter,active,config_json,created_at)
                        VALUES(?,?,?,?,?,1,'{}',?)""",
                        (name, domain, base_url, search_url, adapter, _now()),
                    )
            # Version 6: retain a current price snapshot on each product while
            # keeping the full price_history table for historical comparisons.
            product_columns = {r[1] for r in self.conn.execute("PRAGMA table_info(products)")}
            if "current_price" not in product_columns:
                self.conn.execute("ALTER TABLE products ADD COLUMN current_price REAL")
            if "currency" not in product_columns:
                self.conn.execute("ALTER TABLE products ADD COLUMN currency TEXT NOT NULL DEFAULT 'GEL'")
            if "in_stock" not in product_columns:
                self.conn.execute("ALTER TABLE products ADD COLUMN in_stock INTEGER NOT NULL DEFAULT 0")

            # Migrate any legacy rows not already imported by earlier migrations.
            legacy_tables = [r[0] for r in self.conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'legacy_products%'"
            )]
            for table in legacy_tables:
                cols = {r[1] for r in self.conn.execute(f'PRAGMA table_info("{table}")')}
                if not {"name", "price", "website", "date_gathered"}.issubset(cols):
                    continue
                legacy_rows = self.conn.execute(
                    f'SELECT name, price, website, date_gathered FROM "{table}"'
                ).fetchall()
                for row in legacy_rows:
                    domain = _domain(str(row["website"] or ""))
                    if not domain or not row["name"] or row["price"] is None:
                        continue
                    website_id = self._ensure_website_row(str(row["website"]), domain)
                    product = self.conn.execute(
                        "SELECT id FROM products WHERE website_id=? AND name=? AND product_url IS NULL ORDER BY id LIMIT 1",
                        (website_id, row["name"]),
                    ).fetchone()
                    if product is None:
                        cur = self.conn.execute("""INSERT INTO products
                            (search_product_id,website_id,name,normalized_name,raw_title,product_url,
                             current_price,currency,in_stock,created_at,last_seen_at)
                            VALUES(NULL,?,?,?,?,NULL,?,'GEL',0,?,?)""",
                            (website_id, row["name"], str(row["name"]).casefold(), row["name"],
                             float(row["price"]), row["date_gathered"], row["date_gathered"]))
                        product_id = int(cur.lastrowid)
                    else:
                        product_id = int(product["id"])
                    exists = self.conn.execute(
                        "SELECT 1 FROM price_history WHERE product_id=? AND price=? AND date_gathered=? LIMIT 1",
                        (product_id, float(row["price"]), row["date_gathered"]),
                    ).fetchone()
                    if not exists:
                        self.conn.execute("""INSERT INTO price_history
                            (product_id,price,currency,in_stock,date_gathered) VALUES(?,?,'GEL',0,?)""",
                            (product_id, float(row["price"]), row["date_gathered"]))

            # Backfill the current snapshot from the latest historical observation.
            self.conn.execute("""UPDATE products SET
                current_price=(SELECT h.price FROM price_history h WHERE h.product_id=products.id
                    ORDER BY h.date_gathered DESC,h.id DESC LIMIT 1),
                currency=COALESCE((SELECT h.currency FROM price_history h WHERE h.product_id=products.id
                    ORDER BY h.date_gathered DESC,h.id DESC LIMIT 1),'GEL'),
                in_stock=COALESCE((SELECT h.in_stock FROM price_history h WHERE h.product_id=products.id
                    ORDER BY h.date_gathered DESC,h.id DESC LIMIT 1),0)
                WHERE EXISTS (SELECT 1 FROM price_history h WHERE h.product_id=products.id)""")

            # All useful legacy information now lives in products and price_history.
            # Drop the obsolete tables after the migration has copied their records.
            for table in legacy_tables:
                self.conn.execute(f'DROP TABLE IF EXISTS "{table}"')
            self.conn.execute("INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(6,?)", (_now(),))

            # Version 7: Veli is no longer searched (its site is offline for
            # maintenance/restructuring), and Alta is searched through its
            # /en/search/<query> route instead of the homepage search box.
            if not self.conn.execute("SELECT 1 FROM schema_migrations WHERE version=7").fetchone():
                self.conn.execute("DELETE FROM websites WHERE domain IN ('veli.store','www.veli.store')")
                self.conn.execute("UPDATE websites SET search_url=?,adapter=? WHERE domain=?",
                    ("https://alta.ge/en/search/{query}", "alta", "alta.ge"))
                self.conn.execute("INSERT INTO schema_migrations(version,applied_at) VALUES(7,?)", (_now(),))

    def _ensure_website_row(self, name: str, domain: str) -> int:
        base = name if name.startswith(("http://", "https://")) else f"https://{domain}"
        cur = self.conn.execute("""INSERT OR IGNORE INTO websites(name,domain,base_url,search_url,adapter,active,created_at)
            VALUES(?,?,?,?,?,1,?)""",(name,domain,base,f"{base.rstrip('/')}/search?q={{query}}", "generic",_now()))
        row = self.conn.execute("SELECT id FROM websites WHERE domain=?",(domain,)).fetchone()
        return int(row["id"])

    def add_website(self, name: str, domain: str, base_url: Optional[str] = None,
                    search_url: Optional[str] = None, adapter: str = "generic",
                    active: bool = True, config: Optional[dict[str, Any]] = None) -> int:
        clean_domain = _domain(domain)
        if not clean_domain:
            raise ValueError("A valid website domain is required")
        base = (base_url or f"https://{clean_domain}").rstrip("/")
        template = search_url or f"{base}/search?q={{query}}"
        if "{query}" not in template and adapter.strip().lower() not in {"veli", "alta"}:
            raise ValueError("URL-based adapters require {query}; Veli and Alta use their on-page search forms")
        with self.conn:
            self.conn.execute("""INSERT INTO websites(name,domain,base_url,search_url,adapter,active,config_json,created_at)
                VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(domain) DO UPDATE SET name=excluded.name,
                base_url=excluded.base_url,search_url=excluded.search_url,adapter=excluded.adapter,
                active=excluded.active,config_json=excluded.config_json""",
                (name.strip(),clean_domain,base,template,adapter.strip().lower(),int(active),json.dumps(config or {}),_now()))
            return int(self.conn.execute("SELECT id FROM websites WHERE domain=?",(clean_domain,)).fetchone()[0])

    def get_active_websites(self) -> list[Website]:
        rows = self.conn.execute("SELECT * FROM websites WHERE active=1 ORDER BY id").fetchall()
        return [Website(r["id"],r["name"],r["domain"],r["base_url"],r["search_url"],r["adapter"],bool(r["active"]),json.loads(r["config_json"] or "{}")) for r in rows]

    def list_websites(self) -> list[dict[str, Any]]:
        return [dict(r) for r in self.conn.execute("SELECT * FROM websites ORDER BY id")]

    def get_websites_for_url(self, url: Optional[str] = None) -> list[Website]:
        """Return all active configured websites, or the one matching a URL/domain."""
        if url is None or not str(url).strip():
            return self.get_active_websites()
        domain = _domain(str(url))
        if not domain:
            raise ValueError(f"Invalid website URL/domain: {url!r}")
        row = self.conn.execute("SELECT * FROM websites WHERE domain=? AND active=1", (domain,)).fetchone()
        if not row:
            known = self.conn.execute("SELECT active FROM websites WHERE domain=?", (domain,)).fetchone()
            if known:
                raise ValueError(f"Website {domain} exists in the database but is disabled")
            raise ValueError(f"Website {domain} is not configured in the database; add it first")
        return [Website(row["id"], row["name"], row["domain"], row["base_url"], row["search_url"],
                        row["adapter"], bool(row["active"]), json.loads(row["config_json"] or "{}"))]

    def set_website_active(self, domain: str, active: bool) -> bool:
        with self.conn:
            cur = self.conn.execute("UPDATE websites SET active=? WHERE domain=?",(int(active),_domain(domain)))
            return cur.rowcount > 0

    def add_search_product(self, name: str, search_query: Optional[str] = None,
                           category: Optional[str] = None, active: bool = True) -> int:
        query = (search_query or name).strip()
        if not name.strip() or not query:
            raise ValueError("Product name and search query cannot be empty")
        with self.conn:
            self.conn.execute("""INSERT INTO search_products(name,search_query,category,active,created_at)
                VALUES(?,?,?,?,?) ON CONFLICT(search_query) DO UPDATE SET name=excluded.name,
                category=excluded.category,active=excluded.active""",
                (name.strip(),query,category,int(active),_now()))
            return int(self.conn.execute("SELECT id FROM search_products WHERE search_query=?",(query,)).fetchone()[0])

    def get_active_search_products(self) -> list[SearchProduct]:
        rows = self.conn.execute("SELECT * FROM search_products WHERE active=1 ORDER BY id").fetchall()
        return [SearchProduct(r["id"],r["name"],r["search_query"],r["category"],bool(r["active"])) for r in rows]

    def list_search_products(self) -> list[dict[str, Any]]:
        return [dict(r) for r in self.conn.execute("SELECT * FROM search_products ORDER BY id")]

    def set_search_product_active(self, product_id: int, active: bool) -> bool:
        with self.conn:
            cur = self.conn.execute("UPDATE search_products SET active=? WHERE id=?",(int(active),product_id))
            return cur.rowcount > 0

    def upsert_offer(self, offer: ProductOffer, search_product_id: Optional[int] = None,
                     website_id: Optional[int] = None) -> UpsertResult:
        if not offer.is_complete:
            raise ValueError(f"Cannot store incomplete offer: {offer}")
        now = _now()
        with self.conn:
            if website_id is None:
                domain = _domain(offer.website)
                row = self.conn.execute("SELECT id FROM websites WHERE domain=?",(domain,)).fetchone()
                website_id = int(row["id"]) if row else self._ensure_website_row(offer.website,domain)
            normalized = " ".join((offer.name or "").casefold().split())
            existing = self.conn.execute("SELECT id FROM products WHERE website_id=? AND product_url=?",(website_id,offer.url)).fetchone()
            if existing:
                product_id = int(existing["id"])
                self.conn.execute("""UPDATE products SET search_product_id=COALESCE(?,search_product_id),
                    name=?,normalized_name=?,raw_title=?,brand=?,extraction_source=?,last_seen_at=?,
                    current_price=?,currency=?,in_stock=? WHERE id=?""",
                    (search_product_id,offer.name,normalized,offer.raw_title,offer.brand,
                     offer.extraction_source,now,round(float(offer.price),2),
                     (offer.currency or "GEL").upper(),int(offer.in_stock),product_id))
                action = "updated"
            else:
                cur = self.conn.execute("""INSERT INTO products(search_product_id,website_id,name,normalized_name,raw_title,
                    product_url,brand,extraction_source,current_price,currency,in_stock,created_at,last_seen_at)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (search_product_id,website_id,offer.name,normalized,offer.raw_title,offer.url,
                     offer.brand,offer.extraction_source,round(float(offer.price),2),
                     (offer.currency or "GEL").upper(),int(offer.in_stock),now,now))
                product_id = int(cur.lastrowid)
                action = "inserted"
            price = round(float(offer.price),2)
            # Record every successful observation; this preserves full history even when unchanged.
            self.conn.execute("INSERT INTO price_history(product_id,price,currency,in_stock,date_gathered) VALUES(?,?,?,?,?)",
                (product_id,price,(offer.currency or "GEL").upper(),int(offer.in_stock),now))
            website_name = self.conn.execute("SELECT name FROM websites WHERE id=?",(website_id,)).fetchone()[0]
            return UpsertResult(product_id,offer.name or "",price,website_name,now,action)

    def get_all_products(self) -> list[dict[str, Any]]:
        return [dict(r) for r in self.conn.execute("""SELECT p.id,p.name,p.product_url,w.name AS website,
            p.current_price AS price,p.currency,p.in_stock,
            h.date_gathered FROM products p JOIN websites w ON w.id=p.website_id
            LEFT JOIN price_history h ON h.id=(SELECT MAX(h2.id) FROM price_history h2 WHERE h2.product_id=p.id)
            ORDER BY p.name,p.id""")]

    def get_products_for_search(self, search_product_id: int) -> list[dict[str, Any]]:
        """Return every stored retailer match and its complete price history."""
        rows = self.conn.execute("""SELECT p.*, w.name AS website_name, w.domain AS website_domain,
            w.base_url AS website_base_url, h.price AS latest_price, h.currency AS latest_currency,
            h.in_stock AS latest_in_stock, h.date_gathered AS latest_price_date
            FROM products p JOIN websites w ON w.id=p.website_id
            LEFT JOIN price_history h ON h.id=(SELECT MAX(h2.id) FROM price_history h2 WHERE h2.product_id=p.id)
            WHERE p.search_product_id=? ORDER BY w.name,p.name,p.id""", (search_product_id,)).fetchall()
        result = []
        for row in rows:
            item = dict(row)
            item["price_history"] = self.get_product_history(item["id"])
            result.append(item)
        return result

    def get_product_history(self, product_id: int) -> list[dict[str, Any]]:
        return [dict(r) for r in self.conn.execute("SELECT * FROM price_history WHERE product_id=? ORDER BY date_gathered,id",(product_id,))]

    def close(self) -> None:
        self.conn.close()
