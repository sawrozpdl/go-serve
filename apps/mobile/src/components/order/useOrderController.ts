/**
 * useOrderController — all order-taking state, data and handlers for the tab
 * detail screen, lifted out of the route so the phone (sheet) and tablet
 * (split-view) compositions share one brain. The logic here is moved verbatim
 * from the old floor/[orderId].tsx: the ensureRef promise-dedupe, the
 * stackItems add/remove symmetry, the KOT print sequencing on send, and the
 * offline nudges all behave exactly as before.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { haptics } from '@/lib/haptics';
import * as Crypto from 'expo-crypto';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  addOnKey,
  addOnsUnitCents,
  bucketOpenOrders,
  hasModifierGroups,
  resolveServeLabel,
  toAddOnChoices,
  type Order,
  type OrderItemAddOn,
  type MenuItem,
  type OrderItemRow,
} from '@cafe-mgmt/api-types';
import { useMenuCategories, useMenuItems, useModifierGroups } from '@/api/menu';
import { useTenantSettings } from '@/api/tenant';
import {
  useOrder,
  useOrders,
  useOpenOrder,
  awaitingReplay,
  useAddOrderItems,
  useUpdateOrderItem,
  useVoidOrderItem,
  useSendOrderToKitchen,
  useRenameOrder,
  useCancelOrder,
  useMoveOrder,
  recomputeOrderDerived,
  isUnconfirmedItemId,
} from '@/api/orders';
import { useServiceTables } from '@/api/tables';
import { useMe } from '@/api/auth';
import { can } from '@/auth/permissions';
import { useOutlets } from '@/api/outlets';
import { useOfflineQueue, queuedLineIds, opsForOrder } from '@/offline/queue';
import { isOffline, useConnectivity } from '@/stores/connectivity';
import { useDraftCart } from '@/stores/draftCart';
import {
  shouldPrintKot,
  selectCookBoundPending,
  printKitchenDocket,
  groupDocketsByOutlet,
} from '@/printing/kot';
import { toast } from '@/lib/toast';
import { errorText } from '@/lib/errorText';
import {
  useCloseOrder,
  useOrderAdjustments,
  useApplyAdjustment,
  useRemoveAdjustment,
} from '@/api/settle';
import { discountTotal, checkoutChargesHint, afterDiscount } from '@/order/totals';

/** Where a tab is being moved: a table (null = detach to take-away), or a
 *  specific open order to merge into (its label feeds the success toast). */
export type MoveTarget = { tableId: string | null } | { orderId: string; label: string };

/** Say so when the server refuses a change. The line snaps back on its own, which
 *  without a word looks like a missed tap. A .catch, not mutate's onError option:
 *  that one only fires for the latest call, so fast taps would hide a refusal. */
const onRefused = (title: string) => (e: unknown) => {
  toast.error(title, errorText(e));
};

/** Never claim the kitchen has something that is still on this phone. */
function toastSent(orderId: string, sent: number) {
  const count = `${sent} item${sent === 1 ? '' : 's'}`;
  haptics.notifySuccess();
  if (awaitingReplay(orderId)) {
    toast.success(`${count} waiting to send`, 'The kitchen gets them when the connection is back.');
  } else {
    toast.success(`${count} sent to kitchen`);
  }
}

