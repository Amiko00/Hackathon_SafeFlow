import type { z } from 'zod';
import type {
  deliverySchema,
  approvalTermsSchema,
  mandateSchema,
  moneySchema,
  offerSchema,
  orderSchema,
  orderStatusSchema,
  productSchema,
  purchaseBlockedSchema,
  purchaseReplacementSchema,
  quoteSchema,
  quotePreviewSchema,
  requirementsSchema,
} from './schemas.js';

export type Money = z.infer<typeof moneySchema>;
export type Product = z.infer<typeof productSchema>;
export type Delivery = z.infer<typeof deliverySchema>;
export type Offer = z.infer<typeof offerSchema>;
export type Requirements = z.infer<typeof requirementsSchema>;
export type Quote = z.infer<typeof quoteSchema>;
export type ApprovalTerms = z.infer<typeof approvalTermsSchema>;
export type QuotePreview = z.infer<typeof quotePreviewSchema>;
export type PurchaseBlocked = z.infer<typeof purchaseBlockedSchema>;
export type PurchaseReplacement = z.infer<typeof purchaseReplacementSchema>;
export type Mandate = z.infer<typeof mandateSchema>;
export type OrderStatus = z.infer<typeof orderStatusSchema>;
export type Order = z.infer<typeof orderSchema>;
