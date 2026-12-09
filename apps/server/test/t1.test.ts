import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAuditLogger } from '../src/audit/log.js';
import { openDatabase } from '../src/db/index.js';
import { migrate } from '../src/db/migrations.js';
import { moneySchema, requirementsSchema } from '../../../packages/shared/src/index.js';

describe('SQLite migrations and audit log', () => {
  let db: ReturnType<typeof openDatabase>;

  beforeEach(() => {
    db = openDatabase(':memory:');
  });

  afterEach(() => db.close());

  it('creates all tables, enables foreign keys, and can run again', () => {
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    migrate(db);
    expect(db.pragma('user_version', { simple: true })).toBe(4);
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").pluck().all())
      .toEqual([
        'audit_events', 'card_enrollments', 'deliveries', 'mandates', 'offers', 'orders', 'payment_attempts',
        'products', 'quotes', 'refunds', 'saved_cards', 'sessions',
      ]);
    expect(() => db.exec("INSERT INTO deliveries VALUES ('missing', 'Tbilisi', 0, NULL, 0)"))
      .toThrow('FOREIGN KEY constraint failed');
  });

  function insertOrder() {
    db.exec(`
      INSERT INTO products (id, category, brand, model, attrs)
        VALUES ('p', 'headphones', 'Aurex', 'One', '{}');
      INSERT INTO offers (
        id, product_id, store_id, sku, title, description, price, url, source, fetched_at, can_checkout
      ) VALUES ('o', 'p', 'demo', 'sku', 'One', '', 100, 'https://example.test', 'test', '2026-12-05', 1);
      INSERT INTO quotes (
        id, offer_id, product_id, store_id, sku, qty, unit_price, delivery, total, currency, city, expires_at, hash
      ) VALUES ('q', 'o', 'p', 'demo', 'sku', 1, 100, 0, 100, 'GEL', 'Tbilisi', '2026-12-06', 'hash');
      INSERT INTO mandates (
        id, quote_id, user_id, product_rules, stores, qty, max_total, currency, city, expires_at, status
      ) VALUES ('m', 'q', 'demo', '{}', '["demo"]', 1, 100, 'GEL', 'Tbilisi', '2026-12-06', 'used');
      INSERT INTO orders (id, mandate_id, quote_id, status, amount, simulated, created_at)
        VALUES ('order-1', 'm', 'q', 'paid', 100, 1, '2026-12-05');
    `);
  }

  it('allows only one order per mandate', () => {
    insertOrder();
    expect(() => db.exec(`
      INSERT INTO orders (id, mandate_id, quote_id, status, amount, simulated, created_at)
        VALUES ('order-2', 'm', 'q', 'created', 100, 1, '2026-12-05');
    `)).toThrow('UNIQUE constraint failed: orders.mandate_id');
  });

  it('allows only one refund per request ID', () => {
    insertOrder();
    const refund = db.prepare(`
      INSERT INTO refunds (id, order_id, request_id, amount, status, created_at)
        VALUES (?, 'order-1', ?, 10, 'pending', '2026-12-05')
    `);
    refund.run('refund-1', 'request-1');
    refund.run('refund-2', 'request-2');
    expect(() => refund.run('refund-3', 'request-1'))
      .toThrow('UNIQUE constraint failed: refunds.request_id');
  });

  it('redacts secrets, card data, and recId in stored refs and nested data', () => {
    const log = createAuditLogger(db);
    log('status_read', 'demo', { orderId: 'order-1', rec_id: 'private-rec-ref' }, {
      simulated: true,
      headers: { Authorization: 'private-auth', 'x-demo-token': 'private-token' },
      result: [{ recId: 'private-rec', TBC_CLIENT_SECRET: 'private-client', OPENAI_API_KEY: 'private-key' }],
      cardNumber: 'private-card',
    });

    const row = db.prepare('SELECT event, actor, refs, data FROM audit_events').get() as {
      event: string; actor: string; refs: string; data: string;
    };
    expect(row).toMatchObject({ event: 'status_read', actor: 'demo' });
    expect(JSON.parse(row.refs)).toEqual({ orderId: 'order-1', rec_id: '[REDACTED]' });
    expect(JSON.parse(row.data)).toEqual({
      simulated: true,
      headers: { Authorization: '[REDACTED]', 'x-demo-token': '[REDACTED]' },
      result: [{ recId: '[REDACTED]', TBC_CLIENT_SECRET: '[REDACTED]', OPENAI_API_KEY: '[REDACTED]' }],
      cardNumber: '[REDACTED]',
    });
  });
});

it('keeps unknown requirements nullable and rejects fractional tetri', () => {
  const requirements = {
    category: null, query: 'headphones', qty: 1, maxTotal: null,
    city: null, deadline: null, must: {}, prefer: {},
  };
  expect(requirementsSchema.parse(requirements)).toEqual(requirements);
  expect(moneySchema.safeParse(10.5).success).toBe(false);
  expect(moneySchema.safeParse(10).success).toBe(true);
});
