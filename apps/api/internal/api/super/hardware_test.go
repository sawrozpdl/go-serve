package super

import (
	"context"
	"net/http"
	"testing"

	"github.com/google/uuid"
)

// =========================================================================
// Hardware resale (0099)
//
// Like the other finance tests: the dev database is shared, so balances are
// asserted as deltas against a snapshot taken first, never as absolutes.
// Every test makes its own uniquely named product and removes it — with its
// purchases, sales and custody rows — afterwards.
// =========================================================================

type hardwareList struct {
	Products  []HardwareProduct  `json:"products"`
	Movements []HardwareMovement `json:"movements"`
}

// newProduct buys the first stock of a fresh product and returns its id.
func newProduct(t *testing.T, sf *superFixture, qty, unitCost int64, funding map[string]any) uuid.UUID {
	t.Helper()
	body := map[string]any{
		"new_product_name": "Test Printer " + uuid.NewString()[:8],
		"qty":              qty, "unit_cost_cents": unitCost, "occurred_on": "2026-11-01",
		"paid_from": "bank",
	}
	for k, v := range funding {
		body[k] = v
	}
	var out struct {
		ProductID uuid.UUID `json:"product_id"`
	}
	callSuper(t, sf, CreateStockPurchase, http.MethodPost, "/v1/super/finance/hardware/purchases", body).
		expectStatus(http.StatusCreated).decode(&out)
	t.Cleanup(func() { cleanupProduct(out.ProductID) })
	return out.ProductID
}

func cleanupProduct(id uuid.UUID) {
	bg := context.Background()
	_, _ = adminPool.Exec(bg, `
		DELETE FROM platform_cash_entries
		WHERE stock_purchase_id IN (SELECT id FROM platform_stock_purchases WHERE product_id = $1)
		   OR hardware_sale_id  IN (SELECT id FROM platform_hardware_sales  WHERE product_id = $1)`, id)
	_, _ = adminPool.Exec(bg, `DELETE FROM platform_hardware_sales WHERE product_id = $1`, id)
	_, _ = adminPool.Exec(bg, `DELETE FROM platform_stock_purchases WHERE product_id = $1`, id)
	_, _ = adminPool.Exec(bg, `DELETE FROM platform_products WHERE id = $1`, id)
}

func buyStock(t *testing.T, sf *superFixture, product uuid.UUID, qty, unitCost int64) uuid.UUID {
	t.Helper()
	var out struct {
		ID uuid.UUID `json:"id"`
	}
	callSuper(t, sf, CreateStockPurchase, http.MethodPost, "/v1/super/finance/hardware/purchases",
		map[string]any{"product_id": product.String(), "qty": qty, "unit_cost_cents": unitCost,
			"occurred_on": "2026-11-02", "paid_from": "bank"}).
		expectStatus(http.StatusCreated).decode(&out)
	return out.ID
}

type saleResult struct {
	ID          uuid.UUID `json:"id"`
	CostCents   int64     `json:"cost_cents"`
	ProfitCents int64     `json:"profit_cents"`
}

func sell(t *testing.T, sf *superFixture, product uuid.UUID, qty, price int64, extra map[string]any) saleResult {
	t.Helper()
	body := map[string]any{"product_id": product.String(), "qty": qty, "unit_price_cents": price,
		"occurred_on": "2026-11-05", "received_into": "bank"}
	for k, v := range extra {
		body[k] = v
	}
	var out saleResult
	callSuper(t, sf, CreateHardwareSale, http.MethodPost, "/v1/super/finance/hardware/sales", body).
		expectStatus(http.StatusCreated).decode(&out)
	return out
}

func productRow(t *testing.T, sf *superFixture, id uuid.UUID) HardwareProduct {
	t.Helper()
	var out hardwareList
	callSuper(t, sf, ListHardware, http.MethodGet, "/v1/super/finance/hardware", nil,
		superQuery("from=2026-11-01&to=2026-11-30")).expectStatus(http.StatusOK).decode(&out)
	for _, p := range out.Products {
		if p.ID == id {
			return p
		}
	}
	t.Fatalf("product %s not listed", id)
	return HardwareProduct{}
}

