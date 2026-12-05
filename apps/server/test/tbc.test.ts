import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { seedCatalog } from '../src/catalog/repository.js';
import { parseEnv } from '../src/config.js';
import { openDatabase } from '../src/db/index.js';
import { savedTbcCard } from '../src/orders/cards.js';
import { TbcAdapter } from '../src/payments/TbcAdapter.js';

const options = {
  baseUrl: 'https://bank.example/v1/', publicBaseUrl: 'https://merchant.example',
  apiKey: 'fake-api-key', clientId: 'fake-client', clientSecret: 'fake-secret', maxCharge: 100,
};
const token = { token_type: 'Bearer', access_token: 'fake-bearer', expires_in: 300 };
const approval = {
  payId: 'enrollment-1', recId: 'initial-opaque-card',
  links: [{ rel: 'approval_url', uri: 'https://hosted.example/checkout/1' }],
};
const details = (payId: string, status: string, extra = {}) => ({ payId, status, amount: 0.10, currency: 'GEL', ...extra });
const json = (body: unknown) => Response.json(body);
const headers = (init?: RequestInit) => new Headers(init?.headers);
const body = (init?: RequestInit) => JSON.parse(String(init?.body));

it('uses official form, enrollment, execution, status and cancel formats and caches the token', async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(json(token))
    .mockResolvedValueOnce(json(approval))
    .mockResolvedValueOnce(json({ payId: 'charge-1' }))
    .mockResolvedValueOnce(json(details('charge-1', 'Succeeded')))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const adapter = new TbcAdapter(options, () => 'verified-opaque-card', fetcher);

  await expect(adapter.enroll({ merchantPaymentId: 'merchant-enroll', amount: 10 }))
    .resolves.toMatchObject({ url: approval.links[0].uri, payId: approval.payId });
  await expect(adapter.charge({ merchantPaymentId: 'merchant-charge', amount: 10 })).resolves.toEqual({ payId: 'charge-1' });
  await expect(adapter.getStatus('charge-1')).resolves.toMatchObject({ status: 'paid', amount: 10, currency: 'GEL' });
  await adapter.refund('charge-1', 5);

  const requests = fetcher.mock.calls;
  expect(requests.map(([url, init]) => [url, init?.method])).toEqual([
    ['https://bank.example/v1/tpay/access-token', 'POST'], ['https://bank.example/v1/tpay/payments', 'POST'],
    ['https://bank.example/v1/tpay/payments/execution', 'POST'], ['https://bank.example/v1/tpay/payments/charge-1', 'GET'],
    ['https://bank.example/v1/tpay/payments/charge-1/cancel', 'POST'],
  ]);
  expect(String(requests[0][1]?.body)).toBe('client_id=fake-client&client_secret=fake-secret');
  expect(headers(requests[0][1]).get('content-type')).toBe('application/x-www-form-urlencoded');
  expect(headers(requests[0][1]).get('authorization')).toBeNull();
  for (const [, init] of requests) {
    expect(headers(init).get('apikey')).toBe(options.apiKey);
    expect(init?.redirect).toBe('error');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  }
  for (const [, init] of requests.slice(1)) expect(headers(init).get('authorization')).toBe('Bearer fake-bearer');
  expect(body(requests[1][1])).toEqual({
    amount: { currency: 'GEL', total: 0.1 }, returnurl: 'https://merchant.example/',
    callbackUrl: 'https://merchant.example/api/payments/callback', saveCard: true, merchantPaymentId: 'merchant-enroll',
  });
  expect(body(requests[2][1])).toEqual({
    recId: 'verified-opaque-card', money: { currency: 'GEL', amount: 0.1 },
    initiator: 'merchant', merchantPaymentId: 'merchant-charge', preAuth: false,
  });
  expect(body(requests[4][1])).toEqual({ amount: 0.05 });
});

