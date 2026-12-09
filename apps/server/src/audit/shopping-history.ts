import { orderStatusSchema } from '@ipove/shared';
import type { Database } from 'better-sqlite3';

export function listShoppingActivity(db: Database, orderId?: string) {
  const rows = db.prepare(`
    SELECT a.id, a.event, a.created_at AS createdAt,
      COALESCE(json_extract(a.refs, '$.orderId'), o.id) AS orderId,
      o.simulated,
      json_extract(a.data, '$.status') AS status
    FROM audit_events a
    LEFT JOIN orders o ON o.mandate_id = json_extract(a.refs, '$.mandateId')
    WHERE a.event IN ('mandate_approved', 'mandate_revoked', 'payment_status')
      AND (? IS NULL OR COALESCE(json_extract(a.refs, '$.orderId'), o.id) = ?)
    ORDER BY a.id DESC LIMIT 100
  `).all(orderId ?? null, orderId ?? null) as {
    id: number; event: string; createdAt: string; orderId: string | null; status: unknown; simulated: number | null;
  }[];
  return rows.map(row => ({
    id: String(row.id), createdAt: row.createdAt, orderId: row.orderId ?? undefined,
    simulated: row.simulated === null ? undefined : row.simulated === 1,
    kind: row.event === 'mandate_approved' ? 'approval' : row.event === 'mandate_revoked' ? 'cancel' : 'order',
    status: orderStatusSchema.safeParse(row.status).data,
  }));
}
