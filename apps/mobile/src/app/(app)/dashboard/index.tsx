/**
 * Reports dashboard (M8). KPI tiles, a payment-mix bar, and a daily-sales bar
 * chart (hand-drawn with react-native-svg — no chart lib). Advanced analytics
 * (hourly / heatmap / mix / velocity / profitability) are a tracked follow-up.
 */
import { useState } from 'react';
import { View, ScrollView, RefreshControl, Pressable } from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { ChevronRight } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Line, Rect } from 'react-native-svg';
import type { CreditCollectedRow, DashboardRange } from '@cafe-mgmt/api-types';
import { AppText, MonoText, Heading } from '@/components/ui/Text';
import { SegmentedField } from '@/components/ui/Field';
import { Stat } from '@/components/ui/Stat';
import { AppSheet } from '@/components/ui/AppSheet';
import { DottedLeader } from '@/components/ui/DottedLeader';
import { ErrorState } from '@/components/ui/ErrorState';
import { useTheme } from '@/theme';
import { useLayout } from '@/lib/layout';
import { useMe } from '@/api/auth';
import { can } from '@/auth/permissions';
import { useMovers, useReportsDashboard } from '@/api/reports';
import { paymentMixPercents, barGeometry, chartPeriodLabel } from '@/finance/calc';
import { formatNPR } from '@/lib/format';
import { errorText } from '@/lib/errorText';
import { BranchSwitcher, useOverview } from '@/components/BranchSwitcher';
import { useBusinessDashboard } from '@/api/business';
import { branchColor, branchLabel, sharePercents } from '@/lib/branches';
import { useBranchScope } from '@/stores/branchScope';
import { useTenantStore } from '@/stores/tenant';

const RANGES: { value: DashboardRange; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
];

