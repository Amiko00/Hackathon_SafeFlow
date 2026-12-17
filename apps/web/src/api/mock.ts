import { requestedPurchase } from '@ipove/shared';
import type { Delivery, Offer, Order, Product, QuotePreview, Requirements } from '@ipove/shared';
import { simulatorOutcomes } from './contracts';
import type { AuditEntry, OfferChoice, ShoppingApi, SimulatorOutcome } from './contracts';

const categoryTerms: Record<Product['category'], RegExp> = {
  headphones: /ყურსასმენ|headphone|aurex/i,
  kitchen: /ბლენდ|სამზარეულ|blender|lumo/i,
  cosmetics: /კრემ|კოსმეტიკ|cream|kvira/i,
  electronics: /ტელეფონ|ლეპტოპ|ელექტრონიკ|phone|laptop|iphone/i,
};
const destinations = ['თბილისი', 'ბათუმი', 'ქუთაისი'] as const;
const cityTerms: Record<typeof destinations[number], RegExp> = {
  თბილისი: /თბილის|tbilisi/i, ბათუმი: /ბათუმ|batumi/i, ქუთაისი: /ქუთაის|kutaisi/i,
};
const sampleProducts: Product[] = [
  { id: 'aurex', category: 'headphones', brand: 'Aurex', model: 'Studio One', gtin: null, attrs: { color: 'შავი' } },
  { id: 'lumo', category: 'kitchen', brand: 'Lumo', model: 'Mix 600', gtin: null, attrs: { color: 'თეთრი' } },
  { id: 'kvira', category: 'cosmetics', brand: 'Kvira', model: 'Daily Care', gtin: null, attrs: { volume: '50 მლ' } },
];
const sampleOffers: Offer[] = sampleProducts.flatMap((product, index) => {
  const prices = [10900, 7200, 2900];
  return [0, 1].map(store => ({
    id: `${product.id}-${store}`, productId: product.id, storeId: store ? 'store-b' : 'store-demo', sku: product.id,
    title: `${product.brand} ${product.model}`, description: 'სატესტო შეთავაზება',
    price: prices[index] + store * 900, stock: 5, warrantyMonths: index === 2 ? null : store ? 24 : 12,
    deliveries: destinations.map((city, i) => ({
      city, fee: store ? 400 : 600, etaDays: store ? null : 1 + i, verified: !store,
    })),
    url: '', source: 'test data', fetchedAt: new Date().toISOString(), canCheckout: !store,
  }));
});

type MockState = {
  offers: Offer[]; orders: Order[]; history: AuditEntry[]; saved: boolean; outcome: SimulatorOutcome;
};
const storageKey = 'ipove.mock.v1';

function loadState(): MockState {
  try {
    const data = sessionStorage.getItem(storageKey);
    if (data) return JSON.parse(data) as MockState;
  } catch { /* The demo still works with storage disabled. */ }
  return { offers: sampleOffers, orders: [], history: [], saved: false, outcome: 'success' };
}

function getRequirements(message: string): Requirements {
  const category = (Object.entries(categoryTerms) as [Product['category'], RegExp][])
    .find(([, matcher]) => matcher.test(message))?.[0] ?? null;
  const city = destinations.find(item => cityTerms[item].test(message)) ?? null;
  const budget = message.match(/(\d+(?:[.,]\d{1,2})?)\s*(?:₾|ლარ)/i)?.[1];
  const quantity = message.match(/(\d+)\s*(?:ცალ|ერთეულ)/)?.[1];
  const must: Record<string, string> = {};
  if (/შავ|black/i.test(message)) must.color = 'შავი';
  if (/თეთრ|white/i.test(message)) must.color = 'თეთრი';
  return {
    category, city, query: message, qty: quantity ? Math.max(1, Number(quantity)) : 1,
    maxTotal: budget === undefined ? null : Math.round(Number(budget.replace(',', '.')) * 100),
    deadline: null, must, prefer: /სწრაფ|ხვალ/.test(message) ? { delivery: 'სწრაფი მიწოდება' } : {},
  };
}

const outcomeStatus: Record<SimulatorOutcome, Order['status']> = {
  success: 'paid', declined: 'failed', needs_action: 'needs_action',
  timeout_after_charge: 'unknown', pending: 'pending',
};

