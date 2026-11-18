// Analytics and profitability report DTOs.
export type DashboardRange = 'today' | 'yesterday' | '7d' | '30d' | 'mtd' | 'ytd' | 'custom';

/** Explicit from/to (YYYY-MM-DD) used when a dashboard range is 'custom'. */
export type DashboardCustom = { from?: string; to?: string };

export type ProfitRange =
  | 'today'
  | 'yesterday'
  | 'dby'
  | 'thisweek'
  | 'mtd'
  | 'lastmonth'
  | 'ytd'
  | 'all'
  | 'custom';

export type DashboardKPIs = {
  sales_cents: number;
  /** Portion of sales_cents settled to house tabs — owed, not cash in hand. */
  tab_cents: number;
  /** Credit (house-tab) money taken in during the period. Pays down sales
   *  recognised on an earlier day, so it is NOT part of sales_cents or
   *  net_cents — show it as its own line, never as sales. */
  credit_collected_cents?: number;
  tax_cents: number;
  service_cents: number;
  order_count: number;
  avg_ticket_cents: number;
  expenses_cents: number;
  net_cents: number;
  void_count: number;
  discount_cents: number;
  /** IRD sales returns + reverse entries issued in the period (net_cents is net of them). */
  returns_cents?: number;
  returns_vat_cents?: number;
};

export type DailyPoint = { day: string; sales_cents: number };

/** Cash-in-hand split of the collected portion of sales, for the Sales drill-down. */
export type PaymentMix = {
  cash_cents: number;
  bank_cents: number;
  /** online + legacy esewa/khalti/card/other, folded into one digital bucket. */
  online_cents: number;
};

/** One house tab and how much was charged to it in the period. */
export type TabBreakdownRow = {
  house_tab_id: string;
  name: string;
  amount_cents: number;
};

/** One house tab and how much it PAID DOWN in the period — the other direction
 *  of credit from TabBreakdownRow. These rows sum to
 *  `kpis.credit_collected_cents` (both exclude reversed settlements). */
export type CreditCollectedRow = {
  house_tab_id: string;
  name: string;
  amount_cents: number;
  /** How many separate settlements make up amount_cents. */
  count: number;
};

export type TopItemRow = {
  menu_item_id: string;
  name: string;
  category_name?: string | null;
  qty: number;
  revenue_cents: number;
};

export type ReportsDashboard = {
  range: string;
  from: string;
  to: string;
  timezone: string;
  kpis: DashboardKPIs;
  daily: DailyPoint[];
  /** The window `daily` actually covers. A single date is charted month to
   *  date (the 1st through it), so this can be wider than [from, to) — the KPI
   *  window; a from–to range is charted exactly. Label the chart with it rather
   *  than letting the bars silently out-sum the Sales figure beside them. */
  daily_from?: string;
  daily_to?: string;
  daily_padded?: boolean;
  /** "avg/day": the mean of every point in `daily` (zero days and today
   *  included), rounded to the paisa. Read this rather than re-deriving it, so
   *  every surface shows the same figure. Optional for an older API. */
  daily_avg_cents?: number;
  /** How many days `daily_avg_cents` covers — always `daily.length`. */
  daily_days?: number;
  top_sellers: TopItemRow[];
  slow_movers: TopItemRow[];
  payment_mix: PaymentMix;
  tab_breakdown: TabBreakdownRow[];
  /** Who paid down credit in the period. Optional so an older API stays
   *  type-compatible; the UI falls back to the total-only presentation. */
  credit_collected_breakdown?: CreditCollectedRow[];
};

export type HourlyBucket = {
  hour: number; // 0..23 tenant-local
  order_count: number;
  revenue_cents: number;
};

export type HourlyResp = {
  date: string; // YYYY-MM-DD, tenant-local
  timezone: string;
  hours: HourlyBucket[];
};

export type TopSellerRow = {
  menu_item_id: string;
  name: string;
  icon: string;
  category_name?: string | null;
  qty: number;
  revenue_cents: number;
  prev_qty: number;
  prev_revenue_cents: number;
  delta_pct?: number | null;
};

export type TopSellersResp = {
  range: string;
  from: string;
  to: string;
  prev_from: string;
  prev_to: string;
  top: TopSellerRow[];
  bottom: TopSellerRow[];
};

/** One row of the comprehensive movers report. Like TopSellerRow but qty is
 *  fractional-aware (½-plate items) and it stands alone (no top/bottom split). */
export type MoverRow = {
  menu_item_id: string;
  name: string;
  icon: string;
  category_name?: string | null;
  qty: number;
  revenue_cents: number;
  prev_qty: number;
  prev_revenue_cents: number;
  delta_pct?: number | null;
};

export type MoversResp = {
  range: string;
  from: string;
  to: string;
  prev_from: string;
  prev_to: string;
  /** Full filtered row count (for paging) — may exceed rows.length. */
  total: number;
  rows: MoverRow[];
  /** Set when the figures are an all-branches total: how each branch fared. */
  branches?: import('./auth').BranchStatus[];
};