export default function Dashboard() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const me = useMe();
  const router = useRouter();
  const [range, setRange] = useState<DashboardRange>('today');
  const [creditDrill, setCreditDrill] = useState(false);
  const overview = useOverview();
  const report = useReportsDashboard(range);

  // Defence in depth: the tab is hidden without report:read, but a deep link
  // can still land here.
  if (me.data && !can(me.data, 'report:read')) return <Redirect href="/floor" />;

  const d = report.data;
  const k = d?.kpis;
  const loading = report.isLoading || !k;

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg }}>
      {/* Sticky bar: title + range filter. A tab root, so no back arrow —
          matches Floor / Kitchen / History. */}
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
        <Heading>Dashboard</Heading>
        <BranchSwitcher />
        <SegmentedField value={range} options={RANGES} onChange={setRange} />
      </View>
      <ScrollView
        contentContainerStyle={{
          paddingTop: theme.spacing[4],
          paddingHorizontal: theme.spacing[5],
          paddingBottom: insets.bottom + theme.spacing[10],
          gap: theme.spacing[5],
        }}
        refreshControl={<RefreshControl refreshing={report.isRefetching} onRefresh={() => void report.refetch()} tintColor={theme.colors.primary} />}
      >
        {overview.active ? (
          <AllBranches range={range} />
        ) : report.isError && !d ? (
          <ErrorState detail={errorText(report.error)} onRetry={() => void report.refetch()} />
        ) : (
          <>
            <View style={{ gap: theme.spacing[3] }}>
              <Stat
                label="Sales"
                value={k ? formatNPR(k.sales_cents) : ''}
                size="lg"
                loading={loading}
                hint={
                  k && k.tab_cents > 0
                    ? `Includes ${formatNPR(k.tab_cents)} on credit (owed, not cash in hand)`
                    : undefined
                }
              />
              <View style={{ flexDirection: 'row', gap: theme.spacing[3] }}>
                <Stat label="Orders" value={k ? String(k.order_count) : ''} loading={loading} style={{ flex: 1 }}
                  hint="Serves closed (settled) in this period." />
                <Stat label="Avg ticket" value={k ? formatNPR(k.avg_ticket_cents) : ''} loading={loading} style={{ flex: 1 }}
                  hint="Billed sales ÷ serves." />
              </View>
              <View style={{ flexDirection: 'row', gap: theme.spacing[3] }}>
                <Stat label="Expenses" value={k ? formatNPR(k.expenses_cents) : ''} loading={loading} style={{ flex: 1 }}
                  hint="Every expense recorded in this period, by its paid date — including salary." />
                <Stat
                  label="Net"
                  value={k ? formatNPR(k.net_cents) : ''}
                  tone={k && k.net_cents < 0 ? 'danger' : 'success'}
                  loading={loading}
                  style={{ flex: 1 }}
                  // Web spells the formula out in the label; do the same here
                  // rather than leaving a colour-coded number unexplained.
                  hint="Sales − expenses for this period. Credit collected isn't in it (that pays off earlier serves), and stock cost is counted once, inside expenses."
                />
              </View>
              {k && (k.credit_collected_cents ?? 0) > 0 ? (
                // Its own tile, never inside Sales: this is payment for credit
                // serves counted as sales on an earlier day. Drills into who
                // paid — a bare total invites "collected from whom?".
                <Stat
                  label="Credit collected"
                  value={formatNPR(k.credit_collected_cents ?? 0)}
                  hint="Paying off earlier credit serves — in your balance, not in Sales"
                  onPress={() => setCreditDrill(true)}
                  drillLabel="credit-collected-drill"
                />
              ) : null}
            </View>

            {d ? <PaymentMixBar mix={d.payment_mix} /> : null}
            {d && d.daily.length > 0 ? <SalesChart daily={d.daily} avgCents={d.daily_avg_cents} /> : null}

            {d && d.top_sellers.length > 0 ? (
              <View style={{ gap: theme.spacing[2] }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="view-all-top-sellers"
                  onPress={() => router.push('/dashboard/top-sellers')}
                  style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}
                >
                  <AppText variant="label">Top sellers</AppText>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
                    <MonoText size="2xs" style={{ color: theme.colors.stamp.brand.fg }}>
                      View all
                    </MonoText>
                    <ChevronRight size={14} color={theme.colors.stamp.brand.fg} strokeWidth={2} />
                  </View>
                </Pressable>
                {d.top_sellers.slice(0, 5).map((t) => (
                  <View key={t.menu_item_id} style={{ flexDirection: 'row', alignItems: 'baseline', gap: theme.spacing[2] }}>
                    <MonoText weight="bold" style={{ color: theme.colors.stamp.brand.fg }}>
                      {t.qty}×
                    </MonoText>
                    <AppText style={{ flex: 1, minWidth: 0 }} numberOfLines={1}>
                      {t.name}
                    </AppText>
                    <MonoText numberOfLines={1} style={{ flexShrink: 0 }}>
                      {formatNPR(t.revenue_cents)}
                    </MonoText>
                  </View>
                ))}
              </View>
            ) : null}
          </>
        )}
      </ScrollView>

      <CreditCollectedSheet
        open={creditDrill}
        onClose={() => setCreditDrill(false)}
        totalCents={k?.credit_collected_cents ?? 0}
        rows={d?.credit_collected_breakdown ?? []}
      />
    </View>
  );
}

/**
 * Who paid down credit in the period. Web shows this inside the Sales-breakdown
 * modal; on a phone the tile drills straight to the rows that matter, skipping
 * the cash/online/bank split that the payment-mix bar already covers.
 *
 * `medium` (not `hug`) because the list is unbounded — one row per paying tab —
 * and only a fixed-height sheet gives AppSheet.ScrollView a scroll region.
 */
