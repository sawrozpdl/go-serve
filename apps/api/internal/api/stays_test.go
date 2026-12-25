package api

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func (fx *fixture) room(name string, rate int64) uuid.UUID {
	fx.t.Helper()
	var room StayRoom
	callHandler(fx.t, fx, CreateStayRoom, "POST", "/v1/stays/rooms",
		map[string]any{"name": name, "rate_cents": rate}).expectStatus(http.StatusCreated).decode(&room)
	return room.ID
}

func (fx *fixture) checkIn(room uuid.UUID, guest string) StayDetail {
	fx.t.Helper()
	var d StayDetail
	callHandler(fx.t, fx, CheckInStay(testHub()), "POST", "/v1/stays",
		map[string]any{"room_id": room, "guest_name": guest}).expectStatus(http.StatusCreated).decode(&d)
	return d
}

func (fx *fixture) stay(id uuid.UUID) StayDetail {
	fx.t.Helper()
	var d StayDetail
	callHandler(fx.t, fx, GetStay, "GET", "/v1/stays/x", nil, withParam("id", id.String())).
		expectStatus(http.StatusOK).decode(&d)
	return d
}

func (fx *fixture) stayCall(h http.HandlerFunc, id uuid.UUID, body any, more ...string) *apiResp {
	fx.t.Helper()
	p := map[string]string{"id": id.String()}
	for i := 0; i+1 < len(more); i += 2 {
		p[more[i]] = more[i+1]
	}
	return callHandler(fx.t, fx, h, "POST", "/v1/stays/x", body, withParams(p))
}

func (fx *fixture) nights(id uuid.UUID, n, already int) *apiResp {
	fx.t.Helper()
	return fx.stayCall(AddStayNights(testHub()), id, map[string]any{"nights": n, "already_charged": already})
}

func (fx *fixture) roomOrder(id uuid.UUID, want int) Order {
	fx.t.Helper()
	var o Order
	callHandler(fx.t, fx, OpenOrder(testHub()), "POST", "/v1/orders", map[string]any{"stay_id": id}).
		expectStatus(want).decode(&o)
	return o
}

// meal orders one dish to the room, charges it to the room and closes the bill.
func (fx *fixture) meal(s StayDetail, item uuid.UUID, qty int) int64 {
	fx.t.Helper()
	o := fx.roomOrder(s.ID, http.StatusCreated)
	id := withParam("id", o.ID.String())
	callHandler(fx.t, fx, AddOrderItems(testHub()), "POST", "/v1/orders/x/items",
		map[string]any{"items": []map[string]any{{"menu_item_id": item, "qty": qty}}}, id).expectStatus(http.StatusCreated)
	var q CloseQuote
	callHandler(fx.t, fx, GetSettleQuote, "GET", "/v1/orders/x/quote", nil, id).expectStatus(200).decode(&q)
	callHandler(fx.t, fx, RecordPayment(testHub()), "POST", "/v1/orders/x/payments", map[string]any{
		"method": "house_tab", "house_tab_id": s.HouseTabID, "amount_cents": q.BalanceCents}, id).expectStatus(http.StatusCreated)
	callHandler(fx.t, fx, CloseOrder(testHub()), "POST", "/v1/orders/x/close", nil, id).expectStatus(200)
	return q.TotalCents
}

func (fx *fixture) creditNames() []string {
	fx.t.Helper()
	var out houseTabsResp
	callHandler(fx.t, fx, ListHouseTabs, "GET", "/v1/house-tabs", nil).expectStatus(200).decode(&out)
	names := []string{}
	for _, h := range out.HouseTabs {
		names = append(names, h.Name)
	}
	return names
}

