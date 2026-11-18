import { useState } from 'react';
import { Link } from 'react-router-dom';
import { PackagePlus, ShoppingCart, Trash2, Lock } from 'lucide-react';

import {
  useAdminHardware,
  useAdminCreateStockPurchase,
  useAdminCreateHardwareSale,
  useAdminDeleteStockPurchase,
  useAdminDeleteHardwareSale,
  useAdminPeople,
  useAdminTenants,
  type FinanceRange,
  type HardwareMovement,
  type HardwareProduct,
  type ReceivedInto,
} from '@/lib/api';
import { QueryState } from '@/components/QueryState';
import { Modal } from '@/components/Modal';
import { DatePicker } from '@/components/DatePicker';
import { SearchSelect } from '@/components/SearchSelect';
import { useConfirm } from '@/components/ConfirmDialog';
import { formatNPR } from '@/components/Money';
import { fmtDay, todayIso } from '@/lib/dates';
import { FundingFields } from './FundingFields';
import { DEFAULT_FUNDING, PAID_FROM_LABEL, isPersonFunded, useFundingCheck, type Funding } from './funding';

/* Hardware we buy and resell (0099) — printers, cash drawers.
 *
 * Buying stock is NOT spending: the money becomes stock on the shelf, and only
 * turns into a cost when a unit sells, at the average cost of what's on hand.
 * So two printers bought at 6,000 and sold at 10,000 show 8,000 profit, and
 * nothing in between reads as a 12,000 loss. */

const RECEIVED_LABEL: Record<ReceivedInto, string> = {
  bank: 'Bank',
  wallet: 'Wallet',
  cash: 'Cash in hand',
};

/** Rupees typed into a field → paisa. */
const toCents = (v: string) => Math.round((parseFloat(v) || 0) * 100);

/** Mirrors the API's costOf: the share of remaining cost the units take,
 *  rounded half up; the last units take exactly what's left. */
function costOf(p: HardwareProduct, qty: number): number {
  if (qty >= p.on_hand) return p.stock_value_cents;
  return Math.floor((p.stock_value_cents * qty + Math.floor(p.on_hand / 2)) / p.on_hand);
}

const day = (iso: string) => fmtDay(`${iso}T00:00:00`);
const units = (n: number) => `${n} unit${n === 1 ? '' : 's'}`;

