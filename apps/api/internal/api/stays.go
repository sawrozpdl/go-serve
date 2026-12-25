package api

// Stays — rooms for a small lodge that also runs a restaurant (migration 0110).
//
// The money lives where money already lives. A stay owns a credit account, so a
// meal charged to the room is a credit payment, taking money is a credit
// collection, and a night is an ordinary closed bill charged to that account.
// Nothing here writes a total of its own.
//
// Lock order: the stay, then its credit account, then the shift. An order row is
// only ever locked together with a stay when it was created in the same request.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/pewssh/cafe-mgmt/api/internal/appctx"
	"github.com/pewssh/cafe-mgmt/api/internal/audit"
	"github.com/pewssh/cafe-mgmt/api/internal/billing"
	"github.com/pewssh/cafe-mgmt/api/internal/realtime"
)

const (
	roomNightKey    = "stay_night"
	maxNightsAtOnce = 60
)

type StayRoom struct {
	ID        uuid.UUID `json:"id"`
	Name      string    `json:"name"`
	RoomType  string    `json:"room_type"`
	RateCents int64     `json:"rate_cents"`
	Sort      int       `json:"sort"`
}

// Stay is one guest's time in one room, with what the account says today.
type Stay struct {
	ID               uuid.UUID  `json:"id"`
	RoomID           uuid.UUID  `json:"room_id"`
	RoomName         string     `json:"room_name"`
	HouseTabID       uuid.UUID  `json:"house_tab_id"`
	GuestName        string     `json:"guest_name"`
	GuestPhone       string     `json:"guest_phone"`
	Guests           int        `json:"guests"`
	RateCents        int64      `json:"rate_cents"`
	Note             string     `json:"note"`
	CheckedInAt      time.Time  `json:"checked_in_at"`
	ExpectedCheckout *string    `json:"expected_checkout"`
	CheckedOutAt     *time.Time `json:"checked_out_at"`
	CancelledAt      *time.Time `json:"cancelled_at"`
	LeftOnCredit     bool       `json:"left_on_credit"`
	// NightsSoFar counts the café's calendar days since arrival, at least one.
	// It is a suggestion for the person at the desk, never a charge by itself.
	NightsSoFar   int   `json:"nights_so_far"`
	NightsCharged int   `json:"nights_charged"`
	ChargedCents  int64 `json:"charged_cents"`
	PaidCents     int64 `json:"paid_cents"`
	BalanceCents  int64 `json:"balance_cents"`
	// OpenOrderID is the room's running food tab, if one is open.
	OpenOrderID *uuid.UUID `json:"open_order_id"`
}

// StayBill is one order on the guest's combined bill.
type StayBill struct {
	OrderID            uuid.UUID     `json:"order_id"`
	Where              string        `json:"where"`
	Status             string        `json:"status"`
	IsNight            bool          `json:"is_night"`
	OpenedAt           time.Time     `json:"opened_at"`
	ClosedAt           *time.Time    `json:"closed_at"`
	SubtotalCents      int64         `json:"subtotal_cents"`
	DiscountCents      int64         `json:"discount_cents"`
	ServiceChargeCents int64         `json:"service_charge_cents"`
	TaxCents           int64         `json:"tax_cents"`
	TotalCents         int64         `json:"total_cents"`
	RoomCents          int64         `json:"room_cents"` // the part charged to the room
	Lines              []StayBillRow `json:"lines"`
}

type StayBillRow struct {
	Name      string  `json:"name"`
	Qty       float64 `json:"qty"`
	LineCents int64   `json:"line_cents"`
}

type StayPayment struct {
	ID            uuid.UUID  `json:"id"`
	Kind          string     `json:"kind"`
	AmountCents   int64      `json:"amount_cents"`
	PaymentMethod *string    `json:"payment_method"`
	ReferenceNo   string     `json:"reference_no"`
	RecordedAt    time.Time  `json:"recorded_at"`
	ReversedAt    *time.Time `json:"reversed_at"`
}

// NightQuote is what adding nights would put on the bill, VAT and service
// included, so the total is agreed before anything is written.
type NightQuote struct {
	Nights             int   `json:"nights"`
	SubtotalCents      int64 `json:"subtotal_cents"`
	ServiceChargeCents int64 `json:"service_charge_cents"`
	TaxCents           int64 `json:"tax_cents"`
	TotalCents         int64 `json:"total_cents"`
}

type StayDetail struct {
	Stay
	Bills    []StayBill    `json:"bills"`
	Payments []StayPayment `json:"payments"`
	// NightQuote prices ?nights=N, defaulting to the nights not yet charged.
	NightQuote *NightQuote `json:"night_quote"`
}

const staySelect = `
	SELECT s.id, s.room_id, r.name, s.house_tab_id, s.guest_name, s.guest_phone, s.guests,
	       s.rate_cents, s.note, s.checked_in_at, s.expected_checkout::text,
	       s.checked_out_at, s.cancelled_at, s.left_on_credit,
	       GREATEST(1, (COALESCE(s.checked_out_at, now()) AT TIME ZONE t.timezone)::date
	                 - (s.checked_in_at AT TIME ZONE t.timezone)::date),
	       COALESCE((SELECT SUM(oi.qty) FROM orders o
	                 JOIN order_items oi ON oi.order_id = o.id AND oi.voided_at IS NULL
	                 JOIN menu_items mi ON mi.id = oi.menu_item_id AND mi.system_key = '` + roomNightKey + `'
	                 WHERE o.stay_id = s.id AND o.status = 'closed'), 0)::int,
	       COALESCE((SELECT SUM(p.amount_cents) FROM payments p
	                 WHERE p.house_tab_id = s.house_tab_id AND p.method = 'house_tab'), 0)::bigint,
	       COALESCE((SELECT SUM(x.amount_cents) FROM house_tab_settlements x
	                 WHERE x.house_tab_id = s.house_tab_id AND x.reversed_at IS NULL), 0)::bigint,
	       (SELECT o.id FROM orders o WHERE o.stay_id = s.id AND o.status = 'open'
	        ORDER BY o.opened_at LIMIT 1)
	FROM stays s
	JOIN stay_rooms r ON r.id = s.room_id
	JOIN tenants t ON t.id = s.tenant_id`

