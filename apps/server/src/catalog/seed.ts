import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { parseEnv } from '../config.js';
import { openDatabase } from '../db/index.js';
import { seedCatalog } from './repository.js';

dotenv.config({ path: fileURLToPath(new URL('../../../../.env', import.meta.url)), quiet: true });
const { DB_PATH } = parseEnv(process.env);
if (DB_PATH !== ':memory:') mkdirSync(dirname(DB_PATH), { recursive: true });

const db = openDatabase(DB_PATH);
try {
  seedCatalog(db);
  const counts = db.prepare(`
    SELECT (SELECT count(*) FROM products) AS products,
      (SELECT count(*) FROM offers) AS offers,
      (SELECT count(*) FROM deliveries) AS deliveries
  `).get();
  console.log(JSON.stringify(counts));
} finally {
  db.close();
}
