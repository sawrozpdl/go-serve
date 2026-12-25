import { describe, expect, it } from 'vitest';
import { dayOf, EARLIER, initial, quoteOf, reduce, stayTotal, type Action, type State } from './engine';

const run = (actions: Action[], from: State = initial) => actions.reduce(reduce, from);
const order: Action[] = [
  { type: 'open', placeId: 't4' },
  { type: 'add', itemId: 'momo' },
  { type: 'add', itemId: 'momo' },
  { type: 'add', itemId: 'cappuccino' },
];

describe('the bill', () => {
  // 860.00 + 10% = 946.00, + 13% = 1,068.98: the same steps as buildQuote in the
  // API, whose own percentages are checked against Go in the phone app's tests.
  it('adds service, then VAT on both', () => {
    expect(quoteOf([{ itemId: 'momo', qty: 2 }, { itemId: 'cappuccino', qty: 1 }])).toMatchObject({
      subtotal_cents: 860_00,
      service_charge_cents: 86_00,
      tax_cents: 122_98,
      total_cents: 1068_98,
    });
  });
});

describe('one order, every screen', () => {
  it('goes from table to kitchen to till to tomorrow', () => {
    const sent = run([...order, { type: 'send', now: 5 }]);
    expect(sent.tickets[0]).toMatchObject({ placeId: 't4', at: 5, lines: [{ itemId: 'momo', qty: 2 }, { itemId: 'cappuccino', qty: 1 }] });
    const paid = run([{ type: 'settle' }, { type: 'pay', how: 'cash' }], sent);
    expect(paid.tabs.t4).toBeUndefined();
    const day = dayOf(paid);
    expect(day.sales).toBe(EARLIER.salesCents + 946_00); // VAT is not the cafe's
    expect(day.cost).toBe(EARLIER.costCents + (128 * 2 + 78) * 100);
    expect(day.bills).toBe(EARLIER.bills + 1);
  });

  it('sends only what is new the second time', () => {
    const s = run([...order, { type: 'send', now: 1 }, { type: 'add', itemId: 'momo' }, { type: 'send', now: 2 }]);
    expect(s.tickets[0].lines).toEqual([{ itemId: 'momo', qty: 1 }]);
    expect(run([{ type: 'send', now: 3 }], s)).toBe(s);
  });

  it('never takes back what the kitchen has, or settles what it has not', () => {
    const s = run([...order, { type: 'send', now: 1 }, { type: 'remove', itemId: 'cappuccino' }]);
    expect(s.tabs.t4).toHaveLength(2);
    expect(run([...order, { type: 'settle' }]).view).toBe('order');
  });

  it('leaves a table free when nobody ordered', () => {
    expect(run([{ type: 'open', placeId: 't4' }, { type: 'go', view: 'floor' }]).tabs.t4).toBeUndefined();
  });
});

describe('internet off', () => {
  const off = run([...order, { type: 'internet' }]);

  it('keeps taking items on an open tab, and tells the kitchen once on return', () => {
    const waiting = run([{ type: 'send', now: 9 }], off);
    expect(waiting.tickets).toHaveLength(1);
    expect(waiting.held).toHaveLength(1);
    const back = run([{ type: 'internet' }], waiting);
    expect(back.held).toEqual([]);
    expect(back.tickets.filter((t) => t.placeId === 't4')).toHaveLength(1);
  });

  it('refuses new tabs and payment, like the real app', () => {
    expect(run([{ type: 'go', view: 'floor' }, { type: 'open', placeId: 't1' }], off)).toMatchObject({ view: 'floor', note: expect.stringContaining('connection') });
    const s = run([{ type: 'send', now: 1 }, { type: 'settle' }], off);
    expect(s.view).toBe('order');
    expect(run([{ type: 'pay', how: 'cash' }], s).bills).toEqual([]);
  });
});

describe('rooms', () => {
  it('puts food on the room, and counts it as a sale only once', () => {
    const before = stayTotal(initial.stays.r101);
    const s = run([
      { type: 'open', placeId: 'r101' },
      { type: 'add', itemId: 'espresso' },
      { type: 'send', now: 1 },
      { type: 'settle' },
      { type: 'pay', how: 'room' },
    ]);
    const food = quoteOf([{ itemId: 'espresso', qty: 1 }]);
    expect(stayTotal(s.stays.r101)).toBe(before + food.total_cents);
    const out = run([{ type: 'room', placeId: 'r101' }, { type: 'checkout' }], s);
    expect(out.stays.r101.left).toBe(true);
    // 2 nights at 2,200 + 10% service, plus the espresso. No VAT, no meal twice.
    expect(dayOf(out).sales - EARLIER.salesCents).toBe(4_840_00 + 198_00);
    expect(run([{ type: 'checkout' }], out)).toBe(out);
  });

  it('will not check out over an open food order', () => {
    const s = run([
      { type: 'open', placeId: 'r101' },
      { type: 'add', itemId: 'espresso' },
      { type: 'room', placeId: 'r101' },
      { type: 'checkout' },
    ]);
    expect(s.stays.r101.left).toBe(false);
    expect(s.note).toContain('open food order');
  });
});
