import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { mandateSchema, orderSchema, purchaseBlockedSchema, quotePreviewSchema } from '@ipove/shared';
import dotenv from 'dotenv';
import { z } from 'zod';
import { createShoppingAgent } from '../apps/server/src/agent/agent.js';
import { createApp } from '../apps/server/src/app.js';
import { seedCatalog } from '../apps/server/src/catalog/repository.js';
import { openDatabase } from '../apps/server/src/db/index.js';
import { connectInMemoryCatalogClient } from '../apps/server/src/mcp/client.js';
import { SimulatorAdapter } from '../apps/server/src/payments/SimulatorAdapter.js';
import { FakeLlmClient } from '../apps/server/test-support/fake-llm.js';

const chatResult = z.object({
  kind: z.literal('results'), purchaseRequested: z.boolean(), revision: z.int().positive(),
  best: z.object({ offer: z.object({ id: z.string() }), delivery: z.object({ city: z.string() }) }),
});

class CountingSimulator extends SimulatorAdapter {
  charges = 0;
  override async charge(input: Parameters<SimulatorAdapter['charge']>[0]) {
    this.charges += 1;
    return super.charge(input);
  }
}

async function run() {
  const serve = process.argv.includes('--serve');
  if (serve) dotenv.config({ path: fileURLToPath(new URL('../.env', import.meta.url)), quiet: true });
  const token = serve ? process.env.DEMO_TOKEN?.trim() : randomUUID();
  if (!token) throw new Error('დემო ტოკენი არ არის მითითებული .env ფაილში.');
  const db = openDatabase(':memory:');
  seedCatalog(db);
  const llm = new FakeLlmClient(({ json, input }) => {
    if (!json) return 'ეს შეთავაზება შენს სავალდებულო პირობებს აკმაყოფილებს.';
    const { message } = z.object({ message: z.string() }).parse(input);
    const city = /თბილის|tbilisi/iu.test(message) ? 'Tbilisi' : /ბათუმ|batumi/iu.test(message) ? 'Batumi'
      : /ქუთაის|kutaisi/iu.test(message) ? 'Kutaisi' : undefined;
    const category = /ბლენდერ|lumo/iu.test(message) ? 'kitchen' : /კრემ|კოსმეტიკ|kvira/iu.test(message) ? 'cosmetics'
      : /ყურსასმენ|aurex/iu.test(message) ? 'headphones' : undefined;
    const budget = message.match(/(\d+(?:[.,]\d{1,2})?)\s*(?:₾|ლარ)/u)?.[1];
    return JSON.stringify({
      category, city, query: /Aurex Echo/iu.test(message) ? 'Aurex Echo' : category ? '' : undefined,
      maxTotal: budget ? Math.round(Number(budget.replace(',', '.')) * 100) : undefined,
      must: /შავ(?:ი|ი\p{L}*)/u.test(message) ? { color: 'black' } : undefined,
      deadline: /ხვალ/u.test(message) ? { daysFromToday: 1 } : undefined,
    });
  });
  const agent = createShoppingAgent(db, llm, () => connectInMemoryCatalogClient(db));
  const simulator = new CountingSimulator();
  const server = createApp('sim', { db, agent, simulator, demoToken: token })
    .listen(serve ? Number(process.env.PORT ?? 3001) : 0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  if (serve) {
    console.log(`სატესტო API მუშაობს სიმულაციის რეჟიმში · ${base}`);
    server.once('close', () => db.close());
    return;
  }

  async function call(path: string, expected: number | number[], body?: object) {
    const response = await fetch(base + '/api' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', 'x-demo-token': token! },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (Array.isArray(expected)) assert.ok(expected.includes(response.status), path);
    else assert.equal(response.status, expected, path);
    return path === '/payments/callback' ? response.text() : response.json();
  }

  function count(table: 'orders' | 'mandates' | 'payment_attempts') {
    return db.prepare(`SELECT count(*) FROM ${table}`).pluck().get();
  }

  async function preview(sessionId: string, message: string, buying: boolean) {
    const result = chatResult.parse(await call('/chat', 200, { sessionId, message }));
    assert.equal(result.purchaseRequested, buying);
    return quotePreviewSchema.parse(await call('/quotes', 201, {
      sessionId, revision: result.revision, offerId: result.best.offer.id, qty: 1, city: result.best.delivery.city,
    }));
  }

  const buyMessage = 'მინდა ვიყიდო შავი Aurex Echo თბილისში 150 ₾-მდე.';
  async function approve(sessionId: string) {
    const review = await preview(sessionId, buyMessage, true);
    const mandate = mandateSchema.parse(await call('/mandates', 201, { sessionId, quoteId: review.quote.id }));
    return { review, payload: { mandateId: mandate.id, quoteId: review.quote.id } };
  }

  const updateOffer = (id: string, change: object) => call('/admin/offers/' + id, 200, change);
  const mandateStatus = (id: string) => db.prepare('SELECT status FROM mandates WHERE id = ?').pluck().get(id);

  try {
    assert.deepEqual(await call('/health', 200), { ok: true, paymentMode: 'sim' });
    const search = await preview('smoke-search', 'მაჩვენე შავი ყურსასმენები თბილისში 150 ₾-მდე.', false);
    assert.equal(search.terms, null);
    await call('/mandates', 409, { sessionId: 'smoke-search', quoteId: search.quote.id });
    assert.equal(count('mandates'), 0);
    assert.equal(count('payment_attempts'), 0);

    const buy = await preview('smoke-buy', buyMessage, true);
    assert.equal(buy.terms?.maxTotal, buy.quote.total);
    assert.equal(count('mandates'), 0);
    assert.equal(count('orders'), 0);
    const mandate = mandateSchema.parse(await call('/mandates', 201, { sessionId: 'smoke-buy', quoteId: buy.quote.id }));
    const order = orderSchema.parse(await call('/purchases', 201, { mandateId: mandate.id, quoteId: buy.quote.id }));
    assert.equal(order.simulated, true);
    assert.equal(order.amount, buy.quote.total);
    const status = orderSchema.parse(await call(`/orders/${order.id}/refresh`, 200, {}));
    assert.equal(status.status, 'paid');
    assert.equal(count('mandates'), 1);
    assert.equal(count('orders'), 1);
    assert.equal(count('payment_attempts'), 1);
    assert.equal(simulator.charges, 1);

    const fallback = await approve('smoke-alternative');
    const primary = 'store-demo:01';
    const reserve = 'store-demo:01-reserve';
    assert.equal(fallback.review.quote.offerId, primary);
    const originalPrice = fallback.review.quote.unitPrice;
    await updateOffer(primary, { price: originalPrice + 1000 });
    const [alternative, duplicate] = await Promise.all([
      call('/purchases', [200, 201], fallback.payload).then(orderSchema.parse),
      call('/purchases', [200, 201], fallback.payload).then(orderSchema.parse),
    ]);
    assert.equal(alternative.id, duplicate.id);
    assert.equal(alternative.replacement?.offerId, reserve);
    assert.equal(alternative.status, 'paid');
    assert.equal(simulator.charges, 2);
    assert.ok(alternative.payId);
    await Promise.all([
      call('/payments/callback', 200, { PaymentId: alternative.payId }),
      call('/payments/callback', 200, { PaymentId: alternative.payId }),
    ]);
    assert.equal(orderSchema.parse(await call(`/orders/${alternative.id}`, 200)).status, 'paid');
    assert.equal(simulator.charges, 2);

    await updateOffer(primary, { price: originalPrice });
    const blocked = await approve('smoke-blocked');
    await updateOffer(reserve, { stock: 0 });
    await updateOffer(primary, { price: originalPrice + 1000 });
    const raised = purchaseBlockedSchema.parse(await call('/purchases', 409, blocked.payload));
    assert.ok(raised.reasons.includes('PRICE_CHANGED'));
    assert.ok((raised.currentTotal ?? 0) > raised.approvedTotal);
    await updateOffer(primary, { price: originalPrice, stock: 0 });
    assert.ok(purchaseBlockedSchema.parse(await call('/purchases', 409, blocked.payload)).reasons.includes('OUT_OF_STOCK'));
    assert.equal(mandateStatus(blocked.payload.mandateId), 'active');
    assert.equal(simulator.charges, 2);
    assert.equal(count('payment_attempts'), 2);

    await updateOffer(primary, { stock: 5 });
    await updateOffer(reserve, { stock: 3 });
    const lost = await approve('smoke-lost-response');
    await call('/admin/simulator', 200, { nextOutcome: 'timeout_after_charge' });
    const unknown = orderSchema.parse(await call('/purchases', 201, lost.payload));
    assert.equal(unknown.status, 'unknown');
    await updateOffer(primary, { price: originalPrice + 1000 });
    assert.deepEqual(orderSchema.parse(await call('/purchases', 200, lost.payload)), unknown);
    assert.equal(orderSchema.parse(await call(`/orders/${unknown.id}/refresh`, 200, {})).status, 'unknown');
    assert.equal(mandateStatus(lost.payload.mandateId), 'reserved');
    assert.equal(simulator.charges, 3);
    assert.equal(count('orders'), 3);
    assert.equal(count('payment_attempts'), 3);
    console.log('სიმულაციაში შემოწმდა ძიება, შეძენა, ალტერნატივა, ფასისა და მარაგის ცვლილება, დაკარგული პასუხი და განმეორებითი მოთხოვნები.');
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    db.close();
  }
}

run().catch(error => {
  console.error(error instanceof Error ? error.message : 'სატესტო სცენარი ვერ დასრულდა.');
  process.exitCode = 1;
});
