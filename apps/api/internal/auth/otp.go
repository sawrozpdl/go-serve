package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"net/http"
	netmail "net/mail"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/pewssh/cafe-mgmt/api/internal/alert"
	"github.com/pewssh/cafe-mgmt/api/internal/appctx"
	"github.com/pewssh/cafe-mgmt/api/internal/mail"
)

// OTPParams threads the env-tunable knobs from config into the handlers.
type OTPParams struct {
	CodeLength     int
	TTLSeconds     int
	ResendCooldown int
	MaxAttempts    int
	// EmailHourlyCap is the primary per-mailbox abuse gate; IPHourlyCap is a
	// loose per-host backstop. Both are disabled when <= 0. See config.OTPConfig.
	EmailHourlyCap int
	IPHourlyCap    int
}

// RequestOTPHandler issues a code for the supplied email and emails it.
//
//	POST /auth/request-otp
//	{ "email": "user@example.com" }
//
// Response is always shaped as success ({sent:true,...}) regardless of
// whether the email exists — never leak account presence. The send itself
// can still fail silently (mailer down, bad address) and that's by design.
func RequestOTPHandler(pool *pgxpool.Pool, mailer *mail.Mailer, p OTPParams, devMode bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeErr(w, http.StatusMethodNotAllowed, "method_not_allowed", "POST required")
			return
		}
		var body struct {
			Email string `json:"email"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeErr(w, http.StatusBadRequest, "bad_request", "invalid body")
			return
		}
		email, err := normalizeEmail(body.Email)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "bad_email", "enter a valid email address")
			return
		}

		ctx := r.Context()
		log := appctx.Logger(ctx)

		// Cooldown: reject if the most-recent un-consumed code was issued
		// within the cooldown window. We compare timestamps in SQL so the
		// API and DB clocks don't drift apart.
		var lastCreated *time.Time
		err = pool.QueryRow(ctx, `
			SELECT created_at FROM email_otps
			WHERE email = $1 AND consumed_at IS NULL
			ORDER BY created_at DESC LIMIT 1
		`, email).Scan(&lastCreated)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			log.ErrorContext(ctx, "otp.request.lookup_failed", "err", err.Error(), "email", email)
			writeErr(w, http.StatusInternalServerError, "internal_error", "otp lookup failed")
			return
		}
		if lastCreated != nil {
			elapsed := time.Since(*lastCreated)
			if elapsed < time.Duration(p.ResendCooldown)*time.Second {
				retry := int((time.Duration(p.ResendCooldown)*time.Second - elapsed).Seconds())
				log.InfoContext(ctx, "otp.cooldown_rejected", "email", email, "retry_after_seconds", retry)
				LogAuthEvent(ctx, AuthOTPRateLimit, "email_otp", email, nil, r.RemoteAddr, r.UserAgent(), "resend_cooldown")
				writeRetryErr(w, retry, "otp_cooldown",
					"Hold on — wait before requesting another code.")
				return
			}
		}

		// Per-EMAIL cap over the trailing hour — the primary abuse gate. Keyed
		// on the mailbox, so it stops one address from being bombed WITHOUT
		// penalizing co-located staff who share a single café NAT IP (the
		// per-IP cap below is only a loose backstop).
		if p.EmailHourlyCap > 0 {
			var count int
			var oldest *time.Time
			if err := pool.QueryRow(ctx, `
				SELECT count(*), min(created_at) FROM email_otps
				WHERE email = $1 AND created_at > now() - interval '1 hour'
			`, email).Scan(&count, &oldest); err != nil {
				// Best-effort like the IP cap: log and continue rather than
				// blocking on a query error. Alert — a degraded DB silently
				// disables OTP abuse throttling (fail-open).
				alert.Fire(ctx, slog.LevelError, "otp.request.email_cap_query_failed", err, "email", email)
			} else if count >= p.EmailHourlyCap {
				log.WarnContext(ctx, "otp.email_throttle_rejected", "email", email, "count", count)
				LogAuthEvent(ctx, AuthOTPRateLimit, "email_otp", email, nil, r.RemoteAddr, r.UserAgent(), "email_hourly_cap")
				retry := 3600
				if oldest != nil {
					retry = int((time.Hour - time.Since(*oldest)).Seconds())
				}
				writeRetryErr(w, retry, "otp_email_cap",
					"Too many codes requested for this email. Try again later.")
				return
			}
		}

		// Per-IP cap over the trailing hour. A loose backstop against mass abuse
		// from a single host — kept generous (a whole café shares one public IP).
		ipStr, _ := appctx.IP(ctx)
		ip := stripPort(ipStr)
		if ip != "" && p.IPHourlyCap > 0 {
			var count int
			var oldest *time.Time
			if err := pool.QueryRow(ctx, `
				SELECT count(*), min(created_at) FROM email_otps
				WHERE request_ip = $1 AND created_at > now() - interval '1 hour'
			`, ip).Scan(&count, &oldest); err != nil {
				// IP-cap check is best-effort; log and continue rather than
				// blocking the user on a query that probably indicates a
				// deeper problem we'll catch on the next write below. Alert —
				// fail-open silently disables the per-IP OTP abuse cap.
				alert.Fire(ctx, slog.LevelError, "otp.request.ip_cap_query_failed", err, "ip", ip)
			} else if count >= p.IPHourlyCap {
				log.WarnContext(ctx, "otp.ip_throttle_rejected", "ip", ip, "count", count)
				LogAuthEvent(ctx, AuthOTPRateLimit, "email_otp", email, nil, r.RemoteAddr, r.UserAgent(), "ip_hourly_cap")
				// The cap frees up once the oldest request in the window ages
				// past the hour, so that's when they can try again.
				retry := 3600
				if oldest != nil {
					retry = int((time.Hour - time.Since(*oldest)).Seconds())
				}
				writeRetryErr(w, retry, "otp_ip_throttle",
					"Too many code requests from this network. Try again later.")
				return
			}
		}

		code, err := generateOTPCode(p.CodeLength)
		if err != nil {
			log.ErrorContext(ctx, "otp.request.code_gen_failed", "err", err.Error())
			writeErr(w, http.StatusInternalServerError, "internal_error", "code generation failed")
			return
		}
		ttl := time.Duration(p.TTLSeconds) * time.Second

		// Supersede any prior un-consumed row and insert the new code in
		// one transaction so we never have two active codes for the same
		// email.
		tx, err := pool.Begin(ctx)
		if err != nil {
			log.ErrorContext(ctx, "otp.request.tx_begin_failed", "err", err.Error())
			writeErr(w, http.StatusInternalServerError, "internal_error", "tx begin failed")
			return
		}
		defer tx.Rollback(ctx)

		if _, err := tx.Exec(ctx,
			`UPDATE email_otps SET consumed_at = now()
			 WHERE email = $1 AND consumed_at IS NULL`, email); err != nil {
			log.ErrorContext(ctx, "otp.request.supersede_failed", "err", err.Error(), "email", email)
			writeErr(w, http.StatusInternalServerError, "internal_error", "otp supersede failed")
			return
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO email_otps (email, code_hash, expires_at, max_attempts, request_ip, request_ua)
			VALUES ($1, $2, $3, $4, $5, $6)
		`, email, hashOTP(code), time.Now().Add(ttl), p.MaxAttempts, nullIfEmpty(ip), nullIfEmpty(r.UserAgent())); err != nil {
			log.ErrorContext(ctx, "otp.request.insert_failed", "err", err.Error(), "email", email)
			writeErr(w, http.StatusInternalServerError, "internal_error", "otp insert failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			log.ErrorContext(ctx, "otp.request.commit_failed", "err", err.Error())
			writeErr(w, http.StatusInternalServerError, "internal_error", "tx commit failed")
			return
		}

		// Fire-and-forget delivery. The request returns immediately; SMTP
		// failures are alerted (the user is locked out) but never bubble up to
		// the client. Detach from the request context (cancelled once we
		// respond) while retaining its logger so the send keeps its req_id.
		if mailer != nil {
			go sendOTP(context.WithoutCancel(ctx), mailer, email, code, p.TTLSeconds/60)
		} else if devMode {
			// No mailer in dev — surface the code in the server log so the
			// developer can copy it. NEVER do this in prod (devMode guard).
			log.InfoContext(ctx, "otp.dev_code", "email", email, "code", code,
				"expires_in_seconds", p.TTLSeconds)
		} else {
			// No mailer in prod = OTP login is completely broken; alert.
			alert.Fire(ctx, slog.LevelWarn, "otp.no_mailer_configured", nil, "email", email)
		}

		LogAuthEvent(ctx, AuthOTPRequest, "email_otp", email, nil, r.RemoteAddr, r.UserAgent(), "")
		writeJSON(w, http.StatusOK, map[string]any{
			"sent":               true,
			"expires_in_seconds": p.TTLSeconds,
			"resend_in_seconds":  p.ResendCooldown,
		})
	}
}

