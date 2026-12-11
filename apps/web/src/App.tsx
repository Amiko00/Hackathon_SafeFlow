import { useEffect, useRef, useState } from 'react';
import type { FormEvent, MouseEvent } from 'react';
import { requestedPurchase } from '@ipove/shared';
import type { Order, PurchaseBlocked, QuotePreview, Requirements } from '@ipove/shared';
import type { AuditEntry, OfferChoice, PaymentMode, SearchReply, ShoppingApi } from './api/contracts';
import { demoTokenKey, ShoppingApiError } from './api/http';
import { canPoll, pollOrder } from './api/order-polling';
import { ApprovalCard, OfferCard, OrderCard, PurchaseBlockedCard, Simulation } from './components/Checkout';
import { attributeNames, categoryNames, money } from './labels';
import { Admin } from './pages/Admin';
import { History } from './pages/History';

const examples = [
  { icon: '♫', label: 'ყურსასმენები', message: 'მინდა შავი ყურსასმენების ყიდვა თბილისში 150 ₾-მდე. სასურველია სწრაფი მიწოდება.' },
  { icon: '◇', label: 'ბლენდერი', message: 'მინდა ბლენდერის ყიდვა ბათუმში 120 ₾-მდე.' },
  { icon: '✦', label: 'სახის კრემი', message: 'მინდა სახის კრემის ყიდვა ქუთაისში 60 ₾-მდე.' },
];

type Message = { id: number; role: 'user' | 'assistant'; text: string };
type Page = '/' | '/history' | '/admin';
type View = { kind: 'quote'; preview: QuotePreview } | { kind: 'order'; order: Order }
  | { kind: 'blocked'; blocked: PurchaseBlocked };

function currentPage(): Page {
  const path = window.location.pathname;
  return path === '/admin' || path === '/history' ? path : '/';
}

