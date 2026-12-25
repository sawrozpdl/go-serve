/**
 * Order-taking hooks. Reads + mutations mirror the web contract exactly
 * (endpoints, payloads, optimistic patterns). Client-generated UUIDs on
 * add-items make the writes idempotent so the M5 offline replay is a drop-in.
 * Money ops (settle/payments/discounts) live in M3 and stay online-only.
 */
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { addOnsUnitCents, formatQty } from '@cafe-mgmt/api-types';
import type {
  AddOnChoice,
  Order,
  OrderItemAddOn,
  OrderItemRow,
  OrderStatus,
  KitchenStatus,
  AddOrderItemsVars,
  SettleQuote,
} from '@cafe-mgmt/api-types';
import { api } from './client';
import { recomputeOrderDerived } from './orderDerive';
import { qk } from './queryKeys';
import { useTenantStore } from '../stores/tenant';
import { isOffline } from '../stores/connectivity';
import { hasUnsentOps, sendOrQueue } from '../offline/queue';
import { replayQueuedOps } from '../offline/replay';

export type SendResult = {
  sent: number;
  to_kitchen: number;
  marked_ready: number;
  auto_served: number;
};

/** Re-exported from ./orderDerive, which stays free of any ./client import so
 *  the demo backend can share the one implementation. */
export { recomputeOrderDerived } from './orderDerive';

function useSlug() {
  return useTenantStore((s) => s.active?.slug);
}

// Line ids whose add request is in flight RIGHT NOW (online path). Edits on
// them are skipped until the insert lands — a PATCH against an id the server
// hasn't accepted yet 404s, and the optimistic row would be rolled back.
// (Offline-queued lines are deliberately NOT in this set: edits on them queue
// behind the add, which is safe because replay is FIFO per order.)
const inFlightAddIds = new Set<string>();

/** True while a line's insert hasn't been confirmed by the server AND we're
 *  online. Mirrors web's `isUnconfirmedItemId` (apps/web/src/lib/api.ts) so the
 *  two clients skip the same lines when stacking and editing. */
export function isUnconfirmedItemId(id: string): boolean {
  return inFlightAddIds.has(id) && !isOffline();
}

/** Apply `fn` to the cached order and re-derive; returns the previous snapshot
 * for rollback. */
function patchOrder(qc: QueryClient, key: readonly unknown[], fn: (o: Order) => Order): Order | undefined {
  const prev = qc.getQueryData<Order>(key);
  if (prev) qc.setQueryData(key, recomputeOrderDerived(fn(prev)));
  return prev;
}

/** True while this order's latest changes haven't reached the server, so a
 *  refetch would bring back a tab without them. */
export function awaitingReplay(orderId: string): boolean {
  return isOffline() || hasUnsentOps(orderId);
}

/** A line change moves the tab, what is owed, and any category promotion (the
 *  server re-computes those on every change). */
function invalidateLineMoney(qc: QueryClient, slug: string, orderId: string) {
  void qc.invalidateQueries({ queryKey: qk.order(slug, orderId) });
  void qc.invalidateQueries({ queryKey: qk.orderQuote(slug, orderId) });
  void qc.invalidateQueries({ queryKey: qk.orderAdjustments(slug, orderId) });
}

/** Undo one refused line change, leaving the rest of the tab alone. */
function restoreLine(qc: QueryClient, key: readonly unknown[], prev: Order | undefined, itemId: string) {
  const line = prev?.items?.find((i) => i.id === itemId);
  if (!line) return;
  patchOrder(qc, key, (o) => ({
    ...o,
    items: (o.items ?? []).map((i) => (i.id === itemId ? line : i)),
  }));
}

export function useOrders(status: OrderStatus = 'open') {
  const slug = useSlug();
  return useQuery({
    queryKey: qk.orders(slug ?? '', status),
    queryFn: () =>
      api
        .get<{ orders: Order[] }>(`/v1/orders?status=${status}`, { tenantSlug: slug })
        .then((r) => r.orders),
    enabled: !!slug,
  });
}

export function useOrder(orderId: string | undefined) {
  const slug = useSlug();
  const qc = useQueryClient();
  return useQuery({
    queryKey: qk.order(slug ?? '', orderId ?? ''),
    // While this device still has unsent changes to the tab, what it shows is
    // newer than what the server has: a refetch would make those lines vanish,
    // and staff would add them again. The replay refreshes the tab when done.
    queryFn: async () => {
      const fresh = await api.get<Order>(`/v1/orders/${orderId}`, { tenantSlug: slug });
      const shown = qc.getQueryData<Order>(qk.order(slug ?? '', orderId ?? ''));
      return shown && hasUnsentOps(orderId) ? shown : fresh;
    },
    enabled: !!slug && !!orderId,
  });
}

