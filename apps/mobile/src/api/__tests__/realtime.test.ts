import { mapEventToInvalidations, pollInvalidations, reconnectInvalidations, type WSEvent } from '@cafe-mgmt/api-types';

const slug = 'sahan';
const keys = (ev: WSEvent) => mapEventToInvalidations(ev, slug).map((k) => k.join('|'));

describe('mapEventToInvalidations', () => {
  it('kitchen → kitchen tickets', () => {
    expect(keys({ topic: 'kitchen', action: 'ticket.ready' })).toEqual(['kitchen-tickets|sahan']);
  });

  it('tables → tables + orders (floor overlays amounts)', () => {
    expect(keys({ topic: 'tables', action: 'table.updated' })).toEqual(['tables|sahan', 'orders']);
  });

  it('orders base → orders list only', () => {
    expect(keys({ topic: 'orders', action: 'order.opened' })).toEqual(['orders']);
  });

  it('orders with order_id → adds the single-order key', () => {
    expect(keys({ topic: 'orders', action: 'order.opened', ref: { order_id: 'o1' } })).toEqual([
      'orders',
      'order|sahan|o1',
    ]);
  });

  it('item-level events refresh kitchen tickets + quote', () => {
    expect(keys({ topic: 'orders', action: 'order.item.added', ref: { order_id: 'o1' } })).toEqual([
      'orders',
      'order|sahan|o1',
      'kitchen-tickets|sahan',
      'order-quote|sahan|o1',
      'order-adjustments|sahan|o1',
    ]);
  });

  // The server says order.items.ADDED (plural); matching only the singular left
  // an open settle sheet on another till showing the old total.
  it('order.items.added refreshes the quote and the discounts', () => {
    const k = keys({ topic: 'orders', action: 'order.items.added', ref: { order_id: 'o1' } });
    expect(k).toContain('order-quote|sahan|o1');
    expect(k).toContain('order-adjustments|sahan|o1');
  });

  it('a discount on another till refreshes what is owed', () => {
    expect(keys({ topic: 'orders', action: 'order.adjustment.applied', ref: { order_id: 'o1' } })).toEqual([
      'orders',
      'order|sahan|o1',
      'order-quote|sahan|o1',
      'order-adjustments|sahan|o1',
    ]);
  });

  it('closing a bill refreshes History', () => {
    expect(keys({ topic: 'orders', action: 'order.closed', ref: { order_id: 'o1' } })).toContain(
      'order-history|sahan',
    );
  });

  it('order.items.sent also refreshes kitchen tickets', () => {
    expect(keys({ topic: 'orders', action: 'order.items.sent', ref: { order_id: 'o1' } })).toContain(
      'kitchen-tickets|sahan',
    );
  });

  it('payment events refresh payments, quote, and shift', () => {
    expect(keys({ topic: 'orders', action: 'order.payment.recorded', ref: { order_id: 'o1' } })).toEqual([
      'orders',
      'order|sahan|o1',
      'stays|sahan',
      'stay|sahan',
      'order-payments|sahan|o1',
      'order-quote|sahan|o1',
      'current-shift|sahan',
      'shift-payments|sahan',
    ]);
  });

  it('payment event without order_id still refreshes the shift', () => {
    const k = keys({ topic: 'orders', action: 'order.payment.recorded' });
    expect(k).toContain('current-shift|sahan');
    expect(k).not.toContain('order-payments|sahan|undefined');
  });

  it('finance → money-shaped keys', () => {
    expect(keys({ topic: 'finance', action: 'owner.payout' })).toEqual([
      'cafe-balance',
      'cafe-owners',
      'owner-ledger',
      'accounts-balances',
    ]);
  });

  it('unknown topic → nothing', () => {
    expect(keys({ topic: 'bogus' as WSEvent['topic'], action: 'x' })).toEqual([]);
  });
});

describe('reconnectInvalidations', () => {
  it('covers everything the poll does, plus the open settle sheet and drawer', () => {
    const k = reconnectInvalidations(slug).map((x) => x.join('|'));
    expect(k).toEqual(expect.arrayContaining(pollInvalidations(slug).map((x) => x.join('|'))));
    expect(k).toEqual(expect.arrayContaining(['order-quote|sahan', 'order-payments|sahan', 'current-shift|sahan']));
  });
});

describe('pollInvalidations', () => {
  it('refreshes the operational query families', () => {
    expect(pollInvalidations(slug).map((k) => k.join('|'))).toEqual([
      'kitchen-tickets|sahan',
      'tables|sahan',
      'orders',
      'order',
      'stays|sahan',
      'stay|sahan',
    ]);
  });
});
