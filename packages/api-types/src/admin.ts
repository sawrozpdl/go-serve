// Super-admin / platform console DTOs (plans, tenants, payments, requests).
export type WriteLockState = { locked: boolean; phase: string; note?: string };

export type TrialState = {
  phase: string; // active | trial | grace | expired | locked
  endsAt?: string;
  daysLeft?: number; // remaining whole days (negative once past)
};

/** How a cafe came to us. Mirrors the CHECK on tenants.acquisition_source AND
 *  on platform_leads.source — one vocabulary, so converting a lead copies its
 *  source straight onto the tenant. */
export type AcquisitionSource =
  | 'direct'
  | 'request_access'
  | 'referral'
  | 'walk_in'
  | 'outbound'
  | 'other';

export const ACQUISITION_SOURCES: { value: AcquisitionSource; label: string }[] = [
  { value: 'direct', label: 'Direct' },
  { value: 'request_access', label: 'Request form' },
  { value: 'referral', label: 'Referral' },
  { value: 'walk_in', label: 'Walk-in' },
  { value: 'outbound', label: 'Outbound' },
  { value: 'other', label: 'Other' },
];

export type AdminTenant = {
  tenant_id: string;
  slug: string;
  name: string;
  status: string;
  billing_state: string;
  plan_key: string;
  plan_name: string;
  member_limit: number | null;
  trial_ends_at?: string;
  active_members: number;
  pending_invites: number;
  owner_email?: string;
  created_at: string;
  /** max(audit_log.created_at) — NULL when the tenant lacks the default-off
   *  audit_logs feature, which is most of them. Means "not recording", NOT
   *  "inactive": use the usage rollup for that. */
  last_activity?: string;
  paid_through_at?: string;
  last_payment_at?: string;
  contact_phone: string;
  // Relationship (0057/0058).
  owner_name: string;
  onboarded_on?: string;
  acquisition_source: AcquisitionSource;
  onboarded_by_person_id?: string;
  onboarded_by_name?: string;
  relationship_manager_id?: string;
  relationship_manager_name?: string;
};

/** Someone who onboards or looks after cafes. Not an auth record: a market
 *  agent with no email and no login is a valid entry. */
export type PlatformPerson = {
  id: string;
  name: string;
  kind: 'admin' | 'agent' | 'partner';
  email?: string;
  phone: string;
  user_id?: string;
  active: boolean;
  notes: string;
  created_at: string;
  cafes_onboarded: number;
  cafes_managed: number;
  /** True only when they're in platform_admins — being in the registry grants
   *  nothing on its own. */
  console_access: boolean;
};

export type PersonInput = {
  name: string;
  kind: PlatformPerson['kind'];
  email?: string | null;
  phone?: string;
  notes?: string;
  active?: boolean;
};

export type PortfolioCafe = {
  tenant_id: string;
  slug: string;
  name: string;
  status: string;
  plan_name?: string;
  onboarded_on?: string;
};

export type PersonPortfolio = {
  person: PlatformPerson;
  /** Cafes they currently manage. */
  cafes: PortfolioCafe[];
  /** Cafes they originally signed up (may now be managed by someone else). */
  onboards: PortfolioCafe[];
};

/** One entry in a cafe's internal CRM timeline. Never shown to the cafe. */
export type TenantNote = {
  id: string;
  body: string;
  pinned: boolean;
  author_name: string;
  created_at: string;
};

/* --- Usage health (0059) ------------------------------------------------
 *
 * Deliberately separate from billing state. "Trial expiring" and "stopped
 * closing shifts" are different problems for different people, so the console
 * shows them in two columns rather than one blended score.
 */

export type UsageStatus = 'onboarding' | 'healthy' | 'watch' | 'at_risk' | 'dormant';
export type SignalGrade = 'good' | 'warn' | 'bad' | 'na';

