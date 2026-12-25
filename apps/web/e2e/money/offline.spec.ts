import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { API_URL, sql } from '../bootstrap';

// The connection goes while a waiter is taking an order. What matters is the end
// state in the DATABASE: every line exactly once, and the kitchen told once.
//
// Two different failures, because they reach the app differently:
//   wifi off      — the browser knows it is offline (TanStack used to hold the
//                   change in memory, where a reload lost it)
//   internet down — the browser thinks it is online until a request fails (the
//                   change that found out used to be thrown away)

const here = path.dirname(fileURLToPath(import.meta.url));

function token(): string {
  const state = JSON.parse(fs.readFileSync(path.join(here, '..', '.auth', 'cafe.json'), 'utf8'));
  const auth = state.origins[0].localStorage.find((e: { name: string }) => e.name === 'cafe-auth');
  return JSON.parse(auth.value).state.accessToken;
}

const CAFE_SLUG = process.env.E2E_CAFE_SLUG ?? 'sahan';
let orderId = '';

test.beforeEach(async () => {
  const res = await fetch(`${API_URL}/v1/orders`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token()}`,
      'X-Tenant-ID': CAFE_SLUG,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ table_label: 'E2E offline' }),
  });
  expect(res.ok, await res.clone().text()).toBeTruthy();
  orderId = ((await res.json()) as { id: string }).id;
});

test.afterEach(() => {
  sql(`DELETE FROM order_items WHERE order_id = '${orderId}'; DELETE FROM orders WHERE id = '${orderId}';`);
});

const lines = () =>
  sql(
    `SELECT string_agg(menu_item_name || ' x' || qty::float || ' ' || (sent_to_kitchen_at IS NOT NULL), ', ' ORDER BY menu_item_name)
       FROM order_items WHERE order_id = '${orderId}' AND voided_at IS NULL;`.replace(/\s+/g, ' '),
  );

const queued = (page: Page) =>
  page.evaluate(() => {
    const raw = localStorage.getItem('cafe-offline-queue');
    return raw ? (JSON.parse(raw).state.ops as { kind: string }[]).map((o) => o.kind) : [];
  });

async function openTab(page: Page) {
  await page.goto(`/admin/floor/${orderId}`);
  await expect(page.getByRole('button', { name: /Steam Momo/ }).first()).toBeVisible();
}
const add = (page: Page, name: string) =>
  page.getByRole('button', { name: new RegExp(name) }).first().click();

async function sendToKitchen(page: Page) {
  await page.getByRole('button', { name: /send .*to kitchen/i }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: /send/i }).last().click();
}

test('wifi off: lines are queued, survive, and arrive exactly once', async ({ page, context }) => {
  await openTab(page);
  await add(page, 'Steam Momo');
  await expect.poll(lines).toBe('Steam Momo x1 false');

  await context.setOffline(true);
  await add(page, 'Chowmein');
  await expect.poll(() => queued(page)).toEqual(['add_items']);
  await sendToKitchen(page);
  await expect.poll(() => queued(page)).toEqual(['add_items', 'send_kitchen']);
  await expect(page.getByText(/waiting to send/i).first()).toBeVisible();
  expect(lines()).toBe('Steam Momo x1 false'); // nothing slipped out

  await context.setOffline(false);
  await expect.poll(() => queued(page), { timeout: 40_000 }).toEqual([]);
  expect(lines()).toBe('Chowmein x1 true, Steam Momo x1 true');
});

test('internet down: nothing is lost across a reload', async ({ page }) => {
  await openTab(page);
  await page.route(/\/(v1|auth)\//, (r) => r.abort());
  await add(page, 'Steam Momo'); // this one discovers the connection is gone
  await expect.poll(() => queued(page)).toEqual(['add_items']);
  await add(page, 'Chowmein');
  await expect.poll(() => queued(page)).toEqual(['add_items', 'add_items']);

  await page.reload(); // still down
  await expect.poll(() => queued(page)).toEqual(['add_items', 'add_items']);

  await page.unroute(/\/(v1|auth)\//);
  await page.reload();
  await expect.poll(() => queued(page), { timeout: 40_000 }).toEqual([]);
  expect(lines()).toBe('Chowmein x1 false, Steam Momo x1 false');
});
