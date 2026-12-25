# Production-Readiness Audit Backlog

Deep audit (2026-06-10) across UI consistency, security, UX/tablet ergonomics, and
production gaps. Check items off as they land; one commit per workstream.

Verified non-issues (no action): `apps/api/.env` is gitignored and was never
committed; the JWT dev-key fallback is rejected in prod by `config.Load`
(`SESSION_SECRET` ≥ 32 bytes enforced); OTP login uses crypto/rand +
constant-time compare + layered rate limits; refresh-token rotation has replay
detection; staff documents are private with an RBAC-gated proxy. Local `.env`
holds real prod creds (SendGrid/S3/Google) — rotate opportunistically.

## Workstream 1 — Backend security hardening

- [x] Rate-limit `/ws` (`internal/httpx/router.go` ~81) — unthrottled connection DoS vector
- [x] Rate-limit `/me/export` (10/hr) and `DELETE /me` (5/hr) (`router.go` ~200)
- [x] S3 private-by-default: invert `PutOpts.Private` → `Public` (`internal/storage/s3.go:76`); update logo/menu-image call sites
- [x] Explicit `tenant_id` filter on invites list (`internal/api/invites.go:36`) — defense-in-depth atop RLS
- [x] Sanitize 5xx bodies in prod (no `err.Error()` passthrough); slog the real error
- [x] `InvalidateTenantCache(slug)` on suspend/delete (`internal/tenant/middleware.go`); `tokenVersionCacheTTL` 60s → 10s (`internal/auth/session.go:170`)
- [x] Audit log pagination — replace hardcoded `LIMIT 200` with cursor/offset (`internal/api/audit.go`)
- [x] Reject `CORS_ORIGINS=*` in prod at `config.Load`
- [x] QR modal: render SVG via DOM/canvas instead of `dangerouslySetInnerHTML` (`apps/web/src/components/PublicMenuShareModal.tsx:125`)

## Workstream 2 — UX states (errors, loading, undo, focus)

- [x] New `<ErrorState>` (icon + message + retry); add `isError` branch to all ~15 data pages (silent blank panels today, e.g. `ExpensesPage.tsx:73`, `OwnersPage.tsx:146`)
- [x] New `<LoadingState>` spinner; replace `empty-state Loading…` pattern (~15 sites)
- [x] Undo toast (5s) for pre-kitchen line void (`TabPage.tsx:459`) and payment removal (`SettleModal.tsx:397`)
- [x] Replace native `alert()` at `TabPage.tsx:442` with toast/useConfirm
- [x] Focus trap + focus restore in shared `Modal.tsx`
- [x] Per-page `document.title` via `PageShell`
- [x] Dedicated 404 page (replace silent redirect, `App.tsx:124`)
- [x] `ErrorBoundary` around route outlet in `AdminShell` (page crash ≠ app crash)

## Workstream 3 — Tablet & touch (768–1024px)

- [x] 40px min touch targets at ≤1024px: `.btn.icon`, `.line-qty button`, row actions (`admin.css` ~429)
- [x] Persistent icon-rail sidebar (~72px) for tablet landscape instead of off-canvas drawer (`admin.css` ~3789)
- [x] TabPage: keep menu + cart side-by-side down to ~768px landscape (`admin.css` ~3971); note-indicator dot on lines with notes; bigger +/- at tablet widths
- [x] Floor grid 768–1024px rule `minmax(140px, 1fr)` (`admin.css` ~4162)
- [x] Table `overflow-x: auto` extended from ≤720px to ≤1024px (`admin.css` ~4220)
- [x] Explicit `:active` touch feedback on chips / menu cards / floor tiles; verify `[data-tip]` inert under `(hover: none)`
- [x] Settle amount input `scrollIntoView` on focus (`SettleModal.tsx:489`)

## Workstream 4 — Design-token discipline

