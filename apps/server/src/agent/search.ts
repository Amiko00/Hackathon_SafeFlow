import type { Requirements } from '@ipove/shared';
import type { connectCatalogClient } from '../mcp/client.js';
import { ApiError } from '../routes/errors.js';

type CatalogClient = Pick<Awaited<ReturnType<typeof connectCatalogClient>>, 'searchProducts' | 'close'>;
export type CatalogConnector = () => Promise<CatalogClient>;
type SearchResult = Awaited<ReturnType<CatalogClient['searchProducts']>>;
export type RankedCatalogOffer = NonNullable<SearchResult['best']>;

const messages: Record<string, string> = {
  CATEGORY_MISMATCH: 'არჩეულ კატეგორიაში შესაბამისი შეთავაზება ვერ მოიძებნა.',
  QUERY_MISMATCH: 'მითითებული პროდუქტი ვერ მოიძებნა.',
  REQUIRED_ATTRIBUTE_MISMATCH: 'სავალდებულო მახასიათებლები არ ემთხვევა.',
  STOCK_UNKNOWN: 'მარაგი დაუდასტურებელია.',
  INSUFFICIENT_STOCK: 'მარაგში მოთხოვნილი რაოდენობა არ არის.',
  DELIVERY_UNAVAILABLE: 'მითითებულ ქალაქში მიწოდება მიუწვდომელია.',
  DEADLINE_UNMET: 'მითითებულ ვადამდე მიწოდება ვერ დადასტურდა.',
  OVER_BUDGET: 'მიწოდების ჩათვლით ჯამური ფასი ბიუჯეტს აჭარბებს.',
  NO_MATCH: 'სავალდებულო პირობების შესაბამისი შეთავაზება ვერ მოიძებნა.',
};

export function explainRejections(rejected: SearchResult['rejected']) {
  const productReasons = new Set(['CATEGORY_MISMATCH', 'QUERY_MISMATCH']);
  const comparable = rejected.filter(offer => offer.reasons.every(reason => !productReasons.has(reason)));
  const codes = comparable.length > 0
    ? comparable.flatMap(offer => offer.reasons)
    : rejected.flatMap(offer => offer.reasons.filter(reason => productReasons.has(reason)));
  const relevant = [...new Set(codes)].filter(code => Object.hasOwn(messages, code));
  return (relevant.length ? relevant : ['NO_MATCH']).map(code => ({ code, message: messages[code] }));
}

export async function searchOffers(connect: CatalogConnector, requirements: Requirements) {
  try {
    const catalog = await connect();
    try {
      // At most two MCP calls. The second attempt only removes preferences.
      const result = await catalog.searchProducts(requirements);
      if (!result.best && Object.keys(requirements.prefer).length) {
        const retry = await catalog.searchProducts({ ...requirements, prefer: {} });
        if (retry.best) return { ...retry, preferencesRelaxed: true };
      }
      return { ...result, preferencesRelaxed: false };
    } finally {
      await catalog.close();
    }
  } catch {
    throw new ApiError(503, 'CATALOG_UNAVAILABLE', 'კატალოგი დროებით მიუწვდომელია. სცადე ხელახლა.');
  }
}
