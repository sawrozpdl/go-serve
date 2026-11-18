package api

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/pewssh/cafe-mgmt/api/internal/appctx"
	"github.com/pewssh/cafe-mgmt/api/internal/respond"
)

// =========================================================================
// Range parsing
//
// Supported ?range= values: today | yesterday | 7d | 30d | mtd | ytd
// All boundaries are computed in the tenant timezone, then converted to
// UTC for comparison against timestamptz columns.
// =========================================================================

type rangeWindow struct {
	From  time.Time
	To    time.Time
	Label string
	Days  int // number of day-buckets in the window (used for series)
	TZ    string
}

// resolveRangeFull parses a range with optional explicit from/to overrides
// (used when range=custom or callers want to constrain a preset further).
//
// Presets: today | yesterday | 7d | 30d | thisweek | lastweek | mtd |
//
//	lastmonth | ytd | all | custom
func resolveRangeFull(ctx context.Context, raw, fromStr, toStr string) (rangeWindow, error) {
	t, _ := appctx.TenantFromContext(ctx)
	tz := t.Timezone
	if tz == "" {
		tz = "Asia/Kathmandu"
	}

	tx := appctx.Tx(ctx)
	var nowLocal time.Time
	if err := tx.QueryRow(ctx, `SELECT (now() AT TIME ZONE $1)::timestamp`, tz).Scan(&nowLocal); err != nil {
		return rangeWindow{}, err
	}

	day := time.Date(nowLocal.Year(), nowLocal.Month(), nowLocal.Day(), 0, 0, 0, 0, time.UTC)
	endOfDay := day.Add(24 * time.Hour)

	var from, to time.Time
	var days int
	label := strings.TrimSpace(strings.ToLower(raw))
	if label == "" {
		if fromStr != "" || toStr != "" {
			label = "custom"
		} else {
			label = "today"
		}
	}
	switch label {
	case "today":
		from, to, days = day, endOfDay, 1
	case "yesterday":
		from, to, days = day.AddDate(0, 0, -1), day, 1
	case "dby":
		// Day before yesterday — same shape as yesterday, just shifted one
		// more day back. Surfaces the most recent few service days as
		// quick-pick chips on the profitability page.
		from, to, days = day.AddDate(0, 0, -2), day.AddDate(0, 0, -1), 1
	case "7d":
		from, to, days = day.AddDate(0, 0, -6), endOfDay, 7
	case "30d":
		from, to, days = day.AddDate(0, 0, -29), endOfDay, 30
	case "thisweek":
		// Week starts Monday in Nepal calendar conventions; matches ISO.
		offset := int(day.Weekday()) - 1
		if offset < 0 {
			offset = 6 // Sunday → 6 days back
		}
		from = day.AddDate(0, 0, -offset)
		to, days = endOfDay, 7
	case "lastweek":
		offset := int(day.Weekday()) - 1
		if offset < 0 {
			offset = 6
		}
		startThisWeek := day.AddDate(0, 0, -offset)
		from = startThisWeek.AddDate(0, 0, -7)
		to, days = startThisWeek, 7
	case "mtd":
		from, to = time.Date(day.Year(), day.Month(), 1, 0, 0, 0, 0, time.UTC), endOfDay
		days = int(to.Sub(from).Hours() / 24)
	case "lastmonth":
		startThisMonth := time.Date(day.Year(), day.Month(), 1, 0, 0, 0, 0, time.UTC)
		startLastMonth := startThisMonth.AddDate(0, -1, 0)
		from, to = startLastMonth, startThisMonth
		days = int(to.Sub(from).Hours() / 24)
	case "ytd":
		from, to = time.Date(day.Year(), 1, 1, 0, 0, 0, 0, time.UTC), endOfDay
		days = int(to.Sub(from).Hours() / 24)
	case "all":
		// `to, days = endOfDay, int(to.Sub(from)...)` read `to` on the right-hand
		// side BEFORE the assignment, so days came out hugely negative and was
		// clamped to 1 below — an all-time series silently became a 14-bar chart.
		from = time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
		to = endOfDay
		days = int(to.Sub(from).Hours()/24) + 1
	case "custom":
		if fromStr == "" || toStr == "" {
			return rangeWindow{}, errBadRange
		}
		fp, fDateOnly, e1 := parseDateOrTime(fromStr)
		tp, tDateOnly, e2 := parseDateOrTime(toStr)
		if e1 != nil || e2 != nil {
			return rangeWindow{}, errBadRange
		}
		// Date-only inputs (YYYY-MM-DD, the common case from the UI) name whole
		// tenant-local days. Anchor them at local midnight, and make the `to`
		// day inclusive by advancing to the start of the following day so the
		// `closed_at < to` comparison still captures the whole last day. This is
		// also what makes a single-day range (from === to) valid — it resolves
		// to [day 00:00, next-day 00:00) rather than a zero-width window.
		loc, err := time.LoadLocation(tz)
		if err != nil {
			loc = time.UTC
		}
		if fDateOnly {
			fp = time.Date(fp.Year(), fp.Month(), fp.Day(), 0, 0, 0, 0, loc).UTC()
		}
		if tDateOnly {
			tp = time.Date(tp.Year(), tp.Month(), tp.Day(), 0, 0, 0, 0, loc).AddDate(0, 0, 1).UTC()
		}
		if !tp.After(fp) {
			return rangeWindow{}, errBadRange
		}
		from, to = fp, tp
		days = int(to.Sub(from).Hours()/24 + 0.5)
	default:
		from, to, days = day, endOfDay, 1
		label = "today"
	}

	// Convert local-day boundaries to absolute UTC for timestamptz comparison.
	if label != "custom" {
		loc, err := time.LoadLocation(tz)
		if err == nil {
			from = time.Date(from.Year(), from.Month(), from.Day(), 0, 0, 0, 0, loc).UTC()
			to = time.Date(to.Year(), to.Month(), to.Day(), 0, 0, 0, 0, loc).UTC()
		}
	}

	if days < 1 {
		days = 1
	}
	return rangeWindow{From: from, To: to, Label: label, Days: days, TZ: tz}, nil
}

