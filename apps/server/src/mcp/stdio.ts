import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import dotenv from 'dotenv';
import { openDatabase } from '../db/index.js';
import { createMcpServer } from './server.js';

async function start(): Promise<void> {
  const fileEnv = dotenv.config({
    path: fileURLToPath(new URL('../../../../.env', import.meta.url)), processEnv: {}, quiet: true,
  }).parsed;
  const configured = process.env.DB_PATH?.trim() || fileEnv?.DB_PATH?.trim() || './data/ipove.db';
  const directory = fileURLToPath(new URL('../../', import.meta.url));
  const dbPath = configured === ':memory:' ? configured : resolve(directory, configured);
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = openDatabase(dbPath);
  try {
    const server = createMcpServer(db);
    server.onclose = () => db.close();
    await server.connect(new StdioServerTransport());
  } catch {
    if (db.open) db.close();
    throw new Error('MCP startup failed');
  }
}

start().catch(() => {
  console.error('MCP სერვერის გაშვება ვერ მოხერხდა.');
  process.exitCode = 1;
});