it('shares an in-flight token request and renews the token shortly before expiry', async () => {
  let now = 0;
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(token));
  const adapter = new TbcAdapter(options, () => null, fetcher, () => now);
  await Promise.all([adapter.authenticate(), adapter.authenticate()]);
  now = 269_999;
  await adapter.authenticate();
  expect(fetcher).toHaveBeenCalledTimes(1);
  now = 270_000;
  await adapter.authenticate();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it.each([
  ['Created', 'pending'], ['Processing', 'pending'], ['PaymentCompletionProcessing', 'pending'],
  ['Succeeded', 'paid'], ['Failed', 'failed'], ['Expired', 'failed'], ['WaitingConfirm', 'needs_action'],
  ['CancelPaymentProcessing', 'refund_pending'], ['PartialReturned', 'partially_refunded'],
  ['Returned', 'refunded'], ['Unexpected', 'unknown'],
])('maps TBC status %s to %s', async (provider, internal) => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(token)).mockResolvedValueOnce(json(details('p', provider)));
  const adapter = new TbcAdapter(options, () => null, fetcher);
  await expect(adapter.getStatus('p')).resolves.toMatchObject({ status: internal, amount: 10 });
});

it('rejects an amount above the cap and an unverified card before making requests', async () => {
  const fetcher = vi.fn<typeof fetch>();
  const adapter = new TbcAdapter(options, () => null, fetcher);
  await expect(adapter.charge({ amount: 101, merchantPaymentId: 'attempt' })).rejects.toMatchObject({ code: 'TBC_CHARGE_LIMIT' });
  await expect(adapter.charge({ amount: 10, merchantPaymentId: 'attempt' })).rejects.toMatchObject({ code: 'CARD_NOT_SAVED' });
  expect(fetcher).not.toHaveBeenCalled();
});

it('configures a 15-second timeout and never retries a timed-out refund or charge', async () => {
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  try {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(token))
      .mockRejectedValue(new DOMException('Mock timeout', 'TimeoutError'));
    const adapter = new TbcAdapter(options, () => 'saved', fetcher);
    await expect(adapter.charge({ amount: 10, merchantPaymentId: 'attempt' })).rejects.toMatchObject({ name: 'TimeoutError' });
    await expect(adapter.refund('payment', 10)).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(timeout.mock.calls).toEqual([[15_000], [15_000], [15_000]]);
  } finally {
    timeout.mockRestore();
  }
});