export function useOpenOrder() {
  const slug = useSlug();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      service_table_id?: string | null;
      table_label?: string;
      notes?: string;
      /** Opens (or rejoins) the shared staff-meals tab — free food, never a
       *  sale. The server hands back the running tab if one is open. */
      staff_meal?: boolean;
      /** Food for an occupied room. Joins the room's tab if one is open. */
      stay_id?: string;
    }) =>
      api.post<Order>('/v1/orders', body, { tenantSlug: slug }),
    onSuccess: (order) => {
      qc.setQueryData(qk.order(slug ?? '', order.id), order);
      void qc.invalidateQueries({ queryKey: qk.orders(slug ?? '') });
      void qc.invalidateQueries({ queryKey: qk.tables(slug ?? '') });
    },
  });
}

export function useAddOrderItems() {
  const slug = useSlug();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: AddOrderItemsVars) => {
      // When it can't be sent: captured for replay; the optimistic cache row
      // (added in onMutate) IS the state until the queue drains. Client line ids
      // make the eventual POST idempotent.
      const it = vars.items[0];
      const label =
        vars.items.length > 1
          ? `Add ${vars.items.length} items`
          : it
            ? `${formatQty(it.qty)}× ${vars.optimistic?.menu_item_name ?? vars.optimisticLines?.[0]?.menu_item_name ?? 'item'}`
            : 'Add items';
      return sendOrQueue<{ items: OrderItemRow[] }>(
        {
          tenantSlug: slug ?? '',
          orderId: vars.orderId,
          kind: 'add_items',
          payload: { items: vars.items },
          label,
        },
        () => api.post(`/v1/orders/${vars.orderId}/items`, { items: vars.items }, { tenantSlug: slug }),
        () => ({ items: [] }),
        () => void replayQueuedOps(qc),
      );
    },
    onMutate: async (vars) => {
      const key = qk.order(slug ?? '', vars.orderId);
      // Only the online path races: an offline add is queued, and later edits
      // replay behind it in FIFO order.
      if (!isOffline()) for (const it of vars.items) inFlightAddIds.add(it.id);
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<Order>(key);
      if (prev && vars.optimistic && vars.items[0]) {
        const it = vars.items[0];
        const line: OrderItemRow = {
          id: it.id,
          order_id: vars.orderId,
          menu_item_id: it.menu_item_id,
          menu_item_name: vars.optimistic.menu_item_name,
          qty: it.qty,
          unit_price_cents: vars.optimistic.unit_price_cents,
          // The unit price is FOLDED (base + add-ons), so the base has to be
          // carried separately or a later add-on edit would re-fold onto the
          // already-folded number.
          base_price_cents: vars.optimistic.base_price_cents,
          line_cents: vars.optimistic.unit_price_cents * it.qty,
          // Priced rows straight from the picker: without them the "+ Extra
          // cheese" sub-lines only appeared after the refetch, so the ticket
          // showed a price with no visible reason for it.
          add_ons: vars.optimisticAddOns ?? [],
          modifiers: it.modifiers ?? null,
          notes: it.notes ?? '',
          kitchen_status: 'pending',
          created_at: new Date().toISOString(),
        };
        qc.setQueryData(key, recomputeOrderDerived({ ...prev, items: [...(prev.items ?? []), line] }));
      } else if (prev && vars.optimisticLines) {
        const lines = vars.optimisticLines.map((l) => ({ ...l, order_id: vars.orderId }));
        qc.setQueryData(key, recomputeOrderDerived({ ...prev, items: [...(prev.items ?? []), ...lines] }));
      }
      return { key };
    },
    onError: (_e, vars, ctx) => {
      // Take back only the refused lines. Restoring a snapshot of the whole tab
      // would also drop any other line added since.
      const refused = new Set(vars.items.map((i) => i.id));
      if (ctx) patchOrder(qc, ctx.key, (o) => ({ ...o, items: (o.items ?? []).filter((i) => !refused.has(i.id)) }));
    },
    onSettled: (_d, _e, vars) => {
      // Released whether the insert succeeded or failed: on failure the
      // optimistic row is rolled back, so nothing is left pointing at the id.
      for (const it of vars.items) inFlightAddIds.delete(it.id);
      if (awaitingReplay(vars.orderId)) return; // the optimistic cache is the truth until replay
      invalidateLineMoney(qc, slug ?? '', vars.orderId);
      void qc.invalidateQueries({ queryKey: qk.orders(slug ?? '') });
    },
  });
}

