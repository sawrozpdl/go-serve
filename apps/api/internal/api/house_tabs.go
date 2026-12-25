package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/pewssh/cafe-mgmt/api/internal/appctx"
	"github.com/pewssh/cafe-mgmt/api/internal/audit"
)

// =========================================================================
// House tabs — named running ledgers for stakeholders.
//
// "Owner A walks in, eats a momo, signs it to his tab" — the cafe still
// recognises the revenue (it earned the money) but the cash isn't received
// yet. Closing a tab against a house tab inserts a payments row with
// method='house_tab' so the order's balance hits zero.  The cafe's
// receivable is tracked as: Σ method='house_tab' payments
// − Σ house_tab_settlements rows.
// =========================================================================

type HouseTab struct {
	ID           uuid.UUID `json:"id"`
	Name         string    `json:"name"`
	Notes        string    `json:"notes"`
	ContactPhone string    `json:"contact_phone"`
	IsActive     bool      `json:"is_active"`
	ChargedCents int64     `json:"charged_cents"`
	// SettledCents is money that actually arrived (kind='payment').
	SettledCents int64 `json:"settled_cents"`
	// WrittenOffCents is credit the cafe gave up on (kind='write_off'). Kept
	// apart from SettledCents because conflating them would report a bad debt
	// as a collection — see 0082 and money.go's vocabulary.
	WrittenOffCents int64 `json:"written_off_cents"`
	// BalanceCents = charged − settled − written off. Both reduce what is owed.
	BalanceCents    int64      `json:"balance_cents"`
	OpenChargeCount int        `json:"open_charge_count"`
	CreatedAt       time.Time  `json:"created_at"`
	ArchivedAt      *time.Time `json:"archived_at,omitempty"`
}

type HouseTabCharge struct {
	PaymentID        uuid.UUID `json:"payment_id"`
	OrderID          uuid.UUID `json:"order_id"`
	ServiceTableName *string   `json:"service_table_name,omitempty"`
	AmountCents      int64     `json:"amount_cents"`
	ReferenceNo      string    `json:"reference_no"`
	RecordedAt       time.Time `json:"recorded_at"`
	IsOpeningBalance bool      `json:"is_opening_balance"`
}

type HouseTabSettlement struct {
	ID uuid.UUID `json:"id"`
	// Kind is "payment" or "write_off". See 0082.
	Kind        string `json:"kind"`
	AmountCents int64  `json:"amount_cents"`
	// Null on a write-off — and that NULL is load-bearing: it is what keeps the
	// row out of every account-bucket query without those queries knowing this
	// feature exists.
	PaymentMethod *string `json:"payment_method"`
	// Why the money was forgiven. Required on a write-off, empty on a payment.
	WriteOffReason string    `json:"write_off_reason,omitempty"`
	ReferenceNo    string    `json:"reference_no"`
	Notes          string    `json:"notes"`
	RecordedAt     time.Time `json:"recorded_at"`
	// A reversed settlement stays in the ledger for the audit trail but is
	// excluded from every balance: the tab is owed the money again and the
	// account it credited gives it back. Nil on a live settlement.
	ReversedAt     *time.Time `json:"reversed_at,omitempty"`
	ReversalReason string     `json:"reversal_reason,omitempty"`
}

// =========================================================================
// LIST house tabs
// =========================================================================