export function createMockApi(): ShoppingApi {
  let state = loadState();
  let clarification: string | null = null;
  let revision = 0;
  const drafts = new Map<string, { preview: QuotePreview; mandateId: string; revision: number }>();
  const cancelled = new Set<string>();
  const delay = () => new Promise<void>(resolve => setTimeout(resolve, 230));
  const save = (next: MockState) => {
    state = next;
    try { sessionStorage.setItem(storageKey, JSON.stringify(state)); } catch { /* Optional persistence. */ }
  };
  const event = (kind: AuditEntry['kind'], order?: Order): AuditEntry => ({
    id: crypto.randomUUID(), kind, orderId: order?.id, status: order?.status, createdAt: new Date().toISOString(),
  });

  function getOffer(id: string): Offer {
    const offer = state.offers.find(item => item.id === id);
    if (!offer) throw new Error('შეთავაზება ვერ მოიძებნა.');
    return offer;
  }

  function findDelivery(offer: Offer, city: string | null): Delivery | undefined {
    return offer.deliveries.find(delivery => delivery.city === city);
  }

  async function getOrder(id: string): Promise<Order> {
    await delay();
    const order = state.orders.find(item => item.id === id);
    if (!order) throw new Error('შეკვეთა ვერ მოიძებნა.');
    return order;
  }

  return {
    async paymentMode() { return 'sim'; },
    async chat(message) {
      await delay();
      const followup = clarification;
      const requirements = getRequirements(followup ? `${followup} ${message}` : message);
      clarification = null;
      revision += 1;
      if (!followup && requirements.category && !requirements.city) {
        clarification = message;
        return { kind: 'question', message: 'რომელ ქალაქში გჭირდება მიწოდება?' };
      }
      const offers: (OfferChoice & { total: number })[] = [];
      for (const offer of state.offers) {
        const product = sampleProducts.find(item => item.id === offer.productId);
        const delivery = findDelivery(offer, requirements.city);
        if (!product || product.category !== requirements.category || !delivery
          || offer.stock === null || offer.stock < requirements.qty) continue;
        if (!Object.entries(requirements.must).every(([key, value]) => product.attrs[key] === value)) continue;
        const total = offer.price * requirements.qty + delivery.fee;
        if (!Number.isSafeInteger(total) || (requirements.maxTotal !== null && total > requirements.maxTotal)) continue;
        const reason = offer.canCheckout ? 'ხელმისაწვდომია შეძენა და მიწოდების ვადა დადასტურებულია.'
          : 'სხვა მაღაზიის შეთავაზება ფასის შესადარებლად.';
        offers.push({ offer, product, delivery, total, reason });
      }
      offers.sort((a, b) => Number(b.offer.canCheckout) - Number(a.offer.canCheckout) || a.total - b.total);
      return {
        kind: 'results', requirements, offers, revision,
        purchaseRequested: requestedPurchase(message, followup !== null && requestedPurchase(followup)),
        message: offers.length ? 'შენს მოთხოვნებს ეს შეთავაზებები შეესაბამება.'
          : 'შესაბამისი სატესტო შეთავაზება ვერ ვიპოვე. სცადე სხვა კატეგორია, ქალაქი ან ბიუჯეტი.',
      };
    },
    async prepareQuote(choice, result) {
      await delay();
      const { requirements } = result;
      const offerId = choice.offer.id;
      const offer = getOffer(offerId);
      const product = sampleProducts.find(item => item.id === offer.productId);
      const delivery = findDelivery(offer, requirements.city);
      if (!product || !delivery || !offer.canCheckout || offer.stock === null || offer.stock < requirements.qty) {
        throw new Error('ეს შეთავაზება შეძენისთვის მიუწვდომელია.');
      }
      const total = offer.price * requirements.qty + delivery.fee;
      if (!Number.isSafeInteger(total) || (requirements.maxTotal !== null && total > requirements.maxTotal)) {
        throw new Error('შეთავაზება ბიუჯეტს აჭარბებს.');
      }
      const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
      const quoteId = crypto.randomUUID();
      const amountBytes = new TextEncoder().encode(JSON.stringify([quoteId, offerId, total, delivery.city, expiresAt]));
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', amountBytes));
      const hash = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
      const preview: QuotePreview = {
        quote: {
          id: quoteId, hash, offerId, productId: product.id, storeId: offer.storeId, sku: offer.sku,
          unitPrice: offer.price, qty: requirements.qty, expiresAt, city: delivery.city, currency: 'GEL',
          delivery: delivery.fee, etaDays: delivery.verified ? delivery.etaDays : null, total,
        },
        terms: result.purchaseRequested ? {
          qty: requirements.qty, expiresAt, city: delivery.city,
          productRules: { category: product.category, brand: product.brand, model: product.model, attrs: product.attrs },
          stores: [offer.storeId], maxTotal: total, currency: 'GEL', deadline: requirements.deadline,
        } : null,
      };
      drafts.set(quoteId, { preview, mandateId: crypto.randomUUID(), revision: result.revision });
      return structuredClone(preview);
    },
    async confirm(quoteId) {
      await delay();
      const draft = drafts.get(quoteId);
      if (!draft?.preview.terms || cancelled.has(quoteId)) {
        throw new Error('შესყიდვისთვის ჩატში პირდაპირ მოითხოვე ყიდვა.');
      }
      const existing = state.orders.find(order => order.mandateId === draft.mandateId);
      if (existing) return existing;
      if (draft.revision !== revision || Date.parse(draft.preview.terms.expiresAt) <= Date.now()) {
        throw new Error('თანხმობის ვადა ამოიწურა. ხელახლა აირჩიე შეთავაზება.');
      }
      const { quote } = draft.preview;
      const live = getOffer(quote.offerId);
      const delivery = findDelivery(live, quote.city);
      const reasons = [];
      if (live.price !== quote.unitPrice || (delivery && delivery.fee !== quote.delivery)) reasons.push('PRICE_CHANGED');
      if (live.stock === null) reasons.push('STOCK_UNKNOWN');
      else if (live.stock < quote.qty) reasons.push('OUT_OF_STOCK');
      if (!live.canCheckout) reasons.push('CHECKOUT_UNSUPPORTED');
      if (!delivery?.verified) reasons.push('DELIVERY_UNVERIFIED');
      if (reasons.length) {
        const current = delivery ? live.price * quote.qty + delivery.fee : null;
        return {
          blocked: true, simulated: true, requiresApproval: true, reasons, approvedTotal: quote.total,
          currentTotal: Number.isSafeInteger(current) ? current : null,
        };
      }
      const order: Order = {
        id: crypto.randomUUID(), mandateId: draft.mandateId, quoteId: quote.id, status: outcomeStatus[state.outcome],
        payId: null, amount: quote.total, refunded: 0, simulated: true, createdAt: new Date().toISOString(),
      };
      save({ ...state, orders: [order, ...state.orders], history: [event('order', order), event('approval'), ...state.history] });
      return order;
    },
    async cancel(id) {
      await delay();
      if (drafts.get(id)?.preview.terms && !cancelled.has(id)) {
        cancelled.add(id);
        save({ ...state, history: [event('cancel'), ...state.history] });
      }
    },
    order: getOrder,
    refreshOrder: getOrder,
    async history() { await delay(); return state.history; },
    async cardStatus() { await delay(); return state.saved; },
    async enrollCard() {
      await delay();
      if (!state.saved) save({ ...state, saved: true, history: [event('card'), ...state.history] });
      return { url: 'https://simulator.example/enroll', simulated: true };
    },
    async adminState() { await delay(); return { offers: state.offers, outcome: state.outcome }; },
    async updateOffer(id, { price, stock, deliveryFee }) {
      await delay();
      if (![price, stock, deliveryFee].every(value => Number.isSafeInteger(value) && value >= 0)) {
        throw new Error('შეიყვანე არაუარყოფითი მთელი რიცხვები.');
      }
      const previous = getOffer(id);
      const offer = {
        ...previous, price, stock, fetchedAt: new Date().toISOString(),
        deliveries: previous.deliveries.map(delivery => ({ ...delivery, fee: deliveryFee })),
      };
      save({ ...state, offers: state.offers.map(item => item.id === id ? offer : item) });
    },
    async setOutcome(outcome) {
      await delay();
      if (!simulatorOutcomes.includes(outcome)) throw new Error('სიმულაციის შედეგი ვერ მოიძებნა.');
      save({ ...state, outcome });
    },
  };
}
