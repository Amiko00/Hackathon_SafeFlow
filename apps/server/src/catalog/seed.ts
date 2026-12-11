import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { parseEnv } from '../config.js';
import { openDatabase } from '../db/index.js';
import { seedCatalog } from './repository.js';
import { readScrapedCatalog } from './scraped.js';

dotenv.config({ path: fileURLToPath(new URL('../../../../.env', import.meta.url)), quiet: true });
const { DB_PATH, SCRAPER_DB_PATH } = parseEnv(process.env);
const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const scraperDb = SCRAPER_DB_PATH ? resolve(repoRoot, SCRAPER_DB_PATH) : resolve(repoRoot, 'scraper/scraper.db');
if (DB_PATH !== ':memory:') mkdirSync(dirname(DB_PATH), { recursive: true });

const db = openDatabase(DB_PATH);
try {
  let scraped = { entries: [] as ReturnType<typeof readScrapedCatalog>['entries'], skipped: {} as Record<string, number> };
  if (existsSync(scraperDb)) {
    scraped = readScrapedCatalog(scraperDb);
    console.log(`scraper.db: ${scraped.entries.length} შეთავაზება, გამოტოვებულია ${JSON.stringify(scraped.skipped)}`);
  } else {
    console.log('scraper.db ვერ მოიძებნა: დაიტვირთა მხოლოდ სატესტო მონაცემები.');
  }
  seedCatalog(db, scraped.entries);
  const counts = db.prepare(`
    SELECT (SELECT count(*) FROM products) AS products,
      (SELECT count(*) FROM offers) AS offers,
      (SELECT count(*) FROM deliveries) AS deliveries
  `).get();
  console.log(JSON.stringify(counts));
} finally {
  db.close();
}
