import type { PaymentAdapter, PaymentStatus } from './PaymentAdapter.js';

export const simulatorOutcomes = ['success', 'declined', 'needs_action', 'timeout_after_charge', 'pending'] as const;
type Outcome = typeof simulatorOutcomes[number];

export class SimulatorAdapter implements PaymentAdapter {
  private nextOutcome: Outcome = 'success';
  private readonly payments = new Map<string, PaymentStatus & { refunded: number }>();

  setNextOutcome(outcome: Outcome): void {
    this.nextOutcome = outcome;
  }

  getNextOutcome(): Outcome {
    return this.nextOutcome;
  }

  async enroll({ merchantPaymentId, amount }: Parameters<PaymentAdapter['enroll']>[0]) {
    const payId = `sim-enroll-${merchantPaymentId}`;
    this.payments.set(payId, { status: 'paid', amount, currency: 'GEL', refunded: 0 });
    return { url: `https://simulator.example/enroll/${payId}`, payId };
  }

  async charge({ amount, merchantPaymentId }: Parameters<PaymentAdapter['charge']>[0]) {
    const outcome = this.nextOutcome;
    this.nextOutcome = 'success';
    const payId = `sim-${merchantPaymentId}`;
    const status = outcome === 'success' || outcome === 'timeout_after_charge' ? 'paid'
      : outcome === 'declined' ? 'failed' : outcome;
    this.payments.set(payId, { status, amount, currency: 'GEL', refunded: 0 });
    if (outcome === 'timeout_after_charge') throw new Error('Simulated lost charge response');
    return { payId };
  }

  async getStatus(payId: string): Promise<PaymentStatus> {
    const payment = this.payments.get(payId);
    if (!payment) throw new Error('Simulated payment not found');
    return { status: payment.status, amount: payment.amount, currency: payment.currency };
  }

  async refund(payId: string, amount: number): Promise<void> {
    const payment = this.payments.get(payId);
    if (!payment || payment.status !== 'paid' || !Number.isSafeInteger(amount)
      || amount <= 0 || amount > payment.amount - payment.refunded) {
      throw new Error('Invalid simulated refund');
    }
    payment.refunded += amount;
  }
}
