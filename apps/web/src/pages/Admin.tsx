import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { Offer } from '@ipove/shared';
import { simulatorOutcomes } from '../api/contracts';
import type { ShoppingApi, SimulatorOutcome } from '../api/contracts';
import { Simulation } from '../components/Checkout';
import { storeName } from '../labels';

const labels: Record<SimulatorOutcome, string> = {
  success: 'წარმატება', declined: 'უარი', pending: 'მუშავდება',
  needs_action: 'დამატებითი მოქმედება', timeout_after_charge: 'შედეგი უცნობია',
};

function OfferSettings({ offer, disabled, save }: {
  offer: Offer; disabled: boolean; save: (value: { price: number; stock: number; deliveryFee: number }) => void;
}) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    save({ price: Number(fields.get('price')), stock: Number(fields.get('stock')), deliveryFee: Number(fields.get('deliveryFee')) });
  }
  return (
    <form onSubmit={submit} className="admin-fields">
      <label>ფასი თეთრებში<input name="price" type="number" min="0" step="1" required defaultValue={offer.price} /></label>
      <label>მარაგი<input name="stock" type="number" min="0" step="1" required defaultValue={offer.stock ?? ''} /></label>
      <label>მიწოდების ფასი თეთრებში<input name="deliveryFee" type="number" min="0" step="1" required defaultValue={offer.deliveries[0]?.fee} /></label>
      <button className="button button-primary" type="submit" disabled={disabled}>ცვლილებების შენახვა</button>
    </form>
  );
}

export function Admin({ api }: { api: ShoppingApi }) {
  const [data, setData] = useState<Awaited<ReturnType<ShoppingApi['adminState']>> | null>(null);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    api.adminState().then(value => { if (current) setData(value); })
      .catch(() => { if (current) setError('პარამეტრები ვერ ჩაიტვირთა.'); });
    return () => { current = false; };
  }, [api]);

  async function update(work: () => Promise<void>) {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      await work();
      setData(await api.adminState());
      setNotice('ცვლილება შენახულია.');
    } catch (error) {
      setError(error instanceof Error ? error.message : 'ცვლილება ვერ შეინახა.');
    } finally {
      setBusy(false);
    }
  }
  const offer = data?.offers.find(item => item.id === selected) ?? data?.offers[0];
  return (
    <section className="panel admin">
      <div className="section-top"><h1>სიმულაციის მართვა</h1><Simulation /></div>
      {!data && !error && <p role="status">პარამეტრები იტვირთება…</p>}
      {error && <p role="alert" className="feedback error">{error}</p>}
      {notice && <p role="status" className="feedback">{notice}</p>}
      {data && <label className="field">გადახდის შედეგი
        <select value={data.outcome} disabled={busy} onChange={event => {
          const value = event.target.value as SimulatorOutcome;
          void update(() => api.setOutcome(value));
        }}>
          {simulatorOutcomes.map(outcome => <option key={outcome} value={outcome}>{labels[outcome]}</option>)}
        </select>
      </label>}
      {offer && <>
        <label className="field">შეთავაზება
          <select value={offer.id} disabled={busy} onChange={event => setSelected(event.target.value)}>
            {data?.offers.map(item => <option key={item.id} value={item.id}>{item.title} · {storeName(item.storeId)}</option>)}
          </select>
        </label>
        <OfferSettings key={`${offer.id}/${offer.fetchedAt}`} offer={offer} disabled={busy}
          save={values => { void update(() => api.updateOffer(offer.id, values)); }} />
      </>}
    </section>
  );
}
