import { approvalTermsSchema } from '@ipove/shared';
import type { QuotePreview } from '@ipove/shared';
import type { Database } from 'better-sqlite3';
import { createSessionStore } from '../agent/sessions.js';
import { cityKey } from '../catalog/delivery.js';
import { readCatalog } from '../catalog/repository.js';
import { rankCatalog } from '../catalog/search.js';
import { ApiError } from '../routes/errors.js';
import { createQuote } from './quotes.js';

export function readChatQuote(db: Database, quoteId: string) {
  const row = db.prepare(`
    SELECT chat_session_id AS sessionId, chat_revision AS revision, chat_terms AS terms
    FROM quotes WHERE id = ? AND chat_session_id IS NOT NULL
  `).get(quoteId) as { sessionId: string; revision: number; terms: string | null } | undefined;
  if (!row) return null;
  return { ...row, terms: row.terms ? approvalTermsSchema.parse(JSON.parse(row.terms)) : null };
}

type Input = { sessionId: string; revision: number; offerId: string; city: string; qty: number };

export function createChatQuote(db: Database, input: Input, now: Date): QuotePreview {
  return db.transaction(() => {
    const { requirements, revision, purchaseRequested } = createSessionStore(db).read(input.sessionId);
    if (!requirements || revision !== input.revision || (!requirements.category && !requirements.query)
      || (requirements.deadline !== null && requirements.city === null)) {
      throw new ApiError(409, 'CHAT_SESSION_CHANGED', 'ძიების პირობები განახლდა. ხელახლა მოძებნე შეთავაზება.');
    }
    if (input.qty !== requirements.qty || (requirements.city && cityKey(requirements.city) !== cityKey(input.city))) {
      throw new ApiError(409, 'REQUIREMENTS_MISMATCH', 'შეთავაზება ძიების პირობებს არ ემთხვევა.');
    }
    const entries = readCatalog(db).filter(item => item.offer.id === input.offerId);
    if (!rankCatalog(entries, { ...requirements, city: input.city }, now).best) {
      throw new ApiError(409, 'OFFER_NO_LONGER_MATCHES', 'შეთავაზება პირობებს აღარ აკმაყოფილებს.');
    }
    const quote = createQuote(db, input.offerId, input.qty, input.city, now, {
      checkoutOnly: true,
      chat: { sessionId: input.sessionId, revision, purchaseRequested, deadline: requirements.deadline },
    });
    return { quote, terms: readChatQuote(db, quote.id)?.terms ?? null };
  }).immediate();
}
