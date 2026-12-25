package api

import (
	"net/http"
	"testing"

	"github.com/google/uuid"
)

// A refusal still commits, so a batch with one bad line used to leave the lines
// before it on the bill.
func TestAddOrderItems_OneBadLineAddsNothing(t *testing.T) {
	fx := newTenant(t)
	order, other := fx.seedOpenOrder(nil), fx.seedOpenOrder(nil)
	momo := fx.seedMenuItem(fx.seedCategory("C"), "Momo", 10000)
	taken := fx.seedOrderItem(other, momo, 1, 10000)
	good := map[string]any{"menu_item_id": momo, "qty": 1}
	for name, bad := range map[string]struct {
		line   map[string]any
		status int
		kind   string
	}{
		"unknown dish":          {map[string]any{"menu_item_id": uuid.New(), "qty": 1}, http.StatusBadRequest, "menu_item_not_found"},
		"half of a whole plate": {map[string]any{"menu_item_id": momo, "qty": 1.5}, http.StatusBadRequest, "invalid_qty"},
		"id from another tab":   {map[string]any{"id": taken, "menu_item_id": momo, "qty": 1}, http.StatusConflict, "item_id_conflict"},
	} {
		t.Run(name, func(t *testing.T) {
			callHandler(t, fx, AddOrderItems(testHub()), http.MethodPost, "/",
				map[string]any{"items": []any{good, bad.line}}, withParam("id", order.String())).
				expectErr(bad.status, bad.kind)
			var n int
			fx.adminScan([]any{&n}, `SELECT count(*) FROM order_items WHERE order_id = $1`, order)
			if n != 0 {
				t.Errorf("%d line(s) stayed on the bill after the refusal", n)
			}
		})
	}
}

func TestPutMenuItemLinks_BadRowKeepsTheOldLinks(t *testing.T) {
	fx := newTenant(t)
	momo := fx.seedMenuItem(fx.seedCategory("C"), "Momo", 10000)
	flour, oil := fx.seedStock("Flour", "10"), fx.seedStock("Oil", "10")
	put := func(links ...map[string]any) *apiResp {
		return callHandler(t, fx, PutMenuItemLinks, http.MethodPut, "/",
			map[string]any{"links": links}, withParam("id", momo.String()))
	}
	put(map[string]any{"inventory_item_id": flour, "qty_consumed_per_sale": "2"}).expectStatus(http.StatusOK)
	put(map[string]any{"inventory_item_id": oil, "qty_consumed_per_sale": "1"},
		map[string]any{"inventory_item_id": flour, "qty_consumed_per_sale": "a few"}).
		expectErr(http.StatusBadRequest, "bad_number")
	var item uuid.UUID
	fx.adminScan([]any{&item}, `SELECT inventory_item_id FROM menu_item_inventory_link WHERE menu_item_id = $1`, momo)
	if item != flour {
		t.Error("the old link did not survive the refused save")
	}
}

func TestUpdateOrderItem_ClosedOrder_Conflict(t *testing.T) {
	fx := newTenant(t)
	order := fx.seedOpenOrder(nil)
	line := fx.seedOrderItem(order, fx.seedMenuItem(fx.seedCategory("C"), "Momo", 10000), 1, 10000)
	fx.setOrderStatus(order, "closed")
	callHandler(t, fx, UpdateOrderItem(testHub()), http.MethodPatch, "/",
		map[string]any{"qty": 9}, withParam("itemId", line.String())).
		expectErr(http.StatusConflict, "order_not_open")
}

// Discount a dish, then void another: the discount can end up larger than what
// is left. The bill must still close, at zero, with books that add up.
func TestCloseOrder_DiscountLargerThanTheBill(t *testing.T) {
	fx := newTenant(t)
	fx.setTenantVat("none", "0")
	order := fx.seedOpenOrder(nil)
	momo := fx.seedMenuItem(fx.seedCategory("C"), "Momo", 10000)
	fx.seedOrderItem(order, momo, 1, 10000)
	big := fx.seedOrderItem(order, momo, 5, 10000)
	fx.seedOpenShift(0)
	discount := func(cents int) {
		callHandler(t, fx, ApplyOrderAdjustment(testHub()), http.MethodPost, "/",
			map[string]any{"type": "discount", "amount_cents": cents, "reason": "regular"},
			withParam("id", order.String())).expectStatus(http.StatusCreated)
	}
	discount(4000)
	discount(30000)
	callHandler(t, fx, VoidOrderItem(testHub()), http.MethodPost, "/", map[string]any{"reason": "x"},
		withParams(map[string]string{"id": order.String(), "itemId": big.String()})).expectStatus(http.StatusNoContent)
	callHandler(t, fx, CloseOrder(testHub()), http.MethodPost, "/", map[string]any{}, withParam("id", order.String())).
		expectStatus(http.StatusOK)

	var subtotal, disc, total, rows, first int64
	fx.adminScan([]any{&subtotal, &disc, &total}, `SELECT subtotal_cents, discount_cents, total_cents FROM orders WHERE id = $1`, order)
	fx.adminScan([]any{&rows}, `SELECT SUM(amount_cents)::bigint FROM order_adjustments WHERE order_id = $1`, order)
	fx.adminScan([]any{&first}, `SELECT amount_cents FROM order_adjustments WHERE order_id = $1 ORDER BY created_at LIMIT 1`, order)
	assertMoney(t, "subtotal", subtotal, 10000)
	assertMoney(t, "stamped discount", disc, 10000)
	assertMoney(t, "total", total, 0)
	assertMoney(t, "discount rows", rows, 10000)
	assertMoney(t, "the earlier discount is untouched", first, 4000)
	for _, fn := range []string{"platform_accuracy_check", "platform_accuracy_check_discounts"} {
		if got := fx.accuracyFindings(fn); len(got) != 0 {
			t.Errorf("%s: %v", fn, got)
		}
	}
}