// VerifyOTPHandler validates the code and starts a session on success.
//
//	POST /auth/verify-otp
//	{ "email": "user@example.com", "code": "123456" }
//
// On success: returns the access + refresh token pair (and user_id/session_id).
// On failure: 401 otp_invalid with attempts_remaining when applicable.
func VerifyOTPHandler(pool *pgxpool.Pool, p OTPParams) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeErr(w, http.StatusMethodNotAllowed, "method_not_allowed", "POST required")
			return
		}
		var body struct {
			Email string `json:"email"`
			Code  string `json:"code"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeErr(w, http.StatusBadRequest, "bad_request", "invalid body")
			return
		}
		email, err := normalizeEmail(body.Email)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "bad_email", "enter a valid email address")
			return
		}
		code := strings.TrimSpace(body.Code)
		if code == "" {
			writeErr(w, http.StatusBadRequest, "bad_request", "code required")
			return
		}

		ctx := r.Context()
		log := appctx.Logger(ctx)

		// Most recent active (un-consumed, non-expired) row for this
		// email. ORDER BY created_at handles the rare case where a stale
		// row exists alongside a just-inserted one.
		var id uuid.UUID
		var storedHash string
		var attempts, maxAttempts int
		var expiresAt time.Time
		err = pool.QueryRow(ctx, `
			SELECT id, code_hash, attempts, max_attempts, expires_at
			FROM email_otps
			WHERE email = $1 AND consumed_at IS NULL AND expires_at > now()
			ORDER BY created_at DESC LIMIT 1
		`, email).Scan(&id, &storedHash, &attempts, &maxAttempts, &expiresAt)
		if errors.Is(err, pgx.ErrNoRows) {
			log.InfoContext(ctx, "otp.verify_no_active_code", "email", email)
			LogAuthEvent(ctx, AuthLoginFailure, "email_otp", email, nil, r.RemoteAddr, r.UserAgent(), "no_active_code")
			writeJSONErr(w, http.StatusUnauthorized, map[string]any{
				"code":    "otp_invalid",
				"message": "That code isn't valid or has expired — request a new one.",
			})
			return
		}
		if err != nil {
			log.ErrorContext(ctx, "otp.verify.lookup_failed", "err", err.Error(), "email", email)
			writeErr(w, http.StatusInternalServerError, "internal_error", "otp lookup failed")
			return
		}

		// Spend an attempt BEFORE looking at the code, in one statement. Counting
		// afterwards from the value read above let guesses sent at the same moment
		// all read the same count and share one attempt between them.
		err = pool.QueryRow(ctx, `
			UPDATE email_otps SET attempts = attempts + 1
			WHERE id = $1 AND consumed_at IS NULL AND attempts < max_attempts
			RETURNING attempts
		`, id).Scan(&attempts)
		if errors.Is(err, pgx.ErrNoRows) {
			log.InfoContext(ctx, "otp.verify_no_active_code", "email", email)
			LogAuthEvent(ctx, AuthLoginFailure, "email_otp", email, nil, r.RemoteAddr, r.UserAgent(), "no_active_code")
			writeJSONErr(w, http.StatusUnauthorized, map[string]any{
				"code":    "otp_invalid",
				"message": "That code isn't valid or has expired — request a new one.",
			})
			return
		}
		if err != nil {
			log.ErrorContext(ctx, "otp.verify.count_failed", "err", err.Error(), "otp_id", id)
			writeErr(w, http.StatusInternalServerError, "internal_error", "otp verify failed")
			return
		}

		match := subtle.ConstantTimeCompare([]byte(hashOTP(code)), []byte(storedHash)) == 1
		if !match {
			remaining := max(maxAttempts-attempts, 0)
			if remaining == 0 {
				// Consumed on the last wrong guess, so the right code can't follow.
				if _, err := pool.Exec(ctx,
					`UPDATE email_otps SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL`, id); err != nil {
					// attempts has reached max_attempts, so the row is spent anyway.
					log.WarnContext(ctx, "otp.verify.lockout_failed", "err", err.Error(), "otp_id", id)
				}
			}
			log.InfoContext(ctx, "otp.verify_bad_code", "email", email, "attempts", attempts, "remaining", remaining)
			LogAuthEvent(ctx, AuthLoginFailure, "email_otp", email, nil, r.RemoteAddr, r.UserAgent(), "bad_code")
			writeJSONErr(w, http.StatusUnauthorized, map[string]any{
				"code":               "otp_invalid",
				"message":            "That code isn't right.",
				"attempts_remaining": remaining,
			})
			return
		}

		// Mark consumed before creating the session — single-use guarantee. Two
		// requests carrying the right code race here; only one may win.
		cmd, err := pool.Exec(ctx,
			`UPDATE email_otps SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL`, id)
		if err != nil {
			log.ErrorContext(ctx, "otp.verify.consume_failed", "err", err.Error(), "otp_id", id)
			writeErr(w, http.StatusInternalServerError, "internal_error", "otp consume failed")
			return
		}
		if cmd.RowsAffected() == 0 {
			LogAuthEvent(ctx, AuthLoginFailure, "email_otp", email, nil, r.RemoteAddr, r.UserAgent(), "code_already_used")
			writeJSONErr(w, http.StatusUnauthorized, map[string]any{
				"code":    "otp_invalid",
				"message": "That code was already used — request a new one.",
			})
			return
		}

		userID, err := LookupOrCreateUser(ctx, pool, "", email, "", "")
		if err != nil {
			log.ErrorContext(ctx, "otp.verify.user_upsert_failed", "err", err.Error(), "email", email)
			writeErr(w, http.StatusInternalServerError, "internal_error", "user upsert failed")
			return
		}
		_, _ = AcceptPendingInvites(ctx, pool, userID, email)
		SyncPlatformAdmin(ctx, pool, userID, email)

		log.InfoContext(ctx, "otp.verify_ok", "email", email, "user_id", userID)
		LogAuthEvent(ctx, AuthLoginSuccess, "email_otp", email, &userID, r.RemoteAddr, r.UserAgent(), "")
		if err := IssueTokensForUser(ctx, pool, w, userID, r.RemoteAddr, r.UserAgent()); err != nil {
			log.ErrorContext(ctx, "otp.verify.token_mint_failed", "err", err.Error(), "user_id", userID)
			writeErr(w, http.StatusInternalServerError, "internal_error", "token mint failed")
			return
		}
	}
}

func generateOTPCode(length int) (string, error) {
	if length < 4 {
		length = 4
	}
	if length > 8 {
		length = 8
	}
	// 10^length upper bound, then zero-pad to `length` digits.
	max := big.NewInt(1)
	for i := 0; i < length; i++ {
		max.Mul(max, big.NewInt(10))
	}
	n, err := rand.Int(rand.Reader, max)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%0*d", length, n.Int64()), nil
}

func hashOTP(code string) string {
	sum := sha256.Sum256([]byte(code))
	return hex.EncodeToString(sum[:])
}

func normalizeEmail(s string) (string, error) {
	s = strings.TrimSpace(strings.ToLower(s))
	if s == "" {
		return "", errors.New("empty email")
	}
	if _, err := netmail.ParseAddress(s); err != nil {
		return "", err
	}
	return s, nil
}

func stripPort(s string) string {
	if s == "" {
		return ""
	}
	// net.SplitHostPort fails for bare IPs / hostnames, so try first and
	// fall through on error.
	if i := strings.LastIndex(s, ":"); i > 0 && strings.Count(s, ":") == 1 {
		return s[:i]
	}
	// IPv6 in [::1]:port form
	if strings.HasPrefix(s, "[") {
		if end := strings.Index(s, "]"); end > 0 {
			return s[1:end]
		}
	}
	return s
}

// sendOTP delivers the code on a background goroutine so the HTTP response is
// not blocked on the SMTP roundtrip. ctx is detached from the request (see the
// caller) but still carries the request logger for correlation. A failed send
// means the user is locked out of login while the API already answered
// {sent:true}, so failures are alerted, not just logged.
func sendOTP(ctx context.Context, mailer *mail.Mailer, to, code string, ttlMinutes int) {
	defer func() {
		if r := recover(); r != nil {
			alert.Fire(ctx, slog.LevelError, "otp.send_panic", fmt.Errorf("%v", r), "to", to)
		}
	}()
	msg := mail.BuildOTPMessage(mail.OTPEmail{
		To:         to,
		Code:       code,
		TTLMinutes: ttlMinutes,
	})
	if err := mailer.Send(msg); err != nil {
		alert.Fire(ctx, slog.LevelError, "otp.send_failed", err, "to", to)
		return
	}
	appctx.Logger(ctx).InfoContext(ctx, "otp.sent", "to", to)
}

// writeJSONErr writes a structured JSON error with optional extra fields
// (retry_after_seconds, attempts_remaining, …). The base writeErr only
// supports {code, message}.
func writeJSONErr(w http.ResponseWriter, status int, body map[string]any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

// writeRetryErr writes a 429 carrying the retry hint in BOTH the standard
// Retry-After header and a retry_after_seconds JSON field, so clients can read
// whichever they prefer. retry is in seconds and is clamped to at least 1.
func writeRetryErr(w http.ResponseWriter, retry int, code, msg string) {
	if retry < 1 {
		retry = 1
	}
	w.Header().Set("Retry-After", strconv.Itoa(retry))
	writeJSONErr(w, http.StatusTooManyRequests, map[string]any{
		"code":                code,
		"message":             msg,
		"retry_after_seconds": retry,
	})
}