export function useUpdateOrderItem() {
  const slug = useSlug();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: {
      orderId: string;
      itemId: string;
      /** `add_ons` is whole-set (PUT semantics): omit to leave them alone, send
       *  `[]` to clear. The server re-folds unit_price_cents onto the line's own
       *  base_price_cents, so only ids and qty travel. */
      patch: { qty?: number; notes?: string; modifiers?: unknown; add_ons?: AddOnChoice[] };
      /** Priced rows for the cache only — the PATCH sends ids, the server prices. */
      optimisticAddOns?: OrderItemAddOn[];
    }) => {
      return sendOrQueue<unknown>(
        {
          tenantSlug: slug ?? '',
          orderId: vars.orderId,
          kind: 'update_item',
          payload: { itemId: vars.itemId, patch: vars.patch },
          label: 'Edit line',
        },
        () => api.patch(`/v1/orders/${vars.orderId}/items/${vars.itemId}`, vars.patch, { tenantSlug: slug }),
        () => undefined,
        () => void replayQueuedOps(qc),
      );
    },
    onMutate: async (vars) => {
      const key = qk.order(slug ?? '', vars.orderId);
      await qc.cancelQueries({ queryKey: key });
      // add_ons in the patch are bare ids; the cache wants the PRICED rows, so
      // they are spread from `optimisticAddOns` instead and the id-only form is
      // kept out of the row.
      const { add_ons: _ids, ...cachePatch } = vars.patch;
      const prev = patchOrder(qc, key, (o) => ({
        ...o,
        items: (o.items ?? []).map((i) => {
          if (i.id !== vars.itemId) return i;
          const addOns = vars.optimisticAddOns ?? i.add_ons;
          // Re-fold onto the line's OWN base, never onto the current folded
          // price — that is what the server does (orders.go UpdateOrderItem).
          const unit = vars.optimisticAddOns
            ? (i.base_price_cents ?? i.unit_price_cents) + addOnsUnitCents(vars.optimisticAddOns)
            : i.unit_price_cents;
          const qty = cachePatch.qty ?? i.qty;
          return { ...i, ...cachePatch, add_ons: addOns, unit_price_cents: unit, line_cents: unit * qty };
        }),
      }));
      return { prev, key };
    },
    onError: (_e, vars, ctx) => {
      if (ctx) restoreLine(qc, ctx.key, ctx.prev, vars.itemId);
    },
    onSettled: (_d, _e, vars) => {
      if (awaitingReplay(vars.orderId)) return;
      invalidateLineMoney(qc, slug ?? '', vars.orderId);
      void qc.invalidateQueries({ queryKey: qk.orders(slug ?? '') });
    },
  });
}

export function useVoidOrderItem() {
  const slug = useSlug();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { orderId: string; itemId: string; reason?: string }) => {
      return sendOrQueue<unknown>(
        {
          tenantSlug: slug ?? '',
          orderId: vars.orderId,
          kind: 'void_item',
          payload: { itemId: vars.itemId, reason: vars.reason ?? '' },
          label: 'Remove line',
        },
        () =>
          api.post(
            `/v1/orders/${vars.orderId}/items/${vars.itemId}/void`,
            { reason: vars.reason ?? '' },
            { tenantSlug: slug },
          ),
        () => undefined,
        () => void replayQueuedOps(qc),
      );
    },
    onMutate: async (vars) => {
      const key = qk.order(slug ?? '', vars.orderId);
      await qc.cancelQueries({ queryKey: key });
      const nowIso = new Date().toISOString();
      const prev = patchOrder(qc, key, (o) => ({
        ...o,
        items: (o.items ?? []).map((i) =>
          i.id === vars.itemId ? { ...i, voided_at: nowIso, void_reason: vars.reason ?? '' } : i,
        ),
      }));
      return { prev, key };
    },
    onError: (_e, vars, ctx) => {
      if (ctx) restoreLine(qc, ctx.key, ctx.prev, vars.itemId);
    },
    onSettled: (_d, _e, vars) => {
      if (awaitingReplay(vars.orderId)) return;
      invalidateLineMoney(qc, slug ?? '', vars.orderId);
      void qc.invalidateQueries({ queryKey: qk.orders(slug ?? '') });
    },
  });
}