function TokenDialog({ value, onSave, onClose }: { value: string; onSave: (value: string) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [token, setToken] = useState(value);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return (
    <dialog ref={dialog} className="panel token-dialog" aria-labelledby="token-heading" onClose={onClose}>
      <h2 id="token-heading">დემო ტოკენი</h2>
      <form onSubmit={event => {
        event.preventDefault();
        onSave(token.trim());
        dialog.current?.close();
      }}>
        <label className="field">ტოკენი
          <input type="password" autoComplete="off" value={token} onChange={event => setToken(event.target.value)} />
        </label>
        <div className="action-row">
          <button className="button button-primary" type="submit">შენახვა</button>
          <button className="button button-secondary" type="button" onClick={() => dialog.current?.close()}>დახურვა</button>
        </div>
      </form>
    </dialog>
  );
}

function RequirementChips({ requirements }: { requirements: Requirements }) {
  const required = [
    requirements.category && categoryNames[requirements.category],
    requirements.city, `${requirements.qty} ერთეული`,
    requirements.maxTotal !== null && `${money(requirements.maxTotal)}-მდე`,
    ...Object.entries(requirements.must).map(([key, value]) => `${attributeNames[key] ?? key} · ${value}`),
  ].filter((value): value is string => typeof value === 'string');
  const preferred = Object.values(requirements.prefer);
  return (
    <div className="requirements">
      <h3>შენი მოთხოვნები</h3>
      <div><strong>სავალდებულო</strong><ul>{required.map(text => <li className="chip" key={text}>{text}</li>)}</ul></div>
      {preferred.length > 0 && <div><strong>სასურველი</strong>
        <ul>{preferred.map(text => <li className="chip preferred" key={text}>{text}</li>)}</ul></div>}
    </div>
  );
}

export function App({ api, mock }: { api: ShoppingApi; mock: boolean }) {
  const [page, setPage] = useState(currentPage);
  const [editingToken, setEditingToken] = useState(false);
  const [token, setToken] = useState(() => {
    const saved = sessionStorage.getItem(demoTokenKey);
    if (saved) return saved;
    // Must match the server's demo-only fallback in apps/server/src/index.ts.
    const demoToken = 'ipove-hackathon-2026';
    sessionStorage.setItem(demoTokenKey, demoToken);
    return demoToken;
  });
  const [mode, setMode] = useState<PaymentMode | null>(mock ? 'sim' : null);
  const [message, setMessage] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [result, setResult] = useState<SearchReply | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [events, setEvents] = useState<AuditEntry[] | null>(null);
  const [saved, setSaved] = useState<boolean | null>(null);
  const [pollingId, setPollingId] = useState<string | null>(null);
  const activity = useRef<HTMLDivElement>(null);
  const checkout = useRef<HTMLDivElement>(null);
  const messageId = useRef(0);
  const requestInFlight = useRef(false);
  const authorized = mock || !!token;
  const simulated = mode === 'sim';
  const orderId = view?.kind === 'order' ? view.order.id : undefined;
  const shouldPoll = view?.kind === 'order' && canPoll(view.order);

  useEffect(() => {
    function syncPage() { setPage(currentPage()); }
    window.addEventListener('popstate', syncPage);
    return () => window.removeEventListener('popstate', syncPage);
  }, []);

  useEffect(() => {
    let current = true;
    api.paymentMode().then(value => { if (current) setMode(value); })
      .catch(() => { if (current) setError('სერვერთან კავშირი ვერ დამყარდა.'); });
    return () => { current = false; };
  }, [api]);

  useEffect(() => {
    if (!authorized) return;
    let current = true;
    setSaved(null);
    api.cardStatus().then(value => { if (current) setSaved(value); })
      .catch(issue => {
        if (!current) return;
        setError(issue instanceof Error ? issue.message : 'ბარათის სტატუსი ვერ ჩაიტვირთა.');
      });
    return () => { current = false; };
  }, [api, authorized, token]);

  useEffect(() => {
    if (page !== '/history' || !authorized) return;
    let current = true;
    api.history().then(value => { if (current) setEvents(value); })
      .catch(() => { if (current) setError('ისტორია ვერ ჩაიტვირთა.'); });
    return () => { current = false; };
  }, [api, authorized, page, token]);

  useEffect(() => {
    if (!orderId || !shouldPoll || !authorized) {
      setPollingId(null);
      return;
    }
    setPollingId(orderId);
    return pollOrder(
      signal => api.refreshOrder(orderId, signal),
      order => setView(current => current?.kind === 'order' && current.order.id === orderId
        ? { kind: 'order', order } : current),
      () => setPollingId(null),
    );
  }, [api, authorized, orderId, shouldPoll, token]);

  function saveToken(value: string) {
    if (value) sessionStorage.setItem(demoTokenKey, value);
    else sessionStorage.removeItem(demoTokenKey);
    if (value !== token && !mock) {
      setMessages([]);
      setResult(null);
      setView(null);
      setEvents(null);
      setSaved(null);
      setError('');
    }
    setToken(value);
  }

  function navigate(next: Page) {
    if (next !== page) {
      window.history.pushState({}, '', next);
      setPage(next);
      window.scrollTo(0, 0);
    }
  }

  function follow(event: MouseEvent<HTMLAnchorElement>, next: Page) {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    navigate(next);
  }

  function reveal(ref: typeof checkout) {
    requestAnimationFrame(() => ref.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  }

  async function work(label: string, run: () => Promise<void>) {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    setBusy(label);
    setError('');
    try {
      await run();
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'მოქმედება ვერ შესრულდა. სცადე ხელახლა.');
      if (issue instanceof ShoppingApiError && issue.status === 401) setEditingToken(true);
      if (page === '/') reveal(activity);
    } finally {
      requestInFlight.current = false;
      setBusy(null);
    }
  }

  function addMessage(role: Message['role'], text: string) {
    const item = { id: messageId.current++, role, text };
    setMessages(current => [...current, item]);
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = message.trim();
    if (!text) return;
    if (!authorized) {
      setEditingToken(true);
      return;
    }
    void work('შეთავაზებებს ვეძებ…', async () => {
      setResult(null);
      setView(null);
      const reply = await api.chat(text);
      setMessage('');
      addMessage('user', text);
      addMessage('assistant', reply.message);
      if (reply.kind === 'results') setResult(reply);
      reveal(activity);
    });
  }

  function select(choice: OfferChoice, results: SearchReply) {
    void work('პირობები იტვირთება…', async () => {
      const preview = await api.prepareQuote(choice, results);
      setView({ kind: 'quote', preview: results.purchaseRequested ? preview : { ...preview, terms: null } });
      reveal(checkout);
    });
  }

  function openOrder(id: string) {
    void work('შეკვეთა იტვირთება…', async () => {
      setView({ kind: 'order', order: await api.order(id) });
      navigate('/');
      reveal(checkout);
    });
  }

  function startAgain() {
    const original = [...messages].reverse().find(item => item.role === 'user' && requestedPurchase(item.text));
    setMessage(original?.text ?? '');
    setResult(null);
    setView(null);
    document.getElementById('request')?.focus();
  }

  return (
    <>
      <a className="skip-link" href="#main">შინაარსზე გადასვლა</a>
      <header className="topbar">
        <div className="shell header-row">
          <a className="brand" href="/" onClick={event => follow(event, '/')}>
            <span className="brand-icon" aria-hidden="true">✦</span><span>იპოვე<span className="brand-dot">.</span></span>
          </a>
          <nav aria-label="მთავარი ნავიგაცია">
            <a href="/" className={page === '/' ? 'active' : ''} aria-current={page === '/' ? 'page' : undefined}
              onClick={event => follow(event, '/')}>ძიება</a>
            <a href="/history" className={page === '/history' ? 'active' : ''} aria-current={page === '/history' ? 'page' : undefined}
              onClick={event => follow(event, '/history')}>ისტორია</a>
          </nav>
          {simulated && <Simulation />}
        </div>
      </header>
      <main id="main" className="shell main-shell">
        {page === '/' && <>
          <section className="hero" aria-labelledby="hero-title">
            <div className="hero-copy">
              <span className="hero-mark" aria-hidden="true">✦</span>
              <h1 id="hero-title">იპოვე ის,<br /><em>რაც გჭირდება.</em></h1>
              <p>მითხარი, რას ეძებ. შევადარებ შეთავაზებებს და შეძენის პირობებს გაჩვენებ.</p>
            </div>
            <div className="hero-image"><img src="/images/headphones.webp" alt="" /></div>
          </section>
          <div className="workspace">
            <div className="search-column">
              <section className="panel composer" aria-labelledby="composer-title">
                <h2 id="composer-title">რას ეძებ?</h2>
                <form onSubmit={send}>
                  <label className="sr-only" htmlFor="request">შენი მოთხოვნა</label>
                  <div className="composer-field">
                    <textarea id="request" rows={2} required value={message} onChange={event => setMessage(event.target.value)}
                      placeholder="მაგალითად, შავი ყურსასმენები თბილისში 150 ₾-მდე…" />
                    <button type="submit" className="button button-primary" disabled={busy !== null || !message.trim()}>
                      ძიება <span aria-hidden="true">↗</span>
                    </button>
                  </div>
                </form>
                <div className="examples" aria-label="ძიების მაგალითები">
                  {examples.map(example => <button className="pill" key={example.label} type="button" disabled={busy !== null}
                    onClick={() => { setMessage(example.message); document.getElementById('request')?.focus(); }}>
                    <span aria-hidden="true">{example.icon}</span>{example.label}
                  </button>)}
                </div>
              </section>
              <div ref={activity} className="activity">
                {busy && <p className="feedback" role="status">{busy}</p>}
                {error && <p className="feedback error" role="alert">{error}</p>}
                {messages.length > 0 && <section className="conversation" role="log" aria-label="საუბარი">
                  {messages.map(item => <p key={item.id} className={`message ${item.role}`}>
                    {item.role === 'assistant' && <span className="message-mark" aria-hidden="true">✦</span>}
                    <span>{item.text}</span>
                  </p>)}
                </section>}
                {result && <>
                  <RequirementChips requirements={result.requirements} />
                  {result.offers.length > 0 && <section className="results" aria-labelledby="results-heading">
                    <h2 id="results-heading">შეთავაზებები</h2>
                    {result.offers.map((choice, index) => <OfferCard key={choice.offer.id} choice={choice} featured={index === 0}
                      busy={busy !== null} onSelect={() => select(choice, result)} />)}
                  </section>}
                </>}
                <div ref={checkout} className="checkout-anchor">
                  {view?.kind === 'quote' && <ApprovalCard preview={view.preview} simulated={simulated} busy={busy !== null}
                    onConfirm={() => { void work('შეკვეთა მუშავდება…', async () => {
                      if (!view.preview.terms || !result?.purchaseRequested) return;
                      const outcome = await api.confirm(view.preview.quote.id);
                      setView('blocked' in outcome ? { kind: 'blocked', blocked: outcome } : { kind: 'order', order: outcome });
                      reveal(checkout);
                    }); }}
                    onCancel={() => { void work('თანხმობა უქმდება…', async () => {
                      await api.cancel(view.preview.quote.id);
                      setView(null);
                      if (view.preview.terms) addMessage('assistant', 'შესყიდვა გაუქმდა.');
                      reveal(activity);
                    }); }} />}
                  {view?.kind === 'order' && <OrderCard order={view.order} busy={busy !== null} polling={pollingId === view.order.id}
                    onRefresh={() => { void work('სტატუსი ახლდება…', async () => {
                      setView({ kind: 'order', order: await api.refreshOrder(view.order.id) });
                    }); }} />}
                  {view?.kind === 'blocked' && <PurchaseBlockedCard blocked={view.blocked} onStartAgain={startAgain} />}
                </div>
              </div>
            </div>
            <aside className="panel side-panel" aria-labelledby="wallet-title">
              <span className="wallet-icon" aria-hidden="true"><i /></span>
              <h2 id="wallet-title">გადახდები</h2>
              {simulated && <p>გადახდები სიმულირებულია. თანხა არ ჩამოიჭრება.</p>}
              {!authorized ? <button type="button" className="button button-secondary" onClick={() => setEditingToken(true)}>
                დემო ტოკენის შეყვანა
              </button> : <button type="button" className="button button-secondary" disabled={busy !== null || saved !== false}
                onClick={() => { void work('ბარათის შენახვა მიმდინარეობს…', async () => {
                  const enrollment = await api.enrollCard();
                  if (!enrollment.simulated) {
                    window.location.assign(enrollment.url);
                    return;
                  }
                  setSaved(await api.cardStatus());
                }); }}>
                {saved === null ? 'ბარათის სტატუსი იტვირთება…'
                  : saved ? simulated ? '✓ სატესტო ბარათი შენახულია' : '✓ ბარათი შენახულია'
                  : simulated ? 'სატესტო ბარათის შენახვა' : 'ბარათის შენახვა'}
              </button>}
              <a className="text-link" href="/history" onClick={event => follow(event, '/history')}>აქტივობის ისტორია <span aria-hidden="true">↗</span></a>
            </aside>
          </div>
        </>}
        {page === '/history' && <>
          {busy && <p className="feedback" role="status">{busy}</p>}
          {error && <p className="feedback error" role="alert">{error}</p>}
          {authorized ? <History events={events} simulated={simulated} onOrder={openOrder} />
            : <button type="button" className="button button-secondary" onClick={() => setEditingToken(true)}>დემო ტოკენის შეყვანა</button>}
        </>}
        {page === '/admin' && (authorized ? simulated && <Admin key={token} api={api} />
          : <button type="button" className="button button-secondary" onClick={() => setEditingToken(true)}>დემო ტოკენის შეყვანა</button>)}
        <footer><span>იპოვე<span className="brand-dot">.</span></span>
          <button type="button" className="text-button" onClick={() => setEditingToken(true)}>დემო ტოკენი</button></footer>
      </main>
      {editingToken && <TokenDialog value={token} onSave={saveToken} onClose={() => setEditingToken(false)} />}
    </>
  );
}
