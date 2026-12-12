/**
 * "Already on your books?" — typing a name that matches an existing credit
 * account surfaces it, and picking it opens that account instead of creating a
 * duplicate that would split the debt across two ledgers.
 */
import { screen, userEvent, waitFor } from '@testing-library/react-native';
import { renderWithProviders, mockFetchByPath } from '@/test-utils';
import { useAuthStore } from '@/stores/auth';
import { useTenantStore } from '@/stores/tenant';
import { NewHouseTabSheet } from '../NewHouseTabSheet';

jest.mock('@/lib/toast', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const tab = (over: Record<string, unknown>) => ({
  notes: '',
  contact_phone: '',
  is_active: true,
  charged_cents: 0,
  settled_cents: 0,
  written_off_cents: 0,
  balance_cents: 0,
  open_charge_count: 0,
  created_at: '2026-01-01T00:00:00Z',
  ...over,
});

let created: unknown[];

beforeEach(() => {
  created = [];
  useAuthStore.setState({ hydrated: true, hasSession: true });
  useTenantStore.getState().setActive({ slug: 'sahan', id: 't1', name: 'Sahan Cafe' });
  mockFetchByPath({
    '/v1/house-tabs': (body) => {
      if (body) {
        created.push(body);
        return { json: tab({ id: 'new', name: 'x' }) };
      }
      return {
        json: {
          house_tabs: [
            tab({ id: 'ram', name: 'Ram Bahadur', contact_phone: '9812345678', balance_cents: 50000 }),
            tab({ id: 'old', name: 'Ramesh', is_active: false }),
            tab({ id: 'sita', name: 'Sita' }),
          ],
        },
      };
    },
  });
});

afterEach(() => {
  (globalThis.fetch as jest.Mock)?.mockRestore?.();
});

it('suggests matching accounts, archived ones included, and opens the one picked', async () => {
  const user = userEvent.setup();
  const onPick = jest.fn();
  const onClose = jest.fn();
  await renderWithProviders(<NewHouseTabSheet open onClose={onClose} onPickExisting={onPick} />);

  expect(screen.queryByTestId('existing-credit-hint')).toBeNull();
  await user.type(screen.getByLabelText('new-house-tab-name'), 'ram');

  await waitFor(() => expect(screen.getByTestId('existing-credit-hint')).toBeOnTheScreen());
  expect(screen.getByLabelText('existing-credit-ram')).toBeOnTheScreen();
  expect(screen.getByLabelText('existing-credit-old')).toBeOnTheScreen();
  expect(screen.getByText(/ARCHIVED/)).toBeOnTheScreen();
  expect(screen.queryByLabelText('existing-credit-sita')).toBeNull();

  await user.press(screen.getByLabelText('existing-credit-ram'));
  expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: 'ram' }));
  expect(created).toEqual([]); // nothing was created
});

it('flags the same phone even under a different name', async () => {
  const user = userEvent.setup();
  await renderWithProviders(<NewHouseTabSheet open onClose={() => {}} onPickExisting={() => {}} />);
  await user.type(screen.getByLabelText('new-house-tab-name'), 'Hari');
  await user.type(screen.getByLabelText('new-house-tab-phone'), '981-234-5678');
  await waitFor(() => expect(screen.getByText(/SAME PHONE/)).toBeOnTheScreen());
});

it('never blocks creating an account with a matching name', async () => {
  const user = userEvent.setup();
  await renderWithProviders(<NewHouseTabSheet open onClose={() => {}} onPickExisting={() => {}} />);
  await user.type(screen.getByLabelText('new-house-tab-name'), 'Ram');
  await user.type(screen.getByLabelText('new-house-tab-phone'), '9800000002');
  await waitFor(() => expect(screen.getByTestId('existing-credit-hint')).toBeOnTheScreen());
  await user.press(screen.getByText('Create'));
  await waitFor(() => expect(created).toHaveLength(1));
});
