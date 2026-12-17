import type { Order, Product, PurchaseBlocked, QuotePreview } from '@ipove/shared';
import type { OfferChoice } from '../api/contracts';
import { attributeNames, categoryNames, money, statusNames, storeName, timestamp } from '../labels';

export function Simulation() {
  return <span className="simulation"><span aria-hidden="true" />სიმულაცია</span>;
}

const guardReasons: Record<string, string> = {
  MANDATE_NOT_ACTIVE: 'თანხმობა აქტიური აღარ არის.',
  MANDATE_EXPIRED: 'თანხმობის ვადა ამოიწურა.',
  QUOTE_EXPIRED: 'შეთავაზების ფასის მოქმედების ვადა ამოიწურა.',
  QUOTE_HASH_MISMATCH: 'შეთავაზების პირობები ვერ დადასტურდა.',
  STORE_NOT_ALLOWED: 'მაღაზია თანხმობაში მითითებული არ არის.',
  CHECKOUT_UNSUPPORTED: 'ამ შეთავაზების შეძენა მიუწვდომელია.',
  PRODUCT_MISMATCH: 'პროდუქტი შეთანხმებულ პირობებს აღარ ემთხვევა.',
  QTY_MISMATCH: 'რაოდენობა შეთანხმებულ პირობებს აღარ ემთხვევა.',
  OUT_OF_STOCK: 'მოთხოვნილი რაოდენობა მარაგში აღარ არის.',
  STOCK_UNKNOWN: 'მარაგი დაუდასტურებელია.',
  PRICE_CHANGED: 'ფასი ან მიწოდების ღირებულება შეიცვალა.',
  OVER_LIMIT: 'ჯამური ღირებულება თანხმობის ზღვარს აჭარბებს.',
  CITY_MISMATCH: 'მიწოდების ქალაქი შეიცვალა.',
  DELIVERY_UNVERIFIED: 'მიწოდება დაუდასტურებელია.',
  TOO_LATE: 'შეთანხმებულ ვადაში მიწოდება ვერ დადასტურდა.',
};

export function PurchaseBlockedCard({ blocked, onStartAgain }: { blocked: PurchaseBlocked; onStartAgain: () => void }) {
  return (
    <section className="panel checkout" aria-labelledby="blocked-heading">
      <div className="section-top"><h2 id="blocked-heading">ახალი თანხმობაა საჭირო</h2>
        {blocked.simulated && <Simulation />}</div>
      <ul className="checkout-reasons">
        {blocked.reasons.map(reason => <li key={reason}>{guardReasons[reason] ?? 'შეთავაზება თანხმობის პირობებს აღარ ემთხვევა.'}</li>)}
      </ul>
      {blocked.currentTotal !== null && blocked.currentTotal !== blocked.approvedTotal && (
        <dl className="checkout-facts">
          <div><dt>დადასტურებული ჯამი</dt><dd>{money(blocked.approvedTotal)}</dd></div>
          <div><dt>მიმდინარე ჯამი</dt><dd>{money(blocked.currentTotal)}</dd></div>
        </dl>
      )}
      <p className="checkout-note">თანხა არ ჩამოჭრილა. განაახლე ძიება და გადაამოწმე ახალი პირობები.</p>
      <button className="button button-primary" type="button" onClick={onStartAgain}>მოთხოვნის განახლება</button>
    </section>
  );
}

export function OfferCard({ choice, featured, busy, onSelect }: {
  choice: OfferChoice; featured: boolean; busy: boolean; onSelect: () => void;
}) {
  const { offer, product, delivery, total, reason } = choice;
  const eta = delivery?.verified && delivery.etaDays !== null ? `${delivery.etaDays} დღეში` : 'დაუდასტურებელი';
  return (
    <article className={`offer-card ${featured ? 'featured' : ''}`}>
      {featured && product.category === 'headphones' && (
        <img className="offer-image" src="/images/headphones.webp" alt="" />
      )}
      <div className="offer-copy">
        <div className="offer-top">
          <span className="store-label">{storeName(offer.storeId)}</span>
          <strong className="price">{money(total ?? offer.price)}</strong>
        </div>
        <h3>{offer.title}</h3>
        <span className="muted small">{total === null ? 'პროდუქტის ფასი მიწოდების გარეშე' : 'ჯამი მიწოდების ჩათვლით'}</span>
        <dl className="offer-facts">
          <div><dt>მიწოდება</dt><dd>{eta}</dd></div>
          <div><dt>გარანტია</dt><dd>{offer.warrantyMonths === null ? 'დაუდასტურებელი' : `${offer.warrantyMonths} თვე`}</dd></div>
        </dl>
        <p className="offer-reason">{reason}</p>
        <div className="offer-source">{offer.source === 'test data' ? 'სატესტო მონაცემები' : offer.source} · {timestamp(offer.fetchedAt)}</div>
        {offer.canCheckout ? (
          <button className="button button-primary" type="button" onClick={onSelect} disabled={busy}>
            პირობების ნახვა <span aria-hidden="true">↗</span>
          </button>
        ) : <p className="unavailable">შეძენა მიუწვდომელია</p>}
      </div>
    </article>
  );
}

