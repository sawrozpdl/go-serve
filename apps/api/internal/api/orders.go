package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/pewssh/cafe-mgmt/api/internal/appctx"
	"github.com/pewssh/cafe-mgmt/api/internal/audit"
	"github.com/pewssh/cafe-mgmt/api/internal/realtime"
)

// openingBalanceMarker tags the synthetic cancelled order that some tenants
// carry from the (now-removed) go-live opening-balances seed: it anchored the
// opening asset / house-tab payments without being a real serve. The go-live
// flow is gone, but we keep hiding any such legacy order from order lists.
const openingBalanceMarker = "__OPENING_BALANCE__"

// =========================================================================
// types
// =========================================================================

type Order struct {
	ID               uuid.UUID  `json:"id"`
	ServiceTableID   *uuid.UUID `json:"service_table_id,omitempty"`
	ServiceTableName *string    `json:"service_table_name,omitempty"`
	// TableLabel is a free-text name for a walk-in / "Unknown +" tab (no real
	// table). Empty for tabs on a real table — there ServiceTableName wins.
	TableLabel string `json:"table_label"`
	// IsStaffMeal marks the order as the shared staff-meals tab — food taken
	// by staff at no charge. Set at open and never afterwards; a staff meal
	// closes to status 'staff_meal', which every sales query excludes. Who ate
	// what is deliberately not recorded (0085).
	//
	// NOT omitempty, deliberately. With it, false DROPS the key, and a client
	// writing `order.is_staff_meal ?? localDraftFlag` can never be corrected by
	// the server's answer — `undefined ?? x` is always `x`. That is exactly how
	// a normal tab once came to show "Finish" (staff meal, no payment) instead
	// of "Settle", and then dead-ended on the balance guard in CloseOrder.
	IsStaffMeal bool `json:"is_staff_meal"`
	// OrderType is the fulfilment channel: dine_in | takeaway | delivery. Set
	// at open and changeable while the tab is open (POST /{id}/type).
	// Independent of ServiceTableID — see migration 0081. Deliberately NOT
	// omitempty: a dropped key defeats `?? 'dine_in'` on the client, which
	// would then have to guess, which is the problem this column removes.
	OrderType          string     `json:"order_type"`
	Status             string     `json:"status"`
	OpenedByUserID     uuid.UUID  `json:"opened_by_user_id"`
	OpenedAt           time.Time  `json:"opened_at"`
	ClosedAt           *time.Time `json:"closed_at,omitempty"`
	Notes              string     `json:"notes"`
	SubtotalCents      int64      `json:"subtotal_cents"`
	DiscountCents      int64      `json:"discount_cents"`
	TaxCents           int64      `json:"tax_cents"`
	ServiceChargeCents int64      `json:"service_charge_cents"`
	TotalCents         int64      `json:"total_cents"`
	// LiveSubtotalCents is recomputed on every read for OPEN tabs.
	// For closed/cancelled orders, it equals SubtotalCents.
	LiveSubtotalCents int64       `json:"live_subtotal_cents"`
	Items             []OrderItem `json:"items,omitempty"`
	// Per-status item counts (non-voided), populated by list/get for OPEN
	// tabs so the floor + tab UIs can show "all served / settle pending"
	// style summaries without fetching every line.
	ItemsPending    int `json:"items_pending"`
	ItemsInProgress int `json:"items_in_progress"`
	ItemsReady      int `json:"items_ready"`
	ItemsServed     int `json:"items_served"`
	ItemsTotal      int `json:"items_total"`
	// PaidCents is the sum of recorded payments. For closed orders it
	// equals total_cents; for open tabs the FE uses (live total − paid) to
	// decide if a tab is fully paid but still open.
	PaidCents int64 `json:"paid_cents"`
	// StayID is set on food ordered to a guest's room (0110); StayHouseTabID is
	// the account "charge to room" puts it on.
	StayID         *uuid.UUID `json:"stay_id,omitempty"`
	StayHouseTabID *uuid.UUID `json:"stay_house_tab_id,omitempty"`
}

type OrderItem struct {
	ID           uuid.UUID `json:"id"`
	OrderID      uuid.UUID `json:"order_id"`
	MenuItemID   uuid.UUID `json:"menu_item_id"`
	MenuItemName string    `json:"menu_item_name"`
	Qty          float64   `json:"qty"`
	// UnitPriceCents is the FOLDED price: the item's own price plus every chosen
	// add-on (per one unit). BasePriceCents is the item's own price alone. Money
	// math should use UnitPriceCents / LineCents; BasePriceCents exists so a
	// receipt can show the item and its add-ons as separate lines.
	UnitPriceCents int64 `json:"unit_price_cents"`
	BasePriceCents int64 `json:"base_price_cents"`
	LineCents      int64 `json:"line_cents"`
	// AddOns is the itemised breakdown of what UnitPriceCents folds in. Always an
	// array; empty for a line with no add-ons.
	AddOns []OrderItemAddOn `json:"add_ons"`
	// Deprecated: the speculative jsonb column from 0003, never populated by any
	// client. Superseded by AddOns; kept until the column is dropped.
	Modifiers       any        `json:"modifiers"`
	Notes           string     `json:"notes"`
	KitchenStatus   string     `json:"kitchen_status"`
	SentToKitchenAt *time.Time `json:"sent_to_kitchen_at,omitempty"`
	ReadyAt         *time.Time `json:"ready_at,omitempty"`
	ServedAt        *time.Time `json:"served_at,omitempty"`
	VoidedAt        *time.Time `json:"voided_at,omitempty"`
	VoidReason      *string    `json:"void_reason,omitempty"`
	CreatedAt       time.Time  `json:"created_at"`
}

// =========================================================================
// LIST orders (with optional ?status= filter)
// =========================================================================

func ListOrders(w http.ResponseWriter, r *http.Request) {
	log := appctx.Logger(r.Context())
	log.DebugContext(r.Context(), "orders.list",
		"status", r.URL.Query().Get("status"))
	tx := appctx.Tx(r.Context())
	status := r.URL.Query().Get("status")

	args := []any{}
	// Per-order item-status counts and paid_cents are folded in here so the
	// floor + tab UIs can label each tab ("all served · settle pending",
	// "ready to serve", "fully paid · close pending") in a single round-trip.
	q := `
		SELECT o.id, o.service_table_id, st.name, o.table_label, o.is_staff_meal,
		       o.order_type,
		       o.status::text, o.opened_by_user_id, o.opened_at,
		       o.closed_at, o.notes,
		       o.subtotal_cents, o.discount_cents, o.tax_cents, o.service_charge_cents, o.total_cents,
		       COALESCE(s.live_subtotal_cents, 0) AS live_subtotal_cents,
		       COALESCE(s.items_pending, 0),
		       COALESCE(s.items_in_progress, 0),
		       COALESCE(s.items_ready, 0),
		       COALESCE(s.items_served, 0),
		       COALESCE(s.items_total, 0),
		       COALESCE(p.paid_cents, 0), o.stay_id, sy.house_tab_id
		FROM orders o
		LEFT JOIN stays sy ON sy.id = o.stay_id
		LEFT JOIN service_tables st ON st.id = o.service_table_id
		LEFT JOIN LATERAL (
		  SELECT
		    SUM(qty * unit_price_cents)::bigint                                       AS live_subtotal_cents,
		    COUNT(*) FILTER (WHERE kitchen_status = 'pending')::int                   AS items_pending,
		    COUNT(*) FILTER (WHERE kitchen_status = 'in_progress')::int               AS items_in_progress,
		    COUNT(*) FILTER (WHERE kitchen_status = 'ready')::int                     AS items_ready,
		    COUNT(*) FILTER (WHERE kitchen_status = 'served')::int                    AS items_served,
		    COUNT(*)::int                                                             AS items_total
		  FROM order_items oi
		  WHERE oi.order_id = o.id AND oi.voided_at IS NULL
		) s ON TRUE
		LEFT JOIN LATERAL (
		  SELECT SUM(amount_cents)::bigint AS paid_cents
		  FROM payments WHERE order_id = o.id
		) p ON TRUE
	`
	// Always hide the synthetic go-live opening-balance order (a cancelled
	// anchor for opening asset payments; never a real serve).
	q += ` WHERE o.notes <> $1`
	args = append(args, openingBalanceMarker)
	if status != "" {
		q += ` AND o.status = $2`
		args = append(args, status)
	}
	q += ` ORDER BY o.opened_at DESC LIMIT 100`

	rows, err := tx.Query(r.Context(), q, args...)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	defer rows.Close()

	out := []Order{}
	for rows.Next() {
		o := Order{}
		if err := rows.Scan(&o.ID, &o.ServiceTableID, &o.ServiceTableName, &o.TableLabel,
			&o.IsStaffMeal, &o.OrderType, &o.Status,
			&o.OpenedByUserID, &o.OpenedAt, &o.ClosedAt, &o.Notes,
			&o.SubtotalCents, &o.DiscountCents, &o.TaxCents, &o.ServiceChargeCents, &o.TotalCents,
			&o.LiveSubtotalCents,
			&o.ItemsPending, &o.ItemsInProgress, &o.ItemsReady, &o.ItemsServed, &o.ItemsTotal,
			&o.PaidCents, &o.StayID, &o.StayHouseTabID); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		out = append(out, o)
	}
	writeJSON(w, http.StatusOK, map[string]any{"orders": out})
}

