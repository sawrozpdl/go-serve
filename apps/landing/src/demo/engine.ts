/* The live demo's cafe, as plain data and one reducer.
 *
 * Every screen of the demo reads this one state, so an order sent from a table
 * is the ticket in the kitchen, the bill at the till and a line in tomorrow's
 * numbers. Money is integer paisa, and the bill comes from the same maths the
 * phone app's guest cafe uses. What the demo refuses offline (opening a tab,
 * taking payment) is what the real app refuses offline. */

import { quoteTotals } from '@cafe-mgmt/money';
import { DEMO_MENU, type DemoItem } from '../data/demo-menu';

export const RATES = { service_charge_pct: '10', vat_pct: '13', vat_mode: 'exclusive' } as const;

export type View = 'floor' | 'order' | 'kitchen' | 'settle' | 'rooms' | 'room' | 'morning';
export type Place = { id: string; kind: 'table' | 'room'; name: string; short: string; seats?: number };
/** How many are on the tab, and how many of those the waiter has sent. */
export type Line = { itemId: string; qty: number; sent: number };
export type Ticket = {
  id: number;
  placeId: string;
  lines: { itemId: string; qty: number }[];
  /** Seconds on the demo's clock. */
  at: number;
  ready: boolean;
};
export type Bill = {
  placeId: string;
  lines: { itemId: string; qty: number }[];
  totalCents: number;
  /** Before VAT, which was never the cafe's money. */
  salesCents: number;
  costCents: number;
  how: 'cash' | 'online' | 'room';
};
export type Stay = {
  guest: string;
  nights: number;
  rateCents: number;
  /** Meals already charged to the room, each a finished bill. */
  charges: { label: string; cents: number }[];
  left: boolean;
};

export type State = {
  view: View;
  placeId: string | null;
  category: DemoItem['category'];
  online: boolean;
  tabs: Record<string, Line[]>;
  tickets: Ticket[];
  /** Tickets sent while the internet was off; they go out when it is back. */
  held: Ticket[];
  nextTicket: number;
  bills: Bill[];
  stays: Record<string, Stay>;
  note: string | null;
  /** The bill that was just paid, shown as a receipt until the next tap. */
  paid: Bill | null;
};

export const PLACES: Place[] = [
  ...[2, 2, 4, 4, 6, 4].map((seats, i) => ({
    id: `t${i + 1}`,
    kind: 'table' as const,
    name: `Table ${i + 1}`,
    short: `T${i + 1}`,
    seats,
  })),
  ...['101', '102', '103'].map((n) => ({ id: `r${n}`, kind: 'room' as const, name: `Room ${n}`, short: n })),
];
export const placeOf = (id: string) => PLACES.find((p) => p.id === id)!;
export const itemOf = (id: string) => DEMO_MENU.find((i) => i.id === id)!;

/** The part of the day that was over before the visitor arrived. */
export const EARLIER = { bills: 38, salesCents: 24_860_00, costCents: 9_120_00 };

export const initial: State = {
  view: 'floor',
  placeId: null,
  category: 'Mains',
  online: true,
  tabs: {
    t2: [
      { itemId: 'latte', qty: 2, sent: 2 },
      { itemId: 'croissant', qty: 1, sent: 1 },
    ],
    t5: [
      { itemId: 'thukpa', qty: 3, sent: 3 },
      { itemId: 'espresso', qty: 2, sent: 2 },
    ],
  },
  tickets: [{ id: 141, placeId: 't5', lines: [{ itemId: 'thukpa', qty: 3 }], at: -260, ready: false }],
  held: [],
  nextTicket: 142,
  bills: [],
  stays: {
    r101: {
      guest: 'Asha',
      nights: 2,
      rateCents: 2_200_00,
      charges: [{ label: 'Dinner, last night', cents: 746_00 }],
      left: false,
    },
    r103: { guest: 'Bikram', nights: 1, rateCents: 1_800_00, charges: [], left: false },
  },
  note: null,
  paid: null,
};

export type Action =
  | { type: 'go'; view: 'floor' | 'kitchen' | 'rooms' | 'morning' }
  | { type: 'open'; placeId: string }
  | { type: 'room'; placeId: string }
  | { type: 'category'; category: DemoItem['category'] }
  | { type: 'add'; itemId: string }
  | { type: 'remove'; itemId: string }
  | { type: 'send'; now: number }
  | { type: 'ready'; ticketId: number }
  | { type: 'settle' }
  | { type: 'pay'; how: Bill['how'] }
  | { type: 'checkout' }
  | { type: 'internet' }
  | { type: 'reset' };

export const subtotalOf = (lines: { itemId: string; qty: number }[]) =>
  lines.reduce((sum, l) => sum + itemOf(l.itemId).price * 100 * l.qty, 0);
export const costOf = (lines: { itemId: string; qty: number }[]) =>
  lines.reduce((sum, l) => sum + itemOf(l.itemId).cost * 100 * l.qty, 0);
export const quoteOf = (lines: { itemId: string; qty: number }[]) => quoteTotals(subtotalOf(lines), 0, 0, RATES);
export const unsent = (lines: Line[]) => lines.reduce((n, l) => n + l.qty - l.sent, 0);

/** Nights are an ordinary bill in GoServe, so they carry service and VAT too. */
export const nightsQuote = (s: Stay) => quoteTotals(s.nights * s.rateCents, 0, 0, RATES);
export const stayTotal = (s: Stay) =>
  nightsQuote(s).total_cents + s.charges.reduce((sum, c) => sum + c.cents, 0);

