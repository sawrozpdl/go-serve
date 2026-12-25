package api

import (
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// PublicPlan is the customer-safe plan shape for the request-access form's
// plan picker. Excludes internal flags.
type PublicPlan struct {
	Key          string `json:"key"`
	Name         string `json:"name"`
	MemberLimit  *int   `json:"member_limit"`
	PriceCopy    string `json:"price_copy"`
	IsEnterprise bool   `json:"is_enterprise"`
}

// ListPublicPlans — GET /public/plans. Active paid tiers (trial is automatic on
// provisioning, so it's omitted from the picker).
func ListPublicPlans(pool *pgxpool.Pool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		rows, err := pool.Query(r.Context(), `
			SELECT key, name, member_limit, price_copy, is_enterprise
			FROM plans
			WHERE active AND key <> 'trial'
			ORDER BY sort_order, name
		`)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
			return
		}
		defer rows.Close()
		out := []PublicPlan{}
		for rows.Next() {
			var p PublicPlan
			if err := rows.Scan(&p.Key, &p.Name, &p.MemberLimit, &p.PriceCopy, &p.IsEnterprise); err != nil {
				writeErr(w, http.StatusInternalServerError, "internal_error", err.Error())
				return
			}
			out = append(out, p)
		}
		writeJSON(w, http.StatusOK, map[string]any{"plans": out})
	}
}

// RequestAccess — POST /public/request-access (unauthenticated).
//
//	body: { name, cafe_name, email, phone, desired_plan?, message? }
//
// Captures an inbound lead at the head of the pipeline (0061) — the same table
// an agent's own leads live in, so there is one queue rather than two. A
// partial unique index allows only one OPEN lead per email; a duplicate returns
// a friendly "already pending" rather than an error (and never reveals whether
// the email is otherwise known).
//
// The wire contract is deliberately unchanged from when this wrote to
// tenant_requests: the landing site and the public form depend on it.
func RequestAccess(pool *pgxpool.Pool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Name        string `json:"name"`
			CafeName    string `json:"cafe_name"`
			Email       string `json:"email"`
			Phone       string `json:"phone"`
			DesiredPlan string `json:"desired_plan"`
			Message     string `json:"message"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeErr(w, http.StatusBadRequest, "bad_request", "invalid json")
			return
		}
		name := strings.TrimSpace(body.Name)
		cafe := strings.TrimSpace(body.CafeName)
		email := strings.ToLower(strings.TrimSpace(body.Email))
		phone := strings.TrimSpace(body.Phone)
		if name == "" || cafe == "" || email == "" || !strings.Contains(email, "@") {
			writeErr(w, http.StatusBadRequest, "bad_request", "name, cafe name and a valid email are required")
			return
		}
		if phone == "" {
			writeErr(w, http.StatusBadRequest, "bad_request", "a contact phone number is required")
			return
		}
		if len(name) > 120 || len(cafe) > 120 || len(body.Message) > 2000 {
			writeErr(w, http.StatusBadRequest, "bad_request", "one of the fields is too long")
			return
		}

		var ipArg any
		// Behind the proxy RemoteAddr is a bare IP (the real-IP middleware rewrote
		// it), so "no port" is the normal case, not a reason to drop the address.
		host := r.RemoteAddr
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		if ip := net.ParseIP(host); ip != nil {
			ipArg = ip.String()
		}

		_, err := pool.Exec(r.Context(), `
			INSERT INTO platform_leads (
				contact_name, cafe_name, email, phone, desired_plan, message, source_ip,
				source, stage
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, 'request_access', 'new')
		`, name, cafe, email, phone,
			strings.TrimSpace(body.DesiredPlan), strings.TrimSpace(body.Message), ipArg)
		if err != nil {
			var pgErr *pgconn.PgError
			if errors.As(err, &pgErr) && pgErr.Code == "23505" {
				writeJSON(w, http.StatusOK, map[string]any{"status": "already_pending"})
				return
			}
			writeErr(w, http.StatusInternalServerError, "internal_error", "could not save your request")
			return
		}
		writeJSON(w, http.StatusCreated, map[string]any{"status": "received"})
	}
}
