import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import dotenv from 'dotenv';
import { createApp } from './app.js';
import { parseEnv } from './config.js';
import { openDatabase } from './db/index.js';

dotenv.config({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });
const env = parseEnv(process.env);
if (env.DB_PATH !== ':memory:') mkdirSync(dirname(env.DB_PATH), { recursive: true });
const db = openDatabase(env.DB_PATH);
createApp(env.PAYMENT_MODE, { db, demoToken: env.DEMO_TOKEN }).listen(env.PORT, '127.0.0.1', () => {
  console.log(`API listening on http://127.0.0.1:${env.PORT}`);
});
