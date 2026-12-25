/**
 * TicketPanel — the order as a paper docket: monospaced head, dotted-leader
 * ticket lines, a perforation, then the mono total; a pinned action bar below.
 * Presentational — all state/handlers come from the controller. Sending is
 * direct (tap Send N); hold Send to open the recap sheet.
 */
import { useRef, useState, type ReactNode } from 'react';
import { View, ScrollView, Pressable, TextInput } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, Pencil, Printer, Trash2, StickyNote, Plus, PlusCircle, Send, Receipt, ArrowLeftRight, CloudOff, Percent } from 'lucide-react-native';
import {
  formatQty,
  isCategoryPromotion,
  promotionLabel,
  type OrderItemRow,
} from '@cafe-mgmt/api-types';
import { AppText, MonoText } from '@/components/ui/Text';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Stamp } from '@/components/ui/Stamp';
import { Chip } from '@/components/ui/Chip';
import { Stepper } from '@/components/ui/Stepper';
import { DottedLeader } from '@/components/ui/DottedLeader';
import { Perforation } from '@/components/ui/Perforation';
import { EmptyState } from '@/components/ui/EmptyState';
import { useTheme, type Theme } from '@/theme';
import { stampPunch } from '@/theme/motion';
import { formatNPR, timeAgo } from '@/lib/format';
import type { StampTone } from '@cafe-mgmt/design-tokens';
import type { OrderController } from './useOrderController';

const SENT_STAMP: Record<string, { label: string; tone: StampTone } | undefined> = {
  in_progress: { label: 'Sent', tone: 'brand' },
  ready: { label: 'Ready', tone: 'success' },
  served: { label: 'Served', tone: 'neutral' },
};

