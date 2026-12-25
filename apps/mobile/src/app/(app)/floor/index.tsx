/**
 * Floor — the table grid, then takeaway tabs, then staff meals (the same order
 * as web's FloorPage). A pinned top bar carries the cafe wordmark and a
 * live/offline stamp; only the content scrolls beneath it. Occupied tiles carry
 * the amber edge + live total; free tiles stay quiet; dirty tiles sweep.
 *
 * A new takeaway starts from the FAB or the section's "+ New" — the latter
 * sits right where the takeaway list is, so a long table grid above it never
 * means scrolling back up for the button.
 */
import { useCallback, useMemo } from 'react';
import { View, RefreshControl, ScrollView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { haptics } from '@/lib/haptics';
import { Armchair, Plus, UtensilsCrossed } from 'lucide-react-native';
import { bucketOpenOrders, roomLabel, type Order, type ServiceTable, type Stay } from '@cafe-mgmt/api-types';
import { AppText, MonoText } from '@/components/ui/Text';
import { Fab } from '@/components/ui/Fab';
import { Section } from '@/components/ui/Section';
import { Grid } from '@/components/ui/Grid';
import { Stamp } from '@/components/ui/Stamp';
import { PressableScale } from '@/components/ui/PressableScale';
import { Skeleton } from '@/components/ui/Skeleton';
import { ErrorState } from '@/components/ui/ErrorState';
import { EmptyState } from '@/components/ui/EmptyState';
import { TabCard } from '@/components/order/TabCard';
import { TableTile } from '@/components/order/TableTile';
import { useTheme } from '@/theme';
import { useLayout } from '@/lib/layout';
import { useServiceTables, useSweepTable } from '@/api/tables';
import { useOrders } from '@/api/orders';
import { useStays } from '@/api/stays';
import { RoomTile } from '@/components/stays/RoomTile';
import { useMe } from '@/api/auth';
import { useTenantStore } from '@/stores/tenant';
import { useConnectivity } from '@/stores/connectivity';
import { clearDraft, startDraft, startStaffMealDraft, startStayDraft } from '@/stores/draftCart';
import { can } from '@/auth/permissions';
import { errorText } from '@/lib/errorText';

export default function Floor() {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const layout = useLayout();
  const me = useMe();
  const tables = useServiceTables();
  const orders = useOrders('open');
  const stays = useStays();
  const sweep = useSweepTable();
  const cafeName = useTenantStore((s) => s.active?.name);
  const offline = useConnectivity((s) => s.mode === 'offline');

  const canCreate = can(me.data, 'order:create');
  // Marking a dirty table clean is a table edit (web: FloorPage `canSweep`).
  const canSweep = can(me.data, 'table:update');
  const canStaffMeal = canCreate;

  // Shared with web: a table always wins; a staff meal gets its own section
  // rather than sitting with the takeaways looking like a paying guest; and the
  // takeaways come named-A→Z, then unnamed oldest-first.
  const { byTable, walkins: takeaways, staffMeals, byStay } = useMemo(
    () => bucketOpenOrders(orders.data ?? []),
    [orders.data],
  );
  // A room's tab whose room this person can't see (role, or Stays switched off)
  // still has to be somewhere, or an open bill disappears.
  const walkIns = useMemo(() => {
    const seen = new Set((stays.data ?? []).map((s) => s.id));
    return [...takeaways, ...[...byStay.values()].filter((o) => !seen.has(o.stay_id!))];
  }, [takeaways, byStay, stays.data]);

  // One handler for the FAB and the section's "+ New".
  // (PressableScale already fires the selection haptic for the FAB.)
  const startWalkIn = useCallback(() => {
    // Fresh walk-in draft (no table) — created on the server only on send.
    startDraft(null, null);
    router.push({ pathname: '/floor/[orderId]/menu', params: { orderId: 'new' } });
  }, [router]);

  // Staff meals are one shared, running tab — what the team ate, never who ate
  // it (0085). Rejoin it if it is open; otherwise start a draft. It never
  // counts as a sale, so it starts here rather than being rung up on a table
  // and discounted to zero afterwards.
  const onStaffMeal = useCallback(() => {
    const running = staffMeals[0];
    if (running) {
      // An abandoned draft must not follow us into a real tab — see clearDraft.
      clearDraft();
      router.push({ pathname: '/floor/[orderId]', params: { orderId: running.id } });
      return;
    }
    startStaffMealDraft();
    router.push({ pathname: '/floor/[orderId]/menu', params: { orderId: 'new' } });
  }, [router, staffMeals]);

  const tablesData = tables.data ?? [];
  // Compact 2-col tile grid on phones (matches the mockup's tile-grid), more
  // columns on tablets.
  const cols = layout.columns(170, 2, 6);
  const titleKey = layout.isTablet ? '4xl' : '3xl';
  const refreshing = tables.isRefetching || orders.isRefetching;
  const refresh = () => {
    void tables.refetch();
    void orders.refetch();
    if (stays.data) void stays.refetch();
  };

  // These three are handed to every tile/card, so they must keep a stable
  // identity: the floor invalidates orders on each websocket message, and a
  // fresh arrow per tile would re-render the whole grid every time.
  const openTable = useCallback(
    (t: ServiceTable) => {
      haptics.selection();
      const existing = byTable.get(t.id);
      if (existing) {
        // An abandoned draft must not follow us into a real tab — see clearDraft.
        clearDraft();
        router.push({ pathname: '/floor/[orderId]', params: { orderId: existing.id } });
      } else if (canCreate) {
        // Begin a fresh on-device draft for this table — no order is created on
        // the server until it's first sent to the kitchen, so the table stays free.
        startDraft(t.id, t.name);
        router.push({ pathname: '/floor/[orderId]/menu', params: { orderId: 'new', tableId: t.id, tableName: t.name } });
      }
    },
    [byTable, canCreate, router],
  );

  // Same as a table: join the room's running tab, or start a draft for it.
  const openRoom = useCallback(
    (s: Stay) => {
      haptics.selection();
      const existing = byStay.get(s.id);
      if (existing) {
        clearDraft();
        router.push({ pathname: '/floor/[orderId]', params: { orderId: existing.id } });
      } else if (canCreate) {
        startStayDraft(s.id, roomLabel(s));
        router.push({ pathname: '/floor/[orderId]/menu', params: { orderId: 'new' } });
      }
    },
    [byStay, canCreate, router],
  );

  const sweepTable = useCallback(
    (t: ServiceTable) => {
      haptics.notifySuccess();
      sweep.mutate(t.id);
    },
    [sweep],
  );

  const openOrder = useCallback(
    (o: Order) => {
      clearDraft();
      return router.push({ pathname: '/floor/[orderId]', params: { orderId: o.id } });
    },
    [router],
  );

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg }}>
      {/* Pinned header */}
      <View
        style={{
          paddingTop: insets.top + theme.spacing[2],
          paddingHorizontal: theme.spacing[5],
          paddingBottom: theme.spacing[3],
          backgroundColor: theme.colors.bg,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
          gap: theme.spacing[3],
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: theme.spacing[2],
          }}
        >
          <View style={{ gap: theme.spacing[1], flex: 1, minWidth: 0 }}>
            {cafeName ? (
              // Uppercase mono at 1.6 tracking is ~7.6dp/char, so a long café name
              // wrapped and grew the pinned header.
              <MonoText
                size="2xs"
                numberOfLines={1}
                style={{ letterSpacing: 1.6, textTransform: 'uppercase', color: theme.colors.stamp.brand.fg }}
              >
                {cafeName}
              </MonoText>
            ) : null}
            <AppText
              style={{
                fontFamily: theme.fonts.bodySemi,
                fontSize: theme.typeStyles[titleKey].size,
                lineHeight: theme.typeStyles[titleKey].lineHeight,
              }}
            >
              Floor
            </AppText>
          </View>
          <View style={{ paddingTop: theme.spacing[1], alignItems: 'flex-end', gap: theme.spacing[2] }}>
            <Stamp label={offline ? 'Offline' : 'Live'} tone={offline ? 'warn' : 'success'} size="sm" dot />
            {canStaffMeal ? (
              <PressableScale
                accessibilityLabel="new-staff-meal"
                onPress={onStaffMeal}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: theme.spacing[1],
                  paddingVertical: theme.spacing[1],
                  paddingHorizontal: theme.spacing[2],
                  borderRadius: theme.radii.sm,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                }}
              >
                <UtensilsCrossed size={13} color={theme.colors.textMuted} strokeWidth={2} />
                <MonoText size="2xs" style={{ color: theme.colors.textMuted }}>
                  STAFF MEAL
                </MonoText>
              </PressableScale>
            ) : null}
          </View>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: theme.spacing[5],
          paddingTop: theme.spacing[4],
          // The takeaway cards are now the LAST thing on the page and span the
          // full width, so the FAB (56dp, inset spacing[5]) would sit on the
          // last card's amount. Leave room to scroll it clear.
          paddingBottom: insets.bottom + theme.spacing[8] + (canCreate ? 56 + theme.spacing[5] : 0),
        }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={theme.colors.primary} />
        }
      >
        <Section title="Tables" count={tablesData.length || undefined}>
          {tables.isLoading ? (
            <Grid columns={cols}>
              {Array.from({ length: cols * 2 }, (_, i) => (
                <Skeleton.Card key={i} lines={1} />
              ))}
            </Grid>
          ) : tables.isError ? (
            <ErrorState detail={errorText(tables.error)} onRetry={refresh} />
          ) : tablesData.length === 0 ? (
            <EmptyState
              icon={<Armchair size={28} color={theme.colors.textMuted} />}
              title="No tables yet"
              hint="Add tables from the web dashboard to seat guests here."
            />
          ) : (
            <Grid columns={cols} testID="tables-grid">
              {tablesData.map((t) => (
                <TableTile
                  key={t.id}
                  table={t}
                  order={byTable.get(t.id)}
                  onPress={openTable}
                  onSweep={sweepTable}
                  canCreate={canCreate}
                  canSweep={canSweep}
                />
              ))}
            </Grid>
          )}
        </Section>

        {walkIns.length > 0 || canCreate ? (
          // Plain rows with explicit margins. Reanimated `layout`/`entering`
          // animations don't compose with sibling spacing — they repositioned
          // rows and left the last one bleeding into the next header — so the
          // per-row animation wrappers were dropped here.
          //
          // Shown even when empty for someone who can open one, so "+ New" has
          // a home; a viewer without order:create sees it only when there is
          // something in it.
          <Section
            title="Takeaway & walk-ins"
            count={walkIns.length || undefined}
            action={canCreate ? { label: '+ New', onPress: startWalkIn } : undefined}
            style={{ marginTop: theme.spacing[6] }}
          >
            {walkIns.length > 0 ? (
              <View>
                {walkIns.map((o) => (
                  <View key={o.id} style={{ marginBottom: theme.spacing[3] }}>
                    <TabCard order={o} onPress={openOrder} />
                  </View>
                ))}
              </View>
            ) : (
              <AppText variant="faint" style={{ fontSize: theme.text.sm }} testID="takeaway-empty">
                No takeaway open.
              </AppText>
            )}
          </Section>
        ) : null}

        {(stays.data ?? []).length > 0 ? (
          <Section title="Rooms" count={stays.data!.length} style={{ marginTop: theme.spacing[6] }}>
            <Grid columns={cols} testID="rooms-grid">
              {stays.data!.map((s) => (
                <RoomTile key={s.id} stay={s} order={byStay.get(s.id)} onPress={openRoom} canCreate={canCreate} />
              ))}
            </Grid>
          </Section>
        ) : null}

        {staffMeals.length > 0 ? (
          <Section title="Staff meals · not sales" style={{ marginTop: theme.spacing[6] }}>
            <View>
              {staffMeals.map((o) => (
                <View key={o.id} style={{ marginBottom: theme.spacing[3] }}>
                  <TabCard order={o} onPress={openOrder} />
                </View>
              ))}
            </View>
          </Section>
        ) : null}
      </ScrollView>

      {canCreate ? (
        <Fab
          accessibilityLabel="new-walkin"
          icon={<Plus size={26} color={theme.colors.onBrand} strokeWidth={2.4} />}
          onPress={startWalkIn}
        />
      ) : null}
    </View>
  );
}
