import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { PaymentAdapter, PaymentStatus } from '../payments/PaymentAdapter.js';
import { enrollmentAmount } from '../payments/TbcAdapter.js';
import { ApiError } from '../routes/errors.js';

export function savedTbcCard(db: Database): string | null {
  return (db.prepare("SELECT rec_id FROM saved_cards WHERE user_id = 'demo' AND simulated = 0")
    .pluck().get() as string | null | undefined) ?? null;
}

type Enrollment = { sequence: number; status: string; amount: number; candidate: string | null };

export function createCardService(db: Database, adapter: PaymentAdapter, simulated: boolean, now: () => Date) {
  const sim = Number(simulated);

  const update = db.transaction((payId: string, payment: PaymentStatus) => {
    const row = db.prepare(`
      SELECT sequence, status, amount, candidate_rec_id AS candidate
      FROM card_enrollments WHERE pay_id = ? AND simulated = ?
    `).get(payId, sim) as Enrollment | undefined;
    if (!row || row.status !== 'pending') return;
    if (payment.amount !== row.amount || payment.currency !== 'GEL') return;
    if (payment.status === 'failed') {
      db.prepare("UPDATE card_enrollments SET status = 'failed', candidate_rec_id = NULL WHERE sequence = ?")
        .run(row.sequence);
      return;
    }
    const recId = payment.recId ?? row.candidate;
    if (payment.status !== 'paid' || (!simulated && !recId)) return;
    db.prepare("UPDATE card_enrollments SET status = 'paid', candidate_rec_id = NULL WHERE sequence = ?").run(row.sequence);
    db.prepare(`
      INSERT INTO saved_cards (user_id, simulated, pay_id, rec_id, created_at, enrollment_sequence)
      VALUES ('demo', ?, ?, ?, ?, ?)
      ON CONFLICT (user_id, simulated) DO UPDATE SET pay_id = excluded.pay_id,
        rec_id = excluded.rec_id, created_at = excluded.created_at, enrollment_sequence = excluded.enrollment_sequence
      WHERE excluded.enrollment_sequence > saved_cards.enrollment_sequence
    `).run(sim, payId, simulated ? null : recId, now().toISOString(), row.sequence);
  });

  async function reconcile(payId: string): Promise<boolean> {
    const exists = db.prepare('SELECT 1 FROM card_enrollments WHERE pay_id = ? AND simulated = ?').get(payId, sim);
    if (!exists) return false;
    let payment: PaymentStatus;
    try {
      payment = await adapter.getStatus(payId);
    } catch {
      return true;
    }
    update.immediate(payId, payment);
    return true;
  }

  return {
    async enroll() {
      const id = randomUUID();
      db.prepare(`
        INSERT INTO card_enrollments (merchant_payment_id, amount, simulated, status, created_at)
        VALUES (?, ?, ?, 'pending', ?)
      `).run(id, enrollmentAmount, sim, now().toISOString());
      let response: Awaited<ReturnType<PaymentAdapter['enroll']>>;
      try {
        response = await adapter.enroll({ merchantPaymentId: id, amount: enrollmentAmount });
      } catch (error) {
        db.prepare("UPDATE card_enrollments SET status = 'unknown' WHERE merchant_payment_id = ?").run(id);
        if (error instanceof ApiError) throw error;
        throw new ApiError(502, 'ENROLLMENT_UNKNOWN', 'ბარათის შენახვის შედეგი უცნობია.');
      }
      db.prepare('UPDATE card_enrollments SET pay_id = ?, candidate_rec_id = ? WHERE merchant_payment_id = ?')
        .run(response.payId, response.recId ?? null, id);
      await reconcile(response.payId);
      return { url: response.url, simulated };
    },
    async status() {
      const pending = db.prepare(`
        SELECT pay_id FROM card_enrollments
        WHERE simulated = ? AND status = 'pending' AND pay_id IS NOT NULL ORDER BY sequence DESC LIMIT 1
      `).pluck().get(sim) as string | undefined;
      if (pending) await reconcile(pending);
      const saved = simulated ? !!db.prepare("SELECT 1 FROM saved_cards WHERE user_id = 'demo' AND simulated = 1").get()
        : savedTbcCard(db) !== null;
      return { saved, simulated };
    },
    reconcile,
  };
}