- [x] Sweep inline literals → tokens (~50 spacing, ~100 color, ~80 font-size). Worst: `OwnersPage`, `ExpensesPage`, `AccountsPage`, `PickWorkspace`, `Login`
- [x] Add `--text-xs/--text-sm/--text-md` font-size tokens to `packages/design-tokens/src/tokens.css`
- [x] Add z-index tokens (`--z-scrim/--z-modal/--z-drawer`); fix OwnersPage drawer (59/60) vs `.scrim` (1000)
- [x] Extract shared `<Drawer>` from OwnersPage inline `<style>`; move `PublicMenuShareModal` CSS string into admin.css with tokens
- [x] Wrap stray label+input pairs in `.field`; errors via `.field-error` + `aria-invalid`
- [x] `width`/`height` attrs on public-menu images for CLS (`MenuPublicPage.tsx:177,211`)

## Workstream 5 — Accessibility & small correctness

- [x] `onKeyDown` Enter/Space on `role="button"` divs (`OwnersPage` owner-card; check `MenuPage`)
- [x] `aria-label` on menu-grid cards ("Add {item}") and floor-tile capacity icons
- [x] `React.memo` on `LineRow` (`TabPage.tsx:635`)
- [x] Currency name from tenant settings instead of hardcoded "Nepalese Rupees (NPR)" (`MenuPublicPage.tsx:256`); VAT/SC checkout note driven by tenant settings (`TabPage.tsx:489,505`)
- [ ] (Future) tenant-configurable discount reasons (`SettleModal.tsx:22`) — deliberate defer

## Workstream 6 — Offline mode / PWA

- [x] **Phase A**: vite-plugin-pwa shell + manifest/icons; TanStack query persistence to IDB (allowlisted keys — no staff/finance data on disk); connectivity store + banner; tri-state `refreshTokens` (network failure ≠ logout); `RequireAuth` offline fix; SW update prompt
- [x] **Phase B**: `AddOrderItems` idempotent via client UUIDs + `ON CONFLICT DO NOTHING`; void returns 204 when already voided; persisted FIFO-per-tab mutation queue; settle/discount/move/cancel blocked offline; pending-sync glyphs
- [x] **Phase C**: SyncReviewTray — failed replays surfaced with Discard / Re-apply, never silently dropped

## Workstream 7 — Observability / alerting

Reusable `internal/alert` package (Slack/webhook `Notifier` + `Fire` one-liner, per-event
throttle) + CloudWatch→SNS backstop (`infra/aws/setup-alerts.sh`). Motivated by the invisible
OTP-send failure. Adding an alert to a swallow site is now one line: `alert.Fire(ctx, level, "event", err, …)`.

- [x] `alert` package + config (`ALERT_WEBHOOK_URL`, `ALERT_THROTTLE`) + wired in `main.go`
- [x] Wired: `otp.send_failed`/`send_panic`/`no_mailer_configured` + OTP rate-limit fail-open; `shift_summary.send_failed`/`panic`
- [x] Custom `recoverer` (structured `http.panic` + stack) replaces chi's stderr dump; single 5xx alert path in `slogRequest`
- [x] CloudWatch metric filters + SNS email alarms (`setup-alerts.sh`)
- [x] **Second wave**, done 2026-12-25 (each a one-line `alert.Fire`): `roles.go` swallowed `audit.Log` (148/201/239) — also make non-silent like other call sites; super `logPlatform` discarded error (`super/tenants.go:493`); legacy `auditEvent` silent insert (`audit_helper.go:14`)
- [x] S3 orphan-blob cleanup failures now raise `storage.blob_orphaned` (2026-12-25)
- [x] WS backpressure client drops now raise `ws.backpressure_drop` (2026-12-25)
- [x] `billing.NotifyAttention` was a placeholder for the nightly digest, which exists (`jobs/digest.go`)

## Workstream 8 — Money accuracy (2026-07-25)

Deep audit of every money path after a café reported "credit settlement counted
as new sales". The ledger was right; the reporting and labelling were not. Landed
as one commit per phase on `fix-credit-collections-not-sales`.

