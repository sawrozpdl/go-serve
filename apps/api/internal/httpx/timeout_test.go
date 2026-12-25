package httpx

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// /ws must never inherit the request timeout: it used to, and every live screen
// lost its socket once a minute.
func TestTimeoutExcept(t *testing.T) {
	var hasDeadline bool
	h := timeoutExcept(time.Minute, "/ws")(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		_, hasDeadline = r.Context().Deadline()
	}))
	for path, want := range map[string]bool{"/ws": false, "/v1/orders": true, "/ws/other": true, "/": true} {
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, path, nil))
		if hasDeadline != want {
			t.Errorf("%s: deadline = %v, want %v", path, hasDeadline, want)
		}
	}
}
