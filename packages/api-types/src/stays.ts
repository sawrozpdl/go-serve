// Stays: rooms and guests of a small lodge (migration 0110). The money is an
// ordinary credit account that belongs to the stay, so every figure here comes
// from the server; clients never add up a guest's bill themselves.

export type StayRoom = {
  id: string;
  name: string;
  room_type: string;
  rate_cents: number;
  sort: number;
};

export type Stay = {
  id: string;
  room_id: string;
  room_name: string;
  /** The account "charge to room" puts food on. */
  house_tab_id: string;
  guest_name: string;
  guest_phone: string;
  guests: number;
  /** What this guest pays per night; a later room price change leaves it alone. */
  rate_cents: number;
  note: string;
  checked_in_at: string;
  /** YYYY-MM-DD */
  expected_checkout: string | null;
  checked_out_at: string | null;
  cancelled_at: string | null;
  left_on_credit: boolean;
  /** Calendar days since arrival, at least 1. A suggestion, never a charge. */
  nights_so_far: number;
  nights_charged: number;
  charged_cents: number;
  paid_cents: number;
  balance_cents: number;
  /** The room's running food tab, if one is open. */
  open_order_id: string | null;
};

export type StayBill = {
  order_id: string;
  where: string;
  status: 'open' | 'closed';
  is_night: boolean;
  opened_at: string;
  closed_at: string | null;
  subtotal_cents: number;
  discount_cents: number;
  service_charge_cents: number;
  tax_cents: number;
  total_cents: number;
  /** The part of this bill that is on the room. */
  room_cents: number;
  lines: { name: string; qty: number; line_cents: number }[];
};

export type StayPayment = {
  id: string;
  kind: 'payment' | 'write_off';
  amount_cents: number;
  payment_method: string | null;
  reference_no: string;
  recorded_at: string;
  reversed_at: string | null;
};

export type NightQuote = {
  nights: number;
  subtotal_cents: number;
  service_charge_cents: number;
  tax_cents: number;
  total_cents: number;
};

export type StayDetail = Stay & {
  bills: StayBill[];
  payments: StayPayment[];
  night_quote: NightQuote | null;
};

export type StayInput = {
  room_id?: string;
  guest_name?: string;
  guest_phone?: string;
  guests?: number;
  rate_cents?: number;
  /** YYYY-MM-DD, or '' to clear. */
  expected_checkout?: string;
  note?: string;
};

/** "101" reads as a quantity on a kitchen docket; "Room 101" does not. Mirrors
 *  roomTitle in the API. */
export function roomTitle(name: string): string {
  return /^[0-9]/.test(name) ? `Room ${name}` : name;
}

export function roomLabel(s: Pick<Stay, 'room_name' | 'guest_name'>): string {
  return `${roomTitle(s.room_name)} · ${s.guest_name}`;
}

/** What to do at the desk for a guest, given the café's date (YYYY-MM-DD). */
export function stayDue(s: Pick<Stay, 'expected_checkout'>, today: string): 'today' | 'late' | null {
  if (!s.expected_checkout) return null;
  if (s.expected_checkout === today) return 'today';
  return s.expected_checkout < today ? 'late' : null;
}
