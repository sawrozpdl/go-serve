/**
 * Centralized query keys. These MUST match web's literal key shapes so the
 * WebSocket → invalidation mapping (mapEventToInvalidations, from api-types)
 * prefix-matches them. Add keys here as milestones introduce them.
 */
export const qk = {
  authConfig: ['auth-config'] as const,
  me: (slug?: string) => ['me', slug ?? null] as const,

  tenantSettings: (slug: string) => ['tenant-settings', slug] as const,

  // POS / operational — keep in sync with web's WS invalidation prefixes.
  menuCategories: (slug: string) => ['menu-categories', slug] as const,
  menuItems: (slug: string) => ['menu-items', slug] as const,
  modifierGroups: (slug: string) => ['modifier-groups', slug] as const,
  menuItemLinks: (slug: string, id: string) => ['menu-item-links', slug, id] as const,
  popularItems: (slug: string) => ['menu-popular', slug] as const,
  tables: (slug: string) => ['tables', slug] as const,
  outlets: (slug: string) => ['outlets', slug] as const,
  orders: (slug: string, status?: string) => ['orders', slug, status ?? 'open'] as const,
  order: (slug: string, orderId: string) => ['order', slug, orderId] as const,
  orderQuote: (slug: string, orderId: string) => ['order-quote', slug, orderId] as const,
  orderPayments: (slug: string, orderId: string) => ['order-payments', slug, orderId] as const,
  orderAdjustments: (slug: string, orderId: string) => ['order-adjustments', slug, orderId] as const,
  houseTabs: (slug: string) => ['house-tabs', slug] as const,
  houseTab: (slug: string, id: string) => ['house-tab', slug, id] as const,
  /** Rooms and guests (0110). Prefix; 'rooms' | 'active' follow. */
  stays: (slug: string) => ['stays', slug] as const,
  stay: (slug: string, id: string) => ['stay', slug, id] as const,
  kitchenTickets: (slug: string) => ['kitchen-tickets', slug] as const,
  currentShift: (slug: string) => ['current-shift', slug] as const,
  inventory: (slug: string) => ['inventory', slug] as const,
  inventoryMovements: (slug: string, id: string) => ['inventory-movements', slug, id] as const,
  packRules: (slug: string, id: string) => ['pack-rules', slug, id] as const,

  // Finance / shift / reports (M8).
  shifts: (slug: string) => ['shifts', slug] as const,
  cashDrops: (slug: string, shiftId: string) => ['cash-drops', slug, shiftId] as const,
  shiftPayments: (slug: string, shiftId: string) => ['shift-payments', slug, shiftId] as const,
  /** Prefix — every shift's payment list, when the shift id isn't in hand. */
  shiftPaymentsAll: (slug: string) => ['shift-payments', slug] as const,
  expenses: (slug: string) => ['expenses', slug] as const,
  expenseCategories: (slug: string) => ['expense-categories', slug] as const,
  expenseVendors: (slug: string) => ['expense-vendors', slug] as const,
  /** Read-only cafe finance, for the expense paid-from picker only. */
  cafeOwners: (slug: string) => ['cafe-owners', slug] as const,
  ownerCash: (slug: string) => ['owner-cash', slug] as const,
  cafeBalance: (slug: string) => ['cafe-balance', slug] as const,
  reportsDashboard: (slug: string, range: string) => ['reports-dashboard', slug, range] as const,
  reportsMovers: (slug: string, key: string) => ['reports-movers', slug, key] as const,
  // Multi-branch (0088) — anchored on the active branch's slug, like web.
  businessBranches: (slug: string) => ['business-branches', slug] as const,
  businessDashboard: (slug: string, range: string) => ['business-dashboard', slug, `range=${range}`] as const,
  businessMovers: (slug: string, key: string) => ['business-movers', slug, key] as const,
  businessCredit: (slug: string, phone: string) => ['business-credit', slug, phone] as const,
  stockTransfers: (slug: string) => ['stock-transfers', slug] as const,
  orderHistory: (slug: string, date: string) => ['order-history', slug, date] as const,
  /** Prefix — every day's history, when the day isn't in hand. */
  orderHistoryAll: (slug: string) => ['order-history', slug] as const,
} as const;