function CreditCollectedSheet({
  open,
  onClose,
  totalCents,
  rows,
}: {
  open: boolean;
  onClose: () => void;
  totalCents: number;
  rows: CreditCollectedRow[];
}) {
  const theme = useTheme();
  return (
    <AppSheet open={open} onClose={onClose} title="Credit collected" size="medium">
      <AppSheet.ScrollView
        contentContainerStyle={{
          paddingHorizontal: theme.spacing[5],
          paddingBottom: theme.spacing[8],
          gap: theme.spacing[1],
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'baseline',
            justifyContent: 'space-between',
            paddingBottom: theme.spacing[3],
            marginBottom: theme.spacing[2],
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
          }}
        >
          <AppText variant="label">Total</AppText>
          <MonoText weight="bold" size="lg">
            {formatNPR(totalCents)}
          </MonoText>
        </View>

        {rows.length === 0 ? (
          <AppText variant="faint" style={{ fontSize: theme.text.xs }}>
            No credit collections in this period.
          </AppText>
        ) : (
          rows.map((c) => (
            <View
              key={c.house_tab_id}
              style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing[2], paddingVertical: theme.spacing[2] }}
            >
              <View style={{ flexShrink: 1, minWidth: 0 }}>
                <AppText numberOfLines={1}>{c.name}</AppText>
                {c.count > 1 ? (
                  <MonoText size="2xs" muted>
                    {c.count} payments
                  </MonoText>
                ) : null}
              </View>
              <DottedLeader />
              <MonoText numberOfLines={1} style={{ flexShrink: 0 }}>
                {formatNPR(c.amount_cents)}
              </MonoText>
            </View>
          ))
        )}

        <AppText variant="faint" style={{ fontSize: theme.text.xs, marginTop: theme.spacing[4] }}>
          Money taken in for serves closed on earlier days. Those serves counted as sales
          back then, so this is not part of Sales — but it is in your drawer and account
          balances today.
        </AppText>
      </AppSheet.ScrollView>
    </AppSheet>
  );
}

function PaymentMixBar({ mix }: { mix: { cash_cents: number; online_cents: number; bank_cents: number } }) {
  const theme = useTheme();
  const pct = paymentMixPercents(mix);
  const total = mix.cash_cents + mix.online_cents + mix.bank_cents;
  if (total <= 0) return null;
  const segs = [
    { key: 'Cash', pct: pct.cash, color: theme.colors.stamp.brand.fg, cents: mix.cash_cents },
    { key: 'Online', pct: pct.online, color: theme.colors.stamp.info.fg, cents: mix.online_cents },
    { key: 'Bank', pct: pct.bank, color: theme.colors.stamp.success.fg, cents: mix.bank_cents },
  ].filter((s) => s.pct > 0);
  return (
    <View style={{ gap: theme.spacing[2] }}>
      <AppText variant="label">Payment mix</AppText>
      <View style={{ flexDirection: 'row', height: 14, borderRadius: 7, overflow: 'hidden' }}>
        {segs.map((s) => (
          <View key={s.key} style={{ width: `${s.pct}%`, backgroundColor: s.color }} />
        ))}
      </View>
      <View style={{ flexDirection: 'row', gap: theme.spacing[4], flexWrap: 'wrap' }}>
        {segs.map((s) => (
          <View key={s.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
            <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: s.color }} />
            <MonoText size="2xs" muted>
              {s.key} {formatNPR(s.cents)}
            </MonoText>
          </View>
        ))}
      </View>
    </View>
  );
}

/** Upper bound on a bar's width, so a short span (month to date on the 1st is
 *  a single bar) shows bars rather than slabs. Mirrors web's 56px cap, scaled
 *  for a phone-width panel. */
const MAX_BAR_WIDTH = 28;

/**
 * Daily sales, the same rule as web (GitHub #32): the API charts a single date
 * month to date and a from–to range exactly, and `avgCents` (daily_avg_cents)
 * is the mean of every bar drawn, today included. Both come from the server,
 * so the figure here always matches web.
 */
