import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import { orderSchema } from '@ipove/shared';
import type { Order } from '@ipove/shared';
import { createAuditLogger } from '../audit/log.js';
import { readCatalog } from '../catalog/repository.js';
import type { PaymentAdapter, PaymentStatus } from '../payments/PaymentAdapter.js';
import { insertQuote, readQuote } from '../quotes/quotes.js';
import { ApiError } from '../routes/errors.js';
import { readMandate } from './mandates.js';
import { selectPurchaseQuote } from './select-quote.js';

const orderColumns = `id, mandate_id AS mandateId, quote_id AS quoteId, status,
  pay_id AS payId, amount, refunded, simulated, created_at AS createdAt, replacement`;

function parseOrder(row: object): Order {
  const raw = row as { simulated: number; replacement: string | null };
  return orderSchema.parse({
    ...row, simulated: raw.simulated === 1, replacement: raw.replacement ? JSON.parse(raw.replacement) : undefined,
  });
}

export function createOrderService(db: Database, adapter: PaymentAdapter, now: () => Date, simulated = true) {
  const log = createAuditLogger(db);

  function getOrder(id: string): Order {
    const row = db.prepare(`SELECT ${orderColumns} FROM orders WHERE id = ?`).get(id) as object | undefined;
    if (!row) throw new ApiError(404, 'ORDER_NOT_FOUND', 'შეკვეთა ვერ მოიძებნა.');
    return parseOrder(row);
  }

  const reserve = db.transaction((mandateId: string, quoteId: string) => {
    const prior = db.prepare(`SELECT ${orderColumns} FROM orders WHERE mandate_id = ?`).get(mandateId) as object | undefined;
    if (prior) return { kind: 'existing' as const, order: parseOrder(prior) };

    const { mandate, approvedQuoteId, exactProductId } = readMandate(db, mandateId);
    if (approvedQuoteId !== quoteId) {
      throw new ApiError(409, 'QUOTE_MISMATCH', 'შეკვეთას თანხმობაში მითითებული შეთავაზება სჭირდება.');
    }
    const approved = readQuote(db, approvedQuoteId);
    const date = now();
    const selected = selectPurchaseQuote({ ...mandate, exactProductId }, approved, readCatalog(db), date);
    log('purchase_guard', 'demo', { mandateId, quoteId: approved.id }, { ...selected.review, hash: approved.hash });
    if (selected.kind === 'blocked') return selected;

    const { quote, replacement } = selected;
    adapter.validateCharge?.(quote.total);

    const changed = db.prepare("UPDATE mandates SET status = 'reserved' WHERE id = ? AND status = 'active'").run(mandateId);
    if (changed.changes !== 1) {
      return {
        kind: 'blocked' as const, reasons: ['MANDATE_NOT_ACTIVE'],
        approvedTotal: approved.total, currentTotal: quote.total,
      };
    }
    insertQuote(db, quote);
    const order: Order = {
      id: randomUUID(), mandateId, quoteId: quote.id, status: 'created', amount: quote.total,
      refunded: 0, payId: null, simulated, createdAt: date.toISOString(), replacement,
    };
    const attemptId = randomUUID();
    db.prepare(`
      INSERT INTO orders (id, mandate_id, quote_id, status, amount, simulated, created_at, replacement)
      VALUES (@id, @mandateId, @quoteId, @status, @amount, @simulated, @createdAt, @replacement)
    `).run({ ...order, simulated: Number(simulated), replacement: replacement ? JSON.stringify(replacement) : null });
    db.prepare(`
      INSERT INTO payment_attempts (id, order_id, merchant_payment_id, status, created_at)
      VALUES (?, ?, ?, 'created', ?)
    `).run(attemptId, order.id, attemptId, order.createdAt);
    log('purchase_guard', 'system', { mandateId, orderId: order.id, quoteId: quote.id },
      { allow: true, reasons: [], hash: quote.hash });
    if (replacement) {
      log('purchase_alternative_selected', 'system', {
        mandateId, orderId: order.id, quoteId: quote.id, originalQuoteId: approved.id,
      }, { ...replacement, criterion: 'total_then_delivery_eta', previousTotal: approved.total, selectedTotal: quote.total });
    }
    return { kind: 'reserved' as const, order, attemptId };
  });

  const savePayId = db.transaction((orderId: string, payId: string) => {
    db.prepare('UPDATE orders SET pay_id = ? WHERE id = ?').run(payId, orderId);
    db.prepare('UPDATE payment_attempts SET pay_id = ? WHERE order_id = ?').run(payId, orderId);
  });

  const applyStatus = db.transaction((orderId: string, payId: string | null, payment: PaymentStatus | null) => {
    const order = getOrder(orderId);
    if (order.status === 'failed' || order.status === 'refunded') return order;
    const currency = readQuote(db, order.quoteId).currency;
    const verified = payment && payment.amount === order.amount && payment.currency === currency ? payment : null;
    const status = verified?.status ?? 'unknown';
    const refundState = status === 'refund_pending' || status === 'partially_refunded' || status === 'refunded';
    const captured = ['paid', 'refund_pending', 'partially_refunded'].includes(order.status);
    // Refund notifications can advance a captured order. Stale capture states cannot roll it back.
    if (captured && !refundState) return order;
    if (refundState && !captured) return order;
    let refunded = order.refunded;
    if (status === 'partially_refunded' || status === 'refunded') {
      const returned = verified?.returnedAmount;
      if (returned === undefined || returned < refunded || returned > order.amount
        || (status === 'refunded' ? returned !== order.amount : returned <= 0 || returned >= order.amount)) return order;
      refunded = returned;
    }
    if (status === order.status && refunded === order.refunded) return order;
    db.prepare('UPDATE orders SET status = ?, refunded = ?, pay_id = COALESCE(?, pay_id) WHERE id = ?')
      .run(status, refunded, payId, orderId);
    db.prepare('UPDATE payment_attempts SET status = ?, pay_id = COALESCE(?, pay_id) WHERE order_id = ?')
      .run(status, payId, orderId);
    const mandateStatus = status === 'paid' ? 'used' : status === 'failed' ? 'closed' : null;
    if (mandateStatus) {
      db.prepare("UPDATE mandates SET status = ? WHERE id = ? AND status = 'reserved'")
        .run(mandateStatus, order.mandateId);
    }
    log('payment_status', 'system', { orderId, mandateId: order.mandateId }, { status, simulated });
    return getOrder(orderId);
  });

  async function readStatus(payId: string): Promise<PaymentStatus | null> {
    try {
      return await adapter.getStatus(payId);
    } catch {
      return null;
    }
  }

  return {
    getOrder,
    async purchase(mandateId: string, quoteId: string) {
      const result = reserve.immediate(mandateId, quoteId);
      if (result.kind !== 'reserved') return result;
      const { order, attemptId } = result;
      let payId: string;
      try {
        ({ payId } = await adapter.charge({ amount: order.amount, merchantPaymentId: attemptId }));
      } catch {
        return { kind: 'charged' as const, order: applyStatus.immediate(order.id, null, null) };
      }
      // Persist the provider ID before reading status, so a later refresh can recover.
      savePayId.immediate(order.id, payId);
      return { kind: 'charged' as const, order: applyStatus.immediate(order.id, payId, await readStatus(payId)) };
    },
    async refresh(orderId: string) {
      const order = getOrder(orderId);
      if (!order.payId || order.simulated !== simulated || order.status === 'failed' || order.status === 'refunded') return order;
      return applyStatus.immediate(orderId, order.payId, await readStatus(order.payId));
    },
    async reconcile(payId: string) {
      const row = db.prepare('SELECT id FROM orders WHERE pay_id = ? AND simulated = ?')
        .get(payId, Number(simulated)) as { id: string } | undefined;
      if (row) applyStatus.immediate(row.id, payId, await readStatus(payId));
    },
  };
}
