import type { Database } from 'better-sqlite3';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createShoppingAgent } from '../src/agent/agent.js';
import { createApp } from '../src/app.js';
import { seedCatalog } from '../src/catalog/repository.js';
import { openDatabase } from '../src/db/index.js';
import { connectInMemoryCatalogClient } from '../src/mcp/client.js';
import { SimulatorAdapter } from '../src/payments/SimulatorAdapter.js';
import { readQuote } from '../src/quotes/quotes.js';
import { FakeLlmClient } from '../test-support/fake-llm.js';

const primary = 'store-demo:01';
const reserve = 'store-demo:01-reserve';

describe('T9 guarded purchase recovery', () => {
  let db: Database;
  let simulator: SimulatorAdapter;
  let app: ReturnType<typeof createApp>;
  beforeEach(() => {
    db = openDatabase(':memory:');
    seedCatalog(db);
    const model = new FakeLlmClient(({ json }) => json
      ? '{"category":"headphones","query":"Aurex Echo","city":"Tbilisi","maxTotal":15000,"must":{"color":"black","memory":"16 GB"}}'
      : 'შეთავაზება აკმაყოფილებს პირობებს.');
    const now = () => new Date('2026-12-08T20:00:00Z');
    simulator = new SimulatorAdapter();
    app = createApp('sim', {
      db, now, simulator, demoToken: 'test-token',
      agent: createShoppingAgent(db, model, () => connectInMemoryCatalogClient(db, now), now),
    });
  });

  afterEach(() => db.close());

  const post = (path: string, body: object = {}) => request(app).post('/api' + path).set('x-demo-token', 'test-token').send(body);
  const callback = (id: string) => request(app).post('/api/payments/callback').send({ PaymentId: id });
  const get = (path: string) => request(app).get('/api' + path).set('x-demo-token', 'test-token');
  const change = (offerId: string, update: object) => post('/admin/offers/' + offerId, update).expect(200);
  const state = (id: string) => db.prepare('SELECT status FROM mandates WHERE id = ?').pluck().get(id);
  const attempts = () => db.prepare('SELECT count(*) FROM payment_attempts').pluck().get();

  async function approve(sessionId = 'use-case') {
    const { body: chat } = await post('/chat', { sessionId, message: 'მინდა ვიყიდო შავი Aurex Echo თბილისში' }).expect(200);
    const { body: preview } = await post('/quotes', {
      sessionId, offerId: primary, revision: chat.revision, city: 'Tbilisi', qty: 1,
    }).expect(201);
    const { body: mandate } = await post('/mandates', { sessionId, quoteId: preview.quote.id }).expect(201);
    return { mandateId: mandate.id as string, quoteId: preview.quote.id as string };
  }

  it('chooses the best allowed fresh alternative when the approved price increases and concurrent requests charge once', async () => {
    const buy = await approve();
    const approved = readQuote(db, buy.quoteId);
    // A rival checkout offer would be cheaper but belongs to an unapproved store.
    db.prepare("UPDATE offers SET can_checkout = 1, price = 1 WHERE id = 'store-b:01'").run();
    await change(primary, { price: approved.unitPrice + 1000 });
    const charge = vi.spyOn(simulator, 'charge');

    const responses = await Promise.all([post('/purchases', buy), post('/purchases', buy)]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 201]);
    const [order, repeated] = responses.map(response => response.body);
    expect(repeated.id).toBe(order.id);
    const selected = readQuote(db, order.quoteId);
    expect(selected).toMatchObject({ offerId: reserve, total: approved.total, qty: approved.qty, city: approved.city });
    expect(order.replacement).toMatchObject({
      originalOfferId: primary, offerId: reserve, reasons: expect.arrayContaining(['PRICE_CHANGED', 'OVER_LIMIT']),
    });
    expect(order.quoteId).not.toBe(approved.id);
    expect(readQuote(db, approved.id)).toEqual(approved);
    expect(charge).toHaveBeenCalledTimes(1);
    expect(charge.mock.calls[0][0].amount).toBe(selected.total);
    expect(attempts()).toBe(1);
    expect(state(buy.mandateId)).toBe('used');
    const audit = db.prepare("SELECT data FROM audit_events WHERE event = 'purchase_alternative_selected'").pluck().get() as string;
    expect(JSON.parse(audit)).toMatchObject({ originalOfferId: primary, offerId: reserve, criterion: 'total_then_delivery_eta' });
    expect((await get('/orders/' + order.id).expect(200)).body.replacement).toEqual(order.replacement);
  });

  it.each([
    { update: { price: 30_000 }, reason: 'PRICE_CHANGED', total: 30_300 },
    { update: { stock: 0 }, reason: 'OUT_OF_STOCK', total: 6900 },
  ])('keeps the mandate active when no alternative qualifies ($reason)', async ({ update, reason, total }) => {
    const buy = await approve();
    await change(reserve, { stock: 0 });
    await change(primary, update);
    const charge = vi.spyOn(simulator, 'charge');
    const { body } = await post('/purchases', buy).expect(409);
    expect(body).toMatchObject({
      blocked: true, requiresApproval: true, approvedTotal: 6900, currentTotal: total,
      reasons: expect.arrayContaining([reason]),
    });
    expect(state(buy.mandateId)).toBe('active');
    expect(charge).not.toHaveBeenCalled();
    expect(attempts()).toBe(0);
    expect(db.prepare('SELECT count(*) FROM orders').pluck().get()).toBe(0);
  });

  it('uses available equivalent stock when the approved offer sells out', async () => {
    const buy = await approve();
    await change(primary, { stock: 0 });
    const charge = vi.spyOn(simulator, 'charge');
    const { body } = await post('/purchases', buy).expect(201);
    expect(body.replacement).toMatchObject({ offerId: reserve, reasons: ['OUT_OF_STOCK'] });
    expect(body.status).toBe('paid');
    expect(charge).toHaveBeenCalledOnce();
  });

  it('cannot fall back after the provider response is lost', async () => {
    const buy = await approve();
    const charge = vi.spyOn(simulator, 'charge');
    simulator.setNextOutcome('timeout_after_charge');
    const { body } = await post('/purchases', buy).expect(201);
    expect(body).toMatchObject({ status: 'unknown', payId: null });
    await change(primary, { price: 10_000 });
    await post('/purchases', buy).expect(200, body);
    await post(`/orders/${body.id}/refresh`).expect(200, body);
    expect(state(buy.mandateId)).toBe('reserved');
    expect(charge).toHaveBeenCalledOnce();
    expect(attempts()).toBe(1);
  });

  it('verifies duplicate callbacks without charging again or recording a second paid transition', async () => {
    const buy = await approve();
    simulator.setNextOutcome('pending');
    const charge = vi.spyOn(simulator, 'charge');
    const { body } = await post('/purchases', buy).expect(201);
    expect(body.status).toBe('pending');
    const verify = vi.spyOn(simulator, 'getStatus').mockResolvedValue({ status: 'paid', currency: 'GEL', amount: body.amount });
    await Promise.all([callback(body.payId).expect(200), callback(body.payId).expect(200)]);
    expect((await get('/orders/' + body.id).expect(200)).body.status).toBe('paid');
    expect(state(buy.mandateId)).toBe('used');
    expect(verify).toHaveBeenCalledTimes(2);
    expect(charge).toHaveBeenCalledOnce();
    expect(attempts()).toBe(1);
    expect(db.prepare("SELECT count(*) FROM audit_events WHERE event = 'payment_status' AND json_extract(data, '$.status') = 'paid'")
      .pluck().get()).toBe(1);
  });
});