function SalesChart({ daily, avgCents }: { daily: { day: string; sales_cents: number }[]; avgCents?: number }) {
  const theme = useTheme();
  const layout = useLayout();
  const chartW = layout.width - theme.spacing[5] * 2;
  const chartH = 140;
  const bars = barGeometry(daily, chartW, chartH, daily.length > 20 ? 2 : 4, MAX_BAR_WIDTH);
  const maxCents = Math.max(...daily.map((x) => x.sales_cents), 0);
  const period = chartPeriodLabel(daily[0]?.day, daily[daily.length - 1]?.day);
  // An older API without daily_avg_cents: the same mean, computed here.
  const avg = avgCents ?? Math.round(daily.reduce((s, x) => s + x.sales_cents, 0) / daily.length);
  const avgY = maxCents > 0 ? chartH - (avg / maxCents) * chartH : chartH;
  const first = bars[0];
  const lastBar = bars[bars.length - 1];
  const fmtDay = (s: string) => chartPeriodLabel(s, s) || s;
  return (
    <View style={{ gap: theme.spacing[2] }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: theme.spacing[2] }}>
        <View style={{ flexShrink: 1 }}>
          <AppText variant="label">Daily sales</AppText>
          {period ? (
            <MonoText size="2xs" muted accessibilityLabel="daily-sales-period">
              {period}
            </MonoText>
          ) : null}
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <MonoText size="xs" accessibilityLabel="daily-sales-avg">
            avg {formatNPR(avg)}/day
          </MonoText>
          <MonoText size="2xs" muted>
            over {daily.length} day{daily.length === 1 ? '' : 's'}
            {maxCents > 0 ? ` · peak ${formatNPR(maxCents)}` : ''}
          </MonoText>
        </View>
      </View>
      <Svg width={chartW} height={chartH}>
        {bars.map((b, i) => (
          <Rect
            key={i}
            x={b.x}
            y={b.y}
            width={b.width}
            height={b.height}
            rx={2}
            // Peak day pops in full brand amber; the rest are a visible warm
            // tint (the old primaryTint was near-invisible on paper).
            fill={maxCents > 0 && daily[i]?.sales_cents === maxCents ? theme.colors.primary : theme.colors.stamp.brand.border}
          />
        ))}
        {/* baseline — grounds the bars so the chart reads as a chart */}
        <Rect x={0} y={chartH - 1} width={chartW} height={1} fill={theme.colors.border} />
        {/* the average, across the bars it was taken over */}
        {avg > 0 && first && lastBar ? (
          <Line
            x1={first.x}
            x2={lastBar.x + lastBar.width}
            y1={avgY}
            y2={avgY}
            stroke={theme.colors.textMuted}
            strokeWidth={1}
            strokeDasharray="4 3"
          />
        ) : null}
      </Svg>
      {daily.length > 1 ? (
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <MonoText size="2xs" muted>
            {fmtDay(daily[0]?.day ?? '')}
          </MonoText>
          <MonoText size="2xs" muted>
            {fmtDay(daily[daily.length - 1]?.day ?? '')}
          </MonoText>
        </View>
      ) : null}
    </View>
  );
}

/**
 * All branches (multi-branch, 0088). Every figure is a branch's own dashboard
 * answer added up on the server, so the total always equals what the branches
 * show one by one. A row opens that branch.
 */
