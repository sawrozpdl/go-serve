import { screen, waitFor } from '@testing-library/react-native';
import { renderWithProviders, mockFetchByPath } from '@/test-utils';
import { useAuthStore } from '@/stores/auth';
import { useTenantStore } from '@/stores/tenant';

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
  Redirect: () => null,
}));

// eslint-disable-next-line import/first -- import screen after jest.mock()
import Dashboard from '../index';

// GitHub #32 on the phone: the chart names the span it draws and shows the
// server's average over every bar — including the single bar of the 1st.

function dashboardJson(daily: { day: string; sales_cents: number }[], avg: number) {
  return {
    range: 'today',
    from: '',
    to: '',
    timezone: 'Asia/Kathmandu',
    kpis: {
      sales_cents: 0,
      tab_cents: 0,
      credit_collected_cents: 0,
      tax_cents: 0,
      service_cents: 0,
      order_count: 0,
      avg_ticket_cents: 0,
      expenses_cents: 0,
      net_cents: 0,
      void_count: 0,
      discount_cents: 0,
    },
    daily,
    daily_avg_cents: avg,
    daily_days: daily.length,
    top_sellers: [],
    slow_movers: [],
    payment_mix: { cash_cents: 0, bank_cents: 0, online_cents: 0 },
    tab_breakdown: [],
    credit_collected_breakdown: [],
  };
}

function mount(json: Record<string, unknown>) {
  mockFetchByPath({
    '/v1/me': () => ({
      json: {
        user_id: 'u',
        email: 'a@b.c',
        name: 'A',
        active_permissions: ['report:read'],
        memberships: [],
      },
    }),
    '/v1/reports/dashboard': () => ({ json }),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  useAuthStore.setState({ hydrated: true, hasSession: true });
  useTenantStore.getState().setActive({ slug: 'sahan', id: 't1', name: 'Sahan Cafe' });
});

afterEach(() => {
  (globalThis.fetch as jest.Mock)?.mockRestore?.();
});

describe('Dashboard — daily sales (#32)', () => {
  it('labels month to date and prints the server average', async () => {
    const daily = [
      { day: '2026-09-01', sales_cents: 900000 },
      { day: '2026-09-02', sales_cents: 0 },
      { day: '2026-09-03', sales_cents: 300000 },
    ];
    mount(dashboardJson(daily, 400000));
    await renderWithProviders(<Dashboard />);

    await waitFor(() => expect(screen.getByLabelText('daily-sales-period')).toHaveTextContent('Sep 1 – Sep 3'));
    expect(screen.getByLabelText('daily-sales-avg')).toHaveTextContent(/avg .*4,000.*\/day/);
    expect(screen.getByText(/over 3 days/)).toBeOnTheScreen();
  });

  it('still draws the chart on the 1st, when it is a single bar', async () => {
    mount(dashboardJson([{ day: '2026-10-01', sales_cents: 1250000 }], 1250000));
    await renderWithProviders(<Dashboard />);

    await waitFor(() => expect(screen.getByLabelText('daily-sales-period')).toHaveTextContent('Oct 1'));
    expect(screen.getByLabelText('daily-sales-avg')).toHaveTextContent(/12,500/);
    expect(screen.getByText(/over 1 day/)).toBeOnTheScreen();
  });
});
