import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { offerSchema, productSchema } from '@ipove/shared';
import type { Delivery, Product } from '@ipove/shared';
import type { CatalogEntry } from './adapters.js';

export type ScrapedStoreConfig = Record<string, { storeId: string; deliveries: Delivery[] }>;
export type ScrapedImport = { entries: CatalogEntry[]; skipped: Record<string, number> };

type ScrapedRow = {
  name: string; rawTitle: string | null; url: string | null; brand: string | null; price: number | null;
  currency: string; inStock: number; seenAt: string; domain: string; category: string | null;
};

const appCategories: readonly string[] = ['headphones', 'kitchen', 'cosmetics', 'electronics'];
// Only unambiguous colour words are read from a title; anything else stays unknown.
const colours = new Set(['black', 'white', 'blue', 'green', 'pink', 'yellow', 'purple', 'red', 'gray', 'grey',
  'gold', 'silver', 'titanium', 'burgundy', 'orange', 'brown']);

export function readScrapedStoreConfig(): ScrapedStoreConfig {
  const file = JSON.parse(readFileSync(new URL('../../data/scraped-stores.json', import.meta.url), 'utf8')) as
    { stores: ScrapedStoreConfig };
  return file.stores;
}

const slug = (domain: string) => domain.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const hash = (value: string) => createHash('sha1').update(value).digest('hex').slice(0, 12);

function toIso(value: string): string | null {
  // The scraper writes ISO timestamps; older rows use SQLite's "YYYY-MM-DD HH:MM:SS" (UTC).
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? value.replace(' ', 'T') + 'Z' : value;
  const time = Date.parse(iso);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

function describe(row: ScrapedRow): Omit<Product, 'id'> {
  const name = row.name.trim().replace(/\s+/g, ' ');
  const tokens = name.split(' ');
  const brand = row.brand?.trim() || tokens[0];
  const rest = name.toLowerCase().startsWith(brand.toLowerCase()) ? name.slice(brand.length).trim() : name;
  const attrs: Record<string, string> = {};
  const memory = [...name.matchAll(/(\d+)\s?(GB|TB)\b/gi)].at(-1);
  if (memory) attrs.memory = `${memory[1]} ${memory[2].toUpperCase()}`;
  const last = tokens.at(-1)?.toLowerCase();
  if (last && colours.has(last)) attrs.color = last;
  return {
    category: (appCategories.includes(row.category ?? '') ? row.category : 'electronics') as Product['category'],
    brand, model: rest || name, gtin: null, attrs,
  };
}

/** Reads offers collected by scraper/ (Python) and maps them to catalog entries. Never writes to the scraper DB. */
export function readScrapedCatalog(
  scraperDbPath: string, stores: ScrapedStoreConfig = readScrapedStoreConfig(),
): ScrapedImport {
  const db = new Database(scraperDbPath, { readonly: true, fileMustExist: true });
  const skipped: Record<string, number> = {};
  const skip = (reason: string) => { skipped[reason] = (skipped[reason] ?? 0) + 1; };
  try {
    const rows = db.prepare(`
      SELECT p.name, p.raw_title AS rawTitle, p.product_url AS url, p.brand, p.current_price AS price,
        p.currency, p.in_stock AS inStock, p.last_seen_at AS seenAt, w.domain, sp.category
      FROM products p JOIN websites w ON w.id = p.website_id
      LEFT JOIN search_products sp ON sp.id = p.search_product_id
      ORDER BY p.id
    `).all() as ScrapedRow[];
    const entries: CatalogEntry[] = [];
    for (const row of rows) {
      if (!row.url) { skip('no product url'); continue; }
      if (row.currency !== 'GEL') { skip('currency is not GEL'); continue; }
      const tetri = row.price === null ? NaN : Math.round(row.price * 100);
      if (!Number.isSafeInteger(tetri) || tetri <= 0) { skip('no valid price'); continue; }
      const fetchedAt = toIso(row.seenAt);
      if (!fetchedAt) { skip('invalid timestamp'); continue; }
      const config = stores[row.domain];
      const storeId = config?.storeId ?? (slug(row.domain) || 'scraped');
      const id = `${storeId}:${hash(row.url)}`;
      const product = productSchema.parse({ ...describe(row), id: `product:${id}` });
      entries.push({
        product,
        offer: offerSchema.parse({
          id, productId: product.id, storeId, sku: hash(row.url),
          title: (row.rawTitle ?? row.name).trim(),
          description: 'მიწოდების ღირებულება და ვადა მაღაზიის გვერდიდან არ ამოღებულა.',
          price: tetri,
          // The scraper only knows "in stock" or not. In stock is a lower bound of one unit, so a larger
          // quantity is rejected rather than guessed; "not in stock" and "unknown" are both treated as 0.
          stock: row.inStock === 1 ? 1 : 0,
          warrantyMonths: null,
          deliveries: config?.deliveries ?? [],
          url: row.url, source: `scraped: ${row.domain}`, fetchedAt,
          canCheckout: false,
        }),
      });
    }
    return { entries, skipped };
  } finally {
    db.close();
  }
}
