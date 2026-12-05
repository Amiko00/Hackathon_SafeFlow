import type { Money } from '@ipove/shared';

export type PaymentStatus = {
  status: 'paid' | 'failed' | 'pending' | 'needs_action' | 'unknown';
  amount: Money;
  currency: string;
};

export interface PaymentAdapter {
  enroll(): Promise<{ url: string; payId: string }>;
  charge(input: { amount: Money; merchantPaymentId: string }): Promise<{ payId: string }>;
  getStatus(payId: string): Promise<PaymentStatus>;
  refund(payId: string, amount: Money): Promise<void>;
}