export const USAGE_STATUS_LABEL: Record<UsageStatus, string> = {
  onboarding: 'Onboarding',
  healthy: 'Healthy',
  watch: 'Watch',
  at_risk: 'At risk',
  dormant: 'Dormant',
};

/** Pill class for a usage status. '' renders as the neutral/bad pill. */
export const USAGE_STATUS_PILL: Record<UsageStatus, '' | 'ok' | 'warn'> = {
  onboarding: '',
  healthy: 'ok',
  watch: 'warn',
  at_risk: '',
  dormant: '',
};

export type UsageSignal = {
  key: 'shift_discipline' | 'volume' | 'engagement';
  grade: SignalGrade;
  /** Human sentence with the actual numbers — never show a bare colour. */
  detail: string;
  value: number;
};

export type TenantUsage = {
  tenant_id: string;
  status: UsageStatus;
  /** Signal keys that pushed the status away from healthy. */
  reasons: string[];
  signals: UsageSignal[];
  last_order_closed_at?: string;
  orders_7d: number;
  orders_prev_28d: number;
  gross_7d_cents: number;
  last_shift_closed_at?: string;
  open_shift_since?: string;
  operating_days_7d: number;
  shift_closed_days_7d: number;
  active_members_7d: number;
  menu_item_count: number;
  adoption: {
    inventory: boolean;
    expenses: boolean;
    credit: boolean;
    staff: number;
    outlets: number;
  };
};

export type UsageResponse = {
  usage: TenantUsage[];
  by_status: Partial<Record<UsageStatus, number>>;
};

export type ShiftLogEntry = {
  id: string;
  opened_at: string;
  closed_at?: string;
  closed_by_name?: string;
  variance_cents?: number;
};

/** One day of the usage sparkline, from the nightly snapshot. Named for its
 *  domain because reports/ already exports an unrelated DailyPoint. */
export type UsageDailyPoint = {
  day: string;
  orders: number;
  gross_cents: number;
  status: UsageStatus;
};

export type TenantUsageDetail = {
  usage: TenantUsage;
  trend: UsageDailyPoint[];
  shifts: ShiftLogEntry[];
};

/* --- Platform books (0060) ----------------------------------------------- */

/** Where a payment physically landed. Distinct from `method`, which records how
 *  it was paid: cash into a person's hands creates a custody obligation. */
export type ReceivedInto = 'cash' | 'bank' | 'wallet';

/** Where an expense's money came from. 'person_cash' draws down that person's
 *  custody balance; 'out_of_pocket' means they paid with their own money, which
 *  counts as their capital (0087) and moves no company money. */
export type PaidFrom = 'bank' | 'wallet' | 'person_cash' | 'out_of_pocket';

export type CashKind = 'collection' | 'deposit_to_bank' | 'expense' | 'handover_out' | 'handover_in';

export const CASH_KIND_LABEL: Record<CashKind, string> = {
  collection: 'Collected',
  deposit_to_bank: 'Banked',
  expense: 'Spent',
  handover_out: 'Handed over',
  handover_in: 'Received',
};

/** Whether a movement adds to or draws down the holder's balance. */
export const CASH_KIND_SIGN: Record<CashKind, 1 | -1> = {
  collection: 1,
  handover_in: 1,
  deposit_to_bank: -1,
  expense: -1,
  handover_out: -1,
};

export type CashHolder = {
  person_id: string;
  name: string;
  active: boolean;
  held_cents: number;
  /** When their oldest un-cleared collection came in — an old date means money
   *  has been sitting in a bag for a while. */
  oldest_held_at?: string;
};

export type CashEntry = {
  id: string;
  person_id: string;
  person_name: string;
  kind: CashKind;
  amount_cents: number;
  occurred_at: string;
  counterparty_name?: string;
  cafe_name?: string;
  reference_no: string;
  notes: string;
};

export type CashResponse = {
  holders: CashHolder[];
  entries: CashEntry[];
  total_held_cents: number;
};