export function HardwareTab({ range }: { range: FinanceRange }) {
  const q = useAdminHardware(range);
  const [adding, setAdding] = useState(false);
  const [selling, setSelling] = useState<HardwareProduct | 'pick' | null>(null);

  const products = q.data?.products ?? [];
  const movements = q.data?.movements ?? [];
  const t = q.data?.totals;
  const inStock = products.filter((p) => p.on_hand > 0);

  return (
    <>
      <div className="kpis">
        <div className="kpi">
          <span className="label">In stock</span>
          <span className="value">{units(t?.on_hand ?? 0)}</span>
          <span className="delta">{formatNPR(t?.stock_value_cents ?? 0)} at cost</span>
        </div>
        <div className="kpi">
          <span className="label">Sales in range</span>
          <span className="value">{formatNPR(t?.revenue_cents ?? 0)}</span>
          <span className="delta">{units(t?.sold_qty ?? 0)}</span>
        </div>
        <div className="kpi">
          <span className="label">Profit in range</span>
          <span className={`value ${(t?.profit_cents ?? 0) < 0 ? 'cash-out' : 'cash-in'}`}>
            {formatNPR(t?.profit_cents ?? 0)}
          </span>
          <span className="delta">after {formatNPR(t?.cost_cents ?? 0)} cost of units sold</span>
        </div>
      </div>

      <div className="filter-row">
        <span className="muted">
          Stock is at cost and isn’t spending — a unit’s cost counts only when it sells.
        </span>
        <div style={{ display: 'flex', gap: 'var(--space-2)', marginLeft: 'auto' }}>
          <button className="btn" disabled={inStock.length === 0} onClick={() => setSelling('pick')}>
            <ShoppingCart size={14} strokeWidth={1.8} style={{ marginRight: 6 }} /> Record sale
          </button>
          <button className="btn primary" onClick={() => setAdding(true)}>
            <PackagePlus size={14} strokeWidth={1.8} style={{ marginRight: 6 }} /> Add stock
          </button>
        </div>
      </div>

      <QueryState
        isPending={q.isPending}
        isError={q.isError}
        error={q.error}
        refetch={q.refetch}
        isEmpty={products.length === 0}
        errorTitle="Could not load hardware"
        emptyTitle="No hardware yet"
        emptyHint="Add stock when you buy printers or other hardware to resell to cafés."
      >
        <section className="panel">
          <div className="panel-head"><h3>Products</h3><span className="meta">stock is all-time · sales in range</span></div>
          <div className="table-scroll">
            <table className="t">
              <thead>
                <tr>
                  <th>Product</th><th className="num">On hand</th><th className="num">Avg cost</th>
                  <th className="num">Sold</th><th className="num">Sales</th><th className="num">Profit</th><th />
                </tr>
              </thead>
              <tbody>
                {products.map((p) => (
                  <tr key={p.id}>
                    <td>{p.name}</td>
                    <td className="num">{p.on_hand}</td>
                    <td className="num">{p.on_hand > 0 ? formatNPR(p.avg_cost_cents) : <span className="muted">—</span>}</td>
                    <td className="num">{p.sold_qty}</td>
                    <td className="num">{formatNPR(p.revenue_cents)}</td>
                    <td className={`num ${p.profit_cents < 0 ? 'cash-out' : p.profit_cents > 0 ? 'cash-in' : ''}`}>
                      {formatNPR(p.profit_cents)}
                    </td>
                    <td className="super-row-actions">
                      {p.on_hand > 0 && (
                        <button className="btn" onClick={() => setSelling(p)} aria-label={`Sell ${p.name}`}>
                          Sell
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <MovementsPanel movements={movements} />
      </QueryState>

      {adding && <AddStockModal products={products} onClose={() => setAdding(false)} />}
      {selling && (
        <SaleModal
          products={inStock}
          initial={selling === 'pick' ? inStock[0] : selling}
          onClose={() => setSelling(null)}
        />
      )}
    </>
  );
}

function MovementsPanel({ movements }: { movements: HardwareMovement[] }) {
  const confirm = useConfirm();
  const delPurchase = useAdminDeleteStockPurchase();
  const delSale = useAdminDeleteHardwareSale();

  const onDelete = async (m: HardwareMovement) => {
    const purchase = m.kind === 'purchase';
    if (await confirm({
      title: purchase ? 'Delete this stock purchase?' : 'Delete this sale?',
      message: (
        <>
          <strong>{m.qty} × {m.product_name}</strong> {purchase ? 'bought' : 'sold'} for{' '}
          {formatNPR(m.total_cents)}, on {day(m.occurred_on)}.
          {'\n'}
          {purchase
            ? 'The units come off the shelf and the money goes back to where it was paid from.'
            : 'The units go back on the shelf, and the sale comes off revenue and profit.'}
        </>
      ),
      danger: true,
      confirmLabel: 'Delete',
    })) {
      (purchase ? delPurchase : delSale).mutate(m.id);
    }
  };

  return (
    <section className="panel" style={{ marginTop: 'var(--space-4)' }}>
      <div className="panel-head"><h3>Movements</h3><span className="meta">in range</span></div>
      {movements.length === 0 ? (
        <p className="hint">Nothing bought or sold in this range.</p>
      ) : (
        <div className="table-scroll">
          <table className="t">
            <thead>
              <tr>
                <th>Date</th><th /><th>Product</th><th className="num">Qty × unit</th>
                <th className="num">Total</th><th className="num">Profit</th><th>Money</th><th>Café</th><th />
              </tr>
            </thead>
            <tbody>
              {movements.map((m) => (
                <tr key={`${m.kind}-${m.id}`}>
                  <td>{day(m.occurred_on)}</td>
                  <td><span className={`pill ${m.kind === 'sale' ? 'ok' : ''}`}>{m.kind === 'sale' ? 'Sold' : 'Bought'}</span></td>
                  <td>
                    {m.product_name}
                    {(m.vendor || m.note) && (
                      <div className="muted" style={{ fontSize: 12 }}>{[m.vendor, m.note].filter(Boolean).join(' — ')}</div>
                    )}
                  </td>
                  <td className="num">{m.qty} × {formatNPR(m.unit_cents)}</td>
                  <td className={`num ${m.kind === 'sale' ? 'cash-in' : 'cash-out'}`}>
                    {m.kind === 'sale' ? '+' : '−'}{formatNPR(m.total_cents)}
                  </td>
                  <td className={`num ${(m.profit_cents ?? 0) < 0 ? 'cash-out' : ''}`}>
                    {m.profit_cents === undefined ? <span className="muted">—</span> : formatNPR(m.profit_cents)}
                  </td>
                  <td><MoneyPill m={m} /></td>
                  <td>
                    {m.tenant_id
                      ? <Link to={`/super/tenants/${m.tenant_id}`}>{m.cafe_name}</Link>
                      : <span className="muted">—</span>}
                  </td>
                  <td className="super-row-actions">
                    {m.cash_linked ? (
                      <span
                        className="muted"
                        title="Went through someone’s collected cash — that ledger is append-only. Record a correcting entry instead."
                      >
                        <Lock size={13} strokeWidth={1.7} aria-label="Can’t be deleted" />
                      </span>
                    ) : (
                      <button className="btn icon" title="Delete" onClick={() => void onDelete(m)}>
                        <Trash2 size={14} strokeWidth={1.7} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Where the money came from (a purchase) or went (a sale). */
function MoneyPill({ m }: { m: HardwareMovement }) {
  if (m.kind === 'sale') {
    return m.account === 'cash'
      ? <span className="pill warn">{m.person_name} · cash</span>
      : <span className="pill">{RECEIVED_LABEL[m.account as ReceivedInto]}</span>;
  }
  if (m.account === 'person_cash') return <span className="pill warn">{m.person_name}’s cash</span>;
  if (m.account === 'out_of_pocket') return <span className="pill">{m.person_name} · personal</span>;
  return <span className="pill">{PAID_FROM_LABEL[m.account as keyof typeof PAID_FROM_LABEL]}</span>;
}

/* --- Add stock ----------------------------------------------------------- */

function AddStockModal({ products, onClose }: { products: HardwareProduct[]; onClose: () => void }) {
  const create = useAdminCreateStockPurchase();
  // Either a product id, or (typed, not picked) the name of a new product.
  const [product, setProduct] = useState(products[0]?.id ?? '');
  const [form, setForm] = useState({ qty: '1', unitCost: '', occurred_on: todayIso(), vendor: '', note: '' });
  const [funding, setFunding] = useState<Funding>(DEFAULT_FUNDING);

  const existing = products.find((p) => p.id === product);
  const newName = existing ? '' : product.trim();
  const qty = Math.floor(Number(form.qty) || 0);
  const unitCost = toCents(form.unitCost);
  const total = qty * unitCost;
  const funded = useFundingCheck(funding, total);
  const canSave = (!!existing || !!newName) && qty > 0 && unitCost > 0 && funded.ok && !create.isPending;

  const submit = async () => {
    await create.mutateAsync({
      ...(existing ? { product_id: existing.id, product_name: existing.name } : { new_product_name: newName }),
      qty,
      unit_cost_cents: unitCost,
      occurred_on: form.occurred_on,
      vendor: form.vendor.trim(),
      note: form.note.trim(),
      paid_from: funding.paid_from,
      paid_by_person_id: isPersonFunded(funding) ? funding.paid_by_person_id : null,
    });
    onClose();
  };

  return (
    <Modal open title="Add stock" subtitle="Hardware bought to resell — it sits at cost until it sells." onClose={onClose}>
      <div className="field">
        <label>Product</label>
        <SearchSelect
          options={products.map((p) => ({ value: p.id, label: p.name }))}
          value={product}
          onChange={setProduct}
          placeholder="pick, or type a new product…"
          allowCustom
        />
        {newName && <div className="field-hint">New product: “{newName}”.</div>}
      </div>
      <div className="row-2">
        <div className="field">
          <label>Quantity</label>
          <input type="number" min={1} step={1} value={form.qty} onChange={(e) => setForm({ ...form, qty: e.target.value })} />
        </div>
        <div className="field">
          <label>Cost per unit</label>
          <input
            type="number" min={0} step="0.01" value={form.unitCost} placeholder="0.00"
            onChange={(e) => setForm({ ...form, unitCost: e.target.value })}
          />
          {total > 0 && <div className="field-hint">{formatNPR(total)} in all</div>}
        </div>
      </div>
      <div className="field">
        <label>Date</label>
        <DatePicker value={form.occurred_on} onChange={(occurred_on) => setForm({ ...form, occurred_on })} compact />
      </div>
      <div className="field">
        <label>Vendor</label>
        <input value={form.vendor} onChange={(e) => setForm({ ...form, vendor: e.target.value })} placeholder="who we bought from" />
      </div>

      <FundingFields value={funding} onChange={setFunding} cents={total} />

      <div className="field">
        <input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="note (optional)" />
      </div>
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={!canSave} onClick={() => void submit()}>
          {create.isPending ? 'Saving…' : 'Add stock'}
        </button>
      </div>
    </Modal>
  );
}

/* --- Record sale ----------------------------------------------------------- */

function SaleModal({
  products,
  initial,
  onClose,
}: {
  products: HardwareProduct[];
  initial?: HardwareProduct;
  onClose: () => void;
}) {
  const create = useAdminCreateHardwareSale();
  const tenants = useAdminTenants();
  const people = useAdminPeople();
  const [productId, setProductId] = useState(initial?.id ?? '');
  const [form, setForm] = useState({
    qty: '1', price: '', occurred_on: todayIso(), tenant_id: '',
    received_into: 'bank' as ReceivedInto, collector: '', note: '',
  });

  const p = products.find((x) => x.id === productId);
  const qty = Math.floor(Number(form.qty) || 0);
  const price = toCents(form.price);
  const total = qty * price;
  const tooMany = !!p && qty > p.on_hand;
  const cost = p && qty > 0 && !tooMany ? costOf(p, qty) : 0;
  const cash = form.received_into === 'cash';
  const canSave =
    !!p && qty > 0 && !tooMany && form.price !== '' && price >= 0 &&
    (!cash || !!form.collector) && !create.isPending;

  const submit = async () => {
    if (!p) return;
    await create.mutateAsync({
      product_id: p.id,
      product_name: p.name,
      qty,
      unit_price_cents: price,
      occurred_on: form.occurred_on,
      tenant_id: form.tenant_id || null,
      received_into: form.received_into,
      collected_by_person_id: cash ? form.collector : null,
      note: form.note.trim(),
    });
    onClose();
  };

  return (
    <Modal open title="Record a sale" onClose={onClose}>
      <div className="field">
        <label>Product</label>
        <select value={productId} onChange={(e) => setProductId(e.target.value)}>
          {products.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name} — {x.on_hand} in stock
            </option>
          ))}
        </select>
      </div>
      <div className="row-2">
        <div className="field">
          <label>Quantity</label>
          <input type="number" min={1} step={1} value={form.qty} onChange={(e) => setForm({ ...form, qty: e.target.value })} />
          {tooMany && <div className="field-hint field-error">Only {p?.on_hand} in stock.</div>}
        </div>
        <div className="field">
          <label>Price per unit</label>
          <input
            type="number" min={0} step="0.01" value={form.price} placeholder="0.00" autoFocus
            onChange={(e) => setForm({ ...form, price: e.target.value })}
          />
          {p && qty > 0 && !tooMany && form.price !== '' && (
            <div className="field-hint" aria-label="sale-preview">
              {formatNPR(total)} − {formatNPR(cost)} cost ={' '}
              <strong className={total - cost < 0 ? 'cash-out' : 'cash-in'}>
                {formatNPR(total - cost)} {total - cost < 0 ? 'loss' : 'profit'}
              </strong>
            </div>
          )}
        </div>
      </div>

      <div className="field">
        <label>Café <span className="muted">(optional)</span></label>
        <SearchSelect
          options={(tenants.data?.tenants ?? []).map((t) => ({ value: t.tenant_id, label: `${t.name} · /${t.slug}` }))}
          value={form.tenant_id}
          onChange={(tenant_id) => setForm({ ...form, tenant_id })}
          placeholder="who bought it…"
        />
      </div>
      <div className="field">
        <label>Date</label>
        <DatePicker value={form.occurred_on} onChange={(occurred_on) => setForm({ ...form, occurred_on })} compact />
      </div>
      <div className="field">
        <label>Paid into</label>
        <div className="seg" role="radiogroup" aria-label="Paid into">
          {(['bank', 'wallet', 'cash'] as ReceivedInto[]).map((r) => (
            <button
              key={r}
              type="button"
              role="radio"
              aria-checked={form.received_into === r}
              className={`seg-btn ${form.received_into === r ? 'active' : ''}`}
              onClick={() => setForm({ ...form, received_into: r, collector: '' })}
            >
              {RECEIVED_LABEL[r]}
            </button>
          ))}
        </div>
      </div>
      {cash && (
        <div className="field">
          <label>Who collected it</label>
          <select value={form.collector} onChange={(e) => setForm({ ...form, collector: e.target.value })}>
            <option value="">Pick someone</option>
            {(people.data?.people ?? []).map((x) => (
              <option key={x.id} value={x.id}>{x.name}</option>
            ))}
          </select>
          <div className="field-hint">They hold it until it’s banked or spent — it shows on the Cash tab.</div>
        </div>
      )}
      <div className="field">
        <input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="note, e.g. serial number (optional)" />
      </div>
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={!canSave} onClick={() => void submit()}>
          {create.isPending ? 'Saving…' : 'Record sale'}
        </button>
      </div>
    </Modal>
  );
}
