import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { z } from 'zod';
import { getCheckoutQuote, getOffers, searchProducts } from './contracts.js';

export async function connectCatalogClient({ dbPath }: { dbPath?: string } = {}) {
  const source = import.meta.url.endsWith('.ts');
  const entry = fileURLToPath(new URL(source ? './stdio.ts' : './stdio.js', import.meta.url));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: source ? ['--import', import.meta.resolve('tsx'), entry] : [entry],
    cwd: fileURLToPath(new URL('../../', import.meta.url)),
    env: dbPath ? { DB_PATH: dbPath === ':memory:' ? dbPath : resolve(dbPath) }
      : process.env.DB_PATH ? { DB_PATH: process.env.DB_PATH } : undefined,
  });
  const client = new Client({ name: 'ipove-catalog-client', version: '1.0.0' });
  try {
    await client.connect(transport);
  } catch (error) {
    await client.close();
    throw error;
  }

  async function call<Output extends z.ZodObject>(
    tool: { name: string; output: Output }, args: Record<string, unknown>,
  ): Promise<z.infer<Output>> {
    const result = await client.callTool({ name: tool.name, arguments: args });
    if (result.isError) {
      const message = result.content.find(item => item.type === 'text')?.text;
      throw new Error(message ?? 'MCP ინსტრუმენტის შეცდომა.');
    }
    return tool.output.parse(result.structuredContent);
  }

  return {
    listTools: () => client.listTools(),
    searchProducts: (requirements: z.input<typeof searchProducts.input>['requirements']) =>
      call(searchProducts, { requirements }),
    getOffers: (productId: string, city: string) => call(getOffers, { productId, city }),
    getCheckoutQuote: (offerId: string, qty: number, city: string) => call(getCheckoutQuote, { offerId, qty, city }),
    close: () => client.close(),
  };
}
