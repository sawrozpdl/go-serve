/**
 * Offline mutation queue (M5). While the device is offline, order mutations
 * (add line / change qty / void pending line / send to kitchen) are captured
 * here instead of failing, then replayed strictly FIFO **per order** on
 * reconnect (see ./replay). Independent tabs replay concurrently.
 *
 * Persisted to MMKV (entries are tiny) so it survives an app restart. Mirrors
 * web's `lib/offline-queue.ts` — a plain persisted array, NOT SQLite: the ops
 * are small and every operation is idempotent server-side (client line ids +
 * ON CONFLICT for add; void/send are naturally replay-safe), so a double
 * replay is harmless and we don't need transactional storage or a
 * fetch-before-retry reconciliation step.
 *
 * Money movement (payments / close / discounts) is deliberately NOT queueable —
 * settlement needs server truth; those actions are disabled offline instead.
 *
 * An op the server REJECTS on replay (tab settled elsewhere, item gone) becomes
 * 'needs_review' — surfaced in the Sync Review tray, never silently dropped.
 */
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import * as Crypto from 'expo-crypto';
import { mmkvStorage } from '../lib/zustandStorage';
import { isOffline } from '../stores/connectivity';
import type { AddOnChoice } from '@cafe-mgmt/api-types';

export type QueuedOpKind = 'add_items' | 'update_item' | 'void_item' | 'send_kitchen';

export type QueuedAddPayload = {
  items: {
    id: string;
    menu_item_id: string;
    qty: number;
    notes?: string;
    modifiers?: unknown;
    /** Add-on choices, each with its own client-minted id so a replay is
     *  exactly-once for the extras as well as the line. */
    add_ons?: AddOnChoice[];
  }[];
};
export type QueuedUpdatePayload = {
  itemId: string;
  /** `add_ons` is whole-set: omitted leaves them alone, `[]` clears them. */
  patch: { qty?: number; notes?: string; modifiers?: unknown; add_ons?: AddOnChoice[] };
};
export type QueuedVoidPayload = { itemId: string; reason: string };

export type QueuedOpStatus = 'queued' | 'replaying' | 'needs_review';
export type QueuedFailure = { status: number; code?: string; message: string };

export type QueuedOp = {
  id: string;
  tenantSlug: string;
  orderId: string;
  kind: QueuedOpKind;
  payload: QueuedAddPayload | QueuedUpdatePayload | QueuedVoidPayload | Record<string, never>;
  /** Human description for the review tray, e.g. "2× Cappuccino". */
  label: string;
  createdAt: number;
  status: QueuedOpStatus;
  failure?: QueuedFailure;
};

// ── Pure reducers (unit-tested; the store just wraps these) ─────────────────

export function addOp(ops: QueuedOp[], op: QueuedOp): QueuedOp[] {
  return [...ops, op];
}

export function removeOpFrom(ops: QueuedOp[], id: string): QueuedOp[] {
  return ops.filter((o) => o.id !== id);
}

export function setStatusIn(
  ops: QueuedOp[],
  id: string,
  status: QueuedOpStatus,
  failure?: QueuedFailure,
): QueuedOp[] {
  return ops.map((o) => (o.id === id ? { ...o, status, failure } : o));
}

/** Ops still waiting to sync for one order (excludes needs_review). */
export function opsForOrder(ops: QueuedOp[], orderId: string): QueuedOp[] {
  return ops.filter((o) => o.orderId === orderId && o.status !== 'needs_review');
}

/** Failed replays awaiting a human decision (the review tray). */
export function needsReviewOps(ops: QueuedOp[]): QueuedOp[] {
  return ops.filter((o) => o.status === 'needs_review');
}

/** Ops eligible to replay now (anything not parked for review). */
export function replayableOps(ops: QueuedOp[]): QueuedOp[] {
  return ops.filter((o) => o.status !== 'needs_review');
}

/** Line ids with a queued (unsynced) op touching them — drives the per-line
 * "pending sync" glyph in the tab view. */
export function queuedLineIds(ops: QueuedOp[]): Set<string> {
  const ids = new Set<string>();
  for (const op of ops) {
    if (op.kind === 'add_items') {
      for (const it of (op.payload as QueuedAddPayload).items) ids.add(it.id);
    } else if (op.kind === 'update_item' || op.kind === 'void_item') {
      ids.add((op.payload as QueuedUpdatePayload | QueuedVoidPayload).itemId);
    }
  }
  return ids;
}

/** Group ops by order, preserving enqueue order within each group. */
export function groupByOrder(ops: QueuedOp[]): Map<string, QueuedOp[]> {
  const byOrder = new Map<string, QueuedOp[]>();
  for (const op of ops) {
    const chain = byOrder.get(op.orderId) ?? [];
    chain.push(op);
    byOrder.set(op.orderId, chain);
  }
  return byOrder;
}

// ── Store + non-React accessors ─────────────────────────────────────────────

