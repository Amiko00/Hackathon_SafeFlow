import type { Database } from 'better-sqlite3';
import { requestedPurchase } from '@ipove/shared';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createShoppingAgent } from '../src/agent/agent.js';
import { createApp } from '../src/app.js';
import { seedCatalog } from '../src/catalog/repository.js';
import { openDatabase } from '../src/db/index.js';
import { connectInMemoryCatalogClient } from '../src/mcp/client.js';
import { FakeLlmClient } from '../test-support/fake-llm.js';

describe('purchase intent', () => {
  it.each([
    'მინდა ვიყიდო Aurex Echo თბილისში', 'მინდა Aurex Echo-ს ყიდვა', 'მიყიდე ეს პროდუქტი',
  ])('accepts the explicit request %s', message => expect(requestedPurchase(message)).toBe(true));

  it.each([
    'მაჩვენე შავი ყურსასმენები თბილისში', 'არ მინდა ვიყიდო', 'ჯერ ნუ იყიდი, მხოლოდ მაჩვენე',
    'მაჩვენე ტექსტი „მიყიდე ეს“', 'ალბათ მინდა ვიყიდო', 'მინდა ვიყიდო, მაგრამ მხოლოდ ფასები მაჩვენე',
  ])('keeps a search-only request read-only %s', message => expect(requestedPurchase(message)).toBe(false));

  it('preserves intent only for a direct response to the pending city clarification', () => {
    expect(requestedPurchase('ბათუმში', true)).toBe(true);
    expect(requestedPurchase('მაჩვენე რა არის ბათუმში', true)).toBe(false);
    expect(requestedPurchase('შეუკვეთე ეს პროდუქტი')).toBe(true);
    expect(requestedPurchase('ნუ შეუკვეთავ ამ პროდუქტს')).toBe(false);
  });
});

describe('chat checkout', () => {
  let db: Database;
  let app: ReturnType<typeof createApp>;
  const sessionId = 'browser-session';
  const search = 'მაჩვენე შავი ყურსასმენები თბილისში';
  const buy = 'მინდა ვიყიდო შავი ყურსასმენები თბილისში';
  beforeEach(() => {
    db = openDatabase(':memory:');
    seedCatalog(db);
    const model = new FakeLlmClient(({ json }) => json
      ? '{"category":"headphones","query":"Aurex Echo","city":"Tbilisi","maxTotal":15000,"must":{"color":"black"}}'
      : 'შეთავაზება აკმაყოფილებს პირობებს.');
    const now = () => new Date('2026-12-08T20:00:00Z');
    app = createApp('sim', { db, now, demoToken: 'browser-test',
      agent: createShoppingAgent(db, model, () => connectInMemoryCatalogClient(db, now), now) });
  });
  afterEach(() => db.close());

  const post = (path: string, body: object) => request(app).post('/api' + path).set('x-demo-token', 'browser-test').send(body);
  const chat = (message: string) => post('/chat', { sessionId, message });
  const quote = (revision: number) => post('/quotes', { sessionId, revision, offerId: 'store-demo:01', qty: 1, city: 'Tbilisi' });
  const approve = (quoteId: string) => post('/mandates', { sessionId, quoteId });
  const count = (table: 'mandates' | 'orders' | 'payment_attempts') =>
    db.prepare(`SELECT count(*) FROM ${table}`).pluck().get();

  it('cannot approve a search-only quote through either mandate payload shape', async () => {
    const { body } = await chat(search).expect(200);
    expect(body.purchaseRequested).toBe(false);
    const preview = (await quote(body.revision).expect(201)).body;
    expect(preview.terms).toBeNull();
    await approve(preview.quote.id).expect(409);
    await post('/mandates', {
      sessionId, quoteId: preview.quote.id, scope: 'exact',
      maxTotal: 15000, stores: ['store-demo'], deadline: null, expiresAt: preview.quote.expiresAt,
    }).expect(409);
    const direct = (await post('/quotes', { offerId: 'store-demo:01', qty: 1, city: 'Tbilisi' }).expect(201)).body;
    const manual = (await post('/mandates', {
      sessionId: 'legacy', quoteId: direct.id, scope: 'exact',
      maxTotal: 15000, stores: ['store-demo'], deadline: null, expiresAt: direct.expiresAt,
    }).expect(201)).body;
    await post('/purchases', { mandateId: manual.id, quoteId: preview.quote.id }).expect(409);
    expect(count('mandates')).toBe(1);
    expect(count('payment_attempts')).toBe(0);
  });

  it('binds approval to the reviewed quote and creates one approval and charge', async () => {
    const { body } = await chat(buy).expect(200);
    expect(body.purchaseRequested).toBe(true);
    const preview = (await quote(body.revision).expect(201)).body;
    const other = (await quote(body.revision).expect(201)).body;
    expect(preview.terms.maxTotal).toBe(preview.quote.total);
    expect(count('mandates')).toBe(0);
    expect(count('orders')).toBe(0);
    const { body: mandate } = await approve(preview.quote.id).expect(201);
    expect((await approve(preview.quote.id).expect(201)).body).toEqual(mandate);
    await approve(other.quote.id).expect(409);
    await post('/purchases', { mandateId: mandate.id, quoteId: other.quote.id }).expect(409);
    expect(count('payment_attempts')).toBe(0);

    const order = await post('/purchases', { mandateId: mandate.id, quoteId: preview.quote.id }).expect(201);
    expect(order.body).toMatchObject({ status: 'paid', amount: preview.quote.total, simulated: true });
    expect(count('mandates')).toBe(1);
    expect(count('payment_attempts')).toBe(1);
  });

  it('rejects an unapproved quote after the user sends a new search-only request', async () => {
    const initial = (await chat(buy).expect(200)).body;
    const preview = (await quote(initial.revision).expect(201)).body;
    const next = (await chat(search).expect(200)).body;
    expect(next.purchaseRequested).toBe(false);
    await quote(initial.revision).expect(409);
    await approve(preview.quote.id).expect(409);
    expect(count('mandates')).toBe(0);
  });
});
