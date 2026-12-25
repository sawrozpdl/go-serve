import { useState, type ReactNode } from 'react';
import { Armchair, Coffee, ArrowRight, GitMerge, ShoppingBag } from 'lucide-react';

import { Modal } from '@/components/Modal';
import { ErrorState } from '@/components/ErrorState';
import { IconGlyph } from '@/components/IconPicker';
import { LoadingState } from '@/components/LoadingState';
import { formatNPR } from '@/components/Money';
import { useConfirm } from '@/components/ConfirmDialog';
import { useServiceTables, useOrders, useMoveOrder, resolveServeLabel, type Order } from '@/lib/api';
import { bucketOpenOrders } from '@/lib/floor';
import { timeAgo } from '@/lib/dates';
import { toast } from '@/lib/toast';

type Target = { tableId: string | null } | { orderId: string };

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

// Reassign an open tab: to another table, detached to take-away, or merged into
// another open tab — a seated one (pick its table) or a takeaway (pick the
// order itself; a takeaway has no table to name). A merge folds this tab's
// items into the other and closes this one. Used from the TabPage Move action.
export function MoveTableModal({
  open,
  orderId,
  currentTableId,
  onClose,
  onMoved,
}: {
  open: boolean;
  orderId: string;
  currentTableId: string | null;
  onClose: () => void;
  // resultId is the surviving order id (the destination tab on a merge);
  // merged distinguishes a merge from a plain transfer/detach.
  onMoved: (resultId: string, merged: boolean) => void;
}) {
  const tables = useServiceTables();
  const openOrders = useOrders('open');
  const move = useMoveOrder();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);

  const { byTable: openByTable, walkins, byStay } = bucketOpenOrders(openOrders.data ?? []);
  const self = (openOrders.data ?? []).find((o) => o.id === orderId);
  const selfName = self ? resolveServeLabel(self) : 'this tab';
  // The server refuses to merge a tab that already took money (moving payments
  // is a settlement, not a move). Say so on the row instead of after the tap.
  const hasPayments = (self?.paid_cents ?? 0) > 0;
  // A guest who ate downstairs: their table's bill can join their room's tab.
  const otherTakeaways = [...walkins.filter((o) => o.id !== orderId), ...byStay.values()];

  const doMove = async (target: Target, mergeInto: Order | null) => {
    if (mergeInto) {
      const dstName = resolveServeLabel(mergeInto);
      const n = self?.items_total ?? 0;
      const ok = await confirm({
        title: `Merge ${selfName} into ${dstName}?`,
        message:
          n > 0
            ? `${selfName}’s ${plural(n, 'item')} move onto ${dstName}’s tab and ${selfName} closes. This can’t be undone.`
            : `${selfName} closes and ${dstName} carries on. This can’t be undone.`,
        confirmLabel: 'Merge tabs',
        cancelLabel: 'Back',
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      const res = await move.mutateAsync(
        'orderId' in target
          ? { orderId, merge_into_order_id: target.orderId }
          : { orderId, service_table_id: target.tableId },
      );
      toast.success(
        res.merged
          ? mergeInto
            ? `Merged into ${resolveServeLabel(mergeInto)}`
            : 'Tabs merged'
          : 'tableId' in target && target.tableId
            ? 'Tab moved'
            : 'Moved to take-away',
      );
      onMoved(res.order_id, res.merged);
    } catch (e: unknown) {
      toast.error('Could not move tab', (e as { message?: string }).message);
    } finally {
      setBusy(false);
    }
  };

  const others = (tables.data ?? []).filter((t) => t.id !== currentTableId);
  const isTakeaway = !currentTableId;

  const subtitle = isTakeaway
    ? `merge ${selfName} with another takeaway, or seat it at a table`
    : `move ${selfName} to another table, or merge it`;

  const takeawayGroup = otherTakeaways.length > 0 && (
    <MoveGroup label={
      byStay.size > 0
        ? 'Merge into a takeaway or room'
        : isTakeaway
          ? 'Merge with another takeaway'
          : 'Merge into a takeaway'
    }>
      {otherTakeaways.map((o) => (
        <button
          key={o.id}
          type="button"
          className={`move-option merge${hasPayments ? ' blocked' : ''}`}
          disabled={busy || hasPayments}
          onClick={() => doMove({ orderId: o.id }, o)}
        >
          <span className="move-icon" aria-hidden>
            <ShoppingBag size={16} strokeWidth={1.5} />
          </span>
          <span className="move-main">
            <strong>{resolveServeLabel(o)}</strong>
            <span className="move-sub">
              {hasPayments
                ? 'settle recorded payments first'
                : `${plural(o.items_total, 'item')} · ${formatNPR(o.live_subtotal_cents)} · ${timeAgo(o.opened_at)}`}
            </span>
          </span>
          <GitMerge size={14} strokeWidth={1.5} />
        </button>
      ))}
    </MoveGroup>
  );

  const tableRows = others.map((t) => {
    const oo = openByTable.get(t.id);
    const isMerge = !!oo && oo.id !== orderId;
    return (
      <button
        key={t.id}
        type="button"
        className={`move-option${isMerge ? ' merge' : ''}${isMerge && hasPayments ? ' blocked' : ''}`}
        disabled={busy || (isMerge && hasPayments)}
        onClick={() => doMove({ tableId: t.id }, isMerge ? oo! : null)}
      >
        <span className="move-icon" aria-hidden>
          <IconGlyph name={t.icon} size={16} fallback={<Armchair size={16} strokeWidth={1.5} />} />
        </span>
        <span className="move-main">
          <strong>{t.name}</strong>
          <span className="move-sub">
            {isMerge
              ? hasPayments
                ? 'settle recorded payments first'
                : `merge — open tab ${formatNPR(oo!.live_subtotal_cents)}`
              : t.status === 'free'
                ? 'free'
                : t.status}
          </span>
        </span>
        {isMerge ? <GitMerge size={14} strokeWidth={1.5} /> : <ArrowRight size={14} strokeWidth={1.5} />}
      </button>
    );
  });

  return (
    <Modal open={open} title="Move / merge tab" subtitle={subtitle} onClose={onClose}>
      <div className="move-list">
        {(tables.isPending || openOrders.isPending) && <LoadingState compact />}
        {tables.isError && !tables.data && <ErrorState compact onRetry={() => tables.refetch()} />}

        {/* A takeaway's likeliest move is joining another takeaway ("these two
            are one party"), so that group leads; a seated tab's is another
            table, so its groups keep their original order. */}
        {isTakeaway && takeawayGroup}

        {!isTakeaway && (
          <button
            type="button"
            className="move-option"
            disabled={busy}
            onClick={() => doMove({ tableId: null }, null)}
          >
            <span className="move-icon" aria-hidden>
              <Coffee size={16} strokeWidth={1.5} />
            </span>
            <span className="move-main">
              <strong>Take-away</strong>
              <span className="move-sub">detach from the table</span>
            </span>
            <ArrowRight size={14} strokeWidth={1.5} />
          </button>
        )}

        {others.length > 0 &&
          (isTakeaway || otherTakeaways.length > 0 ? (
            <MoveGroup label={isTakeaway ? 'Seat at a table' : 'Tables'}>{tableRows}</MoveGroup>
          ) : (
            tableRows
          ))}

        {!isTakeaway && takeawayGroup}

        {tables.data && others.length === 0 && otherTakeaways.length === 0 && isTakeaway && (
          <div className="empty-state">No tables or other takeaways to move this tab to.</div>
        )}
      </div>
    </Modal>
  );
}

function MoveGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="move-group" role="group" aria-label={label}>
      <div className="move-group-head">{label}</div>
      {children}
    </div>
  );
}
