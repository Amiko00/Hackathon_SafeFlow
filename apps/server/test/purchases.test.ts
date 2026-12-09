import request from 'supertest';
import type { Database } from 'better-sqlite3';
import type { Mandate, Quote } from '@ipove/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import type { CatalogEntry } from '../src/catalog/adapters.js';
import { readCatalog, seedCatalog } from '../src/catalog/repository.js';
import { openDatabase } from '../src/db/index.js';
import { evaluate } from '../src/guard/evaluate.js';
import { SimulatorAdapter } from '../src/payments/SimulatorAdapter.js';
import { createQuote, hashQuote } from '../src/quotes/quotes.js';

const start = new Date('2026-12-05T08:00:00Z');
const offerId = 'store-demo:01';
const token = 'test-demo-token';

describe('T3 purchase API', () => {
  let db: Database;
  let simulator: SimulatorAdapter;
  let app: ReturnType<typeof createApp>;
  let clock: Date;

  beforeEach(() => {
    db = openDatabase(':memory:');
    seedCatalog(db);
    clock = start;
    simulator = new SimulatorAdapter();
    app = createApp('sim', { db, demoToken: token, simulator, now: () => clock });
  });

  afterEach(() => db.close());

  const post = (path: string, body: object = {}) => request(app).post(path).set('x-demo-token', token).send(body);
  const quoteOffer = async (id = offerId) =>
    (await post('/api/quotes', { offerId: id, qty: 1, city: 'თბილისი' }).expect(201)).body as Quote;

  async function authorize(quote: Quote, overrides: object = {}) {
    const response = await post('/api/mandates', {
      sessionId: 'session-1', quoteId: quote.id, scope: 'exact', maxTotal: 30_000,
      stores: ['store-demo'], deadline: null, expiresAt: '2026-12-05T09:00:00Z', ...overrides,
    }).expect(201);
    return response.body as Mandate;
  }

  const buy = (mandate: Mandate, quote: Quote) =>
    post('/api/purchases', { mandateId: mandate.id, quoteId: quote.id });

  function mandateStatus(id: string) {
    return db.prepare('SELECT status FROM mandates WHERE id = ?').pluck().get(id);
  }

  it('requires the demo token on purchase and admin routes and leaves health public', async () => {
    await request(app).get('/api/health').expect(200, { ok: true, paymentMode: 'sim' });
    await request(app).post('/api/purchases').set('x-demo-token', 'wrong').send({}).expect(401);
    await request(app).post('/api/admin/simulator').send({ nextOutcome: 'success' }).expect(401);
    await post('/api/quotes', { offerId, qty: 1, city: 'Tbilisi', amount: 1 }).expect(400);
    await post('/api/purchases', { mandateId: 'm', quoteId: 'q', amount: 1 }).expect(400);
  });

  it('issues immutable, server-priced quotes with a ten-minute expiry', async () => {
    const first = await quoteOffer();
    const second = await quoteOffer();
    expect(first.id).not.toBe(second.id);
    expect(first.hash).toBe(hashQuote(first));
    expect(first.total).toBe(first.unitPrice + first.delivery);
    expect(first.expiresAt).toBe('2026-12-05T08:10:00.000Z');
    expect(first.city).toBe('Tbilisi');
  });

  it('commits one reservation, order and attempt before charging across ten concurrent requests', async () => {
    const charge = simulator.charge.bind(simulator);
    const spy = vi.spyOn(simulator, 'charge').mockImplementation(async (input) => {
      expect(db.inTransaction).toBe(false);
      expect(db.prepare('SELECT count(*) FROM payment_attempts WHERE merchant_payment_id = ?').pluck()
        .get(input.merchantPaymentId)).toBe(1);
      await new Promise(resolve => setTimeout(resolve, 25));
      return charge(input);
    });
    const quote = await quoteOffer();
    const mandate = await authorize(quote);
    const responses = await Promise.all(Array.from({ length: 10 }, () => buy(mandate, quote)));
    expect(responses.filter(response => response.status === 201)).toHaveLength(1);
    expect(responses.filter(response => response.status === 200)).toHaveLength(9);
    const ids = new Set(responses.map(response => response.body.id));
    expect(ids.size).toBe(1);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0].amount).toBe(quote.total);
    expect(db.prepare('SELECT count(*) FROM orders').pluck().get()).toBe(1);
    expect(db.prepare('SELECT count(*) FROM payment_attempts').pluck().get()).toBe(1);
    const order = await request(app).get(`/api/orders/${[...ids][0]}`).set('x-demo-token', token).expect(200);
    expect(order.body).toMatchObject({ status: 'paid', amount: quote.total, simulated: true });
    expect(order.body.quoteId).not.toBe(quote.id);
    expect(db.prepare('SELECT hash FROM quotes WHERE id = ?').pluck().get(quote.id)).toBe(quote.hash);
    expect(mandateStatus(mandate.id)).toBe('used');
  });

  it('requires a fresh approval after an admin price or delivery fee change without an alternative', async () => {
    const spy = vi.spyOn(simulator, 'charge');
    const quote = await quoteOffer();
    const mandate = await authorize(quote);
    await post('/api/admin/offers/store-demo:01-reserve', { stock: 0 }).expect(200);
    await post(`/api/admin/offers/${offerId}`, { price: quote.unitPrice + 100, deliveryFee: 500, city: 'თბილისი' }).expect(200);
    const blocked = await buy(mandate, quote).expect(409);
    expect(blocked.body.reasons).toContain('PRICE_CHANGED');
    expect(spy).not.toHaveBeenCalled();
    expect(mandateStatus(mandate.id)).toBe('active');
    const current = await quoteOffer();
    expect(current.delivery).toBe(500);
    expect(current.unitPrice).toBe(quote.unitPrice + 100);
    await buy(mandate, current).expect(409);
    expect(spy).not.toHaveBeenCalled();
    const fresh = await authorize(current);
    expect((await buy(fresh, current).expect(201)).body.status).toBe('paid');
  });

  it('keeps a timeout unknown and never charges again on purchase or refresh', async () => {
    const spy = vi.spyOn(simulator, 'charge');
    await post('/api/admin/simulator', { nextOutcome: 'timeout_after_charge' }).expect(200);
    const quote = await quoteOffer();
    const mandate = await authorize(quote);
    const first = await buy(mandate, quote).expect(201);
    expect(first.body).toMatchObject({ status: 'unknown', payId: null, simulated: true });
    expect((await buy(mandate, quote).expect(200)).body).toEqual(first.body);
    expect((await post(`/api/orders/${first.body.id}/refresh`).expect(200)).body).toEqual(first.body);
    expect(mandateStatus(mandate.id)).toBe('reserved');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['declined', 'failed', 'closed'], ['pending', 'pending', 'reserved'], ['needs_action', 'needs_action', 'reserved'],
  ])('maps simulator %s to order %s and mandate %s', async (outcome, status, state) => {
    await post('/api/admin/simulator', { nextOutcome: outcome }).expect(200);
    const quote = await quoteOffer();
    const mandate = await authorize(quote);
    const response = await buy(mandate, quote).expect(201);
    expect(response.body.status).toBe(status);
    expect(mandateStatus(mandate.id)).toBe(state);
  });

  it.each(['amount', 'currency'])(
    'keeps a purported paid status with mismatched %s unknown', async field => {
      const quote = await quoteOffer();
      vi.spyOn(simulator, 'getStatus').mockResolvedValue({
        status: 'paid',
        amount: field === 'amount' ? quote.total + 1 : quote.total,
        currency: field === 'currency' ? 'USD' : 'GEL',
      });
      const mandate = await authorize(quote);
      const response = await buy(mandate, quote).expect(201);
      expect(response.body.status).toBe('unknown');
      expect(response.body.payId).toMatch(/^sim-/);
      expect(mandateStatus(mandate.id)).toBe('reserved');
      vi.mocked(simulator.getStatus).mockResolvedValue({ status: 'paid', amount: quote.total, currency: 'GEL' });
      const refreshed = await post(`/api/orders/${response.body.id}/refresh`).expect(200);
      expect(refreshed.body.status).toBe('paid');
      expect(mandateStatus(mandate.id)).toBe('used');
    },
  );

  it('blocks revoked and expired mandates without charging', async () => {
    const spy = vi.spyOn(simulator, 'charge');
    const quote = await quoteOffer();
    const revoked = await authorize(quote);
    await post(`/api/mandates/${revoked.id}/revoke`).expect(200);
    const expired = await authorize(quote, { expiresAt: '2026-12-05T08:01:00Z' });
    clock = new Date('2026-12-05T08:01:00Z');
    expect((await buy(revoked, quote).expect(409)).body.reasons).toContain('MANDATE_NOT_ACTIVE');
    expect((await buy(expired, quote).expect(409)).body.reasons).toContain('MANDATE_EXPIRED');
    expect(spy).not.toHaveBeenCalled();
  });

  it('derives requirements scope from stored session data', async () => {
    db.prepare('INSERT INTO sessions (id, requirements, created_at) VALUES (?, ?, ?)').run(
      'session-1', JSON.stringify({
        category: 'headphones', query: 'Aurex', city: 'Tbilisi', qty: 1, maxTotal: null,
        deadline: null, must: { Brand: 'Aurex', Model: 'Echo', Color: 'black' }, prefer: {},
      }), start.toISOString(),
    );
    const quote = await quoteOffer();
    const mandate = await authorize(quote, { scope: 'requirements' });
    expect(mandate.productRules).toEqual({ category: 'headphones', brand: 'Aurex', model: 'Echo', attrs: { color: 'black' } });
    await post('/api/admin/offers/store-demo:01', { stock: 0 }).expect(200);
    await post('/api/admin/offers/store-demo:01-reserve', { stock: 0 }).expect(200);
    const response = await buy(mandate, quote).expect(201);
    expect(response.body.replacement.offerId).toBe('store-demo:03');
  });

  type GuardCase = [string, (state: { mandate: Mandate; quote: Quote; entry: CatalogEntry }) => void];
  const cases: GuardCase[] = [
    ['MANDATE_NOT_ACTIVE', ({ mandate }) => { mandate.status = 'reserved'; }],
    ['MANDATE_EXPIRED', ({ mandate }) => { mandate.expiresAt = start.toISOString(); }],
    ['QUOTE_EXPIRED', ({ quote }) => { quote.expiresAt = start.toISOString(); quote.hash = hashQuote(quote); }],
    ['QUOTE_HASH_MISMATCH', ({ quote }) => { quote.hash = 'tampered'; }],
    ['STORE_NOT_ALLOWED', ({ mandate }) => { mandate.stores = ['store-b']; }],
    ['CHECKOUT_UNSUPPORTED', ({ entry }) => { entry.offer.canCheckout = false; }],
    ['PRODUCT_MISMATCH', ({ entry }) => { entry.product.model = 'Other'; }],
    ['QTY_MISMATCH', ({ mandate }) => { mandate.qty = 2; }],
    ['OUT_OF_STOCK', ({ entry }) => { entry.offer.stock = 0; }],
    ['STOCK_UNKNOWN', ({ entry }) => { entry.offer.stock = null; }],
    ['PRICE_CHANGED', ({ entry }) => { entry.offer.price += 100; }],
    ['OVER_LIMIT', ({ mandate }) => { mandate.maxTotal = 1; }],
    ['CITY_MISMATCH', ({ mandate }) => { mandate.city = 'Batumi'; }],
    ['DELIVERY_UNVERIFIED', ({ entry }) => { entry.offer.deliveries.find(item => item.city === 'Tbilisi')!.verified = false; }],
    ['TOO_LATE', ({ mandate }) => { mandate.deadline = '2026-12-05'; }],
  ];

  it.each(cases)('detects %s', async (reason, change) => {
    const entry = readCatalog(db).find(row => row.offer.id === offerId)!;
    const quote = createQuote(db, offerId, 1, 'Tbilisi', start);
    const mandate = await authorize(quote);
    expect(evaluate(mandate, quote, entry, start)).toEqual({ allow: true, reasons: [] });
    change({ mandate, quote, entry });
    expect(evaluate(mandate, quote, entry, start)).toEqual({ allow: false, reasons: [reason] });
  });

  it('returns all simultaneous failures', async () => {
    const quote = await quoteOffer();
    const mandate = await authorize(quote);
    const entry = readCatalog(db).find(row => row.offer.id === offerId)!;
    mandate.status = 'revoked';
    mandate.maxTotal = 0;
    entry.offer.stock = null;
    expect(evaluate(mandate, quote, entry, start)).toEqual({
      allow: false, reasons: ['MANDATE_NOT_ACTIVE', 'STOCK_UNKNOWN', 'OVER_LIMIT'],
    });
  });
});