export type PlatformExpense = {
  id: string;
  category_id?: string;
  category_name?: string;
  amount_cents: number;
  currency: string;
  occurred_on: string;
  vendor: string;
  note: string;
  paid_from: PaidFrom;
  paid_by_person_id?: string;
  paid_by_name?: string;
  tenant_id?: string;
  cafe_name?: string;
  created_at: string;
};

export type PlatformExpenseInput = {
  category_id?: string | null;
  amount_cents: number;
  occurred_on: string;
  vendor?: string;
  note?: string;
  paid_from: PaidFrom;
  paid_by_person_id?: string | null;
  tenant_id?: string | null;
};

export type PlatformExpenseCategory = {
  id: string;
  name: string;
  icon: string;
  sort_order: number;
  active: boolean;
};

export type RevenueRow = {
  id: string;
  tenant_id: string;
  cafe_name: string;
  plan_name?: string;
  amount_cents: number;
  currency: string;
  method: 'cash' | 'bank' | 'online' | 'other';
  received_into: ReceivedInto;
  collected_by_name?: string;
  period_end: string;
  note: string;
  created_at: string;
};

export type RevenueResponse = {
  payments: RevenueRow[];
  total_cents: number;
  by_method: Record<string, number>;
  by_collector: Record<string, number>;
  by_month: Record<string, number>;
};

export type StatementResponse = {
  from: string;
  to: string;
  revenue_cents: number;
  expenses_cents: number;
  /** Subscriptions − expenses + hardware profit, for the range. */
  net_cents: number;
  expenses_by_category: Record<string, number>;
  /** Hardware trading in the range (0099): sales and the cost of the units
   *  sold. Stock purchases are not here — buying stock is not a loss. */
  hardware: {
    revenue_cents: number;
    cost_cents: number;
    profit_cents: number;
  };
  /** All-time: stock still on the shelf, at cost. An asset, not cash — never
   *  in cash_position.total_cents. */
  stock_on_hand_cents: number;
  /** All-time, not range-bound: "how much is in the bank right now" is not a
   *  property of a date range. Cash held by people is reported separately — it
   *  is real money we own but cannot spend from an account. */
  cash_position: {
    bank_cents: number;
    wallet_cents: number;
    held_by_people_cents: number;
    /** bank + wallet + held by people — the company balance. */
    total_cents: number;
    /** Cash payments nobody is on record as holding (pre-0060, or no
     *  resolvable collector). Received but NOT in the total. */
    untracked_cash_cents: number;
  };
  /** All-time partner capital (0087). */
  capital: {
    contributed_cents: number;
    withdrawn_cents: number;
    paid_personally_cents: number;
    net_cents: number;
  };
  /** All-time figures for the balance bridge:
   *  contributed − withdrawn + revenue + hardware_sales − spent_from_funds
   *    − stock_spent_from_funds − untracked = total. */
  all_time: {
    revenue_cents: number;
    /** Expenses paid from bank, wallet or collected cash — not out-of-pocket. */
    spent_from_funds_cents: number;
    /** Every hardware sale, whichever account it landed in. */
    hardware_sales_cents: number;
    /** Stock bought from bank, wallet or collected cash — not out-of-pocket. */
    stock_spent_from_funds_cents: number;
  };
};

/* --- Hardware resale (0099) ---------------------------------------------- */

/** A stocked model: what's on the shelf (all-time) and how it traded in the
 *  selected range. */
export type HardwareProduct = {
  id: string;
  name: string;
  sku: string;
  active: boolean;
  on_hand: number;
  /** Weighted-average cost of one unit on the shelf; 0 when none are. */
  avg_cost_cents: number;
  stock_value_cents: number;
  sold_qty: number;
  revenue_cents: number;
  cost_cents: number;
  profit_cents: number;
};

