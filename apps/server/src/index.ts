import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import dotenv from 'dotenv';
import { createApp } from './app.js';
import { parseEnv, tbcOptions } from './config.js';
import { openDatabase } from './db/index.js';
import { savedTbcCard } from './orders/cards.js';
import { TbcAdapter } from './payments/TbcAdapter.js';

dotenv.config({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });
const env = parseEnv(process.env);
if (env.DB_PATH !== ':memory:') mkdirSync(dirname(env.DB_PATH), { recursive: true });
const db = openDatabase(env.DB_PATH);
const tbc = env.PAYMENT_MODE === 'tbc' ? new TbcAdapter(tbcOptions(env), () => savedTbcCard(db)) : undefined;
createApp(env.PAYMENT_MODE, { db, demoToken: env.DEMO_TOKEN, tbc }).listen(env.PORT, '127.0.0.1', () => {
  console.log(`API listening on http://127.0.0.1:${env.PORT}`);
});