// =========================================================================
// GET single order with items
// =========================================================================

func GetOrder(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_request", "invalid id")
		return
	}
	log := appctx.Logger(r.Context())
	log.DebugContext(r.Context(), "orders.get", "id", id)
	tx := appctx.Tx(r.Context())

	o := Order{}
	err = tx.QueryRow(r.Context(), `
		SELECT o.id, o.service_table_id, st.name, o.table_label, o.is_staff_meal,
		       o.order_type,
		       o.status::text, o.opened_by_user_id, o.opened_at,
		       o.closed_at, o.notes,
		       o.subtotal_cents, o.discount_cents, o.tax_cents, o.service_charge_cents, o.total_cents,
		       o.stay_id, sy.house_tab_id
		FROM orders o
		LEFT JOIN service_tables st ON st.id = o.service_table_id
		LEFT JOIN stays sy ON sy.id = o.stay_id
		WHERE o.id = $1
	`, id).Scan(&o.ID, &o.ServiceTableID, &o.ServiceTableName, &o.TableLabel,
		&o.IsStaffMeal, &o.OrderType, &o.Status,
		&o.OpenedByUserID, &o.OpenedAt, &o.ClosedAt, &o.Notes,
		&o.SubtotalCents, &o.DiscountCents, &o.TaxCents, &o.ServiceChargeCents, &o.TotalCents,
		&o.StayID, &o.StayHouseTabID)
	if errors.Is(err, pgx.ErrNoRows) {
		writeErr(w, http.StatusNotFound, "not_found", "")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}

	rows, err := tx.Query(r.Context(), `
		-- oi.menu_item_name, not a live join on menu_items: the name AS SOLD
		-- (0080). Renaming an item must not rewrite a bill already handed over.
		SELECT oi.id, oi.order_id, oi.menu_item_id, oi.menu_item_name, oi.qty, oi.unit_price_cents,
		       oi.base_price_cents,
		       (oi.qty * oi.unit_price_cents)::bigint AS line_cents,
		       oi.modifiers, oi.notes, oi.kitchen_status::text,
		       oi.sent_to_kitchen_at, oi.ready_at, oi.served_at,
		       oi.voided_at, oi.void_reason, oi.created_at
		FROM order_items oi
		WHERE oi.order_id = $1
		ORDER BY oi.created_at
	`, id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	defer rows.Close()

	o.Items = []OrderItem{}
	var live int64
	for rows.Next() {
		it := OrderItem{}
		var mod []byte
		if err := rows.Scan(&it.ID, &it.OrderID, &it.MenuItemID, &it.MenuItemName,
			&it.Qty, &it.UnitPriceCents, &it.BasePriceCents, &it.LineCents, &mod, &it.Notes, &it.KitchenStatus,
			&it.SentToKitchenAt, &it.ReadyAt, &it.ServedAt,
			&it.VoidedAt, &it.VoidReason, &it.CreatedAt); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		_ = json.Unmarshal(mod, &it.Modifiers)
		it.AddOns = []OrderItemAddOn{}
		if it.VoidedAt == nil {
			live += it.LineCents
			o.ItemsTotal++
			switch it.KitchenStatus {
			case "pending":
				o.ItemsPending++
			case "in_progress":
				o.ItemsInProgress++
			case "ready":
				o.ItemsReady++
			case "served":
				o.ItemsServed++
			}
		}
		o.Items = append(o.Items, it)
	}
	o.LiveSubtotalCents = live

	// Hydrate the chosen add-ons for every line in ONE query rather than per
	// line — a busy tab is 20+ lines and this is the tab screen's hot path.
	lineIDs := make([]uuid.UUID, 0, len(o.Items))
	for _, it := range o.Items {
		lineIDs = append(lineIDs, it.ID)
	}
	addOnsByLine, err := loadAddOns(r.Context(), tx, lineIDs)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	for i := range o.Items {
		if a := addOnsByLine[o.Items[i].ID]; len(a) > 0 {
			o.Items[i].AddOns = a
		}
	}

	if err := tx.QueryRow(r.Context(),
		`SELECT COALESCE(SUM(amount_cents), 0)::bigint FROM payments WHERE order_id = $1`, id,
	).Scan(&o.PaidCents); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, o)
}

// =========================================================================
// OPEN a tab — POST /v1/orders
// =========================================================================