func scanStay(row pgx.Row) (Stay, error) {
	var s Stay
	err := row.Scan(&s.ID, &s.RoomID, &s.RoomName, &s.HouseTabID, &s.GuestName, &s.GuestPhone, &s.Guests,
		&s.RateCents, &s.Note, &s.CheckedInAt, &s.ExpectedCheckout,
		&s.CheckedOutAt, &s.CancelledAt, &s.LeftOnCredit,
		&s.NightsSoFar, &s.NightsCharged, &s.ChargedCents, &s.PaidCents, &s.OpenOrderID)
	s.BalanceCents = s.ChargedCents - s.PaidCents
	return s, err
}

// roomLabel is what the floor, the kitchen docket and the bill call this tab.
func roomLabel(roomName, guest string) string { return roomTitle(roomName) + " · " + guest }

// roomTitle turns a bare number into words: "101" on a kitchen docket reads as
// a quantity or a table, "Room 101" does not.
func roomTitle(name string) string {
	if name != "" && name[0] >= '0' && name[0] <= '9' {
		return "Room " + name
	}
	return name
}

func broadcastStay(ctx context.Context, hub *realtime.Hub, stayID uuid.UUID) {
	t, _ := appctx.TenantFromContext(ctx)
	hub.BroadcastAfterCommit(ctx, t.ID, realtime.Event{
		Topic: realtime.TopicTables, Action: "stay.updated",
		Ref: map[string]any{"stay_id": stayID.String()},
	})
}

func stayAudit(ctx context.Context, action string, id uuid.UUID, format string, args ...any) error {
	return audit.Log(ctx, appctx.Tx(ctx), audit.Entry{
		Action: action, Entity: "stay", EntityID: &id, Summary: fmt.Sprintf(format, args...),
	})
}

func internalErr(w http.ResponseWriter, err error) {
	writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
}

func urlUUID(w http.ResponseWriter, r *http.Request, param string) (uuid.UUID, bool) {
	id, err := uuid.Parse(chi.URLParam(r, param))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_request", "invalid "+param)
		return uuid.Nil, false
	}
	return id, true
}

// lockStay locks a stay and answers 404 itself when it isn't there. With
// mustBeIn it also answers 409 for a guest who has already left.
func lockStay(w http.ResponseWriter, r *http.Request, id uuid.UUID, mustBeIn bool) (Stay, bool) {
	tx := appctx.Tx(r.Context())
	var one int
	err := tx.QueryRow(r.Context(), `SELECT 1 FROM stays WHERE id = $1 FOR UPDATE`, id).Scan(&one)
	if errors.Is(err, pgx.ErrNoRows) {
		writeErr(w, http.StatusNotFound, "not_found", "stay not found")
		return Stay{}, false
	}
	if err != nil {
		internalErr(w, err)
		return Stay{}, false
	}
	// Read after the lock, in its own statement, so it sees whatever the
	// request we waited for just committed.
	s, err := scanStay(tx.QueryRow(r.Context(), staySelect+` WHERE s.id = $1`, id))
	if err != nil {
		internalErr(w, err)
		return Stay{}, false
	}
	if mustBeIn && (s.CheckedOutAt != nil || s.CancelledAt != nil) {
		writeErr(w, http.StatusConflict, "stay_ended", s.GuestName+" has already checked out")
		return Stay{}, false
	}
	return s, true
}

// =========================================================================
// Rooms
// =========================================================================

func ListStayRooms(w http.ResponseWriter, r *http.Request) {
	rows, err := appctx.Tx(r.Context()).Query(r.Context(), `
		SELECT id, name, room_type, rate_cents, sort FROM stay_rooms
		WHERE deleted_at IS NULL ORDER BY sort, length(name), lower(name)`)
	if err != nil {
		internalErr(w, err)
		return
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[StayRoom])
	if err != nil {
		internalErr(w, err)
		return
	}
	if out == nil {
		out = []StayRoom{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"rooms": out})
}

type stayRoomBody struct {
	Name      *string `json:"name"`
	RoomType  *string `json:"room_type"`
	RateCents *int64  `json:"rate_cents"`
	Sort      *int    `json:"sort"`
}

// check trims and validates whatever fields were sent.
func (b *stayRoomBody) check() string {
	if b.Name != nil {
		*b.Name = strings.TrimSpace(*b.Name)
		if n := len([]rune(*b.Name)); n < 1 || n > 40 {
			return "a room needs a name or number, up to 40 characters"
		}
	}
	if b.RoomType != nil {
		*b.RoomType = strings.TrimSpace(*b.RoomType)
		if len([]rune(*b.RoomType)) > 40 {
			return "room type is too long (40 characters at most)"
		}
	}
	if b.RateCents != nil && (*b.RateCents < 0 || *b.RateCents > maxRateCents) {
		return "the nightly rate doesn't look right"
	}
	return ""
}

// maxRateCents (Rs 10 lakh a night) is there to catch a slipped keypad.
const maxRateCents = 100_000_000

func CreateStayRoom(w http.ResponseWriter, r *http.Request) {
	var body stayRoomBody
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Name == nil {
		writeErr(w, http.StatusBadRequest, "bad_request", "name required")
		return
	}
	if msg := body.check(); msg != "" {
		writeErr(w, http.StatusBadRequest, "bad_request", msg)
		return
	}
	t, _ := appctx.TenantFromContext(r.Context())
	var room StayRoom
	err := appctx.Tx(r.Context()).QueryRow(r.Context(), `
		INSERT INTO stay_rooms (tenant_id, name, room_type, rate_cents, sort)
		VALUES ($1, $2, COALESCE($3, ''), COALESCE($4, 0), COALESCE($5, 0))
		RETURNING id, name, room_type, rate_cents, sort
	`, t.ID, *body.Name, body.RoomType, body.RateCents, body.Sort).Scan(
		&room.ID, &room.Name, &room.RoomType, &room.RateCents, &room.Sort)
	if err != nil {
		if isUniqueViolation(err) {
			writeErr(w, http.StatusConflict, "room_exists", "there is already a room called "+*body.Name)
			return
		}
		internalErr(w, err)
		return
	}
	if err := audit.Log(r.Context(), appctx.Tx(r.Context()), audit.Entry{
		Action: "create", Entity: "stay_room", EntityID: &room.ID, Summary: "added " + roomTitle(room.Name),
	}); err != nil {
		internalErr(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, room)
}

func UpdateStayRoom(hub *realtime.Hub) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := urlUUID(w, r, "id")
		if !ok {
			return
		}
		var body stayRoomBody
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeErr(w, http.StatusBadRequest, "bad_request", err.Error())
			return
		}
		if msg := body.check(); msg != "" {
			writeErr(w, http.StatusBadRequest, "bad_request", msg)
			return
		}
		tx := appctx.Tx(r.Context())
		var room StayRoom
		err := tx.QueryRow(r.Context(), `
			UPDATE stay_rooms SET
			  name = COALESCE($2, name), room_type = COALESCE($3, room_type),
			  rate_cents = COALESCE($4, rate_cents), sort = COALESCE($5, sort)
			WHERE id = $1 AND deleted_at IS NULL
			RETURNING id, name, room_type, rate_cents, sort
		`, id, body.Name, body.RoomType, body.RateCents, body.Sort).Scan(
			&room.ID, &room.Name, &room.RoomType, &room.RateCents, &room.Sort)
		if errors.Is(err, pgx.ErrNoRows) {
			writeErr(w, http.StatusNotFound, "not_found", "room not found")
			return
		}
		if err != nil {
			if isUniqueViolation(err) {
				writeErr(w, http.StatusConflict, "room_exists", "there is already a room with that name")
				return
			}
			internalErr(w, err)
			return
		}
		// A renamed room keeps its running tab readable in the kitchen.
		if body.Name != nil {
			var stayID uuid.UUID
			var guest string
			err := tx.QueryRow(r.Context(), `
				SELECT id, guest_name FROM stays
				WHERE room_id = $1 AND checked_out_at IS NULL AND cancelled_at IS NULL`, id).Scan(&stayID, &guest)
			if err == nil {
				err = relabelStayOrders(r.Context(), hub, stayID, roomLabel(room.Name, guest))
			}
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				internalErr(w, err)
				return
			}
		}
		if err := audit.Log(r.Context(), tx, audit.Entry{
			Action: "update", Entity: "stay_room", EntityID: &id,
			Summary: fmt.Sprintf("updated %s (%s a night)", roomTitle(room.Name), audit.Money(room.RateCents)),
		}); err != nil {
			internalErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, room)
	}
}

