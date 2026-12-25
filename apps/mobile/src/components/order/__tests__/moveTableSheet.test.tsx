/**
 * Move / merge from a takeaway: other open takeaways are merge targets in their
 * own right (they have no table to pick), the merge asks first, and a tab that
 * already took money is told why it can't merge instead of failing after a tap.
 */
import { Alert } from 'react-native';
import { screen, userEvent } from '@testing-library/react-native';
import type { Order, ServiceTable } from '@cafe-mgmt/api-types';
import { renderWithProviders } from '@/test-utils';
import { MoveTableSheet } from '../MoveTableSheet';
import type { OrderController } from '../useOrderController';

const order = (over: Partial<Order>): Order =>
  ({
    service_table_id: null,
    table_label: '',
    order_type: 'takeaway',
    status: 'open',
    opened_at: '2026-01-01T10:00:00Z',
    live_subtotal_cents: 1000,
    items_total: 2,
    paid_cents: 0,
    ...over,
  }) as Order;

function ctrlFor(self: Order, walkIns: Order[], tables: ServiceTable[] = [], rooms: Order[] = []) {
  const doMove = jest.fn();
  const ctrl = {
    order: self,
    orderId: self.id,
    moveOpen: true,
    setMoveOpen: jest.fn(),
    movePending: false,
    doMove,
    tables: { data: tables, isPending: false },
    openByTable: new Map<string, Order>(),
    openWalkIns: walkIns,
    openByStay: new Map(rooms.map((o) => [o.stay_id, o])),
  } as unknown as OrderController;
  return { ctrl, doMove };
}

afterEach(() => jest.restoreAllMocks());

it('offers the other takeaways first and merges after a confirm', async () => {
  const user = userEvent.setup();
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const self = order({ id: 'ram', table_label: 'Ram' });
  const sita = order({ id: 'sita', table_label: 'Sita' });
  const { ctrl, doMove } = ctrlFor(self, [self, sita], [
    { id: 't1', name: 'T1', capacity: 2, area: '', status: 'free', icon: '', sort: 0 },
  ]);
  await renderWithProviders(<MoveTableSheet ctrl={ctrl} />);

  const headers = screen.getAllByRole('header').map((h) => String(h.props.children));
  expect(headers.indexOf('Merge with another takeaway')).toBeLessThan(headers.indexOf('Seat at a table'));
  expect(screen.queryByLabelText('merge-into-ram')).toBeNull(); // never itself

  await user.press(screen.getByLabelText('merge-into-sita'));
  expect(alert).toHaveBeenCalledWith('Merge Ram into Sita?', expect.stringContaining("Ram's 2 items"), expect.any(Array));
  expect(doMove).not.toHaveBeenCalled();

  const buttons = alert.mock.calls[0][2] as { text: string; onPress?: () => void }[];
  buttons.find((b) => b.text === 'Merge tabs')!.onPress!();
  expect(doMove).toHaveBeenCalledWith({ orderId: 'sita', label: 'Sita' });
});

it('explains, rather than offers, a merge once money is on the tab', async () => {
  const user = userEvent.setup();
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const self = order({ id: 'ram', table_label: 'Ram', paid_cents: 500 });
  const { ctrl } = ctrlFor(self, [self, order({ id: 'sita', table_label: 'Sita' })]);
  await renderWithProviders(<MoveTableSheet ctrl={ctrl} />);

  expect(screen.getByText('settle recorded payments first')).toBeOnTheScreen();
  await user.press(screen.getByLabelText('merge-into-sita'));
  expect(alert).not.toHaveBeenCalled();
});

it("offers a room's open tab, for a guest who ate at a table", async () => {
  const user = userEvent.setup();
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const self = order({ id: 'seated', service_table_id: 't1', service_table_name: 'T1' });
  const room = order({ id: 'room', stay_id: 's1', table_label: 'Room 101 · Asha' });
  const { ctrl } = ctrlFor(self, [], [], [room]);
  await renderWithProviders(<MoveTableSheet ctrl={ctrl} />);
  expect(screen.getByText('Merge into a takeaway or room')).toBeOnTheScreen();
  await user.press(screen.getByLabelText('merge-into-room'));
  expect(alert).toHaveBeenCalledWith('Merge T1 into Room 101 · Asha?', expect.any(String), expect.any(Array));
});
