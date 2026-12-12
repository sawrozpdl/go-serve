package api

import (
	"context"
	"testing"

	"github.com/google/uuid"
)

// =========================================================================
// MoveOrder { merge_into_order_id } — folding one tab into a specific order.
// Two takeaways have no table to name, so the existing table-merge path could
// never combine them.
// =========================================================================

func mergeBody(dst uuid.UUID) map[string]any {
	return map[string]any{"merge_into_order_id": dst.String()}
}

func orderLabel(fx *fixture, id uuid.UUID) string {
	var s string
	fx.adminScan([]any{&s}, `SELECT table_label FROM orders WHERE id = $1`, id)
	return s
}

func orderType(fx *fixture, id uuid.UUID) string {
	var s string
	fx.adminScan([]any{&s}, `SELECT order_type::text FROM orders WHERE id = $1`, id)
	return s
}

func TestMergeIntoOrder_TakeawayIntoTakeaway(t *testing.T) {
	fx := newTenant(t)
	item := ordSeedActiveItem(fx, "Momo", 25000)

	src := fx.seedOpenOrder(nil)
	srcItem := fx.seedOrderItem(src, item, 2, 25000)
	dst := fx.seedOpenOrder(nil)
	fx.adminExec(`UPDATE orders SET order_type = 'delivery', table_label = 'Sita' WHERE id = $1`, dst)
	fx.adminExec(`UPDATE orders SET order_type = 'takeaway', table_label = 'Ram' WHERE id = $1`, src)

	r := callHandler(t, fx, MoveOrder(testHub()), "POST", "/", mergeBody(dst),
		withParam("id", src.String())).
		expectStatus(200).json()

	if !r["merged"].(bool) || r["order_id"].(string) != dst.String() {
		t.Fatalf("response = %v, want merged into %v", r, dst)
	}
	if fx.orderStatus(src) != "cancelled" {
		t.Fatalf("src status = %q, want cancelled", fx.orderStatus(src))
	}
	var owner uuid.UUID
	fx.adminScan([]any{&owner}, `SELECT order_id FROM order_items WHERE id = $1`, srcItem)
	if owner != dst {
		t.Fatalf("item now on %v, want %v", owner, dst)
	}
	// The destination is the surviving serve: its own name and channel stand.
	if got := orderLabel(fx, dst); got != "Sita" {
		t.Fatalf("dst label = %q, want Sita (kept, not overwritten)", got)
	}
	if got := orderType(fx, dst); got != "delivery" {
		t.Fatalf("dst order_type = %q, want delivery (a merge never changes the channel)", got)
	}
	var note string
	fx.adminScan([]any{&note}, `SELECT notes FROM orders WHERE id = $1`, src)
	if note != "merged into Sita" {
		t.Fatalf("src note = %q", note)
	}
}

func TestMergeIntoOrder_UnnamedDestinationBorrowsSourceName(t *testing.T) {
	fx := newTenant(t)
	src := fx.seedOpenOrder(nil)
	dst := fx.seedOpenOrder(nil)
	fx.adminExec(`UPDATE orders SET table_label = ' Ram ' WHERE id = $1`, src)

	callHandler(t, fx, MoveOrder(testHub()), "POST", "/", mergeBody(dst),
		withParam("id", src.String())).expectStatus(200)

	if got := orderLabel(fx, dst); got != "Ram" {
		t.Fatalf("dst label = %q, want Ram", got)
	}
}

func TestMergeIntoOrder_SeatedTabIntoTakeawayFreesTable(t *testing.T) {
	fx := newTenant(t)
	table := fx.seedTable("T4")
	fx.adminExec(`UPDATE service_tables SET status = 'occupied' WHERE id = $1`, table)
	src := fx.seedOpenOrder(ptrUUID(table))
	dst := fx.seedOpenOrder(nil)

	callHandler(t, fx, MoveOrder(testHub()), "POST", "/", mergeBody(dst),
		withParam("id", src.String())).expectStatus(200)

	if got := fx.tableStatus(table); got != "free" {
		t.Fatalf("table = %q, want free once its tab merged away", got)
	}
	// A seated tab's table name is not a customer's name — don't borrow it.
	if got := orderLabel(fx, dst); got != "" {
		t.Fatalf("dst label = %q, want empty", got)
	}
}

func TestMergeIntoOrder_TakeawayIntoSeatedTab(t *testing.T) {
	fx := newTenant(t)
	table := fx.seedTable("T5")
	fx.adminExec(`UPDATE service_tables SET status = 'occupied' WHERE id = $1`, table)
	dst := fx.seedOpenOrder(ptrUUID(table))
	src := fx.seedOpenOrder(nil)

	callHandler(t, fx, MoveOrder(testHub()), "POST", "/", mergeBody(dst),
		withParam("id", src.String())).expectStatus(200)

	if got := fx.tableStatus(table); got != "occupied" {
		t.Fatalf("destination table = %q, want still occupied", got)
	}
}

