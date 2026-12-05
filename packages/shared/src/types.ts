import type { z } from 'zod';
import type {
  deliverySchema,
  mandateSchema,
  moneySchema,
  offerSchema,
  orderSchema,
  orderStatusSchema,
  productSchema,
  quoteSchema,
  requirementsSchema,
} from './schemas.js';

export type Money = z.infer<typeof moneySchema>;
export type Product = z.infer<typeof productSchema>;
export type Delivery = z.infer<typeof deliverySchema>;
export type Offer = z.infer<typeof offerSchema>;
export type Requirements = z.infer<typeof requirementsSchema>;
export type Quote = z.infer<typeof quoteSchema>;
export type Mandate = z.infer<typeof mandateSchema>;
export type OrderStatus = z.infer<typeof orderStatusSchema>;
export type Order = z.infer<typeof orderSchema>;
