package auth

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
)

// verifyMany sends n verify requests at once. evaluated counts the answers that
// say whether the code was right, i.e. the guesses an attacker learned from.
func verifyMany(t *testing.T, h http.HandlerFunc, email, code string, n int) (ok, evaluated int) {
	t.Helper()
	var wg sync.WaitGroup
	var mu sync.Mutex
	start := make(chan struct{})
	for range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			w := httptest.NewRecorder()
			h(w, httptest.NewRequest(http.MethodPost, "/auth/verify-otp", jsonBody(map[string]any{"email": email, "code": code})))
			mu.Lock()
			defer mu.Unlock()
			if w.Code == http.StatusOK {
				ok++
			}
			if w.Code == http.StatusOK || strings.Contains(w.Body.String(), "attempts_remaining") {
				evaluated++
			}
		}()
	}
	close(start)
	wg.Wait()
	return ok, evaluated
}

// Guesses fired in parallel must each cost an attempt. They used to share one.
func TestVerifyOTP_ParallelGuessesAllCount(t *testing.T) {
	pool := freshPool(t)
	email := "otp-race-" + uuid.NewString()[:8] + "@otp.test"
	seedOTP(t, pool, email, "246810", time.Minute, 5)
	h := VerifyOTPHandler(pool, otpParams())
	if _, evaluated := verifyMany(t, h, email, "000000", 20); evaluated != 5 {
		t.Errorf("%d of 20 parallel guesses were evaluated, want the limit of 5", evaluated)
	}
	var attempts int
	var consumed bool
	if err := pool.QueryRow(context.Background(),
		`SELECT attempts, consumed_at IS NOT NULL FROM email_otps WHERE email = $1`, email).Scan(&attempts, &consumed); err != nil {
		t.Fatal(err)
	}
	if attempts != 5 || !consumed {
		t.Errorf("after 20 parallel guesses: attempts = %d, consumed = %v; want 5, true", attempts, consumed)
	}
	if ok, _ := verifyMany(t, h, email, "246810", 1); ok != 0 {
		t.Error("the right code still worked after the lockout")
	}
}

func TestVerifyOTP_RightCodeSignsInOnce(t *testing.T) {
	pool := freshPool(t)
	email := "otp-once-" + uuid.NewString()[:8] + "@otp.test"
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), `DELETE FROM users WHERE email = $1`, email) })
	seedOTP(t, pool, email, "135790", time.Minute, 20)
	if ok, _ := verifyMany(t, VerifyOTPHandler(pool, otpParams()), email, "135790", 8); ok != 1 {
		t.Errorf("one code opened %d sessions, want 1", ok)
	}
}
