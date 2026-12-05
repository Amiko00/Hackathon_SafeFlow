import type { Database } from 'better-sqlite3';

type AuditValue = string | number | boolean | null | AuditValue[] | AuditFields;
type AuditFields = { [key: string]: AuditValue };

function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  return /token|apikey|secret|password|authorization|cookie|recid|card|cvv|cvc|expiry/.test(normalized)
    || ['pan', 'key', 'pin', 'pwd', 'credentials', 'expirationdate'].includes(normalized);
}

function redact(value: AuditValue): AuditValue {
  if (Array.isArray(value)) return value.map(redact);
  if (value === null || typeof value !== 'object') return value;

  return Object.fromEntries(Object.entries(value).map(([key, child]) => [
    key,
    isSensitiveKey(key) ? '[REDACTED]' : redact(child),
  ]));
}

export function createAuditLogger(db: Database) {
  const insert = db.prepare(`
    INSERT INTO audit_events (event, actor, refs, data, created_at)
    VALUES (?, ?, ?, ?, ?)
  `);

  // Event and actor are application labels. Put structured details in refs and data.
  return function log(event: string, actor: string, refs: AuditFields, data: AuditFields): void {
    insert.run(event, actor, JSON.stringify(redact(refs)), JSON.stringify(redact(data)), new Date().toISOString());
  };
}