// The worked example from the owner: two printers at Rs 6,000, both sold at
// Rs 10,000 — Rs 8,000 profit, and the company Rs 8,000 better off.
func TestHardware_BuyTwoSellTwoMakesTheMargin(t *testing.T) {
	sf := newSuperFixture(t)
	before := readStatement(t, sf)

	p := newProduct(t, sf, 2, 600000, nil)
	afterBuy := readStatement(t, sf)
	if d := afterBuy.CashPosition["bank_cents"] - before.CashPosition["bank_cents"]; d != -1200000 {
		t.Errorf("buying moved bank by %d, want -1200000", d)
	}
	// Buying stock is not a loss: trading net is untouched.
	if afterBuy.NetCents != before.NetCents {
		t.Errorf("a stock purchase changed trading net by %d", afterBuy.NetCents-before.NetCents)
	}
	if d := afterBuy.StockOnHand - before.StockOnHand; d != 1200000 {
		t.Errorf("stock on hand moved by %d, want 1200000", d)
	}

	s1 := sell(t, sf, p, 1, 1000000, nil)
	s2 := sell(t, sf, p, 1, 1000000, nil)
	if s1.CostCents != 600000 || s2.CostCents != 600000 || s1.ProfitCents+s2.ProfitCents != 800000 {
		t.Errorf("sales costed %d/%d with profit %d, want 600000 each and 800000",
			s1.CostCents, s2.CostCents, s1.ProfitCents+s2.ProfitCents)
	}

	after := readStatement(t, sf)
	if d := after.CashPosition["bank_cents"] - before.CashPosition["bank_cents"]; d != 800000 {
		t.Errorf("bank moved by %d overall, want +800000", d)
	}
	if d := after.NetCents - before.NetCents; d != 800000 {
		t.Errorf("trading net moved by %d, want +800000", d)
	}
	if d := after.Hardware["profit_cents"] - before.Hardware["profit_cents"]; d != 800000 {
		t.Errorf("hardware profit moved by %d, want 800000", d)
	}
	if d := after.StockOnHand - before.StockOnHand; d != 0 {
		t.Errorf("stock on hand moved by %d after selling everything, want 0", d)
	}
	row := productRow(t, sf, p)
	if row.OnHand != 0 || row.StockValueCents != 0 || row.SoldQty != 2 || row.ProfitCents != 800000 {
		t.Errorf("product row = %+v", row)
	}
}

// A sale costs at the weighted average of what is on the shelf, and selling
// the last unit takes exactly the cost left — no paisa of residue.
func TestHardware_WeightedAverageCostLeavesNoResidue(t *testing.T) {
	sf := newSuperFixture(t)
	p := newProduct(t, sf, 2, 600000, nil) // 12,000
	buyStock(t, sf, p, 1, 900000)          // + 9,000 → 3 units, 21,000, avg 7,000

	if got := sell(t, sf, p, 2, 1000000, nil).CostCents; got != 1400000 {
		t.Errorf("2 of 3 units cost %d, want 1400000 (avg 7000)", got)
	}
	if row := productRow(t, sf, p); row.OnHand != 1 || row.StockValueCents != 700000 {
		t.Errorf("after selling 2: on hand %d worth %d, want 1 worth 700000", row.OnHand, row.StockValueCents)
	}

	// Three units bought for 100.00 cost 33.33⅓ each. A snapshotted unit
	// cost of 33.33 would strand a paisa once all three sold; taking the last
	// units' share of what's left does not.
	q := newProduct(t, sf, 2, 3333, nil) // 66.66
	buyStock(t, sf, q, 1, 3334)          // 3 units, 100.00
	a := sell(t, sf, q, 1, 5000, nil)
	b := sell(t, sf, q, 2, 5000, nil)
	if a.CostCents != 3333 || a.CostCents+b.CostCents != 10000 {
		t.Errorf("costs %d + %d, want 3333 and exactly 10000 in all", a.CostCents, b.CostCents)
	}
	if row := productRow(t, sf, q); row.OnHand != 0 || row.StockValueCents != 0 {
		t.Errorf("sold out but on hand %d worth %d", row.OnHand, row.StockValueCents)
	}
}

func TestHardware_CannotSellWhatIsNotOnTheShelf(t *testing.T) {
	sf := newSuperFixture(t)
	p := newProduct(t, sf, 1, 600000, nil)
	callSuper(t, sf, CreateHardwareSale, http.MethodPost, "/v1/super/finance/hardware/sales",
		map[string]any{"product_id": p.String(), "qty": 2, "unit_price_cents": 1000000,
			"occurred_on": "2026-11-05", "received_into": "bank"}).
		expectErr(http.StatusConflict, "insufficient_stock")
}

