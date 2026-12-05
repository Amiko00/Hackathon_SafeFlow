import json
import tempfile
import unittest
from pathlib import Path

from adapters import BaseStoreAdapter, ZoommerAdapter, AltaAdapter, VeliAdapter, adapter_from_website
from database import ProductRepository
from extractors import extract_json_ld, normalize_product_name
from main import matches_search, _search_tokens
from extractors import page_failure_reason
from models import ProductOffer, Website
from extractors import clean_price


class ScraperTests(unittest.TestCase):
    def test_normalize_storage_boundary(self):
        self.assertIn("128GB", normalize_product_name("iPhone 15 128 GB Black"))

    def test_jsonld_tries_multiple_products(self):
        html = '<script type="application/ld+json">' + json.dumps({"@graph": [
            {"@type": "Product", "name": "Unavailable item", "offers": {}},
            {"@type": "Product", "name": "Apple iPhone 15", "offers": {"price": "999", "priceCurrency": "GEL", "availability": "InStock"}}
        ]}) + '</script>'
        offer = extract_json_ld(html, "https://shop.test/p/1", "shop.test")
        self.assertIsNotNone(offer)
        self.assertEqual(offer.name, "Apple iPhone 15")
        self.assertEqual(offer.price, 999.0)

    def test_search_result_links_are_same_domain(self):
        adapter = BaseStoreAdapter("shop.test", "Shop", "https://shop.test/search?q={query}", r"/product/")
        html = '<a href="/product/a">A</a><a href="https://evil.test/product/b">B</a><a href="/category/c">C</a>'
        self.assertEqual(adapter.extract_search_result_urls(html, "https://shop.test/search", 10), ["https://shop.test/product/a"])

    def test_search_matching(self):
        self.assertTrue(matches_search(ProductOffer(url="u", website="w", raw_title="Apple iPhone 17 Pro", name="Apple iPhone 17 Pro", price=1), "iPhone 17 Pro"))
        self.assertFalse(matches_search(ProductOffer(url="u", website="w", raw_title="Apple iPhone 17 Pro Max", name="Apple iPhone 17 Pro Max", price=1), "iPhone 17 Pro"))

    def test_numeric_generation_tokens_are_preserved(self):
        self.assertEqual(_search_tokens("Nintendo Switch 2"), ["nintendo", "switch", "2"])
        switch2 = ProductOffer(url="u", website="w", raw_title="Nintendo Switch 2 OLED", name="Nintendo Switch 2 OLED", price=1)
        original = ProductOffer(url="u", website="w", raw_title="Nintendo Switch OLED", name="Nintendo Switch OLED", price=1)
        self.assertTrue(matches_search(switch2, "Nintendo Switch 2"))
        self.assertFalse(matches_search(original, "Nintendo Switch 2"))

    def test_empty_database_is_seeded_with_default_stores(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = ProductRepository(str(Path(tmp) / "empty.db"))
            self.assertEqual({w.domain for w in repo.get_active_websites()}, {"zoommer.ge", "alta.ge"})
            self.assertEqual(len(repo.get_websites_for_url()), 2)
            repo.close()

    def test_deleted_website_rows_are_repaired_on_next_open(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "cleared.db"
            repo = ProductRepository(str(path))
            with repo.conn:
                repo.conn.execute("DELETE FROM websites")
            repo.close()
            repaired = ProductRepository(str(path))
            self.assertEqual({w.domain for w in repaired.get_active_websites()}, {"zoommer.ge", "alta.ge"})
            repaired.close()

    def test_veli_is_removed_from_existing_database_and_not_reseeded(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "old.db"
            repo = ProductRepository(str(path))
            with repo.conn:
                repo.conn.execute("INSERT INTO websites(name,domain,base_url,search_url,adapter,active,created_at) "
                                  "VALUES('Veli','veli.store','https://veli.store','https://veli.store/','veli',1,'x')")
                repo.conn.execute("DELETE FROM schema_migrations WHERE version=7")
            repo.close()
            migrated = ProductRepository(str(path))
            domains = {w["domain"] for w in migrated.list_websites()}
            self.assertNotIn("veli.store", domains)
            self.assertEqual(migrated.get_websites_for_url("alta.ge")[0].search_url, "https://alta.ge/en/search/{query}")
            migrated.close()
            reopened = ProductRepository(str(path))
            self.assertNotIn("veli.store", {w["domain"] for w in reopened.list_websites()})
            reopened.close()

    def test_database_default_path_is_project_relative(self):
        from database import DEFAULT_DB_PATH
        self.assertEqual(DEFAULT_DB_PATH, Path(__file__).resolve().parent / "scraper.db")

    def test_maintenance_and_challenge_pages_are_identified(self):
        self.assertEqual(page_failure_reason("<html>მიმდინარეობს ტექნიკური სამუშაოები</html>"), "retailer maintenance page")
        self.assertEqual(page_failure_reason("<html>Just a moment...</html>"), "anti-bot/security challenge")
        self.assertIsNone(page_failure_reason("<html><h1>Nintendo Switch 2</h1></html>"))


    def test_retailer_specific_search_routes(self):
        self.assertEqual(ZoommerAdapter().build_search_url("iPhone 17 Pro"),
                         "https://zoommer.ge/search/iPhone%2017%20Pro")
        self.assertEqual(AltaAdapter().search_mode, "browser_url")
        self.assertEqual(AltaAdapter().build_search_url("iPhone 17 Pro"),
                         "https://alta.ge/en/search/iPhone%2017%20Pro")
        self.assertEqual(VeliAdapter().search_mode, "browser_form")

    def test_retailer_product_url_patterns(self):
        zoommer = ZoommerAdapter()
        alta = AltaAdapter()
        veli = VeliAdapter()
        self.assertEqual(zoommer.extract_search_result_urls(
            '<a href="/mobiluri-telefonebi/phone-p48903">phone</a>', "https://zoommer.ge/search/phone"),
            ["https://zoommer.ge/mobiluri-telefonebi/phone-p48903"])
        self.assertEqual(alta.extract_search_result_urls(
            '<a href="/en/laptop/model-p50961">laptop</a>', "https://alta.ge/en"),
            ["https://alta.ge/en/laptop/model-p50961"])
        self.assertEqual(veli.extract_search_result_urls(
            '<a href="/details/model-name/?sku=123">item</a>', "https://veli.store/"),
            ["https://veli.store/details/model-name/?sku=123"])

    def test_seeded_long_names_match_common_store_title_variants(self):
        offer = ProductOffer(url="u", website="w", raw_title="Sony PS5 GTA VI Digital Code", name="Sony PS5 GTA VI Digital Code", price=1)
        self.assertTrue(matches_search(offer, "PlayStation Sony PS5 Game GTA VI (Code In Box) UK Version"))
        phone = ProductOffer(url="u", website="w", raw_title="Apple iPhone 18 Pro eSIM 256 GB Burgundy", name="Apple iPhone 18 Pro eSIM 256 GB Burgundy", price=1)
        self.assertTrue(matches_search(phone, "Apple iPhone 18 Pro e-SIM Only | 256GB Burgundy"))

    def test_georgian_search_matching(self):
        offer = ProductOffer(url="u", website="w", raw_title="Apple iPhone 17 Pro", name="Apple iPhone 17 Pro", price=1)
        self.assertTrue(matches_search(offer, "აიფონი"))

    def test_database_site_uses_retailer_adapter_not_stale_template(self):
        website = Website(1, "Zoommer", "zoommer.ge", "https://zoommer.ge",
                          "https://zoommer.ge/search?q={query}", "zoommer", True, {})
        self.assertEqual(adapter_from_website(website).build_search_url("iPhone"),
                         "https://zoommer.ge/search/iPhone")

    def test_prices_with_georgian_currency_and_thousands(self):
        self.assertEqual(clean_price("1,299 ₾"), 1299.0)
        self.assertEqual(clean_price("1.299,50 GEL"), 1299.5)
        self.assertEqual(clean_price("6499₾6999₾"), 6499.0)

    def test_alta_product_page_dom_extraction(self):
        html = '<html><head><title>MSI Prestige</title></head><body><div>Code: 178695</div><h1>MSI Prestige 14 Flip Laptop</h1><div class="product-price">6499₾</div><div class="old-price">6999₾</div><div>Available in Stores</div></body></html>'
        offer = AltaAdapter().parse_product_page(html, "https://alta.ge/en/laptop/model-p50961")
        self.assertIsNotNone(offer)
        self.assertEqual(offer.name, "MSI Prestige 14 Flip Laptop")
        self.assertEqual(offer.price, 6499.0)

    def test_veli_product_page_dom_extraction(self):
        html = '<html><body><h1>Ariete 2764 Electric Broom</h1><div class="product-price">223.00 ₾</div><div>ხელმისაწვდომია</div></body></html>'
        offer = VeliAdapter().parse_product_page(html, "https://veli.store/details/ariete-2764/?sku=8003705116320")
        self.assertIsNotNone(offer)
        self.assertEqual(offer.price, 223.0)
        self.assertTrue(offer.in_stock)

    def test_zoommer_product_page_dom_extraction(self):
        html = '<html><body><div class="sale-price">1099 ₾</div><div class="old-price">1199 ₾</div><h1>OnePlus Nord 5 8/256GB 5G Phantom Grey</h1><div>მარაგშია</div></body></html>'
        offer = ZoommerAdapter().parse_product_page(html, "https://zoommer.ge/phones/oneplus-nord-5-p48903")
        self.assertIsNotNone(offer)
        self.assertEqual(offer.price, 1099.0)
        self.assertTrue(offer.in_stock)

    def test_legacy_product_names_are_not_automatically_searched(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "legacy.db"
            import sqlite3
            conn = sqlite3.connect(path)
            conn.execute("CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT NOT NULL, price REAL NOT NULL, website TEXT NOT NULL, date_gathered TEXT NOT NULL)")
            conn.execute("INSERT INTO products(name,price,website,date_gathered) VALUES(?,?,?,?)",
                         ("Apple iPhone 18 Pro 256GB Burgundy", 4049, "zoommer.ge", "2026-12-05"))
            conn.commit(); conn.close()
            repo = ProductRepository(str(path))
            self.assertEqual(repo.get_active_search_products(), [])
            self.assertEqual(repo.get_all_products()[0]["name"], "Apple iPhone 18 Pro 256GB Burgundy")
            self.assertEqual(repo.get_all_products()[0]["price"], 4049)
            self.assertEqual(len(repo.get_product_history(repo.get_all_products()[0]["id"])), 1)
            legacy_tables = repo.conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'legacy_products%'"
            ).fetchall()
            self.assertEqual(legacy_tables, [])
            repo.close()

    def test_user_requested_search_reactivates_only_requested_product(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = ProductRepository(str(Path(tmp) / "test.db"))
            repo.add_website("Zoommer", "zoommer.ge", search_url="https://zoommer.ge/search/{query}", adapter="zoommer")
            repo.add_website("Alta", "alta.ge", search_url="https://alta.ge/en/search/{query}", adapter="alta")
            requested_id = repo.add_search_product("Nintendo Switch 2", "Nintendo Switch 2", active=True)
            self.assertEqual([p.search_query for p in repo.get_active_search_products()], ["Nintendo Switch 2"])
            self.assertEqual(len(repo.get_websites_for_url("https://zoommer.ge/search")), 1)
            self.assertEqual({w.domain for w in repo.get_websites_for_url()}, {"zoommer.ge", "alta.ge"})
            offer = ProductOffer("https://zoommer.ge/product/switch-2", "zoommer.ge", "Nintendo Switch 2", "Nintendo Switch 2", 999, "GEL", True)
            saved = repo.upsert_offer(offer, requested_id)
            matches = repo.get_products_for_search(requested_id)
            self.assertEqual(len(matches), 1)
            self.assertEqual(matches[0]["id"], saved.id)
            self.assertEqual(matches[0]["latest_price"], 999)
            self.assertEqual(len(matches[0]["price_history"]), 1)
            repo.close()

    def test_database_upsert_and_price_history(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = ProductRepository(str(Path(tmp) / "test.db"))
            website_id = repo.add_website("Shop", "shop.test", search_url="https://shop.test/search?q={query}")
            search_id = repo.add_search_product("Phone", "Phone")
            offer = ProductOffer("https://shop.test/product/1", "shop.test", "Phone Model", "Phone Model", 100, "GEL", True)
            first = repo.upsert_offer(offer, search_id, website_id)
            offer.price = 90
            second = repo.upsert_offer(offer, search_id, website_id)
            self.assertEqual(first.action, "inserted")
            self.assertEqual(second.action, "updated")
            self.assertEqual(len(repo.get_product_history(first.id)), 2)
            self.assertEqual(repo.get_product_history(first.id)[-1]["price"], 90)
            latest = next(row for row in repo.get_all_products() if row["id"] == first.id)
            self.assertEqual(latest["price"], 90)
            self.assertEqual(latest["currency"], "GEL")
            self.assertTrue(latest["in_stock"])
            repo.close()


if __name__ == "__main__":
    unittest.main()