var errBadRange = errBadRangeT{}

type errBadRangeT struct{}

func (errBadRangeT) Error() string { return "invalid range/from/to" }

// writeRangeErr reports a resolveRangeFull failure. Only errBadRange is the
// caller's fault; the function also queries the DB for "now", and that query
// failing (or the client aborting it) is not a bad range. Mapping it to a 400
// hid real DB failures, and mapping a bad range to a 500 paged on user input.
func writeRangeErr(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, errBadRange):
		writeErr(w, http.StatusBadRequest, "bad_range", err.Error())
	case respond.ClientGone(r.Context()):
		writeErr(w, respond.StatusClientClosedRequest, "client_closed_request", "client went away")
	default:
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
	}
}

// parseDateOrTime parses an RFC3339 timestamp or a bare YYYY-MM-DD date. The
// bool return reports whether the input was date-only, so callers can decide to
// expand it into a full tenant-local day window.
func parseDateOrTime(s string) (time.Time, bool, error) {
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t, false, nil
	}
	if t, err := time.Parse("2006-01-02", s); err == nil {
		return t, true, nil
	}
	return time.Time{}, false, errBadRange
}

// =========================================================================
// /v1/reports/dashboard
// =========================================================================

type DashboardKPIs struct {
	SalesCents int64 `json:"sales_cents"`
	// TabCents is the slice of SalesCents settled to house tabs — money that
	// is owed, not collected. Surfaced so "Sales" isn't mistaken for cash in
	// hand. Always <= SalesCents.
	TabCents int64 `json:"tab_cents"`
	// CreditCollectedCents is credit (house-tab) money taken in during the
	// period. It pays down sales recognised on an earlier day, so it is
	// deliberately NOT part of SalesCents and never enters NetCents.
	CreditCollectedCents int64 `json:"credit_collected_cents"`
	TaxCents             int64 `json:"tax_cents"`
	ServiceCents         int64 `json:"service_cents"`
	OrderCount           int   `json:"order_count"`
	AvgTicketCents       int64 `json:"avg_ticket_cents"`
	ExpensesCents        int64 `json:"expenses_cents"`
	NetCents             int64 `json:"net_cents"`
	VoidCount            int   `json:"void_count"`
	DiscountCents        int64 `json:"discount_cents"`
	// ReturnsCents is IRD sales returns + reverse entries issued in the period
	// (money.go RETURNS). SalesCents stays the billed figure; NetCents is net
	// of returns. ReturnsVATCents is the VAT inside them.
	ReturnsCents    int64 `json:"returns_cents"`
	ReturnsVATCents int64 `json:"returns_vat_cents"`
}

