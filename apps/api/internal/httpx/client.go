package httpx

import (
	"net"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5/middleware"
)

// anonymousBodyLimit caps a request body on the surfaces anyone can reach
// without signing in. The largest legitimate one is a contact form or a Google
// ID token, a few KB.
const anonymousBodyLimit = 64 << 10

// maxBody makes reading past n bytes fail, so an oversized body is refused by
// the handler's own "invalid json" path instead of being buffered.
func maxBody(n int64) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			r.Body = http.MaxBytesReader(w, r.Body, n)
			next.ServeHTTP(w, r)
		})
	}
}

// realIP rewrites RemoteAddr to the caller's address, which every per-IP limit,
// audit row and login event is keyed on.
//
// With a trusted header configured, only that header counts: the proxy
// overwrites it on every request, so a caller can't forge it. Without one this
// is chi's RealIP, unchanged.
func realIP(trustedHeader string) func(http.Handler) http.Handler {
	if trustedHeader == "" {
		return middleware.RealIP
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if ip := net.ParseIP(strings.TrimSpace(r.Header.Get(trustedHeader))); ip != nil {
				r.RemoteAddr = ip.String()
			}
			next.ServeHTTP(w, r)
		})
	}
}
