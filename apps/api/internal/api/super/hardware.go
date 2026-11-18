package super

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/pewssh/cafe-mgmt/api/internal/appctx"
	"github.com/pewssh/cafe-mgmt/api/internal/audit"
)

// Hardware we buy and resell (0099).
//
// Perpetual inventory at weighted-average cost. A purchase moves money into
// stock on hand (an asset); a sale books revenue and, as cost of goods sold,
// its share of the stock's remaining cost at the moment it is recorded. That
// cost is snapshotted on the sale, so later purchases never rewrite an old
// sale's profit. Nothing about stock is stored: units and remaining cost are
// summed from the two ledgers, the same "derive, never store" rule as cash.

var receivedIntoSaleKinds = map[string]bool{"bank": true, "wallet": true, "cash": true}

// stock is one product's position: units on hand and their remaining cost.
type stock struct{ units, cost int64 }

// avgCost is the weighted-average cost of one unit, rounded to the paisa. For
// display only — sales take their cost from costOf, which never rounds a unit.
func (s stock) avgCost() int64 {
	if s.units <= 0 {
		return 0
	}
	return (s.cost + s.units/2) / s.units
}

// costOf is the cost of goods sold for qty units out of this stock: its
// proportional share of the remaining cost, rounded half up. Selling every
// unit left takes exactly the cost left, so no paisa of residue outlives the
// last unit.
func (s stock) costOf(qty int64) int64 {
	if qty >= s.units {
		return s.cost
	}
	return (s.cost*qty + s.units/2) / s.units
}

// lockProduct serialises every write that moves a product's stock. Two sales
// recorded at once would otherwise both see the same units on hand, both pass
// the stock check, and both snapshot the same average cost.
func lockProduct(ctx context.Context, tx pgx.Tx, id uuid.UUID) (name string, found bool, err error) {
	err = tx.QueryRow(ctx, `SELECT name FROM platform_products WHERE id = $1 FOR UPDATE`, id).Scan(&name)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	return name, err == nil, err
}

// stockOf derives a product's position from its live purchases and sales.
// Only stable under lockProduct.
func stockOf(ctx context.Context, tx pgx.Tx, productID uuid.UUID) (stock, error) {
	var s stock
	err := tx.QueryRow(ctx, `
		SELECT
			COALESCE((SELECT SUM(qty) FROM platform_stock_purchases
			          WHERE product_id = $1 AND deleted_at IS NULL), 0)::bigint
		  - COALESCE((SELECT SUM(qty) FROM platform_hardware_sales
			          WHERE product_id = $1 AND deleted_at IS NULL), 0)::bigint,
			COALESCE((SELECT SUM(qty * unit_cost_cents) FROM platform_stock_purchases
			          WHERE product_id = $1 AND deleted_at IS NULL), 0)::bigint
		  - COALESCE((SELECT SUM(cost_cents) FROM platform_hardware_sales
			          WHERE product_id = $1 AND deleted_at IS NULL), 0)::bigint
	`, productID).Scan(&s.units, &s.cost)
	return s, err
}

// HardwareProduct is one stocked model with its position and its trading in
// the selected range.
type HardwareProduct struct {
	ID              uuid.UUID `json:"id"`
	Name            string    `json:"name"`
	SKU             string    `json:"sku"`
	Active          bool      `json:"active"`
	OnHand          int64     `json:"on_hand"`
	AvgCostCents    int64     `json:"avg_cost_cents"`
	StockValueCents int64     `json:"stock_value_cents"`
	SoldQty         int64     `json:"sold_qty"`
	RevenueCents    int64     `json:"revenue_cents"`
	CostCents       int64     `json:"cost_cents"`
	ProfitCents     int64     `json:"profit_cents"`
}

