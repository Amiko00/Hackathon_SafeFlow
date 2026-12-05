import type { Money } from '@ipove/shared';

export type PaymentStatus = {
  status: 'paid' | 'failed' | 'pending' | 'needs_action' | 'unknown' | 'refund_pending' | 'partially_refunded' | 'refunded';
  amount: Money;
  currency: string;
  returnedAmount?: Money;
  recId?: string;
};

export interface PaymentAdapter {
  enroll(input: { merchantPaymentId: string; amount: Money }): Promise<{ url: string; payId: string; recId?: string }>;
  validateCharge?(amount: Money): void;
  charge(input: { amount: Money; merchantPaymentId: string }): Promise<{ payId: string }>;
  getStatus(payId: string): Promise<PaymentStatus>;
  refund(payId: string, amount: Money): Promise<void>;
}
