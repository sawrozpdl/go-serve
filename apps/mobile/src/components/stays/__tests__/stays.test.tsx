import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { mockFetchByPath, renderWithProviders } from '@/test-utils';
import { useAuthStore } from '@/stores/auth';
import { useTenantStore } from '@/stores/tenant';
import { useDraftCart } from '@/stores/draftCart';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn() }),
  Redirect: () => null,
}));

/* eslint-disable import/first -- import screens after jest.mock() */
import Floor from '@/app/(app)/floor';
import Stays from '@/app/(app)/more/stays';
import { SettleSheet } from '@/components/settle/SettleSheet';
import { localDay } from '../CheckInSheet';
/* eslint-enable import/first */

const stay = {
  id: 's1',
  room_id: 'r1',
  room_name: '101',
  house_tab_id: 'ht1',
  guest_name: 'Asha',
  guest_phone: '',
  guests: 2,
  rate_cents: 200000,
  note: '',
  checked_in_at: '2026-12-24T06:00:00Z',
  expected_checkout: null,
  checked_out_at: null,
  cancelled_at: null,
  left_on_credit: false,
  nights_so_far: 1,
  nights_charged: 1,
  charged_cents: 279675,
  paid_cents: 0,
  balance_cents: 279675,
  open_order_id: null as string | null,
};
const quote = { nights: 1, subtotal_cents: 200000, service_charge_cents: 0, tax_cents: 0, total_cents: 200000 };
const detail = { ...stay, bills: [], payments: [], night_quote: quote };
const roomOrder = {
  id: 'o-room',
  service_table_id: null,
  table_label: 'Room 101 · Asha',
  stay_id: 's1',
  stay_house_tab_id: 'ht1',
  status: 'open',
  opened_at: new Date().toISOString(),
  live_subtotal_cents: 25000,
  items_total: 1,
  items_pending: 0,
  items_in_progress: 0,
  items_ready: 0,
  items_served: 1,
};

const ALL = ['order:*', 'stay:read', 'stay:manage', 'payment:record', 'house_tab:read'];
type Sent = { method: string; url: string; body: Record<string, unknown> };
const sent = (): Sent[] =>
  (globalThis.fetch as jest.Mock).mock.calls
    .filter(([, init]) => init?.method && init.method !== 'GET')
    .map(([url, init]) => ({ method: init.method, url: String(url), body: init.body ? JSON.parse(init.body) : {} }));
const asked = (part: string) =>
  (globalThis.fetch as jest.Mock).mock.calls.some(([url]) => String(url).includes(part));

function serve(opts: { perms?: string[]; features?: string[]; orders?: unknown[]; stay?: object } = {}) {
  mockFetchByPath({
    '/v1/me': () => ({
      json: {
        user_id: 'u',
        email: 'a@b.c',
        name: 'A',
        active_permissions: opts.perms ?? ALL,
        memberships: [],
        billing: { features: opts.features ?? ['stays'] },
      },
    }),
    '/v1/stays/rooms': () => ({
      json: {
        rooms: [
          { id: 'r1', name: '101', room_type: '', rate_cents: 200000, sort: 0 },
          { id: 'r2', name: '102', room_type: '', rate_cents: 150000, sort: 1 },
        ],
      },
    }),
    '/v1/stays/s1/checkout': () => ({ json: { ...detail, balance_cents: 0 } }),
    '/v1/stays/s1': () => ({ json: { ...detail, ...opts.stay } }),
    '/v1/stays': (body) => ({ json: body ? detail : { stays: [{ ...stay, ...opts.stay }] } }),
    '/v1/tables': () => ({ json: { tables: [] } }),
    '/v1/orders/o-room/quote': () => ({
      json: {
        subtotal_cents: 25000, discount_cents: 0, service_charge_cents: 0, tax_cents: 0,
        total_cents: 25000, paid_cents: 0, balance_cents: 25000,
      },
    }),
    '/v1/orders/o-room/payments': () => ({ json: { payments: [] } }),
    '/v1/orders/o-room/adjustments': () => ({ json: { adjustments: [] } }),
    '/v1/orders/o-room': () => ({ json: { ...roomOrder, items: [] } }),
    '/v1/orders': () => ({ json: { orders: opts.orders ?? [] } }),
    '/v1/house-tabs': () => ({ json: { house_tabs: [] } }),
    '/v1/shifts/current': () => ({ json: null }),
  });
}

