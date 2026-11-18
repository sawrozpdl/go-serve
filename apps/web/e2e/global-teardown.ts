import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ADMIN_EMAIL, E2E_PREFIX, sql } from './bootstrap';

const here = path.dirname(fileURLToPath(import.meta.url));

// Purge everything the E2E run created so the dev DB stays clean:
//   - the seeded throwaway tenant (bare row → plain DELETE; tenant_payments
//     cascades) plus any other e2e-* tenants created via the UI (purged via the
//     SECURITY DEFINER helper so provisioned children go too),
//   - e2e* plans,
//   - the admin's test OTP rows.
export default async function teardown() {
  try {
    // Any tenant we created carries the e2e- slug prefix.
    const ids = sql(`SELECT id FROM tenants WHERE slug LIKE '${E2E_PREFIX}-%';`)
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const id of ids) {
      // purge_tenant_data handles both bare and fully-provisioned tenants.
      try {
        sql(`SELECT purge_tenant_data('${id}', ARRAY['everything']);`);
      } catch {
        sql(`DELETE FROM tenants WHERE id = '${id}';`);
      }
    }

    sql(`DELETE FROM plans WHERE key LIKE '${E2E_PREFIX}%';`);
    sql(`DELETE FROM email_otps WHERE email = '${ADMIN_EMAIL.replace(/'/g, "''")}';`);
    // Bug-report specs file reports (titled "E2E …") into an existing tenant, so
    // they aren't covered by the tenant purge above. Attachments cascade.
    sql(`DELETE FROM bug_reports WHERE title LIKE 'E2E %';`);
    // super-money spec: "E2E …" registry people and everything that
    // RESTRICT-references them, plus the unowned bank/wallet expenses it made.
    sql(`DELETE FROM platform_capital_entries WHERE person_id IN (SELECT id FROM platform_people WHERE name LIKE 'E2E %');`);
    sql(`DELETE FROM platform_cash_entries WHERE expense_id IN (SELECT id FROM platform_expenses WHERE vendor LIKE 'E2E %');`);
    sql(`DELETE FROM platform_expenses WHERE vendor LIKE 'E2E %' OR paid_by_person_id IN (SELECT id FROM platform_people WHERE name LIKE 'E2E %');`);
    // Hardware (0099): "E2E …" products and every purchase, sale and custody
    // row hanging off them. Custody first — it RESTRICT-references both.
    sql(`DELETE FROM platform_cash_entries WHERE stock_purchase_id IN (SELECT sp.id FROM platform_stock_purchases sp JOIN platform_products p ON p.id = sp.product_id WHERE p.name LIKE 'E2E %') OR hardware_sale_id IN (SELECT hs.id FROM platform_hardware_sales hs JOIN platform_products p ON p.id = hs.product_id WHERE p.name LIKE 'E2E %');`);
    sql(`DELETE FROM platform_hardware_sales WHERE product_id IN (SELECT id FROM platform_products WHERE name LIKE 'E2E %');`);
    sql(`DELETE FROM platform_stock_purchases WHERE product_id IN (SELECT id FROM platform_products WHERE name LIKE 'E2E %');`);
    sql(`DELETE FROM platform_products WHERE name LIKE 'E2E %';`);
    sql(`DELETE FROM platform_people WHERE name LIKE 'E2E %';`);

    const fixtures = path.join(here, '.auth', 'fixtures.json');
    if (fs.existsSync(fixtures)) fs.rmSync(fixtures);
    // eslint-disable-next-line no-console
    console.log(`E2E teardown: purged ${ids.length} tenant(s) + e2e plans + test OTPs.`);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('E2E teardown failed (manual cleanup may be needed):', err);
  }
}
