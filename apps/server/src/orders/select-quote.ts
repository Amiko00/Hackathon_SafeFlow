import { moneySchema } from '@ipove/shared';
import type { PurchaseReplacement, Quote } from '@ipove/shared';
import type { CatalogEntry } from '../catalog/adapters.js';
import { cityKey } from '../catalog/delivery.js';
import { rankOfferCandidates } from '../catalog/search.js';
import { evaluate, matchesRules } from '../guard/evaluate.js';
import type { AuthorizedMandate } from '../guard/evaluate.js';
import { buildQuote } from '../quotes/quotes.js';

const invalidApproval = new Set(['MANDATE_NOT_ACTIVE', 'MANDATE_EXPIRED', 'QUOTE_HASH_MISMATCH']);

export function selectPurchaseQuote(
  mandate: AuthorizedMandate, approved: Quote, entries: readonly CatalogEntry[], now: Date,
) {
  const live = entries.find(item => item.offer.id === approved.offerId);
  const review = evaluate(mandate, approved, live, now);
  if (review.allow && live) {
    const quote = buildQuote(live.offer, mandate.qty, mandate.city, now);
    const fresh = evaluate(mandate, quote, live, now);
    if (fresh.allow) return { kind: 'ready' as const, quote, review };
    review.reasons.push(...fresh.reasons);
    review.allow = false;
  }

  if (!review.reasons.some(reason => invalidApproval.has(reason))) {
    const candidates = entries.filter(({ offer, product }) =>
      offer.id !== approved.offerId && offer.canCheckout && mandate.stores.includes(offer.storeId)
      && (mandate.exactProductId === undefined || product.id === mandate.exactProductId)
      && matchesRules(mandate.productRules, product)
      && offer.deliveries.some(delivery => cityKey(delivery.city) === cityKey(mandate.city) && delivery.verified));
    const { ranked } = rankOfferCandidates(candidates, {
      category: null, query: '', qty: mandate.qty, maxTotal: mandate.maxTotal, city: mandate.city,
      deadline: mandate.deadline, must: {}, prefer: {},
    }, now);
    for (const { offer, product } of ranked) {
      const quote = buildQuote(offer, mandate.qty, mandate.city, now);
      if (evaluate(mandate, quote, { offer, product }, now).allow) {
        const replacement: PurchaseReplacement = {
          originalOfferId: approved.offerId, offerId: offer.id, storeId: offer.storeId, reasons: review.reasons,
        };
        return { kind: 'ready' as const, quote, review, replacement };
      }
    }
  }

  const shipping = live?.offer.deliveries.find(item => cityKey(item.city) === cityKey(mandate.city));
  const currentTotal = live && shipping ? moneySchema.safeParse(live.offer.price * mandate.qty + shipping.fee) : null;
  return {
    kind: 'blocked' as const, review, reasons: review.reasons, approvedTotal: approved.total,
    currentTotal: currentTotal?.data ?? null,
  };
}
