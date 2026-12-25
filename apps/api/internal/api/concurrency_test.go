package api

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// These tests race a handler against another transaction. A sequential test
// cannot tell a locked check from an unlocked one: both refuse once the other
// write has committed. What matters is the window in between, so each test
// holds the competing write open while the handler runs, then commits it.

// whileUncommitted runs `other` in its own transaction, starts call(), gives it
// time to reach the row it should be waiting on, and only then commits.
func (fx *fixture) whileUncommitted(other func(tx pgx.Tx) error, call func() *apiResp) *apiResp {
	fx.t.Helper()
	ctx := context.Background()
	tx, err := adminPool.Begin(ctx)
	if err != nil {
		fx.t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := other(tx); err != nil {
		fx.t.Fatalf("competing write: %v", err)
	}
	done := make(chan *apiResp, 1)
	go func() { done <- call() }()
	select {
	case r := <-done:
		// It never waited. The caller's assertions decide whether that is wrong.
		_ = tx.Commit(ctx)
		return r
	case <-time.After(400 * time.Millisecond):
	}
	if err := tx.Commit(ctx); err != nil {
		fx.t.Fatalf("commit competing write: %v", err)
	}
	select {
	case r := <-done:
		return r
	case <-time.After(10 * time.Second):
		fx.t.Fatal("handler still blocked after the competing write committed")
		return nil
	}
}

func settleOrder(orderID uuid.UUID) func(pgx.Tx) error {
	return func(tx pgx.Tx) error {
		_, err := tx.Exec(context.Background(),
			`UPDATE orders SET status = 'closed', closed_at = now() WHERE id = $1`, orderID)
		return err
	}
}

// Someone settles the bill on the counter tablet while a waiter is still
// changing it on a phone. The phone's change must be refused, not applied to a
// bill whose totals are already frozen.
func TestRace_OrderSettledWhileBeingChanged(t *testing.T) {
	type seeded struct {
		fx                              *fixture
		order, menuItem, line, pay, adj uuid.UUID
	}
	cases := []struct {
		name  string
		call  func(s seeded) *apiResp
		check func(t *testing.T, s seeded)
	}{
		{"add item", func(s seeded) *apiResp {
			return callHandler(s.fx.t, s.fx, AddOrderItems(testHub()), http.MethodPost, "/",
				map[string]any{"items": []map[string]any{{"menu_item_id": s.menuItem, "qty": 1}}},
				withParam("id", s.order.String()))
		}, func(t *testing.T, s seeded) {
			var n int
			s.fx.adminScan([]any{&n}, `SELECT count(*) FROM order_items WHERE order_id = $1`, s.order)
			if n != 1 {
				t.Errorf("lines on the settled bill = %d, want 1", n)
			}
		}},
		{"edit item", func(s seeded) *apiResp {
			return callHandler(s.fx.t, s.fx, UpdateOrderItem(testHub()), http.MethodPatch, "/",
				map[string]any{"qty": 5}, withParams(map[string]string{"id": s.order.String(), "itemId": s.line.String()}))
		}, func(t *testing.T, s seeded) {
			var qty float64
			s.fx.adminScan([]any{&qty}, `SELECT qty FROM order_items WHERE id = $1`, s.line)
			if qty != 2 {
				t.Errorf("qty on the settled bill = %v, want 2", qty)
			}
		}},
		{"void item", func(s seeded) *apiResp {
			return callHandler(s.fx.t, s.fx, VoidOrderItem(testHub()), http.MethodPost, "/",
				map[string]any{"reason": "x"}, withParams(map[string]string{"id": s.order.String(), "itemId": s.line.String()}))
		}, func(t *testing.T, s seeded) {
			var voided bool
			s.fx.adminScan([]any{&voided}, `SELECT voided_at IS NOT NULL FROM order_items WHERE id = $1`, s.line)
			if voided {
				t.Error("line was voided on a settled bill")
			}
		}},
		{"delete payment", func(s seeded) *apiResp {
			return callHandler(s.fx.t, s.fx, DeletePayment(testHub()), http.MethodDelete, "/", nil,
				withParams(map[string]string{"id": s.order.String(), "paymentId": s.pay.String()}))
		}, func(t *testing.T, s seeded) {
			var n int
			s.fx.adminScan([]any{&n}, `SELECT count(*) FROM payments WHERE id = $1`, s.pay)
			if n != 1 {
				t.Error("payment was removed from a settled bill")
			}
		}},
		{"apply discount", func(s seeded) *apiResp {
			return callHandler(s.fx.t, s.fx, ApplyOrderAdjustment(testHub()), http.MethodPost, "/",
				map[string]any{"type": "discount", "amount_cents": 100, "reason": "x"}, withParam("id", s.order.String()))
		}, func(t *testing.T, s seeded) {
			var n int
			s.fx.adminScan([]any{&n}, `SELECT count(*) FROM order_adjustments WHERE order_id = $1`, s.order)
			if n != 1 {
				t.Errorf("discount rows on the settled bill = %d, want 1", n)
			}
		}},
		{"remove discount", func(s seeded) *apiResp {
			return callHandler(s.fx.t, s.fx, RemoveOrderAdjustment(testHub()), http.MethodDelete, "/", nil,
				withParams(map[string]string{"id": s.order.String(), "adjId": s.adj.String()}))
		}, func(t *testing.T, s seeded) {
			var n int
			s.fx.adminScan([]any{&n}, `SELECT count(*) FROM order_adjustments WHERE id = $1`, s.adj)
			if n != 1 {
				t.Error("discount was removed from a settled bill")
			}
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fx := newTenant(t)
			s := seeded{fx: fx, order: fx.seedOpenOrder(nil)}
			s.menuItem = fx.seedMenuItem(fx.seedCategory("C"), "Momo", 10000)
			s.line = fx.seedOrderItem(s.order, s.menuItem, 2, 10000)
			shift := fx.seedOpenShift(0)
			s.pay = fx.seedPayment(s.order, "cash", 5000, &shift)
			fx.adminScan([]any{&s.adj}, `
				INSERT INTO order_adjustments (tenant_id, order_id, type, amount_cents, reason, applied_by_user_id)
				VALUES ($1, $2, 'discount', 500, 'regular', $3) RETURNING id`, fx.Tenant, s.order, fx.User)

			fx.whileUncommitted(settleOrder(s.order), func() *apiResp { return tc.call(s) }).
				expectErr(http.StatusConflict, "order_not_open")
			tc.check(t, s)
		})
	}
}

// A cancel that counts payments before one lands leaves cash with no sale.
func TestRace_PaymentLandsWhileCancelling(t *testing.T) {
	fx := newTenant(t)
	order := fx.seedOpenOrder(nil)
	shift := fx.seedOpenShift(0)
	fx.whileUncommitted(func(tx pgx.Tx) error {
		// What RecordPayment does: lock the order, then insert.
		if _, err := tx.Exec(context.Background(), `SELECT 1 FROM orders WHERE id = $1 FOR UPDATE`, order); err != nil {
			return err
		}
		_, err := tx.Exec(context.Background(), `
			INSERT INTO payments (tenant_id, order_id, shift_id, method, amount_cents, recorded_by_user_id)
			VALUES ($1, $2, $3, 'cash', 5000, $4)`, fx.Tenant, order, shift, fx.User)
		return err
	}, func() *apiResp {
		return callHandler(t, fx, CancelOrder(testHub()), http.MethodPost, "/", nil, withParam("id", order.String()))
	}).expectErr(http.StatusConflict, "settle_before_cancel")
	if got := fx.orderStatus(order); got != "open" {
		t.Errorf("order status = %q, want open", got)
	}
}

func TestRace_SendWhileCancelling(t *testing.T) {
	fx := newTenant(t)
	order := fx.seedOpenOrder(nil)
	line := fx.seedOrderItem(order, fx.seedMenuItem(fx.seedCategory("C"), "Momo", 10000), 1, 10000)
	fx.whileUncommitted(func(tx pgx.Tx) error {
		_, err := tx.Exec(context.Background(),
			`UPDATE orders SET status = 'cancelled', cancelled_at = now() WHERE id = $1`, order)
		return err
	}, func() *apiResp {
		return callHandler(t, fx, SendOrderToKitchen(testHub()), http.MethodPost, "/", nil, withParam("id", order.String()))
	}).expectErr(http.StatusConflict, "order_not_open")
	var ks string
	fx.adminScan([]any{&ks}, `SELECT kitchen_status::text FROM order_items WHERE id = $1`, line)
	if ks != "pending" {
		t.Errorf("kitchen_status = %q on a cancelled tab, want pending", ks)
	}
}

// Two people press "Close shift" with different counts: the first one stands.
func TestRace_ShiftClosedTwice(t *testing.T) {
	fx := newTenant(t)
	shift := fx.seedOpenShift(100000)
	fx.whileUncommitted(func(tx pgx.Tx) error {
		_, err := tx.Exec(context.Background(), `
			UPDATE shifts SET closed_at = now(), closing_count_cents = 100000,
			       expected_cash_cents = 100000, variance_cents = 0 WHERE id = $1`, shift)
		return err
	}, func() *apiResp {
		return callHandler(t, fx, CloseShift(nil), http.MethodPost, "/",
			map[string]any{"closing_count_cents": 5}, withParam("id", shift.String()))
	}).expectErr(http.StatusConflict, "already_closed")
	var count int64
	fx.adminScan([]any{&count}, `SELECT closing_count_cents FROM shifts WHERE id = $1`, shift)
	assertMoney(t, "closing count", count, 100000)
}

// Cash that arrives while the drawer is being counted must not land on the
// shift after its expected figure was stamped.
func TestRace_CashWrittenWhileShiftCloses(t *testing.T) {
	closing := func(shift uuid.UUID) func(pgx.Tx) error {
		return func(tx pgx.Tx) error {
			ctx := context.Background()
			if _, err := tx.Exec(ctx, `SELECT 1 FROM shifts WHERE id = $1 FOR UPDATE`, shift); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, `
				UPDATE shifts SET closed_at = now(), closing_count_cents = 0,
				       expected_cash_cents = 0, variance_cents = 0 WHERE id = $1`, shift)
			return err
		}
	}
	t.Run("payment", func(t *testing.T) {
		fx := newTenant(t)
		shift := fx.seedOpenShift(0)
		order := fx.seedOpenOrder(nil)
		fx.seedOrderItem(order, fx.seedMenuItem(fx.seedCategory("C"), "Momo", 10000), 1, 10000)
		fx.whileUncommitted(closing(shift), func() *apiResp {
			return callHandler(t, fx, RecordPayment(testHub()), http.MethodPost, "/",
				map[string]any{"method": "cash", "amount_cents": 1000}, withParam("id", order.String()))
		}).expectErr(http.StatusConflict, "shift_required")
	})
	t.Run("cash drop", func(t *testing.T) {
		fx := newTenant(t)
		shift := fx.seedOpenShift(0)
		fx.whileUncommitted(closing(shift), func() *apiResp {
			return callHandler(t, fx, CreateCashDrop, http.MethodPost, "/",
				map[string]any{"kind": "correction", "direction": "in", "amount_cents": 1000, "notes": "x"},
				withParam("id", shift.String()))
		}).expectErr(http.StatusConflict, "shift_closed")
	})
	t.Run("delete payment", func(t *testing.T) {
		fx := newTenant(t)
		shift := fx.seedOpenShift(0)
		order := fx.seedOpenOrder(nil)
		pay := fx.seedPayment(order, "cash", 1000, &shift)
		fx.whileUncommitted(closing(shift), func() *apiResp {
			return callHandler(t, fx, DeletePayment(testHub()), http.MethodDelete, "/", nil,
				withParams(map[string]string{"id": order.String(), "paymentId": pay.String()}))
		}).expectErr(http.StatusConflict, "shift_closed")
	})
	t.Run("reclassify payment", func(t *testing.T) {
		fx := newTenant(t)
		shift := fx.seedOpenShift(0)
		order := fx.seedOpenOrder(nil)
		pay := fx.seedPayment(order, "cash", 1000, &shift)
		fx.whileUncommitted(closing(shift), func() *apiResp {
			return callHandler(t, fx, ReclassifyPayment(testHub()), http.MethodPost, "/",
				map[string]any{"method": "online"},
				withParams(map[string]string{"id": order.String(), "paymentId": pay.String()}))
		}).expectErr(http.StatusConflict, "shift_closed")
	})
	t.Run("delete drawer expense", func(t *testing.T) {
		fx := newTenant(t)
		shift := fx.seedOpenShift(0)
		var id uuid.UUID
		fx.adminScan([]any{&id}, `
			INSERT INTO expenses (tenant_id, vendor, amount_cents, payment_method, recorded_by_user_id, shift_id, paid_from)
			VALUES ($1, 'Veg', 1000, 'cash', $2, $3, 'drawer') RETURNING id`, fx.Tenant, fx.User, shift)
		fx.whileUncommitted(closing(shift), func() *apiResp {
			return callHandler(t, fx, DeleteExpense, http.MethodDelete, "/", nil, withParam("id", id.String()))
		}).expectErr(http.StatusConflict, "shift_closed")
	})
}
