import { createHash, randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import { moneySchema, quoteSchema } from '@ipove/shared';
import type { Quote } from '@ipove/shared';
import { readCatalog } from '../catalog/repository.js';
import { cityKey } from '../catalog/delivery.js';
import { ApiError } from '../routes/errors.js';

export function hashQuote(quote: Omit<Quote, 'hash'>): string {
  // All quote fields are scalar. Sorting the keys defines the canonical JSON.
  const { id, offerId, productId, storeId, sku, qty, unitPrice, delivery, total,
    currency, city, etaDays, expiresAt } = quote;
  const snapshot = { id, offerId, productId, storeId, sku, qty, unitPrice, delivery, total,
    currency, city, etaDays, expiresAt };
  return createHash('sha256').update(JSON.stringify(snapshot, Object.keys(snapshot).sort())).digest('hex');
}

export function readQuote(db: Database, id: string): Quote {
  const row = db.prepare(`
    SELECT id, offer_id AS offerId, product_id AS productId, store_id AS storeId, sku, qty,
      unit_price AS unitPrice, delivery, total, currency, city, eta_days AS etaDays,
      expires_at AS expiresAt, hash FROM quotes WHERE id = ?
  `).get(id);
  if (!row) throw new ApiError(404, 'QUOTE_NOT_FOUND', 'შეთავაზების ფასი ვერ მოიძებნა.');
  return quoteSchema.parse(row);
}

export function createQuote(
  db: Database, offerId: string, qty: number, city: string, now: Date,
  { checkoutOnly = false }: { checkoutOnly?: boolean } = {},
): Quote {
  return db.transaction(() => {
    const offer = readCatalog(db).find(entry => entry.offer.id === offerId)?.offer;
    if (!offer) throw new ApiError(404, 'OFFER_NOT_FOUND', 'შეთავაზება ვერ მოიძებნა.');
    if (checkoutOnly && !offer.canCheckout) {
      throw new ApiError(409, 'CHECKOUT_UNSUPPORTED', 'ამ შეთავაზების შეძენა მიუწვდომელია.');
    }
    const shipping = offer.deliveries.find(item => cityKey(item.city) === cityKey(city));
    if (!shipping) throw new ApiError(409, 'DELIVERY_UNAVAILABLE', 'ამ ქალაქში მიწოდება მიუწვდომელია.');
    const total = offer.price * qty + shipping.fee;
    if (!moneySchema.safeParse(total).success) {
      throw new ApiError(422, 'INVALID_TOTAL', 'ჯამური ფასი დასაშვებ დიაპაზონს სცდება.');
    }
    const fields = {
      id: randomUUID(), offerId, productId: offer.productId, storeId: offer.storeId, sku: offer.sku,
      qty, unitPrice: offer.price, delivery: shipping.fee, total, currency: 'GEL' as const,
      city: shipping.city, etaDays: shipping.verified ? shipping.etaDays : null,
      expiresAt: new Date(now.getTime() + 10 * 60_000).toISOString(),
    };
    const quote = { ...fields, hash: hashQuote(fields) };
    db.prepare(`
      INSERT INTO quotes (id, offer_id, product_id, store_id, sku, qty, unit_price, delivery,
        total, currency, city, eta_days, expires_at, hash)
      VALUES (@id, @offerId, @productId, @storeId, @sku, @qty, @unitPrice, @delivery,
        @total, @currency, @city, @etaDays, @expiresAt, @hash)
    `).run(quote);
    return quote;
  }).immediate();
}
