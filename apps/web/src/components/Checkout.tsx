import type { Order, Product } from '@ipove/shared';
import type { Approval, OfferChoice } from '../api/contracts';
import { attributeNames, categoryNames, money, statusNames, storeName, timestamp } from '../labels';

export function Simulation() {
  return <span className="simulation"><span aria-hidden="true" />სიმულაცია</span>;
}

export function OfferCard({ choice, featured, busy, onSelect }: {
  choice: OfferChoice; featured: boolean; busy: boolean; onSelect: () => void;
}) {
  const { offer, product, delivery, total, reason } = choice;
  const eta = delivery.verified && delivery.etaDays !== null ? `${delivery.etaDays} დღეში` : 'დაუდასტურებელი';
  return (
    <article className={`offer-card ${featured ? 'featured' : ''}`}>
      {featured && product.category === 'headphones' && (
        <img className="offer-image" src="/images/headphones.webp" alt="" />
      )}
      <div className="offer-copy">
        <div className="offer-top">
          <span className="store-label">{storeName(offer.storeId)}</span>
          <strong className="price">{money(total)}</strong>
        </div>
        <h3>{offer.title}</h3>
        <span className="muted small">ჯამი მიწოდების ჩათვლით</span>
        <dl className="offer-facts">
          <div><dt>მიწოდება</dt><dd>{eta}</dd></div>
          <div><dt>გარანტია</dt><dd>{offer.warrantyMonths === null ? 'დაუდასტურებელი' : `${offer.warrantyMonths} თვე`}</dd></div>
        </dl>
        <p className="offer-reason">{reason}</p>
        <div className="offer-source">სატესტო მონაცემები · {timestamp(offer.fetchedAt)}</div>
        {offer.canCheckout ? (
          <button className="button button-primary" type="button" onClick={onSelect} disabled={busy}>
            პირობების ნახვა <span aria-hidden="true">↗</span>
          </button>
        ) : <p className="unavailable">შეძენა მიუწვდომელია</p>}
      </div>
    </article>
  );
}

export function ApprovalCard({ approval, busy, onConfirm, onCancel }: {
  approval: Approval; busy: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  const { mandate, quote } = approval;
  const { productRules: rules } = mandate;
  return (
    <section className="panel checkout" aria-labelledby="approval-heading">
      <div className="section-top"><h2 id="approval-heading">შესყიდვის პირობები</h2><Simulation /></div>
      <h3>{[rules.brand, rules.model].filter(Boolean).join(' ')}</h3>
      <p className="muted">{categoryNames[rules.category as Product['category']] ?? rules.category}
        {Object.entries(rules.attrs).map(([key, value]) => <span key={key}> · {attributeNames[key] ?? key} {value}</span>)}
      </p>
      <dl className="checkout-facts">
        <div><dt>რაოდენობა</dt><dd>{mandate.qty}</dd></div>
        <div><dt>მაღაზიები</dt><dd>{mandate.stores.map(storeName).join(', ')}</dd></div>
        <div><dt>მიწოდების ქალაქი</dt><dd>{mandate.city}</dd></div>
        <div><dt>მიწოდების ბოლო ვადა</dt><dd>{mandate.deadline ? timestamp(mandate.deadline) : 'არ არის მითითებული'}</dd></div>
        <div><dt>ბიუჯეტის ზედა ზღვარი</dt><dd>{money(mandate.maxTotal)}</dd></div>
        <div><dt>თანხმობის ვადა</dt><dd>{timestamp(mandate.expiresAt)}</dd></div>
      </dl>
      <div className="checkout-total"><span>ჯამი მიწოდებით</span><strong>{money(quote.total)}</strong></div>
      <div className="action-row">
        <button className="button button-primary" type="button" disabled={busy} onClick={onConfirm}>ვადასტურებ</button>
        <button className="button button-secondary" type="button" disabled={busy} onClick={onCancel}>გაუქმება</button>
      </div>
    </section>
  );
}

export function OrderCard({ order, busy, onRefresh }: { order: Order; busy: boolean; onRefresh: () => void }) {
  return (
    <section className="panel checkout order-card" aria-labelledby="order-heading">
      <div className="section-top"><h2 id="order-heading">შეკვეთის სტატუსი</h2>{order.simulated && <Simulation />}</div>
      <p className={`order-state ${order.status === 'paid' ? 'complete' : ''}`} role="status">
        <span aria-hidden="true">{order.status === 'paid' ? '✓' : '•'}</span> {statusNames[order.status]}
      </p>
      <div className="checkout-total"><span>შეკვეთის თანხა</span><strong>{money(order.amount)}</strong></div>
      {order.refunded > 0 && <p>დაბრუნებული თანხა {money(order.refunded)}</p>}
      <button className="button button-secondary" type="button" onClick={onRefresh} disabled={busy}>სტატუსის განახლება</button>
    </section>
  );
}