func OpenOrder(hub *realtime.Hub) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user, _ := appctx.UserFromContext(r.Context())
		t, _ := appctx.TenantFromContext(r.Context())

		var body struct {
			ServiceTableID *uuid.UUID `json:"service_table_id"`
			TableLabel     string     `json:"table_label"`
			Notes          string     `json:"notes"`
			// StaffMeal opens (or rejoins) the shared staff-meals tab (see the
			// Order type).
			StaffMeal bool `json:"staff_meal"`
			// LegacyStaffID is what clients sent before 0085, and an older
			// mobile build may still send it until its OTA update lands. Any
			// value means "staff meal"; the id itself is discarded unread.
			LegacyStaffID *uuid.UUID `json:"staff_id"`
			// OrderType is optional. Blank keeps the meaning the product had
			// before 0081 — a table means dine-in, no table means takeaway —
			// so an older client that has never heard of the field keeps
			// working and keeps producing correct rows.
			OrderType string `json:"order_type"`
			// StayID opens (or rejoins) the running tab of an occupied room.
			StayID *uuid.UUID `json:"stay_id"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeErr(w, http.StatusBadRequest, "bad_request", err.Error())
			return
		}
		if body.StayID != nil {
			if body.ServiceTableID != nil || body.StaffMeal || body.LegacyStaffID != nil {
				writeErr(w, http.StatusBadRequest, "bad_request",
					"a room order is not on a table and is not a staff meal")
				return
			}
			openRoomOrder(w, r, hub, *body.StayID, body.Notes)
			return
		}
		body.TableLabel = strings.TrimSpace(body.TableLabel)
		if body.LegacyStaffID != nil {
			body.StaffMeal = true
		}

		// A staff meal never occupies a table — freeing the table is half the
		// reason the feature exists. The DB enforces this too; rejecting here
		// turns a constraint violation into a message.
		if body.StaffMeal {
			if body.ServiceTableID != nil {
				writeErr(w, http.StatusBadRequest, "bad_request",
					"a staff meal does not occupy a table")
				return
			}
			// One running tab per cafe, not one per person: who ate what is
			// not the cafe's business (0085). The label is what the kitchen
			// docket and the floor list show.
			body.TableLabel = staffMealLabel
		}

		// Resolve the fulfilment channel before any write: a 4xx still COMMITS
		// in this codebase, so a rejection after the INSERT would leave the row
		// behind.
		orderType, err := normalizeOrderType(body.OrderType, body.ServiceTableID, body.StaffMeal)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "bad_order_type", err.Error())
			return
		}
		log := appctx.Logger(r.Context())
		log.DebugContext(r.Context(), "orders.open",
			"service_table_id", ifNotNilUUID(body.ServiceTableID))
		tx := appctx.Tx(r.Context())

		var o Order
		if body.StaffMeal {
			// Serialise concurrent opens within the cafe so two devices tapping
			// "Staff meal" at once converge on one tab. There is no unique index
			// to lean on (see 0085), so the lock is what makes the check below
			// race-free.
			if _, err := tx.Exec(r.Context(),
				`SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':staff_meal', 0))`,
				t.ID); err != nil {
				writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
				return
			}
			err = tx.QueryRow(r.Context(), `
			SELECT id, service_table_id, table_label, status::text, opened_by_user_id, opened_at, notes,
			       subtotal_cents, discount_cents, tax_cents, service_charge_cents, total_cents,
			       is_staff_meal, order_type
			FROM orders
			WHERE is_staff_meal AND status = 'open'
			ORDER BY opened_at DESC
			LIMIT 1
		`).Scan(
				&o.ID, &o.ServiceTableID, &o.TableLabel, &o.Status, &o.OpenedByUserID, &o.OpenedAt, &o.Notes,
				&o.SubtotalCents, &o.DiscountCents, &o.TaxCents, &o.ServiceChargeCents, &o.TotalCents,
				&o.IsStaffMeal, &o.OrderType)
			if err == nil {
				// Already running: hand it back rather than opening a second.
				// 200, not 201 — nothing was created.
				o.Items = []OrderItem{}
				writeJSON(w, http.StatusOK, o)
				return
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
				return
			}
		}
		err = tx.QueryRow(r.Context(), `
		INSERT INTO orders (tenant_id, service_table_id, table_label, opened_by_user_id, notes, is_staff_meal, order_type)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
		RETURNING id, service_table_id, table_label, status::text, opened_by_user_id, opened_at, notes,
		          subtotal_cents, discount_cents, tax_cents, service_charge_cents, total_cents, is_staff_meal, order_type
	`, t.ID, body.ServiceTableID, body.TableLabel, user.ID, body.Notes, body.StaffMeal, orderType).Scan(
			&o.ID, &o.ServiceTableID, &o.TableLabel, &o.Status, &o.OpenedByUserID, &o.OpenedAt, &o.Notes,
			&o.SubtotalCents, &o.DiscountCents, &o.TaxCents, &o.ServiceChargeCents, &o.TotalCents, &o.IsStaffMeal,
			&o.OrderType)
		if err != nil {
			// Unique-violation on the partial index = table already has an open tab.
			if isUniqueViolation(err) {
				writeErr(w, http.StatusConflict, "tab_already_open", "this table already has an open tab")
				return
			}
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}

		// Flip the table to occupied if one was specified.
		tableLabel := "(walk-in)"
		if body.StaffMeal {
			tableLabel = "the staff meals tab"
		}
		if body.ServiceTableID != nil {
			_, _ = tx.Exec(r.Context(),
				`UPDATE service_tables SET status = 'occupied' WHERE id = $1 AND status = 'free'`,
				*body.ServiceTableID)
			_ = tx.QueryRow(r.Context(),
				`SELECT name FROM service_tables WHERE id = $1`, *body.ServiceTableID).Scan(&tableLabel)
		}
		o.Items = []OrderItem{}

		if err := audit.Log(r.Context(), tx, audit.Entry{
			Action: "open", Entity: "order", EntityID: &o.ID,
			Summary: fmt.Sprintf("opened order on %s", tableLabel),
		}); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}

		hub.BroadcastAfterCommit(r.Context(), t.ID, realtime.Event{
			Topic:  realtime.TopicTables,
			Action: "table.occupied",
			Ref: map[string]any{
				"order_id":         o.ID.String(),
				"service_table_id": ifNotNilUUID(o.ServiceTableID),
			},
		})
		hub.BroadcastAfterCommit(r.Context(), t.ID, realtime.Event{
			Topic:  realtime.TopicOrders,
			Action: "order.opened",
			Ref:    map[string]any{"order_id": o.ID.String()},
		})

		writeJSON(w, http.StatusCreated, o)
	}
}

// =========================================================================
// ADD ITEMS to a tab — POST /v1/orders/:id/items
// Body: { items: [{ id?, menu_item_id, qty, notes?, modifiers? }] }
// Captures unit_price_cents from menu_items at insert-time.
//
// Idempotency: the client MAY supply the line id (a fresh UUID). A replayed
// request (offline-queue retry, double-tap on flaky wifi) then hits
// ON CONFLICT (id) DO NOTHING and gets the already-inserted row back instead
// of double-adding. Without an id the server generates one (legacy path).
// =========================================================================

// validLineQty enforces the fractional-quantity policy: qty must be positive,
// half-enabled items are restricted to 0.5 steps, and every other item must be
// a whole number. Uses a tolerance because qty arrives as a JSON float.
func validLineQty(qty float64, allowHalf bool) bool {
	if qty <= 0 {
		return false
	}
	step := 1.0
	if allowHalf {
		step = 0.5
	}
	n := qty / step
	return math.Abs(n-math.Round(n)) < 1e-6
}

func AddOrderItems(hub *realtime.Hub) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		orderID, err := uuid.Parse(chi.URLParam(r, "id"))
		if err != nil {
			writeErr(w, http.StatusBadRequest, "bad_request", "invalid order id")
			return
		}
		t, _ := appctx.TenantFromContext(r.Context())

		var body struct {
			Items []struct {
				ID         *uuid.UUID `json:"id"`
				MenuItemID uuid.UUID  `json:"menu_item_id"`
				Qty        float64    `json:"qty"`
				Notes      string     `json:"notes"`
				Modifiers  any        `json:"modifiers"`
				// Chosen add-ons (migration 0062). Their price is folded into the
				// line's unit_price_cents and itemised into order_item_modifiers.
				AddOns []addOnChoice `json:"add_ons"`
			} `json:"items"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Items) == 0 {
			writeErr(w, http.StatusBadRequest, "bad_request", "items required")
			return
		}
		log := appctx.Logger(r.Context())
		log.DebugContext(r.Context(), "orders.add_items",
			"order_id", orderID, "count", len(body.Items))
		tx := appctx.Tx(r.Context())

		// Order must exist and be open, and stay open until this commits.
		status, err := lockOrder(r.Context(), tx, orderID)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeErr(w, http.StatusNotFound, "not_found", "order not found")
				return
			}
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		if status != "open" {
			writeErr(w, http.StatusConflict, "order_not_open", "cannot add items to a "+status+" order")
			return
		}

		// First pass: check and price every line. Nothing is written until all of
		// them pass, because a 4xx still commits: refusing the third line used to
		// leave the first two on the bill behind an error message.
		type newLine struct {
			id, menuItemID      uuid.UUID
			name, notes         string
			qty                 float64
			modifiers           []byte
			unitPrice, unitCost int64
			basePrice, baseCost int64
			addOns              []OrderItemAddOn
		}
		lines := make([]newLine, 0, len(body.Items))
		for _, in := range body.Items {
			if in.Qty <= 0 {
				in.Qty = 1
			}
			mod, err := json.Marshal(in.Modifiers)
			if err != nil || string(mod) == "null" {
				mod = []byte("{}")
			}
			// Look up the active price + cost atomically. Cost is captured
			// onto the order_items row so later edits to menu_items.cost_cents
			// don't rewrite history.
			var price int64
			var cost *int64
			var menuName string
			var allowHalf bool
			if err := tx.QueryRow(r.Context(), `
			SELECT price_cents, cost_cents, name, allow_half FROM menu_items
			WHERE id = $1 AND deleted_at IS NULL AND is_active = true
		`, in.MenuItemID).Scan(&price, &cost, &menuName, &allowHalf); err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					writeErr(w, http.StatusBadRequest, "menu_item_not_found",
						"menu item not found or inactive")
					return
				}
				writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
				return
			}
			if !validLineQty(in.Qty, allowHalf) {
				msg := "quantity must be a whole number"
				if allowHalf {
					msg = "quantity must be in steps of 0.5"
				}
				writeErr(w, http.StatusBadRequest, "invalid_qty", msg)
				return
			}
			var unitCost int64
			if cost != nil {
				unitCost = *cost
			}

			// Add-ons: validated against the item's effective groups, priced from
			// the catalog (never from the client), then FOLDED into the line's unit
			// price/cost. Folding is what keeps every downstream money query —
			// reports, profitability, settle quotes, the accuracy checker — correct
			// without knowing add-ons exist. base_* preserves the item's own price
			// so the two can be separated again, and
			// platform_accuracy_check_addons() asserts the two stay consistent.
			addOns, err := resolveAddOns(r.Context(), tx, in.MenuItemID, in.AddOns)
			if err != nil {
				var ae *addOnError
				if errors.As(err, &ae) {
					writeErr(w, ae.status, ae.kind, ae.msg)
					return
				}
				writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
				return
			}
			basePrice, baseCost := price, unitCost
			unitPrice := basePrice + addOns.AddPriceCents
			unitCost = baseCost + addOns.AddCostCents

			// Client-supplied id (or a fresh one). ON CONFLICT (id) DO NOTHING
			// makes a replay a no-op; the follow-up SELECT returns the row the
			// first attempt inserted so the response is identical either way.
			lineID := uuid.New()
			if in.ID != nil && *in.ID != uuid.Nil {
				lineID = *in.ID
				// An id already used by a different order is a client bug or a forged
				// replay. Refuse rather than report success.
				var elsewhere bool
				if err := tx.QueryRow(r.Context(),
					`SELECT EXISTS (SELECT 1 FROM order_items WHERE id = $1 AND order_id <> $2)`, lineID, orderID,
				).Scan(&elsewhere); err != nil {
					writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
					return
				}
				if elsewhere {
					writeErr(w, http.StatusConflict, "item_id_conflict", "item id already used by another order")
					return
				}
			}
			lines = append(lines, newLine{
				id: lineID, menuItemID: in.MenuItemID, name: menuName, notes: in.Notes,
				qty: in.Qty, modifiers: mod,
				unitPrice: unitPrice, unitCost: unitCost, basePrice: basePrice, baseCost: baseCost,
				addOns: addOns.rows,
			})
		}

		// Second pass: write them.
		added := make([]OrderItem, 0, len(lines))
		for _, ln := range lines {
			if _, err := tx.Exec(r.Context(), `
			INSERT INTO order_items (id, tenant_id, order_id, menu_item_id, menu_item_name, qty, unit_price_cents, unit_cost_cents, base_price_cents, base_cost_cents, modifiers, notes)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
			ON CONFLICT (id) DO NOTHING
		`, ln.id, t.ID, orderID, ln.menuItemID, ln.name, ln.qty, ln.unitPrice, ln.unitCost, ln.basePrice, ln.baseCost, ln.modifiers, ln.notes); err != nil {
				writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
				return
			}
			// Add-on rows share the line's exactly-once discipline: on a replay the
			// parent INSERT no-ops and these do too, so the line never accumulates
			// duplicate add-ons.
			if err := insertAddOns(r.Context(), tx, t.ID, ln.id, ln.addOns); err != nil {
				// A colliding row id is the client's mistake, not ours — say so
				// as a 4xx rather than an opaque 500 (see insertAddOns).
				var ae *addOnError
				if errors.As(err, &ae) {
					writeErr(w, ae.status, ae.kind, ae.msg)
					return
				}
				writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
				return
			}
			it := OrderItem{}
			var modOut []byte
			err = tx.QueryRow(r.Context(), `
			SELECT id, order_id, menu_item_id, menu_item_name, qty, unit_price_cents, base_price_cents,
			       (qty * unit_price_cents)::bigint, modifiers, notes,
			       kitchen_status::text, sent_to_kitchen_at, ready_at, served_at,
			       voided_at, void_reason, created_at
			FROM order_items WHERE id = $1 AND order_id = $2
		`, ln.id, orderID).Scan(
				&it.ID, &it.OrderID, &it.MenuItemID, &it.MenuItemName, &it.Qty, &it.UnitPriceCents, &it.BasePriceCents, &it.LineCents,
				&modOut, &it.Notes, &it.KitchenStatus, &it.SentToKitchenAt, &it.ReadyAt, &it.ServedAt,
				&it.VoidedAt, &it.VoidReason, &it.CreatedAt)
			if err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					// The id exists but belongs to a different order — a client
					// bug or a forged replay. Refuse rather than report success.
					writeErr(w, http.StatusConflict, "item_id_conflict", "item id already used by another order")
					return
				}
				writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
				return
			}
			_ = json.Unmarshal(modOut, &it.Modifiers)
			// Read back from the table rather than echoing addOns.rows: on a replay
			// the INSERTs no-opped, so the persisted rows are the truth.
			persisted, err := loadAddOns(r.Context(), tx, []uuid.UUID{ln.id})
			if err != nil {
				writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
				return
			}
			it.AddOns = persisted[ln.id]
			if it.AddOns == nil {
				it.AddOns = []OrderItemAddOn{}
			}
			added = append(added, it)
		}

		// Keep this order's category promotions in step with what it now
		// contains. In the SAME transaction, so the bill is never briefly wrong.
		// (An offline replay of add_items lands here too, which is why the promo
		// itself never needs to be a queueable op.)
		promoUser, _ := appctx.UserFromContext(r.Context())
		if err := syncCategoryPromotions(r.Context(), tx, orderID, promoUser.ID); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}

		hub.BroadcastAfterCommit(r.Context(), t.ID, realtime.Event{
			Topic:  realtime.TopicOrders,
			Action: "order.items.added",
			Ref:    map[string]any{"order_id": orderID.String(), "count": len(added)},
		})

		if err := audit.Log(r.Context(), tx, audit.Entry{
			Action: "update", Entity: "order", EntityID: &orderID,
			Summary: fmt.Sprintf("added %d item(s) to order", len(added)),
		}); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}

		writeJSON(w, http.StatusCreated, map[string]any{"items": added})
	}
}