// The whole story, checked against every screen that shows money: two meals and
// two nights go on the room, the guest pays at checkout, and Dashboard, History,
// Accounts, Credit and the platform's own accuracy checks must all agree.
func TestStay_FullJourneyAgreesEverywhere(t *testing.T) {
	fx := newTenant(t)
	fx.adminExec(`UPDATE tenants SET service_charge_pct = 10 WHERE id = $1`, fx.Tenant) // plus 13% VAT
	fx.seedOpenShift(100_000)
	item := fx.seedMenuItem(fx.seedCategory("Food"), "Momo", 20_000)
	s := fx.checkIn(fx.room("101", 200_000), "Asha Rai")

	m1 := fx.meal(s, item, 2) // 40000 +10% = 44000 +13% = 49720
	m2 := fx.meal(s, item, 1)
	assertMoney(t, "first meal", m1, 49_720)

	quote := callHandler(t, fx, GetStay, "GET", "/v1/stays/x", nil, withParam("id", s.ID.String()), withQuery("nights=2")).expectStatus(200)
	assertMoney(t, "two nights quoted", quote.money("night_quote.total_cents"), 497_200)
	var d StayDetail
	fx.nights(s.ID, 2, 0).expectStatus(http.StatusCreated).decode(&d)
	total := m1 + m2 + 497_200
	assertMoney(t, "balance", d.BalanceCents, total)
	if d.NightsCharged != 2 || len(d.Bills) != 3 {
		t.Fatalf("nights=%d bills=%d, want 2 and 3", d.NightsCharged, len(d.Bills))
	}
	if n := fx.creditNames(); len(n) != 0 {
		t.Errorf("a guest still in their room is listed under Credit: %v", n)
	}

	// Part now, the rest at the door.
	fx.stayCall(CollectStayPayment(testHub()), s.ID,
		map[string]any{"amount_cents": 100_000, "payment_method": "online"}).expectStatus(http.StatusCreated)
	fx.stayCall(CheckOutStay(testHub()), s.ID, map[string]any{
		"expected_balance_cents": total - 100_000, "payment_method": "cash"}).expectStatus(200).decode(&d)
	assertMoney(t, "balance after checkout", d.BalanceCents, 0)
	if d.CheckedOutAt == nil || d.LeftOnCredit {
		t.Fatalf("not checked out cleanly: %+v", d.Stay)
	}

	day := time.Now().In(kathmandu(t)).Format("2006-01-02")
	dash := callHandler(t, fx, GetDashboard, "GET", "/v1/reports/dashboard", nil, withQuery("from="+day+"&to="+day)).expectStatus(200)
	assertMoney(t, "dashboard sales", dash.money("kpis.sales_cents"), total)
	assertMoney(t, "dashboard credit collected", dash.money("kpis.credit_collected_cents"), total)
	hist := callHandler(t, fx, GetOrderHistory, "GET", "/v1/orders/history", nil, withQuery("from="+day+"&to="+day)).expectStatus(200).json()
	var histTotal int64
	for _, o := range hist["orders"].([]any) {
		histTotal += int64(o.(map[string]any)["total_cents"].(float64))
	}
	assertMoney(t, "history", histTotal, total)
	acc := callHandler(t, fx, GetAccountBalances, "GET", "/v1/accounts", nil).expectStatus(200).json()
	var banked int64
	for _, a := range acc["accounts"].([]any) {
		banked += int64(a.(map[string]any)["balance_cents"].(float64))
	}
	assertMoney(t, "money across the accounts", banked, total)
	if n := fx.creditNames(); len(n) != 0 {
		t.Errorf("a guest who paid in full is listed under Credit: %v", n)
	}
	for _, fn := range []string{"platform_accuracy_check", "platform_accuracy_check_addons", "platform_accuracy_check_discounts"} {
		if v := fx.accuracyFindings(fn); len(v) != 0 {
			t.Errorf("%s: %v", fn, v)
		}
	}
}

func kathmandu(t *testing.T) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation("Asia/Kathmandu")
	if err != nil {
		t.Fatal(err)
	}
	return loc
}