type DailyPoint struct {
	Day        string `json:"day"`
	SalesCents int64  `json:"sales_cents"`
}

type TopItem struct {
	MenuItemID   uuid.UUID `json:"menu_item_id"`
	Name         string    `json:"name"`
	CategoryName *string   `json:"category_name,omitempty"`
	Qty          int       `json:"qty"`
	RevenueCents int64     `json:"revenue_cents"`
}

// PaymentMix splits the collected (in-hand) portion of Sales by channel for
// the period, so the dashboard can drill "X collected" into cash/online/bank.
// The OnlineCents bucket folds every non-cash, non-bank, non-house_tab method
// (online + legacy esewa/khalti/card/other).
type PaymentMix struct {
	CashCents   int64 `json:"cash_cents"`
	BankCents   int64 `json:"bank_cents"`
	OnlineCents int64 `json:"online_cents"`
}

// TabBreakdownRow is one house tab and how much was charged to it in the
// period — so "X on tab" can drill into who owes what.
type TabBreakdownRow struct {
	HouseTabID  uuid.UUID `json:"house_tab_id"`
	Name        string    `json:"name"`
	AmountCents int64     `json:"amount_cents"`
}

// CreditCollectedRow is one house tab and how much it PAID DOWN in the period —
// the mirror of TabBreakdownRow for the other direction of credit. Lets "X
// credit collected" drill into who actually handed money over, instead of being
// a total with no contributing rows.
type CreditCollectedRow struct {
	HouseTabID  uuid.UUID `json:"house_tab_id"`
	Name        string    `json:"name"`
	AmountCents int64     `json:"amount_cents"`
	// Count of settlements behind AmountCents — one tab can pay several times
	// in a period, and "3 payments" is the difference between a regular and a
	// one-off clearing their balance.
	Count int `json:"count"`
}

type ReportsDashboard struct {
	Range    string        `json:"range"`
	From     time.Time     `json:"from"`
	To       time.Time     `json:"to"`
	Timezone string        `json:"timezone"`
	KPIs     DashboardKPIs `json:"kpis"`
	Daily    []DailyPoint  `json:"daily"`
	// The window the Daily series covers. A single-date filter (today,
	// yesterday, a one-day custom pick) is charted month-to-date — the 1st of
	// that date's month through the date — so it can be wider than [From, To),
	// the KPI window. A from–to range is charted exactly. Reported so the UI can
	// label the chart, instead of letting the bars silently out-sum the Sales
	// figure beside them.
	DailyFrom   time.Time `json:"daily_from"`
	DailyTo     time.Time `json:"daily_to"`
	DailyPadded bool      `json:"daily_padded"`
	// "avg ₹X/day": the mean of every bar in Daily — zero-sales days and the
	// still-trading today included — so the figure always describes exactly the
	// bars drawn (GitHub #32). Computed here so web, mobile and the PDF report
	// cannot disagree about it.
	DailyAvgCents int64             `json:"daily_avg_cents"`
	DailyDays     int               `json:"daily_days"`
	TopSellers    []TopItem         `json:"top_sellers"`
	SlowMovers    []TopItem         `json:"slow_movers"`
	PaymentMix    PaymentMix        `json:"payment_mix"`
	TabBreakdown  []TabBreakdownRow `json:"tab_breakdown"`
	// Who paid down credit in the period. Sums to KPIs.CreditCollectedCents.
	CreditCollectedBreakdown []CreditCollectedRow `json:"credit_collected_breakdown"`
}