// =========================================================================
// UPDATE an order item — PATCH /v1/orders/:id/items/:itemId
// (qty, notes, modifiers — only allowed while still 'pending')
// =========================================================================

func UpdateOrderItem(hub *realtime.Hub) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		itemID, err := uuid.Parse(chi.URLParam(r, "itemId"))
		if err != nil {
			writeErr(w, http.StatusBadRequest, "bad_request", "invalid item id")
			return
		}
		var body struct {
			Qty       *float64 `json:"qty"`
			Notes     *string  `json:"notes"`
			Modifiers any      `json:"modifiers"`
			// Replaces the line's add-ons entirely when sent (whole-set PUT
			// semantics, like the attachment endpoints). An empty array clears them.
			AddOns []addOnChoice `json:"add_ons"`
		}
		// add_ons must distinguish "omitted → leave alone" from "sent as [] → clear",
		// which a nil slice alone can't express.
		present, err := decodeWithPresence(r, &body)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "bad_request", err.Error())
			return
		}
		_, addOnsSent := present["add_ons"]

		log := appctx.Logger(r.Context())
		log.DebugContext(r.Context(), "orders.update_item", "item_id", itemID)

		tx := appctx.Tx(r.Context())

		// Lock the line's order first, then read the line: an edit must not land on a
		// bill that is being settled, nor on a line that is being sent.
		//
		// order_id comes from the ROW, not the URL: tabs merge, and an edit queued
		// offline against the old tab still belongs to the line it names.
		var orderID uuid.UUID
		if err := tx.QueryRow(r.Context(),
			`SELECT order_id FROM order_items WHERE id = $1 AND voided_at IS NULL`, itemID,
		).Scan(&orderID); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeErr(w, http.StatusNotFound, "not_found", "")
				return
			}
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		status, err := lockOrder(r.Context(), tx, orderID)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		if status != "open" {
			writeErr(w, http.StatusConflict, "order_not_open",
				"cannot edit a line on a "+status+" order — its totals are final")
			return
		}

		// Only allow edits while still pending (not yet sent to kitchen). Also pull
		// the item's half-plate policy so a qty change respects it, and its
		// menu_item_id so add-ons can be re-validated against the right item.
		var ks string
		var allowHalf bool
		var menuItemID uuid.UUID
		if err := tx.QueryRow(r.Context(),
			`SELECT oi.kitchen_status::text, mi.allow_half, oi.menu_item_id
		 FROM order_items oi JOIN menu_items mi ON mi.id = oi.menu_item_id
		 WHERE oi.id = $1 AND oi.order_id = $2 AND oi.voided_at IS NULL`, itemID, orderID,
		).Scan(&ks, &allowHalf, &menuItemID); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeErr(w, http.StatusNotFound, "not_found", "")
				return
			}
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		if ks != "pending" {
			writeErr(w, http.StatusConflict, "already_sent",
				"cannot edit an item that's already with the kitchen — void it instead")
			return
		}
		if body.Qty != nil && !validLineQty(*body.Qty, allowHalf) {
			msg := "quantity must be a whole number"
			if allowHalf {
				msg = "quantity must be in steps of 0.5"
			}
			writeErr(w, http.StatusBadRequest, "invalid_qty", msg)
			return
		}

		var modBytes []byte = nil
		if body.Modifiers != nil {
			if b, err := json.Marshal(body.Modifiers); err == nil {
				modBytes = b
			}
		}

		// Changing add-ons must re-fold the unit price, or unit_price_cents would
		// keep the old add-ons' money and platform_accuracy_check_addons() would
		// flag the line. Validate BEFORE the UPDATE — TxMiddleware commits on 4xx.
		var addOns *resolvedAddOns
		if addOnsSent {
			res, err := resolveAddOns(r.Context(), tx, menuItemID, body.AddOns)
			if err != nil {
				var ae *addOnError
				if errors.As(err, &ae) {
					writeErr(w, ae.status, ae.kind, ae.msg)
					return
				}
				writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
				return
			}
			addOns = &res
		}

		if _, err := tx.Exec(r.Context(), `
		UPDATE order_items
		SET qty       = COALESCE($2, qty),
		    notes     = COALESCE($3, notes),
		    modifiers = COALESCE($4::jsonb, modifiers)
		WHERE id = $1 AND voided_at IS NULL
	`, itemID, body.Qty, body.Notes, modBytes); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}

		t, _ := appctx.TenantFromContext(r.Context())
		if addOns != nil {
			if _, err := tx.Exec(r.Context(),
				`DELETE FROM order_item_modifiers WHERE order_item_id = $1`, itemID); err != nil {
				writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
				return
			}
			if err := insertAddOns(r.Context(), tx, t.ID, itemID, addOns.rows); err != nil {
				var ae *addOnError
				if errors.As(err, &ae) {
					writeErr(w, ae.status, ae.kind, ae.msg)
					return
				}
				writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
				return
			}
			// Re-fold onto the line's OWN base, which never changes here — the base
			// is what was captured from the menu when the line was created, so a
			// later menu reprice still doesn't rewrite this line.
			if _, err := tx.Exec(r.Context(), `
			UPDATE order_items
			SET unit_price_cents = base_price_cents + $2,
			    unit_cost_cents  = base_cost_cents + $3
			WHERE id = $1 AND voided_at IS NULL
		`, itemID, addOns.AddPriceCents, addOns.AddCostCents); err != nil {
				writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
				return
			}
		}
		// A qty or add-on edit moves the subtotal, so the promotion has to move too.
		promoUser, _ := appctx.UserFromContext(r.Context())
		if err := syncCategoryPromotions(r.Context(), tx, orderID, promoUser.ID); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		if err := audit.Log(r.Context(), tx, audit.Entry{
			Action: "update", Entity: "order_item", EntityID: &itemID,
			Summary: "updated order item",
		}); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		hub.BroadcastAfterCommit(r.Context(), t.ID, realtime.Event{
			Topic:  realtime.TopicOrders,
			Action: "order.item.updated",
			Ref:    map[string]any{"order_id": orderID.String(), "item_id": itemID.String()},
		})
		w.WriteHeader(http.StatusNoContent)
	}
}