// The hidden item must never be sellable, listed, or duplicated.
func TestStay_RoomNightIsNeverOnAMenu(t *testing.T) {
	fx := newTenant(t)
	fx.seedMenuItem(fx.seedCategory("Food"), "Momo", 20_000)
	s := fx.checkIn(fx.room("101", 150_000), "Asha")
	fx.nights(s.ID, 1, 0).expectStatus(http.StatusCreated)
	fx.nights(s.ID, 1, 1).expectStatus(http.StatusCreated)
	var hidden int
	var id uuid.UUID
	fx.adminScan([]any{&hidden}, `SELECT count(*) FROM menu_items WHERE tenant_id = $1 AND system_key IS NOT NULL`, fx.Tenant)
	fx.adminScan([]any{&id}, `SELECT id FROM menu_items WHERE tenant_id = $1 AND system_key IS NOT NULL`, fx.Tenant)
	if hidden != 1 {
		t.Fatalf("%d hidden items, want 1", hidden)
	}
	for name, h := range map[string]http.HandlerFunc{"items": ListMenuItems, "categories": ListMenuCategories} {
		r := callHandler(t, fx, h, "GET", "/v1/menu", nil).expectStatus(200)
		if s := string(r.Body); strings.Contains(s, "Room night") || strings.Contains(s, `"Rooms"`) {
			t.Errorf("%s lists the hidden room item: %s", name, s)
		}
	}
	o := fx.seedOpenOrder(nil)
	if r := callHandler(t, fx, AddOrderItems(testHub()), "POST", "/v1/orders/x/items",
		map[string]any{"items": []map[string]any{{"menu_item_id": id, "qty": 1}}}, withParam("id", o.String())); r.Code < 400 {
		t.Errorf("the hidden item could be sold on an ordinary tab: %d", r.Code)
	}
}

func TestStay_RoomOrderIsSharedAndLabelled(t *testing.T) {
	fx := newTenant(t)
	s := fx.checkIn(fx.room("101", 1000), "Asha")
	a := fx.roomOrder(s.ID, http.StatusCreated)
	b := fx.roomOrder(s.ID, http.StatusOK)
	if a.ID != b.ID || a.TableLabel != "Room 101 · Asha" {
		t.Fatalf("a=%s %q b=%s", a.ID, a.TableLabel, b.ID)
	}
	var list struct{ Orders []Order }
	callHandler(t, fx, ListOrders, "GET", "/v1/orders", nil, withQuery("status=open")).expectStatus(200).decode(&list)
	if len(list.Orders) != 1 || list.Orders[0].StayID == nil || *list.Orders[0].StayHouseTabID != s.HouseTabID {
		t.Fatalf("the open list does not say which room this is: %+v", list.Orders)
	}

	// The room's tab stays with the room; a table's bill may join it.
	table := fx.seedTable("T1")
	callHandler(t, fx, MoveOrder(testHub()), "POST", "/v1/orders/x/move", map[string]any{"service_table_id": table},
		withParam("id", a.ID.String())).expectErr(http.StatusConflict, "room_order")
	diner := fx.seedOpenOrder(&table)
	callHandler(t, fx, MoveOrder(testHub()), "POST", "/v1/orders/x/move", map[string]any{"merge_into_order_id": a.ID},
		withParam("id", diner.String())).expectStatus(200)

	// Changing room follows through to the running tab and the account.
	r2 := fx.room("Garden", 2000)
	fx.stayCall(UpdateStay(testHub()), s.ID, map[string]any{"room_id": r2}).expectStatus(200)
	var label, tab string
	fx.adminScan([]any{&label}, `SELECT table_label FROM orders WHERE id = $1`, a.ID)
	fx.adminScan([]any{&tab}, `SELECT name FROM house_tabs WHERE id = $1`, s.HouseTabID)
	if label != "Garden · Asha" || !strings.Contains(tab, "Garden") {
		t.Errorf("label %q, account %q", label, tab)
	}
	if d := fx.stay(s.ID); d.RateCents != 1000 {
		t.Errorf("changing room silently changed the agreed rate to %d", d.RateCents)
	}
}

