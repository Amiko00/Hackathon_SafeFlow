import type { Requirements } from '@ipove/shared';
import type { Database } from 'better-sqlite3';
import { explainRecommendation } from './explanation.js';
import type { LlmClient } from './llm.js';
import { parseRequirements } from './requirements.js';
import { explainRejections, searchOffers } from './search.js';
import type { CatalogConnector } from './search.js';
import { createSessionStore } from './sessions.js';

function missingRequirement(requirements: Requirements) {
  if (requirements.category === null && !requirements.query) {
    return { code: 'PRODUCT_REQUIRED', question: 'რომელ პროდუქტს ეძებ?' };
  }
  if (requirements.deadline !== null && requirements.city === null) {
    return { code: 'CITY_REQUIRED', question: 'რომელ ქალაქში გჭირდება მიწოდება?' };
  }
  return null;
}

export function createShoppingAgent(
  db: Database, llm: LlmClient, connect: CatalogConnector, now = () => new Date(),
) {
  const sessions = createSessionStore(db);
  return {
    async chat(sessionId: string, message: string) {
      const date = now();
      const snapshot = sessions.read(sessionId);
      const requirements = await parseRequirements(llm, message, snapshot.requirements, date);
      const missing = missingRequirement(requirements);
      if (missing) {
        sessions.save(sessionId, requirements, true, snapshot, date);
        if (!snapshot.asked) return { kind: 'question' as const, question: missing.question, requirements };
        const explanation = missing.code === 'CITY_REQUIRED'
          ? 'ქალაქის გარეშე მითითებულ ვადაში მიწოდებას ვერ შევამოწმებ.'
          : 'ძიებისთვის პროდუქტის დასახელება მჭირდება.';
        return {
          kind: 'results' as const, requirements, best: null, alternative: null,
          bestNonCheckout: null, preferencesRelaxed: false, explanation,
          reasons: [{ code: missing.code, message: explanation }],
        };
      }

      const { best, alternative, bestNonCheckout, rejected, preferencesRelaxed } = await searchOffers(connect, requirements);
      const reasons = best ? [{
        code: 'CATALOG_MATCH', message: 'შეთავაზება აკმაყოფილებს სავალდებულო პირობებს.',
      }] : explainRejections(rejected);
      if (preferencesRelaxed) reasons.push({
        code: 'PREFERENCES_RELAXED', message: 'სასურველი პირობების გათვალისწინებით შეთავაზება ვერ მოიძებნა.',
      });
      const explanation = best ? await explainRecommendation(llm, best, alternative)
        : reasons.map(reason => reason.message).join(' ');
      sessions.save(sessionId, requirements, false, snapshot, date);
      return {
        kind: 'results' as const, requirements, best, alternative, bestNonCheckout,
        preferencesRelaxed, reasons, explanation,
      };
    },
  };
}

export type ShoppingAgent = ReturnType<typeof createShoppingAgent>;
