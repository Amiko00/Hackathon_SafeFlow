import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Requirements } from '@ipove/shared';
import { openDatabase } from '../src/db/index.js';
import { readCatalog, seedCatalog } from '../src/catalog/repository.js';
import { readScrapedCatalog } from '../src/catalog/scraped.js';
import type { ScrapedStoreConfig } from '../src/catalog/scraped.js';
import { createCatalog } from '../src/catalog/search.js';

const stores: ScrapedStoreConfig = {
  'shop.test': { storeId: 'shop', deliveries: [{ city: 'Tbilisi', fee: 500, etaDays: 2, verified: true }] },
};
const defaults: Requirements = {
  category: null, query: '', qty: 1, maxTotal: null, city: 'Tbilisi', deadline: null, must: {}, prefer: {},
};
let dir: string;
let path: string;

// Same shape the Python scraper creates (scraper/database.py), reduced to the columns the importer reads.
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'scraped-'));
  path = join(dir, 'scraper.db');
  const db = new Database(path);
  db.exec(`
    CREATE TABLE websites (id INTEGER PRIMARY KEY, name TEXT, domain TEXT);
    CREATE TABLE search_products (id INTEGER PRIMARY KEY, category TEXT);
    CREATE TABLE products (id INTEGER PRIMARY KEY, search_product_id INTEGER, website_id INTEGER, name TEXT,
      raw_title TEXT, product_url TEXT, brand TEXT, current_price REAL, currency TEXT, in_stock INTEGER,
      last_seen_at TEXT);
    INSERT INTO websites VALUES (1, 'Shop', 'shop.test'), (2, 'Other', 'other.test');
    INSERT INTO search_products VALUES (1, NULL), (2, 'headphones');
  `);
  const add = db.prepare('INSERT INTO products VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  add.run(1, 1, 1, 'OnePlus Nord 5 8/256GB 5G Phantom Grey', 'OnePlus Nord 5 8/256GB 5G Phantom Grey',
    'https://shop.test/p/1-p1', null, 1099.5, 'GEL', 1, '2026-12-05T09:00:00+00:00');
  add.run(2, 1, 1, 'Apple iPhone 18 Pro 256GB Burgundy', 'iPhone 18', 'https://shop.test/p/2-p2', 'Apple', 4049,
    'GEL', 0, '2026-12-05 09:26:27');
  add.run(3, 2, 2, 'Aurex Echo Black', 'Aurex Echo Black', 'https://other.test/p/3', 'Aurex', 129, 'GEL', 1,
    '2026-12-05T09:00:00+00:00');
  add.run(4, 1, 1, 'No link', 'No link', null, null, 10, 'GEL', 1, '2026-12-05T09:00:00+00:00');
  add.run(5, 1, 1, 'Dollar item', 'Dollar item', 'https://shop.test/p/5', null, 10, 'USD', 1, '2026-12-05T09:00:00+00:00');
  add.run(6, 1, 1, 'Free item', 'Free item', 'https://shop.test/p/6', null, null, 'GEL', 1, '2026-12-05T09:00:00+00:00');
  db.close();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('maps scraped rows to catalog entries and reports what it skipped', () => {
  const { entries, skipped } = readScrapedCatalog(path, stores);
  expect(skipped).toEqual({ 'no product url': 1, 'currency is not GEL': 1, 'no valid price': 1 });
  expect(entries).toHaveLength(3);
  const [phone, outOfStock, headphones] = entries;
  expect(phone.offer).toMatchObject({
    storeId: 'shop', price: 109950, stock: 1, warrantyMonths: null, canCheckout: false,
    source: 'scraped: shop.test', fetchedAt: '2026-12-05T09:00:00.000Z',
    deliveries: [{ city: 'Tbilisi', fee: 500, etaDays: 2, verified: true }],
  });
  expect(phone.product).toMatchObject({
    category: 'electronics', brand: 'OnePlus', model: 'Nord 5 8/256GB 5G Phantom Grey', gtin: null,
    attrs: { memory: '256 GB', color: 'grey' },
  });
  expect(outOfStock.offer.stock).toBe(0);
  expect(outOfStock.offer.fetchedAt).toBe('2026-12-05T09:26:27.000Z');
  expect(outOfStock.product.brand).toBe('Apple');
  // A store without delivery config cannot confirm delivery to any city.
  expect(headphones.offer.deliveries).toEqual([]);
  expect(headphones.product.category).toBe('headphones');
});

it('compares a scraped price without treating missing delivery as free', () => {
  const db = openDatabase(':memory:');
  seedCatalog(db, readScrapedCatalog(path, {}).entries);
  const catalog = createCatalog(db);
  const request = { ...defaults, city: null, query: 'oneplus' };
  expect(catalog.search(request).best).toMatchObject({
    delivery: null, total: null, offer: { price: 109950, canCheckout: false, deliveries: [] },
  });
  expect(catalog.search({ ...request, maxTotal: 120000 }).best).toBeNull();
  expect(catalog.search({ ...request, city: 'Tbilisi' }).best).toBeNull();
  expect(catalog.search({ ...request, deadline: '2030-01-01' }).best).toBeNull();
  db.close();
});

it('keeps offer ids stable across imports', () => {
  const first = readScrapedCatalog(path, stores).entries.map(({ offer }) => offer.id);
  const second = readScrapedCatalog(path, stores).entries.map(({ offer }) => offer.id);
  expect(second).toEqual(first);
});

it('seeds scraped offers next to the test data and finds them by search', () => {
  const db = openDatabase(':memory:');
  seedCatalog(db, readScrapedCatalog(path, stores).entries);
  const catalog = readCatalog(db);
  expect(catalog.some(({ offer }) => offer.source === 'test data')).toBe(true);
  const result = createCatalog(db).search({ ...defaults, category: 'electronics', query: 'oneplus' });
  expect(result.best?.offer.source).toBe('scraped: shop.test');
  expect(result.best?.offer.canCheckout).toBe(false);
  expect(result.best?.total).toBe(109950 + 500);
  // Out of stock offers are reported as rejected, not offered.
  const sold = createCatalog(db).search({ ...defaults, category: 'electronics', query: 'iphone' });
  expect(sold.best).toBeNull();
  const iphoneId = catalog.find(({ product }) => product.brand === 'Apple')?.offer.id;
  expect(sold.rejected.find(({ offerId }) => offerId === iphoneId)?.reasons).toContain('INSUFFICIENT_STOCK');
  db.close();
});

it('is idempotent and updates a changed price', () => {
  const db = openDatabase(':memory:');
  seedCatalog(db, readScrapedCatalog(path, stores).entries);
  const before = (db.prepare('SELECT count(*) AS n FROM offers').get() as { n: number }).n;
  const source = new Database(path);
  source.prepare('UPDATE products SET current_price = 999 WHERE id = 1').run();
  source.close();
  seedCatalog(db, readScrapedCatalog(path, stores).entries);
  expect((db.prepare('SELECT count(*) AS n FROM offers').get() as { n: number }).n).toBe(before);
  expect(readCatalog(db).find(({ offer }) => offer.source === 'scraped: shop.test' && offer.price === 99900))
    .toBeDefined();
  db.close();
});