// HardwareMovement is one purchase or sale.
type HardwareMovement struct {
	ID          uuid.UUID `json:"id"`
	Kind        string    `json:"kind"` // purchase | sale
	ProductID   uuid.UUID `json:"product_id"`
	ProductName string    `json:"product_name"`
	Qty         int64     `json:"qty"`
	// Unit cost for a purchase, unit price for a sale.
	UnitCents  int64 `json:"unit_cents"`
	TotalCents int64 `json:"total_cents"`
	// Sales only: cost of goods sold and the resulting profit.
	CostCents   *int64 `json:"cost_cents,omitempty"`
	ProfitCents *int64 `json:"profit_cents,omitempty"`
	OccurredOn  string `json:"occurred_on"`
	// paid_from for a purchase, received_into for a sale.
	Account    string     `json:"account"`
	PersonName *string    `json:"person_name,omitempty"`
	TenantID   *uuid.UUID `json:"tenant_id,omitempty"`
	CafeName   *string    `json:"cafe_name,omitempty"`
	Vendor     string     `json:"vendor"`
	Note       string     `json:"note"`
	// Went through someone's collected cash. The custody ledger is
	// append-only, so these can't be deleted here.
	CashLinked bool `json:"cash_linked"`
}

// ListHardware — GET /v1/super/finance/hardware?from&to.
//
// Stock positions are all-time ("what's on the shelf now"); sold quantities,
// revenue, cost and profit, and the movement list, follow the range.
func ListHardware(w http.ResponseWriter, r *http.Request) {
	from, to, ok := parseRange(w, r)
	if !ok {
		return
	}
	tx := appctx.Tx(r.Context())

	rows, err := tx.Query(r.Context(), `
		WITH bought AS (
			SELECT product_id, SUM(qty)::bigint AS qty, SUM(qty * unit_cost_cents)::bigint AS cost
			FROM platform_stock_purchases WHERE deleted_at IS NULL GROUP BY product_id
		), sold AS (
			SELECT product_id, SUM(qty)::bigint AS qty, SUM(cost_cents)::bigint AS cost
			FROM platform_hardware_sales WHERE deleted_at IS NULL GROUP BY product_id
		), traded AS (
			SELECT product_id, SUM(qty)::bigint AS qty,
			       SUM(qty * unit_price_cents)::bigint AS revenue, SUM(cost_cents)::bigint AS cost
			FROM platform_hardware_sales
			WHERE deleted_at IS NULL AND occurred_on >= $1::date AND occurred_on <= $2::date
			GROUP BY product_id
		)
		SELECT p.id, p.name, p.sku, p.active,
		       COALESCE(b.qty, 0) - COALESCE(s.qty, 0),
		       COALESCE(b.cost, 0) - COALESCE(s.cost, 0),
		       COALESCE(t.qty, 0), COALESCE(t.revenue, 0), COALESCE(t.cost, 0)
		FROM platform_products p
		LEFT JOIN bought b ON b.product_id = p.id
		LEFT JOIN sold   s ON s.product_id = p.id
		LEFT JOIN traded t ON t.product_id = p.id
		ORDER BY p.active DESC, lower(p.name)
	`, from, to)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	products := []HardwareProduct{}
	var totals struct {
		OnHand          int64 `json:"on_hand"`
		StockValueCents int64 `json:"stock_value_cents"`
		SoldQty         int64 `json:"sold_qty"`
		RevenueCents    int64 `json:"revenue_cents"`
		CostCents       int64 `json:"cost_cents"`
		ProfitCents     int64 `json:"profit_cents"`
	}
	for rows.Next() {
		var p HardwareProduct
		var st stock
		if err := rows.Scan(&p.ID, &p.Name, &p.SKU, &p.Active, &st.units, &st.cost,
			&p.SoldQty, &p.RevenueCents, &p.CostCents); err != nil {
			rows.Close()
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		p.OnHand, p.StockValueCents, p.AvgCostCents = st.units, st.cost, st.avgCost()
		p.ProfitCents = p.RevenueCents - p.CostCents
		products = append(products, p)
		totals.OnHand += p.OnHand
		totals.StockValueCents += p.StockValueCents
		totals.SoldQty += p.SoldQty
		totals.RevenueCents += p.RevenueCents
		totals.CostCents += p.CostCents
		totals.ProfitCents += p.ProfitCents
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}

	mrows, err := tx.Query(r.Context(), `
		SELECT sp.id, 'purchase', sp.product_id, p.name, sp.qty::bigint, sp.unit_cost_cents,
		       NULL::bigint, to_char(sp.occurred_on, 'YYYY-MM-DD'), sp.paid_from, pp.name,
		       NULL::uuid, NULL::text, sp.vendor, sp.note,
		       EXISTS (SELECT 1 FROM platform_cash_entries ce WHERE ce.stock_purchase_id = sp.id),
		       sp.occurred_on, sp.created_at
		FROM platform_stock_purchases sp
		JOIN platform_products p ON p.id = sp.product_id
		LEFT JOIN platform_people pp ON pp.id = sp.paid_by_person_id
		WHERE sp.deleted_at IS NULL AND sp.occurred_on >= $1::date AND sp.occurred_on <= $2::date
		UNION ALL
		SELECT hs.id, 'sale', hs.product_id, p.name, hs.qty::bigint, hs.unit_price_cents,
		       hs.cost_cents, to_char(hs.occurred_on, 'YYYY-MM-DD'), hs.received_into, pp.name,
		       hs.tenant_id, t.name, '', hs.note,
		       EXISTS (SELECT 1 FROM platform_cash_entries ce WHERE ce.hardware_sale_id = hs.id),
		       hs.occurred_on, hs.created_at
		FROM platform_hardware_sales hs
		JOIN platform_products p ON p.id = hs.product_id
		LEFT JOIN platform_people pp ON pp.id = hs.collected_by_person_id
		LEFT JOIN tenants t ON t.id = hs.tenant_id
		WHERE hs.deleted_at IS NULL AND hs.occurred_on >= $1::date AND hs.occurred_on <= $2::date
		ORDER BY 16 DESC, 17 DESC
		LIMIT 500
	`, from, to)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	defer mrows.Close()
	movements := []HardwareMovement{}
	var purchasedCents int64
	for mrows.Next() {
		var m HardwareMovement
		var cost *int64
		var sortDay, sortCreated any
		if err := mrows.Scan(&m.ID, &m.Kind, &m.ProductID, &m.ProductName, &m.Qty, &m.UnitCents,
			&cost, &m.OccurredOn, &m.Account, &m.PersonName, &m.TenantID, &m.CafeName,
			&m.Vendor, &m.Note, &m.CashLinked, &sortDay, &sortCreated); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		m.TotalCents = m.Qty * m.UnitCents
		if m.Kind == "sale" && cost != nil {
			profit := m.TotalCents - *cost
			m.CostCents, m.ProfitCents = cost, &profit
		} else {
			purchasedCents += m.TotalCents
		}
		movements = append(movements, m)
	}
	if err := mrows.Err(); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"products": products, "movements": movements,
		"totals": totals, "purchased_cents": purchasedCents,
	})
}