export function TicketPanel({
  ctrl,
  onBack,
  onAddItems,
  onCancel,
  onMove,
  style,
}: {
  ctrl: OrderController;
  onBack?: () => void;
  /** Open the add-items menu (phone → pushes the menu screen). Omitted on the
   * tablet split-view, where the menu is always visible beside the ticket. */
  onAddItems?: () => void;
  /** Discard the tab (confirm sheet). Shown only when nothing's been sent. */
  onCancel?: () => void;
  /** Open the move/merge sheet. Shown for both walk-in and table-seated tabs. */
  onMove?: () => void;
  style?: object;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { order, items, pending, sent, tableLabel } = ctrl;
  // A room's tab is named after its guest and stays with the room.
  const isRoom = !!order.stay_id;
  const isWalkIn = !order.service_table_id && !isRoom;

  return (
    <View style={[{ flex: 1, backgroundColor: theme.colors.bg }, style]}>
      <ScrollView
        // Without this the ScrollView eats the FIRST tap outside a focused
        // input to dismiss the keyboard, so a preset-note chip never receives
        // it — the note editor just closed and nothing was applied.
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingTop: insets.top + theme.spacing[3],
          paddingHorizontal: theme.spacing[5],
          paddingBottom: theme.spacing[8],
          gap: theme.spacing[4],
        }}
      >
        {/* Header */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing[2] }}>
          {onBack ? (
            <Pressable onPress={onBack} hitSlop={10} accessibilityLabel="back">
              <ChevronLeft size={26} color={theme.colors.stamp.brand.fg} />
            </Pressable>
          ) : null}
          <Pressable
            style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: theme.spacing[2] }}
            onPress={() => isWalkIn && ctrl.setRenameOpen(true)}
            accessibilityLabel="tab-title"
          >
            {/* A walk-in can be renamed to anything — the app's own placeholder
                ("e.g. Ram, table by the window") already overflows this row and
                wrapped the header to two lines. */}
            <MonoText size="2xl" weight="bold" numberOfLines={1} style={{ flexShrink: 1 }}>
              {tableLabel}
            </MonoText>
            {isWalkIn ? <Pencil size={15} color={theme.colors.textFaint} /> : null}
          </Pressable>
          {/* Move/merge — needs a persisted order (not a draft) and, unlike
              rename, is offered for both walk-in and table-seated tabs. Dimmed
              (not hidden) while offline, since there's no offline queue path.
              Never on a staff meal: it may not hold a table (0076) nor merge
              with a paying tab (the API refuses), so there is nothing to offer. */}
          {ctrl.canMove && onMove && ctrl.orderId && !ctrl.isStaffMeal && !isRoom ? (
            <Pressable
              onPress={onMove}
              disabled={ctrl.offline}
              hitSlop={10}
              accessibilityLabel="move-tab"
              style={{ opacity: ctrl.offline ? 0.4 : 1 }}
            >
              <ArrowLeftRight size={20} color={theme.colors.textMuted} />
            </Pressable>
          ) : null}
          {/* Discard the tab — only while every item is still pending (nothing
              sent OR served); the server rejects a cancel once anything's fired.
              `sent` excludes served, so gate on all-pending instead. */}
          {ctrl.canCancel && items.length === pending.length && onCancel ? (
            <Pressable onPress={onCancel} hitSlop={10} accessibilityLabel="cancel-tab">
              <Trash2 size={22} color={theme.colors.dangerFg} />
            </Pressable>
          ) : null}
        </View>

        {ctrl.isLoading ? (
          <Card level={2} padded style={{ gap: theme.spacing[2] }}>
            <MonoText size="2xs" muted>
              LOADING…
            </MonoText>
          </Card>
        ) : items.length === 0 ? (
          <EmptyState
            icon={<StickyNote size={28} color={theme.colors.textMuted} />}
            title="This tab is empty"
            hint="Tap Add items to start the order."
          />
        ) : (
          <Card level={2} padded style={{ overflow: 'hidden', gap: theme.spacing[3] }}>
            {/* docket head */}
            <View
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: theme.spacing[2],
              }}
            >
              <MonoText
                size="2xs"
                muted
                numberOfLines={1}
                style={{ letterSpacing: 1.4, flex: 1, minWidth: 0 }}
              >
                DOCKET · {tableLabel.toUpperCase()}
              </MonoText>
              <MonoText size="2xs" muted style={{ flexShrink: 0 }}>
                {timeAgo(order.opened_at)}
              </MonoText>
            </View>
            <View style={{ height: 1, backgroundColor: theme.colors.border }} />

            {/* lines */}
            <View style={{ gap: theme.spacing[3] }}>
              {items.map((it) => (
                <DocketLine
                  key={it.id}
                  item={it}
                  allowHalf={ctrl.allowHalfFor(it.menu_item_id)}
                  editable={it.kitchen_status === 'pending' && (!!ctrl.orderId || ctrl.isDraft)}
                  canVoid={ctrl.canVoid}
                  syncing={ctrl.queuedIds.has(it.id)}
                  presets={ctrl.presetNotesFor(it.menu_item_id)}
                  hasAddOns={ctrl.hasAddOnsFor(it.menu_item_id)}
                  onQty={(qty) => ctrl.setQty(it.id, qty)}
                  onNotes={(notes) => ctrl.setNote(it.id, notes)}
                  onAddOns={() => ctrl.editLineAddOns(it)}
                  onVoid={() => ctrl.voidLine(it.id)}
                  onRequestVoid={() => ctrl.setVoidTarget({ id: it.id, name: it.menu_item_name })}
                />
              ))}
            </View>

            <Perforation />

            {/* total */}
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'baseline',
                justifyContent: 'space-between',
                gap: theme.spacing[2],
              }}
            >
              <MonoText size="2xs" muted style={{ letterSpacing: 1.6, flexShrink: 0 }}>
                {ctrl.discountCents > 0 ? 'SUBTOTAL' : 'TOTAL'}
              </MonoText>
              {/* 34px mono fits ~13 characters; a catering bill with paisa is 15
                  and the Card clips, so the total was cut off rather than wrapped. */}
              <MonoText
                size={ctrl.discountCents > 0 ? 'xl' : 'display'}
                weight="bold"
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.6}
                style={{ flexShrink: 1 }}
              >
                {formatNPR(order.live_subtotal_cents)}
              </MonoText>
            </View>

            {/* A discount taken at the till belongs on the ticket the cashier
                reads the price off — it used to leave no trace here at all. */}
            {ctrl.discountCents > 0 ? (
              <>
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'baseline',
                    justifyContent: 'space-between',
                    gap: theme.spacing[2],
                  }}
                >
                  <MonoText size="2xs" muted style={{ letterSpacing: 1.6, flexShrink: 0 }}>
                    DISCOUNT
                  </MonoText>
                  <MonoText size="xl" weight="bold" style={{ color: theme.colors.stamp.brand.fg }}>
                    −{formatNPR(ctrl.discountCents)}
                  </MonoText>
                </View>
                {/* Name the category promotions underneath. Nobody at the till
                    asked for them, so an unexplained discount just reads as a
                    wrong total. */}
                {(ctrl.adjustments ?? []).filter(isCategoryPromotion).map((a) => (
                  <View
                    key={a.id}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'baseline',
                      justifyContent: 'space-between',
                      gap: theme.spacing[2],
                    }}
                  >
                    <MonoText size="2xs" muted numberOfLines={1} style={{ flexShrink: 1, minWidth: 0 }}>
                      {promotionLabel(a)}
                    </MonoText>
                    <MonoText size="2xs" muted style={{ flexShrink: 0 }}>
                      −{formatNPR(a.amount_cents)}
                    </MonoText>
                  </View>
                ))}
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'baseline',
                    justifyContent: 'space-between',
                    gap: theme.spacing[2],
                  }}
                >
                  <MonoText size="2xs" muted style={{ letterSpacing: 1.6, flexShrink: 0 }}>
                    TOTAL
                  </MonoText>
                  <MonoText
                    size="display"
                    weight="bold"
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.6}
                    style={{ flexShrink: 1 }}
                  >
                    {formatNPR(ctrl.afterDiscountCents)}
                  </MonoText>
                </View>
              </>
            ) : null}

            {/* What is still to be added at checkout — only ever the charges
                this cafe actually levies. */}
            {ctrl.chargesHint ? (
              <MonoText size="2xs" muted style={{ textAlign: 'right' }}>
                {ctrl.chargesHint}
              </MonoText>
            ) : null}
          </Card>
        )}
      </ScrollView>

      {/* Action bar */}
      <View
        style={{
          paddingHorizontal: theme.spacing[5],
          paddingTop: theme.spacing[3],
          paddingBottom: insets.bottom + theme.spacing[3],
          borderTopWidth: 1,
          borderTopColor: theme.colors.border,
          backgroundColor: theme.colors.surface,
          gap: theme.spacing[2],
        }}
      >
        {ctrl.canSend && pending.length > 0 ? (
          <AppText variant="faint" style={{ fontSize: theme.text.xs, textAlign: 'center' }}>
            {pending.length} new item{pending.length === 1 ? '' : 's'} ready to fire · hold Send to review
          </AppText>
        ) : null}
        {/* Tab-level sync state. Per-line "not synced" hints alone left the
            cashier to add up what was outstanding; say it once, plainly. */}
        {ctrl.queuedOpCount > 0 || ctrl.offline ? (
          <View
            accessibilityRole="text"
            style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing[1] + 2, justifyContent: 'center' }}
          >
            <CloudOff size={12} color={theme.colors.textFaint} />
            <AppText variant="faint" style={{ fontSize: theme.text.xs }}>
              {ctrl.queuedOpCount > 0
                ? `${ctrl.queuedOpCount} change${ctrl.queuedOpCount === 1 ? '' : 's'} waiting to sync`
                : ctrl.isDraft
                  ? 'Offline — reconnect to start a new tab'
                  : 'Offline — changes will queue'}
            </AppText>
          </View>
        ) : null}
        {/* One row: Add · Send · Settle (+ reprint). Send is the amber primary
            while items are pending; once everything's sent, Settle takes over as
            the primary and Send drops off. Cancel lives in the header. */}
        <View style={{ flexDirection: 'row', gap: theme.spacing[3], alignItems: 'center' }}>
          {ctrl.canAdd && onAddItems ? (
            items.length === 0 ? (
              <View style={{ flex: 1 }}>
                <Button title="Add items" variant="secondary" onPress={onAddItems} />
              </View>
            ) : (
              <SquareIconButton onPress={onAddItems} label="Add items" theme={theme}>
                <Plus size={22} color={theme.colors.text} />
              </SquareIconButton>
            )
          ) : null}
          {ctrl.canSend && pending.length > 0 ? (
            <View style={{ flex: 1 }}>
              <Button
                title={`Send ${pending.length}`}
                icon={<Send size={18} color={theme.colors.onBrand} />}
                onPress={ctrl.doSend}
                onLongPress={() => ctrl.setConfirmSend(true)}
                loading={ctrl.sendPending}
              />
            </View>
          ) : null}
          {ctrl.canSettle && items.length > 0 && ctrl.orderId ? (
            <View style={{ flex: 1 }}>
              {/* A staff meal is free: no payment sheet, just close it out. */}
              <Button
                title={ctrl.isStaffMeal ? 'Finish' : 'Settle'}
                variant={pending.length > 0 ? 'secondary' : 'primary'}
                loading={ctrl.isStaffMeal ? ctrl.finishStaffMealPending : undefined}
                icon={
                  <Receipt size={18} color={pending.length > 0 ? theme.colors.text : theme.colors.onBrand} />
                }
                onPress={() => (ctrl.isStaffMeal ? void ctrl.finishStaffMeal() : ctrl.setSettleOpen(true))}
              />
            </View>
          ) : null}
          {/* Discount lives on the ticket when the cafe keeps it out of settle
              (`combinedSettle` off) — otherwise the settle sheet owns it and a
              second entry point would be two places to do one thing. */}
          {ctrl.canDiscount && !ctrl.combinedSettle && items.length > 0 && ctrl.orderId ? (
            <SquareIconButton onPress={() => ctrl.setDiscountOpen(true)} label="Discount" theme={theme}>
              <Percent size={20} color={theme.colors.textMuted} />
            </SquareIconButton>
          ) : null}
          {ctrl.canReprint && sent.length > 0 ? (
            <SquareIconButton onPress={ctrl.doReprint} label="reprint" theme={theme}>
              <Printer size={20} color={theme.colors.textMuted} />
            </SquareIconButton>
          ) : null}
        </View>
      </View>
    </View>
  );
}

