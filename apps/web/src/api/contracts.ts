import type { Delivery, Mandate, Offer, Order, Product, Quote, Requirements } from '@ipove/shared';

export type OfferChoice = { offer: Offer; product: Product; delivery: Delivery; total: number; reason: string };
export type ChatReply =
  | { kind: 'question'; message: string }
  | { kind: 'results'; message: string; requirements: Requirements; offers: OfferChoice[] };

export type Approval = { quote: Quote; mandate: Mandate };
export type AuditEntry = {
  id: string;
  kind: 'approval' | 'cancel' | 'order' | 'card';
  createdAt: string;
  orderId?: string;
  status?: Order['status'];
};

export const simulatorOutcomes = ['success', 'declined', 'needs_action', 'timeout_after_charge', 'pending'] as const;
export type SimulatorOutcome = typeof simulatorOutcomes[number];

export interface ShoppingApi {
  chat(message: string): Promise<ChatReply>;
  prepareApproval(offerId: string, requirements: Requirements): Promise<Approval>;
  confirm(approvalId: string): Promise<Order>;
  cancel(approvalId: string): Promise<void>;
  order(id: string): Promise<Order>;
  history(): Promise<AuditEntry[]>;
  cardStatus(): Promise<boolean>;
  enrollCard(): Promise<void>;
  adminState(): Promise<{ offers: Offer[]; outcome: SimulatorOutcome }>;
  updateOffer(id: string, change: { price: number; stock: number; deliveryFee: number }): Promise<void>;
  setOutcome(outcome: SimulatorOutcome): Promise<void>;
}
