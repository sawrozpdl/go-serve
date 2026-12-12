/**
 * Tabs — stakeholder running ledgers ("Owner A", "Staff meals", a regular
 * running on credit). Charging an order to a tab happens in the settle flow;
 * this screen is where you view the ledger, record a settlement, and
 * archive/delete. Mirrors web's HouseTabsPage. Distinct from a walk-in order's
 * table_label (see TicketPanel's rename) — this is a person/account, not a
 * single tab of items.
 */
import { memo, useEffect, useState } from 'react';
import { View, Pressable, ScrollView } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { Redirect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Plus, Bookmark } from 'lucide-react-native';
import type { HouseTab } from '@cafe-mgmt/api-types';
import { AppText } from '@/components/ui/Text';
import { StackHeader } from '@/components/ui/StackHeader';
import { Card } from '@/components/ui/Card';
import { Stat } from '@/components/ui/Stat';
import { Stamp } from '@/components/ui/Stamp';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState } from '@/components/ui/ErrorState';
import { Skeleton } from '@/components/ui/Skeleton';
import { useTheme } from '@/theme';
import { formatNPR } from '@/lib/format';
import { useMe } from '@/api/auth';
import { can } from '@/auth/permissions';
import { useHouseTabs } from '@/api/houseTabs';
import { NewHouseTabSheet } from '@/components/houseTabs/NewHouseTabSheet';
import { HouseTabDetailSheet } from '@/components/houseTabs/HouseTabDetailSheet';
import { errorText } from '@/lib/errorText';
import { SegmentedField } from '@/components/ui/Field';
import { CombinedCredit } from '@/components/houseTabs/CombinedCredit';
import { useOverview } from '@/api/business';
import { useTenantStore } from '@/stores/tenant';
import { useCreditOpen } from '@/stores/creditOpen';

export default function HouseTabs() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const me = useMe();
  const tabs = useHouseTabs();

  const [newOpen, setNewOpen] = useState(false);
  // The open account belongs to a branch. Kept per branch so a branch switch
  // (which remounts this stack) never asks the new branch for the old one's
  // account; a request to open another branch's account waits in
  // stores/creditOpen until that branch is active.
  const activeSlug = useTenantStore((s) => s.active?.slug);
  const pending = useCreditOpen((s) => s.pending);
  const clearPending = useCreditOpen((s) => s.clear);
  const [localOpen, setLocalOpen] = useState<{ id: string; slug?: string } | null>(null);
  const openId = localOpen && localOpen.slug === activeSlug ? localOpen.id : null;
  const setOpenId = (id: string | null) => {
    setLocalOpen(id ? { id, slug: activeSlug } : null);
    if (pending) clearPending();
  };
  // A pending open for this branch is applied only once this branch's /me has
  // loaded and the stack has settled — the switch remounts the stack, and a
  // sheet presented mid-remount was dismissed along with it.
  const meReady = me.isSuccess && !me.isFetching;
  useEffect(() => {
    if (!pending || pending.slug !== activeSlug || !meReady) return;
    const t = setTimeout(() => {
      setLocalOpen({ id: pending.id, slug: pending.slug });
      clearPending();
    }, 300);
    return () => clearTimeout(t);
  }, [pending, activeSlug, meReady, clearPending]);
  // Multi-branch: look at this branch's accounts or every branch's, by customer.
  const { branches } = useOverview();
  const multi = branches.length > 1;
  const [scope, setScope] = useState<'here' | 'all'>('here');

  const canCreate = can(me.data, 'house_tab:create');
  if (me.data && !can(me.data, 'house_tab:read')) return <Redirect href="/more" />;

  const list = tabs.data ?? [];
  const activeTabs = list.filter((t) => t.is_active);
  const archivedTabs = list.filter((t) => !t.is_active);
  const outstanding = list.reduce((sum, t) => sum + Math.max(0, t.balance_cents), 0);

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg }}>
      <StackHeader
        title="Credit"
        right={
          canCreate ? (
            <Pressable onPress={() => setNewOpen(true)} hitSlop={10} accessibilityLabel="add-house-tab">
              <Plus size={24} color={theme.colors.primary} />
            </Pressable>
          ) : undefined
        }
      />
      {multi ? (
        <View style={{ paddingHorizontal: theme.spacing[5], paddingTop: theme.spacing[3] }}>
          <SegmentedField
            value={scope}
            options={[
              { value: 'here', label: 'This branch' },
              { value: 'all', label: 'All branches' },
            ]}
            onChange={setScope}
          />
        </View>
      ) : null}
      {scope === 'all' && multi ? (
        <ScrollView
          contentContainerStyle={{
            paddingTop: theme.spacing[4],
            paddingHorizontal: theme.spacing[5],
            paddingBottom: insets.bottom + theme.spacing[10],
          }}
        >
          <CombinedCredit onOpenHere={setOpenId} />
        </ScrollView>
      ) : (
      <FlashList
        data={tabs.isPending || tabs.isError ? [] : list}
        keyExtractor={(t) => t.id}
        contentContainerStyle={{
          paddingTop: theme.spacing[3],
          paddingHorizontal: theme.spacing[5],
          paddingBottom: insets.bottom + theme.spacing[10],
        }}
        ListHeaderComponent={
          <View style={{ flexDirection: 'row', gap: theme.spacing[3], marginBottom: theme.spacing[5] }}>
            {/* "Owed", not "Outstanding" — 11 tracked-out mono caps don't fit a
                third-width tile. */}
            <Stat label="Owed" value={formatNPR(outstanding)} loading={tabs.isPending} style={{ flex: 1 }} />
            <Stat label="Active" value={String(activeTabs.length)} loading={tabs.isPending} style={{ flex: 1 }} />
            <Stat label="Archived" value={String(archivedTabs.length)} loading={tabs.isPending} style={{ flex: 1 }} />
          </View>
        }
        ListEmptyComponent={
          tabs.isPending ? (
            <View style={{ gap: theme.spacing[3] }}>
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} height={72} radius={theme.radii.lg} />
              ))}
            </View>
          ) : tabs.isError ? (
            <ErrorState detail={errorText(tabs.error)} onRetry={() => void tabs.refetch()} />
          ) : (
            <EmptyState
              icon={<Bookmark size={28} color={theme.colors.textMuted} />}
              title="No credit accounts yet"
              hint="Add an account for each customer or stakeholder you want to track separately — an owner, a regular running on credit, or a staff-meals bucket."
            />
          )
        }
        renderItem={({ item: t }) => <HouseTabRow tab={t} onOpen={setOpenId} />}
      />
      )}

      <NewHouseTabSheet
        open={newOpen}
        onClose={() => setNewOpen(false)}
        onPickExisting={(t) => {
          // Swap sheets rather than stack them: the form is abandoned in favour
          // of the account it would have duplicated.
          setNewOpen(false);
          setOpenId(t.id);
        }}
      />
      <HouseTabDetailSheet id={openId} onClose={() => setOpenId(null)} />
    </View>
  );
}