// A cash sale goes into the collector's hands, and from then on the custody
// ledger owns it: the sale can't be deleted out from under it.
func TestHardware_CashSaleIsHeldByTheCollector(t *testing.T) {
	sf := newSuperFixture(t)
	collector := sf.seedPerson("Hardware Collector", "agent")
	cafe, _ := sf.seedTenant("Printer Buyer")
	p := newProduct(t, sf, 1, 600000, nil)
	before := readStatement(t, sf)

	sale := sell(t, sf, p, 1, 1000000, map[string]any{
		"received_into": "cash", "collected_by_person_id": collector.String(), "tenant_id": cafe.String()})

	if got := sf.holding(collector); got != 1000000 {
		t.Errorf("collector holds %d, want 1000000", got)
	}
	after := readStatement(t, sf)
	if d := after.CashPosition["held_by_people_cents"] - before.CashPosition["held_by_people_cents"]; d != 1000000 {
		t.Errorf("held by people moved by %d, want 1000000", d)
	}
	if after.CashPosition["untracked_cash_cents"] != before.CashPosition["untracked_cash_cents"] {
		t.Error("a hardware cash sale must never become untracked cash")
	}
	callSuper(t, sf, DeleteHardwareSale, http.MethodPost, "/v1/super/finance/hardware/sales/x/delete", nil,
		superParam("id", sale.ID.String())).expectErr(http.StatusConflict, "linked_to_cash")

	// Cash with no collector, or a collector without cash, is refused.
	for name, body := range map[string]map[string]any{
		"cash, nobody":    {"received_into": "cash"},
		"bank, collector": {"received_into": "bank", "collected_by_person_id": collector.String()},
	} {
		body["product_id"], body["qty"], body["unit_price_cents"], body["occurred_on"] = p.String(), 1, 100, "2026-11-05"
		t.Run(name, func(t *testing.T) {
			callSuper(t, sf, CreateHardwareSale, http.MethodPost, "/v1/super/finance/hardware/sales", body).
				expectStatus(http.StatusBadRequest)
		})
	}
}

// Deleting a sale puts its units — and the cost they carried — back.
func TestHardware_DeletingASaleRestocksIt(t *testing.T) {
	sf := newSuperFixture(t)
	p := newProduct(t, sf, 2, 600000, nil)
	sale := sell(t, sf, p, 1, 1000000, nil)

	callSuper(t, sf, DeleteHardwareSale, http.MethodPost, "/v1/super/finance/hardware/sales/x/delete", nil,
		superParam("id", sale.ID.String())).expectStatus(http.StatusOK)
	if row := productRow(t, sf, p); row.OnHand != 2 || row.StockValueCents != 1200000 || row.SoldQty != 0 {
		t.Errorf("after deleting the sale: %+v", row)
	}
}

// A purchase whose cost a later sale averaged over can't be deleted — the
// shelf would be left with negative value. Deleting the sale first frees it.
func TestHardware_PurchaseDeleteGuards(t *testing.T) {
	sf := newSuperFixture(t)
	p := newProduct(t, sf, 2, 600000, nil)
	extra := buyStock(t, sf, p, 1, 900000)
	sale := sell(t, sf, p, 2, 1000000, nil)

	del := func(id uuid.UUID) *superResp {
		return callSuper(t, sf, DeleteStockPurchase, http.MethodPost,
			"/v1/super/finance/hardware/purchases/x/delete", nil, superParam("id", id.String()))
	}
	del(extra).expectErr(http.StatusConflict, "sold_since")

	callSuper(t, sf, DeleteHardwareSale, http.MethodPost, "/v1/super/finance/hardware/sales/x/delete", nil,
		superParam("id", sale.ID.String())).expectStatus(http.StatusOK)
	del(extra).expectStatus(http.StatusOK)
	if row := productRow(t, sf, p); row.OnHand != 2 || row.StockValueCents != 1200000 {
		t.Errorf("after deleting the extra purchase: %+v", row)
	}

	// Stock bought with someone's collected cash is append-only, like expenses.
	collector := sf.seedPerson("Stock Buyer", "agent")
	recordCashPayment(t, sf, collector, 700000)
	q := newProduct(t, sf, 1, 500000, map[string]any{
		"paid_from": "person_cash", "paid_by_person_id": collector.String()})
	if got := sf.holding(collector); got != 200000 {
		t.Errorf("collector holds %d after buying stock with 5000 of 7000, want 200000", got)
	}
	var purchase uuid.UUID
	sf.adminScan([]any{&purchase}, `SELECT id FROM platform_stock_purchases WHERE product_id = $1`, q)
	del(purchase).expectErr(http.StatusConflict, "linked_to_cash")
}