func TestMergeIntoOrder_BlockedWithPayments(t *testing.T) {
	fx := newTenant(t)
	src := fx.seedOpenOrder(nil)
	fx.seedPayment(src, "cash", 100, nil)
	dst := fx.seedOpenOrder(nil)

	callHandler(t, fx, MoveOrder(testHub()), "POST", "/", mergeBody(dst),
		withParam("id", src.String())).
		expectErr(409, "settle_before_merge")
	if fx.orderStatus(src) != "open" {
		t.Fatal("a refused merge must leave the source open")
	}
}

func TestMergeIntoOrder_StaffMealRefusedBothWays(t *testing.T) {
	fx := newTenant(t)
	meal := fx.seedOpenOrder(nil)
	fx.adminExec(`UPDATE orders SET is_staff_meal = true WHERE id = $1`, meal)
	guest := fx.seedOpenOrder(nil)

	callHandler(t, fx, MoveOrder(testHub()), "POST", "/", mergeBody(guest),
		withParam("id", meal.String())).
		expectErr(409, "staff_meal_merge")
	callHandler(t, fx, MoveOrder(testHub()), "POST", "/", mergeBody(meal),
		withParam("id", guest.String())).
		expectErr(409, "staff_meal_merge")
}

func TestMoveOrder_StaffMealCannotMergeOntoTable(t *testing.T) {
	// The same guard on the original table path: a staff meal folded into a
	// seated tab would bill the guest for the team's food.
	fx := newTenant(t)
	table := fx.seedTable("T6")
	fx.adminExec(`UPDATE service_tables SET status = 'occupied' WHERE id = $1`, table)
	fx.seedOpenOrder(ptrUUID(table))
	meal := fx.seedOpenOrder(nil)
	fx.adminExec(`UPDATE orders SET is_staff_meal = true WHERE id = $1`, meal)

	callHandler(t, fx, MoveOrder(testHub()), "POST", "/",
		map[string]any{"service_table_id": table.String()},
		withParam("id", meal.String())).
		expectErr(409, "staff_meal_merge")
}

func TestMergeIntoOrder_BadTargets(t *testing.T) {
	fx := newTenant(t)
	src := fx.seedOpenOrder(nil)

	callHandler(t, fx, MoveOrder(testHub()), "POST", "/", mergeBody(src),
		withParam("id", src.String())).
		expectErr(400, "bad_request")

	callHandler(t, fx, MoveOrder(testHub()), "POST", "/", mergeBody(uuid.New()),
		withParam("id", src.String())).
		expectErr(404, "target_not_found")

	closed := fx.seedOpenOrder(nil)
	fx.setOrderStatus(closed, "closed")
	callHandler(t, fx, MoveOrder(testHub()), "POST", "/", mergeBody(closed),
		withParam("id", src.String())).
		expectErr(409, "target_not_open")

	callHandler(t, fx, MoveOrder(testHub()), "POST", "/",
		map[string]any{"merge_into_order_id": closed.String(), "service_table_id": nil},
		withParam("id", src.String())).
		expectErr(400, "bad_request")

	callHandler(t, fx, MoveOrder(testHub()), "POST", "/",
		map[string]any{"merge_into_order_id": "nope"},
		withParam("id", src.String())).
		expectErr(400, "bad_request")
}

func TestMergeIntoOrder_OtherTenantsOrderIsNotFound(t *testing.T) {
	fx := newTenant(t)
	other := newTenant(t)
	src := fx.seedOpenOrder(nil)
	foreign := other.seedOpenOrder(nil)

	callHandler(t, fx, MoveOrder(testHub()), "POST", "/", mergeBody(foreign),
		withParam("id", src.String())).
		expectErr(404, "target_not_found")
	if other.orderStatus(foreign) != "open" {
		t.Fatal("another tenant's order must be untouched")
	}
}

func TestMergeIntoOrder_CategoryPromotionRebuiltNotDoubled(t *testing.T) {
	fx := newTenant(t)
	cat := fx.seedCategoryWithDiscount("Breakfast", 1000) // 10%
	toast := fx.seedMenuItem(cat, "Toast", 20000)

	src := fx.seedOpenOrder(nil)
	fx.seedOrderItem(src, toast, 1, 20000)
	dst := fx.seedOpenOrder(nil)
	fx.seedOrderItem(dst, toast, 1, 20000)
	// Each tab carries its own promotion row, as AddOrderItems would leave it.
	for _, o := range []uuid.UUID{src, dst} {
		fx.adminExec(`
			INSERT INTO order_adjustments (tenant_id, order_id, type, amount_cents, reason, menu_category_id, percent_bp)
			VALUES ($1, $2, 'discount', 2000, 'promotion', $3, 1000)`, fx.Tenant, o, cat)
	}

	callHandler(t, fx, MoveOrder(testHub()), "POST", "/", mergeBody(dst),
		withParam("id", src.String())).expectStatus(200)

	var rows int
	var total int64
	fx.adminScan([]any{&rows, &total}, `
		SELECT count(*), COALESCE(SUM(amount_cents), 0)::bigint FROM order_adjustments
		WHERE order_id = $1 AND menu_category_id IS NOT NULL`, dst)
	if rows != 1 || total != 4000 {
		t.Fatalf("promo rows = %d totalling %d, want 1 row of 4000 (10%% of 40000)", rows, total)
	}
}

