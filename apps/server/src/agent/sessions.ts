import { requirementsSchema } from '@ipove/shared';
import type { Requirements } from '@ipove/shared';
import type { Database } from 'better-sqlite3';
import { ApiError } from '../routes/errors.js';

export function createSessionStore(db: Database) {
  const read = db.prepare('SELECT requirements, chat_clarification_asked AS asked FROM sessions WHERE id = ?');
  const write = db.prepare(`
    INSERT INTO sessions (id, requirements, chat_clarification_asked, created_at)
    VALUES (@id, @requirements, @asked, @date)
    ON CONFLICT (id) DO UPDATE SET requirements = excluded.requirements,
      chat_clarification_asked = excluded.chat_clarification_asked
    WHERE sessions.requirements IS @previous AND sessions.chat_clarification_asked = @previousAsked
  `);
  return {
    read(id: string) {
      const row = read.get(id) as { requirements: string | null; asked: number } | undefined;
      const raw = row?.requirements ?? null;
      return { requirements: raw === null ? null : requirementsSchema.parse(JSON.parse(raw)), raw, asked: row?.asked ?? 0 };
    },
    save(id: string, requirements: Requirements, asked: boolean, snapshot: { raw: string | null; asked: number }, now: Date) {
      const result = write.run({
        id, requirements: JSON.stringify(requirements), asked: Number(asked), date: now.toISOString(),
        previous: snapshot.raw, previousAsked: snapshot.asked,
      });
      if (!result.changes) throw new ApiError(409, 'CHAT_SESSION_CHANGED', 'საუბარი განახლდა. სცადე ხელახლა.');
    },
  };
}
