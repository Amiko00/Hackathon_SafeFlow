import type { AuditEntry } from '../api/contracts';
import { Simulation } from '../components/Checkout';
import { statusNames, timestamp } from '../labels';

const titles: Record<AuditEntry['kind'], string> = {
  approval: 'შესყიდვა დადასტურდა', cancel: 'შესყიდვა გაუქმდა',
  order: 'შეკვეთის სტატუსი', card: 'სატესტო ბარათი შენახულია',
};

export function History({ events, simulated, onOrder }: {
  events: AuditEntry[] | null; simulated: boolean; onOrder: (id: string) => void;
}) {
  return (
    <section className="panel history" aria-labelledby="history-heading">
      <div className="section-top"><h1 id="history-heading">აქტივობის ისტორია</h1>{simulated && <Simulation />}</div>
      {events === null && <p role="status" className="muted">ისტორია იტვირთება…</p>}
      {events?.length === 0 && <p className="muted">ისტორიაში ჯერ ჩანაწერები არ არის.</p>}
      {events && events.length > 0 && (
        <ul className="timeline">
          {events.map(event => (
            <li key={event.id}>
              <div><strong>{titles[event.kind]}</strong>{event.status && <p>{statusNames[event.status]}</p>}
                <time dateTime={event.createdAt}>{timestamp(event.createdAt)}</time></div>
              {event.simulated && !simulated && <Simulation />}
              {event.orderId && <button className="text-button" type="button" onClick={() => onOrder(event.orderId!)}>შეკვეთის ნახვა ↗</button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