// relabelStayOrders renames a guest's running tabs after a room or name change.
func relabelStayOrders(ctx context.Context, hub *realtime.Hub, stayID uuid.UUID, label string) error {
	if _, err := appctx.Tx(ctx).Exec(ctx,
		`UPDATE orders SET table_label = $2 WHERE stay_id = $1 AND status = 'open'`, stayID, label); err != nil {
		return err
	}
	t, _ := appctx.TenantFromContext(ctx)
	hub.BroadcastAfterCommit(ctx, t.ID, realtime.Event{
		Topic: realtime.TopicOrders, Action: "order.updated", Ref: map[string]any{},
	})
	return nil
}

func DeleteStayRoom(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	tx := appctx.Tx(r.Context())
	name, ok := lockFreeRoom(w, r, id)
	if !ok {
		return
	}
	if _, err := tx.Exec(r.Context(), `UPDATE stay_rooms SET deleted_at = now() WHERE id = $1`, id); err != nil {
		internalErr(w, err)
		return
	}
	if err := audit.Log(r.Context(), tx, audit.Entry{
		Action: "delete", Entity: "stay_room", EntityID: &id, Summary: "removed " + roomTitle(name),
	}); err != nil {
		internalErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// lockFreeRoom locks a room and answers for itself when it is gone or occupied.
func lockFreeRoom(w http.ResponseWriter, r *http.Request, id uuid.UUID) (string, bool) {
	tx := appctx.Tx(r.Context())
	var name string
	err := tx.QueryRow(r.Context(),
		`SELECT name FROM stay_rooms WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, id).Scan(&name)
	if errors.Is(err, pgx.ErrNoRows) {
		writeErr(w, http.StatusNotFound, "not_found", "room not found")
		return "", false
	}
	if err != nil {
		internalErr(w, err)
		return "", false
	}
	var guest string
	err = tx.QueryRow(r.Context(), `
		SELECT guest_name FROM stays
		WHERE room_id = $1 AND checked_out_at IS NULL AND cancelled_at IS NULL`, id).Scan(&guest)
	if err == nil {
		writeErr(w, http.StatusConflict, "room_occupied", guest+" is staying in "+roomTitle(name))
		return "", false
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		internalErr(w, err)
		return "", false
	}
	return name, true
}

// =========================================================================
// Stays: list, detail
// =========================================================================

// ListStays — GET /v1/stays (in house) or ?status=past (last 100 to leave).
func ListStays(w http.ResponseWriter, r *http.Request) {
	where := ` WHERE s.checked_out_at IS NULL AND s.cancelled_at IS NULL ORDER BY s.checked_in_at`
	if r.URL.Query().Get("status") == "past" {
		where = ` WHERE s.checked_out_at IS NOT NULL ORDER BY s.checked_out_at DESC LIMIT 100`
	}
	rows, err := appctx.Tx(r.Context()).Query(r.Context(), staySelect+where)
	if err != nil {
		internalErr(w, err)
		return
	}
	defer rows.Close()
	out := []Stay{}
	for rows.Next() {
		s, err := scanStay(rows)
		if err != nil {
			internalErr(w, err)
			return
		}
		out = append(out, s)
	}
	if err := rows.Err(); err != nil {
		internalErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"stays": out})
}

func GetStay(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	nights := 0
	if raw := r.URL.Query().Get("nights"); raw != "" {
		if _, err := fmt.Sscanf(raw, "%d", &nights); err != nil || nights < 1 || nights > maxNightsAtOnce {
			writeErr(w, http.StatusBadRequest, "bad_request", "nights must be between 1 and 60")
			return
		}
	}
	d, err := loadStayDetail(r.Context(), id, nights)
	if errors.Is(err, pgx.ErrNoRows) {
		writeErr(w, http.StatusNotFound, "not_found", "stay not found")
		return
	}
	if err != nil {
		internalErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, d)
}

// loadStayDetail reads the whole bill: every order of the room, every order from
// elsewhere charged to it, and every payment. nights = 0 prices the nights not
// charged yet.
func loadStayDetail(ctx context.Context, id uuid.UUID, nights int) (StayDetail, error) {
	tx := appctx.Tx(ctx)
	s, err := scanStay(tx.QueryRow(ctx, staySelect+` WHERE s.id = $1`, id))
	if err != nil {
		return StayDetail{}, err
	}
	d := StayDetail{Stay: s, Bills: []StayBill{}, Payments: []StayPayment{}}

	rows, err := tx.Query(ctx, `
		SELECT o.id,
		       COALESCE(st.name, NULLIF(btrim(o.table_label), ''),
		         CASE o.order_type WHEN 'takeaway' THEN 'Takeaway'
		                           WHEN 'delivery' THEN 'Delivery' ELSE 'Dine-in' END),
		       o.status::text, o.opened_at, o.closed_at,
		       o.subtotal_cents, o.discount_cents, o.service_charge_cents, o.tax_cents, o.total_cents,
		       COALESCE((SELECT SUM(p.amount_cents) FROM payments p
		                 WHERE p.order_id = o.id AND p.house_tab_id = $2), 0)::bigint
		FROM orders o
		LEFT JOIN service_tables st ON st.id = o.service_table_id
		WHERE o.status IN ('open', 'closed')
		  AND (o.stay_id = $1
		       OR o.id IN (SELECT order_id FROM payments WHERE house_tab_id = $2))
		ORDER BY COALESCE(o.closed_at, 'infinity'), o.opened_at
	`, id, s.HouseTabID)
	if err != nil {
		return d, err
	}
	defer rows.Close()
	at := map[uuid.UUID]int{}
	ids := []uuid.UUID{}
	for rows.Next() {
		b := StayBill{Lines: []StayBillRow{}}
		if err := rows.Scan(&b.OrderID, &b.Where, &b.Status, &b.OpenedAt, &b.ClosedAt,
			&b.SubtotalCents, &b.DiscountCents, &b.ServiceChargeCents, &b.TaxCents, &b.TotalCents,
			&b.RoomCents); err != nil {
			return d, err
		}
		at[b.OrderID] = len(d.Bills)
		ids = append(ids, b.OrderID)
		d.Bills = append(d.Bills, b)
	}
	if err := rows.Err(); err != nil {
		return d, err
	}

	lines, err := tx.Query(ctx, `
		SELECT oi.order_id, oi.menu_item_name, SUM(oi.qty)::float8,
		       SUM(oi.qty * oi.unit_price_cents)::bigint, bool_or(mi.system_key IS NOT NULL)
		FROM order_items oi JOIN menu_items mi ON mi.id = oi.menu_item_id
		WHERE oi.order_id = ANY($1) AND oi.voided_at IS NULL
		GROUP BY oi.order_id, oi.menu_item_name, oi.unit_price_cents
		ORDER BY MIN(oi.created_at), oi.menu_item_name
	`, ids)
	if err != nil {
		return d, err
	}
	defer lines.Close()
	for lines.Next() {
		var orderID uuid.UUID
		var l StayBillRow
		var night bool
		if err := lines.Scan(&orderID, &l.Name, &l.Qty, &l.LineCents, &night); err != nil {
			return d, err
		}
		b := &d.Bills[at[orderID]]
		b.Lines = append(b.Lines, l)
		b.IsNight = b.IsNight || night
	}
	if err := lines.Err(); err != nil {
		return d, err
	}
	// An open order's stored totals are still zero; quote it live.
	for i := range d.Bills {
		if b := &d.Bills[i]; b.Status == "open" {
			q, err := buildQuote(ctx, b.OrderID)
			if err != nil {
				return d, err
			}
			b.SubtotalCents, b.DiscountCents = q.SubtotalCents, q.DiscountCents
			b.ServiceChargeCents, b.TaxCents, b.TotalCents = q.ServiceChargeCents, q.TaxCents, q.TotalCents
		}
	}

	pays, err := tx.Query(ctx, `
		SELECT id, kind::text, amount_cents, payment_method::text, reference_no, recorded_at, reversed_at
		FROM house_tab_settlements WHERE house_tab_id = $1 ORDER BY recorded_at`, s.HouseTabID)
	if err != nil {
		return d, err
	}
	if d.Payments, err = pgx.CollectRows(pays, pgx.RowToStructByPos[StayPayment]); err != nil {
		return d, err
	}
	if d.Payments == nil {
		d.Payments = []StayPayment{}
	}

	if s.CheckedOutAt == nil && s.CancelledAt == nil && s.RateCents > 0 {
		if nights == 0 {
			nights = s.NightsSoFar - s.NightsCharged
		}
		if nights > 0 {
			q := CloseQuote{SubtotalCents: int64(nights) * s.RateCents}
			if err := applyTenantRates(ctx, &q); err != nil {
				return d, err
			}
			d.NightQuote = &NightQuote{Nights: nights, SubtotalCents: q.SubtotalCents,
				ServiceChargeCents: q.ServiceChargeCents, TaxCents: q.TaxCents, TotalCents: q.TotalCents}
		}
	}
	return d, nil
}

func respondStay(w http.ResponseWriter, r *http.Request, status int, id uuid.UUID) {
	d, err := loadStayDetail(r.Context(), id, 0)
	if err != nil {
		internalErr(w, err)
		return
	}
	writeJSON(w, status, d)
}

// =========================================================================
// Check in, edit, cancel
// =========================================================================

type stayBody struct {
	RoomID     *uuid.UUID `json:"room_id"`
	GuestName  *string    `json:"guest_name"`
	GuestPhone *string    `json:"guest_phone"`
	Guests     *int       `json:"guests"`
	RateCents  *int64     `json:"rate_cents"`
	// ExpectedCheckout is YYYY-MM-DD; "" clears it.
	ExpectedCheckout *string `json:"expected_checkout"`
	Note             *string `json:"note"`
}

func (b *stayBody) check() string {
	if b.GuestName != nil {
		*b.GuestName = strings.TrimSpace(*b.GuestName)
		if n := len([]rune(*b.GuestName)); n < 1 || n > 80 {
			return "enter the guest's name"
		}
	}
	if b.GuestPhone != nil {
		*b.GuestPhone = strings.TrimSpace(*b.GuestPhone)
		if len(*b.GuestPhone) > 40 {
			return "that phone number is too long"
		}
	}
	if b.Guests != nil && (*b.Guests < 1 || *b.Guests > 50) {
		return "guests must be between 1 and 50"
	}
	if b.RateCents != nil && (*b.RateCents < 0 || *b.RateCents > maxRateCents) {
		return "the nightly rate doesn't look right"
	}
	if b.ExpectedCheckout != nil && *b.ExpectedCheckout != "" {
		if _, err := time.Parse("2006-01-02", *b.ExpectedCheckout); err != nil {
			return "expected_checkout must be YYYY-MM-DD"
		}
	}
	if b.Note != nil {
		*b.Note = strings.TrimSpace(*b.Note)
		if len([]rune(*b.Note)) > 500 {
			return "that note is too long"
		}
	}
	return ""
}

// CheckInStay — POST /v1/stays.
func CheckInStay(hub *realtime.Hub) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var body stayBody
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeErr(w, http.StatusBadRequest, "bad_request", err.Error())
			return
		}
		if body.RoomID == nil || body.GuestName == nil {
			writeErr(w, http.StatusBadRequest, "bad_request", "a room and a guest name are required")
			return
		}
		if msg := body.check(); msg != "" {
			writeErr(w, http.StatusBadRequest, "bad_request", msg)
			return
		}
		ctx := r.Context()
		tx := appctx.Tx(ctx)
		t, _ := appctx.TenantFromContext(ctx)
		user, _ := appctx.UserFromContext(ctx)

		// The room row is the lock two receptionists meet on.
		room, ok := lockFreeRoom(w, r, *body.RoomID)
		if !ok {
			return
		}
		phone := ""
		if body.GuestPhone != nil {
			phone = *body.GuestPhone
		}
		tabName, err := freeTabName(ctx, tx, *body.GuestName, room)
		if err != nil {
			internalErr(w, err)
			return
		}
		var tabID, stayID uuid.UUID
		if err := tx.QueryRow(ctx, `
			INSERT INTO house_tabs (tenant_id, name, notes, contact_phone, created_by_user_id)
			VALUES ($1, $2, '', $3, $4) RETURNING id`, t.ID, tabName, phone, user.ID).Scan(&tabID); err != nil {
			internalErr(w, err)
			return
		}
		if err := tx.QueryRow(ctx, `
			INSERT INTO stays (tenant_id, room_id, house_tab_id, guest_name, guest_phone, guests,
			                   rate_cents, expected_checkout, note, checked_in_by_user_id)
			SELECT $1, r.id, $3, $4, $5, COALESCE($6, 1), COALESCE($7, r.rate_cents),
			       NULLIF($8, '')::date, COALESCE($9, ''), $10
			FROM stay_rooms r WHERE r.id = $2
			RETURNING id
		`, t.ID, *body.RoomID, tabID, *body.GuestName, phone, body.Guests, body.RateCents,
			body.ExpectedCheckout, body.Note, user.ID).Scan(&stayID); err != nil {
			internalErr(w, err)
			return
		}
		if err := stayAudit(ctx, "check_in", stayID, "checked %s into %s", *body.GuestName, roomTitle(room)); err != nil {
			internalErr(w, err)
			return
		}
		broadcastStay(ctx, hub, stayID)
		respondStay(w, r, http.StatusCreated, stayID)
	}
}

// freeTabName names the guest's account so it reads well if it ever reaches the
// Credit page. Names are unique per café, and a regular may take the same room
// twice in one day.
func freeTabName(ctx context.Context, tx pgx.Tx, guest, room string) (string, error) {
	var day string
	if err := tx.QueryRow(ctx, `
		SELECT to_char(now() AT TIME ZONE timezone, 'DD Mon YYYY') FROM tenants WHERE id = current_tenant_id()`).Scan(&day); err != nil {
		return "", err
	}
	base := guest + " · " + roomTitle(room) + " · " + day
	name := base
	for i := 2; ; i++ {
		var taken bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM house_tabs WHERE lower(name) = lower($1) AND deleted_at IS NULL)`,
			name).Scan(&taken); err != nil {
			return "", err
		}
		if !taken {
			return name, nil
		}
		name = fmt.Sprintf("%s (%d)", base, i)
	}
}

// UpdateStay — PATCH /v1/stays/{id}: guest details, rate, or a different room.
func UpdateStay(hub *realtime.Hub) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := urlUUID(w, r, "id")
		if !ok {
			return
		}
		var body stayBody
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeErr(w, http.StatusBadRequest, "bad_request", err.Error())
			return
		}
		if msg := body.check(); msg != "" {
			writeErr(w, http.StatusBadRequest, "bad_request", msg)
			return
		}
		ctx := r.Context()
		tx := appctx.Tx(ctx)
		s, ok := lockStay(w, r, id, true)
		if !ok {
			return
		}
		room, guest := s.RoomName, s.GuestName
		moved := body.RoomID != nil && *body.RoomID != s.RoomID
		if moved {
			if room, ok = lockFreeRoom(w, r, *body.RoomID); !ok {
				return
			}
		}
		if body.GuestName != nil {
			guest = *body.GuestName
		}
		if _, err := tx.Exec(ctx, `
			UPDATE stays SET
			  room_id = COALESCE($2, room_id), guest_name = COALESCE($3, guest_name),
			  guest_phone = COALESCE($4, guest_phone), guests = COALESCE($5, guests),
			  rate_cents = COALESCE($6, rate_cents), note = COALESCE($7, note),
			  expected_checkout = CASE WHEN $8::text IS NULL THEN expected_checkout
			                           ELSE NULLIF($8, '')::date END
			WHERE id = $1`, id, body.RoomID, body.GuestName, body.GuestPhone, body.Guests,
			body.RateCents, body.Note, body.ExpectedCheckout); err != nil {
			internalErr(w, err)
			return
		}
		if moved || guest != s.GuestName {
			name, err := freeTabName(ctx, tx, guest, room)
			if err != nil {
				internalErr(w, err)
				return
			}
			if _, err := tx.Exec(ctx, `UPDATE house_tabs SET name = $2 WHERE id = $1`, s.HouseTabID, name); err != nil {
				internalErr(w, err)
				return
			}
			if err := relabelStayOrders(ctx, hub, id, roomLabel(room, guest)); err != nil {
				internalErr(w, err)
				return
			}
		}
		if body.GuestPhone != nil {
			if _, err := tx.Exec(ctx, `UPDATE house_tabs SET contact_phone = $2 WHERE id = $1`,
				s.HouseTabID, *body.GuestPhone); err != nil {
				internalErr(w, err)
				return
			}
		}
		summary := fmt.Sprintf("updated %s's stay", guest)
		if moved {
			summary = fmt.Sprintf("moved %s from %s to %s", guest, roomTitle(s.RoomName), roomTitle(room))
		} else if body.RateCents != nil && *body.RateCents != s.RateCents {
			summary = fmt.Sprintf("changed %s's rate from %s to %s a night", guest,
				audit.Money(s.RateCents), audit.Money(*body.RateCents))
		}
		if err := stayAudit(ctx, "update", id, "%s", summary); err != nil {
			internalErr(w, err)
			return
		}
		broadcastStay(ctx, hub, id)
		respondStay(w, r, http.StatusOK, id)
	}
}