func TestDeleteExpense_TakesPurchasedStockBackOut(t *testing.T) {
	fx := newTenant(t)
	milk := fx.seedStock("Milk", "0")
	buy := func(cents int, units string) string {
		return callHandler(t, fx, CreateExpense, http.MethodPost, "/", map[string]any{
			"amount_cents": cents, "paid_from": "bank", "vendor": "Dairy",
			"linked_inventory_item_id": milk, "delta_units": units,
		}).expectStatus(http.StatusCreated).json()["id"].(string)
	}
	del := func(id string) *apiResp {
		return callHandler(t, fx, DeleteExpense, http.MethodDelete, "/", nil, withParam("id", id))
	}
	check := func(when, wantQty string, wantCost int64) {
		t.Helper()
		if q, _ := fx.onHand("Milk"); q != wantQty {
			t.Errorf("%s: on hand = %s, want %s", when, q, wantQty)
		}
		var cost int64
		fx.adminScan([]any{&cost}, `SELECT COALESCE(last_purchase_unit_cost_cents, -1) FROM inventory_items WHERE id = $1`, milk)
		assertMoney(t, when+": unit cost", cost, wantCost)
	}
	first, second, third := buy(1000, "10"), buy(3000, "10"), buy(5000, "10")
	check("after buying", "30", 500)
	del(second).expectStatus(http.StatusNoContent)
	check("an older purchase undone", "20", 500)
	del(third).expectStatus(http.StatusNoContent)
	check("the newest purchase undone", "10", 100)
	del(third).expectErr(http.StatusNotFound, "not_found")
	check("a second delete changes nothing", "10", 100)
	del(first).expectStatus(http.StatusNoContent)
	check("every purchase undone", "0", -1)
}

func TestUpdateExpense_OwnerCashCannotExceedHolding(t *testing.T) {
	fx := newTenant(t)
	fx.seedOpenShift(10000)
	owner := fx.finSeedOwner("Alice", 100)
	callHandler(t, fx, CreateOwnerCashWithdrawal(testHub()), http.MethodPost, "/",
		map[string]any{"owner_id": owner, "amount_cents": 3000}).expectStatus(http.StatusCreated)
	id := callHandler(t, fx, CreateExpense, http.MethodPost, "/", map[string]any{
		"paid_from": "owner_cash", "owner_id": owner, "amount_cents": 1000, "vendor": "Mill",
	}).expectStatus(http.StatusCreated).json()["id"].(string)
	edit := func(cents int) *apiResp {
		return callHandler(t, fx, UpdateExpense, http.MethodPatch, "/",
			map[string]any{"amount_cents": cents}, withParam("id", id))
	}
	edit(3001).expectErr(http.StatusConflict, "insufficient_holding")
	assertMoney(t, "holding after the refusal", fx.holdingFor(t, owner), 2000)
	edit(3000).expectStatus(http.StatusOK)
	assertMoney(t, "holding fully spent", fx.holdingFor(t, owner), 0)
	edit(500).expectStatus(http.StatusOK) // lowering is always allowed
	assertMoney(t, "holding after lowering", fx.holdingFor(t, owner), 2500)
}

func TestStockTransfer_RefusesMismatchedUnits(t *testing.T) {
	a, b := transferPair(t)
	milk := a.seedStock("Milk", "5000")
	there := b.seedStock("Milk", "3")
	b.adminExec(`UPDATE inventory_items SET sale_unit = 'packet' WHERE id = $1`, there)
	body := map[string]any{"to": b.Slug, "lines": []map[string]any{{"inventory_item_id": milk, "qty_units": "900"}}}
	transfer(t, a, body).expectErr(http.StatusConflict, "unit_mismatch")
	if q, _ := a.onHand("Milk"); q != "5000" {
		t.Errorf("sender on hand = %s, want 5000", q)
	}
	b.adminExec(`UPDATE inventory_items SET sale_unit = 'ML ' WHERE id = $1`, there) // same unit, typed differently
	transfer(t, a, body).expectStatus(http.StatusCreated)
}
