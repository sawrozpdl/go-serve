/**
 * The first send of a new tab: open it, hand over the cart, fire the kitchen.
 * Any of the three can fail, and none may lose what the waiter typed.
 */
import type { ReactNode } from 'react';
import { renderHook, act } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { MenuItem, Order } from '@cafe-mgmt/api-types';
import { useTenantStore } from '@/stores/tenant';
import { useConnectivity } from '@/stores/connectivity';
import { useDraftCart, startDraft } from '@/stores/draftCart';
import { getQueuedOps, useOfflineQueue } from '@/offline/queue';
import { qk } from '@/api/queryKeys';
import { toast } from '@/lib/toast';
import { useOrderController } from '../useOrderController';

let uuidN = 0;
jest.mock('expo-crypto', () => ({ randomUUID: () => `l-${(uuidN += 1)}` }));
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ orderId: 'new' }),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));
jest.mock('@/lib/toast', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const SLUG = 'himal';
let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

const reply = (status: number, json: unknown) =>
  ({ status, ok: status < 400, statusText: '', headers: { get: () => null }, json: async () => json }) as unknown as Response;

const momo = { id: 'm1', category_id: 'c1', name: 'Momo', price_cents: 20000, modifier_group_ids: [] } as unknown as MenuItem;

/** `onItems` decides each attempt to hand over the cart; 'drop' = no network. */
function mockApi(onItems: (attempt: number) => Response | 'drop') {
  const calls: string[] = [];
  let attempts = 0;
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    if ((init?.method ?? 'GET').toUpperCase() !== 'POST') {
      if (url.includes('/v1/orders?')) return reply(200, { orders: [] });
      if (url.includes('/v1/me')) return reply(200, { user_id: 'u', active_permissions: ['order:create', 'order:add_items', 'order:send_kitchen'], memberships: [] });
      return reply(200, { items: [], categories: [], groups: [], outlets: [], tables: [], adjustments: [], preferences: {} });
    }
    const what = url.endsWith('/items') ? 'items' : url.endsWith('/send-to-kitchen') ? 'send' : url.endsWith('/cancel') ? 'cancel' : 'open';
    calls.push(what);
    if (what === 'items') {
      const r = onItems((attempts += 1));
      if (r === 'drop') throw new TypeError('Network request failed');
      return r;
    }
    if (what === 'send') return reply(200, { sent: 1, to_kitchen: 1, marked_ready: 0, auto_served: 0 });
    return reply(200, { id: 'o-1', status: 'open', items: [] });
  });
  return calls;
}

async function withMomo() {
  startDraft('tbl1', 'T1');
  const hook = await renderHook(() => useOrderController(), { wrapper });
  await act(async () => { await hook.result.current.addMenuItem(momo); });
  return hook.result;
}

beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: Infinity } },
  });
  useTenantStore.setState({ active: { slug: SLUG, id: 't1', name: 'Himal' } });
  useConnectivity.setState({ mode: 'online' });
  useOfflineQueue.setState({ ops: [] });
  jest.mocked(toast.success).mockClear();
  jest.mocked(toast.error).mockClear();
});
afterEach(() => {
  client.clear();
  jest.restoreAllMocks();
});

it('keeps the cart when the lines are refused, and retries on the SAME tab', async () => {
  const calls = mockApi((n) => (n === 1 ? reply(400, { message: 'Momo is sold out' }) : reply(200, { items: [] })));
  const result = await withMomo();

  await act(async () => { await result.current.doSend(); });
  expect(toast.error).toHaveBeenCalled();
  expect(useDraftCart.getState().items).toHaveLength(1);
  expect(result.current.items.map((i) => i.menu_item_name)).toEqual(['Momo']);

  await act(async () => { await result.current.doSend(); });
  expect(calls).toEqual(['open', 'items', 'items', 'send']); // one tab opened, not two
  expect(useDraftCart.getState().items).toHaveLength(0);
});

it('cancelling after a refused send frees the table', async () => {
  const calls = mockApi(() => reply(400, { message: 'no' }));
  const result = await withMomo();
  await act(async () => { await result.current.doSend(); });
  await act(async () => { await result.current.cancelOrder(); });
  expect(calls).toEqual(['open', 'items', 'cancel']);
  expect(useDraftCart.getState().openedId).toBeNull();
});

it('opens afresh when the half-opened tab was closed elsewhere', async () => {
  const calls = mockApi((n) => (n === 1 ? reply(409, { code: 'order_not_open', message: 'closed' }) : reply(200, { items: [] })));
  const result = await withMomo();
  await act(async () => { await result.current.doSend(); });
  await act(async () => { await result.current.doSend(); });
  expect(calls).toEqual(['open', 'items', 'open', 'items', 'send']);
});

it('queues the cart when the connection drops right after opening, and says so', async () => {
  mockApi(() => 'drop');
  const result = await withMomo();
  await act(async () => { await result.current.doSend(); });

  expect(getQueuedOps().map((o) => o.kind)).toEqual(['add_items', 'send_kitchen']);
  // Nothing vanished from the screen, and nobody was told the kitchen has it.
  expect(client.getQueryData<Order>(qk.order(SLUG, 'o-1'))?.items?.map((i) => i.menu_item_name)).toEqual(['Momo']);
  expect(result.current.items).toHaveLength(1);
  expect(jest.mocked(toast.success).mock.calls.map((c) => c[0])).toEqual(['1 item waiting to send']);
});