export type HardwareMovement = {
  id: string;
  kind: 'purchase' | 'sale';
  product_id: string;
  product_name: string;
  qty: number;
  /** Unit cost for a purchase, unit price for a sale. */
  unit_cents: number;
  total_cents: number;
  /** Sales only. */
  cost_cents?: number;
  profit_cents?: number;
  occurred_on: string;
  /** paid_from for a purchase, received_into for a sale. */
  account: PaidFrom | ReceivedInto;
  person_name?: string;
  tenant_id?: string;
  cafe_name?: string;
  vendor: string;
  note: string;
  /** Went through someone's collected cash — append-only, not deletable. */
  cash_linked: boolean;
};

export type HardwareResponse = {
  products: HardwareProduct[];
  movements: HardwareMovement[];
  totals: {
    on_hand: number;
    stock_value_cents: number;
    sold_qty: number;
    revenue_cents: number;
    cost_cents: number;
    profit_cents: number;
  };
  /** Stock bought in the range, at cost. */
  purchased_cents: number;
};

/** Either an existing product, or a new one by name (matched ignoring case). */
export type StockPurchaseInput = {
  product_id?: string;
  new_product_name?: string;
  qty: number;
  unit_cost_cents: number;
  occurred_on: string;
  vendor?: string;
  note?: string;
  paid_from: PaidFrom;
  paid_by_person_id?: string | null;
};

export type HardwareSaleInput = {
  product_id: string;
  qty: number;
  /** Zero is allowed: a unit given away is a sale at a loss of its cost. */
  unit_price_cents: number;
  occurred_on: string;
  tenant_id?: string | null;
  received_into: ReceivedInto;
  /** Required when, and only when, received_into is 'cash'. */
  collected_by_person_id?: string | null;
  note?: string;
};

/* --- Partner capital (0087) ---------------------------------------------- */

export type CapitalKind = 'contribution' | 'withdrawal';
export type CapitalAccount = 'bank' | 'wallet';

/** One person's capital account. net = put in − taken out + paid personally. */
export type CapitalPartner = {
  person_id: string;
  name: string;
  active: boolean;
  contributed_cents: number;
  withdrawn_cents: number;
  paid_personally_cents: number;
  net_cents: number;
};

/** A capital ledger line. 'expense' rows are out-of-pocket expenses, managed
 *  from the Expenses tab, and 'stock' rows hardware bought personally, managed
 *  from the Hardware tab; only 'capital' rows can be deleted here. */
export type CapitalEntry = {
  id: string;
  source: 'capital' | 'expense' | 'stock';
  person_id: string;
  person_name: string;
  kind: CapitalKind | 'paid_personally';
  amount_cents: number;
  occurred_on: string;
  account?: CapitalAccount;
  category_name?: string;
  vendor: string;
  note: string;
};

export type CapitalResponse = {
  partners: CapitalPartner[];
  entries: CapitalEntry[];
  total_net_cents: number;
};

export type CapitalEntryInput = {
  person_id: string;
  kind: CapitalKind;
  amount_cents: number;
  occurred_on: string;
  account: CapitalAccount;
  note?: string;
};

/* --- Money-accuracy self-check (0056) ------------------------------------ */

export type AccuracyViolation = {
  tenant_id: string;
  slug: string;
  check_key: string;
  entity: string;
  entity_id: string;
  detail: string;
  delta_cents: number;
};

export type AccuracyCheckSummary = {
  check_key: string;
  count: number;
  total_delta_cents: number;
  /** Plain-English meaning, so a report reads without the migration open. */
  means: string;
};

export type AccuracyCheckResponse = {
  healthy: boolean;
  scope: string;
  /** Complete counts. Prefer these over `violations.length`, which is capped. */
  summary: AccuracyCheckSummary[];
  violations: AccuracyViolation[];
  truncated: boolean;
};

