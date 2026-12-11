import { z } from 'zod';

export const moneySchema = z.int().nonnegative();
const quantitySchema = z.int().positive();
const countSchema = z.int().nonnegative().nullable();
const attributesSchema = z.record(z.string(), z.string());
const categorySchema = z.enum(['headphones', 'kitchen', 'cosmetics', 'electronics']);
const currencySchema = z.literal('GEL');

export const productSchema = z.object({
  id: z.string(),
  category: categorySchema,
  brand: z.string(),
  model: z.string(),
  gtin: z.string().nullable(),
  attrs: attributesSchema,
});

export const deliverySchema = z.object({
  city: z.string(),
  fee: moneySchema,
  etaDays: countSchema,
  verified: z.boolean(),
});

export const offerSchema = z.object({
  id: z.string(),
  productId: z.string(),
  storeId: z.string(),
  sku: z.string(),
  title: z.string(),
  description: z.string(),
  price: moneySchema,
  stock: countSchema,
  warrantyMonths: countSchema,
  deliveries: z.array(deliverySchema),
  url: z.string(),
  source: z.string(),
  fetchedAt: z.string(),
  canCheckout: z.boolean(),
});

export const requirementsSchema = z.object({
  category: categorySchema.nullable(),
  query: z.string(),
  qty: quantitySchema,
  maxTotal: moneySchema.nullable(),
  city: z.string().nullable(),
  deadline: z.string().nullable(),
  must: attributesSchema,
  prefer: attributesSchema,
});

export const quoteSchema = z.object({
  id: z.string(),
  offerId: z.string(),
  productId: z.string(),
  storeId: z.string(),
  sku: z.string(),
  qty: quantitySchema,
  unitPrice: moneySchema,
  delivery: moneySchema,
  total: moneySchema,
  currency: currencySchema,
  city: z.string(),
  etaDays: countSchema,
  expiresAt: z.string(),
  hash: z.string(),
});

export const mandateSchema = z.object({
  id: z.string(),
  userId: z.literal('demo'),
  productRules: z.object({
    category: z.string(),
    brand: z.string().optional(),
    model: z.string().optional(),
    attrs: attributesSchema,
  }),
  stores: z.array(z.string()),
  qty: quantitySchema,
  maxTotal: moneySchema,
  currency: currencySchema,
  city: z.string(),
  deadline: z.string().nullable(),
  expiresAt: z.string(),
  status: z.enum(['active', 'reserved', 'used', 'closed', 'revoked']),
});

export const orderStatusSchema = z.enum([
  'created',
  'pending',
  'needs_action',
  'paid',
  'failed',
  'unknown',
  'refund_pending',
  'partially_refunded',
  'refunded',
]);

export const approvalTermsSchema = mandateSchema.omit({ id: true, userId: true, status: true });
export const quotePreviewSchema = z.object({ quote: quoteSchema, terms: approvalTermsSchema.nullable() });

export const purchaseBlockedSchema = z.object({
  blocked: z.literal(true),
  simulated: z.boolean(),
  requiresApproval: z.literal(true),
  reasons: z.array(z.string()).min(1),
  approvedTotal: moneySchema,
  currentTotal: moneySchema.nullable(),
});

export const purchaseReplacementSchema = z.object({
  originalOfferId: z.string(),
  offerId: z.string(),
  storeId: z.string(),
  reasons: z.array(z.string()).min(1),
});

export const orderSchema = z.object({
  id: z.string(),
  mandateId: z.string(),
  quoteId: z.string(),
  status: orderStatusSchema,
  payId: z.string().nullable(),
  amount: moneySchema,
  refunded: moneySchema,
  simulated: z.boolean(),
  createdAt: z.string(),
  replacement: purchaseReplacementSchema.optional(),
});
