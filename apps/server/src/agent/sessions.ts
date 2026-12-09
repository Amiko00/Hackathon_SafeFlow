import { requirementsSchema } from '@ipove/shared';
import type { Requirements } from '@ipove/shared';
import type { Database } from 'better-sqlite3';
import { ApiError } from '../routes/errors.js';

export function createSessionStore(db: Database) {
  const read = db.prepare(`
    SELECT requirements, chat_clarification_asked AS asked, chat_revision AS revision,
      chat_purchase_requested AS purchaseRequested FROM sessions WHERE id = ?
  `);
  const write = db.prepare(`
    INSERT INTO sessions (id, requirements, chat_clarification_asked, created_at, chat_revision, chat_purchase_requested)
    VALUES (@id, @requirements, @asked, @date, 1, @purchaseRequested)
    ON CONFLICT (id) DO UPDATE SET requirements = excluded.requirements,
      chat_clarification_asked = excluded.chat_clarification_asked,
      chat_revision = sessions.chat_revision + 1,
      chat_purchase_requested = excluded.chat_purchase_requested
    WHERE sessions.chat_revision = @previousRevision
  `);
  return {
    read(id: string) {
      const row = read.get(id) as {
        requirements: string | null; asked: number; revision: number; purchaseRequested: number;
      } | undefined;
      return {
        requirements: row?.requirements ? requirementsSchema.parse(JSON.parse(row.requirements)) : null,
        asked: row?.asked === 1, revision: row?.revision ?? 0, purchaseRequested: row?.purchaseRequested === 1,
      };
    },
    save(id: string, requirements: Requirements, asked: boolean, purchaseRequested: boolean, previousRevision: number, now: Date) {
      const result = write.run({
        id, requirements: JSON.stringify(requirements), asked: Number(asked), date: now.toISOString(),
        previousRevision, purchaseRequested: Number(purchaseRequested),
      });
      if (!result.changes) throw new ApiError(409, 'CHAT_SESSION_CHANGED', 'საუბარი განახლდა. სცადე ხელახლა.');
      return previousRevision + 1;
    },
  };
}
