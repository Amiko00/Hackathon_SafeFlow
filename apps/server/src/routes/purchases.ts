import { Router } from 'express';
import type { Database } from 'better-sqlite3';
import { z } from 'zod';
import { moneySchema, purchaseBlockedSchema } from '@ipove/shared';
import { cityKey } from '../catalog/delivery.js';
import { readCatalog } from '../catalog/repository.js';
import { approveChatQuote, createMandate, revokeMandate } from '../orders/mandates.js';
import { createOrderService } from '../orders/orders.js';
import { createCardService } from '../orders/cards.js';
import type { PaymentAdapter } from '../payments/PaymentAdapter.js';
import { simulatorOutcomes } from '../payments/SimulatorAdapter.js';
import type { SimulatorAdapter } from '../payments/SimulatorAdapter.js';
import { createQuote } from '../quotes/quotes.js';
import { createChatQuote } from '../quotes/chat-quotes.js';
import { listShoppingActivity } from '../audit/shopping-history.js';
import { ApiError } from './errors.js';

const identifier = z.string().trim().min(1);
const instant = z.iso.datetime({ offset: true });
const quoteInput = z.strictObject({ offerId: identifier, qty: z.int().positive(), city: identifier });
const chatQuoteInput = quoteInput.extend({ sessionId: identifier.max(128), revision: z.int().positive() });
const mandateInput = z.strictObject({
  sessionId: identifier, quoteId: identifier, scope: z.enum(['exact', 'requirements']),
  maxTotal: moneySchema, stores: z.array(identifier).min(1),
  deadline: z.union([z.iso.date(), instant]).nullable(), expiresAt: instant,
});
const purchaseInput = z.strictObject({ mandateId: identifier, quoteId: identifier });
const chatApprovalInput = mandateInput.pick({ sessionId: true, quoteId: true });
const offerUpdate = z.strictObject({
  price: moneySchema.optional(),
  stock: z.int().nonnegative().nullable().optional(),
  city: identifier.optional(),
  deliveryFee: moneySchema.optional(),
}).refine(input => input.price !== undefined || input.stock !== undefined || input.deliveryFee !== undefined)
  .refine(input => input.city === undefined || input.deliveryFee !== undefined);
const simulatorInput = z.strictObject({ nextOutcome: z.enum(simulatorOutcomes) });
const callbackInput = z.strictObject({ PaymentId: identifier.max(128) });

export function purchaseRoutes(db: Database, adapter: PaymentAdapter, now: () => Date, simulator?: SimulatorAdapter) {
  const router = Router();
  const simulated = simulator !== undefined;
  const orders = createOrderService(db, adapter, now, simulated);
  const cards = createCardService(db, adapter, simulated, now);

  router.post('/cards/enroll', async (_req, res) => {
    res.status(201).json(await cards.enroll());
  });
  router.get('/cards/status', async (_req, res) => {
    res.json(await cards.status());
  });
  router.post('/payments/callback', async (req, res) => {
    const { PaymentId } = callbackInput.parse(req.body);
    if (!(await cards.reconcile(PaymentId))) await orders.reconcile(PaymentId);
    res.sendStatus(200);
  });

  router.post('/quotes', (req, res) => {
    const input = z.union([quoteInput, chatQuoteInput]).parse(req.body);
    res.status(201).json('sessionId' in input ? createChatQuote(db, input, now())
      : createQuote(db, input.offerId, input.qty, input.city, now()));
  });
  router.post('/mandates', (req, res) => {
    const input = z.union([mandateInput, chatApprovalInput]).parse(req.body);
    res.status(201).json('scope' in input ? createMandate(db, input, now())
      : approveChatQuote(db, input.sessionId, input.quoteId, now()));
  });
  router.post('/mandates/:id/revoke', (req, res) => {
    res.json(revokeMandate(db, req.params.id));
  });
  router.post('/purchases', async (req, res) => {
    const { mandateId, quoteId } = purchaseInput.parse(req.body);
    const result = await orders.purchase(mandateId, quoteId);
    if (result.kind === 'blocked') {
      res.status(409).json(purchaseBlockedSchema.parse({ ...result, blocked: true, requiresApproval: true, simulated }));
      return;
    }
    res.status(result.kind === 'existing' ? 200 : 201).json(result.order);
  });
  router.get('/orders/:id', (req, res) => {
    res.json(orders.getOrder(req.params.id));
  });
  router.post('/orders/:id/refresh', async (req, res) => {
    res.json(await orders.refresh(req.params.id));
  });
  router.get('/audit', (req, res) => {
    const { orderId } = z.strictObject({ orderId: identifier.optional() }).parse(req.query);
    res.json({ events: listShoppingActivity(db, orderId) });
  });
  router.get('/admin/state', (_req, res) => {
    if (!simulator) throw new ApiError(404, 'SIMULATOR_ONLY', 'ეს მოქმედება მხოლოდ სიმულაციაშია ხელმისაწვდომი.');
    res.json({ offers: readCatalog(db).map(entry => entry.offer), outcome: simulator.getNextOutcome() });
  });
  router.post('/admin/offers/:id', (req, res) => {
    if (!simulator) throw new ApiError(404, 'SIMULATOR_ONLY', 'ეს მოქმედება მხოლოდ სიმულაციაშია ხელმისაწვდომი.');
    const input = offerUpdate.parse(req.body);
    const offerId = req.params.id;
    const offer = db.transaction(() => {
      const current = readCatalog(db).find(entry => entry.offer.id === offerId)?.offer;
      if (!current) throw new ApiError(404, 'OFFER_NOT_FOUND', 'შეთავაზება ვერ მოიძებნა.');
      if (input.price !== undefined || input.stock !== undefined) {
        db.prepare('UPDATE offers SET price = ?, stock = ? WHERE id = ?').run(
          input.price ?? current.price, input.stock === undefined ? current.stock : input.stock, offerId,
        );
      }
      if (input.deliveryFee !== undefined) {
        const city = input.city;
        if (city === undefined) {
          db.prepare('UPDATE deliveries SET fee = ? WHERE offer_id = ?').run(input.deliveryFee, offerId);
        } else {
          const delivery = current.deliveries.find(item => cityKey(item.city) === cityKey(city));
          if (!delivery) throw new ApiError(404, 'DELIVERY_NOT_FOUND', 'ამ ქალაქში მიწოდება ვერ მოიძებნა.');
          db.prepare('UPDATE deliveries SET fee = ? WHERE offer_id = ? AND city = ?')
            .run(input.deliveryFee, offerId, delivery.city);
        }
      }
      return readCatalog(db).find(entry => entry.offer.id === offerId)?.offer;
    }).immediate();
    res.json(offer);
  });
  router.post('/admin/simulator', (req, res) => {
    if (!simulator) throw new ApiError(404, 'SIMULATOR_ONLY', 'ეს მოქმედება მხოლოდ სიმულაციაშია ხელმისაწვდომი.');
    simulator.setNextOutcome(simulatorInput.parse(req.body).nextOutcome);
    res.json({ ok: true, simulated: true });
  });
  return router;
}
