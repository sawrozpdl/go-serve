import { test, expect } from '@playwright/test';

import { sql } from '../bootstrap';

// A guest's whole visit through the real screens: set up a room, check in, order
// food from the floor, charge it to the room, add a night, check out. The money
// is then read from the DATABASE, not from the page that just wrote it.

const CAFE_SLUG = process.env.E2E_CAFE_SLUG ?? 'sahan';
const tenant = `(SELECT id FROM tenants WHERE slug = '${CAFE_SLUG}')`;
const ROOM = 'E2E 7';
const GUEST = 'E2E Guest';
const inRoom = `SELECT id FROM stays WHERE guest_name = '${GUEST}'`;
let overrides = '';

test.beforeAll(() => {
  overrides = sql(`SELECT feature_overrides FROM tenants WHERE slug = '${CAFE_SLUG}';`);
  sql(`UPDATE tenants SET feature_overrides = '{"grant":["stays"]}' WHERE slug = '${CAFE_SLUG}';`);
});

test.afterAll(() => {
  sql(`CREATE TEMP TABLE gone AS SELECT id, house_tab_id FROM stays WHERE guest_name = '${GUEST}' AND tenant_id = ${tenant};
       DELETE FROM house_tab_settlements WHERE house_tab_id IN (SELECT house_tab_id FROM gone);
       DELETE FROM orders WHERE stay_id IN (SELECT id FROM gone);
       DELETE FROM house_tabs WHERE id IN (SELECT house_tab_id FROM gone);
       DELETE FROM stay_rooms WHERE name = '${ROOM}' AND tenant_id = ${tenant};
       UPDATE tenants SET feature_overrides = '${overrides}' WHERE slug = '${CAFE_SLUG}';`.replace(/\s+/g, ' '));
});

test('a guest checks in, eats, sleeps and pays one bill', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto('/admin/stays');
  await page.getByRole('button', { name: /set up rooms/i }).click();
  await page.getByLabel('Name or number').fill(ROOM);
  await page.getByLabel('Type').fill('Double');
  await page.getByLabel('Rate a night').fill('2000');
  await page.getByRole('button', { name: 'Add room' }).click();
  await expect(page.getByRole('button', { name: `Edit ${ROOM}` })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: new RegExp(`${ROOM}.*Check in`) }).click();
  await page.getByLabel('Guest name').fill(GUEST);
  await page.getByRole('button', { name: 'Check in', exact: true }).last().click();
  await expect(page.getByText('Nothing on the bill yet.')).toBeVisible();

  // Food, from the floor like any other order.
  await page.goto('/admin/floor');
  const tile = page.getByRole('button', { name: new RegExp(`${ROOM}.*Order to room`) });
  await tile.scrollIntoViewIfNeeded();
  await tile.click();
  await page.getByRole('button', { name: /Steam Momo/ }).first().click();
  await expect(page).toHaveURL(/floor\/[0-9a-f-]{36}/);
  await page.getByRole('button', { name: /send .*to kitchen/i }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: /send/i }).last().click();
  await page.getByRole('button', { name: /settle/i }).last().click();
  await expect(page.getByRole('button', { name: /to the room/ })).toBeVisible();
  await page.getByRole('button', { name: /to the room/ }).click();
  await page.getByRole('button', { name: /close tab/i }).click();
  await expect
    .poll(() => sql(`SELECT count(*) FROM orders WHERE status = 'closed' AND stay_id IN (${inRoom});`))
    .toBe('1');

  await page.goto('/admin/stays');
  await page.getByRole('button', { name: new RegExp(`${ROOM}.*${GUEST}`) }).click();
  await expect(page.getByText(/Steam Momo/)).toBeVisible();
  await page.getByRole('button', { name: /^Add 1 night ·/ }).click();
  await expect(page.getByText(`1× ${ROOM}, night`)).toBeVisible();

  await page.getByRole('button', { name: 'Check out' }).click();
  await page.getByRole('button', { name: 'Cash', exact: true }).click();
  await page.getByRole('button', { name: /and check out/ }).click();
  await expect(page.getByTestId('stay-balance')).toHaveText(/\s0$/);

  // Sales on the two bills = money collected, and the account is put away.
  const [sales, paid, active] = sql(
    `SELECT (SELECT sum(total_cents) FROM orders WHERE status = 'closed' AND stay_id IN (${inRoom})),
            (SELECT sum(amount_cents) FROM house_tab_settlements WHERE house_tab_id IN (SELECT house_tab_id FROM stays WHERE guest_name = '${GUEST}')),
            (SELECT is_active FROM house_tabs WHERE id IN (SELECT house_tab_id FROM stays WHERE guest_name = '${GUEST}'));`.replace(/\s+/g, ' '),
  ).split('|');
  expect(Number(sales)).toBeGreaterThan(200_000);
  expect(paid).toBe(sales);
  expect(active).toBe('f');
  expect(errors).toEqual([]);
});

test('without the feature there is no trace of rooms', async ({ page }) => {
  sql(`UPDATE tenants SET feature_overrides = '{}' WHERE slug = '${CAFE_SLUG}';`);
  const asked: string[] = [];
  page.on('request', (r) => r.url().includes('/v1/stays') && asked.push(r.url()));
  await page.goto('/admin/floor');
  await expect(page.getByRole('button', { name: /new takeaway/i })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Stays' })).toHaveCount(0);
  await expect(page.getByText(/occupied$/)).toHaveCount(0);
  expect(asked).toEqual([]);
});