export function useSendOrderToKitchen() {
  const slug = useSlug();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (orderId: string): Promise<SendResult> => {
      const queued = (): SendResult => {
        // Count the pending lines BEFORE flipping them (order matters), then
        // optimistically mark them in_progress so the tab reflects the send.
        // The real send-to-kitchen replays (idempotently) when the queue drains.
        const key = qk.order(slug ?? '', orderId);
        const cached = qc.getQueryData<Order>(key);
        const sent = (cached?.items ?? []).filter(
          (i) => !i.voided_at && i.kitchen_status === 'pending',
        ).length;
        const nowIso = new Date().toISOString();
        patchOrder(qc, key, (o) => ({
          ...o,
          items: (o.items ?? []).map((i) =>
            !i.voided_at && i.kitchen_status === 'pending'
              ? { ...i, kitchen_status: 'in_progress' as KitchenStatus, sent_to_kitchen_at: nowIso }
              : i,
          ),
        }));
        return { sent, to_kitchen: sent, marked_ready: 0, auto_served: 0 };
      };
      return sendOrQueue(
        { tenantSlug: slug ?? '', orderId, kind: 'send_kitchen', payload: {}, label: 'Send to kitchen' },
        () => api.post<SendResult>(`/v1/orders/${orderId}/send-to-kitchen`, {}, { tenantSlug: slug }),
        queued,
        () => void replayQueuedOps(qc),
      );
    },
    onSettled: (_d, _e, orderId) => {
      if (awaitingReplay(orderId)) return;
      void qc.invalidateQueries({ queryKey: qk.order(slug ?? '', orderId) });
      void qc.invalidateQueries({ queryKey: qk.orders(slug ?? '') });
      void qc.invalidateQueries({ queryKey: qk.kitchenTickets(slug ?? '') });
    },
  });
}

/**
 * Cancel (discard) an open tab — frees the table and removes the order. The
 * server only allows it when nothing has been sent to the kitchen; online-only
 * (like settle), so no offline path. Mirrors web's POST /orders/{id}/cancel.
 */
export function useCancelOrder() {
  const slug = useSlug();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (orderId: string) => api.post(`/v1/orders/${orderId}/cancel`, {}, { tenantSlug: slug }),
    onSettled: (_d, _e, orderId) => {
      void qc.invalidateQueries({ queryKey: qk.order(slug ?? '', orderId) });
      void qc.invalidateQueries({ queryKey: qk.orders(slug ?? '') });
    },
  });
}

/** Exactly one destination: a table (null = detach to take-away), or a specific
 *  open order to merge into — how two takeaways become one. */
export type MoveOrderVars =
  | { orderId: string; service_table_id: string | null }
  | { orderId: string; merge_into_order_id: string };

export function useMoveOrder() {
  const slug = useSlug();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ orderId, ...body }: MoveOrderVars) =>
      api.post<{ order_id: string; merged: boolean }>(`/v1/orders/${orderId}/move`, body, {
        tenantSlug: slug,
      }),
    onSuccess: (data, vars) => {
      void qc.invalidateQueries({ queryKey: qk.orders(slug ?? '') });
      void qc.invalidateQueries({ queryKey: qk.tables(slug ?? '') });
      // The source changed (moved, or closed by a merge) and on a merge the
      // destination gained items — neither detail may be served from cache.
      void qc.invalidateQueries({ queryKey: qk.order(slug ?? '', vars.orderId) });
      if (data.order_id !== vars.orderId) {
        void qc.invalidateQueries({ queryKey: qk.order(slug ?? '', data.order_id) });
      }
    },
  });
}

export function useRenameOrder() {
  const slug = useSlug();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { orderId: string; table_label: string }) =>
      api.post(`/v1/orders/${vars.orderId}/rename`, { table_label: vars.table_label }, { tenantSlug: slug }),
    onSuccess: (_d, vars) => {
      void qc.invalidateQueries({ queryKey: qk.order(slug ?? '', vars.orderId) });
      void qc.invalidateQueries({ queryKey: qk.orders(slug ?? '') });
    },
  });
}

/** Settle quote — read now (used by the summary bar); the settle flow is M3. */
export function useSettleQuote(orderId: string | undefined) {
  const slug = useSlug();
  return useQuery({
    queryKey: qk.orderQuote(slug ?? '', orderId ?? ''),
    queryFn: () => api.get<SettleQuote>(`/v1/orders/${orderId}/quote`, { tenantSlug: slug }),
    enabled: !!slug && !!orderId,
  });
}