func TestStay_RefusalsLeaveNothingBehind(t *testing.T) {
	fx := newTenant(t)
	r1, r2 := fx.room("101", 100_000), fx.room("102", 100_000)
	a, b := fx.checkIn(r1, "Asha"), fx.checkIn(r2, "Bikash")

	callHandler(t, fx, CheckInStay(testHub()), "POST", "/v1/stays",
		map[string]any{"room_id": r1, "guest_name": "Chandra"}).expectErr(http.StatusConflict, "room_occupied")
	fx.stayCall(UpdateStay(testHub()), a.ID, map[string]any{"room_id": r2}).expectErr(http.StatusConflict, "room_occupied")
	callHandler(t, fx, DeleteStayRoom, "DELETE", "/x", nil, withParam("id", r1.String())).expectErr(http.StatusConflict, "room_occupied")

	// Checkout waits for food still open.
	o := fx.roomOrder(a.ID, http.StatusCreated)
	fx.stayCall(CheckOutStay(testHub()), a.ID, map[string]any{"expected_balance_cents": 0}).expectErr(http.StatusConflict, "open_order")
	fx.stayCall(CancelStay(testHub()), a.ID, nil).expectErr(http.StatusConflict, "stay_in_use")
	fx.adminExec(`UPDATE orders SET status = 'cancelled' WHERE id = $1`, o.ID)

	fx.nights(a.ID, 1, 0).expectStatus(http.StatusCreated)
	fx.nights(a.ID, 1, 0).expectErr(http.StatusConflict, "nights_changed") // the same tap, sent twice
	owed := fx.stay(a.ID).BalanceCents
	fx.stayCall(CheckOutStay(testHub()), a.ID, map[string]any{"expected_balance_cents": owed - 1, "payment_method": "cash"}).
		expectErr(http.StatusConflict, "balance_changed")
	fx.stayCall(CheckOutStay(testHub()), a.ID, map[string]any{"expected_balance_cents": owed}).
		expectErr(http.StatusBadRequest, "bad_method")
	fx.stayCall(CheckOutStay(testHub()), a.ID, map[string]any{"expected_balance_cents": owed, "leave_on_credit": true}).
		expectErr(http.StatusBadRequest, "phone_required")
	fx.stayCall(CollectStayPayment(testHub()), a.ID, map[string]any{"amount_cents": owed + 1, "payment_method": "cash"}).
		expectErr(http.StatusConflict, "overpayment")
	if d := fx.stay(a.ID); d.CheckedOutAt != nil || d.BalanceCents != owed || len(d.Payments) != 0 {
		t.Fatalf("a refused checkout changed something: %+v", d)
	}

	// A mistaken check-in disappears and frees the room.
	fx.stayCall(CancelStay(testHub()), b.ID, nil).expectStatus(http.StatusNoContent)
	fx.checkIn(r2, "Bikash")
}

func TestStay_LeavingOnCreditBecomesAnOrdinaryAccount(t *testing.T) {
	fx := newTenant(t)
	s := fx.checkIn(fx.room("101", 100_000), "Asha")
	fx.nights(s.ID, 1, 0).expectStatus(http.StatusCreated)
	owed := fx.stay(s.ID).BalanceCents
	var d StayDetail
	fx.stayCall(CheckOutStay(testHub()), s.ID, map[string]any{
		"expected_balance_cents": owed, "leave_on_credit": true, "guest_phone": "9812345678"}).expectStatus(200).decode(&d)
	if !d.LeftOnCredit || len(d.Payments) != 0 {
		t.Fatalf("%+v", d.Stay)
	}
	if n := fx.creditNames(); len(n) != 1 {
		t.Fatalf("credit list %v, want the guest", n)
	}
	callHandler(t, fx, CreateHouseTabSettlement, "POST", "/x", map[string]any{"amount_cents": owed, "payment_method": "cash"},
		withParam("id", s.HouseTabID.String())).expectStatus(http.StatusCreated)
}