func TestHardware_StockFromCollectedCashCannotOverdraw(t *testing.T) {
	sf := newSuperFixture(t)
	collector := sf.seedPerson("Thin Wallet", "agent")
	recordCashPayment(t, sf, collector, 100000)
	callSuper(t, sf, CreateStockPurchase, http.MethodPost, "/v1/super/finance/hardware/purchases",
		map[string]any{"new_product_name": "Never Bought " + uuid.NewString()[:8], "qty": 1,
			"unit_cost_cents": 600000, "occurred_on": "2026-11-01",
			"paid_from": "person_cash", "paid_by_person_id": collector.String()}).
		expectErr(http.StatusConflict, "insufficient_holding")
}

// Stock bought with a partner's own card is their investment, the same as an
// out-of-pocket expense, and company money doesn't move.
func TestHardware_OutOfPocketStockIsCapital(t *testing.T) {
	sf := newSuperFixture(t)
	founder := sf.seedPerson("Hardware Founder", "admin")
	before := readStatement(t, sf)

	newProduct(t, sf, 2, 600000, map[string]any{
		"paid_from": "out_of_pocket", "paid_by_person_id": founder.String()})

	cap, ok := partnerCapital(t, sf, founder)
	if !ok || cap.PaidPersonally != 1200000 || cap.Net != 1200000 {
		t.Errorf("founder capital = %+v, want 1200000 paid personally", cap)
	}
	after := readStatement(t, sf)
	if after.CashPosition["total_cents"] != before.CashPosition["total_cents"] {
		t.Errorf("an out-of-pocket purchase moved company money by %d",
			after.CashPosition["total_cents"]-before.CashPosition["total_cents"])
	}
}

// A unit given away free is a sale at a loss of its cost.
func TestHardware_FreeUnitIsALossOfItsCost(t *testing.T) {
	sf := newSuperFixture(t)
	p := newProduct(t, sf, 1, 600000, nil)
	if got := sell(t, sf, p, 1, 0, nil).ProfitCents; got != -600000 {
		t.Errorf("free unit profit = %d, want -600000", got)
	}
}

func TestHardware_RejectsBadInput(t *testing.T) {
	sf := newSuperFixture(t)
	p := newProduct(t, sf, 1, 600000, nil)
	for name, body := range map[string]map[string]any{
		"zero qty":         {"product_id": p.String(), "qty": 0, "unit_cost_cents": 100, "occurred_on": "2026-11-01", "paid_from": "bank"},
		"zero cost":        {"product_id": p.String(), "qty": 1, "unit_cost_cents": 0, "occurred_on": "2026-11-01", "paid_from": "bank"},
		"both product ids": {"product_id": p.String(), "new_product_name": "X", "qty": 1, "unit_cost_cents": 100, "occurred_on": "2026-11-01", "paid_from": "bank"},
		"no product":       {"qty": 1, "unit_cost_cents": 100, "occurred_on": "2026-11-01", "paid_from": "bank"},
		"unknown product":  {"product_id": uuid.NewString(), "qty": 1, "unit_cost_cents": 100, "occurred_on": "2026-11-01", "paid_from": "bank"},
		"bad paid_from":    {"product_id": p.String(), "qty": 1, "unit_cost_cents": 100, "occurred_on": "2026-11-01", "paid_from": "card"},
	} {
		t.Run(name, func(t *testing.T) {
			callSuper(t, sf, CreateStockPurchase, http.MethodPost, "/v1/super/finance/hardware/purchases", body).
				expectStatus(http.StatusBadRequest)
		})
	}
	callSuper(t, sf, CreateHardwareSale, http.MethodPost, "/v1/super/finance/hardware/sales",
		map[string]any{"product_id": p.String(), "qty": 1, "unit_price_cents": 100, "occurred_on": "2026-11-05",
			"received_into": "bank", "tenant_id": uuid.NewString()}).
		expectErr(http.StatusBadRequest, "unknown_tenant")
	// The rejected sale must not have half-happened.
	if row := productRow(t, sf, p); row.OnHand != 1 {
		t.Errorf("a rejected sale moved stock: on hand %d", row.OnHand)
	}
}