// =========================================================================
// SEND TO KITCHEN — POST /v1/orders/:id/send-to-kitchen
// Flips all 'pending' items on this order to 'in_progress'.
// =========================================================================

func SendOrderToKitchen(hub *realtime.Hub) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		orderID, err := uuid.Parse(chi.URLParam(r, "id"))
		if err != nil {
			writeErr(w, http.StatusBadRequest, "bad_request", "invalid order id")
			return
		}
		log := appctx.Logger(r.Context())
		log.DebugContext(r.Context(), "orders.send_to_kitchen", "order_id", orderID)
		tx := appctx.Tx(r.Context())
		t, _ := appctx.TenantFromContext(r.Context())

		// A tab cancelled on another device has nothing left to cook. Unknown ids
		// and settled tabs keep answering "0 sent", which an offline replay relies on.
		if status, err := lockOrder(r.Context(), tx, orderID); err != nil && !errors.Is(err, pgx.ErrNoRows) {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		} else if status == "cancelled" {
			writeErr(w, http.StatusConflict, "order_not_open", "this tab was cancelled — nothing was sent")
			return
		}

		// Each item's effective kitchen routing resolves item → category →
		// tenant default. The tenant default is derived from the two preference
		// toggles: auto-ready (skip cooking) and auto-serve (skip the serve tap).
		prefs := loadTenantPreferences(r.Context(), t.ID)
		tenantDefault := "cook"
		if prefs.AutoReadyOnSend && prefs.AutoServeOnReady {
			tenantDefault = "serve"
		} else if prefs.AutoReadyOnSend {
			tenantDefault = "ready"
		}

		// Resolve the routing inline and run one UPDATE per terminal status so
		// each RowsAffected() is a clean count. 'serve' skips the kitchen and the
		// serve tap (cigarettes, packaged resell goods) — stamp sent/ready/served
		// together so reporting still sees a full lifecycle. 'ready' skips only
		// cooking and lands in the KDS Ready column for a waiter to hand over.
		// 'cook' is the normal in_progress ticket.
		const resolve = `COALESCE(NULLIF(mi.kitchen_behavior,'inherit'), NULLIF(mc.kitchen_behavior,'inherit'), $2)`
		// The prep destination resolves item → category → the tenant's default
		// outlet, and is denormalised onto the row so the KDS board stays put
		// even if a category is later re-pointed.
		const outletResolve = `outlet_id = COALESCE(mi.outlet_id, mc.outlet_id, (SELECT o.id FROM outlets o WHERE o.is_default AND o.deleted_at IS NULL LIMIT 1))`
		base := `
		FROM menu_items mi, menu_categories mc
		WHERE oi.order_id = $1
		  AND mi.id = oi.menu_item_id
		  AND mc.id = mi.category_id
		  AND oi.kitchen_status = 'pending'
		  AND oi.voided_at IS NULL
		  AND ` + resolve

		served, err := tx.Exec(r.Context(), `
		UPDATE order_items oi
		SET kitchen_status = 'served',
		    `+outletResolve+`,
		    sent_to_kitchen_at = now(), ready_at = now(), served_at = now()`+base+` = 'serve'`, orderID, tenantDefault)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}

		ready, err := tx.Exec(r.Context(), `
		UPDATE order_items oi
		SET kitchen_status = 'ready',
		    `+outletResolve+`,
		    sent_to_kitchen_at = now(), ready_at = now()`+base+` = 'ready'`, orderID, tenantDefault)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}

		toKitchen, err := tx.Exec(r.Context(), `
		UPDATE order_items oi
		SET kitchen_status = 'in_progress',
		    `+outletResolve+`,
		    sent_to_kitchen_at = now()`+base+` = 'cook'`, orderID, tenantDefault)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}

		cookCount := toKitchen.RowsAffected()
		readyCount := ready.RowsAffected()
		servedCount := served.RowsAffected()
		total := cookCount + readyCount + servedCount
		// Both cooked and auto-ready items show on the kitchen board (the latter
		// in the Ready column), so a board landing covers either.
		boardCount := cookCount + readyCount
		if total > 0 {
			if boardCount > 0 {
				hub.BroadcastAfterCommit(r.Context(), t.ID, realtime.Event{
					Topic:  realtime.TopicKitchen,
					Action: "tickets.new",
					Ref:    map[string]any{"order_id": orderID.String(), "count": boardCount},
				})
			}
			hub.BroadcastAfterCommit(r.Context(), t.ID, realtime.Event{
				Topic:  realtime.TopicOrders,
				Action: "order.items.sent",
				Ref:    map[string]any{"order_id": orderID.String()},
			})
			summary := fmt.Sprintf("sent %d item(s) to kitchen", boardCount)
			if servedCount > 0 {
				summary = fmt.Sprintf("%s, auto-served %d", summary, servedCount)
			}
			if err := audit.Log(r.Context(), tx, audit.Entry{
				Action: "update", Entity: "order", EntityID: &orderID,
				Summary: summary,
			}); err != nil {
				writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
				return
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"sent": total, "to_kitchen": cookCount, "marked_ready": readyCount, "auto_served": servedCount})
	}
}

// =========================================================================
// VOID AN ITEM — POST /v1/orders/:id/items/:itemId/void
// Manager approval enforced in M11; for now any member can void with reason.
// =========================================================================