/** ui/Grid mounts its children only once it knows its width. */
async function layout(testID: string) {
  await fireEvent(await screen.findByTestId(testID), 'layout', {
    nativeEvent: { layout: { width: 360, height: 400 } },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  useAuthStore.setState({ hydrated: true, hasSession: true });
  useTenantStore.getState().setActive({ slug: 'sahan', id: 't1', name: 'Sahan Cafe' });
  useDraftCart.getState().clear();
});
afterEach(() => (globalThis.fetch as jest.Mock)?.mockRestore?.());

describe('rooms on the floor', () => {
  it('starts a draft for the guest, without opening anything on the server', async () => {
    serve();
    await renderWithProviders(<Floor />);
    await layout('rooms-grid');
    await fireEvent.press(await screen.findByLabelText('room-101'));
    expect(useDraftCart.getState()).toMatchObject({ stayId: 's1', label: 'Room 101 · Asha', tableId: null });
    expect(sent()).toEqual([]);
  });

  it('rejoins the tab the room already has', async () => {
    serve({ orders: [roomOrder] });
    await renderWithProviders(<Floor />);
    await layout('rooms-grid');
    await screen.findByText('Rs 250');
    await fireEvent.press(screen.getByLabelText('room-101'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/floor/[orderId]', params: { orderId: 'o-room' } });
    expect(useDraftCart.getState().stayId).toBeNull();
  });

  it('never asks about rooms when Stays is off, and still shows a room tab left open', async () => {
    serve({ features: [], orders: [roomOrder] });
    await renderWithProviders(<Floor />);
    expect(await screen.findByText('Room 101 · Asha')).toBeOnTheScreen();
    expect(screen.queryByTestId('rooms-grid')).toBeNull();
    expect(asked('/v1/stays')).toBe(false);
  });
});

describe('Stays screen', () => {
  it('checks a guest into a free room', async () => {
    serve();
    await renderWithProviders(<Stays />);
    await layout('stay-rooms');
    await fireEvent.press(await screen.findByLabelText('room-102'));
    await fireEvent.changeText(await screen.findByLabelText('guest-name'), ' Bina ');
    await fireEvent.press(screen.getByLabelText('increase nights planned'));
    await fireEvent.press(screen.getByRole('button', { name: 'Check in' }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({
      room_id: 'r2',
      guest_name: 'Bina',
      guest_phone: '',
      guests: 1,
      rate_cents: 150000,
      expected_checkout: localDay(1),
    });
  });

  it('checks out against the balance that was on screen', async () => {
    serve();
    await renderWithProviders(<Stays />);
    await layout('stay-rooms');
    await fireEvent.press(await screen.findByLabelText('room-101'));
    await fireEvent.press(await screen.findByRole('button', { name: 'Check out' }));
    await fireEvent.press(await screen.findByText('Cash'));
    await fireEvent.press(screen.getByRole('button', { name: /and check out/ }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].url).toContain('/v1/stays/s1/checkout');
    expect(sent()[0].body).toEqual({ expected_balance_cents: 279675, payment_method: 'cash' });
  });

  it('will not check out while the room has an open food order', async () => {
    serve({ stay: { open_order_id: 'o-room' } });
    await renderWithProviders(<Stays />);
    await layout('stay-rooms');
    await fireEvent.press(await screen.findByLabelText('room-101'));
    await fireEvent.press(await screen.findByRole('button', { name: 'Check out' }));
    expect(await screen.findByText(/still an open food order/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Cash'));
    await fireEvent.press(screen.getByRole('button', { name: /and check out/ }));
    expect(sent()).toEqual([]);
  });

  it('shows a waiter the bill but no way to change it', async () => {
    serve({ perms: ['order:create', 'order:read', 'stay:read'] });
    await renderWithProviders(<Stays />);
    await layout('stay-rooms');
    await fireEvent.press(await screen.findByLabelText('room-101'));
    expect(await screen.findByRole('button', { name: 'Order food' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Check out' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Take a payment' })).toBeNull();
    expect(screen.getByLabelText('room-102')).not.toHaveProp('accessibilityRole', 'button');
  });
});

it('charges a room tab to its guest in one tap, with no shift open', async () => {
  serve({ orders: [roomOrder] });
  await renderWithProviders(
    <SettleSheet open orderId="o-room" tableLabel="Room 101 · Asha" onClose={jest.fn()} onClosed={jest.fn()} />,
  );
  await fireEvent.press(await screen.findByRole('button', { name: 'Charge Rs 250 to the room' }));
  await waitFor(() => expect(sent()).toHaveLength(1));
  expect(sent()[0].body).toMatchObject({ method: 'house_tab', house_tab_id: 'ht1', amount_cents: 25000 });
});