/** Tomorrow's numbers: the day so far plus whatever the visitor rang up. */
export function dayOf(s: State) {
  const sales = s.bills.reduce((n, b) => n + b.salesCents, EARLIER.salesCents);
  const cost = s.bills.reduce((n, b) => n + b.costCents, EARLIER.costCents);
  return { bills: EARLIER.bills + s.bills.length, sales, cost, kept: sales - cost };
}

const editTab = (s: State, edit: (lines: Line[]) => Line[]): State => {
  if (!s.placeId) return s;
  return { ...s, tabs: { ...s.tabs, [s.placeId]: edit(s.tabs[s.placeId] ?? []) }, note: null };
};

/** A tab nobody ordered on is not a tab: the table stays free. */
const dropEmpty = (tabs: State['tabs']) =>
  Object.fromEntries(Object.entries(tabs).filter(([, lines]) => lines.length > 0));

export function reduce(s: State, a: Action): State {
  switch (a.type) {
    case 'reset':
      return initial;
    case 'go':
      return { ...s, view: a.view, placeId: null, tabs: dropEmpty(s.tabs), note: null, paid: null };
    case 'open': {
      if (!s.tabs[a.placeId]?.length && !s.online) {
        return { ...s, note: 'Opening a new tab needs a connection. Tabs that are already open keep working.' };
      }
      return { ...s, view: 'order', placeId: a.placeId, note: null, paid: null };
    }
    case 'room':
      return { ...s, view: 'room', placeId: a.placeId, tabs: dropEmpty(s.tabs), note: null, paid: null };
    case 'category':
      return { ...s, category: a.category };
    case 'add':
      return editTab(s, (lines) =>
        lines.some((l) => l.itemId === a.itemId)
          ? lines.map((l) => (l.itemId === a.itemId ? { ...l, qty: l.qty + 1 } : l))
          : [...lines, { itemId: a.itemId, qty: 1, sent: 0 }],
      );
    case 'remove':
      // What the kitchen already has is not the waiter's to take back.
      return editTab(s, (lines) =>
        lines
          .map((l) => (l.itemId === a.itemId && l.qty > l.sent ? { ...l, qty: l.qty - 1 } : l))
          .filter((l) => l.qty > 0),
      );
    case 'send': {
      const lines = s.placeId ? (s.tabs[s.placeId] ?? []) : [];
      if (unsent(lines) === 0) return s;
      const ticket: Ticket = {
        id: s.nextTicket,
        placeId: s.placeId!,
        lines: lines.filter((l) => l.qty > l.sent).map((l) => ({ itemId: l.itemId, qty: l.qty - l.sent })),
        at: a.now,
        ready: false,
      };
      return {
        ...editTab(s, (ls) => ls.map((l) => ({ ...l, sent: l.qty }))),
        nextTicket: s.nextTicket + 1,
        tickets: s.online ? [ticket, ...s.tickets] : s.tickets,
        held: s.online ? s.held : [...s.held, ticket],
        note: s.online ? 'The kitchen has it.' : 'Saved on this device. It goes to the kitchen when you’re back online.',
      };
    }
    case 'ready':
      return { ...s, tickets: s.tickets.map((t) => (t.id === a.ticketId ? { ...t, ready: true } : t)) };
    case 'settle': {
      const lines = s.placeId ? (s.tabs[s.placeId] ?? []) : [];
      if (lines.length === 0 || unsent(lines) > 0) return s;
      if (!s.online) return { ...s, note: 'Taking payment needs a connection. The tab is safe until then.' };
      return { ...s, view: 'settle', note: null };
    }
    case 'pay': {
      const place = s.placeId;
      const lines = place ? s.tabs[place] : undefined;
      if (!place || !lines?.length || !s.online) return s;
      const q = quoteOf(lines);
      const bill: Bill = {
        placeId: place,
        lines: lines.map(({ itemId, qty }) => ({ itemId, qty })),
        totalCents: q.total_cents,
        salesCents: q.total_cents - q.tax_cents,
        costCents: costOf(lines),
        how: a.how,
      };
      const { [place]: _gone, ...tabs } = s.tabs;
      const stay = s.stays[place];
      return {
        ...s,
        tabs,
        bills: [...s.bills, bill],
        paid: bill,
        stays:
          a.how === 'room' && stay
            ? {
                ...s.stays,
                [place]: { ...stay, charges: [...stay.charges, { label: 'Order to the room', cents: q.total_cents }] },
              }
            : s.stays,
      };
    }
    case 'checkout': {
      const place = s.placeId;
      const stay = place ? s.stays[place] : undefined;
      if (!place || !stay || stay.left) return s;
      if (s.tabs[place]?.length) return { ...s, note: 'There is still an open food order for this room. Settle it first.' };
      if (!s.online) return { ...s, note: 'Checking out needs a connection.' };
      const q = nightsQuote(stay);
      return {
        ...s,
        // The meals were counted as sales when they were served; only the
        // nights are new.
        bills: [
          ...s.bills,
          { placeId: place, lines: [], totalCents: q.total_cents, salesCents: q.total_cents - q.tax_cents, costCents: 0, how: 'cash' },
        ],
        stays: { ...s.stays, [place]: { ...stay, left: true } },
        note: null,
      };
    }
    case 'internet': {
      if (s.online) return { ...s, online: false, note: null };
      const n = s.held.length;
      return {
        ...s,
        online: true,
        tickets: [...[...s.held].reverse(), ...s.tickets],
        held: [],
        note: n > 0 ? `Back online. ${n === 1 ? 'The waiting order is' : `All ${n} waiting orders are`} with the kitchen.` : null,
      };
    }
  }
}