type QueueState = { ops: QueuedOp[] };

export const useOfflineQueue = create<QueueState>()(
  persist(() => ({ ops: [] as QueuedOp[] }), {
    name: 'goserve-offline-queue',
    storage: createJSONStorage(() => mmkvStorage),
  }),
);

export function enqueueOp(
  op: Pick<QueuedOp, 'tenantSlug' | 'orderId' | 'kind' | 'payload' | 'label'>,
): QueuedOp {
  const full: QueuedOp = {
    ...op,
    id: Crypto.randomUUID(),
    createdAt: Date.now(),
    status: 'queued',
  };
  useOfflineQueue.setState((s) => ({ ops: addOp(s.ops, full) }));
  return full;
}

export function removeOp(id: string): void {
  useOfflineQueue.setState((s) => ({ ops: removeOpFrom(s.ops, id) }));
}

export function setOpStatus(id: string, status: QueuedOpStatus, failure?: QueuedFailure): void {
  useOfflineQueue.setState((s) => ({ ops: setStatusIn(s.ops, id, status, failure) }));
}

export function getQueuedOps(): QueuedOp[] {
  return useOfflineQueue.getState().ops;
}

/**
 * What a rejected op means, in words, and whether retrying it can possibly
 * help.
 *
 * The tray used to print the server's raw message and status — "conflict
 * (409)" — which tells a waiter nothing about what to do next. Worse, it
 * offered Retry on every row, including the ones that can only ever fail
 * again: an item voided by someone else does not come back because you tapped
 * Retry, and the tab that was settled on the till is still settled.
 *
 * `retryable` is deliberately conservative. A 5xx or a network blip is worth
 * another go; a 4xx means the server has already decided, and the honest
 * action is to discard and redo the work on the live tab.
 */
export type FailureExplanation = {
  /** One sentence naming what happened, in the operator's terms. */
  what: string;
  /** What to do about it. */
  next: string;
  retryable: boolean;
};

export function explainFailure(failure: QueuedFailure | undefined): FailureExplanation {
  if (!failure) {
    return {
      what: 'This change was rejected when it synced.',
      next: 'Retry it, or discard it and redo the change on the live tab.',
      retryable: true,
    };
  }
  const { status, code } = failure;

  if (status === 404) {
    return {
      what: 'The tab or the line is gone — someone removed it while you were offline.',
      next: 'Discard this and re-add it on the live tab if it is still wanted.',
      retryable: false,
    };
  }
  if (status === 409) {
    return {
      what:
        code === 'order_closed'
          ? 'The tab was settled on another device before this reached the server.'
          : 'Someone else changed this line first.',
      next: 'Discard this. If the change still matters, make it on the live tab.',
      retryable: false,
    };
  }
  if (status === 403) {
    return {
      what: 'Your role does not allow this change.',
      next: 'Discard it, and ask someone with permission to make it.',
      retryable: false,
    };
  }
  if (status === 422 || status === 400) {
    return {
      what: failure.message || 'The server would not accept this change.',
      next: 'Discard it and redo it on the live tab.',
      retryable: false,
    };
  }
  if (status === 0) {
    return {
      what: 'The phone could not reach the server.',
      next: 'It will go again on its own. Retry to try now.',
      retryable: true,
    };
  }
  if (status >= 500) {
    return {
      what: 'The server had a problem handling this.',
      next: 'Retry — this usually works on a second attempt.',
      retryable: true,
    };
  }
  return {
    what: failure.message || 'This change was rejected when it synced.',
    next: 'Retry it, or discard it and redo the change on the live tab.',
    retryable: true,
  };
}

/** True while changes are still on their way to the server — for one order, or
 *  for any when no id is given. */
export function hasUnsentOps(orderId?: string): boolean {
  return replayableOps(getQueuedOps()).some((o) => orderId === undefined || o.orderId === orderId);
}

/** Send an order change now, or queue it when it can't be sent.
 *
 *  Queues when the device is offline; when the request never got through (wifi
 *  up but the internet down looks fine until something fails); and when earlier
 *  changes to the same tab are still queued, because overtaking them would edit
 *  a line the server hasn't heard of yet. Every queueable change is safe to send
 *  twice, so a request that arrived but whose answer was lost is harmless.
 *
 *  `queued` returns the result to show meanwhile; `kick` starts a replay. */
export async function sendOrQueue<T>(
  op: Pick<QueuedOp, 'tenantSlug' | 'orderId' | 'kind' | 'payload' | 'label'>,
  send: () => Promise<T>,
  queued: () => T,
  kick: () => void,
): Promise<T> {
  const queue = () => {
    enqueueOp(op);
    return queued();
  };
  if (isOffline()) return queue();
  if (hasUnsentOps(op.orderId)) {
    const result = queue();
    kick();
    return result;
  }
  try {
    return await send();
  } catch (e) {
    if ((e as { status?: number }).status === 0) return queue();
    throw e;
  }
}
