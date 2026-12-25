/**
 * Wifi up, internet coming and going — the case where "offline" is only
 * discovered by a request failing. Driven through the real hooks, queue and
 * replay; only fetch is faked.
 */
import type { ReactNode } from 'react';
import { renderHook, act, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Order, OrderItemRow } from '@cafe-mgmt/api-types';
import { useTenantStore } from '@/stores/tenant';
import { useConnectivity } from '@/stores/connectivity';
import { getQueuedOps, useOfflineQueue } from '@/offline/queue';
import { replayQueuedOps } from '@/offline/replay';
import { qk } from '@/api/queryKeys';
import { useAddOrderItems, useOrder, useUpdateOrderItem } from '@/api/orders';

let uuidN = 0;
jest.mock('expo-crypto', () => ({ randomUUID: () => `op-${(uuidN += 1)}` }));

const SLUG = 'himal';
const KEY = qk.order(SLUG, 'o1');
let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

const reply = (status: number, json: unknown = {}) =>
  ({ status, ok: status < 400, statusText: '', headers: { get: () => null }, json: async () => json }) as unknown as Response;

/** `handle` answers each write; returning 'drop' means it never got through. */
function mockApi(handle: (call: string) => Response | 'drop' | Promise<Response>) {
  const calls: string[] = [];
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    // The server has none of the unsent lines.
    if (method === 'GET') return reply(200, { id: 'o1', status: 'open', items: [] });
    const body = JSON.parse(String(init?.body ?? '{}')) as { items?: { id: string }[]; qty?: number };
    const call = body.items ? `add ${body.items.map((i) => i.id).join()}` : `qty ${body.qty}`;
    calls.push(call);
    const r = await handle(call);
    if (r === 'drop') throw new TypeError('Network request failed');
    return r;
  });
  return calls;
}

const line = (id: string): OrderItemRow =>
  ({ id, order_id: 'o1', menu_item_id: 'm', menu_item_name: id, qty: 1, unit_price_cents: 100, line_cents: 100, modifiers: null, notes: '', kitchen_status: 'pending', created_at: '' }) as OrderItemRow;
const addVars = (id: string) => ({
  orderId: 'o1',
  items: [{ id, menu_item_id: 'm', qty: 1 }],
  optimistic: { menu_item_name: id, unit_price_cents: 100 },
});
const shown = () => client.getQueryData<Order>(KEY)?.items?.map((i) => `${i.id} x${i.qty}`);

beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: Infinity } },
  });
  useTenantStore.setState({ active: { slug: SLUG, id: 't1', name: 'Himal' } });
  useConnectivity.setState({ mode: 'online' });
  useOfflineQueue.setState({ ops: [] });
  client.setQueryData(KEY, { id: 'o1', status: 'open', items: [] });
});
afterEach(() => {
  client.clear();
  jest.restoreAllMocks();
});

it('keeps the change that discovers the drop, and sends later ones after it', async () => {
  let up = false;
  const calls = mockApi(() => (up ? reply(200, { items: [] }) : 'drop'));
  const { result } = await renderHook(() => ({ add: useAddOrderItems(), edit: useUpdateOrderItem() }), { wrapper });

  await act(async () => { await result.current.add.mutateAsync(addVars('a')); });
  expect(getQueuedOps()).toHaveLength(1);

  // Back, but nothing has replayed yet: the edit must not overtake the add.
  up = true;
  useConnectivity.setState({ mode: 'online' });
  await act(async () => { await result.current.edit.mutateAsync({ orderId: 'o1', itemId: 'a', patch: { qty: 2 } }); });
  await waitFor(() => expect(getQueuedOps()).toHaveLength(0));
  expect(calls).toEqual(['add a', 'add a', 'qty 2']);
});

it('a refetch does not wipe unsent lines off the ticket', async () => {
  mockApi(() => 'drop');
  const { result } = await renderHook(() => ({ order: useOrder('o1'), add: useAddOrderItems() }), { wrapper });
  await act(async () => { await result.current.add.mutateAsync(addVars('a')); });
  await act(async () => { await result.current.order.refetch(); });
  expect(shown()).toEqual(['a x1']);
});

it('one refused add takes back only its own line', async () => {
  let refuse: (r: Response) => void = () => undefined;
  mockApi((c) => (c === 'add a' ? new Promise<Response>((r) => { refuse = r; }) : reply(200, { items: [line('b')] })));
  const { result } = await renderHook(() => useAddOrderItems(), { wrapper });

  let first: Promise<unknown> = Promise.resolve();
  await act(async () => { first = result.current.mutateAsync(addVars('a')).catch((e: unknown) => e); });
  await act(async () => { await result.current.mutateAsync(addVars('b')); });
  expect(shown()).toEqual(['a x1', 'b x1']);

  await act(async () => { refuse(reply(400, { message: 'sold out' })); await first; });
  expect(shown()).toEqual(['b x1']);
  expect(getQueuedOps()).toHaveLength(0);
});

it('a refused edit puts back only that line', async () => {
  client.setQueryData(KEY, { id: 'o1', status: 'open', items: [line('a'), line('b')] });
  mockApi(() => reply(409, { code: 'order_not_open', message: 'closed' }));
  const { result } = await renderHook(() => useUpdateOrderItem(), { wrapper });
  await act(async () => {
    await result.current.mutateAsync({ orderId: 'o1', itemId: 'a', patch: { qty: 5 } }).catch(() => undefined);
  });
  expect(shown()).toEqual(['a x1', 'b x1']);
});

it('a replay asked for while one is running makes another pass', async () => {
  const op = (id: string) => ({ id: `q-${id}`, tenantSlug: SLUG, orderId: `o-${id}`, kind: 'add_items' as const, payload: { items: [{ id, menu_item_id: 'm', qty: 1 }] }, label: id, createdAt: 0, status: 'queued' as const });
  useOfflineQueue.setState({ ops: [op('a')] });
  const calls = mockApi((c) => {
    if (c === 'add a') {
      useOfflineQueue.setState((s) => ({ ops: [...s.ops, op('late')] }));
      void replayQueuedOps(client);
    }
    return reply(200, { items: [] });
  });
  await replayQueuedOps(client);
  expect(calls).toEqual(['add a', 'add late']);
  expect(getQueuedOps()).toHaveLength(0);
});