function DocketLine({
  item,
  allowHalf,
  editable,
  canVoid,
  syncing,
  presets,
  hasAddOns,
  onQty,
  onNotes,
  onAddOns,
  onVoid,
  onRequestVoid,
}: {
  item: OrderItemRow;
  allowHalf: boolean;
  editable: boolean;
  canVoid: boolean;
  syncing: boolean;
  /** This item's `preset_notes` — the kitchen instructions the cafe defined. */
  presets: string[];
  /** Whether this dish offers add-ons at all — no button if there's nothing to pick. */
  hasAddOns: boolean;
  onQty: (qty: number) => void;
  onNotes: (notes: string) => void;
  onAddOns: () => void;
  onVoid: () => void;
  onRequestVoid: () => void;
}) {
  const theme = useTheme();
  const [editingNote, setEditingNote] = useState(false);
  const [note, setNote] = useState(item.notes ?? '');
  const stamp = SENT_STAMP[item.kitchen_status];
  // Commit on blur AND on the keyboard's enter. Blur-only meant a note typed,
  // then dismissed with the back gesture, sat there uncommitted with nothing
  // obvious to tap to save it.
  // A preset chip commits on touch-DOWN; the input's blur then fires with a
  // stale `note` closure and would write the old value straight back over it.
  // The flag lets that one blur pass through untouched.
  const presetJustApplied = useRef(false);
  const commitNote = () => {
    setEditingNote(false);
    if (presetJustApplied.current) {
      presetJustApplied.current = false;
      return;
    }
    if (note !== (item.notes ?? '')) onNotes(note);
  };
  // ½-plate items nudge by 0.5; everything else by whole plates.
  const step = allowHalf ? 0.5 : 1;

  return (
    <View style={{ gap: theme.spacing[1] }}>
      {/* ticket-line idiom: [qty×] name ····· price */}
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: theme.spacing[2] }}>
        {!editable ? (
          <MonoText weight="bold" style={{ color: theme.colors.stamp.brand.fg }}>
            {formatQty(item.qty)}×
          </MonoText>
        ) : null}
        {/* One line, or the dotted leader ends up stranded beside the last of a
            wrapped name ("Chicken Chowmein (Half)" is already over budget). */}
        <AppText
          style={{ fontFamily: theme.fonts.bodyMedium, flexShrink: 1, minWidth: 0 }}
          numberOfLines={1}
        >
          {item.menu_item_name}
        </AppText>
        <DottedLeader />
        <MonoText numberOfLines={1} style={{ flexShrink: 0 }}>
          {formatNPR(item.line_cents)}
        </MonoText>
      </View>

      {/* Add-ons, indented under the dish they belong to — never their own
          ticket line. The indent matches the two-space "  + extra" the ESC/POS
          docket prints, so the screen and the paper read the same way. */}
      {(item.add_ons ?? []).length > 0 ? (
        <View
          style={{
            marginLeft: theme.spacing[3],
            paddingLeft: theme.spacing[2],
            borderLeftWidth: 1,
            borderLeftColor: theme.colors.border,
            gap: 1,
          }}
        >
          {(item.add_ons ?? []).map((a) => (
            <View
              key={a.id}
              style={{ flexDirection: 'row', alignItems: 'baseline', gap: theme.spacing[2] }}
            >
              <AppText variant="muted" numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, fontSize: theme.text.xs }}>
                + {a.qty > 1 ? `${formatQty(a.qty)}× ` : ''}
                {a.name}
              </AppText>
              <DottedLeader />
              {a.price_cents > 0 ? (
                <MonoText size="2xs" muted numberOfLines={1} style={{ flexShrink: 0 }}>
                  {formatNPR(a.price_cents * a.qty)}
                </MonoText>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}

      {/* note — amber italic, under the name */}
      {editingNote ? (
        <View style={{ gap: theme.spacing[2] }}>
          <TextInput
            value={note}
            onChangeText={setNote}
            placeholder="Add a note (e.g. no sugar)"
            placeholderTextColor={theme.colors.textFaint}
            autoFocus
            returnKeyType="done"
            onSubmitEditing={commitNote}
            onBlur={commitNote}
            style={{
              color: theme.colors.text,
              backgroundColor: theme.colors.surfaces[1],
              borderRadius: theme.radii.sm,
              paddingHorizontal: theme.spacing[3],
              paddingVertical: theme.spacing[2],
              fontFamily: theme.fonts.body,
            }}
          />
          {/* The kitchen instructions this cafe actually uses. Typing "no ice"
              by hand on every line is how notes end up inconsistent — and the
              phone had no way to reach the presets web has offered for ages. */}
          {presets.length > 0 ? (
            <View style={{ flexDirection: 'row', gap: theme.spacing[2], flexWrap: 'wrap' }}>
              {presets.map((p) => (
                <Chip
                  key={p}
                  label={p}
                  selected={note === p}
                  onPress={() => {
                    presetJustApplied.current = true;
                    setNote(p);
                    onNotes(p);
                    setEditingNote(false);
                  }}
                />
              ))}
            </View>
          ) : null}
        </View>
      ) : item.notes ? (
        <Pressable
          onPress={() => editable && setEditingNote(true)}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: theme.spacing[3] }}
        >
          <AppText
            style={{ color: theme.colors.stamp.brand.fg, fontStyle: 'italic', fontSize: theme.text.sm, flexShrink: 1 }}
          >
            {item.notes}
          </AppText>
        </Pressable>
      ) : null}

      {/* controls (pending) or status stamp (sent) */}
      {editable ? (
        // Wraps, and must: a line that offers add-ons carries FOUR controls
        // (stepper, Note, Add-on, Remove) and a fixed row silently clipped the
        // last one off the right edge on a phone. Wrapping costs a line only
        // when it actually doesn't fit.
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            flexWrap: 'wrap',
            columnGap: theme.spacing[3],
            rowGap: theme.spacing[2],
            marginTop: theme.spacing[1],
          }}
        >
          <Stepper value={item.qty} min={0} format={formatQty} onIncrement={() => onQty(item.qty + step)} onDecrement={() => onQty(item.qty - step)} label={item.menu_item_name} />
          <IconAction icon="note" label="Note" onPress={() => setEditingNote(true)} color={theme.colors.stamp.brand.fg} theme={theme} />
          {/* Beside Note, because they are the same gesture to a waiter: the
              customer changed their mind about this line. Only while pending —
              the API refuses edits once the kitchen has it. */}
          {hasAddOns ? (
            <IconAction
              icon="addon"
              label={(item.add_ons ?? []).length > 0 ? 'Add-ons' : 'Add-on'}
              onPress={onAddOns}
              color={theme.colors.stamp.brand.fg}
              theme={theme}
            />
          ) : null}
          {canVoid ? (
            <IconAction icon="remove" label="Remove" onPress={onVoid} color={theme.colors.dangerFg} theme={theme} />
          ) : null}
          {/* A pending line can be queued too (added or edited offline). This
              branch used to say nothing, so only SENT lines admitted to being
              unsynced and an offline add looked like it had landed. */}
          {syncing ? (
            <MonoText size="2xs" muted>
              not synced
            </MonoText>
          ) : null}
        </View>
      ) : stamp ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing[3] }}>
          <Animated.View entering={stampPunch}>
            <Stamp size="sm" tone={stamp.tone} label={stamp.label} />
          </Animated.View>
          {syncing ? (
            <MonoText size="2xs" muted>
              not synced
            </MonoText>
          ) : null}
          {/* sent items can still be voided (change of mind) — needs a reason */}
          {canVoid ? (
            <IconAction icon="remove" label="Void" onPress={onRequestVoid} color={theme.colors.dangerFg} theme={theme} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** Compact bordered square for icon-only actions in the action bar (Add, reprint). */
function SquareIconButton({
  onPress,
  label,
  theme,
  children,
}: {
  onPress: () => void;
  label: string;
  theme: Theme;
  children: ReactNode;
}) {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      accessibilityLabel={label}
      style={{
        width: theme.touch.comfortable + 4,
        height: theme.touch.comfortable + 4,
        borderRadius: theme.radii.md,
        borderWidth: 1,
        borderColor: theme.colors.border,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {children}
    </Pressable>
  );
}

function IconAction({
  icon,
  label,
  onPress,
  color,
  theme,
}: {
  icon: 'note' | 'remove' | 'addon';
  label: string;
  onPress: () => void;
  color: string;
  theme: Theme;
}) {
  return (
    <Pressable onPress={onPress} hitSlop={6} accessibilityLabel={label} style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
      {icon === 'note' ? (
        <Pencil size={14} color={color} />
      ) : icon === 'addon' ? (
        <PlusCircle size={14} color={color} />
      ) : (
        <Trash2 size={14} color={color} />
      )}
      <AppText style={{ color, fontSize: theme.text.sm }}>{label}</AppText>
    </Pressable>
  );
}