export function useOrderController() {
  const params = useLocalSearchParams<{ orderId: string; tableId?: string; tableName?: string }>();
  const isDraft = params.orderId === 'new';

  const [createdId, setCreatedId] = useState<string | null>(null);
  const orderId = isDraft ? createdId : params.orderId;

  const me = useMe();
  const settings = useTenantSettings();
  const menuItems = useMenuItems();
  const categories = useMenuCategories();
  const modifierGroups = useModifierGroups();
  const outlets = useOutlets();
  const orderQ = useOrder(orderId ?? undefined);
  // Discounts applied at the till. Without these the ticket's "TOTAL" was the
  // raw subtotal, so a discount was invisible on the very document the cashier
  // reads the price off.
  const adjustments = useOrderAdjustments(orderId ?? undefined);
  const applyAdj = useApplyAdjustment();
  const removeAdj = useRemoveAdjustment();

  const openOrder = useOpenOrder();
  const addItems = useAddOrderItems();
  const updateItem = useUpdateOrderItem();
  const voidItem = useVoidOrderItem();
  const send = useSendOrderToKitchen();
  const rename = useRenameOrder();
  const cancel = useCancelOrder();
  const move = useMoveOrder();
  const router = useRouter();
  const tables = useServiceTables();
  const openOrders = useOrders('open');

  const prefs = settings.data?.preferences;
  // Whether any outlet has a network printer — gates the reprint affordance.
  const hasOutletPrinter = (outlets.data ?? []).some((o) => !!o.printer_ip?.trim());
  const stackPref = prefs?.stackItems ?? true;

  const canAdd = can(me.data, 'order:add_items') || can(me.data, 'order:create');
  const canEditItems = can(me.data, 'order:update_item');
  // Stacking onto an EXISTING server line bumps its qty via PATCH, so it needs
  // `order:update_item` — without this an add-only waiter got a 403 on the
  // second tap of the same item (web: TabPage.tsx:410). The DRAFT cart is
  // device-local and PATCHes nothing, so it stacks on the preference alone.
  const stackItems = stackPref && canEditItems;
  const canSend = can(me.data, 'order:send_kitchen');
  const canVoid = can(me.data, 'order:void_item');
  const canSettle = can(me.data, 'order:settle');
  const canCancel = can(me.data, 'order:cancel');
  const canMove = can(me.data, 'order:create');
  const offline = useConnectivity((s) => s.mode === 'offline');

  // Open orders keyed by table — lets the move sheet flag a target table that
  // already has a tab running as a merge instead of a plain transfer — plus
  // the open takeaways (sorted by name, staff meals excluded), which are merge
  // targets in their own right: a takeaway has no table to name.
  const { byTable: openByTable, walkins: openWalkIns, byStay: openByStay } = bucketOpenOrders(openOrders.data ?? []);

  const [confirmSend, setConfirmSend] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [settleOpen, setSettleOpen] = useState(false);
  // A sent line the user is voiding — holds the reason sheet's target.
  const [voidTarget, setVoidTarget] = useState<{ id: string; name: string } | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  // The item whose add-on picker is open (null = closed).
  const [addOnFor, setAddOnFor] = useState<MenuItem | null>(null);
  // The ticket line whose add-ons are being CHANGED (null = closed). Separate
  // from addOnFor: that one is adding a new dish, this one is editing extras on
  // a line that already exists, and both open the same sheet.
  const [addOnLine, setAddOnLine] = useState<OrderItemRow | null>(null);
  const [discountOpen, setDiscountOpen] = useState(false);

  // Client-side draft cart: while no real order exists yet (orderId null), the
  // order lives here on the device — nothing is created on the server until the
  // first send. Table identity comes from the store (seeded by startDraft at the
  // floor entry points) so it survives the menu → ticket hop between the two
  // separate controller instances.
  const draftItems = useDraftCart((s) => s.items);
  const draftTableId = useDraftCart((s) => s.tableId);
  const draftTableName = useDraftCart((s) => s.tableName);
  const draftLabel = useDraftCart((s) => s.label);
  const draftStaffMeal = useDraftCart((s) => s.staffMeal);
  const draftStayId = useDraftCart((s) => s.stayId);
  const setDraftItems = useDraftCart((s) => s.setItems);
  const setDraftLabel = useDraftCart((s) => s.setLabel);
  const clearDraft = useDraftCart((s) => s.clear);
  const setOpenedId = useDraftCart((s) => s.setOpenedId);

  const draft: Order = useMemo(
    () =>
      recomputeOrderDerived({
        id: '',
        service_table_id: draftTableId ?? params.tableId ?? null,
        service_table_name: draftTableName ?? params.tableName ?? null,
        table_label: draftLabel,
        is_staff_meal: draftStaffMeal,
        stay_id: draftStayId,
        // Mirrors what the server writes on first persist (0081): seated or a
        // staff meal is dine-in, a loose tab is a takeaway.
        order_type:
          (draftTableId ?? params.tableId) || draftStaffMeal || draftStayId ? 'dine_in' : 'takeaway',
        status: 'open',
        opened_by_user_id: '',
        opened_at: new Date().toISOString(),
        notes: '',
        subtotal_cents: 0,
        discount_cents: 0,
        tax_cents: 0,
        service_charge_cents: 0,
        total_cents: 0,
        live_subtotal_cents: 0,
        items: draftItems,
        items_pending: 0,
        items_in_progress: 0,
        items_ready: 0,
        items_served: 0,
        items_total: 0,
        paid_cents: 0,
      }),
    [
      draftItems,
      draftLabel,
      draftTableId,
      draftTableName,
      draftStaffMeal,
      draftStayId,
      params.tableId,
      params.tableName,
    ],
  );
  const order = orderId ? (orderQ.data ?? draft) : draft;
  const items = (order.items ?? []).filter((i) => !i.voided_at);
  const pending = items.filter((i) => i.kitchen_status === 'pending');
  const sent = items.filter((i) => i.kitchen_status === 'in_progress' || i.kitchen_status === 'ready');
  const tableLabel = resolveServeLabel(order);
  const pendingCount = pending.reduce((n, i) => n + i.qty, 0);

  // Live pending qty per menu item — powers the count badges in the menu grid.
  // (Plain compute; React Compiler memoizes it — a manual useMemo here can't be
  // preserved because `pending` is a fresh array each render.)
  const pendingQtyByItem = new Map<string, number>();
  for (const it of pending) pendingQtyByItem.set(it.menu_item_id, (pendingQtyByItem.get(it.menu_item_id) ?? 0) + it.qty);

  // Same totals rolled up per category, so a waiter scrolling the chip strip
  // can see which sections already have something on the tab without going
  // back into each one.
  const pendingQtyByCategory = new Map<string, number>();
  for (const [itemId, qty] of pendingQtyByItem) {
    const catId = (menuItems.data ?? []).find((m) => m.id === itemId)?.category_id;
    if (catId) pendingQtyByCategory.set(catId, (pendingQtyByCategory.get(catId) ?? 0) + qty);
  }

  // Line ids with an unsynced offline op → show a "not synced yet" hint.
  const allOps = useOfflineQueue((s) => s.ops);
  const queuedIds = queuedLineIds(allOps);
  // How many of this tab's own changes are still waiting to reach the server —
  // drives the tab-level note, so the count is honest about what is unsent
  // rather than leaving it to be inferred from per-line hints.
  const queuedOpCount = orderId ? opsForOrder(allOps, orderId).length : 0;

  // Ticket money, mirroring web's tab-totals block: subtotal, any discount,
  // what's left, and an honest note about charges still to be added.
  const discountCents = discountTotal(adjustments.data);
  const chargesHint = checkoutChargesHint(
    settings.data?.vat_mode,
    settings.data?.vat_pct,
    settings.data?.service_charge_pct,
  );

  // Discounting from the ticket, for cafes that keep discounts OUT of settle.
  const canDiscount = can(me.data, 'adjustment:apply');
  const canRemoveDiscount = can(me.data, 'adjustment:delete');
  const combinedSettle = prefs?.combinedSettle ?? false;
  const applyDiscount = useCallback(
    async (amountCents: number, reason: string) => {
      if (!orderId) return;
      await applyAdj.mutateAsync({ orderId, type: 'discount', amount_cents: amountCents, reason });
      toast.success('Discount applied');
    },
    [orderId, applyAdj],
  );
  const removeDiscount = useCallback(
    (adjId: string) => {
      if (!orderId) return;
      removeAdj.mutate(
        { orderId, adjId },
        {
          onSuccess: () => toast.success('Discount removed'),
          onError: (e) => toast.error('Could not remove discount', errorText(e)),
        },
      );
    },
    [orderId, removeAdj],
  );

  const ensureRef = useRef<Promise<string> | null>(null);
  const ensureOrderId = useCallback(async (): Promise<string> => {
    if (orderId) return orderId;
    // An earlier try opened the tab but its lines were refused: use that one.
    const opened = useDraftCart.getState().openedId;
    if (opened) return opened;
    if (ensureRef.current) return ensureRef.current;
    ensureRef.current = openOrder
      .mutateAsync({
        service_table_id: draftTableId ?? params.tableId ?? null,
        // A name given while the tab was still a draft is part of the order
        // from birth — no follow-up rename call to lose.
        table_label: draftStayId ? undefined : draftLabel || undefined,
        stay_id: draftStayId ?? undefined,
        staff_meal: draftStaffMeal || undefined,
      })
      .then((o) => {
        // Not setCreatedId yet: switching to the server's tab before it has the
        // lines would show an empty ticket and strand the cart.
        setOpenedId(o.id);
        return o.id;
      })
      .finally(() => {
        ensureRef.current = null;
      });
    return ensureRef.current;
  }, [orderId, openOrder, setOpenedId, draftTableId, draftLabel, draftStaffMeal, draftStayId, params.tableId]);

  // A staff meal takes no money, so there is nothing to settle — opening the
  // payment sheet would only lead to a refusal from the API. It closes to its
  // own terminal status, which no sales figure counts.
  const closeStaffMeal = useCloseOrder();
  // A LOADED order is authoritative, full stop — the draft flag only speaks for
  // an order that does not exist yet. Written as `?? draftStaffMeal` this read
  // a stale flag off the global draft store for every ordinary tab (`null ?? x`
  // is x when the server's field is absent), so the footer offered
  // "Finish" — close with no payment — on a bill that owed money, and the API
  // refused with the whole total outstanding.
  const isStaffMeal = orderQ.data ? !!orderQ.data.is_staff_meal : draftStaffMeal;
  const finishStaffMeal = useCallback(async () => {
    if (!orderId) return;
    try {
      await closeStaffMeal.mutateAsync(orderId);
      toast.success('Staff meal recorded', 'Stock deducted; not counted as a sale.');
      clearDraft();
      router.replace('/floor');
    } catch (e) {
      // Never leave the waiter pressing a button that cannot work. If this
      // order is not a staff meal after all, drop the flag that said it was so
      // the footer falls back to Settle on the next render.
      clearDraft();
      toast.error('Could not finish', errorText(e));
    }
  }, [orderId, closeStaffMeal, clearDraft, router]);

  // addOns arrives as PRICED rows, not bare ids: the picker already resolved
  // them from the catalog it rendered, so passing the priced rows removes the
  // second lookup entirely. That lookup was a real bug — before the group
  // catalog finished loading it resolved every price to 0, and the draft line's
  // money silently disagreed with what the server would charge.
  const addMenuItem = useCallback(
    async (mi: MenuItem, addOns: OrderItemAddOn[] = []) => {
      // No haptic here: every caller already ticks (the card's PressableScale on
      // tap, the Stepper's own buttons on +/-), and firing twice reads as a stutter.
      //
      // The add-on set is part of a line's identity: two differently-topped
      // sandwiches must NOT collapse into one line, so the key is compared
      // alongside the item and notes.
      const wantKey = addOnKey(addOns);
      const stackWith = (list: OrderItemRow[], enabled: boolean) =>
        enabled
          ? list.find(
              (i) =>
                i.menu_item_id === mi.id &&
                i.kitchen_status === 'pending' &&
                !i.voided_at &&
                !i.notes &&
                addOnKey(i.add_ons) === wantKey &&
                // A line whose insert is still in flight (online) would 404 a
                // PATCH — skip it and let this tap add a fresh line instead.
                !isUnconfirmedItemId(i.id),
            )
          : undefined;

      // The folded price the server will compute, from the same rows the picker
      // showed the waiter.
      const unitCents = mi.price_cents + addOnsUnitCents(addOns);

      // Draft (no real order yet): mutate the on-device cart. Nothing hits the
      // server until the first send, so this works offline too.
      if (!orderId) {
        setDraftItems((items) => {
          const stack = stackWith(items, stackPref);
          if (stack) {
            return items.map((i) =>
              i.id === stack.id ? { ...i, qty: i.qty + 1, line_cents: i.unit_price_cents * (i.qty + 1) } : i,
            );
          }
          const line: OrderItemRow = {
            id: Crypto.randomUUID(),
            order_id: '',
            menu_item_id: mi.id,
            menu_item_name: mi.name,
            qty: 1,
            unit_price_cents: unitCents,
            base_price_cents: mi.price_cents,
            line_cents: unitCents,
            add_ons: addOns,
            modifiers: null,
            notes: '',
            kitchen_status: 'pending',
            created_at: new Date().toISOString(),
          };
          return [...items, line];
        });
        return;
      }

      // Existing order: add straight to the server (queued when offline).
      const stack = stackWith(order.items ?? [], stackItems);
      if (stack) {
        void updateItem.mutateAsync({ orderId, itemId: stack.id, patch: { qty: stack.qty + 1 } }).catch(onRefused(`Could not add ${mi.name}`));
      } else {
        void addItems.mutateAsync({
          orderId,
          items: [
            {
              id: Crypto.randomUUID(),
              menu_item_id: mi.id,
              qty: 1,
              // Each add-on carries its own client-minted id, so an offline
              // replay is exactly-once for the add-ons as well as the line.
              // Only the ids and qty go to the server — it re-prices from the
              // catalog itself and its answer is authoritative.
              ...(addOns.length > 0
                ? { add_ons: toAddOnChoices(addOns, Crypto.randomUUID) }
                : {}),
            },
          ],
          optimistic: {
            menu_item_name: mi.name,
            unit_price_cents: unitCents,
            base_price_cents: mi.price_cents,
          },
          optimisticAddOns: addOns,
        }).catch(onRefused(`Could not add ${mi.name}`));
      }
    },
    [orderId, stackPref, stackItems, order.items, setDraftItems, updateItem, addItems],
  );

  const tapMenuItem = useCallback(
    (mi: MenuItem) => {
      // Asked of the item + its category, NOT the group catalog: those load with
      // the menu, while the catalog is a separate query. Gating on the catalog
      // meant a tap before it landed skipped the picker and sent a line with no
      // add-ons, which the server rejects for an item with a required group.
      if (hasModifierGroups(mi, categories.data?.find((c) => c.id === mi.category_id))) {
        setAddOnFor(mi);
        return;
      }
      void addMenuItem(mi);
    },
    [addMenuItem, categories.data],
  );

  // Remove one of a just-added item straight from the menu grid — symmetric
  // with add: decrement the stackable (note-free) pending line, voiding it at 1.
  // Falls back to the most recent pending line so − always does something when a
  // count is shown. Only pending lines are touchable (sent items can't unsend).
  const removeMenuItem = useCallback(
    (mi: MenuItem) => {
      const lines = (order.items ?? []).filter(
        (i) =>
          i.menu_item_id === mi.id &&
          i.kitchen_status === 'pending' &&
          !i.voided_at &&
          // Editing a line the server hasn't accepted yet would 404.
          !isUnconfirmedItemId(i.id),
      );
      if (lines.length === 0) return;
      const line = lines.find((i) => !i.notes) ?? lines[lines.length - 1];
      // (Stepper's − button already fired the haptic — see addMenuItem.)
      // Draft: a pending line has never been sent, so removing it just drops it
      // from the on-device cart (no void row to keep).
      if (!orderId) {
        setDraftItems((items) =>
          line.qty <= 1
            ? items.filter((i) => i.id !== line.id)
            : items.map((i) => (i.id === line.id ? { ...i, qty: i.qty - 1, line_cents: i.unit_price_cents * (i.qty - 1) } : i)),
        );
        return;
      }
      const refused = onRefused(`Could not remove ${mi.name}`);
      if (line.qty <= 1) void voidItem.mutateAsync({ orderId, itemId: line.id }).catch(refused);
      else void updateItem.mutateAsync({ orderId, itemId: line.id, patch: { qty: line.qty - 1 } }).catch(refused);
    },
    [orderId, order.items, setDraftItems, voidItem, updateItem],
  );

  // Group cook-bound lines by outlet and print each subset to that outlet's
  // printer (station header = outlet name). Each outlet is printed
  // independently so one wedged printer doesn't abort the others.
  const printOutletDockets = useCallback(
    async (lines: OrderItemRow[], reprint: boolean): Promise<boolean> => {
      const groups = groupDocketsByOutlet(
        lines,
        menuItems.data ?? [],
        categories.data ?? [],
        outlets.data ?? [],
      );
      let printedAny = false;
      let anyFailed = false;
      for (const g of groups) {
        if (!g.target || g.items.length === 0) continue;
        try {
          await printKitchenDocket({
            items: g.items,
            tableLabel,
            printer: g.target,
            reprint,
            station: g.outlet?.name?.toUpperCase(),
          });
          printedAny = true;
        } catch {
          anyFailed = true;
        }
      }
      if (anyFailed) {
        toast.error(reprint ? 'Some reprints failed' : 'Sent, but some printing failed');
      }
      return printedAny;
    },
    [menuItems.data, categories.data, outlets.data, tableLabel],
  );

  const doSend = useCallback(async () => {
    // Read the cart from the store, not from this render's snapshot: a note
    // committed by the input blurring as Send is pressed lands in the store
    // before the press handler runs but after this callback closed over
    // `draftItems`, so the render-time copy could ship without it.
    const cart = !orderId ? useDraftCart.getState().items : draftItems;
    // Compute the KOT docket from the current order (the draft cart's lines are
    // all pending, so this works before creation too).
    const docket = selectCookBoundPending(
      orderId ? order : { ...order, items: cart },
      menuItems.data ?? [],
      categories.data ?? [],
      prefs,
    );
    setConfirmSend(false);

    // Draft: this send is what actually OPENS the tab — create the order, push
    // the whole on-device cart, then fire it. Needs a connection (POST /orders
    // has no offline path), so nudge instead of failing offline.
    if (!orderId) {
      if (cart.length === 0) return;
      if (isOffline()) {
        toast.error('Reconnect to send', 'Starting a tab needs a connection');
        return;
      }
      try {
        const id = await ensureOrderId();
        await addItems.mutateAsync({
          orderId: id,
          optimisticLines: cart,
          items: cart.map((i) => ({
            id: i.id,
            menu_item_id: i.menu_item_id,
            qty: i.qty,
            notes: i.notes || undefined,
            modifiers: i.modifiers ?? undefined,
            // The add-ons the waiter picked while the tab was still on-device.
            // Dropping them here charged the base price for a line the ticket
            // had already shown (and priced) with its extras — or made the
            // whole batch 400 for an item with a required group.
            ...((i.add_ons ?? []).length > 0
              ? { add_ons: toAddOnChoices(i.add_ons, Crypto.randomUUID) }
              : {}),
          })),
        });
        // The tab has its lines, so it is the real one from here: if only the
        // send fails, Send stays on this tab and nothing is added twice.
        setCreatedId(id);
        clearDraft();
        const res = await send.mutateAsync(id);
        toastSent(id, res.sent);
        if (shouldPrintKot(prefs) && docket.length > 0) {
          await printOutletDockets(docket, false);
        }
      } catch (e) {
        // The tab was cancelled or settled elsewhere: the next try opens afresh.
        const { status, code } = e as { status?: number; code?: string };
        if (status === 404 || code === 'order_not_open') setOpenedId(null);
        toast.error('Could not send', errorText(e));
      }
      return;
    }

    try {
      const res = await send.mutateAsync(orderId);
      toastSent(orderId, res.sent);
      if (shouldPrintKot(prefs) && docket.length > 0) {
        await printOutletDockets(docket, false);
      }
    } catch (e) {
      toast.error('Could not send', (e as Error).message);
    }
  }, [orderId, order, draftItems, ensureOrderId, addItems, clearDraft, setOpenedId, menuItems.data, categories.data, prefs, send, printOutletDockets]);

  const doReprint = useCallback(async () => {
    if (sent.length === 0) return;
    const printed = await printOutletDockets(sent, true);
    if (printed) toast.success('Reprinted kitchen ticket');
  }, [sent, printOutletDockets]);

  const renameOrder = useCallback(
    (label: string) => {
      // Draft: hold the name on the device — ensureOrderId hands it to POST
      // /orders when the first send opens the tab. (Renaming a draft used to
      // fall through here silently and the name was simply lost.)
      if (orderId) rename.mutate({ orderId, table_label: label });
      else setDraftLabel(label);
      setRenameOpen(false);
    },
    [orderId, rename, setDraftLabel],
  );

  // Move this tab to another table, detach it to take-away (targetId null),
  // or merge it into a table's already-open tab (server decides merge vs
  // plain transfer — see MoveTableSheet for the confirm-before-merge step).
  // No offline queue path exists for this endpoint, so it's blocked outright.
  const doMove = useCallback(
    async (target: MoveTarget) => {
      if (!orderId) return;
      if (isOffline()) {
        toast.error('Reconnect to move this tab', 'Moving tabs needs a connection');
        return;
      }
      try {
        const res = await move.mutateAsync(
          'orderId' in target
            ? { orderId, merge_into_order_id: target.orderId }
            : { orderId, service_table_id: target.tableId },
        );
        toast.success(
          res.merged
            ? 'orderId' in target
              ? `Merged into ${target.label}`
              : 'Tabs merged'
            : 'tableId' in target && target.tableId
              ? 'Tab moved'
              : 'Moved to take-away',
        );
        setMoveOpen(false);
        if (res.merged && res.order_id !== orderId) {
          router.replace({ pathname: '/floor/[orderId]', params: { orderId: res.order_id } });
        }
      } catch (e) {
        toast.error('Could not move tab', (e as Error).message);
      }
    },
    [orderId, move, router],
  );

  const setQty = useCallback(
    (itemId: string, qty: number) => {
      if (!orderId) {
        setDraftItems((items) =>
          qty <= 0
            ? items.filter((i) => i.id !== itemId)
            : items.map((i) => (i.id === itemId ? { ...i, qty, line_cents: i.unit_price_cents * qty } : i)),
        );
        return;
      }
      // The line's insert is still in flight — a PATCH/void would race it.
      if (isUnconfirmedItemId(itemId)) return;
      if (qty <= 0) void voidItem.mutateAsync({ orderId, itemId }).catch(onRefused('Could not remove'));
      else void updateItem.mutateAsync({ orderId, itemId, patch: { qty } }).catch(onRefused('Could not change quantity'));
    },
    [orderId, setDraftItems, voidItem, updateItem],
  );

  // Whether a line's item opts into ½-plate quantities — drives the ticket
  // stepper's step size. Whole plates for anything not explicitly enabled.
  /** The cafe's own note presets for an item, so a line's note editor offers
   *  them instead of asking every waiter to retype "no ice". */
  const presetNotesFor = useCallback(
    (menuItemId: string) => (menuItems.data ?? []).find((m) => m.id === menuItemId)?.preset_notes ?? [],
    [menuItems.data],
  );

  const allowHalfFor = useCallback(
    (menuItemId: string) => (menuItems.data ?? []).find((m) => m.id === menuItemId)?.allow_half ?? false,
    [menuItems.data],
  );

  const setNote = useCallback(
    (itemId: string, notes: string) => {
      if (!orderId) {
        setDraftItems((items) => items.map((i) => (i.id === itemId ? { ...i, notes } : i)));
        return;
      }
      if (isUnconfirmedItemId(itemId)) return;
      void updateItem.mutateAsync({ orderId, itemId, patch: { notes } }).catch(onRefused('Could not save note'));
    },
    [orderId, setDraftItems, updateItem],
  );

  /** Does this line's dish offer add-ons at all? Asked of the item + its
   *  category, the fields that arrive WITH the menu — same gate as the grid's
   *  tap, so the ticket button appears exactly where the picker has something
   *  to show. */
  const hasAddOnsFor = useCallback(
    (menuItemId: string) => {
      const mi = (menuItems.data ?? []).find((m) => m.id === menuItemId);
      if (!mi) return false;
      return hasModifierGroups(mi, categories.data?.find((c) => c.id === mi.category_id));
    },
    [menuItems.data, categories.data],
  );

  /** Open the picker over a line that's already on the ticket, seeded with the
   *  extras it carries. */
  const editLineAddOns = useCallback(
    (line: OrderItemRow) => {
      const mi = (menuItems.data ?? []).find((m) => m.id === line.menu_item_id);
      if (!mi) {
        // The dish was deleted from the menu after this line was rung up. The
        // line stands (its name is snapshotted), but there is nothing to pick from.
        toast.error('This dish is no longer on the menu', 'Its add-ons can’t be changed.');
        return;
      }
      setAddOnLine(line);
      setAddOnFor(mi);
    },
    [menuItems.data],
  );

  /** Whole-set replace, matching the API: whatever the sheet returns IS the
   *  line's add-ons afterwards. The unit price re-folds onto the line's own
   *  base, never onto the already-folded price. */
  const setLineAddOns = useCallback(
    (line: OrderItemRow, addOns: OrderItemAddOn[]) => {
      const base = line.base_price_cents ?? line.unit_price_cents;
      const unit = base + addOnsUnitCents(addOns);
      if (!orderId) {
        setDraftItems((items) =>
          items.map((i) =>
            i.id === line.id
              ? { ...i, add_ons: addOns, unit_price_cents: unit, line_cents: unit * i.qty }
              : i,
          ),
        );
        return;
      }
      if (isUnconfirmedItemId(line.id)) return;
      void updateItem.mutateAsync({
        orderId,
        itemId: line.id,
        patch: { add_ons: toAddOnChoices(addOns, Crypto.randomUUID) },
        optimisticAddOns: addOns,
      }).catch(onRefused('Could not change add-ons'));
    },
    [orderId, setDraftItems, updateItem],
  );

  const voidLine = useCallback(
    (itemId: string, reason?: string) => {
      if (!orderId) {
        // Draft line was never sent — just drop it from the cart.
        setDraftItems((items) => items.filter((i) => i.id !== itemId));
        return;
      }
      if (isUnconfirmedItemId(itemId)) return;
      void voidItem.mutateAsync({ orderId, itemId, reason }).catch(onRefused('Could not remove'));
    },
    [orderId, setDraftItems, voidItem],
  );

  // Discard the whole tab (frees the table). Returns whether it succeeded so the
  // caller can navigate away only on success. Nothing persisted (no orderId) is
  // a no-op success — the caller just leaves.
  const cancelOrder = useCallback(async (): Promise<boolean> => {
    // Draft: usually nothing was persisted — discard the on-device cart and
    // leave. If a refused send already opened the tab, free the table too.
    const target = orderId ?? useDraftCart.getState().openedId;
    if (!target) {
      clearDraft();
      return true;
    }
    try {
      await cancel.mutateAsync(target);
      if (!orderId) clearDraft();
      toast.success('Tab cancelled');
      return true;
    } catch (e) {
      toast.error('Could not cancel tab', (e as Error).message);
      return false;
    }
  }, [orderId, clearDraft, cancel]);

  return {
    // identity + status
    orderId,
    isDraft,
    // Lines that live only on this device: no order exists on the server yet,
    // so leaving without sending drops them. Screens use this to confirm before
    // backing out instead of discarding the tab silently.
    hasUnsavedDraft: !orderId && items.length > 0,
    order,
    tableLabel,
    isLoading: !!orderId && orderQ.isLoading,
    items,
    pending,
    sent,
    pendingCount,
    pendingQtyByItem,
    pendingQtyByCategory,
    queuedIds,
    queuedOpCount,
    // ticket money
    discountCents,
    chargesHint,
    adjustments: adjustments.data ?? [],
    canDiscount,
    canRemoveDiscount,
    combinedSettle,
    defaultDiscountMode: (prefs?.defaultDiscount?.mode ?? 'flat') as 'flat' | 'percent',
    defaultDiscountReason: prefs?.defaultDiscount?.reason ?? 'regular',
    discountOpen,
    setDiscountOpen,
    applyDiscount,
    removeDiscount,
    discountPending: applyAdj.isPending,
    removeDiscountPending: removeAdj.isPending,
    afterDiscountCents: afterDiscount(order.live_subtotal_cents ?? 0, discountCents),
    // capability flags
    canAdd,
    canSend,
    canVoid,
    canSettle,
    canCancel,
    canMove,
    offline,
    // move/merge data
    tables,
    openByTable,
    openWalkIns,
    openByStay,
    // handlers
    addMenuItem,
    // What the menu grid should call on tap: opens the add-on picker for items
    // that have groups, and falls straight through to addMenuItem for the rest,
    // so an ordinary item is still a single tap.
    tapMenuItem,
    removeMenuItem,
    doSend,
    doReprint,
    renameOrder,
    doMove,
    setQty,
    allowHalfFor,
    presetNotesFor,
    setNote,
    hasAddOnsFor,
    editLineAddOns,
    setLineAddOns,
    voidLine,
    cancelOrder,
    // mutation liveness
    sendPending: send.isPending,
    cancelPending: cancel.isPending,
    movePending: move.isPending,
    canReprint: hasOutletPrinter,
    // sheet state
    confirmSend,
    setConfirmSend,
    renameOpen,
    setRenameOpen,
    moveOpen,
    setMoveOpen,
    settleOpen,
    setSettleOpen,
    isStaffMeal,
    finishStaffMeal,
    finishStaffMealPending: closeStaffMeal.isPending,
    cancelOpen,
    setCancelOpen,
    voidTarget,
    setVoidTarget,
    addOnFor,
    setAddOnFor,
    addOnLine,
    setAddOnLine,
    // Everything the AddOnSheet needs to render for the open item.
    modifierGroups: modifierGroups.data ?? [],
    modifierGroupsLoading: modifierGroups.isLoading,
    addOnCategory: categories.data?.find((c) => c.id === addOnFor?.category_id),
  };
}

export type OrderController = ReturnType<typeof useOrderController>;
