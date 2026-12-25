import { useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { BedDouble, Minus, Pencil, Plus, Printer, Settings2, Trash2, UtensilsCrossed } from 'lucide-react';
import {
  formatQty,
  roomLabel,
  roomTitle,
  stayDue,
  type Stay,
  type StayBill,
  type StayDetail,
  type StayRoom,
} from '@cafe-mgmt/api-types';
import { isValidPhone } from '@cafe-mgmt/validation';

import {
  useAddNights,
  useCancelStay,
  useCheckIn,
  useCheckOut,
  useCurrentShift,
  useDeleteStayRoom,
  useRemoveNights,
  useReverseStayPayment,
  useSaveStayRoom,
  useStay,
  useStayPayment,
  useStayRooms,
  useStays,
  useTenantSettings,
  useUpdateStay,
} from '@/lib/api';
import { useConfirm } from '@/components/ConfirmDialog';
import { DatePicker } from '@/components/DatePicker';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { FeatureGate } from '@/components/FeatureGate';
import { LoadingState } from '@/components/LoadingState';
import { Modal } from '@/components/Modal';
import { formatNPR, parsePriceInput } from '@/components/Money';
import { PageShell } from '@/components/PageShell';
import { RefreshButton } from '@/components/RefreshButton';
import { todayIso } from '@/lib/dates';
import { useConnectivity } from '@/lib/connectivity';
import { usePermissions } from '@/lib/permissions';
import { printStayBill, receiptWidthOf } from '@/lib/printing';
import { toast } from '@/lib/toast';

const errText = (e: unknown) => (e as { message?: string }).message ?? 'Something went wrong';
const day = (at: string) =>
  new Date(at).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const nightsWord = (n: number) => `${n} night${n === 1 ? '' : 's'}`;
const rupees = (cents: number) => (cents ? String(cents / 100) : '');

export function StaysPage() {
  return (
    <FeatureGate feature="stays">
      <Stays />
    </FeatureGate>
  );
}

function Stays() {
  const { can } = usePermissions();
  const manage = can('stay:manage');
  const rooms = useStayRooms();
  const [past, setPast] = useState(false);
  const active = useStays('active');
  const left = useStays('past', past);
  const [openId, setOpenId] = useState<string | null>(null);
  const [checkInRoom, setCheckInRoom] = useState<StayRoom | null>(null);
  const [setup, setSetup] = useState(false);

  const byRoom = new Map((active.data ?? []).map((s) => [s.room_id, s]));
  const list = rooms.data ?? [];
  const loading = rooms.isPending || active.isPending;
  const failed = (rooms.isError && !rooms.data) || (active.isError && !active.data);

  return (
    <PageShell
      eyebrow="rooms & guests"
      title="Stays"
      actions={
        <>
          {list.length > 0 && (
            <span className="meta-line">
              {byRoom.size} of {list.length} occupied
            </span>
          )}
          <RefreshButton
            onClick={() => Promise.all([rooms.refetch(), active.refetch()])}
            busy={rooms.isFetching || active.isFetching}
            label="Refresh stays"
          />
          {manage && (
            <button type="button" className="btn" onClick={() => setSetup(true)}>
              <Settings2 size={14} strokeWidth={1.5} /> Set up rooms
            </button>
          )}
        </>
      }
    >
      <div className="filter-row" style={{ marginBottom: 14 }}>
        <button type="button" className={`chip ${past ? '' : 'active'}`} aria-pressed={!past} onClick={() => setPast(false)}>
          Rooms
        </button>
        <button type="button" className={`chip ${past ? 'active' : ''}`} aria-pressed={past} onClick={() => setPast(true)}>
          Checked out
        </button>
      </div>

      {past ? (
        <PastStays query={left} onOpen={setOpenId} />
      ) : (
        <>
          {loading && <LoadingState />}
          {failed && <ErrorState onRetry={() => Promise.all([rooms.refetch(), active.refetch()])} />}
          {rooms.data && list.length === 0 && (
            <EmptyState
              icon={<BedDouble size={36} strokeWidth={1.4} style={{ color: 'var(--amber-fg)' }} />}
              title="No rooms yet"
              hint={
                manage ? (
                  <button type="button" className="btn primary" onClick={() => setSetup(true)}>
                    Add your rooms
                  </button>
                ) : (
                  'A manager can add them here.'
                )
              }
            />
          )}
          {!loading && !failed && (
            <div className="floor-grid">
              {list.map((room) => {
                const s = byRoom.get(room.id);
                return (
                  <RoomTile
                    key={room.id}
                    room={room}
                    stay={s}
                    disabled={!s && !manage}
                    onClick={() => (s ? setOpenId(s.id) : setCheckInRoom(room))}
                  />
                );
              })}
            </div>
          )}
        </>
      )}

      <p className="stays-note">
        Hosting foreign guests? You still need to register them in the government’s FNMIS system yourself. GoServe
        keeps the room and the bill; it does not report guests to anyone.
      </p>

      {setup && <RoomsModal rooms={list} occupied={byRoom} onClose={() => setSetup(false)} />}
      {checkInRoom && (
        <CheckInModal
          room={checkInRoom}
          onClose={() => setCheckInRoom(null)}
          onDone={(id) => {
            setCheckInRoom(null);
            setOpenId(id);
          }}
        />
      )}
      {openId && <StayModal id={openId} rooms={list} occupied={byRoom} onClose={() => setOpenId(null)} />}
    </PageShell>
  );
}

function RoomTile({ room, stay, disabled, onClick }: {
  room: StayRoom;
  stay?: Stay;
  disabled: boolean;
  onClick: () => void;
}) {
  const due = stay && stayDue(stay, todayIso());
  return (
    <button type="button" className={`floor-tile ${stay ? 'occupied' : 'free'}`} disabled={disabled} onClick={onClick}>
      <div className="ft-head">
        <span className="ft-name">
          <span className="ft-icon" aria-hidden>
            <BedDouble size={16} strokeWidth={1.5} />
          </span>
          <span className="ft-name__text" title={roomTitle(room.name)}>{roomTitle(room.name)}</span>
        </span>
      </div>
      <div className="ft-body">
        {stay ? (
          <>
            <div className="ft-amt">{formatNPR(stay.balance_cents)}</div>
            <div className="ft-meta">
              {stay.guest_name} · {nightsWord(stay.nights_so_far)}
            </div>
            {due && (
              <div className={`ft-state ft-state--${due === 'late' ? 'warn' : 'info'}`}>
                {due === 'late' ? 'Past checkout date' : 'Leaving today'}
              </div>
            )}
          </>
        ) : (
          <div className="ft-cta">{disabled ? 'Free' : 'Check in'}</div>
        )}
      </div>
      <div className="ft-area">
        {[room.room_type, room.rate_cents > 0 && `${formatNPR(room.rate_cents)} a night`].filter(Boolean).join(' · ')}
      </div>
    </button>
  );
}

function PastStays({ query, onOpen }: { query: ReturnType<typeof useStays>; onOpen: (id: string) => void }) {
  if (query.isPending) return <LoadingState />;
  if (!query.data) return <ErrorState onRetry={() => query.refetch()} />;
  if (query.data.length === 0) return <div className="empty-state">Nobody has checked out yet.</div>;
  return (
    <div className="panel">
      <table className="t">
        <thead>
          <tr>
            <th>Guest</th>
            <th>Stay</th>
            <th style={{ textAlign: 'right' }}>Bill</th>
            <th style={{ textAlign: 'right' }}>Owed</th>
          </tr>
        </thead>
        <tbody>
          {query.data.map((s) => (
            <tr key={s.id} onClick={() => onOpen(s.id)} style={{ cursor: 'pointer' }}>
              <td>
                <button type="button" className="linklike" onClick={() => onOpen(s.id)}>{s.guest_name}</button>
                <div className="meta-line">{roomTitle(s.room_name)}</div>
              </td>
              <td>{day(s.checked_in_at)} to {day(s.checked_out_at!)}</td>
              <td className="num" style={{ textAlign: 'right' }}>{formatNPR(s.charged_cents)}</td>
              <td className="num" style={{ textAlign: 'right' }}>
                {s.balance_cents > 0 ? <span className="pill warn">{formatNPR(s.balance_cents)} on credit</span> : 'Paid'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Rooms
// ---------------------------------------------------------------------------

function RoomsModal({ rooms, occupied, onClose }: {
  rooms: StayRoom[];
  occupied: Map<string, Stay>;
  onClose: () => void;
}) {
  const save = useSaveStayRoom();
  const remove = useDeleteStayRoom();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<string | null>(null);

  const onRemove = async (r: StayRoom) => {
    const ok = await confirm({
      title: `Remove ${roomTitle(r.name)}?`,
      message: 'It leaves the rooms list. Past stays and bills keep it.',
      confirmLabel: 'Remove room',
      danger: true,
    });
    if (!ok) return;
    remove.mutateAsync(r.id).catch((e) => toast.error('Could not remove the room', errText(e)));
  };

  return (
    <Modal open title="Rooms" subtitle="Changing a price only affects the next guest" onClose={onClose}>
      {rooms.map((r) =>
        editing === r.id ? (
          <RoomForm key={r.id} room={r} busy={save.isPending} onCancel={() => setEditing(null)}
            onSave={(v) => save.mutateAsync({ id: r.id, ...v }).then(() => setEditing(null))} />
        ) : (
          <div key={r.id} className="exp">
            <div className="left">
              <span className="name">{roomTitle(r.name)}</span>
              <span className="meta">{r.room_type || 'No type'}</span>
            </div>
            <span className="amt">{r.rate_cents > 0 ? `${formatNPR(r.rate_cents)} a night` : 'No rate'}</span>
            <span className="row-actions">
              <button type="button" className="btn icon" aria-label={`Edit ${roomTitle(r.name)}`} onClick={() => setEditing(r.id)}>
                <Pencil size={14} strokeWidth={1.5} />
              </button>
              <button type="button" className="btn icon" aria-label={`Remove ${roomTitle(r.name)}`}
                disabled={occupied.has(r.id)} title={occupied.has(r.id) ? 'Someone is staying here' : undefined}
                onClick={() => onRemove(r)}>
                <Trash2 size={14} strokeWidth={1.5} />
              </button>
            </span>
          </div>
        ),
      )}
      {/* Remounted after each save, so the next room starts from a blank form. */}
      <RoomForm key={`new-${rooms.length}`} busy={save.isPending} onSave={(v) => save.mutateAsync(v)} />
    </Modal>
  );
}

function RoomForm({ room, busy, onSave, onCancel }: {
  room?: StayRoom;
  busy: boolean;
  onSave: (v: { name: string; room_type: string; rate_cents: number }) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const [name, setName] = useState(room?.name ?? '');
  const [type, setType] = useState(room?.room_type ?? '');
  const [rate, setRate] = useState(rupees(room?.rate_cents ?? 0));
  const [err, setErr] = useState<string | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    onSave({ name, room_type: type, rate_cents: parsePriceInput(rate) ?? 0 }).catch((x) => setErr(errText(x)));
  };
  return (
    <form className="stay-room-form" onSubmit={submit}>
      <Field label="Name or number">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="101" maxLength={40} required />
      </Field>
      <Field label="Type">
        <input value={type} onChange={(e) => setType(e.target.value)} placeholder="Double" maxLength={40} />
      </Field>
      <Field label="Rate a night">
        <input value={rate} onChange={(e) => setRate(e.target.value)} inputMode="decimal" placeholder="2000" />
      </Field>
      <div className="stay-room-form__go">
        {onCancel && <button type="button" className="btn" onClick={onCancel}>Cancel</button>}
        <button type="submit" className="btn primary" disabled={busy || !name.trim()}>{room ? 'Save' : 'Add room'}</button>
      </div>
      {err && <div className="banner-error">{err}</div>}
    </form>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field stay-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

// ---------------------------------------------------------------------------
// Check in and edit share one form
// ---------------------------------------------------------------------------

type GuestValues = {
  guest_name: string;
  guest_phone: string;
  guests: number;
  rate_cents: number;
  expected_checkout: string;
  note: string;
};

function GuestForm({ initial, submitLabel, busy, onSubmit, onCancel, children }: {
  initial: GuestValues;
  submitLabel: string;
  busy: boolean;
  onSubmit: (v: GuestValues) => Promise<unknown>;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const offline = useConnectivity().mode === 'offline';
  const [v, setV] = useState(initial);
  const [rate, setRate] = useState(rupees(initial.rate_cents));
  const [err, setErr] = useState<string | null>(null);
  const set = (patch: Partial<GuestValues>) => setV((x) => ({ ...x, ...patch }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    onSubmit({ ...v, rate_cents: parsePriceInput(rate) ?? 0 }).catch((x) => setErr(errText(x)));
  };
  return (
    <form onSubmit={submit}>
      {children}
      <Field label="Guest name">
        <input value={v.guest_name} onChange={(e) => set({ guest_name: e.target.value })} maxLength={80} required autoFocus />
      </Field>
      <div className="row-inputs">
        <Field label="Phone (optional)">
          <input value={v.guest_phone} onChange={(e) => set({ guest_phone: e.target.value })} inputMode="tel" maxLength={40} />
        </Field>
        <Field label="Guests">
          <input type="number" min={1} max={50} value={v.guests} onChange={(e) => set({ guests: Number(e.target.value) })} />
        </Field>
      </div>
      <div className="row-inputs">
        <Field label="Rate a night">
          <input value={rate} onChange={(e) => setRate(e.target.value)} inputMode="decimal" />
        </Field>
        <div className="field">
          <label>Leaving (optional)</label>
          <DatePicker compact value={v.expected_checkout} onChange={(d) => set({ expected_checkout: d })} placeholder="Not sure yet" />
        </div>
      </div>
      <Field label="Note (optional)">
        <input value={v.note} onChange={(e) => set({ note: e.target.value })} maxLength={500} placeholder="Late arrival, extra bed" />
      </Field>
      {err && <div className="banner-error">{err}</div>}
      {offline && <div className="field-hint">You’re offline. Stays need a connection.</div>}
      <div className="modal-actions">
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn primary" disabled={busy || offline || !v.guest_name.trim()}>{submitLabel}</button>
      </div>
    </form>
  );
}

function CheckInModal({ room, onClose, onDone }: { room: StayRoom; onClose: () => void; onDone: (id: string) => void }) {
  const checkIn = useCheckIn();
  return (
    <Modal open title={`Check in to ${roomTitle(room.name)}`} subtitle={room.room_type || undefined} onClose={onClose}>
      <GuestForm
        initial={{ guest_name: '', guest_phone: '', guests: 1, rate_cents: room.rate_cents, expected_checkout: '', note: '' }}
        submitLabel="Check in"
        busy={checkIn.isPending}
        onCancel={onClose}
        onSubmit={(v) => checkIn.mutateAsync({ room_id: room.id, ...v }).then((s) => onDone(s.id))}
      />
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// One guest: bill, nights, payments, checkout
// ---------------------------------------------------------------------------

type View = 'bill' | 'edit' | 'pay' | 'checkout';

function StayModal({ id, rooms, occupied, onClose }: {
  id: string;
  rooms: StayRoom[];
  occupied: Map<string, Stay>;
  onClose: () => void;
}) {
  const [view, setView] = useState<View>('bill');
  const stay = useStay(id);
  const update = useUpdateStay();
  const [roomId, setRoomId] = useState<string | null>(null);
  const s = stay.data;
  const back = () => setView('bill');

  if (!s) {
    return (
      <Modal open title="Stay" onClose={onClose}>
        {stay.isError ? <ErrorState compact onRetry={() => stay.refetch()} /> : <LoadingState compact />}
      </Modal>
    );
  }
  const here = roomLabel(s);
  if (view === 'edit') {
    const free = rooms.filter((r) => r.id === s.room_id || !occupied.has(r.id));
    return (
      <Modal open title={`Edit ${here}`} onClose={onClose}>
        <GuestForm
          initial={{
            guest_name: s.guest_name, guest_phone: s.guest_phone, guests: s.guests, rate_cents: s.rate_cents,
            expected_checkout: s.expected_checkout ?? '', note: s.note,
          }}
          submitLabel="Save"
          busy={update.isPending}
          onCancel={back}
          onSubmit={(v) => update.mutateAsync({ id, ...v, room_id: roomId ?? s.room_id }).then(back)}
        >
          <Field label="Room">
            <select value={roomId ?? s.room_id} onChange={(e) => setRoomId(e.target.value)}>
              {free.map((r) => (
                <option key={r.id} value={r.id}>{roomTitle(r.name)}{r.room_type && ` · ${r.room_type}`}</option>
              ))}
            </select>
          </Field>
          <div className="field-hint">Changing room keeps the bill and the rate below.</div>
        </GuestForm>
      </Modal>
    );
  }
  if (view === 'pay' || view === 'checkout') {
    return (
      <Modal open title={view === 'pay' ? `Payment from ${s.guest_name}` : `Check out ${here}`} onClose={onClose}>
        <MoneyForm key={`${view}-${s.balance_cents}`} stay={s} checkout={view === 'checkout'} onBack={back} />
      </Modal>
    );
  }
  return <BillView stay={s} onClose={onClose} onView={setView} />;
}

function BillView({ stay: s, onClose, onView }: { stay: StayDetail; onClose: () => void; onView: (v: View) => void }) {
  const { can } = usePermissions();
  const offline = useConnectivity().mode === 'offline';
  const nav = useNavigate();
  const confirm = useConfirm();
  const cancel = useCancelStay();
  const tenant = useTenantSettings();
  const inHouse = !s.checked_out_at && !s.cancelled_at;
  const manage = can('stay:manage') && !offline;
  const prefs = tenant.data?.preferences;

  const onOrder = () =>
    s.open_order_id
      ? nav(`/admin/floor/${s.open_order_id}`)
      : nav('/admin/floor/new', { state: { stayId: s.id, stayLabel: roomLabel(s) } });

  const onCancelStay = async () => {
    const ok = await confirm({
      title: `Cancel ${s.guest_name}’s check-in?`,
      message: 'The room becomes free, as if they had never checked in.',
      confirmLabel: 'Cancel check-in',
      cancelLabel: 'Keep',
      danger: true,
    });
    if (!ok) return;
    cancel.mutateAsync(s.id).then(onClose, (e) => toast.error('Could not cancel', errText(e)));
  };

  return (
    <Modal
      open
      title={roomLabel(s)}
      subtitle={[
        `${s.guests} guest${s.guests === 1 ? '' : 's'}`,
        s.checked_out_at
          ? `${day(s.checked_in_at)} to ${day(s.checked_out_at)}`
          : `since ${day(s.checked_in_at)}${s.expected_checkout ? `, leaving ${day(s.expected_checkout)}` : ''}`,
        s.guest_phone,
      ].filter(Boolean).join(' · ')}
      onClose={onClose}
    >
      {s.note && <div className="banner-info">{s.note}</div>}

      {inHouse && manage && <AddNights key={s.nights_charged} stay={s} onEdit={() => onView('edit')} />}

      {s.bills.length === 0 && <div className="kds-empty">Nothing on the bill yet.</div>}
      {s.bills.map((b) => (
        <BillRow key={b.order_id} stay={s} bill={b} canRemove={inHouse && manage} />
      ))}

      <div className="settle-totals">
        <div className="settle-row"><span>On the room</span><span className="num">{formatNPR(s.charged_cents)}</span></div>
        <Payments stay={s} canUndo={manage} />
        <hr className="settle-rule" />
        <div className="settle-row bold">
          <span>{s.left_on_credit && s.balance_cents > 0 ? 'Owed, on credit' : 'Balance'}</span>
          <span className="num" data-testid="stay-balance">{formatNPR(s.balance_cents)}</span>
        </div>
      </div>
      {s.left_on_credit && s.balance_cents > 0 && (
        <div className="field-hint">Collect this from their account on the Credit page.</div>
      )}

      <div className="modal-actions stay-actions">
        <button
          type="button"
          className="btn"
          onClick={() =>
            printStayBill({
              stay: s,
              header: (prefs?.receiptHeader || tenant.data?.name || '').trim(),
              footer: (prefs?.receiptFooter || '').trim(),
              width: receiptWidthOf(prefs?.receiptWidth),
            })
          }
        >
          <Printer size={14} strokeWidth={1.5} /> Print bill
        </button>
        {inHouse && manage && (
          <>
            <button type="button" className="btn" onClick={() => onView('edit')}>
              <Pencil size={14} strokeWidth={1.5} /> Edit
            </button>
            {s.bills.length === 0 && s.payments.length === 0 && (
              <button type="button" className="btn danger" onClick={onCancelStay} disabled={cancel.isPending}>
                Cancel check-in
              </button>
            )}
            {s.balance_cents > 0 && (
              <button type="button" className="btn" onClick={() => onView('pay')}>Take payment</button>
            )}
          </>
        )}
        {inHouse && can('order:create') && (
          <button type="button" className="btn" onClick={onOrder}>
            <UtensilsCrossed size={14} strokeWidth={1.5} /> {s.open_order_id ? 'Open order' : 'Order food'}
          </button>
        )}
        {inHouse && manage && (
          <button type="button" className="btn primary" onClick={() => onView('checkout')}>Check out</button>
        )}
      </div>
    </Modal>
  );
}

function BillRow({ stay, bill: b, canRemove }: { stay: StayDetail; bill: StayBill; canRemove: boolean }) {
  const remove = useRemoveNights();
  const confirm = useConfirm();
  const onRemove = async () => {
    const ok = await confirm({
      title: 'Take these nights off the bill?',
      message: `${formatNPR(b.room_cents)} comes off ${stay.guest_name}’s bill and off the day’s sales.`,
      confirmLabel: 'Take off',
      danger: true,
    });
    if (!ok) return;
    remove.mutateAsync({ id: stay.id, orderId: b.order_id })
      .catch((e) => toast.error('Could not remove the nights', errText(e)));
  };
  return (
    <div className="exp">
      <div className="left">
        <span className="name">{b.lines.map((l) => `${formatQty(l.qty)}× ${l.name}`).join(', ') || 'Empty order'}</span>
        <span className="meta">
          {day(b.closed_at ?? b.opened_at)}
          {!b.is_night && b.where !== roomLabel(stay) && ` · ${b.where}`}
          {b.status === 'open' && ' · still open'}
          {b.status === 'closed' && b.room_cents !== b.total_cents &&
            ` · ${formatNPR(b.total_cents - b.room_cents)} paid at the time`}
        </span>
      </div>
      <span className="amt">{formatNPR(b.status === 'open' ? b.total_cents : b.room_cents)}</span>
      {canRemove && b.is_night ? (
        <button type="button" className="btn icon" aria-label="Take these nights off the bill" disabled={remove.isPending} onClick={onRemove}>
          <Trash2 size={14} strokeWidth={1.5} />
        </button>
      ) : (
        <span />
      )}
    </div>
  );
}

function AddNights({ stay: s, onEdit }: { stay: StayDetail; onEdit: () => void }) {
  const due = s.nights_so_far - s.nights_charged;
  const [n, setN] = useState(Math.max(1, due));
  const priced = useStay(s.id, n);
  const add = useAddNights();
  const quote = priced.data?.night_quote;
  const ready = quote?.nights === n;
  if (s.rate_cents === 0) {
    return (
      <div className="stay-nights">
        <span>No nightly rate for this guest.</span>
        <button type="button" className="btn" onClick={onEdit}>Set a rate</button>
      </div>
    );
  }
  return (
    <div className="stay-nights">
      <div>
        <strong>{due > 0 ? `${nightsWord(due)} not on the bill yet` : 'Nights are up to date'}</strong>
        <div className="field-hint">
          {nightsWord(s.nights_charged)} added so far, {formatNPR(s.rate_cents)} each. Paying ahead? Add the nights
          first, then take the payment.
        </div>
      </div>
      <div className="stay-nights__go">
        <button type="button" className="btn icon" aria-label="One night fewer" disabled={n <= 1} onClick={() => setN(n - 1)}>
          <Minus size={14} strokeWidth={1.5} />
        </button>
        <span className="num" aria-live="polite">{n}</span>
        <button type="button" className="btn icon" aria-label="One night more" disabled={n >= 60} onClick={() => setN(n + 1)}>
          <Plus size={14} strokeWidth={1.5} />
        </button>
        <button
          type="button"
          className={`btn ${due > 0 ? 'primary' : ''}`}
          disabled={!ready || add.isPending}
          onClick={() =>
            add.mutateAsync({ id: s.id, nights: n, already_charged: s.nights_charged })
              .catch((e) => toast.error('Could not add the nights', errText(e)))
          }
        >
          Add {nightsWord(n)}{ready ? ` · ${formatNPR(quote.total_cents)}` : ''}
        </button>
      </div>
      {ready && quote.total_cents !== quote.subtotal_cents && (
        <div className="field-hint stay-nights__tax">
          {formatNPR(quote.subtotal_cents)} plus {formatNPR(quote.total_cents - quote.subtotal_cents)} service and VAT, from your settings.
        </div>
      )}
    </div>
  );
}

function Payments({ stay, canUndo }: { stay: StayDetail; canUndo: boolean }) {
  const reverse = useReverseStayPayment();
  const [undoing, setUndoing] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  return (
    <>
      {stay.payments.filter((p) => !p.reversed_at).map((p) => (
        <div key={p.id}>
          <div className="settle-row">
            <span>
              {p.kind === 'write_off' ? 'Written off' : `Paid ${p.payment_method === 'cash' ? 'in cash' : p.payment_method === 'bank' ? 'by bank' : 'online'}`}, {day(p.recorded_at)}
              {canUndo && p.kind === 'payment' && undoing !== p.id && (
                <> <button type="button" className="linklike" onClick={() => { setUndoing(p.id); setReason(''); }}>Undo</button></>
              )}
            </span>
            <span className="num" style={{ color: 'var(--lime-fg)' }}>−{formatNPR(p.amount_cents)}</span>
          </div>
          {undoing === p.id && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                reverse.mutateAsync({ id: stay.id, settlementId: p.id, reason })
                  .then(() => setUndoing(null), (x) => toast.error('Could not undo the payment', errText(x)));
              }}
            >
              <Field label="Why is it being undone?">
                <input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Wrong amount" required />
              </Field>
              {stay.checked_out_at && (
                <div className="field-hint">{stay.guest_name} has left, so this amount will move to the Credit page.</div>
              )}
              <div className="modal-actions" style={{ marginTop: 0 }}>
                <button type="button" className="btn" onClick={() => setUndoing(null)}>Keep payment</button>
                <button type="submit" className="btn danger" disabled={reverse.isPending || !reason.trim()}>Undo payment</button>
              </div>
            </form>
          )}
        </div>
      ))}
    </>
  );
}

/** Taking money: part of the bill while they stay, or all of it at checkout. */
function MoneyForm({ stay: s, checkout, onBack }: { stay: StayDetail; checkout: boolean; onBack: () => void }) {
  const { can } = usePermissions();
  const pay = useStayPayment();
  const out = useCheckOut();
  const canReadShift = can('shift:read');
  const shift = useCurrentShift({ enabled: canReadShift });
  const noShift = canReadShift && !shift.isPending && shift.data == null;
  const [how, setHow] = useState<'cash' | 'online' | 'bank' | 'credit' | null>(null);
  const [amount, setAmount] = useState(rupees(s.balance_cents));
  const [ref, setRef] = useState('');
  const [phone, setPhone] = useState(s.guest_phone);
  const [err, setErr] = useState<string | null>(null);
  const cents = checkout ? s.balance_cents : (parsePriceInput(amount) ?? 0);
  const busy = pay.isPending || out.isPending;
  const nothingOwed = checkout && s.balance_cents === 0;
  const due = s.nights_so_far - s.nights_charged;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      if (!checkout) {
        await pay.mutateAsync({ id: s.id, amount_cents: cents, payment_method: how as 'cash', reference_no: ref.trim() || undefined });
      } else {
        await out.mutateAsync({
          id: s.id,
          expected_balance_cents: s.balance_cents,
          ...(how === 'credit'
            ? { leave_on_credit: true, guest_phone: phone }
            : how
              ? { payment_method: how as 'cash', reference_no: ref.trim() || undefined }
              : {}),
        });
        toast.success(`${s.guest_name} checked out`, `${roomTitle(s.room_name)} is free`);
      }
      onBack();
    } catch (x) {
      setErr(errText(x));
    }
  };

  const ways = [['cash', 'Cash'], ['online', 'Online'], ['bank', 'Bank']] as const;
  return (
    <form onSubmit={submit}>
      {checkout && due > 0 && s.rate_cents > 0 && (
        <div className="banner-warn">
          {nightsWord(due)} not on the bill yet. Go back and add {due === 1 ? 'it' : 'them'} unless {due === 1 ? 'it is' : 'they are'} free.
        </div>
      )}
      {checkout && s.open_order_id && (
        <div className="banner-warn">There is still an open food order for this room. Settle it first.</div>
      )}
      <div className="settle-totals">
        <div className="settle-row bold"><span>Balance</span><span className="num">{formatNPR(s.balance_cents)}</span></div>
      </div>
      {!nothingOwed && (
        <>
          {!checkout && (
            <Field label="Amount">
              <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
            </Field>
          )}
          <div className="field">
            <label id="stay-how">Paid by</label>
            <div className="filter-row" role="group" aria-labelledby="stay-how">
              {ways.map(([k, label]) => (
                <button key={k} type="button" className={`chip ${how === k ? 'active' : ''}`} aria-pressed={how === k} onClick={() => setHow(k)}>
                  {label}
                </button>
              ))}
              {checkout && (
                <button type="button" className={`chip ${how === 'credit' ? 'active' : ''}`} aria-pressed={how === 'credit'} onClick={() => setHow('credit')}>
                  Pay later, on credit
                </button>
              )}
            </div>
          </div>
          {how === 'cash' && noShift && (
            <div className="field-hint">No shift is open, so this cash won’t be in a drawer count. Open one first if you can.</div>
          )}
          {(how === 'online' || how === 'bank') && (
            <Field label="Reference (optional)"><input value={ref} onChange={(e) => setRef(e.target.value)} /></Field>
          )}
          {how === 'credit' && (
            <>
              <Field label="Phone"><input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" required /></Field>
              <div className="field-hint">
                {phone && !isValidPhone(phone)
                  ? 'Check the number. For a foreign one, start with + and the country code.'
                  : 'They move to the Credit page, where you collect it later.'}
              </div>
            </>
          )}
        </>
      )}
      {err && <div className="banner-error">{err}</div>}
      <div className="modal-actions">
        <button type="button" className="btn" onClick={onBack}>Back to bill</button>
        <button
          type="submit"
          className="btn primary"
          disabled={busy || (!nothingOwed && !how) || (!checkout && cents <= 0) || (checkout && !!s.open_order_id)}
        >
          {!checkout ? `Record ${formatNPR(cents)}` : how === 'credit' ? 'Check out, pay later' : nothingOwed ? 'Check out' : `Take ${formatNPR(cents)} and check out`}
        </button>
      </div>
    </form>
  );
}