// Undoing a payment after checkout must not hide the debt it brings back.
func TestStay_ReversedAfterCheckoutShowsUnderCredit(t *testing.T) {
	fx := newTenant(t)
	s := fx.checkIn(fx.room("101", 100_000), "Asha")
	fx.nights(s.ID, 1, 0).expectStatus(http.StatusCreated)
	owed := fx.stay(s.ID).BalanceCents
	var d StayDetail
	fx.stayCall(CheckOutStay(testHub()), s.ID, map[string]any{"expected_balance_cents": owed, "payment_method": "cash"}).
		expectStatus(200).decode(&d)
	fx.stayCall(ReverseStayPayment(testHub()), s.ID, map[string]any{"reason": "card declined"},
		"settlementId", d.Payments[0].ID.String()).expectStatus(200)
	var out houseTabsResp
	callHandler(t, fx, ListHouseTabs, "GET", "/v1/house-tabs", nil).expectStatus(200).decode(&out)
	if len(out.HouseTabs) != 1 || out.HouseTabs[0].BalanceCents != owed || !out.HouseTabs[0].IsActive {
		t.Fatalf("the debt is on no screen: %+v", out.HouseTabs)
	}
}

func TestStay_RemoveNights(t *testing.T) {
	fx := newTenant(t)
	shift := fx.seedOpenShift(0)
	s := fx.checkIn(fx.room("101", 100_000), "Asha")
	var d StayDetail
	fx.nights(s.ID, 3, 0).expectStatus(http.StatusCreated).decode(&d)
	bill := d.Bills[0].OrderID
	fx.stayCall(CollectStayPayment(testHub()), s.ID, map[string]any{"amount_cents": 1, "payment_method": "cash"}).expectStatus(http.StatusCreated)
	fx.stayCall(RemoveStayNights(testHub()), s.ID, nil, "orderId", bill.String()).expectErr(http.StatusConflict, "already_paid")
	d = fx.stay(s.ID)
	fx.stayCall(ReverseStayPayment(testHub()), s.ID, map[string]any{"reason": "typo"}, "settlementId", d.Payments[0].ID.String()).expectStatus(200)
	fx.stayCall(RemoveStayNights(testHub()), s.ID, nil, "orderId", bill.String()).expectStatus(200).decode(&d)
	if d.NightsCharged != 0 || d.BalanceCents != 0 || len(d.Bills) != 0 {
		t.Fatalf("%+v", d)
	}
	if v := fx.accuracyFindings("platform_accuracy_check"); len(v) != 0 {
		t.Error(v)
	}

	// Once the shift is closed its report is final.
	fx.nights(s.ID, 1, 0).expectStatus(http.StatusCreated).decode(&d)
	fx.adminExec(`UPDATE shifts SET closed_at = now(), closed_by_user_id = opened_by_user_id WHERE id = $1`, shift)
	fx.stayCall(RemoveStayNights(testHub()), s.ID, nil, "orderId", d.Bills[0].OrderID.String()).expectErr(http.StatusConflict, "shift_closed")
}

// Reception checks the guest out while the restaurant is charging lunch to the
// room. One must wait for the other, and lunch must not vanish.
func TestStayRace_ChargeDuringCheckout(t *testing.T) {
	fx := newTenant(t)
	item := fx.seedMenuItem(fx.seedCategory("Food"), "Momo", 20_000)
	table := fx.seedTable("T1")
	s := fx.checkIn(fx.room("101", 100_000), "Asha")
	o := fx.seedOpenOrder(&table)
	fx.seedOrderItem(o, item, 1, 20_000)

	fx.whileUncommitted(func(tx pgx.Tx) error {
		ctx := context.Background()
		if _, err := tx.Exec(ctx, `SELECT 1 FROM house_tabs WHERE id = $1 FOR UPDATE`, s.HouseTabID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE stays SET checked_out_at = now() WHERE id = $1`, s.ID); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE house_tabs SET is_active = false WHERE id = $1`, s.HouseTabID)
		return err
	}, func() *apiResp {
		return callHandler(t, fx, RecordPayment(testHub()), "POST", "/x", map[string]any{
			"method": "house_tab", "house_tab_id": s.HouseTabID, "amount_cents": 22_600}, withParam("id", o.String()))
	}).expectErr(http.StatusConflict, "house_tab_inactive")
}