// CancelStay — POST /v1/stays/{id}/cancel. For a check-in made by mistake, so
// only while nothing has been charged or paid.
func CancelStay(hub *realtime.Hub) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := urlUUID(w, r, "id")
		if !ok {
			return
		}
		s, ok := lockStay(w, r, id, true)
		if !ok {
			return
		}
		ctx := r.Context()
		tx := appctx.Tx(ctx)
		if _, err := lockHouseTab(ctx, tx, s.HouseTabID); err != nil {
			internalErr(w, err)
			return
		}
		var used bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM payments WHERE house_tab_id = $2)
			    OR EXISTS (SELECT 1 FROM house_tab_settlements WHERE house_tab_id = $2)
			    OR EXISTS (SELECT 1 FROM orders WHERE stay_id = $1 AND status IN ('open', 'closed'))`,
			id, s.HouseTabID).Scan(&used); err != nil {
			internalErr(w, err)
			return
		}
		if used {
			writeErr(w, http.StatusConflict, "stay_in_use",
				"this stay already has orders or charges — check the guest out instead")
			return
		}
		if _, err := tx.Exec(ctx, `UPDATE stays SET cancelled_at = now() WHERE id = $1`, id); err != nil {
			internalErr(w, err)
			return
		}
		if _, err := tx.Exec(ctx, `
			UPDATE house_tabs SET deleted_at = now(), is_active = false WHERE id = $1`, s.HouseTabID); err != nil {
			internalErr(w, err)
			return
		}
		if err := stayAudit(ctx, "cancel", id, "cancelled %s's check-in to %s", s.GuestName, roomTitle(s.RoomName)); err != nil {
			internalErr(w, err)
			return
		}
		broadcastStay(ctx, hub, id)
		w.WriteHeader(http.StatusNoContent)
	}
}

// =========================================================================
// Ordering to a room
// =========================================================================

// openRoomOrder is OpenOrder for a room: one running tab per stay, so the second
// waiter to tap Room 101 joins the first one's tab. 200 when joining, 201 when
// opening. Holding the stay keeps a checkout from finishing underneath it.
func openRoomOrder(w http.ResponseWriter, r *http.Request, hub *realtime.Hub, stayID uuid.UUID, notes string) {
	s, ok := lockStay(w, r, stayID, true)
	if !ok {
		return
	}
	ctx := r.Context()
	tx := appctx.Tx(ctx)
	t, _ := appctx.TenantFromContext(ctx)
	user, _ := appctx.UserFromContext(ctx)

	o := Order{Items: []OrderItem{}, StayID: &stayID, StayHouseTabID: &s.HouseTabID}
	status := http.StatusCreated
	const cols = `id, table_label, status::text, opened_by_user_id, opened_at, notes, order_type`
	dst := []any{&o.ID, &o.TableLabel, &o.Status, &o.OpenedByUserID, &o.OpenedAt, &o.Notes, &o.OrderType}
	if s.OpenOrderID != nil {
		status = http.StatusOK
		if err := tx.QueryRow(ctx, `SELECT `+cols+` FROM orders WHERE id = $1`, *s.OpenOrderID).Scan(dst...); err != nil {
			internalErr(w, err)
			return
		}
		writeJSON(w, status, o)
		return
	}
	if err := tx.QueryRow(ctx, `
		INSERT INTO orders (tenant_id, table_label, opened_by_user_id, notes, order_type, stay_id)
		VALUES ($1, $2, $3, $4, 'dine_in', $5) RETURNING `+cols,
		t.ID, roomLabel(s.RoomName, s.GuestName), user.ID, notes, stayID).Scan(dst...); err != nil {
		internalErr(w, err)
		return
	}
	if err := audit.Log(ctx, tx, audit.Entry{
		Action: "open", Entity: "order", EntityID: &o.ID, Summary: "opened order for " + o.TableLabel,
	}); err != nil {
		internalErr(w, err)
		return
	}
	hub.BroadcastAfterCommit(ctx, t.ID, realtime.Event{
		Topic: realtime.TopicOrders, Action: "order.opened", Ref: map[string]any{"order_id": o.ID.String()},
	})
	broadcastStay(ctx, hub, stayID)
	writeJSON(w, status, o)
}

// =========================================================================
// Nights
// =========================================================================

// roomNightItem finds the hidden menu item nights are billed as, making it the
// first time. It is born deleted, which is what keeps it off every menu.
func roomNightItem(ctx context.Context, tx pgx.Tx, tenantID uuid.UUID) (uuid.UUID, error) {
	find := func() (id uuid.UUID, err error) {
		err = tx.QueryRow(ctx, `SELECT id FROM menu_items WHERE system_key = $1`, roomNightKey).Scan(&id)
		return id, err
	}
	id, err := find()
	if !errors.Is(err, pgx.ErrNoRows) {
		return id, err
	}
	// Two desks adding the café's first night at once must not make two.
	if _, err := tx.Exec(ctx,
		`SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':stay_night', 0))`, tenantID); err != nil {
		return id, err
	}
	if id, err = find(); !errors.Is(err, pgx.ErrNoRows) {
		return id, err
	}
	var cat uuid.UUID
	if err := tx.QueryRow(ctx, `
		INSERT INTO menu_categories (tenant_id, name, is_active, deleted_at)
		VALUES ($1, 'Rooms', false, now()) RETURNING id`, tenantID).Scan(&cat); err != nil {
		return id, err
	}
	err = tx.QueryRow(ctx, `
		INSERT INTO menu_items (tenant_id, category_id, name, price_cents, is_active, system_key, deleted_at)
		VALUES ($1, $2, 'Room night', 0, false, $3, now()) RETURNING id`, tenantID, cat, roomNightKey).Scan(&id)
	return id, err
}

// AddStayNights — POST /v1/stays/{id}/nights {nights}. Adds one closed bill for
// N nights at the guest's rate, charged to the room.
func AddStayNights(hub *realtime.Hub) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := urlUUID(w, r, "id")
		if !ok {
			return
		}
		var body struct {
			Nights int `json:"nights"`
			// AlreadyCharged is the count the person was looking at. If a
			// colleague added nights meanwhile, or a slow request is sent twice,
			// this is what stops the guest paying for them twice.
			AlreadyCharged *int `json:"already_charged"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.AlreadyCharged == nil {
			writeErr(w, http.StatusBadRequest, "bad_request", "nights and already_charged are required")
			return
		}
		if body.Nights < 1 || body.Nights > maxNightsAtOnce {
			writeErr(w, http.StatusBadRequest, "bad_request", "nights must be between 1 and 60")
			return
		}
		s, ok := lockStay(w, r, id, true)
		if !ok {
			return
		}
		if s.NightsCharged != *body.AlreadyCharged {
			writeErr(w, http.StatusConflict, "nights_changed",
				fmt.Sprintf("%d night(s) are already on this bill — check it before adding more", s.NightsCharged))
			return
		}
		if s.RateCents == 0 {
			writeErr(w, http.StatusConflict, "no_rate", "set a nightly rate for this guest first")
			return
		}
		if err := postNights(r.Context(), hub, s, body.Nights); err != nil {
			internalErr(w, err)
			return
		}
		broadcastStay(r.Context(), hub, id)
		respondStay(w, r, http.StatusCreated, id)
	}
}

