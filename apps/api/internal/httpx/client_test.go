package httpx

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRealIP(t *testing.T) {
	cases := []struct{ name, trusted, cf, xff, want string }{
		{"default still honours X-Forwarded-For", "", "", "9.9.9.9", "9.9.9.9"},
		{"trusted header wins over a forged one", "CF-Connecting-IP", "1.2.3.4", "9.9.9.9", "1.2.3.4"},
		{"a forged X-Forwarded-For alone is ignored", "CF-Connecting-IP", "", "9.9.9.9", "192.0.2.1:1234"},
		{"garbage in the trusted header is ignored", "CF-Connecting-IP", "nope", "", "192.0.2.1:1234"},
		{"ipv6", "CF-Connecting-IP", "2001:db8::1", "", "2001:db8::1"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var got string
			h := realIP(tc.trusted)(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { got = r.RemoteAddr }))
			r := httptest.NewRequest(http.MethodGet, "/", nil)
			if tc.cf != "" {
				r.Header.Set("CF-Connecting-IP", tc.cf)
			}
			if tc.xff != "" {
				r.Header.Set("X-Forwarded-For", tc.xff)
			}
			h.ServeHTTP(httptest.NewRecorder(), r)
			if got != tc.want {
				t.Errorf("RemoteAddr = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestMaxBody(t *testing.T) {
	read := func(n int) error {
		var err error
		h := maxBody(anonymousBodyLimit)(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
			_, err = io.ReadAll(r.Body)
		}))
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, "/", strings.NewReader(strings.Repeat("a", n))))
		return err
	}
	if err := read(anonymousBodyLimit); err != nil {
		t.Errorf("a body at the limit was refused: %v", err)
	}
	if err := read(anonymousBodyLimit + 1); err == nil {
		t.Error("a body over the limit was read in full")
	}
}