export function ApprovalCard({ preview, simulated, busy, onConfirm, onCancel }: {
  preview: QuotePreview; simulated: boolean; busy: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  const { terms, quote } = preview;
  const rules = terms?.productRules;
  return (
    <section className="panel checkout" aria-labelledby="approval-heading">
      <div className="section-top"><h2 id="approval-heading">{terms ? 'შესყიდვის პირობები' : 'შეთავაზების ფასი'}</h2>
        {simulated && <Simulation />}</div>
      {rules && <><h3>{[rules.brand, rules.model].filter(Boolean).join(' ')}</h3>
        <p className="muted">{categoryNames[rules.category as Product['category']] ?? rules.category}
        {Object.entries(rules.attrs).map(([key, value]) => <span key={key}> · {attributeNames[key] ?? key} {value}</span>)}
        </p></>}
      <dl className="checkout-facts">
        <div><dt>რაოდენობა</dt><dd>{quote.qty}</dd></div>
        <div><dt>მაღაზია</dt><dd>{storeName(quote.storeId)}</dd></div>
        <div><dt>მიწოდების ქალაქი</dt><dd>{quote.city}</dd></div>
        {terms && <>
          <div><dt>მიწოდების ბოლო ვადა</dt><dd>{terms.deadline ?? 'არ არის მითითებული'}</dd></div>
          <div><dt>თანხმობის ზედა ზღვარი</dt><dd>{money(terms.maxTotal)}</dd></div>
        </>}
        <div><dt>{terms ? 'თანხმობის ვადა' : 'ფასის მოქმედების ვადა'}</dt><dd>{timestamp(quote.expiresAt)}</dd></div>
      </dl>
      <div className="checkout-total"><span>ჯამი მიწოდებით</span><strong>{money(quote.total)}</strong></div>
      {terms === null && (
        <p className="checkout-note">ყიდვისთვის დაწერე მოთხოვნა სიტყვებით, მაგალითად: „მინდა … ყიდვა“.</p>
      )}
      <div className="action-row">
        {terms && <button className="button button-primary" type="button" disabled={busy} onClick={onConfirm}>ვადასტურებ</button>}
        <button className="button button-secondary" type="button" disabled={busy} onClick={onCancel}>
          {terms ? 'გაუქმება' : 'დახურვა'}
        </button>
      </div>
    </section>
  );
}

export function OrderCard({ order, busy, polling, onRefresh }: {
  order: Order; busy: boolean; polling: boolean; onRefresh: () => void;
}) {
  const statusNote = {
    failed: 'ახალი შესყიდვისთვის განაახლე ძიება და დაადასტურე პირობები.',
    needs_action: order.simulated
      ? 'სიმულირებული გადახდა დამატებით მოქმედებას ელოდება.'
      : 'გადაამოწმე ბანკის მიერ მოთხოვნილი მოქმედება, შემდეგ განაახლე სტატუსი.',
    pending: 'გადახდის დადასტურებას ველოდებით.',
    unknown: order.payId === null
      ? `ბანკის პასუხი დაიკარგა. თანხა შესაძლოა ჩამოჭრილი იყოს. ხელახლა ნუ გადაიხდი. შეკვეთის ნომერი: ${order.id}`
      : 'თანხა შესაძლოა ჩამოჭრილი იყოს. გადაამოწმე ამავე შეკვეთის სტატუსი.',
  } as Partial<Record<Order['status'], string>>;
  return (
    <section className="panel checkout order-card" aria-labelledby="order-heading">
      <div className="section-top"><h2 id="order-heading">შეკვეთის სტატუსი</h2>{order.simulated && <Simulation />}</div>
      <p className={`order-state ${order.status === 'paid' ? 'complete' : ''}`} role="status">
        <span aria-hidden="true">{order.status === 'paid' ? '✓' : '•'}</span> {statusNames[order.status]}
      </p>
      {order.replacement && (
        <div className="checkout-note">
          <p>შერჩეულია ალტერნატიული შეთავაზება თანხმობის ფარგლებში · {storeName(order.replacement.storeId)}</p>
          <ul className="checkout-reasons">
            {order.replacement.reasons.map(reason => <li key={reason}>{guardReasons[reason] ?? reason}</li>)}
          </ul>
        </div>
      )}
      {statusNote[order.status] && <p className="checkout-note">{statusNote[order.status]}</p>}
      <div className="checkout-total"><span>შეკვეთის თანხა</span><strong>{money(order.amount)}</strong></div>
      {order.refunded > 0 && <p>დაბრუნებული თანხა {money(order.refunded)}</p>}
      {(order.status !== 'unknown' || order.payId !== null) && (
        polling ? <p className="muted small">სტატუსი ავტომატურად მოწმდება…</p>
          : <button className="button button-secondary" type="button" onClick={onRefresh} disabled={busy}>სტატუსის განახლება</button>
      )}
    </section>
  );
}
