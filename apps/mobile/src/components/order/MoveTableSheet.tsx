/**
 * MoveTableSheet — reassign this tab to another table, detach it to take-away,
 * or merge it into another open tab: a seated one (pick its table) or a
 * takeaway (pick the order itself — a takeaway has no table to name). Mirrors
 * web's MoveTableModal: merge targets are visually distinct and need a native
 * confirm (Alert.alert, mobile's analogue of web's useConfirm) before the items
 * fold into the destination and this tab closes.
 */
import type { ReactNode } from 'react';
import { Alert, View } from 'react-native';
import { Coffee, GitMerge, ArrowRight, ShoppingBag } from 'lucide-react-native';
import { resolveServeLabel, type Order } from '@cafe-mgmt/api-types';
import { AppSheet } from '@/components/ui/AppSheet';
import { AppText, MonoText } from '@/components/ui/Text';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { AppIcon } from '@/components/ui/Icon';
import { useTheme } from '@/theme';
import { formatNPR } from '@/lib/format';
import type { MoveTarget, OrderController } from './useOrderController';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function MoveTableSheet({ ctrl }: { ctrl: OrderController }) {
  const theme = useTheme();
  const self = ctrl.order;
  const selfName = resolveServeLabel(self);
  const isTakeaway = !self.service_table_id;
  const others = (ctrl.tables.data ?? []).filter((t) => t.id !== self.service_table_id);
  // A guest who ate downstairs: their table's bill can join their room's tab.
  const otherTakeaways = [
    ...ctrl.openWalkIns.filter((o) => o.id !== ctrl.orderId),
    ...ctrl.openByStay.values(),
  ];
  // The server refuses to merge a tab that already took money (moving payments
  // is a settlement, not a move). Say so on the row instead of after the tap.
  const hasPayments = (self.paid_cents ?? 0) > 0;

  function confirmMerge(target: MoveTarget, into: Order) {
    const dstName = resolveServeLabel(into);
    const n = self.items_total ?? 0;
    Alert.alert(
      `Merge ${selfName} into ${dstName}?`,
      n > 0
        ? `${selfName}'s ${plural(n, 'item')} move onto ${dstName}'s tab and ${selfName} closes. This can't be undone.`
        : `${selfName} closes and ${dstName} carries on. This can't be undone.`,
      [
        { text: 'Back', style: 'cancel' },
        { text: 'Merge tabs', style: 'destructive', onPress: () => ctrl.doMove(target) },
      ],
    );
  }

  const takeawayGroup =
    otherTakeaways.length > 0 ? (
      <Group 
        label={
          ctrl.openByStay.size > 0
            ? 'Merge into a takeaway or room'
            : isTakeaway
              ? 'Merge with another takeaway'
              : 'Merge into a takeaway'
        }
      >
        {otherTakeaways.map((o) => {
          const label = resolveServeLabel(o);
          return (
            <Card
              key={o.id}
              onPress={() => confirmMerge({ orderId: o.id, label }, o)}
              disabled={ctrl.movePending || hasPayments}
              accessibilityLabel={`merge-into-${o.id}`}
            >
              <Row
                icon={<ShoppingBag size={16} color={theme.colors.stamp.brand.fg} />}
                title={label}
                subtitle={
                  hasPayments
                    ? 'settle recorded payments first'
                    : `${plural(o.items_total, 'item')} · ${formatNPR(o.live_subtotal_cents)}`
                }
                trailing={<GitMerge size={14} color={theme.colors.stamp.brand.fg} />}
              />
            </Card>
          );
        })}
      </Group>
    ) : null;

  const tableRows = others.map((t) => {
    const oo = ctrl.openByTable.get(t.id);
    const isMerge = !!oo && oo.id !== ctrl.orderId;
    return (
      <Card
        key={t.id}
        onPress={() => (isMerge ? confirmMerge({ tableId: t.id }, oo!) : ctrl.doMove({ tableId: t.id }))}
        disabled={ctrl.movePending || (isMerge && hasPayments)}
      >
        <Row
          icon={
            isMerge ? (
              <GitMerge size={16} color={theme.colors.stamp.brand.fg} />
            ) : (
              <AppIcon name={t.icon || 'Armchair'} size={16} color={theme.colors.textMuted} />
            )
          }
          title={t.name}
          subtitle={
            isMerge
              ? hasPayments
                ? 'settle recorded payments first'
                : `merge — open tab ${formatNPR(oo!.live_subtotal_cents)}`
              : t.status === 'free'
                ? 'free'
                : t.status
          }
          trailing={
            isMerge ? (
              <GitMerge size={14} color={theme.colors.stamp.brand.fg} />
            ) : (
              <ArrowRight size={14} color={theme.colors.textFaint} />
            )
          }
        />
      </Card>
    );
  });

  return (
    <AppSheet open={ctrl.moveOpen} onClose={() => ctrl.setMoveOpen(false)} title="Move / merge tab" full>
      <AppSheet.ScrollView
        contentContainerStyle={{
          paddingHorizontal: theme.spacing[5],
          paddingBottom: theme.spacing[6],
          gap: theme.spacing[2],
        }}
      >
        {/* A takeaway's likeliest move is joining another takeaway ("these two
            are one party"), so that group leads; a seated tab's is another
            table, so its rows keep their original order. */}
        {isTakeaway ? takeawayGroup : null}

        {!isTakeaway ? (
          <Card onPress={() => ctrl.doMove({ tableId: null })} disabled={ctrl.movePending}>
            <Row
              icon={<Coffee size={16} color={theme.colors.textMuted} />}
              title="Take-away"
              subtitle="detach from the table"
              trailing={<ArrowRight size={14} color={theme.colors.textFaint} />}
            />
          </Card>
        ) : null}

        {ctrl.tables.isPending ? (
          <AppText variant="muted" style={{ paddingVertical: theme.spacing[4] }}>
            Loading tables…
          </AppText>
        ) : null}

        {others.length > 0 ? (
          isTakeaway || otherTakeaways.length > 0 ? (
            <Group label={isTakeaway ? 'Seat at a table' : 'Tables'}>{tableRows}</Group>
          ) : (
            tableRows
          )
        ) : null}

        {!isTakeaway ? takeawayGroup : null}

        {!ctrl.tables.isPending && isTakeaway && others.length === 0 && otherTakeaways.length === 0 ? (
          <EmptyState title="No tables or other takeaways to move this tab to." />
        ) : null}
      </AppSheet.ScrollView>
    </AppSheet>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={{ gap: theme.spacing[2], marginTop: theme.spacing[2] }} accessibilityLabel={label}>
      <MonoText
        size="2xs"
        muted
        accessibilityRole="header"
        style={{ letterSpacing: 1.6, textTransform: 'uppercase' }}
      >
        {label}
      </MonoText>
      {children}
    </View>
  );
}

function Row({
  icon,
  title,
  subtitle,
  trailing,
}: {
  icon: ReactNode;
  title: string;
  subtitle: string;
  trailing: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing[3] }}>
      {icon}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <MonoText weight="bold" numberOfLines={1}>
          {title}
        </MonoText>
        <AppText
          variant="faint"
          numberOfLines={1}
          style={{ fontSize: theme.text.sm, textTransform: 'capitalize' }}
        >
          {subtitle}
        </AppText>
      </View>
      {trailing}
    </View>
  );
}
