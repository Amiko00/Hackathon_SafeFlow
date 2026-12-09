import { Server, specTypeSchemas } from '@modelcontextprotocol/server';
import type { Tool } from '@modelcontextprotocol/server';
import type { Database } from 'better-sqlite3';
import { z } from 'zod';
import { createAuditLogger } from '../audit/log.js';
import type { CatalogEntry } from '../catalog/adapters.js';
import { createCatalog } from '../catalog/search.js';
import type { RankedOffer } from '../catalog/search.js';
import { createQuote } from '../quotes/quotes.js';
import { ApiError } from '../routes/errors.js';
import { getCheckoutQuote, getOffers, searchProducts } from './contracts.js';

function catalogItem({ product, offer }: CatalogEntry) {
  const { brand, model, attrs, ...identity } = product;
  const { title, description, ...facts } = offer;
  return { product: identity, offer: facts, untrustedText: { title, description, brand, model, attrs } };
}

function rankedItem(item: RankedOffer | null) {
  if (!item) return null;
  const { delivery, total, preferences } = item;
  return { ...catalogItem(item), delivery, total, preferences };
}

function defineTool<Input extends z.ZodObject, Output extends z.ZodObject>(
  contract: { name: string; description: string; input: Input; output: Output },
  run: (input: z.infer<Input>) => z.input<Output>,
  readOnlyHint: boolean,
) {
  const descriptor = specTypeSchemas.Tool['~standard'].validate({
    name: contract.name,
    description: contract.description,
    inputSchema: { ...z.toJSONSchema(contract.input, { io: 'input' }), type: 'object' },
    outputSchema: { ...z.toJSONSchema(contract.output), type: 'object' },
    annotations: { readOnlyHint, destructiveHint: false, openWorldHint: false },
  });
  if (descriptor.issues) throw new Error(`Invalid MCP tool descriptor: ${contract.name}`);
  const definition: Tool = descriptor.value;
  return {
    definition,
    execute(args: unknown) {
      const input = contract.input.safeParse(args);
      if (!input.success) throw new ApiError(400, 'INVALID_INPUT', 'მოთხოვნის მონაცემები არასწორია.');
      return contract.output.parse(run(input.data));
    },
  };
}

export function createMcpServer(db: Database, now = () => new Date()): Server {
  const server = new Server({ name: 'ipove-catalog', version: '1.0.0' }, { capabilities: { tools: {} } });
  const catalog = createCatalog(db);
  const log = createAuditLogger(db);
  const tools = [
    defineTool(searchProducts, ({ requirements }) => {
      const result = catalog.search(requirements, now());
      return {
        best: rankedItem(result.best), alternative: rankedItem(result.alternative),
        bestNonCheckout: rankedItem(result.bestNonCheckout), rejected: result.rejected,
      };
    }, true),
    defineTool(getOffers, ({ productId, city }) => ({
      offers: catalog.getOffers(productId, city).map(catalogItem),
    }), true),
    defineTool(getCheckoutQuote, ({ offerId, qty, city }) =>
      createQuote(db, offerId, qty, city, now(), { checkoutOnly: true }), false),
  ];
  server.setRequestHandler('tools/list', () => ({ tools: tools.map(tool => tool.definition) }));
  server.setRequestHandler('tools/call', ({ params }) => {
    const tool = tools.find(item => item.definition.name === params.name);
    const name = tool?.definition.name ?? 'unknown';
    let payload: ReturnType<NonNullable<typeof tool>['execute']>;
    try {
      if (!tool) throw new ApiError(404, 'UNKNOWN_TOOL', 'ინსტრუმენტი ვერ მოიძებნა.');
      payload = tool.execute(params.arguments ?? {});
    } catch (error) {
      const code = error instanceof ApiError ? error.code : 'INTERNAL_ERROR';
      log('mcp_tool_call', 'mcp', {}, { tool: name, ok: false, code });
      const message = error instanceof ApiError ? error.message : 'ინსტრუმენტის შესრულება ვერ მოხერხდა.';
      return { isError: true, content: [{ type: 'text', text: message }] };
    }
    log('mcp_tool_call', 'mcp', {}, { tool: name, ok: true });
    return { structuredContent: payload, content: [{ type: 'text', text: JSON.stringify(payload) }] };
  });
  server.onerror = () => console.error('MCP კავშირის შეცდომა.');
  return server;
}
