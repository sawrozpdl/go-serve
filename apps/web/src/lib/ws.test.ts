import { describe, expect, it } from 'vitest';
import type { WSEvent } from '@cafe-mgmt/api-types';
import { keysForEvent } from './ws';

const keys = (action: string, own = false, topic: WSEvent['topic'] = 'orders') =>
  keysForEvent({ topic, action, ref: { order_id: 'o1' } }, 'himal', own).map((k) => k.join('|'));

describe('keysForEvent', () => {
  it('another till adding, editing or discounting refreshes what is owed', () => {
    for (const a of ['order.items.added', 'order.item.updated', 'order.adjustment.applied']) {
      expect(keys(a), a).toEqual(
        expect.arrayContaining(['order|himal|o1', 'order-quote|himal|o1', 'order-adjustments|himal|o1']),
      );
    }
  });

  it("this browser's own line edit leaves the open tab alone but updates other views", () => {
    expect(keys('order.item.updated', true)).toEqual(['orders', 'kitchen-tickets|himal']);
  });

  it('a payment or discount still refreshes the money, even right after an own edit', () => {
    expect(keys('order.payment.recorded', true)).toEqual(
      expect.arrayContaining(['order-payments|himal|o1', 'order-quote|himal|o1', 'current-shift|himal']),
    );
    expect(keys('order.adjustment.applied', true)).toContain('order-quote|himal|o1');
    expect(keys('order.payment.recorded', true)).not.toContain('order|himal|o1');
  });

  it('kitchen and table events are never treated as an echo', () => {
    expect(keys('ticket.ready', true, 'kitchen')).toEqual(['kitchen-tickets|himal']);
  });
});
