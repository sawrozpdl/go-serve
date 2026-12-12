import { useMemo } from 'react';
import { ChevronRight, Phone } from 'lucide-react';

import { findSimilar, splitHighlight } from '@cafe-mgmt/validation';
import { formatNPR } from '@/components/Money';
import type { HouseTab } from '@/lib/api';

/**
 * "Already on your books?" — shown under the Name field while creating a credit
 * account, listing existing accounts that look like the one being typed.
 *
 * Staff were opening a second "Ram" because nothing said the first existed, and
 * the debt split across two ledgers. This only suggests: two customers can
 * share a name, so it never blocks Create. Picking a row hands the existing
 * account to `onPick` (the page opens its ledger instead).
 *
 * Matches come from the list the page already has — no request per keystroke.
 */
export function ExistingCreditHint({
  tabs,
  name,
  phone,
  onPick,
}: {
  tabs: readonly HouseTab[];
  name: string;
  phone: string;
  onPick: (tab: HouseTab) => void;
}) {
  const matches = useMemo(
    () => findSimilar({ name, phone }, tabs, { name: (t) => t.name, phone: (t) => t.contact_phone }),
    [name, phone, tabs],
  );

  // aria-live on an always-present wrapper so a screen reader hears the panel
  // appear, rather than a node that mounts already-announced.
  return (
    <div aria-live="polite">
      {matches.length > 0 && (
        <div className="similar-hint">
          <div className="similar-hint__head">
            Already on your books? <span>Open the existing account instead of a duplicate.</span>
          </div>
          <ul className="similar-hint__list">
            {matches.map(({ item: t, reason, highlight }) => {
              const [before, hit, after] = splitHighlight(t.name, highlight);
              return (
                <li key={t.id}>
                  <button type="button" className="similar-hint__row" onClick={() => onPick(t)}>
                    <span className="similar-hint__main">
                      <span className="similar-hint__name">
                        {before}
                        {hit && <mark>{hit}</mark>}
                        {after}
                      </span>
                      <span className="similar-hint__meta">
                        {reason === 'phone' && (
                          <span className="similar-hint__tag similar-hint__tag--strong">
                            <Phone size={10} strokeWidth={2} aria-hidden="true" /> same phone
                          </span>
                        )}
                        {!t.is_active && <span className="similar-hint__tag">archived</span>}
                        {t.contact_phone && <span>{t.contact_phone}</span>}
                      </span>
                    </span>
                    <span className="similar-hint__owed num">
                      {t.balance_cents > 0 ? `${formatNPR(t.balance_cents)} owed` : 'nothing owed'}
                    </span>
                    <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
