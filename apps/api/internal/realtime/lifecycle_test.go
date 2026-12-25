package realtime

import (
	"context"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
)

// hubServer serves real sockets straight off a hub, returning a counter-free way
// to know when each handler has come back: every return is sent on `returned`.
func hubServer(t *testing.T, h *Hub, tenant uuid.UUID, life time.Duration) (url string, returned chan struct{}) {
	t.Helper()
	returned = make(chan struct{}, 256)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		c := h.newClient(r.Context(), ws, tenant, []Topic{TopicKitchen}, life)
		<-c.done
		returned <- struct{}{}
	}))
	t.Cleanup(srv.Close)
	return "ws" + strings.TrimPrefix(srv.URL, "http"), returned
}

func subscribers(h *Hub) int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	n := 0
	for _, topics := range h.subs {
		for _, set := range topics {
			n += len(set)
		}
	}
	return n
}

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// Without the request timeout nothing but the client itself can end the
// handler. If it stops noticing a disconnect, every closed tab leaks a
// connection and two goroutines for good.
func TestLifecycle_HandlerReturnsWhenPeerLeaves(t *testing.T) {
	h := newTestHub()
	url, returned := hubServer(t, h, uuid.New(), time.Hour)
	before := runtime.NumGoroutine()

	const n = 20
	for i := range n {
		conn, _, err := websocket.Dial(context.Background(), url, nil)
		if err != nil {
			t.Fatal(err)
		}
		waitFor(t, "subscribe", func() bool { return subscribers(h) == 1 })
		if i%2 == 0 {
			_ = conn.Close(websocket.StatusNormalClosure, "") // tab closed
		} else {
			_ = conn.CloseNow() // wifi gone
		}
		select {
		case <-returned:
		case <-time.After(5 * time.Second):
			t.Fatalf("handler %d never returned after the peer left", i)
		}
		if got := subscribers(h); got != 0 {
			t.Fatalf("subscribers = %d after the peer left, want 0", got)
		}
	}
	waitFor(t, "goroutines to settle", func() bool { return runtime.NumGoroutine() <= before+4 })
}

func TestLifecycle_SocketEndsAtItsLifetime(t *testing.T) {
	h := newTestHub()
	url, returned := hubServer(t, h, uuid.New(), 50*time.Millisecond)
	conn, _, err := websocket.Dial(context.Background(), url, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.CloseNow() }()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, _, err = conn.Read(ctx)
	if got := websocket.CloseStatus(err); got != websocket.StatusServiceRestart {
		t.Fatalf("close status = %v (err %v), want ServiceRestart", got, err)
	}
	select {
	case <-returned:
	case <-time.After(5 * time.Second):
		t.Fatal("handler did not return at the end of the socket's life")
	}
}

// A client finishing while broadcasts are in flight used to panic the API: the
// lifecycle goroutine closed `send` before unsubscribing. Run with -race.
func TestLifecycle_BroadcastDuringDisconnectDoesNotPanic(t *testing.T) {
	h := newTestHub()
	tenant := uuid.New()
	url, _ := hubServer(t, h, tenant, time.Hour)

	stop := make(chan struct{})
	var wg sync.WaitGroup
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-stop:
					return
				default:
					h.Broadcast(tenant, Event{Topic: TopicKitchen, Action: "x"})
				}
			}
		}()
	}
	for range 100 {
		conn, _, err := websocket.Dial(context.Background(), url, nil)
		if err != nil {
			t.Fatal(err)
		}
		_ = conn.CloseNow()
	}
	close(stop)
	wg.Wait()
	waitFor(t, "every client to unsubscribe", func() bool { return subscribers(h) == 0 })
}

func TestDisconnect_ConcurrentCallsCloseOnce(t *testing.T) {
	h := newTestHub()
	for range 200 {
		c := &client{closeCh: make(chan struct{})}
		var wg sync.WaitGroup
		for range 8 {
			wg.Add(1)
			go func() { defer wg.Done(); h.disconnect(c) }()
		}
		wg.Wait()
	}
}