- [x] **P0 — integrity holes.** `VoidOrderItem` had no order-status guard and
      ignored the `{id}` in its own route, so a line could be voided on a CLOSED
      order (desyncing the frozen total forever) or through another order's URL.
      `CancelOrder` allowed cancelling an order with payments (cash with no sale
      behind it). `DeletePayment` worked across a closed shift, invalidating a
      signed-off reconciliation. `DeleteStaffPay` soft-deleted payroll BEFORE a
      reversal that legitimately 409s — and the tx layer commits on 4xx, so the
      refusal committed a half-reversal. Credit settlements were INSERT-only with
      `amount > 0`, so a mis-entry could never be corrected (migration 0054 adds
      reversal rows + `FOR UPDATE`; `RecordPayment`/`CloseOrder` take the same
      lock so concurrent settles can't overpay an order into an unclosable
      state). `owner_ledger` corrections were a no-op for investments/payouts and
      *inverted* for repayments (5 queries missing `is_correction`).
      `paid_from='owner'` expenses debited a cafe account that never paid out
      while also booking a loan. Transfer fees left the drawer and the cash
      bucket disagreeing.
- [x] **P1 — CI actually runs the money tests.** The workflow had no Postgres, so
      ~1250 integration tests skipped and CI was green while asserting nothing.
      `REQUIRE_DB=1` now makes a skipped DB suite a hard failure.
- [x] **P2 — one revenue basis.** Profit is computed on NET REVENUE
      (`total − VAT`, net of discounts, service charge included). The old item
      basis survives as `item_sales_cents`, labelled "menu item sales". Per
      category, each order's discount/service/VAT is allocated with
      largest-remainder so rows sum EXACTLY. `internal/api/money.go` holds the
      vocabulary and the primitives.
- [x] **P3 — one window convention.** Shift summary mixed populations (sales by
      `closed_at`, on-tab by `shift_id`) and could report negative "Received";
      heatmap bucketed `opened_at` while filtering `closed_at`; table mix dropped
      take-away and retired-table revenue; `ListExpenses` windowed in the
      DATABASE's timezone (invisible in dev, wrong in prod); `qty_30d` was
      all-time; `range=all` was clamped to 14 days. Migration 0055 indexes the
      sales window (13 vs 1386 buffers at 60k orders).
      **Found here:** `buildShiftSummary` still selected `tenant_members.role`,
      removed by migration 0019 — so shift-close emails had been silently dead
      for every tenant, hidden by a savepoint + warning log.
- [x] **P4 — invariants, in CI and on production.** `money_invariants_test.go`
      asserts that handlers AGREE (sales across three endpoints, category net
      revenue summing exactly, accounts vs cafe balance, drawer vs expected cash,
      reversal symmetry, local-midnight boundaries). It immediately caught the
      Accounts bank card disagreeing with the Balance bank tile by every
      owner-cash deposit — five copied formulas are now one `loadAccountBucket`.
      `GET /super/accuracy-check` (migration 0056) runs nine row-level identities
      against live rows.
- [x] **P5 — one vocabulary, arithmetic shown inline.** `<FormulaHint>` renders
      the actual sum behind a figure with the tenant's own numbers (and shouts if
      the terms don't add up to it). New explainers for the whole shift/drawer and
      accounts domains. Fixed labels: Profitability's "Sales"/"Revenue" for one
      value and `COGS (allocated)` for direct+allocated, Owners' double-counted
      "Net profit (lifetime)", Dashboard's "Tax collected" that included service
      charge, the Accounts drawer-vs-ledger duality. Dashboard gained a
      reconciliation strip where the day's money visibly adds up.