func GetDashboard(w http.ResponseWriter, r *http.Request) {
	rng, err := resolveRangeFull(r.Context(),
		r.URL.Query().Get("range"),
		r.URL.Query().Get("from"),
		r.URL.Query().Get("to"))
	if err != nil {
		writeRangeErr(w, r, err)
		return
	}
	log := appctx.Logger(r.Context())
	log.DebugContext(r.Context(), "reports.dashboard",
		"range", rng.Label, "from", rng.From, "to", rng.To)
	tx := appctx.Tx(r.Context())
	resp := ReportsDashboard{
		Range:                    rng.Label,
		From:                     rng.From,
		To:                       rng.To,
		Timezone:                 rng.TZ,
		Daily:                    []DailyPoint{},
		TopSellers:               []TopItem{},
		SlowMovers:               []TopItem{},
		TabBreakdown:             []TabBreakdownRow{},
		CreditCollectedBreakdown: []CreditCollectedRow{},
	}

	// KPIs (closed orders only).
	if err := tx.QueryRow(r.Context(), `
		SELECT
		  COALESCE(SUM(total_cents), 0)::bigint,
		  COALESCE(SUM(tax_cents), 0)::bigint,
		  COALESCE(SUM(service_charge_cents), 0)::bigint,
		  COUNT(*)::int
		FROM orders
		WHERE status = 'closed' AND closed_at >= $1 AND closed_at < $2
	`, rng.From, rng.To).Scan(&resp.KPIs.SalesCents, &resp.KPIs.TaxCents,
		&resp.KPIs.ServiceCents, &resp.KPIs.OrderCount); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	if resp.KPIs.OrderCount > 0 {
		resp.KPIs.AvgTicketCents = resp.KPIs.SalesCents / int64(resp.KPIs.OrderCount)
	}

	// How much of the sales above was settled to a house tab (owed, not in
	// hand). Scoped to the same closed-order window so it's always a subset.
	if err := tx.QueryRow(r.Context(), `
		SELECT COALESCE(SUM(p.amount_cents), 0)::bigint
		FROM payments p
		JOIN orders o ON o.id = p.order_id
		WHERE p.method = 'house_tab'
		  AND o.status = 'closed' AND o.closed_at >= $1 AND o.closed_at < $2
	`, rng.From, rng.To).Scan(&resp.KPIs.TabCents); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}

	// Credit collected in the period: customers paying down tabs charged on
	// earlier days. Windowed on recorded_at (a settlement has no order to hang
	// a closed_at on, and recorded_at is when the money arrived — the same
	// convention expenses use with paid_at). This is money IN, never sales, so
	// it stays out of SalesCents and out of NetCents.
	if err := tx.QueryRow(r.Context(), `
		SELECT COALESCE(SUM(amount_cents), 0)::bigint
		FROM house_tab_settlements
		WHERE recorded_at >= $1 AND recorded_at < $2
		  AND reversed_at IS NULL
		  -- Payments only. A write-off reduces the same balance but no money
		  -- arrived, and this figure's whole meaning is money that did. See 0082.
		  AND kind = 'payment'
	`, rng.From, rng.To).Scan(&resp.KPIs.CreditCollectedCents); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}

	// Drill-down: split the collected (in-hand) portion of sales by channel.
	if err := tx.QueryRow(r.Context(), `
		SELECT
		  COALESCE(SUM(p.amount_cents) FILTER (WHERE p.method = 'cash'), 0)::bigint,
		  COALESCE(SUM(p.amount_cents) FILTER (WHERE p.method = 'bank'), 0)::bigint,
		  COALESCE(SUM(p.amount_cents) FILTER (WHERE p.method NOT IN ('cash','bank','house_tab')), 0)::bigint
		FROM payments p
		JOIN orders o ON o.id = p.order_id
		WHERE o.status = 'closed' AND o.closed_at >= $1 AND o.closed_at < $2
	`, rng.From, rng.To).Scan(&resp.PaymentMix.CashCents, &resp.PaymentMix.BankCents,
		&resp.PaymentMix.OnlineCents); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}

	// Drill-down: which house tabs were charged in the period, and how much —
	// so "X on tab" expands into who owes what.
	tabRows, err := tx.Query(r.Context(), `
		SELECT ht.id, ht.name, COALESCE(SUM(p.amount_cents), 0)::bigint
		FROM payments p
		JOIN orders o ON o.id = p.order_id
		JOIN house_tabs ht ON ht.id = p.house_tab_id
		WHERE p.method = 'house_tab'
		  AND o.status = 'closed' AND o.closed_at >= $1 AND o.closed_at < $2
		GROUP BY ht.id, ht.name
		HAVING SUM(p.amount_cents) > 0
		ORDER BY 3 DESC
	`, rng.From, rng.To)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	for tabRows.Next() {
		var row TabBreakdownRow
		if err := tabRows.Scan(&row.HouseTabID, &row.Name, &row.AmountCents); err != nil {
			tabRows.Close()
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		resp.TabBreakdown = append(resp.TabBreakdown, row)
	}
	tabRows.Close()
	if err := tabRows.Err(); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}

	// Drill-down: who paid down credit in the period, and how much — so "X
	// credit collected" expands into who actually handed money over. Windowed on
	// recorded_at and filtered on reversed_at exactly like the KPI scalar above,
	// so these rows always sum to it.
	creditRows, err := tx.Query(r.Context(), `
		SELECT s.house_tab_id, ht.name,
		       COALESCE(SUM(s.amount_cents), 0)::bigint,
		       COUNT(*)::int
		FROM house_tab_settlements s
		JOIN house_tabs ht ON ht.id = s.house_tab_id
		WHERE s.recorded_at >= $1 AND s.recorded_at < $2
		  AND s.reversed_at IS NULL
		  -- Must match the KPI above exactly: this breakdown promises to sum
		  -- to it, and a write-off in one but not the other breaks that.
		  AND s.kind = 'payment'
		GROUP BY s.house_tab_id, ht.name
		HAVING SUM(s.amount_cents) > 0
		ORDER BY 3 DESC
	`, rng.From, rng.To)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	for creditRows.Next() {
		var row CreditCollectedRow
		if err := creditRows.Scan(&row.HouseTabID, &row.Name, &row.AmountCents, &row.Count); err != nil {
			creditRows.Close()
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		resp.CreditCollectedBreakdown = append(resp.CreditCollectedBreakdown, row)
	}
	creditRows.Close()
	if err := creditRows.Err(); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}

	if err := tx.QueryRow(r.Context(), `
		SELECT COALESCE(SUM(amount_cents), 0)::bigint
		FROM expenses
		WHERE deleted_at IS NULL AND paid_at >= $1 AND paid_at < $2
	`, rng.From, rng.To).Scan(&resp.KPIs.ExpensesCents); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	if err := tx.QueryRow(r.Context(), `
		SELECT COALESCE(SUM(total_cents), 0)::bigint, COALESCE(SUM(vat_cents), 0)::bigint
		FROM credit_notes WHERE issued_at >= $1 AND issued_at < $2
	`, rng.From, rng.To).Scan(&resp.KPIs.ReturnsCents, &resp.KPIs.ReturnsVATCents); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	resp.KPIs.NetCents = resp.KPIs.SalesCents - resp.KPIs.ReturnsCents - resp.KPIs.ExpensesCents

	// Void + discount counters (operational hygiene metric).
	if err := tx.QueryRow(r.Context(), `
		SELECT COUNT(*)::int
		FROM order_items oi
		JOIN orders o ON o.id = oi.order_id
		WHERE oi.voided_at IS NOT NULL
		  AND oi.voided_at >= $1 AND oi.voided_at < $2
	`, rng.From, rng.To).Scan(&resp.KPIs.VoidCount); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	if err := tx.QueryRow(r.Context(), `
		SELECT COALESCE(SUM(amount_cents), 0)::bigint
		FROM order_adjustments oa
		JOIN orders o ON o.id = oa.order_id
		WHERE oa.type = 'discount'
		  AND o.status = 'closed' AND o.closed_at >= $1 AND o.closed_at < $2
	`, rng.From, rng.To).Scan(&resp.KPIs.DiscountCents); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}

	// Daily series. One rule, for every range (GitHub #32):
	//
	//   single date → month to date: the 1st of that date's month through it
	//   from–to     → exactly the range picked, never spilling outside it
	//
	// "This month" picked on the 1st is a single date too, so it lands on the
	// same answer. On the 1st the chart is one bar; that is intended, and the
	// web/mobile charts cap bar width so it reads as a bar, not a slab.
	// (History: 14-day pad → month-to-date → trailing week → month-to-date
	// again, when the trailing week failed QA against the issue.)
	chartFrom := rng.From
	chartTo := rng.To
	if rng.Days == 1 {
		loc, err := time.LoadLocation(rng.TZ)
		if err != nil {
			loc = time.UTC
		}
		// The last instant of the window names its local date; `To` itself is the
		// following midnight, which on the last day of a month is already next
		// month.
		last := rng.To.Add(-time.Second).In(loc)
		chartFrom = time.Date(last.Year(), last.Month(), 1, 0, 0, 0, 0, loc).UTC()
	}
	// The series window is reported back so the UI can label the chart and take
	// its average over the right span. Without it the FE derived "avg/day" from a
	// padded array and showed it beside a KPI covering a different window, and the
	// bars visibly summed to more than the Sales figure next to them.
	resp.DailyFrom = chartFrom
	resp.DailyTo = chartTo
	resp.DailyPadded = !chartFrom.Equal(rng.From)
	rows, err := tx.Query(r.Context(), `
		WITH series AS (
		  SELECT generate_series(
		    date_trunc('day', $1::timestamptz AT TIME ZONE $3),
		    date_trunc('day', ($2::timestamptz - INTERVAL '1 second') AT TIME ZONE $3),
		    INTERVAL '1 day'
		  ) AS local_day
		)
		SELECT
		  to_char(local_day, 'YYYY-MM-DD') AS day,
		  COALESCE(SUM(o.total_cents), 0)::bigint
		FROM series
		LEFT JOIN orders o
		  ON o.status = 'closed'
		 -- Bound the join to the charted window. The day-equality predicate alone
		 -- gives the right answer but forces a scan of every closed order.
		 AND o.closed_at >= $1 AND o.closed_at < $2
		 AND date_trunc('day', o.closed_at AT TIME ZONE $3) = local_day
		GROUP BY local_day
		ORDER BY local_day
	`, chartFrom, chartTo, rng.TZ)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	for rows.Next() {
		var p DailyPoint
		if err := rows.Scan(&p.Day, &p.SalesCents); err != nil {
			rows.Close()
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		resp.Daily = append(resp.Daily, p)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	resp.DailyAvgCents, resp.DailyDays = dailyAverage(resp.Daily)

	// Top sellers (revenue desc) within the requested range.
	resp.TopSellers, err = topItems(r.Context(), rng.From, rng.To, "DESC", 5)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	// Slow movers (revenue asc, but require qty>0 so completely-unsold items
	// don't dominate). Same window.
	resp.SlowMovers, err = topItems(r.Context(), rng.From, rng.To, "ASC", 5)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}

	writeJSON(w, http.StatusOK, resp)
}

