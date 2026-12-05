import { z } from 'zod';
import type { PaymentAdapter, PaymentStatus } from './PaymentAdapter.js';
import { ApiError } from '../routes/errors.js';

export const enrollmentAmount = 10;
const text = z.string().trim().min(1);
const tokenResponse = z.object({ access_token: text, token_type: z.literal('Bearer'), expires_in: z.int().positive() });
const paymentId = z.object({ payId: text });
const enrollment = paymentId.extend({
  links: z.array(z.object({ rel: z.string(), uri: z.url({ protocol: /^https$/ }) })),
  recId: text.nullish(),
});
const details = paymentId.extend({
  status: text, currency: text, amount: z.number(), returnedAmount: z.number().nullish(),
  recurringCard: z.object({ recId: text.nullish() }).nullish(),
});

const statuses = new Map<string, PaymentStatus['status']>([
  ['Created', 'pending'], ['Processing', 'pending'], ['PaymentCompletionProcessing', 'pending'],
  ['Succeeded', 'paid'], ['Failed', 'failed'], ['Expired', 'failed'], ['WaitingConfirm', 'needs_action'],
  ['CancelPaymentProcessing', 'refund_pending'], ['PartialReturned', 'partially_refunded'], ['Returned', 'refunded'],
]);

export type TbcOptions = {
  baseUrl: string;
  publicBaseUrl: string;
  apiKey: string;
  clientId: string;
  clientSecret: string;
  maxCharge: number;
};

function httpsBase(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('TBC and public base URLs must use HTTPS');
  }
  return url;
}

function toTetri(value: number): number {
  const [whole, fraction = ''] = String(value).split('.');
  if (!/^\d+$/.test(whole) || !/^\d{0,2}$/.test(fraction)) throw new Error('Invalid TBC amount');
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(amount)) throw new Error('Invalid TBC amount');
  return amount;
}

export class TbcAdapter implements PaymentAdapter {
  private readonly base: string;
  private readonly publicBase: URL;
  private token?: { value: string; refreshAt: number };
  private tokenRequest?: Promise<string>;

  constructor(
    private readonly options: TbcOptions,
    private readonly savedCard: () => string | null,
    private readonly fetcher: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {
    this.base = httpsBase(options.baseUrl).href.replace(/\/+$/, '');
    this.publicBase = httpsBase(options.publicBaseUrl);
  }

  private async send(path: string, init: RequestInit): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('apikey', this.options.apiKey);
    headers.set('accept', 'application/json');
    const response = await this.fetcher(this.base + path, {
      ...init, headers, signal: AbortSignal.timeout(15_000), redirect: 'error',
    });
    if (!response.ok) throw new Error(`TBC request failed (HTTP ${response.status})`);
    return response;
  }

  private async fetchToken(): Promise<string> {
    const startedAt = this.now();
    const response = await this.send('/tpay/access-token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.options.clientId, client_secret: this.options.clientSecret }),
    });
    const token = tokenResponse.parse(await response.json());
    const lifetime = token.expires_in * 1000;
    this.token = { value: token.access_token, refreshAt: startedAt + lifetime - Math.min(30_000, lifetime / 10) };
    return token.access_token;
  }

  async authenticate(): Promise<void> {
    await this.accessToken();
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.now() < this.token.refreshAt) return this.token.value;
    this.tokenRequest ??= this.fetchToken().finally(() => { this.tokenRequest = undefined; });
    return this.tokenRequest;
  }

  private async paymentRequest(path: string, body?: object): Promise<Response> {
    const token = await this.accessToken();
    const headers = new Headers({ authorization: `Bearer ${token}` });
    if (body !== undefined) headers.set('content-type', 'application/json');
    return this.send(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  private checkAmount(amount: number): void {
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > this.options.maxCharge) {
      throw new ApiError(422, 'TBC_CHARGE_LIMIT', `TBC გადახდის ლიმიტია ${this.options.maxCharge} თეთრი.`);
    }
  }

  validateCharge(amount: number): void {
    this.checkAmount(amount);
    if (!this.savedCard()) throw new ApiError(409, 'CARD_NOT_SAVED', 'ჯერ დაადასტურეთ ბარათის შენახვა.');
  }

  async enroll({ merchantPaymentId, amount }: Parameters<PaymentAdapter['enroll']>[0]) {
    this.checkAmount(amount);
    const response = await this.paymentRequest('/tpay/payments', {
      amount: { currency: 'GEL', total: amount / 100 },
      returnurl: new URL('/', this.publicBase).href,
      callbackUrl: new URL('/api/payments/callback', this.publicBase).href,
      saveCard: true,
      merchantPaymentId,
    });
    const payment = enrollment.parse(await response.json());
    const approval = payment.links.find(link => link.rel === 'approval_url');
    if (!approval) throw new Error('TBC enrollment approval URL is missing');
    return { payId: payment.payId, url: approval.uri, recId: payment.recId ?? undefined };
  }

  async charge({ amount, merchantPaymentId }: Parameters<PaymentAdapter['charge']>[0]) {
    this.checkAmount(amount);
    const recId = this.savedCard();
    if (!recId) throw new ApiError(409, 'CARD_NOT_SAVED', 'ჯერ დაადასტურეთ ბარათის შენახვა.');
    const response = await this.paymentRequest('/tpay/payments/execution', {
      recId, money: { amount: amount / 100, currency: 'GEL' },
      initiator: 'merchant', merchantPaymentId, preAuth: false,
    });
    return paymentId.parse(await response.json());
  }

  async getStatus(payId: string): Promise<PaymentStatus> {
    const response = await this.paymentRequest(`/tpay/payments/${encodeURIComponent(payId)}`);
    const payment = details.parse(await response.json());
    if (payment.payId !== payId) throw new Error('TBC returned a different payment ID');
    return {
      status: statuses.get(payment.status) ?? 'unknown',
      amount: toTetri(payment.amount),
      currency: payment.currency,
      returnedAmount: payment.returnedAmount == null ? undefined : toTetri(payment.returnedAmount),
      recId: payment.recurringCard?.recId ?? undefined,
    };
  }

  async refund(payId: string, amount: number): Promise<void> {
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Invalid refund amount');
    await this.paymentRequest(`/tpay/payments/${encodeURIComponent(payId)}/cancel`, { amount: amount / 100 });
  }
}