export type RelationshipInput = {
  onboarded_by_person_id: string | null;
  relationship_manager_id: string | null;
  /** Distinguishes "omitted, default the RM to the onboarder" from
   *  "explicitly unassigned". A bare null can't express the difference. */
  rm_provided: boolean;
  onboarded_on?: string | null;
  acquisition_source: AcquisitionSource;
  owner_name: string;
};

export type AdminTenantsResponse = {
  tenants: AdminTenant[];
  summary: {
    total: number;
    active: number;
    trials_expiring_soon: number;
    past_due: number;
    by_plan: Record<string, number>;
  };
};

export type AdminTenantDetail = AdminTenant & {
  member_limit_override: number | null;
  feature_overrides: { grant?: string[]; revoke?: string[] } | null;
  billing_note: string;
  timezone: string;
  /** Set when this workspace is a QA clone of another café (migration 0063).
   *  The console badges it and refuses to clone a clone. */
  cloned_from_tenant_id?: string | null;
  cloned_from_slug?: string | null;
  /** The business this café is a branch of (0088); null when standalone. */
  business_id: string | null;
  business_name: string | null;
};

/** A branch as the console lists it inside a business. */
export type AdminBusinessBranch = {
  tenant_id: string;
  slug: string;
  name: string;
  status: string;
  plan_key: string | null;
  contact_phone: string | null;
  /** Per-branch billing — shown side by side on the business panel. */
  billing_state: string;
  trial_ends_at?: string | null;
  paid_through_at?: string | null;
};

/** A business: several cafés run as branches of one owner group (0088). */
export type AdminBusiness = {
  id: string;
  name: string;
  created_at: string;
  branches: AdminBusinessBranch[];
};

/** One manually-recorded payment in a tenant's history. */
export type AdminPayment = {
  id: string;
  amount_cents: number;
  currency: string;
  method: 'cash' | 'bank' | 'online' | 'other';
  period_start?: string;
  period_end: string;
  note: string;
  recorded_by?: string;
  recorded_name?: string;
  created_at: string;
};

export type RecordPaymentInput = {
  amount_cents: number;
  currency?: string;
  method: 'cash' | 'bank' | 'online' | 'other';
  period_start?: string;
  period_end: string;
  note?: string;
  /** Who physically took the money (0060). Omit and the server defaults it to
   *  whoever is recording the payment — for cash, that's usually the same
   *  person. Only cash creates a custody obligation. */
  collected_by_person_id?: string;
  /** Where it landed. Derived from `method` when omitted. */
  received_into?: ReceivedInto;
};

/** Per-category row counts a purge would remove, plus whether the acting admin
 *  is themselves a member of this tenant (drives the "deleting your own
 *  workspace" warning). */
export type PurgeScope =
  | 'logs'
  | 'transactions'
  | 'menu'
  | 'tables'
  | 'house_tabs'
  | 'owners'
  | 'inventory'
  | 'staff'
  | 'engage';

export type TenantDataSummary = {
  counts: Record<PurgeScope, number>;
  you_are_member: boolean;
  active_members: number;
};

export type AdminPlan = {
  id: string;
  key: string;
  name: string;
  member_limit: number | null;
  trial_days: number;
  price_copy: string;
  is_enterprise: boolean;
  sort_order: number;
  active: boolean;
  features: string[];
};

export type PlanInput = {
  key: string;
  name: string;
  member_limit: number | null;
  trial_days: number;
  price_copy: string;
  is_enterprise: boolean;
  sort_order: number;
  active: boolean;
  features: string[];
};

export type FeatureDef = {
  key: string;
  label: string;
  desc: string;
  group: string;
  /** Excluded from the trial blanket grant; off unless explicitly granted. */
  default_off?: boolean;
};

/* --- Lead pipeline (0061) -----------------------------------------------
 *
 * The stage a cafe is at BEFORE it exists. Replaces the old tenant_requests
 * queue: the public request-access form now writes a lead with
 * source='request_access', so inbound and agent-sourced deals share one board.
 */