// dailyAverage is the mean of every point in a daily series, rounded half up
// to the paisa. Every bucket counts: a day the café sold nothing is a real
// zero in the span being averaged, and today counts as drawn.
func dailyAverage(points []DailyPoint) (avgCents int64, days int) {
	if len(points) == 0 {
		return 0, 0
	}
	var sum int64
	for _, p := range points {
		sum += p.SalesCents
	}
	n := int64(len(points))
	// Sales are never negative, so (sum + n/2) / n is round-half-up.
	return (sum + n/2) / n, len(points)
}

func topItems(ctx context.Context, from, to time.Time, order string, limit int) ([]TopItem, error) {
	if order != "ASC" && order != "DESC" {
		order = "DESC"
	}
	tx := appctx.Tx(ctx)
	rows, err := tx.Query(ctx, `
		SELECT mi.id, mi.name, mc.name,
		       SUM(oi.qty)::int,
		       SUM(oi.qty * oi.unit_price_cents)::bigint
		FROM order_items oi
		JOIN orders o ON o.id = oi.order_id
		JOIN menu_items mi ON mi.id = oi.menu_item_id
		LEFT JOIN menu_categories mc ON mc.id = mi.category_id
		WHERE o.status = 'closed'
		  AND o.closed_at >= $1 AND o.closed_at < $2
		  AND oi.voided_at IS NULL
		GROUP BY mi.id, mi.name, mc.name
		HAVING SUM(oi.qty) > 0
		ORDER BY SUM(oi.qty * oi.unit_price_cents) `+order+`
		LIMIT $3
	`, from, to, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TopItem{}
	for rows.Next() {
		var t TopItem
		if err := rows.Scan(&t.MenuItemID, &t.Name, &t.CategoryName, &t.Qty, &t.RevenueCents); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// =========================================================================
// /v1/reports/sales?from=&to=&group_by=item|category|day
// =========================================================================

type SalesByDay struct {
	Day          string `json:"day"`
	OrderCount   int    `json:"order_count"`
	RevenueCents int64  `json:"revenue_cents"`
}

type SalesByItem struct {
	MenuItemID   uuid.UUID  `json:"menu_item_id"`
	Name         string     `json:"name"`
	CategoryID   *uuid.UUID `json:"category_id,omitempty"`
	CategoryName *string    `json:"category_name,omitempty"`
	Qty          int        `json:"qty"`
	RevenueCents int64      `json:"revenue_cents"`
}

type SalesByCategory struct {
	MenuCategoryID uuid.UUID `json:"menu_category_id"`
	Name           string    `json:"name"`
	Qty            int       `json:"qty"`
	RevenueCents   int64     `json:"revenue_cents"`
}

func GetSales(w http.ResponseWriter, r *http.Request) {
	// Resolve the window through resolveRangeFull like every other report, rather
	// than passing the client's raw strings into SQL. Two things were wrong with
	// that: the strings were cast in the DATABASE's timezone (not the tenant's)
	// while the day grouping below used the tenant's, and nothing validated them,
	// so a malformed value reached the query. This was the third distinct window
	// convention in the codebase; now there is one.
	rng, err := resolveRangeFull(r.Context(),
		r.URL.Query().Get("range"),
		r.URL.Query().Get("from"),
		r.URL.Query().Get("to"))
	if err != nil {
		writeRangeErr(w, r, err)
		return
	}
	tz := rng.TZ
	from, to := rng.From, rng.To

	groupBy := r.URL.Query().Get("group_by")
	if groupBy == "" {
		groupBy = "day"
	}
	limit := parseInt(r.URL.Query().Get("limit"), 100)

	log := appctx.Logger(r.Context())
	log.DebugContext(r.Context(), "reports.sales",
		"from", from, "to", to, "group_by", groupBy, "limit", limit)

	tx := appctx.Tx(r.Context())

	switch groupBy {
	case "day":
		rows, err := tx.Query(r.Context(), `
			SELECT to_char(date_trunc('day', closed_at AT TIME ZONE $3), 'YYYY-MM-DD'),
			       COUNT(*)::int,
			       COALESCE(SUM(total_cents), 0)::bigint
			FROM orders
			WHERE status = 'closed' AND closed_at >= $1 AND closed_at < $2
			GROUP BY 1
			ORDER BY 1
		`, from, to, tz)
		runListResp[SalesByDay](w, rows, err, "rows", func(s *SalesByDay, r pgx.Row) error {
			return r.Scan(&s.Day, &s.OrderCount, &s.RevenueCents)
		})
	case "item":
		rows, err := tx.Query(r.Context(), `
			SELECT mi.id, mi.name, mc.id, mc.name,
			       SUM(oi.qty)::int,
			       SUM(oi.qty * oi.unit_price_cents)::bigint
			FROM order_items oi
			JOIN orders o ON o.id = oi.order_id
			JOIN menu_items mi ON mi.id = oi.menu_item_id
			LEFT JOIN menu_categories mc ON mc.id = mi.category_id
			WHERE o.status = 'closed' AND o.closed_at >= $1 AND o.closed_at < $2
			  AND oi.voided_at IS NULL
			GROUP BY mi.id, mi.name, mc.id, mc.name
			ORDER BY SUM(oi.qty * oi.unit_price_cents) DESC
			LIMIT $3
		`, from, to, limit)
		runListResp[SalesByItem](w, rows, err, "rows", func(s *SalesByItem, r pgx.Row) error {
			return r.Scan(&s.MenuItemID, &s.Name, &s.CategoryID, &s.CategoryName, &s.Qty, &s.RevenueCents)
		})
	case "category":
		rows, err := tx.Query(r.Context(), `
			SELECT mc.id, mc.name,
			       SUM(oi.qty)::int,
			       SUM(oi.qty * oi.unit_price_cents)::bigint
			FROM order_items oi
			JOIN orders o ON o.id = oi.order_id
			JOIN menu_items mi ON mi.id = oi.menu_item_id
			JOIN menu_categories mc ON mc.id = mi.category_id
			WHERE o.status = 'closed' AND o.closed_at >= $1 AND o.closed_at < $2
			  AND oi.voided_at IS NULL
			GROUP BY mc.id, mc.name
			ORDER BY SUM(oi.qty * oi.unit_price_cents) DESC
		`, from, to)
		runListResp[SalesByCategory](w, rows, err, "rows", func(s *SalesByCategory, r pgx.Row) error {
			return r.Scan(&s.MenuCategoryID, &s.Name, &s.Qty, &s.RevenueCents)
		})
	default:
		writeErr(w, http.StatusBadRequest, "bad_request", "group_by must be day|item|category")
	}
}

// =========================================================================
// helpers
// =========================================================================

func parseInt(s string, def int) int {
	if s == "" {
		return def
	}
	n, err := strconv.Atoi(s)
	if err != nil || n <= 0 {
		return def
	}
	return n
}

// runListResp consumes a query result, scans each row through `scan`, and
// writes the aggregated JSON. Generic over the row type so each report can
// declare its own shape without boilerplate.
func runListResp[T any](w http.ResponseWriter, rows pgx.Rows, qerr error, key string, scan func(*T, pgx.Row) error) {
	if qerr != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", qerr.Error())
		return
	}
	defer rows.Close()
	out := []T{}
	for rows.Next() {
		var t T
		if err := scan(&t, rows); err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		out = append(out, t)
	}
	if err := rows.Err(); err != nil {
		writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{key: out})
}
