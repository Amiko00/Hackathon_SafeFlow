import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import { mandateSchema, requirementsSchema } from '@ipove/shared';
import type { Mandate } from '@ipove/shared';
import { createAuditLogger } from '../audit/log.js';
import { normalize } from '../catalog/matching.js';
import { readCatalog } from '../catalog/repository.js';
import { matchesRules } from '../guard/evaluate.js';
import { hashQuote, readQuote } from '../quotes/quotes.js';
import { ApiError } from '../routes/errors.js';

type MandateInput = Pick<Mandate, 'maxTotal' | 'stores' | 'deadline' | 'expiresAt'> & {
  scope: 'exact' | 'requirements';
  sessionId: string;
  quoteId: string;
};

export function readMandate(db: Database, id: string) {
  const row = db.prepare(`
    SELECT m.id, m.user_id AS userId, m.product_rules AS productRules, m.stores,
      m.qty, m.max_total AS maxTotal, m.currency, m.city, m.deadline, m.expires_at AS expiresAt,
      m.status, CASE WHEN m.scope = 'exact' THEN q.product_id END AS exactProductId
    FROM mandates m JOIN quotes q ON q.id = m.quote_id WHERE m.id = ?
  `).get(id) as { productRules: string; stores: string; exactProductId: string | null } | undefined;
  if (!row) throw new ApiError(404, 'MANDATE_NOT_FOUND', 'თანხმობა ვერ მოიძებნა.');
  const mandate = mandateSchema.parse({ ...row, productRules: JSON.parse(row.productRules), stores: JSON.parse(row.stores) });
  return { mandate, exactProductId: row.exactProductId ?? undefined };
}

export function createMandate(db: Database, input: MandateInput, now: Date): Mandate {
  return db.transaction(() => {
    const quote = readQuote(db, input.quoteId);
    if (quote.hash !== hashQuote(quote) || Date.parse(quote.expiresAt) <= now.getTime()) {
      throw new ApiError(409, 'INVALID_QUOTE', 'შეთავაზება აღარ მოქმედებს.');
    }
    if (Date.parse(input.expiresAt) <= now.getTime()) {
      throw new ApiError(422, 'INVALID_EXPIRY', 'თანხმობის ვადა მომავალში უნდა იყოს.');
    }
    const product = readCatalog(db).find(entry => entry.offer.id === quote.offerId)?.product;
    if (!product || product.id !== quote.productId) {
      throw new ApiError(409, 'PRODUCT_CHANGED', 'პროდუქტი შეიცვალა.');
    }

    const session = db.prepare('SELECT requirements FROM sessions WHERE id = ?')
      .get(input.sessionId) as { requirements: string | null } | undefined;
    let productRules: Mandate['productRules'] = {
      category: product.category, brand: product.brand, model: product.model, attrs: product.attrs,
    };
    if (input.scope === 'requirements') {
      if (!session?.requirements) {
        throw new ApiError(409, 'REQUIREMENTS_UNAVAILABLE', 'სესიის მოთხოვნები ვერ მოიძებნა.');
      }
      const requirements = requirementsSchema.parse(JSON.parse(session.requirements));
      const must = Object.fromEntries(Object.entries(requirements.must).map(([key, value]) => [normalize(key), value]));
      const { brand, model, ...attrs } = must;
      productRules = { category: requirements.category ?? product.category, brand, model, attrs };
      if (!matchesRules(productRules, product) || requirements.qty !== quote.qty) {
        throw new ApiError(409, 'REQUIREMENTS_MISMATCH', 'შეთავაზება სესიის მოთხოვნებს არ ემთხვევა.');
      }
    }

    db.prepare('INSERT INTO sessions (id, created_at) VALUES (?, ?) ON CONFLICT(id) DO NOTHING')
      .run(input.sessionId, now.toISOString());
    const mandate: Mandate = {
      id: randomUUID(), userId: 'demo', productRules, stores: [...new Set(input.stores)],
      qty: quote.qty, maxTotal: input.maxTotal, currency: quote.currency, city: quote.city,
      deadline: input.deadline, expiresAt: input.expiresAt, status: 'active',
    };
    db.prepare(`
      INSERT INTO mandates (id, session_id, quote_id, user_id, product_rules, stores, qty,
        max_total, currency, city, deadline, expires_at, status, scope)
      VALUES (@id, @sessionId, @quoteId, @userId, @productRules, @stores, @qty,
        @maxTotal, @currency, @city, @deadline, @expiresAt, @status, @scope)
    `).run({
      ...mandate, sessionId: input.sessionId, quoteId: quote.id, scope: input.scope,
      productRules: JSON.stringify(productRules), stores: JSON.stringify(mandate.stores),
    });
    createAuditLogger(db)('mandate_approved', 'demo', { mandateId: mandate.id, quoteId: quote.id }, { hash: quote.hash });
    return mandate;
  }).immediate();
}

export function revokeMandate(db: Database, id: string): Mandate {
  return db.transaction((): Mandate => {
    const { mandate } = readMandate(db, id);
    if (mandate.status === 'revoked') return mandate;
    const revoked = db.prepare("UPDATE mandates SET status = 'revoked' WHERE id = ? AND status = 'active'").run(id);
    if (!revoked.changes) throw new ApiError(409, 'MANDATE_NOT_ACTIVE', 'თანხმობა აქტიური აღარ არის.');
    createAuditLogger(db)('mandate_revoked', 'demo', { mandateId: id }, {});
    return { ...mandate, status: 'revoked' };
  }).immediate();
}