/** Query params for the movers report. All optional; omitted → server defaults
 *  (revenue desc, no filter, first 100 rows). */
export type MoversQuery = {
  category_id?: string;
  sort?: 'revenue' | 'qty';
  order?: 'desc' | 'asc';
  q?: string;
  limit?: number;
  offset?: number;
};

export type ItemDayPoint = {
  date: string; // YYYY-MM-DD, tenant-local
  qty: number;
  revenue_cents: number;
};

/** Single-item drilldown: window vs prior-window totals + a daily trend and a
 *  qty-by-hour distribution (24 entries, index = tenant-local hour). */
export type ItemAnalyticsResp = {
  menu_item_id: string;
  name: string;
  icon: string;
  category_name?: string | null;
  range: string;
  from: string;
  to: string;
  prev_from: string;
  prev_to: string;
  timezone: string;
  qty: number;
  revenue_cents: number;
  cost_cents: number;
  margin_pct?: number | null;
  prev_qty: number;
  prev_revenue_cents: number;
  series: ItemDayPoint[];
  by_hour: number[];
};

export type HeatmapCell = {
  hour: number; // 0..23
  dow: number; // 0=Sun..6=Sat
  order_count: number;
  revenue_cents: number;
};

export type HeatmapResp = {
  range: string;
  from: string;
  to: string;
  timezone: string;
  cells: HeatmapCell[];
};

export type CategoryMixRow = {
  category_id: string;
  name: string;
  color?: string | null;
  icon: string;
  qty: number;
  revenue_cents: number;
  share_pct: number;
};

export type TableMixRow = {
  /** Null for the synthetic "Take-away / walk-in" and "Retired tables" rows —
   *  their orders have no live table, but their revenue is real and has to be
   *  listed or the column can't sum to the period's sales. */
  table_id?: string | null;
  name: string;
  icon: string;
  capacity: number;
  order_count: number;
  revenue_cents: number;
  avg_ticket_cents: number;
};

export type VelocityPoint = {
  day: string;
  order_count: number;
  revenue_cents: number;
  avg_ticket_cents: number;
  items_total: number;
  items_per_order_x10: number;
};

export type VelocityResp = {
  range: string;
  from: string;
  to: string;
  timezone: string;
  series: VelocityPoint[];
  total_orders: number;
  total_revenue_cents: number;
  avg_ticket_cents: number;
  avg_items_per_order_x10: number;
};

export type ProfitRow = {
  menu_category_id?: string | null;
  name: string;
  /** NET REVENUE: billed sales − VAT, net of discounts, service charge included.
   *  Each order's discount/service/VAT is allocated across its categories in
   *  proportion to line value (largest-remainder), so category rows sum EXACTLY
   *  to the period's net revenue. This is the profit basis — label it
   *  "Net revenue", never "Sales". */
  net_revenue_cents: number;
  /** Menu price × qty, before discounts and (inclusive mode) with VAT inside.
   *  Valid for "what sells" only — never a revenue figure. Label it
   *  "Menu item sales". */
  item_sales_cents: number;
  /** Total COGS = direct + allocated. */
  cogs_cents: number;
  /** Sum of qty × unit_cost_cents on closed-order items. */
  direct_cogs_cents: number;
  /** Sum of expense_allocations.amount_cents in window. */
  allocated_cogs_cents: number;
  gross_profit_cents: number;
  margin_pct?: number | null;
};

export type ProfitReport = {
  range: string;
  from: string;
  to: string;
  timezone: string;
  categories: ProfitRow[];
  totals: ProfitRow;
  /** The bridge to the Dashboard's Sales figure: billed − VAT = net revenue. */
  billed_sales_cents?: number;
  vat_cents?: number;
  unallocated_cogs_cents: number;
  /** Every non-deleted expense paid in the period (incl. salary/rent). */
  total_expenses_cents: number;
  /** Bank/wallet charges on account transfers in the period — money out that
   *  never reaches the expenses table. */
  transfer_fees_cents?: number;
  /** Cash-basis bottom line = net revenue − expenses − transfer fees. */
  net_profit_cents: number;
  /** Set when the figures are an all-branches total: how each branch fared. */
  branches?: import('./auth').BranchStatus[];
};

export type DrilldownExpense = {
  expense_id: string;
  paid_at: string;
  vendor: string;
  expense_amount_cents: number;
  share_pct: string;
  allocated_cents: number;
  notes: string;
};

export type DrilldownItem = {
  menu_item_id: string;
  name: string;
  qty: number;
  revenue_cents: number;
  cost_cents: number;
};

export type ProfitDrilldown = {
  range: string;
  from: string;
  to: string;
  category: ProfitRow;
  expenses: DrilldownExpense[];
  items: DrilldownItem[];
};
