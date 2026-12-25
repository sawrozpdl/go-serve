import { describe, it, expect } from 'vitest';

import { bucketOpenOrders, sortServesByName } from './floor';
import type { Order } from '@/lib/api';

/** Only the fields bucketOpenOrders reads — the rest of Order is irrelevant. */
function order(partial: Partial<Order> & { id: string }): Order {
  return partial as Order;
}

describe('bucketOpenOrders', () => {
  it('puts a seated order under its table', () => {
    const o = order({ id: 'a', service_table_id: 't1' });
    const got = bucketOpenOrders([o]);
    expect(got.byTable.get('t1')).toBe(o);
    expect(got.walkins).toEqual([]);
    expect(got.staffMeals).toEqual([]);
  });

  it('separates a staff meal from the walk-ins — the bug this fixes', () => {
    // Both are table-less. Splitting on service_table_id alone put the staff
    // meal in the walk-in grid, where it rendered as a paying guest.
    const walkin = order({ id: 'w', table_label: 'Ram' });
    const meal = order({ id: 'm', is_staff_meal: true, table_label: 'Staff meals' });
    const got = bucketOpenOrders([walkin, meal]);
    expect(got.walkins).toEqual([walkin]);
    expect(got.staffMeals).toEqual([meal]);
  });

  it('files food for a room under its stay, not with the takeaways', () => {
    const o = order({ id: 'r', stay_id: 's1', table_label: 'Room 101 · Asha' });
    const got = bucketOpenOrders([o]);
    expect(got.byStay.get('s1')).toBe(o);
    expect(got.walkins).toEqual([]);
  });

  it('treats an unnamed table-less order as a walk-in', () => {
    const got = bucketOpenOrders([order({ id: 'w' })]);
    expect(got.walkins).toHaveLength(1);
    expect(got.staffMeals).toEqual([]);
  });

  it('keeps a seated order on its table even if it is flagged a staff meal', () => {
    // The DB forbids this combination (0076), but optimistic and offline rows
    // reach the floor before any constraint has seen them, and a tile silently
    // vanishing from the table grid means the floor believes a taken table is
    // free. The table wins, and the order is not duplicated.
    const odd = order({ id: 'x', service_table_id: 't2', is_staff_meal: true });
    const got = bucketOpenOrders([odd]);
    expect(got.byTable.get('t2')).toBe(odd);
    expect(got.staffMeals).toEqual([]);
    expect(got.walkins).toEqual([]);
  });

  it('keeps only the last order seen for a table', () => {
    const first = order({ id: '1', service_table_id: 't1' });
    const second = order({ id: '2', service_table_id: 't1' });
    expect(bucketOpenOrders([first, second]).byTable.get('t1')).toBe(second);
  });

  it('handles an empty list', () => {
    const got = bucketOpenOrders([]);
    expect(got.byTable.size).toBe(0);
    expect(got.walkins).toEqual([]);
    expect(got.staffMeals).toEqual([]);
  });
});

describe('takeaway ordering', () => {
  const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 10, min)).toISOString();

  it('sorts named serves A→Z, ignoring case and accents', () => {
    const got = bucketOpenOrders([
      order({ id: 's', table_label: 'sita', opened_at: at(1) }),
      order({ id: 'r', table_label: 'Ram', opened_at: at(2) }),
      order({ id: 'a', table_label: 'Ánil', opened_at: at(3) }),
    ]).walkins.map((o) => o.id);
    expect(got).toEqual(['a', 'r', 's']);
  });

  it('compares digits numerically', () => {
    const got = sortServesByName([
      order({ id: '10', table_label: 'Bike 10', opened_at: at(1) }),
      order({ id: '2', table_label: 'Bike 2', opened_at: at(2) }),
    ]).map((o) => o.id);
    expect(got).toEqual(['2', '10']);
  });

  it('puts unnamed serves after named ones, oldest first', () => {
    const got = sortServesByName([
      order({ id: 'u-new', table_label: '', opened_at: at(9) }),
      order({ id: 'zed', table_label: 'Zed', opened_at: at(5) }),
      order({ id: 'u-old', opened_at: at(1) }),
      order({ id: 'blank', table_label: '   ', opened_at: at(3) }),
    ]).map((o) => o.id);
    expect(got).toEqual(['zed', 'u-old', 'blank', 'u-new']);
  });

  it('breaks a name tie on arrival', () => {
    const got = sortServesByName([
      order({ id: 'late', table_label: 'Ram', opened_at: at(8) }),
      order({ id: 'early', table_label: 'ram', opened_at: at(2) }),
    ]).map((o) => o.id);
    expect(got).toEqual(['early', 'late']);
  });

  it('does not mutate its input', () => {
    const input = [
      order({ id: 'b', table_label: 'B', opened_at: at(1) }),
      order({ id: 'a', table_label: 'A', opened_at: at(2) }),
    ];
    sortServesByName(input);
    expect(input.map((o) => o.id)).toEqual(['b', 'a']);
  });
});
