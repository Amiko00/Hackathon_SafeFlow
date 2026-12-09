import type { Mandate, Quote } from '@ipove/shared';
import type { CatalogEntry } from '../catalog/adapters.js';
import { cityKey, meetsDeadline } from '../catalog/delivery.js';
import { normalize } from '../catalog/matching.js';
import { hashQuote } from '../quotes/quotes.js';

export type AuthorizedMandate = Mandate & { exactProductId?: string };

export function matchesRules(rules: Mandate['productRules'], product: CatalogEntry['product']): boolean {
  const attrs = new Map(Object.entries(product.attrs).map(([key, value]) => [normalize(key), normalize(value)]));
  return normalize(rules.category) === normalize(product.category)
    && (rules.brand === undefined || normalize(rules.brand) === normalize(product.brand))
    && (rules.model === undefined || normalize(rules.model) === normalize(product.model))
    && Object.entries(rules.attrs).every(([key, value]) => attrs.get(normalize(key)) === normalize(value));
}

export function evaluate(mandate: AuthorizedMandate, quote: Quote, liveOffer: CatalogEntry | undefined, now: Date) {
  const reasons = new Set<string>();
  if (mandate.status !== 'active') reasons.add('MANDATE_NOT_ACTIVE');
  if (Date.parse(mandate.expiresAt) <= now.getTime()) reasons.add('MANDATE_EXPIRED');
  if (Date.parse(quote.expiresAt) <= now.getTime()) reasons.add('QUOTE_EXPIRED');
  if (quote.hash !== hashQuote(quote)) reasons.add('QUOTE_HASH_MISMATCH');
  if (!mandate.stores.includes(quote.storeId)) reasons.add('STORE_NOT_ALLOWED');
  if (!liveOffer?.offer.canCheckout) reasons.add('CHECKOUT_UNSUPPORTED');
  if (!liveOffer || !matchesRules(mandate.productRules, liveOffer.product)
    || liveOffer.product.id !== quote.productId || liveOffer.offer.id !== quote.offerId
    || liveOffer.offer.sku !== quote.sku || liveOffer.offer.storeId !== quote.storeId
    || (mandate.exactProductId !== undefined && quote.productId !== mandate.exactProductId)) {
    reasons.add('PRODUCT_MISMATCH');
  }
  if (quote.qty !== mandate.qty) reasons.add('QTY_MISMATCH');
  const stock = liveOffer?.offer.stock;
  if (stock == null) reasons.add('STOCK_UNKNOWN');
  else if (stock < mandate.qty || stock < quote.qty) reasons.add('OUT_OF_STOCK');

  const shipping = liveOffer?.offer.deliveries.find(item => cityKey(item.city) === cityKey(quote.city));
  const liveTotal = liveOffer && shipping ? liveOffer.offer.price * quote.qty + shipping.fee : null;
  if (liveTotal !== null && (liveOffer?.offer.price !== quote.unitPrice
    || shipping?.fee !== quote.delivery || liveTotal !== quote.total)) reasons.add('PRICE_CHANGED');
  if (quote.total > mandate.maxTotal || (liveTotal !== null && liveTotal > mandate.maxTotal)) reasons.add('OVER_LIMIT');
  if (cityKey(quote.city) !== cityKey(mandate.city)) reasons.add('CITY_MISMATCH');
  if (!shipping?.verified) reasons.add('DELIVERY_UNVERIFIED');
  if (mandate.deadline !== null && (!shipping || !meetsDeadline(shipping, mandate.deadline, now))) {
    reasons.add('TOO_LATE');
  }
  return { allow: reasons.size === 0, reasons: [...reasons] };
}