function AllBranches({ range }: { range: DashboardRange }) {
  const theme = useTheme();
  const router = useRouter();
  const q = useBusinessDashboard(range);
  const { branches, business } = useOverview();
  const setActive = useTenantStore((s) => s.setActive);
  const setAll = useBranchScope((s) => s.setAll);

  if (q.isError && !q.data) return <ErrorState detail={errorText(q.error)} onRetry={() => void q.refetch()} />;
  const t = q.data?.totals;
  const k = t?.kpis;
  const loading = q.isLoading || !k;
  const rows = q.data?.per_branch ?? [];
  const pct = sharePercents(rows.map((r) => r.data.kpis.sales_cents));
  const missing = (q.data?.branches ?? []).filter((b) => b.status !== 'ok');

  return (
    <>
      {missing.length > 0 ? (
        <AppText variant="muted" style={{ fontSize: theme.text.sm }}>
          Showing {(q.data?.branches.length ?? 0) - missing.length} of {q.data?.branches.length} branches —{' '}
          {missing.map((m) => m.name || m.slug).join(', ')} not included (no access).
        </AppText>
      ) : null}
      <View style={{ gap: theme.spacing[3] }}>
        <Stat label="Sales · all branches" value={k ? formatNPR(k.sales_cents) : ''} size="lg" loading={loading} />
        <View style={{ flexDirection: 'row', gap: theme.spacing[3] }}>
          <Stat label="Orders" value={k ? String(k.order_count) : ''} loading={loading} style={{ flex: 1 }} />
          <Stat
            label="Avg ticket"
            value={k ? formatNPR(k.avg_ticket_cents) : ''}
            loading={loading}
            style={{ flex: 1 }}
            hint="Total sales ÷ total serves — not an average of the branches' averages."
          />
        </View>
        <View style={{ flexDirection: 'row', gap: theme.spacing[3] }}>
          <Stat label="Expenses" value={k ? formatNPR(k.expenses_cents) : ''} loading={loading} style={{ flex: 1 }} />
          <Stat
            label="Net"
            value={k ? formatNPR(k.net_cents) : ''}
            tone={k && k.net_cents < 0 ? 'danger' : 'success'}
            loading={loading}
            style={{ flex: 1 }}
          />
        </View>
      </View>

      {rows.length > 0 ? (
        <View style={{ gap: theme.spacing[2] }}>
          <AppText variant="label">By branch</AppText>
          {rows.map((r, i) => {
            const colour = branchColor(branches, r.slug);
            return (
              <Pressable
                key={r.slug}
                accessibilityRole="button"
                accessibilityLabel={`Open ${branchLabel(r.name, business?.name)}`}
                testID={`branch-row-${r.slug}`}
                onPress={() => {
                  setAll(false);
                  setActive({ slug: r.slug, id: r.tenant_id, name: r.name });
                  router.replace('/');
                }}
                style={{
                  gap: theme.spacing[2],
                  paddingVertical: theme.spacing[3],
                  borderBottomWidth: 1,
                  borderBottomColor: theme.colors.border,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing[2] }}>
                  <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: colour }} />
                  <AppText numberOfLines={1} style={{ flex: 1, minWidth: 0, fontFamily: theme.fonts.bodyMedium }}>
                    {branchLabel(r.name, business?.name)}
                  </AppText>
                  <MonoText numberOfLines={1} style={{ flexShrink: 0 }}>
                    {formatNPR(r.data.kpis.sales_cents)}
                  </MonoText>
                  <ChevronRight size={16} color={theme.colors.textFaint} />
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing[2] }}>
                  <View style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: theme.colors.border, overflow: 'hidden' }}>
                    <View style={{ width: `${pct[i] ?? 0}%`, height: 6, backgroundColor: colour }} />
                  </View>
                  <MonoText size="2xs" muted style={{ minWidth: 92, textAlign: 'right' }}>
                    {pct[i] ?? 0}% · {r.data.kpis.order_count} orders
                  </MonoText>
                </View>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {t ? <PaymentMixBar mix={t.payment_mix} /> : null}
      {t && t.daily.length > 0 ? <SalesChart daily={t.daily} avgCents={t.daily_avg_cents} /> : null}
      <AllBranchesTopSellers range={range} />
    </>
  );
}

/** Items combined by name across branches — the same list the Top sellers
 *  screen shows in All-branches mode. */
function AllBranchesTopSellers({ range }: { range: DashboardRange }) {
  const theme = useTheme();
  const router = useRouter();
  const movers = useMovers(range, { sort: 'revenue', order: 'desc', limit: 5 });
  const rows = movers.data?.rows ?? [];
  if (rows.length === 0) return null;
  return (
    <View style={{ gap: theme.spacing[2] }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="view-all-top-sellers"
        onPress={() => router.push('/dashboard/top-sellers')}
        style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}
      >
        <AppText variant="label">Top sellers · all branches</AppText>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
          <MonoText size="2xs" style={{ color: theme.colors.stamp.brand.fg }}>
            View all
          </MonoText>
          <ChevronRight size={14} color={theme.colors.stamp.brand.fg} strokeWidth={2} />
        </View>
      </Pressable>
      {rows.map((t) => (
        <View key={t.menu_item_id} style={{ flexDirection: 'row', alignItems: 'baseline', gap: theme.spacing[2] }}>
          <MonoText weight="bold" style={{ color: theme.colors.stamp.brand.fg }}>
            {t.qty}×
          </MonoText>
          <AppText style={{ flex: 1, minWidth: 0 }} numberOfLines={1}>
            {t.name}
          </AppText>
          <MonoText numberOfLines={1} style={{ flexShrink: 0 }}>
            {formatNPR(t.revenue_cents)}
          </MonoText>
        </View>
      ))}
    </View>
  );
}
