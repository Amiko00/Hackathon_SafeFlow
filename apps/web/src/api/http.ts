import {
  deliverySchema, mandateSchema, moneySchema, offerSchema, orderSchema, orderStatusSchema, productSchema,
  purchaseBlockedSchema, quotePreviewSchema, requirementsSchema,
} from '@ipove/shared';
import { z } from 'zod';
import { simulatorOutcomes } from './contracts';
import type { OfferChoice, ShoppingApi } from './contracts';

export const demoTokenKey = 'ipove.demoToken';
const chatSessionKey = 'ipove.chatSession';

function chatSession(): string {
  const existing = sessionStorage.getItem(chatSessionKey);
  if (existing) return existing;
  const id = crypto.randomUUID();
  sessionStorage.setItem(chatSessionKey, id);
  return id;
}

const mode = z.enum(['sim', 'tbc']);
const catalogOffer = z.object({
  product: productSchema.pick({ id: true, category: true, gtin: true }),
  offer: offerSchema.omit({ title: true, description: true }),
  delivery: deliverySchema.nullable(),
  total: moneySchema.nullable(),
  untrustedText: z.object({
    title: z.string(), description: z.string(), brand: z.string(), model: z.string(),
    attrs: z.record(z.string(), z.string()),
  }),
});
const chatReply = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('question'), question: z.string() }),
  z.object({
    kind: z.literal('results'), explanation: z.string(), requirements: requirementsSchema,
    best: catalogOffer.nullable(), alternative: catalogOffer.nullable(), bestNonCheckout: catalogOffer.nullable(),
    purchaseRequested: z.boolean(), revision: z.int().positive(),
    reasons: z.array(z.object({ code: z.string(), message: z.string() })),
  }),
]);
const activity = z.object({ events: z.array(z.object({
  id: z.string(), kind: z.enum(['approval', 'cancel', 'order', 'card']), createdAt: z.iso.datetime(),
  orderId: z.string().optional(), status: orderStatusSchema.optional(), simulated: z.boolean().optional(),
})) });
const cardStatus = z.object({ saved: z.boolean(), simulated: z.boolean() });
const enrollment = z.object({ url: z.url({ protocol: /^https$/ }), simulated: z.boolean() });
const adminState = z.object({ offers: z.array(offerSchema), outcome: z.enum(simulatorOutcomes) });
const errorBody = z.object({ message: z.string().optional(), blocked: z.boolean().optional() });

export class ShoppingApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function call<Output extends z.ZodType>(path: string, schema: Output, {
  body, signal, publicRoute = false, acceptedStatus,
}: { body?: object; signal?: AbortSignal; publicRoute?: boolean; acceptedStatus?: number } = {}): Promise<z.output<Output>> {
  const headers: Record<string, string> = {};
  if (!publicRoute) {
    const token = sessionStorage.getItem(demoTokenKey);
    if (!token) throw new ShoppingApiError(401, 'შეიყვანე დემო ტოკენი.');
    headers['x-demo-token'] = token;
  }
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch('/api' + path, {
    method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal, cache: 'no-store',
  }).catch(error => {
    if (signal?.aborted) throw error;
    throw new Error('სერვერთან კავშირი ვერ დამყარდა.');
  });
  const payload: unknown = await response.json().catch(() => null);
  const parsed = schema.safeParse(payload);
  if (!response.ok && (response.status !== acceptedStatus || !parsed.success)) {
    const error = errorBody.safeParse(payload).data;
    throw new ShoppingApiError(response.status, error?.message
      ?? (error?.blocked ? 'შესყიდვა ვერ შესრულდა. ხელახლა მოძებნე შეთავაზება.' : 'მოქმედება ვერ შესრულდა.'));
  }
  if (!parsed.success) throw new Error('სერვერის პასუხის წაკითხვა ვერ მოხერხდა.');
  return parsed.data;
}

export function createHttpApi(): ShoppingApi {
  return {
    async paymentMode() {
      const health = await call('/health', z.object({ paymentMode: mode }), { publicRoute: true });
      return health.paymentMode;
    },
    async chat(message) {
      const reply = await call('/chat', chatReply, { body: { sessionId: chatSession(), message } });
      if (reply.kind === 'question') return { kind: 'question', message: reply.question };
      const offers: OfferChoice[] = [];
      for (const item of [reply.best, reply.alternative, reply.bestNonCheckout]) {
        if (!item || offers.some(choice => choice.offer.id === item.offer.id)) continue;
        const { title, description, brand, model, attrs } = item.untrustedText;
        offers.push({
          product: { ...item.product, brand, model, attrs }, offer: { ...item.offer, title, description },
          delivery: item.delivery, total: item.total,
          reason: item === reply.best ? reply.explanation : item.offer.canCheckout
            ? 'სავალდებულო პირობების შესაბამისი ალტერნატივა.' : 'სხვა მაღაზიის შეთავაზება ფასის შესადარებლად.',
        });
      }
      const relaxed = reply.reasons.find(reason => reason.code === 'PREFERENCES_RELAXED');
      return {
        kind: 'results', message: relaxed ? `${reply.explanation} ${relaxed.message}` : reply.explanation,
        requirements: reply.requirements, offers, purchaseRequested: reply.purchaseRequested, revision: reply.revision,
      };
    },
    async prepareQuote(choice, results) {
      if (!choice.delivery) throw new Error('მიწოდების პირობები დაუდასტურებელია.');
      return call('/quotes', quotePreviewSchema, { body: {
        sessionId: chatSession(), revision: results.revision, offerId: choice.offer.id, qty: results.requirements.qty,
        city: choice.delivery.city,
      } });
    },
    async confirm(quoteId) {
      const mandate = await call('/mandates', mandateSchema, { body: { sessionId: chatSession(), quoteId } });
      try {
        return await call('/purchases', z.union([orderSchema, purchaseBlockedSchema]), {
          body: { mandateId: mandate.id, quoteId }, acceptedStatus: 409,
        });
      } catch (error) {
        if (error instanceof ShoppingApiError && error.status < 500) throw error;
        throw new Error('შეკვეთის შედეგი უცნობია. გადაამოწმე ისტორიაში.');
      }
    },
    async cancel() {
      // The quote preview has no mandate to revoke.
    },
    order: id => call('/orders/' + encodeURIComponent(id), orderSchema),
    refreshOrder: (id, signal) => call('/orders/' + encodeURIComponent(id) + '/refresh', orderSchema, { body: {}, signal }),
    async history() {
      return (await call('/audit', activity)).events;
    },
    async cardStatus() {
      return (await call('/cards/status', cardStatus)).saved;
    },
    enrollCard: () => call('/cards/enroll', enrollment, { body: {} }),
    adminState: () => call('/admin/state', adminState),
    async updateOffer(id, body) {
      await call('/admin/offers/' + encodeURIComponent(id), offerSchema, { body });
    },
    async setOutcome(nextOutcome) {
      await call('/admin/simulator', z.object({ ok: z.literal(true) }), { body: { nextOutcome } });
    },
  };
}