it('confirms enrollment and charges through T3, then verifies duplicate callbacks and ignores stale states', async () => {
  const db = openDatabase(':memory:');
  try {
    seedCatalog(db);
    const now = new Date('2026-12-05T08:00:00Z');
    let cardStatus = 'Processing';
    let cardAmount = 0.1;
    let orderStatus = 'Processing';
    let orderAmount = 0.2;
    let loseChargeReply = false;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      const endpoint = new URL(String(url)).pathname;
      if (endpoint.endsWith('/access-token')) return json(token);
      if (endpoint === '/v1/tpay/payments') {
        expect(db.prepare('SELECT count(*) FROM card_enrollments WHERE merchant_payment_id = ?').pluck()
          .get(body(init).merchantPaymentId)).toBe(1);
        return json(approval);
      }
      if (endpoint.endsWith('/enrollment-1')) return json(details('enrollment-1', cardStatus, { amount: cardAmount }));
      if (endpoint.endsWith('/execution')) {
        const input = body(init);
        expect(input.recId).toBe(approval.recId);
        expect(db.inTransaction).toBe(false);
        expect(db.prepare('SELECT count(*) FROM payment_attempts WHERE merchant_payment_id = ?').pluck()
          .get(input.merchantPaymentId)).toBe(1);
        if (loseChargeReply) throw new DOMException('Mock timeout', 'TimeoutError');
        return json({ payId: 'charge-1' });
      }
      if (endpoint.endsWith('/charge-1')) return json(details('charge-1', orderStatus, { amount: orderAmount }));
      throw new Error('Unexpected mocked endpoint');
    });
    const adapter = new TbcAdapter(options, () => savedTbcCard(db), fetcher);
    const app = createApp('tbc', { db, demoToken: 'demo', tbc: adapter, now: () => now });
    const post = (path: string, value: object = {}) => request(app).post('/api/' + path).set('x-demo-token', 'demo').send(value);
    const get = (path: string) => request(app).get('/api/' + path).set('x-demo-token', 'demo');
    const callback = (payId: string) => request(app).post('/api/payments/callback').send({ PaymentId: payId });
    const quote = async (sku: string) => (await post('quotes', { offerId: 'store-demo:' + sku, qty: 1, city: 'Tbilisi' })
      .expect(201)).body;
    const authorize = async (quoteId: string, maxTotal = 10_000) => (await post('mandates', {
      sessionId: 'sandbox-session', quoteId, scope: 'exact', maxTotal, stores: ['store-demo'],
      deadline: null, expiresAt: '2026-12-05T08:30:00Z',
    }).expect(201)).body.id;

    const testQuote = await quote('tbc-sandbox-010');
    expect(testQuote.total).toBe(10);
    const purchase = { mandateId: await authorize(testQuote.id), quoteId: testQuote.id };

    await request(app).post('/api/cards/enroll').expect(401);
    await post('cards/enroll').expect(201, { url: approval.links[0].uri, simulated: false });
    await get('cards/status').expect(200, { saved: false, simulated: false });
    expect((await post('purchases', purchase).expect(409)).body.code).toBe('CARD_NOT_SAVED');

    cardStatus = 'Succeeded';
    cardAmount = 0.2;
    await callback('enrollment-1').expect(200);
    expect(savedTbcCard(db)).toBeNull();
    cardAmount = 0.1;
    await callback('enrollment-1').expect(200);
    await callback('enrollment-1').expect(200);
    await get('cards/status').expect(200, { saved: true, simulated: false });

    const expensive = await quote('01');
    const costlyPurchase = { mandateId: await authorize(expensive.id), quoteId: expensive.id };
    expect((await post('purchases', costlyPurchase).expect(422)).body.code).toBe('TBC_CHARGE_LIMIT');
    const blocked = { mandateId: await authorize(testQuote.id, 9), quoteId: testQuote.id };
    expect((await post('purchases', blocked).expect(409)).body.reasons).toContain('OVER_LIMIT');
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/execution'))).toHaveLength(0);

    const order = (await post('purchases', purchase).expect(201)).body;
    expect(order).toMatchObject({ status: 'unknown', amount: 10, simulated: false });
    orderStatus = 'Succeeded';
    await callback('charge-1').expect(200);
    expect((await get('orders/' + order.id).expect(200)).body.status).toBe('unknown');
    orderAmount = 0.1;
    await Promise.all([callback('charge-1').expect(200), callback('charge-1').expect(200)]);
    orderStatus = 'Processing';
    await callback('charge-1').expect(200);
    expect((await get('orders/' + order.id).expect(200)).body.status).toBe('paid');
    expect(db.prepare("SELECT count(*) FROM audit_events WHERE event = 'payment_status' AND json_extract(data, '$.status') = 'paid'")
      .pluck().get()).toBe(1);
    const count = fetcher.mock.calls.length;
    await callback('unknown').expect(200);
    await request(app).post('/api/payments/callback').send({ paymentId: 'charge-1' }).expect(400);
    expect(fetcher).toHaveBeenCalledTimes(count);

    loseChargeReply = true;
    const timeoutPurchase = { mandateId: await authorize(testQuote.id), quoteId: testQuote.id };
    const timeout = (await post('purchases', timeoutPurchase).expect(201)).body;
    expect(timeout).toMatchObject({ status: 'unknown', payId: null });
    await post('purchases', timeoutPurchase).expect(200, timeout);
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/execution'))).toHaveLength(2);
  } finally {
    db.close();
  }
});

it('keeps simulator mode by default and isolates simulated enrollment', async () => {
  const db = openDatabase(':memory:');
  try {
    const app = createApp(parseEnv({}).PAYMENT_MODE, { db, demoToken: 'demo' });
    const status = () => request(app).get('/api/cards/status').set('x-demo-token', 'demo');
    await status().expect(200, { saved: false, simulated: true });
    await request(app).post('/api/cards/enroll').set('x-demo-token', 'demo').expect(201);
    await status().expect(200, { saved: true, simulated: true });
    expect(savedTbcCard(db)).toBeNull();
  } finally {
    db.close();
  }
});