- [x] **P6 — end to end.** Two layers on top of the handler suite, because both
      "is the endpoint mounted with its guard" and "does the screen say what the
      endpoint returned" are invisible from inside a handler.
      `apps/api/test/e2e` boots the real router on `httptest`, logs in through
      `/auth/dev-login` and behaves like the SPA: access (tokens, token_version,
      cross-cafe, roles both ways, write lock, expired trial, feature gate,
      `/v1/super`), a full money journey (quote → part cash / part credit → close
      → Dashboard/History/Profitability/Accounts/cafe-balance must agree → collect
      the credit → reverse it → close the shift), the net-revenue identity in all
      three VAT modes with a half portion, and the edges: four genuinely
      concurrent requests where only one may win (settle, collect, shift open,
      reverse), refusals that protect closed books, local-midnight boundaries, a
      non-server timezone, a retried void. Every money test ends by running
      `platform_accuracy_check` over its own tenant and requiring silence.
      **Found here:** booting the router on `DATABASE_URL` (superuser, BYPASSRLS)
      silently disables every tenant boundary — reports aggregated the whole
      database and "expected cash" picked up another cafe's open shift. The
      harness runs the router on `APP_DATABASE_URL` like production.
      `apps/web/e2e/money/*` drives the screens in a browser as the owner of the
      seeded `sahan` cafe: every "How X is calculated" popover on every money
      screen must add up (`FormulaHint` renders `.formula__mismatch` when it
      doesn't), the reconciliation strip's rows must sum, History's day panel must
      equal the Dashboard's Sales, and collecting credit through the real form must
      not move Sales. Browser specs are LOCAL ONLY by decision (they read
      `make seed` data): `pnpm --filter @cafe-mgmt/web test:e2e:money`, or
      `make e2e-api` for the Go layer (which CI runs as part of `go test ./...`).
- [x] **P6b — seed shaped like production.** `cmd/seed` builds six cafes: one busy
      (90 days, exclusive VAT + service, discounts, half portions, voids, credit,
      variances, transfers with fees), one inclusive-VAT, one no-VAT, one empty,
      one mid-shift, and one deliberately broken that `/super/accuracy-check` must
      light up on — asserted by the seeder itself, so a check that goes blind fails
      `make seed` instead of quietly passing.
      **Found here:** seeded cafes had no `plan_id`, so every feature-gated route
      (Profitability, Credit, Owners, analytics) 403'd `plan_upgrade_required` —
      the demo looked broken rather than unpaid. Blueprints now carry a plan and
      are paid through next month, except the `trial` one which keeps a live trial
      window on purpose.
- [x] **P6c — settlement reversal reached the UI.** Migration 0054 added the
      correction path in P0 but nothing on the web could call it. The Credit
      account modal now lists collections with a Reverse action (reason required,
      shown inline with its consequence), keeps the reversed row struck through
      with its reason, and invalidates balances/drawer/day-figures on success.

### Deliberately deferred

- **DB CHECK constraints** for `payments.method='house_tab' ⇒ house_tab_id`,
  `method='cash' ⇒ shift_id`, and `house_tab_settlements.payment_method <>
  'house_tab'`. The handlers enforce all three; `/super/accuracy-check` catches
  any row that gets in another way. Adding the constraints needs a data audit of
  legacy rows first — the check reports exactly which.
- **`shift_id IS NULL` cash settlements** still enter the cash ledger but no
  drawer count (`computeDrawer` filters on the open shift). Not "fixed" on
  purpose: after a close the drawer falls back to `closing_count_cents`, so
  adding uncounted inflows would corrupt the variance baseline. The check surfaces
  them; the dev database has two such rows (Rs 56) from seeded history.
- **`owner_ledger.is_opening`** is read by the bank roll-up but written by
  nothing since the go-live wizard was removed — dead filter, harmless.
- **Mobile balance screen.** Mobile still has no cash-position screen, so the
  drawer/bank/online/owner-cash view remains web-only.
- **The bug-report and subscription Playwright specs** were already failing before
  this workstream (UI drift — e.g. they click a button named "Report a bug" that no
  longer exists). Left alone: they belong to other features, and fixing them here
  would mix unrelated changes into an accuracy commit.
- **`OrderHistoryPage`'s inline summary reducer** is still not extracted for unit
  testing (its mobile twin `summarizeHistory` is tested).

## Workstream 9 — Mobile render performance (2026-07-26)

A café reported More → Menu taking 3–4s to open on 1.0.1, with other screens
"feeling slow" too, and 1.0.0 fine. Measured on-device (release build,
1080×2400, arm64) with `atrace` + `dumpsys gfxinfo` rather than guessed at.

What it was NOT: JS work, layout/measure, view count, or the network. The menu
endpoints return 10KB, and the screen with the MOST view nodes was the fastest.
`atrace` put the whole stall in one frame's `Record View#draw()` — main-thread
display-list recording:

| Screen | icon per row | shadowed Card per row | nodes | worst frame |
| --- | --- | --- | --- | --- |
| Tables | yes | no (one outer Card) | 228 | 113ms |
| Inventory | no | yes (few rows) | 115 | 40–97ms |
| Expenses | no | yes (~6 rows) | 97 | 300ms |
| Menu | yes, **inside** the Card | yes (9 rows) | 190 | **2193ms** |
| Menu, offline (error state, no rows) | — | — | ~20 | 18ms |

- [x] **The cause — software shadows.** RN's new architecture implements
      `shadowRadius`/`shadowOpacity` on Android with a `BlurMaskFilter`, which
      cannot be hardware-accelerated. Every view carrying `theme.elevation.card`
      becomes an offscreen software layer, and every child inside it — including
      `react-native-svg` icons — is then rasterised on the CPU by the main
      thread. Hence the worst case being "an SVG nested in a shadowed card",
      which the menu rows, floor tiles (`TableTile`) and POS grid (`MenuGrid`)
      all are. `theme/shadow.ts` keeps the token on iOS (native, cheap) and
      falls back to the hardware `elevation` step on Android.
- [x] **Regression pinned to 1.0.1.** The Docket redesign (`fcc686e`, `039102e`,
      Jul 2) added the Card primitive and wrapped every list row in one; the
      version bumped Jul 3. 1.0.0 predates it, which is exactly what the café
      observed. Not the React Compiler, and not an RN upgrade (0.86 since M0).
- [x] **Menu catalog virtualized** (FlashList + memoized rows), so opening it no
      longer scales with menu size; items are grouped into a Map once instead of
      an O(categories × items) filter per category.
- [x] **`errorText()`.** The fetch layer throws a plain `ApiError` OBJECT, so the
      `String(q.error)` in 14 screens showed operators a literal
      "[object Object]" — observed on the offline Menu screen.
- [x] **Cached data beats a failed refresh** on the Menu screen (was showing the
      error state over a menu already in cache).

Verified on-device after the fix (same phone, same script, release build
installed over the old one with the managed keystore so the session survived):

| Measurement | before | after |
| --- | --- | --- |
| Menu open, worst frame | 2000–2850ms | **69–77ms** |
| Menu open, `Record View#draw()` | 2192.9ms | **57.6ms** |
| Menu open, `Choreographer#doFrame` | 2222.6ms | **65.9ms** |
| Menu scroll | — | 50th 8ms / 95th 16ms, 5% janky |
| Tables open (control, 1 shadowed card) | 113ms | 113–117ms |
| Inventory open (control) | 40–97ms | 61ms |

The two controls staying flat is the point: the fix moved exactly the screen
with the pathology and nothing else.

Second pass — the remaining audit items:

- [x] **Unbounded lists virtualized** with FlashList + memoized rows:
      `history` (a whole day of closed orders — the largest), `top-sellers`
      (every item that sold in the range), `inventory`, `expenses`,
      `house-tabs`, `super` (the tenant roster). Each keeps its
      loading/error/empty states and now prefers cached data over an error from
      a failed background refresh.
- [x] **The icon strip never scrolled** — a pre-existing 1.0.1 bug found while
      chasing its render cost, not a regression. Inside a gorhom sheet the plain
      RN `ScrollView` loses the horizontal drag to the sheet's content-panning
      gesture, so operators could only ever reach the FIRST 7 of ~50 icons when
      tagging a category/item/table, with no visible symptom. Fixed by using
      gesture-handler's `ScrollView`, which is backed by a native gesture
      handler and composes with the sheet's pan.
- [x] **Icon strip stays un-virtualized, deliberately.** Two attempts were built
      and tested on-device and both broke it: a bare `FlashList` has the same
      swallowed-drag problem, and gorhom's `BottomSheetFlashList` is deprecated
      in v5 and stopped the sheet presenting at all. ~50 chips cost ~120ms once,
      in a sheet the operator opened on purpose. The per-chip component is
      memoized, which was the part worth keeping. This cost was inferred from
      reading code, never seen in a trace — the real win was the shadow fix.
- [x] **Floor traced properly.** It is NOT draw-bound: the worst frame is
      `animation` (61.9ms) during the tab-switch mount, and `Record View#draw()`
      is only 36.5ms. Steady-state scrolling was already fine — 8ms median,
      17ms p95, 7% janky on a 90Hz panel. The earlier "45–55% janky" figure was
      measured over the ~30 frames around the mount, where two long frames
      dominate the percentage; it was never sustained jank. Left the tile grid
      as a `ScrollView` on purpose: table counts are physically bounded and a
      FlashList rewrite would risk the grid layout for no measured gain.
      What DID need fixing: `TableTile`/`TabCard` were unmemoized and the floor
      invalidates orders on every websocket message, so each event re-rendered
      every tile. Both are now `memo`'d, and the parent passes ONE stable
      entity-taking callback (`useCallback`) instead of a fresh arrow per tile —
      without that the memo would never hold.

### Deliberately not done

- **A `limit` on `/v1/orders/history`.** Tempting, and the audit originally
  called for it — but the History screen's summary card derives the day's sales,
  cash/online/credit split and order count from the returned orders
  (`summarizeHistory`). Truncating the list would silently UNDER-REPORT the
  day's takings, which is precisely the class of bug Workstream 8 existed to
  remove. The real defect (mounting every order) is fixed by virtualization;
  the payload for a real day measured 0.3KB on-device at ~12 orders/day. If a
  café ever outgrows this, the fix is a server-computed day summary returned
  alongside a paged list — not a bare `LIMIT`.
- **Virtualizing `team`, `tables`, `outlets`, `sync-review`, `gallery`,
  `dashboard`.** All bounded and small: seat-limited membership, a physical
  table count, 2–5 prep stations, the pending-op queue, six static cards, and a
  fixed set of dashboard tiles. `tables` already uses the cheap shape (ONE
  elevated Card wrapping plain rows). Adding a virtualizer to a 3-item list is
  more code, more nested-scroll risk, and no gain.
- **`Card` shadows on iOS** are still the full triple — correct and cheap there
  (it is the native path). Re-measure per-row cost on a real iPhone before
  shipping to iOS.

## Workstream 10 — Nightly snapshot writes zeros (2026-08-25)

**FIXED 2026-12-25** with option 2 below (counts run per café, with its tenant
context set). Rows written before the fix stay 0: they cannot be rebuilt.

Found while building the insight brief job, and NOT fixed there — it is a
separate bug in separate code, and fixing it changes what the /super console
shows.

**`tenant_health_daily.orders` and `.gross_cents` have always been 0.** On this
database: 3,983 rows for 2026-08-24, none with `orders > 0`, on every day
recorded.

`jobs/snapshot.go`'s top-level query reads `orders`, `shifts` and
`tenant_members` cross-tenant with an explicit `WHERE x.tenant_id = t.id`, on
`r.pool` — which connects as `app_user` (NOBYPASSRLS) with **no** `app.tenant_id`
GUC set. `orders` carries only `orders_isolation`
(`tenant_id = current_tenant_id()`), so every one of those correlated subselects
returns nothing and the counts land as zero. Silently: the run reports success.

The *status* column is fine — `gradeAll` borrows a platform admin's identity and
calls `platform_tenant_usage()`, which is SECURITY DEFINER and self-gates. That
is exactly why the bug is easy to miss: the graded verdict looks right while
every number beside it is zero.

What is affected: the console's 28-day usage trend and sparkline
(`pages/super/tenant/UsageTab.tsx`), and anything else reading those columns.
The digest's WentQuiet/Recovered sections compare `status`, so they still work.

Two ways to fix it, both established in this codebase:

1. A `platform_tenant_daily(day)` SECURITY DEFINER function self-gating on
   `is_platform_admin()`, called with the borrowed identity — mirrors
   `platform_tenant_usage()` exactly.
2. Iterate tenants, one transaction each with `app.tenant_id` set — the
   `insight.WithTenant` / `jobs.(*Runner).withTenant` pattern.

(1) is closer to what is already there. Either way, backfilling history is not
possible for `active_members` (it reads `last_seen_at`, a live value), so the
old rows stay zero and only new ones become correct.

**A borrowed platform-admin identity opens SECURITY DEFINER functions that
self-gate on it. It does NOT open a plain `tenant_id = current_tenant_id()`
policy.** That distinction is what this bug is, and it is worth remembering
before writing the next cross-tenant job.

## Workstream 11 — Reliability pass, Stays and marketing (2026-12-25)

Four stacked branches, each on top of the last: `fix/reliability`, `feat/stays`,
`landing/live-demo`, `marketing/reels`. Merge them in that order.

**Fixed** (details in the commit messages)

- [x] `/ws` was under the 60 s request timeout, so every live screen dropped once a minute; a drop during a broadcast could panic
- [x] Changes to a bill or shift that is being closed at the same moment (row locks, two-transaction tests)
- [x] Half-saved changes after a refusal, because a 4xx still commits
- [x] Order lines lost, hidden or doubled when the connection fails, on web and phone
- [x] Parallel login-code guesses shared one attempt
- [x] The AI assistant connector was sold but had no screen
- [x] Landing claims the product did not meet: unlimited tables, self-serve export, choice of currency, custom domain, API and webhooks, splitting a bill by person

**Added**

- [x] Stays: rooms, guests, orders to a room, nights, one bill at checkout. Feature key `stays`, off by default. Migration 0110

**Before or while deploying**

- [ ] Set `TRUSTED_IP_HEADER=CF-Connecting-IP` on the box, or rate limits keep seeing the proxy's address
- [ ] Set `PUBLIC_API_URL`, or the connector card cannot show a full link
- [ ] The `ird-compliance` branch holds migrations 0100 to 0109. Goose refuses versions older than the newest applied, so once 0110 is live they must be renumbered. Its bill numbers must also be issued in `finishSale`, which now closes both ordinary bills and room nights
- [ ] Decide which plan includes Stays; until then switch it on per café in the super console
- [ ] Try the phone's Stays screens on a real device; they have only been tested in jest

**Backlog, from the market research**

- [ ] Payment proof: a QR payment stays "not verified" until someone confirms the money arrived; shift close lists the rest
- [ ] Split a bill by person or by item, always adding up to the original
- [ ] "We're out of milk": one tap marks everything that uses it as sold out, on the till and the QR menu
- [ ] Kitchen screen: batch counts, late-ticket colours, and what changed on an edited ticket
- [ ] Send receipts and credit reminders through the phone's own share sheet, in Nepali or English
- [ ] Guest QR menu: large text, Nepali labels, search, call the waiter
- [ ] Self-serve export of a café's records. The site now says "ask us", which is a promise to keep by hand until this exists

## Verification gates

- `go test ./... && go vet ./...` green (tenant isolation suite especially)
- `pnpm build` + typecheck clean
- Manual pass at 768/834/1024/1280 both orientations: Floor → Tab → Settle, Expenses, Owners, House Tabs, `/menu/:slug`
- Offline drill: hard reload offline (no /login bounce), >15min offline keeps session, queued ops replay exactly-once, cross-device settle conflict lands in review tray
- `make seed-reset` (self-verifying), then `make e2e-api`, then with the dev stack
  up (`make api-dev` + `make web-dev`): `pnpm --filter @cafe-mgmt/web test:e2e:money`
