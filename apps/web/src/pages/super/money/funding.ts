import { useAdminCash, type PaidFrom } from '@/lib/api';

/* How a platform spend was paid for — shared by "Record spending" and "Add
 * stock", which the API funds by the same rule (resolveFunding):
 *
 *   bank | wallet  — a company account
 *   person_cash    — cash someone collected for us; can't overdraw it
 *   out_of_pocket  — they paid personally; it becomes their capital */

export const PAID_FROM_LABEL: Record<PaidFrom, string> = {
  bank: 'Bank',
  wallet: 'Wallet',
  person_cash: 'Collected cash',
  out_of_pocket: 'Paid personally',
};

export type Funding = { paid_from: PaidFrom; paid_by_person_id: string };

export const DEFAULT_FUNDING: Funding = { paid_from: 'bank', paid_by_person_id: '' };

export function isPersonFunded(f: Funding): boolean {
  return f.paid_from === 'person_cash' || f.paid_from === 'out_of_pocket';
}

/** Whether `funding` can pay `cents`: a person is named when one must be, and
 *  collected cash isn't overdrawn. Mirrors the server, so Save is disabled
 *  rather than bounced. */
export function useFundingCheck(funding: Funding, cents: number) {
  const cash = useAdminCash();
  const holder = cash.data?.holders.find((h) => h.person_id === funding.paid_by_person_id);
  const overdrawn = funding.paid_from === 'person_cash' && !!holder && cents > holder.held_cents;
  const complete = !isPersonFunded(funding) || !!funding.paid_by_person_id;
  return { ok: complete && !overdrawn, overdrawn, holder };
}
