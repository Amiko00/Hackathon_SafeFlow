import type { Database } from 'better-sqlite3';
import type { Delivery, Requirements } from '@ipove/shared';
import type { CatalogEntry } from './adapters.js';
import { cityKey, eta, meetsDeadline } from './delivery.js';
import { normalize } from './matching.js';
import { readCatalog } from './repository.js';

export type RankedOffer = CatalogEntry & { delivery: Delivery | null; total: number | null; preferences: string[] };

const compareText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const compareEta = (a: Delivery | null, b: Delivery | null) => {
  const left = a ? eta(a) : Infinity;
  const right = b ? eta(b) : Infinity;
  return left === right ? 0 : left < right ? -1 : 1;
};

// A product price alone cannot undercut a confirmed total.
function comparePrice(a: RankedOffer, b: RankedOffer) {
  if (a.total === null) return b.total === null ? a.offer.price - b.offer.price : 1;
  return b.total === null ? -1 : a.total - b.total;
}

function compareRank(a: RankedOffer, b: RankedOffer): number {
  return b.preferences.length - a.preferences.length || comparePrice(a, b)
    || compareEta(a.delivery, b.delivery);
}

export function rankOfferCandidates(entries: readonly CatalogEntry[], requirements: Requirements, now: Date) {
  const rejected: { offerId: string; reasons: string[] }[] = [];
  const ranked: RankedOffer[] = [];
  const { category, qty, city, deadline, maxTotal } = requirements;
  const query = normalize(requirements.query).split(' ').filter(Boolean);
  for (const entry of entries) {
    const { product, offer } = entry;
    const attrs = new Map(Object.entries({ brand: product.brand, model: product.model, ...product.attrs })
      .map(([key, value]) => [normalize(key), normalize(value)]));
    const satisfies = ([key, value]: [string, string]) => attrs.get(normalize(key)) === normalize(value);
    const haystack = normalize(`${product.brand} ${product.model} ${product.category} ${offer.title}`);
    const reasons: string[] = [];
    if (category !== null && product.category !== category) reasons.push('CATEGORY_MISMATCH');
    if (!query.every(term => haystack.includes(term))) reasons.push('QUERY_MISMATCH');
    if (!Object.entries(requirements.must).every(satisfies)) reasons.push('REQUIRED_ATTRIBUTE_MISMATCH');
    if (offer.stock === null) reasons.push('STOCK_UNKNOWN');
    else if (offer.stock < qty) reasons.push('INSUFFICIENT_STOCK');

    const destinations = offer.deliveries.filter(delivery => city === null || cityKey(delivery.city) === cityKey(city));
    const timely = deadline === null ? destinations : destinations.filter(delivery => meetsDeadline(delivery, deadline, now));
    // A price-only listing cannot satisfy a city, deadline or delivered budget.
    const priceOnly = !offer.canCheckout && offer.source.startsWith('scraped: ') && !offer.deliveries.length
      && city === null && deadline === null && maxTotal === null;
    if (!destinations.length && !priceOnly) reasons.push('DELIVERY_UNAVAILABLE');
    else if (destinations.length && !timely.length) reasons.push('DEADLINE_UNMET');
    // With no requested city, keep the selected published destination on the result.
    const delivery = timely.sort((a, b) => a.fee - b.fee || compareEta(a, b) || compareText(a.city, b.city))[0] ?? null;
    const total = delivery ? offer.price * qty + delivery.fee : null;
    if (total !== null && maxTotal !== null && total > maxTotal) reasons.push('OVER_BUDGET');

    if (reasons.length) rejected.push({ offerId: offer.id, reasons });
    if (!reasons.length) {
      ranked.push({
        ...entry, delivery, total,
        preferences: Object.entries(requirements.prefer).filter(satisfies).map(([key]) => key),
      });
    }
  }

  ranked.sort((a, b) => compareRank(a, b) || compareText(a.offer.id, b.offer.id));
  rejected.sort((a, b) => compareText(a.offerId, b.offerId));
  return { ranked, rejected };
}

export function rankCatalog(entries: readonly CatalogEntry[], requirements: Requirements, now = new Date()) {
  const { ranked, rejected } = rankOfferCandidates(entries, requirements, now);
  const checkout = ranked.filter(item => item.offer.canCheckout);
  const best = checkout[0] ?? ranked[0] ?? null;
  const otherStoreBest = ranked.find(item => !item.offer.canCheckout);
  const bestNonCheckout = checkout.length && otherStoreBest && compareRank(otherStoreBest, checkout[0]) < 0
    ? otherStoreBest : null;
  const alternative = best && (checkout.length ? checkout : ranked).find(item => item !== best && (
    comparePrice(item, best) < 0 || compareEta(item.delivery, best.delivery) < 0
    || item.preferences.some(key => !best.preferences.includes(key))
  )) || null;
  return { best, alternative, rejected, bestNonCheckout };
}

export function createCatalog(db: Database) {
  return {
    getOffers(productId: string, city: string) {
      const destination = cityKey(city);
      return readCatalog(db).filter(entry => entry.product.id === productId).flatMap(({ product, offer }) => {
        const deliveries = offer.deliveries.filter(delivery => cityKey(delivery.city) === destination);
        return deliveries.length ? [{ product, offer: { ...offer, deliveries } }] : [];
      });
    },
    search(requirements: Requirements, now?: Date) {
      return rankCatalog(readCatalog(db), requirements, now);
    },
  };
}