// resolveProduct finds the product a purchase is for — by id, or by name,
// creating it when it's new — and locks it. Name matching ignores case, so
// "Xprinter 80mm" and "xprinter 80MM" are one product.
func resolveProduct(ctx context.Context, tx pgx.Tx, id *uuid.UUID, newName string) (uuid.UUID, string, *reqErr) {
	newName = strings.TrimSpace(newName)
	if (id == nil) == (newName == "") {
		return uuid.Nil, "", &reqErr{http.StatusBadRequest, "bad_request",
			"give either product_id or new_product_name"}
	}
	if id == nil {
		var pid uuid.UUID
		err := tx.QueryRow(ctx, `
			INSERT INTO platform_products (name) VALUES ($1)
			ON CONFLICT (lower(name)) DO UPDATE SET name = platform_products.name
			RETURNING id
		`, newName).Scan(&pid)
		if err != nil {
			return uuid.Nil, "", internalErr(err)
		}
		id = &pid
	}
	name, found, err := lockProduct(ctx, tx, *id)
	if err != nil {
		return uuid.Nil, "", internalErr(err)
	}
	if !found {
		return uuid.Nil, "", &reqErr{http.StatusBadRequest, "unknown_product", "no such product"}
	}
	return *id, name, nil
}

// CreateStockPurchase — POST /v1/super/finance/hardware/purchases
//
//	body: {product_id | new_product_name, qty, unit_cost_cents, occurred_on,
//	       vendor?, note?, paid_from, paid_by_person_id?}
//
// Funded exactly like an expense (resolveFunding), but lands in stock on hand
// rather than in expenses: buying a printer to resell is not a loss.
func CreateStockPurchase(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ProductID      *uuid.UUID `json:"product_id"`
		NewProductName string     `json:"new_product_name"`
		Qty            int64      `json:"qty"`
		UnitCostCents  int64      `json:"unit_cost_cents"`
		OccurredOn     string     `json:"occurred_on"`
		Vendor         string     `json:"vendor"`
		Note           string     `json:"note"`
		PaidFrom       string     `json:"paid_from"`
		PaidByID       *uuid.UUID `json:"paid_by_person_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "bad_request", "invalid json")
		return
	}
	if body.Qty <= 0 {
		writeErr(w, http.StatusBadRequest, "bad_request", "quantity must be at least 1")
		return
	}
	if body.UnitCostCents <= 0 {
		writeErr(w, http.StatusBadRequest, "bad_request", "unit cost must be more than zero")
		return
	}
	day, valid := parseDateOnly(body.OccurredOn)
	if !valid {
		writeErr(w, http.StatusBadRequest, "bad_request", "occurred_on must be a YYYY-MM-DD date")
		return
	}
	actor, _ := appctx.UserFromContext(r.Context())
	tx := appctx.Tx(r.Context())
	total := body.Qty * body.UnitCostCents

	payerName, ferr := resolveFunding(r.Context(), tx, body.PaidFrom, body.PaidByID, total)
	if ferr != nil {
		ferr.send(w)
		return
	}
	productID, productName, perr := resolveProduct(r.Context(), tx, body.ProductID, body.NewProductName)
	if perr != nil {
		perr.send(w)
		return
	}

	var id uuid.UUID
	if err := tx.QueryRow(r.Context(), `
		INSERT INTO platform_stock_purchases
			(product_id, qty, unit_cost_cents, occurred_on, vendor, note,
			 paid_from, paid_by_person_id, recorded_by)
		VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9)
		RETURNING id
	`, productID, body.Qty, body.UnitCostCents, day, strings.TrimSpace(body.Vendor),
		strings.TrimSpace(body.Note), body.PaidFrom, body.PaidByID, actor.ID).Scan(&id); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	what := strconv.FormatInt(body.Qty, 10) + " × " + productName
	if body.PaidFrom == "person_cash" {
		if _, err := tx.Exec(r.Context(), `
			INSERT INTO platform_cash_entries
				(person_id, kind, amount_cents, stock_purchase_id, notes, recorded_by)
			VALUES ($1, 'expense', $2, $3, $4, $5)
		`, *body.PaidByID, total, id, "Stock: "+what, actor.ID); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
	}

	summary := "bought " + what + " for " + audit.Money(total)
	switch body.PaidFrom {
	case "person_cash":
		summary += " from " + payerName + "'s cash"
	case "out_of_pocket":
		summary += " paid personally by " + payerName
	}
	logPlatform(r, tx, audit.PlatformEntry{Action: "finance.hardware_purchase", TargetID: id.String(),
		Summary: summary, Meta: map[string]any{"product_id": productID, "qty": body.Qty,
			"unit_cost_cents": body.UnitCostCents, "paid_from": body.PaidFrom}})
	writeJSON(w, http.StatusCreated, map[string]any{"id": id, "product_id": productID})
}

// DeleteStockPurchase — POST /v1/super/finance/hardware/purchases/{id}/delete.
//
// Soft delete, refused when:
//   - it was paid from someone's collected cash (append-only custody, the same
//     rule as DeleteExpense), or
//   - a live sale of the product was recorded after it. That sale's cost was
//     averaged over this purchase, so removing it would leave stock with a
//     negative value. Delete the later sales first.
func DeleteStockPurchase(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_request", "invalid id")
		return
	}
	tx := appctx.Tx(r.Context())

	var productID uuid.UUID
	err = tx.QueryRow(r.Context(),
		`SELECT product_id FROM platform_stock_purchases WHERE id = $1 AND deleted_at IS NULL`, id).Scan(&productID)
	if errors.Is(err, pgx.ErrNoRows) {
		writeErr(w, http.StatusNotFound, "not_found", "no such stock purchase")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	if _, _, err := lockProduct(r.Context(), tx, productID); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}

	var cashLinked, soldSince bool
	if err := tx.QueryRow(r.Context(), `
		SELECT
			EXISTS (SELECT 1 FROM platform_cash_entries WHERE stock_purchase_id = $1),
			EXISTS (SELECT 1 FROM platform_hardware_sales hs, platform_stock_purchases sp
			        WHERE sp.id = $1 AND hs.product_id = sp.product_id
			          AND hs.deleted_at IS NULL AND hs.created_at > sp.created_at)
	`, id).Scan(&cashLinked, &soldSince); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	if cashLinked {
		writeErr(w, http.StatusConflict, "linked_to_cash",
			"this was paid from someone's collected cash — record a correcting entry rather than deleting it")
		return
	}
	if soldSince {
		writeErr(w, http.StatusConflict, "sold_since",
			"units of this product were sold after this purchase, and their cost included it — delete those sales first")
		return
	}

	if _, err := tx.Exec(r.Context(),
		`UPDATE platform_stock_purchases SET deleted_at = now() WHERE id = $1`, id); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	logPlatform(r, tx, audit.PlatformEntry{Action: "finance.hardware_purchase_delete", TargetID: id.String(),
		Summary: "deleted a stock purchase"})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// CreateHardwareSale — POST /v1/super/finance/hardware/sales
//
//	body: {product_id, qty, unit_price_cents, occurred_on, tenant_id?,
//	       received_into: bank|wallet|cash, collected_by_person_id?, note?}
//
// Takes cost of goods sold from stock at its current average and snapshots it.
// Cash goes into the collector's custody, exactly like a cash subscription
// payment, so it is never untracked.
func CreateHardwareSale(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ProductID      uuid.UUID  `json:"product_id"`
		Qty            int64      `json:"qty"`
		UnitPriceCents int64      `json:"unit_price_cents"`
		OccurredOn     string     `json:"occurred_on"`
		TenantID       *uuid.UUID `json:"tenant_id"`
		ReceivedInto   string     `json:"received_into"`
		CollectorID    *uuid.UUID `json:"collected_by_person_id"`
		Note           string     `json:"note"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "bad_request", "invalid json")
		return
	}
	if body.Qty <= 0 {
		writeErr(w, http.StatusBadRequest, "bad_request", "quantity must be at least 1")
		return
	}
	if body.UnitPriceCents < 0 {
		writeErr(w, http.StatusBadRequest, "bad_request", "price can't be negative")
		return
	}
	if !receivedIntoSaleKinds[body.ReceivedInto] {
		writeErr(w, http.StatusBadRequest, "bad_request", "received_into must be bank, wallet or cash")
		return
	}
	if (body.ReceivedInto == "cash") != (body.CollectorID != nil) {
		writeErr(w, http.StatusBadRequest, "bad_request",
			"name who collected it when, and only when, it was paid in cash")
		return
	}
	day, valid := parseDateOnly(body.OccurredOn)
	if !valid {
		writeErr(w, http.StatusBadRequest, "bad_request", "occurred_on must be a YYYY-MM-DD date")
		return
	}
	actor, _ := appctx.UserFromContext(r.Context())
	tx := appctx.Tx(r.Context())

	var collectorName string
	if body.CollectorID != nil {
		name, found, err := personName(r.Context(), tx, *body.CollectorID)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		if !found {
			writeErr(w, http.StatusBadRequest, "unknown_person", "no such person in the registry")
			return
		}
		collectorName = name
	}

	// Checked up front rather than left to the FK: a 4xx still commits, and a
	// failed statement would have aborted the transaction under it.
	if body.TenantID != nil {
		var exists bool
		if err := tx.QueryRow(r.Context(),
			`SELECT EXISTS (SELECT 1 FROM tenants WHERE id = $1)`, *body.TenantID).Scan(&exists); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		if !exists {
			writeErr(w, http.StatusBadRequest, "unknown_tenant", "no such café")
			return
		}
	}

	productName, found, err := lockProduct(r.Context(), tx, body.ProductID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	if !found {
		writeErr(w, http.StatusBadRequest, "unknown_product", "no such product")
		return
	}
	st, err := stockOf(r.Context(), tx, body.ProductID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	if body.Qty > st.units {
		writeErr(w, http.StatusConflict, "insufficient_stock",
			"only "+strconv.FormatInt(st.units, 10)+" "+productName+" in stock")
		return
	}
	cost := st.costOf(body.Qty)
	total := body.Qty * body.UnitPriceCents

	var id uuid.UUID
	if err := tx.QueryRow(r.Context(), `
		INSERT INTO platform_hardware_sales
			(product_id, qty, unit_price_cents, cost_cents, tenant_id, received_into,
			 collected_by_person_id, occurred_on, note, recorded_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date, $9, $10)
		RETURNING id
	`, body.ProductID, body.Qty, body.UnitPriceCents, cost, body.TenantID, body.ReceivedInto,
		body.CollectorID, day, strings.TrimSpace(body.Note), actor.ID).Scan(&id); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	what := strconv.FormatInt(body.Qty, 10) + " × " + productName
	// A free (zero-price) unit hands over no cash, so there is nothing to hold.
	if body.ReceivedInto == "cash" && total > 0 {
		if _, err := tx.Exec(r.Context(), `
			INSERT INTO platform_cash_entries
				(person_id, kind, amount_cents, hardware_sale_id, notes, recorded_by)
			VALUES ($1, 'collection', $2, $3, $4, $5)
		`, *body.CollectorID, total, id, "Hardware sale: "+what, actor.ID); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
	}

	summary := "sold " + what + " for " + audit.Money(total) + " (profit " + audit.Money(total-cost) + ")"
	if collectorName != "" {
		summary += ", cash collected by " + collectorName
	}
	logPlatform(r, tx, audit.PlatformEntry{Action: "finance.hardware_sale", TargetID: id.String(),
		Summary: summary, Meta: map[string]any{"product_id": body.ProductID, "qty": body.Qty,
			"unit_price_cents": body.UnitPriceCents, "cost_cents": cost,
			"received_into": body.ReceivedInto, "tenant_id": body.TenantID}})
	writeJSON(w, http.StatusCreated, map[string]any{
		"id": id, "cost_cents": cost, "profit_cents": total - cost,
	})
}

// DeleteHardwareSale — POST /v1/super/finance/hardware/sales/{id}/delete.
//
// Soft delete: the units, and the cost snapshotted with them, go back on the
// shelf. Refused when the sale was collected in cash — that custody row is
// append-only, and deleting the sale alone would leave the collector holding
// money the books no longer explain.
func DeleteHardwareSale(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_request", "invalid id")
		return
	}
	tx := appctx.Tx(r.Context())

	var productID uuid.UUID
	err = tx.QueryRow(r.Context(),
		`SELECT product_id FROM platform_hardware_sales WHERE id = $1 AND deleted_at IS NULL`, id).Scan(&productID)
	if errors.Is(err, pgx.ErrNoRows) {
		writeErr(w, http.StatusNotFound, "not_found", "no such sale")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	if _, _, err := lockProduct(r.Context(), tx, productID); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}

	var cashLinked bool
	if err := tx.QueryRow(r.Context(),
		`SELECT EXISTS (SELECT 1 FROM platform_cash_entries WHERE hardware_sale_id = $1)`, id).Scan(&cashLinked); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	if cashLinked {
		writeErr(w, http.StatusConflict, "linked_to_cash",
			"this was paid in cash into someone's hands — record a correcting entry rather than deleting it")
		return
	}
	if _, err := tx.Exec(r.Context(),
		`UPDATE platform_hardware_sales SET deleted_at = now() WHERE id = $1`, id); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	logPlatform(r, tx, audit.PlatformEntry{Action: "finance.hardware_sale_delete", TargetID: id.String(),
		Summary: "deleted a hardware sale"})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