export type LeadStage = 'new' | 'contacted' | 'demo' | 'negotiating' | 'won' | 'lost';

/** Ordered, and the order is the pipeline. Closed stages come last. */
export const LEAD_STAGES: LeadStage[] = ['new', 'contacted', 'demo', 'negotiating', 'won', 'lost'];

/** Open stages only — what a stage stepper should offer as the next move. */
export const OPEN_LEAD_STAGES: LeadStage[] = ['new', 'contacted', 'demo', 'negotiating'];

export const LEAD_STAGE_META: Record<LeadStage, { label: string; cls: string }> = {
  new: { label: 'New', cls: '' },
  contacted: { label: 'Contacted', cls: '' },
  demo: { label: 'Demo', cls: '' },
  negotiating: { label: 'Negotiating', cls: 'warn' },
  won: { label: 'Won', cls: 'ok' },
  lost: { label: 'Lost', cls: 'bad' },
};

export type LeadActivityKind = 'call' | 'visit' | 'message' | 'demo' | 'note' | 'stage_change';

export const LOGGABLE_LEAD_ACTIVITIES: { value: LeadActivityKind; label: string }[] = [
  { value: 'call', label: 'Call' },
  { value: 'visit', label: 'Visit' },
  { value: 'message', label: 'Message' },
  { value: 'demo', label: 'Demo' },
  { value: 'note', label: 'Note' },
];

export const LEAD_ACTIVITY_LABEL: Record<LeadActivityKind, string> = {
  call: 'Call',
  visit: 'Visit',
  message: 'Message',
  demo: 'Demo',
  note: 'Note',
  stage_change: 'Stage',
};

export type Lead = {
  id: string;
  cafe_name: string;
  contact_name: string;
  /** Nullable: a lead an agent picked up on foot may be a name and a number. */
  email?: string;
  phone: string;
  source: AcquisitionSource;
  desired_plan: string;
  expected_seats?: number;
  message: string;
  stage: LeadStage;
  owner_person_id?: string;
  owner_name: string;
  /** YYYY-MM-DD — a date, not a timestamp. */
  next_follow_up_at?: string;
  lost_reason: string;
  converted_tenant_id?: string;
  converted_slug?: string;
  converted_name?: string;
  closed_at?: string;
  notes: string;
  created_at: string;
  updated_at: string;
  activity_count: number;
  last_activity_at?: string;
};

export type LeadActivity = {
  id: string;
  kind: LeadActivityKind;
  body: string;
  occurred_at: string;
  author_name: string;
  created_at: string;
};

export type LeadDetail = { lead: Lead; activities: LeadActivity[] };

export type LeadListResponse = {
  leads: Lead[];
  /** Stage counts ignore the stage filter, so the chips keep showing where the
   *  whole pipeline sits even while one stage is selected. */
  counts: Record<LeadStage, number>;
};

export type LeadInput = {
  cafe_name: string;
  contact_name?: string;
  email?: string | null;
  phone?: string;
  source?: AcquisitionSource;
  desired_plan?: string;
  expected_seats?: number | null;
  message?: string;
  notes?: string;
  owner_person_id?: string | null;
  next_follow_up_at?: string | null;
  stage?: LeadStage;
  lost_reason?: string;
};

export type LeadActivityInput = {
  kind: LeadActivityKind;
  body: string;
  occurred_at?: string;
  next_follow_up_at?: string | null;
};

export type LeadFilters = {
  stage?: LeadStage[];
  source?: AcquisitionSource;
  owner_person_id?: string;
  due?: 'overdue' | 'today' | 'week';
  q?: string;
  include_closed?: boolean;
};

export type PlatformAdminEntry = { user_id: string; email: string; name: string; source: string; created_at: string };

export type PlatformAuditEvent = {
  actor_email: string;
  action: string;
  tenant_id?: string;
  tenant_slug?: string;
  target_id: string;
  summary: string;
  created_at: string;
};