func ListHouseTabs(w http.ResponseWriter, r *http.Request) {
	log := appctx.Logger(r.Context())
	log.DebugContext(r.Context(), "house_tabs.list")
	tx := appctx.Tx(r.Context())
	rows, err := tx.Query(r.Context(), `
		SELECT ht.id, ht.name, ht.notes, ht.contact_phone, ht.is_active, ht.created_at, ht.archived_at,
		       COALESCE((SELECT SUM(p.amount_cents)
		                 FROM payments p
		                 WHERE p.house_tab_id = ht.id AND p.method = 'house_tab'), 0)::bigint AS charged,
		       COALESCE((SELECT SUM(s.amount_cents)
		                 FROM house_tab_settlements s
		                 WHERE s.house_tab_id = ht.id
		                   AND s.reversed_at IS NULL
		                   AND s.kind = 'payment'), 0)::bigint AS settled,
		       COALESCE((SELECT SUM(s.amount_cents)
		                 FROM house_tab_settlements s
		                 WHERE s.house_tab_id = ht.id
		                   AND s.reversed_at IS NULL
		                   AND s.kind = 'write_off'), 0)::bigint AS written_off,
		       COALESCE((SELECT COUNT(*)
		                 FROM payments p
		                 WHERE p.house_tab_id = ht.id AND p.method = 'house_tab'), 0)::int AS charge_count
		FROM house_tabs ht
		WHERE ht.deleted_at IS NULL
		  -- A guest's room account lives on the Stays page. It only becomes a
		  -- credit account here if they left owing money (0110).
		  AND NOT EXISTS (SELECT 1 FROM stays st
		                  WHERE st.house_tab_id = ht.id AND NOT st.left_on_credit)
		ORDER BY ht.is_active DESC, lower(ht.name)
	`)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	defer rows.Close()
	out := []HouseTab{}
	for rows.Next() {
		var ht HouseTab
		if err := rows.Scan(&ht.ID, &ht.Name, &ht.Notes, &ht.ContactPhone, &ht.IsActive, &ht.CreatedAt, &ht.ArchivedAt,
			&ht.ChargedCents, &ht.SettledCents, &ht.WrittenOffCents, &ht.OpenChargeCount); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		// Both a payment and a write-off reduce what is owed.
		ht.BalanceCents = ht.ChargedCents - ht.SettledCents - ht.WrittenOffCents
		out = append(out, ht)
	}
	writeJSON(w, http.StatusOK, map[string]any{"house_tabs": out})
}

// =========================================================================
// GET single house tab + ledger (charges + settlements)
// =========================================================================