func VoidOrderItem(hub *realtime.Hub) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		itemID, err := uuid.Parse(chi.URLParam(r, "itemId"))
		if err != nil {
			writeErr(w, http.StatusBadRequest, "bad_request", "invalid item id")
			return
		}
		orderID, err := uuid.Parse(chi.URLParam(r, "id"))
		if err != nil {
			writeErr(w, http.StatusBadRequest, "bad_request", "invalid order id")
			return
		}
		user, _ := appctx.UserFromContext(r.Context())

		var body struct {
			Reason string `json:"reason"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeErr(w, http.StatusBadRequest, "bad_request", err.Error())
			return
		}

		log := appctx.Logger(r.Context())
		log.DebugContext(r.Context(), "orders.void_item",
			"item_id", itemID, "has_reason", body.Reason != "")

		// Pre-kitchen voids are friction-free: any active member can drop
		// a pending line with no reason and no manager approval. Once the
		// ticket has gone to the kitchen we treat it as a financial event:
		// reason becomes mandatory and an approver is required.
		tx := appctx.Tx(r.Context())
		if _, err := lockOrder(r.Context(), tx, orderID); err != nil && !errors.Is(err, pgx.ErrNoRows) {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		var kitchenStatus, orderStatus string
		var voidedAt *time.Time
		// Joined to orders and scoped to the {id} in the path: a line may only be
		// voided through its own order, and only while that order is still open.
		// Once an order closes its money columns are frozen snapshots, so voiding
		// a line then would desync total_cents from the line sum forever and break
		// the payments-equal-total invariant the close guard established.
		if err := tx.QueryRow(r.Context(), `
			SELECT oi.kitchen_status::text, oi.voided_at, o.status::text
			FROM order_items oi
			JOIN orders o ON o.id = oi.order_id
			WHERE oi.id = $1 AND oi.order_id = $2
		`, itemID, orderID).Scan(&kitchenStatus, &voidedAt, &orderStatus); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeErr(w, http.StatusNotFound, "not_found", "")
				return
			}
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		// Replay-safe: voiding an already-voided line is a no-op success, not
		// a 404 — an offline-queue retry must not surface as an error.
		if voidedAt != nil {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if orderStatus != "open" {
			writeErr(w, http.StatusConflict, "order_not_open",
				"cannot void a line on a "+orderStatus+" order — its totals are final")
			return
		}
		alreadySent := kitchenStatus != "pending"

		// Permission gate is mounted on the route (order:void_item). The
		// post-kitchen path still requires a reason so the audit log captures
		// why; the actor is the approver now that PIN-approvals are gone.
		if alreadySent && body.Reason == "" {
			writeErr(w, http.StatusBadRequest, "reason_required",
				"reason is required for items already sent to the kitchen")
			return
		}
		approverID := user.ID

		cmd, err := tx.Exec(r.Context(), `
			UPDATE order_items
			SET voided_at                = now(),
			    voided_by_user_id        = $2,
			    void_reason              = $3,
			    void_approved_by_user_id = $4
			WHERE id = $1 AND order_id = $5 AND voided_at IS NULL
		`, itemID, user.ID, body.Reason, approverID, orderID)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		if cmd.RowsAffected() == 0 {
			writeErr(w, http.StatusNotFound, "not_found", "")
			return
		}

		// A voided line drops out of the subtotal, so the promotion shrinks with
		// it — otherwise voiding the only discounted dish leaves its discount on
		// the bill.
		if err := syncCategoryPromotions(r.Context(), tx, orderID, user.ID); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}

		t, _ := appctx.TenantFromContext(r.Context())
		auditEvent(r.Context(), "order.item.voided", "order_item", itemID.String(), map[string]any{
			"reason":      body.Reason,
			"approver_id": approverID.String(),
		})
		summary := "voided order item"
		if body.Reason != "" {
			summary = fmt.Sprintf("voided order item (%s)", body.Reason)
		}
		if err := audit.Log(r.Context(), tx, audit.Entry{
			Action: "void", Entity: "order_item", EntityID: &itemID,
			Summary: summary,
		}); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		hub.BroadcastAfterCommit(r.Context(), t.ID, realtime.Event{
			Topic:  realtime.TopicKitchen,
			Action: "ticket.voided",
			Ref:    map[string]any{"order_id": orderID.String(), "item_id": itemID.String()},
		})
		hub.BroadcastAfterCommit(r.Context(), t.ID, realtime.Event{
			Topic:  realtime.TopicOrders,
			Action: "order.item.voided",
			Ref:    map[string]any{"order_id": orderID.String(), "item_id": itemID.String()},
		})
		w.WriteHeader(http.StatusNoContent)
	}
}

// =========================================================================
// CANCEL an order — POST /v1/orders/:id/cancel
// Allowed only if no items have been sent to kitchen.
// =========================================================================

func CancelOrder(hub *realtime.Hub) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		orderID, err := uuid.Parse(chi.URLParam(r, "id"))
		if err != nil {
			writeErr(w, http.StatusBadRequest, "bad_request", "invalid id")
			return
		}
		log := appctx.Logger(r.Context())
		log.DebugContext(r.Context(), "orders.cancel", "order_id", orderID)
		tx := appctx.Tx(r.Context())

		// Held from here so neither a payment nor a send can slip in between the
		// checks below and the cancel.
		if _, err := lockOrder(r.Context(), tx, orderID); err != nil && !errors.Is(err, pgx.ErrNoRows) {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}

		var sentCount int
		if err := tx.QueryRow(r.Context(), `
		SELECT count(*) FROM order_items
		WHERE order_id = $1 AND sent_to_kitchen_at IS NOT NULL AND voided_at IS NULL
	`, orderID).Scan(&sentCount); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		if sentCount > 0 {
			writeErr(w, http.StatusConflict, "items_in_kitchen",
				"cannot cancel — items are with the kitchen; void them first")
			return
		}

		// Recorded payments survive a cancellation (no aggregate filters order
		// status when summing payments), so cancelling a paid order would leave
		// cash in the drawer and the account buckets with no sale behind it —
		// permanently. The merge path already refuses this; so must cancel.
		var payCount int
		if err := tx.QueryRow(r.Context(),
			`SELECT count(*) FROM payments WHERE order_id = $1`, orderID,
		).Scan(&payCount); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		if payCount > 0 {
			writeErr(w, http.StatusConflict, "settle_before_cancel",
				"this order already has recorded payments — remove them before cancelling")
			return
		}

		var serviceTableID *uuid.UUID
		if err := tx.QueryRow(r.Context(), `
		UPDATE orders
		SET status = 'cancelled', cancelled_at = now()
		WHERE id = $1 AND status = 'open'
		RETURNING service_table_id
	`, orderID).Scan(&serviceTableID); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeErr(w, http.StatusNotFound, "not_found", "")
				return
			}
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		// Free the table.
		if serviceTableID != nil {
			_, _ = tx.Exec(r.Context(),
				`UPDATE service_tables SET status = 'free' WHERE id = $1 AND status = 'occupied'`,
				*serviceTableID)
		}
		t, _ := appctx.TenantFromContext(r.Context())
		hub.BroadcastAfterCommit(r.Context(), t.ID, realtime.Event{
			Topic:  realtime.TopicTables,
			Action: "table.freed",
			Ref:    map[string]any{"order_id": orderID.String(), "service_table_id": ifNotNilUUID(serviceTableID)},
		})
		hub.BroadcastAfterCommit(r.Context(), t.ID, realtime.Event{
			Topic:  realtime.TopicOrders,
			Action: "order.cancelled",
			Ref:    map[string]any{"order_id": orderID.String()},
		})
		if err := audit.Log(r.Context(), tx, audit.Entry{
			Action: "delete", Entity: "order", EntityID: &orderID,
			Summary: "cancelled order",
		}); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

// =========================================================================
// RENAME a tab — POST /v1/orders/:id/rename
// Body: { table_label: string }
//
// Sets the free-text label on a walk-in / "Unknown +" tab (one with no real
// table). Servers quick-open such a tab and name it later from the Tab page.
// Blank clears it back to the "Walk-in" / "Take-away" fallback. A tab on a real
// table can still be labelled, but the table's registry name takes display
// priority on the client, so the label is effectively a no-op there.
// =========================================================================

func RenameOrder(hub *realtime.Hub) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		orderID, err := uuid.Parse(chi.URLParam(r, "id"))
		if err != nil {
			writeErr(w, http.StatusBadRequest, "bad_request", "invalid order id")
			return
		}
		t, _ := appctx.TenantFromContext(r.Context())

		var body struct {
			TableLabel string `json:"table_label"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeErr(w, http.StatusBadRequest, "bad_request", err.Error())
			return
		}
		body.TableLabel = strings.TrimSpace(body.TableLabel)
		log := appctx.Logger(r.Context())
		log.DebugContext(r.Context(), "orders.rename", "order_id", orderID)
		tx := appctx.Tx(r.Context())

		// updated_at is bumped by the orders_updated_at trigger; RLS scopes the row.
		if err := tx.QueryRow(r.Context(), `
		UPDATE orders SET table_label = $1 WHERE id = $2 AND status = 'open'
		RETURNING id
	`, body.TableLabel, orderID).Scan(&orderID); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeErr(w, http.StatusNotFound, "not_found", "")
				return
			}
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}

		summary := "named tab " + body.TableLabel
		if body.TableLabel == "" {
			summary = "cleared tab name"
		}
		if err := audit.Log(r.Context(), tx, audit.Entry{
			Action: "rename", Entity: "order", EntityID: &orderID,
			Summary: summary,
		}); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}

		hub.BroadcastAfterCommit(r.Context(), t.ID, realtime.Event{
			Topic:  realtime.TopicOrders,
			Action: "order.updated",
			Ref:    map[string]any{"order_id": orderID.String()},
		})
		w.WriteHeader(http.StatusNoContent)
	}
}

