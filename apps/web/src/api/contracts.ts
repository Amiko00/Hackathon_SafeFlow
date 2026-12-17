import type { Delivery, Offer, Order, Product, PurchaseBlocked, QuotePreview, Requirements } from '@ipove/shared';

export type OfferChoice = { offer: Offer; product: Product; delivery: Delivery | null; total: number | null; reason: string };
export type ChatReply =
  | { kind: 'question'; message: string }
  | {
    kind: 'results'; message: string; requirements: Requirements; offers: OfferChoice[];
    purchaseRequested: boolean; revision: number;
  };

export type SearchReply = Extract<ChatReply, { kind: 'results' }>;
export type PaymentMode = 'sim' | 'tbc';
export type AuditEntry = {
  id: string;
  kind: 'approval' | 'cancel' | 'order' | 'card';
  createdAt: string;
  orderId?: string;
  status?: Order['status'];
  simulated?: boolean;
};

export const simulatorOutcomes = ['success', 'declined', 'needs_action', 'timeout_after_charge', 'pending'] as const;
export type SimulatorOutcome = typeof simulatorOutcomes[number];

export interface ShoppingApi {
  paymentMode(): Promise<PaymentMode>;
  chat(message: string): Promise<ChatReply>;
  prepareQuote(choice: OfferChoice, results: SearchReply): Promise<QuotePreview>;
  confirm(quoteId: string): Promise<Order | PurchaseBlocked>;
  cancel(quoteId: string): Promise<void>;
  order(id: string): Promise<Order>;
  refreshOrder(id: string, signal?: AbortSignal): Promise<Order>;
  history(): Promise<AuditEntry[]>;
  cardStatus(): Promise<boolean>;
  enrollCard(): Promise<{ url: string; simulated: boolean }>;
  adminState(): Promise<{ offers: Offer[]; outcome: SimulatorOutcome }>;
  updateOffer(id: string, change: { price: number; stock: number; deliveryFee: number }): Promise<void>;
  setOutcome(outcome: SimulatorOutcome): Promise<void>;
}
