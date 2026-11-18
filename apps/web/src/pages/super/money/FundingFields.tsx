import { useAdminCash, useAdminPeople, type PaidFrom } from '@/lib/api';
import { formatNPR } from '@/components/Money';
import { PAID_FROM_LABEL, useFundingCheck, type Funding } from './funding';

export function FundingFields({
  value,
  onChange,
  cents,
}: {
  value: Funding;
  onChange: (next: Funding) => void;
  /** What is being paid, for the overdraw check and the after-this hint. */
  cents: number;
}) {
  const cash = useAdminCash();
  const people = useAdminPeople();
  const { overdrawn, holder } = useFundingCheck(value, cents);
  const payer = people.data?.people.find((p) => p.id === value.paid_by_person_id);

  return (
    <>
      <div className="field">
        <label>Paid from</label>
        <div className="seg" role="radiogroup" aria-label="Paid from">
          {(['bank', 'wallet', 'person_cash', 'out_of_pocket'] as PaidFrom[]).map((p) => (
            <button
              key={p}
              type="button"
              role="radio"
              aria-checked={value.paid_from === p}
              className={`seg-btn ${value.paid_from === p ? 'active' : ''}`}
              // The two person-funded kinds pick from different lists, so a
              // carried-over choice could be someone with no cash to spend.
              onClick={() => onChange({ paid_from: p, paid_by_person_id: '' })}
            >
              {PAID_FROM_LABEL[p]}
            </button>
          ))}
        </div>
        {value.paid_from === 'person_cash' && (
          <div className="field-hint">
            Draws down what that person is holding — the money is already ours, this records it leaving.
          </div>
        )}
      </div>

      {value.paid_from === 'out_of_pocket' && (
        <div className="field">
          <label>Who paid</label>
          <select
            value={value.paid_by_person_id}
            onChange={(e) => onChange({ ...value, paid_by_person_id: e.target.value })}
          >
            <option value="">Pick someone</option>
            {(people.data?.people ?? []).map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
          <div className="field-hint">
            {payer
              ? `Counts as ${payer.name}’s investment — nothing is owed back.`
              : 'Counts as their investment — nothing is owed back.'}
          </div>
        </div>
      )}

      {value.paid_from === 'person_cash' && (
        <div className="field">
          <label>Whose cash</label>
          <select
            value={value.paid_by_person_id}
            onChange={(e) => onChange({ ...value, paid_by_person_id: e.target.value })}
          >
            <option value="">Pick someone</option>
            {(cash.data?.holders ?? [])
              .filter((h) => h.held_cents > 0)
              .map((h) => (
                <option key={h.person_id} value={h.person_id}>
                  {h.name} — holding {formatNPR(h.held_cents)}
                </option>
              ))}
          </select>
          {holder && (
            <div className={`field-hint${overdrawn ? ' field-error' : ''}`}>
              {overdrawn
                ? `${holder.name} is only holding ${formatNPR(holder.held_cents)}.`
                : `${formatNPR(holder.held_cents)} → ${formatNPR(holder.held_cents - cents)} after this.`}
            </div>
          )}
        </div>
      )}
    </>
  );
}