func TestStayRace_OrderOpenedDuringCheckout(t *testing.T) {
	fx := newTenant(t)
	s := fx.checkIn(fx.room("101", 100_000), "Asha")
	fx.whileUncommitted(func(tx pgx.Tx) error {
		_, err := tx.Exec(context.Background(), `
			INSERT INTO orders (tenant_id, opened_by_user_id, stay_id, table_label)
			SELECT tenant_id, checked_in_by_user_id, id, 'Room 101 · Asha' FROM stays WHERE id = $1 AND EXISTS (
			  SELECT 1 FROM stays WHERE id = $1 FOR UPDATE)`, s.ID)
		return err
	}, func() *apiResp {
		return fx.stayCall(CheckOutStay(testHub()), s.ID, map[string]any{"expected_balance_cents": 0})
	}).expectErr(http.StatusConflict, "open_order")
}

func TestStayRace_TwoCheckInsOneRoom(t *testing.T) {
	fx := newTenant(t)
	room := fx.room("101", 100_000)
	codes := make(chan int, 2)
	for _, g := range []string{"Asha", "Bikash"} {
		go func() {
			codes <- callHandler(t, fx, CheckInStay(testHub()), "POST", "/v1/stays",
				map[string]any{"room_id": room, "guest_name": g}).Code
		}()
	}
	if a, b := <-codes, <-codes; a+b != http.StatusCreated+http.StatusConflict {
		t.Fatalf("got %d and %d, want one 201 and one 409", a, b)
	}
}

// Purging or cloning a café must cope with the new tables (see 0064).
func TestStay_PurgeAndClone(t *testing.T) {
	fx := newTenant(t)
	s := fx.checkIn(fx.room("101", 100_000), "Asha")
	fx.nights(s.ID, 2, 0).expectStatus(http.StatusCreated)

	dst := newTenant(t)
	fx.adminExec(`SELECT clone_tenant_data($1, $2)`, fx.Tenant, dst.Tenant)
	var stays, crossed int
	fx.adminScan([]any{&stays}, `SELECT count(*) FROM stays WHERE tenant_id = $1`, dst.Tenant)
	fx.adminScan([]any{&crossed}, `
		SELECT count(*) FROM stays s JOIN stay_rooms r ON r.id = s.room_id JOIN house_tabs h ON h.id = s.house_tab_id
		JOIN orders o ON o.stay_id = s.id
		WHERE s.tenant_id = $1 AND (r.tenant_id <> $1 OR h.tenant_id <> $1 OR o.tenant_id <> $1)`, dst.Tenant)
	if stays != 1 || crossed != 0 {
		t.Fatalf("clone: stays=%d crossed=%d", stays, crossed)
	}

	fx.adminExec(`SELECT purge_tenant_data($1, ARRAY['transactions'])`, fx.Tenant)
	var left, accounts, rooms int
	fx.adminScan([]any{&left, &accounts, &rooms}, `SELECT
		(SELECT count(*) FROM stays WHERE tenant_id = $1), (SELECT count(*) FROM house_tabs WHERE tenant_id = $1),
		(SELECT count(*) FROM stay_rooms WHERE tenant_id = $1)`, fx.Tenant)
	if left != 0 || accounts != 0 || rooms != 1 {
		t.Fatalf("after purging transactions: stays=%d accounts=%d rooms=%d, want 0 0 1", left, accounts, rooms)
	}
	fx.adminExec(`SELECT purge_tenant_data($1, ARRAY['everything'])`, dst.Tenant)
}