func GetHouseTab(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_request", "invalid id")
		return
	}
	log := appctx.Logger(r.Context())
	log.DebugContext(r.Context(), "house_tabs.get", "id", id)
	tx := appctx.Tx(r.Context())

	var ht HouseTab
	err = tx.QueryRow(r.Context(), `
		SELECT ht.id, ht.name, ht.notes, ht.contact_phone, ht.is_active, ht.created_at, ht.archived_at,
		       COALESCE((SELECT SUM(p.amount_cents) FROM payments p WHERE p.house_tab_id = ht.id AND p.method = 'house_tab'), 0)::bigint,
		       COALESCE((SELECT SUM(s.amount_cents) FROM house_tab_settlements s WHERE s.house_tab_id = ht.id AND s.reversed_at IS NULL AND s.kind = 'payment'), 0)::bigint,
		       COALESCE((SELECT SUM(s.amount_cents) FROM house_tab_settlements s WHERE s.house_tab_id = ht.id AND s.reversed_at IS NULL AND s.kind = 'write_off'), 0)::bigint,
		       COALESCE((SELECT COUNT(*) FROM payments p WHERE p.house_tab_id = ht.id AND p.method = 'house_tab'), 0)::int
		FROM house_tabs ht
		WHERE ht.id = $1 AND ht.deleted_at IS NULL
	`, id).Scan(&ht.ID, &ht.Name, &ht.Notes, &ht.ContactPhone, &ht.IsActive, &ht.CreatedAt, &ht.ArchivedAt,
		&ht.ChargedCents, &ht.SettledCents, &ht.WrittenOffCents, &ht.OpenChargeCount)
	if errors.Is(err, pgx.ErrNoRows) {
		writeErr(w, http.StatusNotFound, "not_found", "")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	ht.BalanceCents = ht.ChargedCents - ht.SettledCents - ht.WrittenOffCents

	// Charges (closed orders settled to this tab).
	chargeRows, err := tx.Query(r.Context(), `
		SELECT p.id, p.order_id, st.name, p.amount_cents, p.reference_no, p.recorded_at,
		       (o.notes = $2) AS is_opening_balance
		FROM payments p
		JOIN orders o ON o.id = p.order_id
		LEFT JOIN service_tables st ON st.id = o.service_table_id
		WHERE p.house_tab_id = $1 AND p.method = 'house_tab'
		ORDER BY p.recorded_at DESC
	`, id, openingBalanceMarker)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	charges := []HouseTabCharge{}
	for chargeRows.Next() {
		var c HouseTabCharge
		if err := chargeRows.Scan(&c.PaymentID, &c.OrderID, &c.ServiceTableName,
			&c.AmountCents, &c.ReferenceNo, &c.RecordedAt, &c.IsOpeningBalance); err != nil {
			chargeRows.Close()
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		charges = append(charges, c)
	}
	chargeRows.Close()

	// Settlements (paying down).
	setRows, err := tx.Query(r.Context(), `
		SELECT id, kind, amount_cents, payment_method::text, write_off_reason,
		       reference_no, notes, recorded_at, reversed_at, reversal_reason
		FROM house_tab_settlements
		WHERE house_tab_id = $1
		ORDER BY recorded_at DESC
	`, id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	defer setRows.Close()
	settlements := []HouseTabSettlement{}
	for setRows.Next() {
		var s HouseTabSettlement
		if err := setRows.Scan(&s.ID, &s.Kind, &s.AmountCents, &s.PaymentMethod,
			&s.WriteOffReason, &s.ReferenceNo, &s.Notes, &s.RecordedAt,
			&s.ReversedAt, &s.ReversalReason); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		settlements = append(settlements, s)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"house_tab":   ht,
		"charges":     charges,
		"settlements": settlements,
	})
}

// =========================================================================
// CREATE / UPDATE / DELETE
// =========================================================================

func CreateHouseTab(w http.ResponseWriter, r *http.Request) {
	t, _ := appctx.TenantFromContext(r.Context())
	user, _ := appctx.UserFromContext(r.Context())

	var body struct {
		Name                string `json:"name"`
		Notes               string `json:"notes"`
		ContactPhone        string `json:"contact_phone"`
		OpeningBalanceCents int64  `json:"opening_balance_cents"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	body.Name = strings.TrimSpace(body.Name)
	body.ContactPhone = strings.TrimSpace(body.ContactPhone)
	if body.Name == "" {
		writeErr(w, http.StatusBadRequest, "bad_request", "name required")
		return
	}
	// A credit account is a debt owed to the cafe, and the phone number is how
	// it gets collected — an account with no reachable contact is a write-off
	// waiting to happen. Required on create only: rows predating this rule keep
	// their blank phone until someone edits them (see UpdateHouseTab).
	if !validPhone(body.ContactPhone) {
		writeErr(w, http.StatusBadRequest, "bad_phone", phoneHint)
		return
	}
	body.ContactPhone = normalizePhone(body.ContactPhone)
	if body.OpeningBalanceCents < 0 {
		writeErr(w, http.StatusBadRequest, "bad_request", "opening_balance_cents must be >= 0")
		return
	}

	log := appctx.Logger(r.Context())
	log.DebugContext(r.Context(), "house_tabs.create", "name", body.Name, "opening_balance_cents", body.OpeningBalanceCents)

	tx := appctx.Tx(r.Context())
	var ht HouseTab
	err := tx.QueryRow(r.Context(), `
		INSERT INTO house_tabs (tenant_id, name, notes, contact_phone, created_by_user_id)
		VALUES ($1, $2, $3, $4, $5)
		RETURNING id, name, notes, contact_phone, is_active, created_at, archived_at
	`, t.ID, body.Name, body.Notes, body.ContactPhone, user.ID).Scan(
		&ht.ID, &ht.Name, &ht.Notes, &ht.ContactPhone, &ht.IsActive, &ht.CreatedAt, &ht.ArchivedAt)
	if err != nil {
		if isUniqueViolation(err) {
			writeErr(w, http.StatusConflict, "name_taken", "a house tab with that name already exists")
			return
		}
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}

	// A new cafe onboarding onto the software may already have customers who
	// owe them money from before — seed that as a starting balance the same
	// way the (now-removed) go-live wizard did: a 'house_tab' payment
	// anchored to a synthetic, cancelled order (never a real serve, so it
	// stays out of sales/floor views — see openingBalanceMarker in orders.go)
	// and carrying no shift_id so it never inflates a shift's cash summary.
	if body.OpeningBalanceCents > 0 {
		var openingOrderID uuid.UUID
		if err := tx.QueryRow(r.Context(), `
			INSERT INTO orders (tenant_id, opened_by_user_id, status, notes)
			VALUES ($1, $2, 'cancelled'::order_status, $3)
			RETURNING id
		`, t.ID, user.ID, openingBalanceMarker).Scan(&openingOrderID); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		if _, err := tx.Exec(r.Context(), `
			INSERT INTO payments (tenant_id, order_id, method, amount_cents, recorded_by_user_id, house_tab_id)
			VALUES ($1, $2, 'house_tab'::payment_method, $3, $4, $5)
		`, t.ID, openingOrderID, body.OpeningBalanceCents, user.ID, ht.ID); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
	}

	summary := fmt.Sprintf("created house tab %s", audit.Quote(ht.Name))
	if body.OpeningBalanceCents > 0 {
		summary = fmt.Sprintf("%s (opening balance %s)", summary, audit.Money(body.OpeningBalanceCents))
	}
	if err := audit.Log(r.Context(), tx, audit.Entry{
		Action: "create", Entity: "house_tab", EntityID: &ht.ID,
		Summary: summary,
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, ht)
}

func UpdateHouseTab(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_request", "invalid id")
		return
	}
	var body struct {
		Name         *string `json:"name"`
		Notes        *string `json:"notes"`
		ContactPhone *string `json:"contact_phone"`
		IsActive     *bool   `json:"is_active"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	// Validate only what was actually supplied. Accounts created before the
	// phone became required carry a blank one, and refusing to save a rename
	// until the operator digs up a number would make those rows uneditable.
	if body.ContactPhone != nil {
		p := strings.TrimSpace(*body.ContactPhone)
		if p != "" {
			if !validPhone(p) {
				writeErr(w, http.StatusBadRequest, "bad_phone", phoneHint)
				return
			}
			p = normalizePhone(p)
		}
		body.ContactPhone = &p
	}
	log := appctx.Logger(r.Context())
	log.DebugContext(r.Context(), "house_tabs.update", "id", id)
	tx := appctx.Tx(r.Context())

	// Archiving an account that still owes money used to just... archive it,
	// leaving a live receivable filed under "closed business" where nobody
	// looks at it again. Refuse, and make the operator say which it is: the
	// money is still coming (collect it) or it is not (write it off, with a
	// reason, on the ledger). Two explicit acts, two audit rows.
	//
	// Deliberately NOT an automatic write-off on archive: forgiving money as a
	// side effect of a checkbox is the worst available shape for it, and doubly
	// so in a codebase where a 4xx still commits.
	//
	// Only fires on the active → archived transition, so accounts archived with
	// a balance before this existed stay editable.
	if body.IsActive != nil && !*body.IsActive {
		var wasActive bool
		if err := tx.QueryRow(r.Context(),
			`SELECT is_active FROM house_tabs WHERE id = $1 AND deleted_at IS NULL`, id,
		).Scan(&wasActive); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeErr(w, http.StatusNotFound, "not_found", "")
				return
			}
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		if wasActive {
			balance, err := houseTabBalance(r.Context(), tx, id)
			if err != nil {
				writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
				return
			}
			if balance > 0 {
				writeErr(w, http.StatusConflict, "balance_outstanding",
					"this account still owes "+formatPaisa(balance)+
						" — collect it or write it off before archiving")
				return
			}
		}
	}

	var ht HouseTab
	err = tx.QueryRow(r.Context(), `
		UPDATE house_tabs
		SET name          = COALESCE($2, name),
		    notes         = COALESCE($3, notes),
		    contact_phone = COALESCE($4, contact_phone),
		    is_active     = COALESCE($5, is_active),
		    archived_at = CASE
		      WHEN $5 IS NOT NULL AND $5 = false AND archived_at IS NULL THEN now()
		      WHEN $5 IS NOT NULL AND $5 = true THEN NULL
		      ELSE archived_at
		    END
		WHERE id = $1 AND deleted_at IS NULL
		RETURNING id, name, notes, contact_phone, is_active, created_at, archived_at
	`, id, body.Name, body.Notes, body.ContactPhone, body.IsActive).Scan(
		&ht.ID, &ht.Name, &ht.Notes, &ht.ContactPhone, &ht.IsActive, &ht.CreatedAt, &ht.ArchivedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		writeErr(w, http.StatusNotFound, "not_found", "")
		return
	}
	if err != nil {
		if isUniqueViolation(err) {
			writeErr(w, http.StatusConflict, "name_taken", "a house tab with that name already exists")
			return
		}
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	action := "update"
	verb := "updated"
	if body.IsActive != nil && !*body.IsActive {
		action = "update"
		verb = "archived"
	} else if body.IsActive != nil && *body.IsActive {
		verb = "reactivated"
	}
	if err := audit.Log(r.Context(), tx, audit.Entry{
		Action: action, Entity: "house_tab", EntityID: &ht.ID,
		Summary: fmt.Sprintf("%s house tab %s", verb, audit.Quote(ht.Name)),
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, ht)
}

func DeleteHouseTab(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_request", "invalid id")
		return
	}
	log := appctx.Logger(r.Context())
	log.DebugContext(r.Context(), "house_tabs.delete", "id", id)
	tx := appctx.Tx(r.Context())

	// Refuse to delete a house tab that still has an outstanding balance.
	// Soft-delete only — the FK from payments.house_tab_id is RESTRICT, so
	// historical charges keep the row alive even if there's no balance left.
	var balance int64
	if err := tx.QueryRow(r.Context(), `
		SELECT
		  COALESCE((SELECT SUM(amount_cents) FROM payments WHERE house_tab_id = $1 AND method = 'house_tab'), 0)
		  - COALESCE((SELECT SUM(amount_cents) FROM house_tab_settlements
		               WHERE house_tab_id = $1 AND reversed_at IS NULL), 0)
	`, id).Scan(&balance); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	if balance != 0 {
		writeErr(w, http.StatusConflict, "balance_outstanding",
			"settle the tab to a zero balance before deleting; or archive it instead")
		return
	}
	var name string
	if err := tx.QueryRow(r.Context(),
		`UPDATE house_tabs SET deleted_at = now()
		 WHERE id = $1 AND deleted_at IS NULL RETURNING name`, id).Scan(&name); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeErr(w, http.StatusNotFound, "not_found", "")
			return
		}
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	if err := audit.Log(r.Context(), tx, audit.Entry{
		Action: "delete", Entity: "house_tab", EntityID: &id,
		Summary: fmt.Sprintf("deleted house tab %s", audit.Quote(name)),
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// =========================================================================
// POST settlement — record cash/online payment toward a house tab.
// =========================================================================

func CreateHouseTabSettlement(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_request", "invalid id")
		return
	}

	var body struct {
		AmountCents   int64  `json:"amount_cents"`
		PaymentMethod string `json:"payment_method"`
		ReferenceNo   string `json:"reference_no"`
		Notes         string `json:"notes"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.AmountCents <= 0 {
		writeErr(w, http.StatusBadRequest, "bad_request", "amount_cents > 0 required")
		return
	}
	method, err := collectionMethod(body.PaymentMethod)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_method", err.Error())
		return
	}
	body.PaymentMethod = method

	log := appctx.Logger(r.Context())
	log.DebugContext(r.Context(), "house_tabs.create_settlement",
		"id", id,
		"amount_cents", body.AmountCents,
		"payment_method", body.PaymentMethod)

	tx := appctx.Tx(r.Context())

	balance, err := lockHouseTab(r.Context(), tx, id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeErr(w, http.StatusNotFound, "not_found", "")
			return
		}
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}

	// Reject overpayment — a settlement that would push the balance
	// negative is almost always a mistake (typo in the count or a
	// stale page) and there's no "give change back" workflow here.
	if body.AmountCents > balance {
		writeErr(w, http.StatusConflict, "overpayment",
			"amount exceeds outstanding balance ("+formatPaisa(balance)+
				"). enter the remaining amount or less.")
		return
	}

	s, err := recordCollection(r.Context(), tx, id, body.AmountCents, body.PaymentMethod, body.ReferenceNo, body.Notes)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, s)
}

// collectionMethod checks how money for a credit account arrived.
// cash → drawer/cash account; other (online) → online account; bank → bank
// account. accounts.go folds each into its bucket by method.
func collectionMethod(raw string) (string, error) {
	m := strings.ToLower(strings.TrimSpace(raw))
	if m == "online" {
		m = "other"
	}
	switch m {
	case "cash", "bank", "esewa", "khalti", "card", "other":
		return m, nil
	}
	return "", errors.New("payment_method must be cash|online|bank (or eSewa/Khalti/card for legacy)")
}

// lockHouseTab locks a credit account and returns what it owes. The lock
// serialises concurrent settlements of the same tab: without it two requests
// both read the same outstanding balance, both pass the overpayment guard, and
// the tab goes negative. Reversal exists now, but a race that needs reversing
// is still a race worth preventing. pgx.ErrNoRows when there is no such account.
func lockHouseTab(ctx context.Context, tx pgx.Tx, id uuid.UUID) (int64, error) {
	var one int
	if err := tx.QueryRow(ctx,
		`SELECT 1 FROM house_tabs WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, id).Scan(&one); err != nil {
		return 0, err
	}
	return houseTabBalance(ctx, tx, id)
}

// recordCollection writes money received against a credit account. The caller
// holds the account (lockHouseTab) and has checked the amount against it.
func recordCollection(
	ctx context.Context, tx pgx.Tx, tabID uuid.UUID, amountCents int64, method, referenceNo, notes string,
) (HouseTabSettlement, error) {
	user, _ := appctx.UserFromContext(ctx)
	t, _ := appctx.TenantFromContext(ctx)
	var s HouseTabSettlement

	// Stamp the settlement with the open shift when there is one, so the
	// day's live drawer reconciliation includes cash settlements. When no
	// shift is open we still record it (shift_id NULL): the amount lands in
	// the cash/online/bank account balance regardless of shift — it just
	// isn't attributed to a drawer session.
	shiftID, err := lockOpenShiftID(ctx)
	if err != nil {
		return s, err
	}
	var shiftPtr *uuid.UUID
	if shiftID != uuid.Nil {
		shiftPtr = &shiftID
	}
	if err := tx.QueryRow(ctx, `
		INSERT INTO house_tab_settlements
		  (tenant_id, house_tab_id, amount_cents, payment_method, reference_no, notes, recorded_by_user_id, shift_id)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		RETURNING id, amount_cents, payment_method::text, reference_no, notes, recorded_at
	`, t.ID, tabID, amountCents, method, referenceNo, notes, user.ID, shiftPtr).Scan(
		&s.ID, &s.AmountCents, &s.PaymentMethod, &s.ReferenceNo, &s.Notes, &s.RecordedAt); err != nil {
		return s, err
	}
	return s, audit.Log(ctx, tx, audit.Entry{
		Action: "settle", Entity: "house_tab", EntityID: &tabID,
		Summary: fmt.Sprintf("settled %s on house tab (%s)", audit.Money(amountCents), method),
	})
}

// =========================================================================
// POST /v1/house-tabs/{id}/settlements/{settlementId}/reverse
//
// Undo a credit collection that was entered wrongly — wrong amount, wrong tab,
// wrong method. The row is NOT deleted: it stays in the tab ledger marked
// reversed, so the ledger shows both what was entered and what undid it. Every
// balance query filters `reversed_at IS NULL`, so the effect is immediate and
// symmetric — the customer owes the money again and the account that was
// credited gives it back.
//
// Before this existed the table was INSERT-only for the app role, so a mistyped
// settlement permanently overstated an account and understated a receivable with
// no path to fix it.
// =========================================================================

func ReverseHouseTabSettlement(w http.ResponseWriter, r *http.Request) {
	tabID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_request", "invalid id")
		return
	}
	settlementID, err := uuid.Parse(chi.URLParam(r, "settlementId"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_request", "invalid settlement id")
		return
	}
	user, _ := appctx.UserFromContext(r.Context())

	var body struct {
		Reason string `json:"reason"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil && !errors.Is(err, io.EOF) {
		writeErr(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	body.Reason = strings.TrimSpace(body.Reason)
	// A reversal moves money back out of an account. Requiring a reason keeps the
	// audit trail answerable — the same rule post-kitchen voids follow.
	if body.Reason == "" {
		writeErr(w, http.StatusBadRequest, "reason_required",
			"a reason is required — it's recorded in the tab ledger and the audit log")
		return
	}

	log := appctx.Logger(r.Context())
	log.DebugContext(r.Context(), "house_tabs.reverse_settlement",
		"id", tabID, "settlement_id", settlementID)

	tx := appctx.Tx(r.Context())

	// Lock the tab so a concurrent settle/reverse can't interleave.
	var exists int
	if err := tx.QueryRow(r.Context(),
		`SELECT 1 FROM house_tabs WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, tabID,
	).Scan(&exists); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeErr(w, http.StatusNotFound, "not_found", "")
			return
		}
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}

	var s HouseTabSettlement
	err = tx.QueryRow(r.Context(), `
		UPDATE house_tab_settlements
		SET reversed_at         = now(),
		    reversed_by_user_id = $3,
		    reversal_reason     = $4
		WHERE id = $1 AND house_tab_id = $2 AND reversed_at IS NULL
		RETURNING id, kind, amount_cents, payment_method::text, write_off_reason,
		          reference_no, notes, recorded_at, reversed_at, reversal_reason
	`, settlementID, tabID, user.ID, body.Reason).Scan(
		&s.ID, &s.Kind, &s.AmountCents, &s.PaymentMethod, &s.WriteOffReason,
		&s.ReferenceNo, &s.Notes, &s.RecordedAt, &s.ReversedAt, &s.ReversalReason)
	if errors.Is(err, pgx.ErrNoRows) {
		// Either it isn't this tab's settlement, or it's already reversed. Tell
		// them which — an already-reversed row is a double-tap, not an error the
		// operator can act on.
		var already bool
		if e := tx.QueryRow(r.Context(),
			`SELECT reversed_at IS NOT NULL FROM house_tab_settlements
			 WHERE id = $1 AND house_tab_id = $2`, settlementID, tabID,
		).Scan(&already); e == nil && already {
			writeErr(w, http.StatusConflict, "already_reversed",
				"this collection was already reversed")
			return
		}
		writeErr(w, http.StatusNotFound, "not_found", "")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}

	// Money taken back from a guest who already checked out is money they owe
	// again. Their account was put away at checkout, so bring it back as an
	// ordinary credit account; otherwise the debt would be on no screen at all.
	if _, err := tx.Exec(r.Context(), `
		WITH owed AS (
		  UPDATE stays SET left_on_credit = true
		  WHERE house_tab_id = $1 AND checked_out_at IS NOT NULL AND NOT left_on_credit
		  RETURNING house_tab_id
		)
		UPDATE house_tabs SET is_active = true, archived_at = NULL
		WHERE id IN (SELECT house_tab_id FROM owed)`, tabID); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}

	// A reversed write-off puts the debt back; a reversed payment gives the
	// money back. Same row, same mechanism, very different sentence in the log.
	what := "credit collection"
	via := ""
	if s.Kind == "write_off" {
		what = "credit write-off"
	} else if s.PaymentMethod != nil {
		via = " (" + *s.PaymentMethod + ")"
	}
	if err := audit.Log(r.Context(), tx, audit.Entry{
		Action: "reverse", Entity: "house_tab", EntityID: &tabID,
		Summary: fmt.Sprintf("reversed %s %s%s: %s",
			audit.Money(s.AmountCents), what, via, body.Reason),
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, s)
}