func postNights(ctx context.Context, hub *realtime.Hub, s Stay, nights int) error {
	tx := appctx.Tx(ctx)
	t, _ := appctx.TenantFromContext(ctx)
	user, _ := appctx.UserFromContext(ctx)

	item, err := roomNightItem(ctx, tx, t.ID)
	if err != nil {
		return err
	}
	var orderID uuid.UUID
	if err := tx.QueryRow(ctx, `
		INSERT INTO orders (tenant_id, table_label, opened_by_user_id, order_type, stay_id)
		VALUES ($1, $2, $3, 'dine_in', $4) RETURNING id`,
		t.ID, roomLabel(s.RoomName, s.GuestName), user.ID, s.ID).Scan(&orderID); err != nil {
		return err
	}
	// Served from the start: there is nothing for a kitchen to do.
	if _, err := tx.Exec(ctx, `
		INSERT INTO order_items (tenant_id, order_id, menu_item_id, menu_item_name, qty,
		                         unit_price_cents, unit_cost_cents, base_price_cents, base_cost_cents,
		                         kitchen_status, served_at)
		VALUES ($1, $2, $3, $4, $5, $6, 0, $6, 0, 'served', now())`,
		t.ID, orderID, item, roomTitle(s.RoomName)+", night", nights, s.RateCents); err != nil {
		return err
	}
	q, err := buildQuote(ctx, orderID)
	if err != nil {
		return err
	}
	if _, err := lockHouseTab(ctx, tx, s.HouseTabID); err != nil {
		return err
	}
	shiftID, err := lockOpenShiftID(ctx)
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO payments (tenant_id, order_id, shift_id, method, amount_cents, reference_no, recorded_by_user_id, house_tab_id)
		VALUES ($1, $2, $3, 'house_tab', $4, '', $5, $6)`,
		t.ID, orderID, nullUUID(shiftID), q.TotalCents, user.ID, s.HouseTabID); err != nil {
		return err
	}
	q.PaidCents, q.BalanceCents = q.TotalCents, 0
	if err := finishSale(ctx, hub, t.ID, orderID, nil, &q); err != nil {
		return err
	}
	return stayAudit(ctx, "charge", s.ID, "added %d night(s) to %s's bill (%s)", nights, s.GuestName, audit.Money(q.TotalCents))
}

// RemoveStayNights — DELETE /v1/stays/{id}/nights/{orderId}. Undoes nights added
// by mistake: the bill becomes a cancelled order and the charge comes off the
// room. Only while the guest is still in and the shift it was added in is still
// open, because a closed shift's report has been counted and signed off.
func RemoveStayNights(hub *realtime.Hub) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := urlUUID(w, r, "id")
		if !ok {
			return
		}
		orderID, ok := urlUUID(w, r, "orderId")
		if !ok {
			return
		}
		s, ok := lockStay(w, r, id, true)
		if !ok {
			return
		}
		ctx := r.Context()
		tx := appctx.Tx(ctx)
		balance, err := lockHouseTab(ctx, tx, s.HouseTabID)
		if err != nil {
			internalErr(w, err)
			return
		}
		if _, err := tx.Exec(ctx, `
			SELECT 1 FROM shifts WHERE id IN (SELECT shift_id FROM payments WHERE order_id = $1) FOR SHARE`, orderID); err != nil {
			internalErr(w, err)
			return
		}
		var total int64
		var shiftClosed bool
		err = tx.QueryRow(ctx, `
			SELECT p.amount_cents, sh.closed_at IS NOT NULL
			FROM orders o
			JOIN payments p ON p.order_id = o.id AND p.house_tab_id = $3
			LEFT JOIN shifts sh ON sh.id = p.shift_id
			WHERE o.id = $1 AND o.stay_id = $2 AND o.status = 'closed'
			  AND EXISTS (SELECT 1 FROM order_items oi JOIN menu_items mi ON mi.id = oi.menu_item_id
			              WHERE oi.order_id = o.id AND mi.system_key = '`+roomNightKey+`')
			FOR UPDATE OF o`, orderID, id, s.HouseTabID).Scan(&total, &shiftClosed)
		if errors.Is(err, pgx.ErrNoRows) {
			writeErr(w, http.StatusNotFound, "not_found", "those nights are not on this bill")
			return
		}
		if err != nil {
			internalErr(w, err)
			return
		}
		if shiftClosed {
			writeErr(w, http.StatusConflict, "shift_closed",
				"the shift these nights were added in is closed, so its report is final — "+
					"check the guest out on credit and write the amount off instead")
			return
		}
		if total > balance {
			writeErr(w, http.StatusConflict, "already_paid",
				"the guest has already paid for these nights — undo the payment first")
			return
		}
		if _, err := tx.Exec(ctx, `DELETE FROM payments WHERE order_id = $1`, orderID); err != nil {
			internalErr(w, err)
			return
		}
		if _, err := tx.Exec(ctx, `
			UPDATE orders SET status = 'cancelled', cancelled_at = now(), closed_at = NULL,
			  notes = 'nights removed from the bill',
			  subtotal_cents = 0, discount_cents = 0, service_charge_cents = 0, tax_cents = 0, total_cents = 0
			WHERE id = $1`, orderID); err != nil {
			internalErr(w, err)
			return
		}
		if err := stayAudit(ctx, "uncharge", id, "removed nights from %s's bill (%s)", s.GuestName, audit.Money(total)); err != nil {
			internalErr(w, err)
			return
		}
		t, _ := appctx.TenantFromContext(ctx)
		hub.BroadcastAfterCommit(ctx, t.ID, realtime.Event{
			Topic: realtime.TopicOrders, Action: "order.closed", Ref: map[string]any{"order_id": orderID.String()},
		})
		broadcastStay(ctx, hub, id)
		respondStay(w, r, http.StatusOK, id)
	}
}

// =========================================================================
// Money in, and checkout
// =========================================================================

// CollectStayPayment — POST /v1/stays/{id}/payments. Part-payment while the
// guest is still in; an advance is taken by adding the nights first.
func CollectStayPayment(hub *realtime.Hub) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := urlUUID(w, r, "id")
		if !ok {
			return
		}
		var body struct {
			AmountCents   int64  `json:"amount_cents"`
			PaymentMethod string `json:"payment_method"`
			ReferenceNo   string `json:"reference_no"`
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
		s, ok := lockStay(w, r, id, true)
		if !ok {
			return
		}
		ctx := r.Context()
		tx := appctx.Tx(ctx)
		balance, err := lockHouseTab(ctx, tx, s.HouseTabID)
		if err != nil {
			internalErr(w, err)
			return
		}
		if body.AmountCents > balance {
			writeErr(w, http.StatusConflict, "overpayment",
				s.GuestName+" owes "+formatPaisa(balance)+" so far. To take an advance, add the nights first.")
			return
		}
		if _, err := recordCollection(ctx, tx, s.HouseTabID, body.AmountCents, method, body.ReferenceNo, ""); err != nil {
			internalErr(w, err)
			return
		}
		broadcastStay(ctx, hub, id)
		respondStay(w, r, http.StatusCreated, id)
	}
}

// ReverseStayPayment — POST /v1/stays/{id}/payments/{settlementId}/reverse.
// The credit reversal under the stay's own permission: the account of a guest in
// a room is not on the Credit page.
func ReverseStayPayment(hub *realtime.Hub) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := urlUUID(w, r, "id")
		if !ok {
			return
		}
		s, ok := lockStay(w, r, id, false)
		if !ok {
			return
		}
		broadcastStay(r.Context(), hub, id)
		rctx := chi.NewRouteContext()
		rctx.URLParams.Add("id", s.HouseTabID.String())
		rctx.URLParams.Add("settlementId", chi.URLParam(r, "settlementId"))
		ReverseHouseTabSettlement(w, r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, rctx)))
	}
}

// CheckOutStay — POST /v1/stays/{id}/checkout.
//
// Everything is decided before the first write, while holding the stay and its
// account: a 4xx commits here, and a checkout must happen completely or not at
// all.
func CheckOutStay(hub *realtime.Hub) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := urlUUID(w, r, "id")
		if !ok {
			return
		}
		var body struct {
			// ExpectedBalanceCents is the figure on the screen when the guest
			// was asked to pay.
			ExpectedBalanceCents *int64 `json:"expected_balance_cents"`
			PaymentMethod        string `json:"payment_method"`
			ReferenceNo          string `json:"reference_no"`
			LeaveOnCredit        bool   `json:"leave_on_credit"`
			GuestPhone           string `json:"guest_phone"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.ExpectedBalanceCents == nil {
			writeErr(w, http.StatusBadRequest, "bad_request", "expected_balance_cents required")
			return
		}
		s, ok := lockStay(w, r, id, true)
		if !ok {
			return
		}
		ctx := r.Context()
		tx := appctx.Tx(ctx)
		user, _ := appctx.UserFromContext(ctx)
		balance, err := lockHouseTab(ctx, tx, s.HouseTabID)
		if err != nil {
			internalErr(w, err)
			return
		}
		// Open food for the room, or a table's bill part-charged to it.
		var where string
		err = tx.QueryRow(ctx, `
			SELECT COALESCE(st.name, NULLIF(btrim(o.table_label), ''), 'another tab')
			FROM orders o LEFT JOIN service_tables st ON st.id = o.service_table_id
			WHERE o.status = 'open'
			  AND (o.stay_id = $1 OR EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.house_tab_id = $2))
			ORDER BY o.opened_at LIMIT 1`, id, s.HouseTabID).Scan(&where)
		if err == nil {
			writeErr(w, http.StatusConflict, "open_order",
				"there is still an open order for "+where+" — charge it to the room or cancel it first")
			return
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			internalErr(w, err)
			return
		}
		if balance != *body.ExpectedBalanceCents {
			writeErr(w, http.StatusConflict, "balance_changed",
				"the bill changed while you were looking at it — it is now "+formatPaisa(balance))
			return
		}

		onCredit := body.LeaveOnCredit && balance > 0
		method := ""
		phone := strings.TrimSpace(body.GuestPhone)
		switch {
		case onCredit:
			if bs, ok := billing.StateFromContext(ctx); ok && !bs.Has(billing.FeatureHouseTabs) {
				writeErr(w, http.StatusConflict, "credit_unavailable", "credit accounts are not part of this plan")
				return
			}
			if phone == "" {
				phone = s.GuestPhone
			}
			// The same rule as opening any credit account: someone who owes
			// money must be reachable.
			if !validPhone(phone) {
				writeErr(w, http.StatusBadRequest, "phone_required",
					"add a phone number to leave a balance on credit (for a foreign number, start with + and the country code)")
				return
			}
			phone = normalizePhone(phone)
		case balance > 0:
			if method, err = collectionMethod(body.PaymentMethod); err != nil {
				writeErr(w, http.StatusBadRequest, "bad_method", err.Error())
				return
			}
		}

		if method != "" {
			if _, err := recordCollection(ctx, tx, s.HouseTabID, balance, method, body.ReferenceNo, ""); err != nil {
				internalErr(w, err)
				return
			}
		}
		if _, err := tx.Exec(ctx, `
			UPDATE stays SET checked_out_at = now(), checked_out_by_user_id = $2, left_on_credit = $3
			WHERE id = $1`, id, user.ID, onCredit); err != nil {
			internalErr(w, err)
			return
		}
		if onCredit {
			_, err = tx.Exec(ctx, `UPDATE house_tabs SET contact_phone = $2 WHERE id = $1`, s.HouseTabID, phone)
		} else {
			_, err = tx.Exec(ctx, `UPDATE house_tabs SET is_active = false, archived_at = now() WHERE id = $1`, s.HouseTabID)
		}
		if err != nil {
			internalErr(w, err)
			return
		}
		how := "nothing owed"
		if onCredit {
			how = audit.Money(balance) + " left on credit"
		} else if balance > 0 {
			how = audit.Money(balance) + " paid"
		}
		if err := stayAudit(ctx, "check_out", id, "checked %s out of %s, %s", s.GuestName, roomTitle(s.RoomName), how); err != nil {
			internalErr(w, err)
			return
		}
		broadcastStay(ctx, hub, id)
		respondStay(w, r, http.StatusOK, id)
	}
}