/** One credit account. Memoized so scrolling renders only new rows. */
const HouseTabRow = memo(function HouseTabRow({
  tab: t,
  onOpen,
}: {
  tab: HouseTab;
  onOpen: (id: string) => void;
}) {
  const theme = useTheme();
  return (
    <Card onPress={() => onOpen(t.id)} style={{ gap: theme.spacing[2], marginBottom: theme.spacing[3] }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: theme.spacing[2] }}>
        <AppText style={{ fontFamily: theme.fonts.bodyMedium, flex: 1 }} numberOfLines={1}>
          {t.name}
        </AppText>
        <Stamp label={t.is_active ? 'Active' : 'Archived'} tone={t.is_active ? 'success' : 'neutral'} size="sm" />
      </View>
      {t.contact_phone ? (
        <AppText variant="muted" style={{ fontSize: theme.text.sm }} numberOfLines={1}>
          {t.contact_phone}
        </AppText>
      ) : null}
      {t.notes ? (
        <AppText variant="faint" style={{ fontSize: theme.text.sm }} numberOfLines={1}>
          {t.notes}
        </AppText>
      ) : null}
      {/* The left string carries TWO amounts, so at lakh scale it overran the card
          and rode the balance — the number that matters — off the right edge. */}
      <View
        style={{
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'baseline',
          gap: theme.spacing[2],
        }}
      >
        <AppText
          variant="faint"
          style={{ fontSize: theme.text.xs, flex: 1, minWidth: 0 }}
          numberOfLines={1}
        >
          Charged {formatNPR(t.charged_cents)} · Settled {formatNPR(t.settled_cents)}
        </AppText>
        <AppText
          numberOfLines={1}
          style={{
            fontFamily: theme.fonts.bodySemi,
            color: t.balance_cents > 0 ? theme.colors.stamp.brand.fg : theme.colors.textFaint,
            flexShrink: 0,
          }}
        >
          {formatNPR(t.balance_cents)}
        </AppText>
      </View>
    </Card>
  );
});
