/* The app window in the hero: a small working GoServe. Its screens, wording and
 * limits follow the real one; its cafe, guests and figures are made up. */

import { useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { DEMO_CAFE, DEMO_CATEGORIES, DEMO_MENU } from '../../data/demo-menu';
import {
  dayOf,
  initial,
  itemOf,
  nightsQuote,
  PLACES,
  placeOf,
  quoteOf,
  reduce,
  stayTotal,
  subtotalOf,
  unsent,
  type Action,
  type State,
} from '../../demo/engine';
import { useStory } from '../../demo/useStory';
import './live-demo.css';

const rs = (cents: number) => {
  const whole = cents % 100 === 0;
  return `${cents < 0 ? '−' : ''}Rs ${(Math.abs(cents) / 100).toLocaleString('en-IN', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
};
type Do = (a: Action) => void;

export default function LiveDemo() {
  const [s, act] = useReducer(reduce, initial);
  const root = useRef<HTMLDivElement>(null);
  const story = useStory(root, () => act({ type: 'reset' }));
  const now = useClock(story.visible);

  /* Only a real person ends the story; its own clicks are not trusted events. */
  const takeOver = (e: { nativeEvent: Event }) => {
    if (story.playing && e.nativeEvent.isTrusted) story.stop();
  };
  const say = story.playing ? story.say : 'Your turn. Open a table, or cut the internet.';
  const waiting = s.tickets.filter((t) => !t.ready).length;
  const nav: { view: 'floor' | 'kitchen' | 'rooms' | 'morning'; label: string; badge?: number; on: State['view'][] }[] =
    [
      { view: 'floor', label: 'Floor', on: ['floor', 'order', 'settle'] },
      { view: 'kitchen', label: 'Kitchen', badge: waiting, on: ['kitchen'] },
      { view: 'rooms', label: 'Rooms', on: ['rooms', 'room'] },
      { view: 'morning', label: 'Next morning', on: ['morning'] },
    ];

  return (
    <div className="ld" role="region" aria-label="Try GoServe: a working demo with a made-up cafe">
      <div
        className="ld-stage"
        ref={root}
        onPointerDownCapture={takeOver}
        onKeyDownCapture={takeOver}
        onFocusCapture={takeOver}
      >
        <div className="ld-top">
          <strong className="ld-cafe">{DEMO_CAFE}</strong>
          <p className="ld-say wide">{say}</p>
          <button
            type="button"
            role="switch"
            aria-checked={s.online}
            className={`ld-net${s.online ? '' : ' off'}`}
            data-d="internet"
            onClick={() => act({ type: 'internet' })}
          >
            <span className="ld-net-track" aria-hidden="true" />
            Internet {s.online ? 'on' : 'off'}
          </button>
        </div>

        <nav className="ld-nav" aria-label="Demo screens">
          {nav.map((n) => (
            <button
              key={n.view}
              type="button"
              className={n.on.includes(s.view) ? 'on' : ''}
              aria-current={n.on.includes(s.view) ? 'page' : undefined}
              data-d={`nav-${n.view}`}
              onClick={() => act({ type: 'go', view: n.view })}
            >
              {n.label}
              {n.badge ? <span className="ld-badge num">{n.badge}</span> : null}
            </button>
          ))}
        </nav>

        <div className="ld-screen" key={`${s.view}-${s.placeId ?? ''}`}>
          {s.view === 'floor' && <Floor s={s} act={act} />}
          {s.view === 'order' && <Order s={s} act={act} now={now} />}
          {s.view === 'kitchen' && <Kitchen s={s} act={act} now={now} />}
          {s.view === 'settle' && <Settle s={s} act={act} />}
          {s.view === 'rooms' && <Rooms s={s} act={act} />}
          {s.view === 'room' && <Room s={s} act={act} />}
          {s.view === 'morning' && <Morning s={s} />}
        </div>

        <div
          className={`ld-note${s.note ? ' show' : ''}${s.online ? '' : ' off'}`}
          role="status"
          aria-live={story.playing ? 'off' : 'polite'}
        >
          {s.note ?? (s.held.length > 0 ? `${s.held.length} order waiting to send` : '')}
        </div>

        {story.cursor && (
          <span
            className={`ld-cursor${story.cursor.press ? ' press' : ''}`}
            style={{ transform: `translate(${story.cursor.x}px, ${story.cursor.y}px)` }}
            aria-hidden="true"
          >
            <svg viewBox="0 0 24 24" width="26" height="26">
              <path
                d="M5 2.5 19 13l-6.4.9L9.4 20z"
                fill="var(--ink-50)"
                stroke="var(--ink-1000)"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
            </svg>
          </span>
        )}
      </div>

      <div className="ld-under">
        {/* The same caption twice: in the title bar when there is room (it must
            stay above the fold on a laptop), under the window when there isn't. */}
        <p className="ld-say narrow">{say}</p>
        <p className="ld-fine">A made-up cafe with made-up numbers. Nothing here is saved.</p>
        <button type="button" className="ld-ctl" onClick={story.playing ? story.stop : story.replay}>
          {story.playing ? 'Pause' : 'Play it for me'}
        </button>
      </div>
    </div>
  );
}

/** Seconds since the demo came to life; stands still while it is off screen. */
function useClock(running: boolean) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [running]);
  return now;
}

function Head({ title, sub, back }: { title: string; sub?: string; back?: () => void }) {
  return (
    <div className="ld-head">
      {back && (
        <button type="button" className="ld-back" onClick={back} aria-label="Back">
          ←
        </button>
      )}
      <h3>{title}</h3>
      {sub && <span className="ld-sub">{sub}</span>}
    </div>
  );
}

function Floor({ s, act }: { s: State; act: Do }) {
  const open = Object.keys(s.tabs).length;
  return (
    <div className="ld-pane" data-scroll>
      <Head title="Floor" sub={`${open} open`} />
      <div className="ld-tiles">
        {PLACES.filter((p) => p.kind === 'table').map((p) => (
          <Tile key={p.id} s={s} id={p.id} onClick={() => act({ type: 'open', placeId: p.id })} />
        ))}
      </div>
      <p className="ld-cap">Rooms</p>
      <div className="ld-tiles">
        {PLACES.filter((p) => s.stays[p.id] && !s.stays[p.id].left).map((p) => (
          <Tile key={p.id} s={s} id={p.id} onClick={() => act({ type: 'open', placeId: p.id })} />
        ))}
      </div>
    </div>
  );
}

function Tile({ s, id, onClick }: { s: State; id: string; onClick: () => void }) {
  const p = placeOf(id);
  const lines = s.tabs[id];
  const guest = s.stays[id]?.guest;
  return (
    <button type="button" className={`ld-tile${lines ? ' busy' : ''}`} data-d={`open-${id}`} onClick={onClick}>
      <span className="ld-tile-name">
        {p.short}
        <small>{guest ?? `${p.seats} seats`}</small>
      </span>
      {lines ? (
        <span className="ld-tile-amt num">{rs(subtotalOf(lines))}</span>
      ) : (
        <span className="ld-tile-free">{p.kind === 'room' ? 'Order to room' : 'Open tab'}</span>
      )}
    </button>
  );
}

function Order({ s, act, now }: { s: State; act: Do; now: number }) {
  const place = placeOf(s.placeId!);
  const lines = s.tabs[place.id] ?? [];
  const fresh = unsent(lines);
  const guest = s.stays[place.id]?.guest;
  return (
    <div className="ld-order">
      <div className="ld-menu">
        <Head
          title={guest ? `${place.name} · ${guest}` : place.name}
          back={() => act({ type: 'go', view: place.kind === 'room' ? 'rooms' : 'floor' })}
        />
        <div className="ld-cats" role="group" aria-label="Menu">
          {DEMO_CATEGORIES.map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={s.category === c}
              onClick={() => act({ type: 'category', category: c })}
            >
              {c}
            </button>
          ))}
        </div>
        <div className="ld-items" data-scroll>
          {DEMO_MENU.filter((i) => i.category === s.category).map((i) => {
            const qty = lines.find((l) => l.itemId === i.id)?.qty;
            return (
              <button
                key={i.id}
                type="button"
                className={qty ? 'has' : ''}
                data-d={`item-${i.id}`}
                onClick={() => act({ type: 'add', itemId: i.id })}
              >
                <span>{i.name}</span>
                <span className="num">{i.price}</span>
                {qty ? <em className="num">×{qty}</em> : null}
              </button>
            );
          })}
        </div>
      </div>
      <div className="ld-tab">
        <div className="ld-lines" data-scroll>
          {lines.length === 0 && <p className="ld-empty">Tap something on the menu.</p>}
          {lines.map((l) => (
            <div key={l.itemId} className="ld-line">
              <span className="num">{l.qty}×</span>
              <span className="ld-line-name">
                {itemOf(l.itemId).name}
                <small>{l.sent === l.qty ? 'sent' : l.sent > 0 ? `${l.qty - l.sent} not sent` : 'not sent'}</small>
              </span>
              <span className="num">{rs(itemOf(l.itemId).price * 100 * l.qty)}</span>
              {l.qty > l.sent ? (
                <button
                  type="button"
                  aria-label={`Take off one ${itemOf(l.itemId).name}`}
                  onClick={() => act({ type: 'remove', itemId: l.itemId })}
                >
                  −
                </button>
              ) : (
                <span />
              )}
            </div>
          ))}
        </div>
        <div className="ld-sum">
          <span>Subtotal</span>
          <strong className="num">{rs(subtotalOf(lines))}</strong>
        </div>
        {fresh > 0 || lines.length === 0 ? (
          <button
            type="button"
            className="ld-go"
            data-d="send"
            disabled={fresh === 0}
            onClick={() => act({ type: 'send', now })}
          >
            {fresh > 0 ? `Send ${fresh} to kitchen` : 'Send to kitchen'}
          </button>
        ) : (
          <button type="button" className="ld-go" data-d="settle" onClick={() => act({ type: 'settle' })}>
            Settle
          </button>
        )}
      </div>
    </div>
  );
}

function Kitchen({ s, act, now }: { s: State; act: Do; now: number }) {
  const cooking = s.tickets.filter((t) => !t.ready);
  return (
    <div className="ld-pane" data-scroll>
      <Head title="Kitchen" sub={s.online ? 'live' : 'offline'} />
      {cooking.length === 0 && <p className="ld-empty">All clear. Send something from a table.</p>}
      <div className="ld-tickets">
        {cooking.map((t) => {
          const age = Math.max(0, now - t.at);
          return (
            <div key={t.id} className="ticket ld-ticket">
              <div className="ticket-head">
                <span>
                  #{t.id} · {placeOf(t.placeId).name}
                </span>
                <span>
                  {Math.floor(age / 60)}:{String(age % 60).padStart(2, '0')}
                </span>
              </div>
              {t.lines.map((l) => (
                <div key={l.itemId} className="ticket-line">
                  {l.qty} × {itemOf(l.itemId).name}
                </div>
              ))}
              <button
                type="button"
                className="ld-ready"
                data-d={`ready-${t.id}`}
                onClick={() => act({ type: 'ready', ticketId: t.id })}
              >
                Mark ready
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Totals({ q }: { q: ReturnType<typeof quoteOf> }) {
  return (
    <>
      <Row label="Subtotal" cents={q.subtotal_cents} />
      <Row label="Service 10%" cents={q.service_charge_cents} />
      <Row label="VAT 13%" cents={q.tax_cents} />
    </>
  );
}
function Row({ label, cents, big }: { label: ReactNode; cents: number; big?: boolean }) {
  return (
    <div className={`ld-row${big ? ' big' : ''}`}>
      <span>{label}</span>
      <span className="leader" />
      <span className="num">{rs(cents)}</span>
    </div>
  );
}

function Settle({ s, act }: { s: State; act: Do }) {
  const place = placeOf(s.placeId!);
  const lines = s.paid?.lines ?? s.tabs[place.id] ?? [];
  const q = quoteOf(lines);
  const stay = s.stays[place.id];
  const done = s.paid;
  return (
    <div className="ld-pane" data-scroll>
      <Head
        title={done ? 'Settled' : `Settle ${place.name}`}
        back={() => act(done ? { type: 'go', view: 'floor' } : { type: 'open', placeId: place.id })}
      />
      <div className="ld-split">
        <div className="ld-receipt">
          <p className="ld-receipt-name">{DEMO_CAFE}</p>
          {lines.map((l) => (
            <Row
              key={l.itemId}
              label={`${l.qty}× ${itemOf(l.itemId).name}`}
              cents={itemOf(l.itemId).price * 100 * l.qty}
            />
          ))}
          <hr />
          <Totals q={q} />
          <Row big label="Total" cents={q.total_cents} />
          {done && <span className="ld-stamp">{done.how === 'room' ? 'On the room' : 'Paid'}</span>}
        </div>
        {done ? (
          <div className="ld-pay">
            {done.how === 'room' ? (
              <button type="button" className="ld-go" onClick={() => act({ type: 'room', placeId: place.id })}>
                See {stay?.guest}’s bill
              </button>
            ) : (
              <button type="button" className="ld-go" onClick={() => act({ type: 'go', view: 'morning' })}>
                See the next morning
              </button>
            )}
          </div>
        ) : (
          <div className="ld-pay">
            {stay && (
              <button
                type="button"
                className="ld-go"
                data-d="pay-room"
                onClick={() => act({ type: 'pay', how: 'room' })}
              >
                Charge to the room
              </button>
            )}
            <button
              type="button"
              className={stay ? 'ld-alt' : 'ld-go'}
              data-d="pay-cash"
              onClick={() => act({ type: 'pay', how: 'cash' })}
            >
              Cash
            </button>
            <button
              type="button"
              className={stay ? 'ld-alt' : 'ld-go'}
              data-d="pay-online"
              onClick={() => act({ type: 'pay', how: 'online' })}
            >
              eSewa / Khalti
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function Rooms({ s, act }: { s: State; act: Do }) {
  return (
    <div className="ld-pane" data-scroll>
      <Head title="Rooms" sub="for cafes with a few rooms upstairs" />
      <div className="ld-tiles">
        {PLACES.filter((p) => p.kind === 'room').map((p) => {
          const stay = s.stays[p.id];
          if (!stay || stay.left) {
            return (
              <div key={p.id} className="ld-tile">
                <span className="ld-tile-name">{p.short}</span>
                <span className="ld-tile-free">Free</span>
              </div>
            );
          }
          return (
            <button
              key={p.id}
              type="button"
              className="ld-tile busy"
              onClick={() => act({ type: 'room', placeId: p.id })}
            >
              <span className="ld-tile-name">
                {p.short}
                <small>{stay.guest}</small>
              </span>
              <span className="ld-tile-amt num">{rs(stayTotal(stay))}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Room({ s, act }: { s: State; act: Do }) {
  const place = placeOf(s.placeId!);
  const stay = s.stays[place.id];
  const nights = nightsQuote(stay);
  return (
    <div className="ld-pane" data-scroll>
      <Head title={`${place.name} · ${stay.guest}`} back={() => act({ type: 'go', view: 'rooms' })} />
      <div className="ld-split">
        <div className="ld-receipt">
          <Row
            label={`${stay.nights} night${stay.nights === 1 ? '' : 's'}, with service and VAT`}
            cents={nights.total_cents}
          />
          {stay.charges.map((c, i) => (
            <Row key={i} label={c.label} cents={c.cents} />
          ))}
          <hr />
          <Row big label="One bill" cents={stayTotal(stay)} />
          {stay.left && <span className="ld-stamp">Paid</span>}
        </div>
        {!stay.left && (
          <div className="ld-pay">
            <button type="button" className="ld-alt" onClick={() => act({ type: 'open', placeId: place.id })}>
              Order to the room
            </button>
            <button type="button" className="ld-go" onClick={() => act({ type: 'checkout' })}>
              Take payment, check out
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function Morning({ s }: { s: State }) {
  const d = dayOf(s);
  const yours = s.bills.filter((b) => b.lines.length > 0);
  const [open, setOpen] = useState(false);
  return (
    <div className="ld-pane" data-scroll>
      <Head title="Next morning" sub="6:40 AM" />
      <div className="ld-split">
        <div className="ld-kept">
          <Row label={`Sales, ${d.bills} bills`} cents={d.sales} />
          <Row label="Ingredients" cents={-d.cost} />
          <Row big label="Kept, before rent and pay" cents={d.kept} />
          {yours.length > 0 && (
            <p className="ld-yours">
              Including {yours.length === 1 ? 'the bill' : `the ${yours.length} bills`} from{' '}
              {[...new Set(yours.map((b) => placeOf(b.placeId).name))].join(', ')}:{' '}
              <span className="num">{rs(yours.reduce((n, b) => n + b.salesCents, 0))}</span> before VAT.
            </p>
          )}
        </div>
        <div className="ld-finding">
          <p className="ld-cap">Found overnight</p>
          <button type="button" aria-expanded={open} data-d="finding-brownie" onClick={() => setOpen(!open)}>
            <span>
              <strong>Walnut Brownie</strong> costs Rs 228.00 and sells for Rs 210.00, so every one loses Rs 18.00.
            </span>
            <span aria-hidden="true">{open ? '−' : '+'}</span>
          </button>
          {open && (
            <table>
              <tbody>
                {[
                  ['Walnuts', 96],
                  ['Chocolate', 74],
                  ['Butter, flour, eggs', 58],
                ].map(([name, cost]) => (
                  <tr key={name}>
                    <td>{name}</td>
                    <td className="num">Rs {cost}</td>
                  </tr>
                ))}
                <tr className="sum">
                  <td>One brownie</td>
                  <td className="num">Rs 228</td>
                </tr>
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
