import type { Database } from 'better-sqlite3';

const migrations = [
  `
  CREATE TABLE products (
    id TEXT PRIMARY KEY NOT NULL,
    category TEXT NOT NULL,
    brand TEXT NOT NULL,
    model TEXT NOT NULL,
    gtin TEXT,
    attrs TEXT NOT NULL
  ) STRICT;

  CREATE TABLE offers (
    id TEXT PRIMARY KEY NOT NULL,
    product_id TEXT NOT NULL REFERENCES products(id),
    store_id TEXT NOT NULL,
    sku TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    price INTEGER NOT NULL CHECK (price >= 0),
    stock INTEGER,
    warranty_months INTEGER,
    url TEXT NOT NULL,
    source TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    can_checkout INTEGER NOT NULL CHECK (can_checkout IN (0, 1))
  ) STRICT;

  CREATE TABLE deliveries (
    offer_id TEXT NOT NULL REFERENCES offers(id) ON DELETE CASCADE,
    city TEXT NOT NULL,
    fee INTEGER NOT NULL CHECK (fee >= 0),
    eta_days INTEGER,
    verified INTEGER NOT NULL CHECK (verified IN (0, 1)),
    PRIMARY KEY (offer_id, city)
  ) STRICT;

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY NOT NULL,
    requirements TEXT,
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE quotes (
    id TEXT PRIMARY KEY NOT NULL,
    offer_id TEXT NOT NULL REFERENCES offers(id),
    product_id TEXT NOT NULL REFERENCES products(id),
    store_id TEXT NOT NULL,
    sku TEXT NOT NULL,
    qty INTEGER NOT NULL CHECK (qty > 0),
    unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
    delivery INTEGER NOT NULL CHECK (delivery >= 0),
    total INTEGER NOT NULL CHECK (total >= 0),
    currency TEXT NOT NULL CHECK (currency = 'GEL'),
    city TEXT NOT NULL,
    eta_days INTEGER,
    expires_at TEXT NOT NULL,
    hash TEXT NOT NULL
  ) STRICT;

  CREATE TABLE mandates (
    id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT REFERENCES sessions(id),
    quote_id TEXT NOT NULL REFERENCES quotes(id),
    user_id TEXT NOT NULL CHECK (user_id = 'demo'),
    product_rules TEXT NOT NULL,
    stores TEXT NOT NULL,
    qty INTEGER NOT NULL CHECK (qty > 0),
    max_total INTEGER NOT NULL CHECK (max_total >= 0),
    currency TEXT NOT NULL CHECK (currency = 'GEL'),
    city TEXT NOT NULL,
    deadline TEXT,
    expires_at TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'reserved', 'used', 'closed', 'revoked'))
  ) STRICT;

  CREATE TABLE orders (
    id TEXT PRIMARY KEY NOT NULL,
    mandate_id TEXT NOT NULL REFERENCES mandates(id),
    quote_id TEXT NOT NULL REFERENCES quotes(id),
    status TEXT NOT NULL CHECK (status IN (
      'created', 'pending', 'needs_action', 'paid', 'failed', 'unknown',
      'refund_pending', 'partially_refunded', 'refunded'
    )),
    pay_id TEXT,
    amount INTEGER NOT NULL CHECK (amount >= 0),
    refunded INTEGER NOT NULL DEFAULT 0 CHECK (refunded BETWEEN 0 AND amount),
    simulated INTEGER NOT NULL CHECK (simulated IN (0, 1)),
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE UNIQUE INDEX orders_mandate_id_unique ON orders(mandate_id);

  CREATE TABLE payment_attempts (
    id TEXT PRIMARY KEY NOT NULL,
    order_id TEXT NOT NULL REFERENCES orders(id),
    merchant_payment_id TEXT NOT NULL UNIQUE,
    pay_id TEXT,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE refunds (
    id TEXT PRIMARY KEY NOT NULL,
    order_id TEXT NOT NULL REFERENCES orders(id),
    request_id TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK (amount > 0),
    status TEXT NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE UNIQUE INDEX refunds_request_id_unique ON refunds(request_id);

  CREATE TABLE saved_cards (
    user_id TEXT NOT NULL CHECK (user_id = 'demo'),
    simulated INTEGER NOT NULL CHECK (simulated IN (0, 1)),
    pay_id TEXT,
    rec_id TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, simulated)
  ) STRICT;

  CREATE TABLE audit_events (
    id INTEGER PRIMARY KEY,
    event TEXT NOT NULL,
    actor TEXT NOT NULL,
    refs TEXT NOT NULL,
    data TEXT NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;
  `,
  `
  ALTER TABLE mandates ADD COLUMN scope TEXT NOT NULL DEFAULT 'exact'
    CHECK (scope IN ('exact', 'requirements'));
  `,
  `
  CREATE TABLE card_enrollments (
    sequence INTEGER PRIMARY KEY,
    merchant_payment_id TEXT NOT NULL UNIQUE,
    pay_id TEXT,
    candidate_rec_id TEXT,
    amount INTEGER NOT NULL CHECK (amount > 0),
    simulated INTEGER NOT NULL CHECK (simulated IN (0, 1)),
    status TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'failed', 'unknown')),
    created_at TEXT NOT NULL,
    UNIQUE (simulated, pay_id)
  ) STRICT;
  ALTER TABLE saved_cards ADD COLUMN enrollment_sequence INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX orders_provider_lookup ON orders(simulated, pay_id);
  `,
  `
  ALTER TABLE sessions ADD COLUMN chat_clarification_asked INTEGER NOT NULL DEFAULT 0
    CHECK (chat_clarification_asked IN (0, 1));
  `,
  `
  ALTER TABLE sessions ADD COLUMN chat_revision INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE sessions ADD COLUMN chat_purchase_requested INTEGER NOT NULL DEFAULT 0
    CHECK (chat_purchase_requested IN (0, 1));
  ALTER TABLE quotes ADD COLUMN chat_session_id TEXT REFERENCES sessions(id);
  ALTER TABLE quotes ADD COLUMN chat_revision INTEGER;
  ALTER TABLE quotes ADD COLUMN chat_terms TEXT;
  CREATE INDEX quotes_chat_lookup ON quotes(chat_session_id, chat_revision);
  `,
  `
  ALTER TABLE orders ADD COLUMN replacement TEXT;
  `,
];

export function migrate(db: Database): void {
  db.transaction(() => {
    const version = db.pragma('user_version', { simple: true }) as number;
    if (version < 0 || version > migrations.length) {
      throw new Error(`Unsupported database schema version: ${version}`);
    }
    for (const migration of migrations.slice(version)) {
      db.exec(migration);
    }
    if (version < migrations.length) {
      db.pragma(`user_version = ${migrations.length}`);
    }
  }).immediate();
}