// =========================================================================
// MOVE / MERGE a tab — POST /v1/orders/:id/move
// Body: { service_table_id: uuid|null } or { merge_into_order_id: uuid }
//
//   - null target    → detach to take-away (frees the old table)
//   - free table      → transfer the tab (frees old, occupies new)
//   - occupied table  → MERGE this tab's items + adjustments into the table's
//                       existing open order, then retire the (now empty)
//                       source order as cancelled.
//   - merge_into_order_id → MERGE into that open order directly. This is how two
//                       takeaway tabs become one (neither has a table to name),
//                       and how a seated tab folds into a takeaway.
//
// Handles the "guests changed tables mid-order", "assign a walk-in tab to a
// table" and "these two takeaways are one party" flows from one place so
// there's a single, well-tested path — every merge goes through mergeOrderInto.
// =========================================================================

func MoveOrder(hub *realtime.Hub) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		orderID, err := uuid.Parse(chi.URLParam(r, "id"))
		if err != nil {
			writeErr(w, http.StatusBadRequest, "bad_request", "invalid order id")
			return
		}
		// json.RawMessage for service_table_id so "absent" and "null" differ:
		// null is a real request (detach to take-away), absent is not.
		var body struct {
			ServiceTableID   json.RawMessage `json:"service_table_id"`
			MergeIntoOrderID *uuid.UUID      `json:"merge_into_order_id"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeErr(w, http.StatusBadRequest, "bad_request", err.Error())
			return
		}
		var tableTarget *uuid.UUID
		if len(body.ServiceTableID) > 0 && string(body.ServiceTableID) != "null" {
			var id uuid.UUID
			if err := json.Unmarshal(body.ServiceTableID, &id); err != nil {
				writeErr(w, http.StatusBadRequest, "bad_request", "invalid service_table_id")
				return
			}
			tableTarget = &id
		}
		// One destination per request. A table AND an order is ambiguous — which
		// one did the cashier tap? Refuse rather than guess.
		if body.MergeIntoOrderID != nil && len(body.ServiceTableID) > 0 {
			writeErr(w, http.StatusBadRequest, "bad_request",
				"send service_table_id or merge_into_order_id, not both")
			return
		}
		log := appctx.Logger(r.Context())
		log.DebugContext(r.Context(), "orders.move",
			"order_id", orderID, "target_table", ifNotNilUUID(tableTarget),
			"merge_into", ifNotNilUUID(body.MergeIntoOrderID))
		tx := appctx.Tx(r.Context())
		user, _ := appctx.UserFromContext(r.Context())

		// Source must exist + be open.
		var status string
		var srcTable, srcStay *uuid.UUID
		if err := tx.QueryRow(r.Context(),
			`SELECT status::text, service_table_id, stay_id FROM orders WHERE id = $1`, orderID,
		).Scan(&status, &srcTable, &srcStay); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeErr(w, http.StatusNotFound, "not_found", "order not found")
				return
			}
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		if status != "open" {
			writeErr(w, http.StatusConflict, "order_not_open", "only an open tab can be moved")
			return
		}
		// Anything may be moved INTO a room's tab, but a room's own tab stays with
		// the room: elsewhere it would drop off the guest's bill.
		if srcStay != nil {
			writeErr(w, http.StatusConflict, "room_order",
				"this order belongs to a room — to move the guest, change their room on the Stays page")
			return
		}

		if body.MergeIntoOrderID != nil {
			mergeIntoOrder(w, r, hub, tx, orderID, srcTable, *body.MergeIntoOrderID, user.ID)
			return
		}

		target := tableTarget

		// No-op: the tab is already where it's being moved to.
		if uuidPtrEqual(srcTable, target) {
			writeJSON(w, http.StatusOK, map[string]any{"order_id": orderID.String(), "merged": false})
			return
		}

		// order_type is deliberately NOT touched anywhere in this handler. Moving
		// a tab says where the guest is sitting, not where the food is going: a
		// delivery order parked on a table while it waits for the rider must
		// not silently become dine-in, and detaching a dine-in tab to free its
		// table does not make it a takeaway. Changing the channel is its own
		// explicit act — POST /orders/{id}/type. See migration 0081.
		//
		// Resolve target label + whether it already carries an open tab.
		targetLabel := "take-away"
		var mergeInto *uuid.UUID
		if target != nil {
			if err := tx.QueryRow(r.Context(),
				`SELECT name FROM service_tables WHERE id = $1 AND deleted_at IS NULL`, *target,
			).Scan(&targetLabel); err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					writeErr(w, http.StatusBadRequest, "table_not_found", "target table not found")
					return
				}
				writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
				return
			}
			var existing uuid.UUID
			err := tx.QueryRow(r.Context(),
				`SELECT id FROM orders WHERE service_table_id = $1 AND status = 'open' AND id <> $2`,
				*target, orderID,
			).Scan(&existing)
			if err == nil {
				mergeInto = &existing
			} else if !errors.Is(err, pgx.ErrNoRows) {
				writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
				return
			}
		}

		resultID := orderID
		merged := false
		summary := ""

		if mergeInto != nil {
			if !runMerge(w, r, tx, orderID, *mergeInto, targetLabel, user.ID) {
				return
			}
			resultID = *mergeInto
			merged = true
			summary = fmt.Sprintf("merged tab into %s", targetLabel)
		} else {
			// TRANSFER or DETACH — re-point the order itself.
			if _, err := tx.Exec(r.Context(),
				`UPDATE orders SET service_table_id = $2 WHERE id = $1`, orderID, target); err != nil {
				if isUniqueViolation(err) {
					writeErr(w, http.StatusConflict, "tab_already_open", "that table already has an open tab")
					return
				}
				writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
				return
			}
			if target != nil {
				_, _ = tx.Exec(r.Context(),
					`UPDATE service_tables SET status = 'occupied' WHERE id = $1 AND status <> 'occupied'`, *target)
				summary = fmt.Sprintf("moved tab to %s", targetLabel)
			} else {
				summary = "moved tab to take-away"
			}
		}

		finishMove(w, r, hub, tx, orderID, resultID, srcTable, target, merged, summary)
	}
}

// finishMove is the shared tail of every move and merge: free the vacated
// table, audit, broadcast, respond.
func finishMove(
	w http.ResponseWriter, r *http.Request, hub *realtime.Hub, tx pgx.Tx,
	orderID, resultID uuid.UUID, srcTable, target *uuid.UUID, merged bool, summary string,
) {
	t, _ := appctx.TenantFromContext(r.Context())

	// Free the vacated table in every branch (transfer, detach, merge). A
	// frictionless 'free' (not 'dirty') keeps a wrong-table correction quick.
	if srcTable != nil {
		_, _ = tx.Exec(r.Context(),
			`UPDATE service_tables SET status = 'free' WHERE id = $1 AND status IN ('occupied', 'dirty')`,
			*srcTable)
	}

	if err := audit.Log(r.Context(), tx, audit.Entry{
		Action: "update", Entity: "order", EntityID: &orderID, Summary: summary,
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}

	hub.BroadcastAfterCommit(r.Context(), t.ID, realtime.Event{
		Topic:  realtime.TopicTables,
		Action: "table.moved",
		Ref: map[string]any{
			"order_id": orderID.String(),
			"from":     ifNotNilUUID(srcTable),
			"to":       ifNotNilUUID(target),
		},
	})
	// Invalidate both the source (now retired on merge) and the destination
	// order detail on every connected client.
	hub.BroadcastAfterCommit(r.Context(), t.ID, realtime.Event{
		Topic:  realtime.TopicOrders,
		Action: "order.moved",
		Ref:    map[string]any{"order_id": orderID.String()},
	})
	if resultID != orderID {
		hub.BroadcastAfterCommit(r.Context(), t.ID, realtime.Event{
			Topic:  realtime.TopicOrders,
			Action: "order.moved",
			Ref:    map[string]any{"order_id": resultID.String()},
		})
	}

	writeJSON(w, http.StatusOK, map[string]any{"order_id": resultID.String(), "merged": merged})
}

// mergeIntoOrder handles { merge_into_order_id }: fold the source tab into a
// specific open order, whether or not that order holds a table.
func mergeIntoOrder(
	w http.ResponseWriter, r *http.Request, hub *realtime.Hub, tx pgx.Tx,
	srcID uuid.UUID, srcTable *uuid.UUID, dstID uuid.UUID, userID uuid.UUID,
) {
	if dstID == srcID {
		writeErr(w, http.StatusBadRequest, "bad_request", "a tab cannot be merged into itself")
		return
	}
	var dstStatus, dstLabel string
	var dstTable *uuid.UUID
	if err := tx.QueryRow(r.Context(), `
		SELECT o.status::text, o.service_table_id,
		       COALESCE(st.name, NULLIF(btrim(o.table_label), ''),
		         CASE o.order_type WHEN 'takeaway' THEN 'Takeaway'
		                           WHEN 'delivery' THEN 'Delivery' ELSE 'Dine-in' END)
		FROM orders o
		LEFT JOIN service_tables st ON st.id = o.service_table_id
		WHERE o.id = $1
	`, dstID).Scan(&dstStatus, &dstTable, &dstLabel); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeErr(w, http.StatusNotFound, "target_not_found", "the tab to merge into was not found")
			return
		}
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	if dstStatus != "open" {
		writeErr(w, http.StatusConflict, "target_not_open", "the tab to merge into is no longer open")
		return
	}
	if !runMerge(w, r, tx, srcID, dstID, dstLabel, userID) {
		return
	}
	finishMove(w, r, hub, tx, srcID, dstID, srcTable, dstTable, true,
		fmt.Sprintf("merged tab into %s", dstLabel))
}

// runMerge folds src into dst inside the caller's transaction: every item,
// adjustment and QR reward moves, the destination's category promotions are
// rebuilt, and the (now empty) source is retired as cancelled. It writes the
// error response itself and returns false when the merge is refused.
//
// Every merge — onto an occupied table or into a named order — goes through
// here, so the guards cannot drift apart between the two entry points.
func runMerge(
	w http.ResponseWriter, r *http.Request, tx pgx.Tx,
	srcID, dstID uuid.UUID, dstLabel string, userID uuid.UUID,
) bool {
	ctx := r.Context()

	// Lock both rows in a fixed order so two cashiers merging A→B and B→A at
	// the same moment cannot deadlock or each fold into a tab the other closed.
	var srcMeal, dstMeal bool
	var srcLabel, dstOwnLabel string
	var dstTable *uuid.UUID
	rows, err := tx.Query(ctx, `
		SELECT id, is_staff_meal, btrim(table_label), service_table_id, status::text
		FROM orders WHERE id = ANY($1) ORDER BY id FOR UPDATE
	`, []uuid.UUID{srcID, dstID})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return false
	}
	found := 0
	for rows.Next() {
		var id uuid.UUID
		var meal bool
		var label, status string
		var table *uuid.UUID
		if err := rows.Scan(&id, &meal, &label, &table, &status); err != nil {
			rows.Close()
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return false
		}
		if status != "open" {
			rows.Close()
			writeErr(w, http.StatusConflict, "order_not_open", "both tabs must still be open to merge")
			return false
		}
		found++
		if id == srcID {
			srcMeal, srcLabel = meal, label
		} else {
			dstMeal, dstOwnLabel, dstTable = meal, label, table
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return false
	}
	if found != 2 {
		writeErr(w, http.StatusNotFound, "not_found", "order not found")
		return false
	}

	// A staff meal is never a sale (0085). Folding one into a paying tab would
	// bill the customer for the team's food; folding a paying tab into the
	// staff meal would make a sale vanish. Neither is a merge.
	if srcMeal || dstMeal {
		writeErr(w, http.StatusConflict, "staff_meal_merge",
			"staff meals can't be merged with a customer's tab")
		return false
	}

	// Refuse if money has already been recorded on the source — moving
	// payments between tabs is a settlement event, not a move.
	var payCount int
	if err := tx.QueryRow(ctx,
		`SELECT count(*) FROM payments WHERE order_id = $1`, srcID,
	).Scan(&payCount); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return false
	}
	if payCount > 0 {
		writeErr(w, http.StatusConflict, "settle_before_merge",
			"this tab already has recorded payments — settle or remove them before merging")
		return false
	}

	// One QR reward per bill (engage_redemptions' partial unique index). If both
	// carry one, the cashier has to choose which to keep; otherwise the reward
	// travels with its discount row instead of being stranded on a cancelled tab.
	var srcRewards, dstRewards int
	if err := tx.QueryRow(ctx, `
		SELECT count(*) FILTER (WHERE order_id = $1), count(*) FILTER (WHERE order_id = $2)
		FROM engage_redemptions
		WHERE order_id IN ($1, $2) AND reverted_at IS NULL
	`, srcID, dstID).Scan(&srcRewards, &dstRewards); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return false
	}
	if srcRewards > 0 && dstRewards > 0 {
		writeErr(w, http.StatusConflict, "two_rewards",
			"both tabs have a QR reward applied — remove one before merging")
		return false
	}

	// The source's category-promotion rows are derived from ITS basket, and
	// syncCategoryPromotions below rebuilds the destination's from the combined
	// one — so drop them rather than carry them over. Carrying them relied on
	// the sync's DELETE, which a waived destination skips: the cashier's
	// removed promotion came back on the merged bill and survived close.
	if _, err := tx.Exec(ctx,
		`DELETE FROM order_adjustments WHERE order_id = $1 AND menu_category_id IS NOT NULL`, srcID,
	); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return false
	}

	// Re-point items, adjustments and rewards onto the destination tab.
	for _, q := range []string{
		`UPDATE order_items SET order_id = $2 WHERE order_id = $1`,
		`UPDATE order_adjustments SET order_id = $2 WHERE order_id = $1`,
		`UPDATE engage_redemptions SET order_id = $2 WHERE order_id = $1`,
	} {
		if _, err := tx.Exec(ctx, q, srcID, dstID); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return false
		}
	}

	// Each tab arrived with its own category-promotion rows. Rebuild them
	// against the combined basket — otherwise a category is discounted twice.
	if err := syncCategoryPromotions(ctx, tx, dstID, userID); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return false
	}

	// "Ram" merged into an unnamed takeaway should still be Ram's order: the
	// destination keeps its own name, but borrows the source's when it has none.
	if dstTable == nil && dstOwnLabel == "" && srcLabel != "" {
		if _, err := tx.Exec(ctx,
			`UPDATE orders SET table_label = $2 WHERE id = $1`, dstID, srcLabel); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return false
		}
	}

	// Retire the (now empty) source. Done directly so the kitchen-sent guard on
	// CancelOrder doesn't block it — its items already moved.
	mergeNote := fmt.Sprintf("merged into %s", dstLabel)
	if _, err := tx.Exec(ctx, `
		UPDATE orders
		SET status = 'cancelled', cancelled_at = now(),
		    notes = CASE WHEN notes = '' THEN $2 ELSE notes || ' · ' || $2 END
		WHERE id = $1 AND status = 'open'
	`, srcID, mergeNote); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return false
	}
	return true
}

func ifNotNilUUID(p *uuid.UUID) any {
	if p == nil {
		return nil
	}
	return p.String()
}

// uuidPtrEqual reports whether two optional UUIDs point at the same value
// (both nil counts as equal — used to short-circuit a no-op table move).
func uuidPtrEqual(a, b *uuid.UUID) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// =========================================================================
// helpers
// =========================================================================

// isUniqueViolation matches pgcode 23505 by string, which survives wrapping
// by drivers and middleware that do not preserve the concrete error type.
// Use uniqueViolationOn below when the specific constraint matters.
func isUniqueViolation(err error) bool {
	if err == nil {
		return false
	}
	s := err.Error()
	return contains(s, "23505") || contains(s, "duplicate key")
}

// uniqueViolationOn reports whether err is a 23505 raised by a specific
// constraint/index. Two unique indexes on one table need two different
// messages — "that name is taken" and "that SKU is taken" are not
// interchangeable to the person retyping the form. The constraint name is read
// from the structured pg error where available, falling back to a substring
// match on the message text (which pg includes as `... violates unique
// constraint "<name>"`) so this keeps working through wrapped errors.
func uniqueViolationOn(err error, constraint string) bool {
	if !isUniqueViolation(err) {
		return false
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.ConstraintName != "" {
		return pgErr.ConstraintName == constraint
	}
	return contains(err.Error(), constraint)
}

func contains(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}