func TestMergeIntoOrder_RewardTravelsWithItsDiscount(t *testing.T) {
	fx := newTenant(t)
	requireDB(t)
	ctx := context.Background()
	src := fx.seedOpenOrder(nil)
	dst := fx.seedOpenOrder(nil)

	campaign := engageSeedCampaign(t, fx)
	amount := int64(5000)
	code := engageSeedCode(t, fx, campaign, "MRG-AAAA", "flat", &amount, "5 minutes", "15 minutes")
	var adj uuid.UUID
	if err := adminPool.QueryRow(ctx, `
		INSERT INTO order_adjustments (tenant_id, order_id, type, amount_cents, reason)
		VALUES ($1, $2, 'discount', $3, 'promotion') RETURNING id`, fx.Tenant, src, amount).Scan(&adj); err != nil {
		t.Fatal(err)
	}
	engageSeedRedemption(t, fx, code, src, adj, amount)

	callHandler(t, fx, MoveOrder(testHub()), "POST", "/", mergeBody(dst),
		withParam("id", src.String())).expectStatus(200)

	var owner uuid.UUID
	fx.adminScan([]any{&owner}, `SELECT order_id FROM engage_redemptions WHERE code_id = $1`, code)
	if owner != dst {
		t.Fatalf("redemption on %v, want %v — it must follow its discount row", owner, dst)
	}
}

func TestMergeIntoOrder_TwoRewardsRefused(t *testing.T) {
	fx := newTenant(t)
	requireDB(t)
	ctx := context.Background()
	src := fx.seedOpenOrder(nil)
	dst := fx.seedOpenOrder(nil)

	campaign := engageSeedCampaign(t, fx)
	amount := int64(5000)
	for i, o := range []uuid.UUID{src, dst} {
		code := engageSeedCode(t, fx, campaign, []string{"TWO-AAAA", "TWO-BBBB"}[i], "flat", &amount, "5 minutes", "15 minutes")
		var adj uuid.UUID
		if err := adminPool.QueryRow(ctx, `
			INSERT INTO order_adjustments (tenant_id, order_id, type, amount_cents, reason)
			VALUES ($1, $2, 'discount', $3, 'promotion') RETURNING id`, fx.Tenant, o, amount).Scan(&adj); err != nil {
			t.Fatal(err)
		}
		engageSeedRedemption(t, fx, code, o, adj, amount)
	}

	callHandler(t, fx, MoveOrder(testHub()), "POST", "/", mergeBody(dst),
		withParam("id", src.String())).
		expectErr(409, "two_rewards")
}

func TestMergeIntoOrder_WaivedDestinationStaysWaived(t *testing.T) {
	// The cashier took the promotion off the destination bill. Merging a tab
	// that still carries its own promotion row must not bring it back.
	fx := newTenant(t)
	cat := fx.seedCategoryWithDiscount("Breakfast", 1000) // 10%
	toast := fx.seedMenuItem(cat, "Toast", 20000)

	src := fx.seedOpenOrder(nil)
	fx.seedOrderItem(src, toast, 1, 20000)
	fx.adminExec(`
		INSERT INTO order_adjustments (tenant_id, order_id, type, amount_cents, reason, menu_category_id, percent_bp)
		VALUES ($1, $2, 'discount', 2000, 'promotion', $3, 1000)`, fx.Tenant, src, cat)
	dst := fx.seedOpenOrder(nil)
	fx.seedOrderItem(dst, toast, 1, 20000)
	fx.adminExec(`UPDATE orders SET promotions_waived = true WHERE id = $1`, dst)

	callHandler(t, fx, MoveOrder(testHub()), "POST", "/", mergeBody(dst),
		withParam("id", src.String())).expectStatus(200)

	var rows int
	fx.adminScan([]any{&rows}, `
		SELECT count(*) FROM order_adjustments
		WHERE order_id = $1 AND menu_category_id IS NOT NULL`, dst)
	if rows != 0 {
		t.Fatalf("waived destination has %d promotion rows after the merge, want 0", rows)
	}
}
