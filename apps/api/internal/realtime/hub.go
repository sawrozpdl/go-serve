// Package realtime is the WebSocket hub.
//
// One WS endpoint at /ws. Each connected client lives in zero or more
// per-tenant topics (e.g., "kitchen", "tables"). Handlers (orders.go etc.)
// publish events into a topic; the hub fans them out to all subscribers
// of that tenant + topic.
//
// Events do NOT carry full state — they're cache-bust hints. Clients
// re-fetch the affected resource via REST. This costs an extra round-trip
// but eliminates an entire class of stale-state-from-WS bugs.
package realtime

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	"github.com/pewssh/cafe-mgmt/api/internal/alert"
	"github.com/pewssh/cafe-mgmt/api/internal/appctx"
)

// Topic is one of a small enumerated set, per the design.
type Topic string

const (
	TopicKitchen Topic = "kitchen"
	TopicTables  Topic = "tables"
	TopicOrders  Topic = "orders"
	TopicFinance Topic = "finance"
)

// Event is the wire format. Action is descriptive ("order.item.sent",
// "order.opened", etc.). Ref carries optional IDs for cache-key building.
type Event struct {
	Topic  Topic          `json:"topic"`
	Action string         `json:"action"`
	Ref    map[string]any `json:"ref,omitempty"`
}

// client represents one WS connection.
type client struct {
	conn     *websocket.Conn
	tenantID uuid.UUID
	topics   map[Topic]struct{}
	// send is never closed. Broadcast sends to a snapshot of clients taken
	// outside the lock, so a client can finish between the snapshot and the
	// send; on a closed channel that send would panic. Unread events are simply
	// garbage collected along with the client.
	send chan Event
	// closeCh asks the lifecycle goroutine to stop. Closed at most once, via
	// closeOnce, because two broadcasts can find the same slow client.
	closeCh   chan struct{}
	closeOnce sync.Once
	// done is closed once the client has fully finished (unsubscribed, conn
	// closed). The HTTP handler waits on it.
	done chan struct{}
}

// Why a socket is ended by us rather than by the client going away.
const (
	// maxSocketLife caps one connection. Membership is verified when a ticket
	// is redeemed and never again on that socket, so the cap is what makes a
	// removed member stop receiving events. Clients reconnect by themselves.
	maxSocketLife = 15 * time.Minute
	// socketLifeJitter spreads the reconnects of clients that connected
	// together (a deploy drops everybody at the same moment).
	socketLifeJitter = 2 * time.Minute
)

// Hub fans events out across clients. Goroutine-safe.
type Hub struct {
	mu     sync.RWMutex
	logger *slog.Logger
	// tenantID → topic → set of clients
	subs map[uuid.UUID]map[Topic]map[*client]struct{}
}

func New(logger *slog.Logger) *Hub {
	return &Hub{
		logger: logger,
		subs:   make(map[uuid.UUID]map[Topic]map[*client]struct{}),
	}
}

func (h *Hub) subscribe(c *client, t Topic) {
	h.mu.Lock()
	defer h.mu.Unlock()
	bucket := h.subs[c.tenantID]
	if bucket == nil {
		bucket = make(map[Topic]map[*client]struct{})
		h.subs[c.tenantID] = bucket
	}
	set := bucket[t]
	if set == nil {
		set = make(map[*client]struct{})
		bucket[t] = set
	}
	set[c] = struct{}{}
	c.topics[t] = struct{}{}
}

func (h *Hub) unsubscribeAll(c *client) {
	h.mu.Lock()
	defer h.mu.Unlock()
	bucket := h.subs[c.tenantID]
	if bucket == nil {
		return
	}
	for t := range c.topics {
		if set, ok := bucket[t]; ok {
			delete(set, c)
			if len(set) == 0 {
				delete(bucket, t)
			}
		}
	}
	if len(bucket) == 0 {
		delete(h.subs, c.tenantID)
	}
}

// Broadcast sends an event to all clients subscribed to (tenantID, topic).
// Slow clients are dropped from the topic — backpressure isn't worth the
// complexity here; we'd rather drop than block all other subscribers.
func (h *Hub) Broadcast(tenantID uuid.UUID, ev Event) {
	h.mu.RLock()
	bucket := h.subs[tenantID]
	if bucket == nil {
		h.mu.RUnlock()
		return
	}
	clients := bucket[ev.Topic]
	if len(clients) == 0 {
		h.mu.RUnlock()
		return
	}
	// Snapshot to avoid holding the lock while sending.
	snap := make([]*client, 0, len(clients))
	for c := range clients {
		snap = append(snap, c)
	}
	h.mu.RUnlock()

	for _, c := range snap {
		select {
		case c.send <- ev:
		default:
			// Slow client; close it. The reader/writer goroutines will exit.
			alert.Fire(context.Background(), slog.LevelWarn, "ws.backpressure_drop", nil,
				"tenant", tenantID, "topic", ev.Topic)
			h.disconnect(c)
		}
	}
}

// BroadcastAfterCommit queues a Broadcast to fire only after the current
// request's transaction commits. This is the right default inside HTTP
// handlers — clients refetch on receive, so emitting before commit lets
// the refetch read pre-commit state and miss the new row.
//
// Outside an HTTP request (no post-commit registry on ctx), the broadcast
// fires immediately so non-request callers don't need a separate path.
func (h *Hub) BroadcastAfterCommit(ctx context.Context, tenantID uuid.UUID, ev Event) {
	appctx.AfterCommit(ctx, func() { h.Broadcast(tenantID, ev) })
}

// disconnect asks a client to stop. Safe to call any number of times, from any
// goroutine; it only signals, so a broadcast is never held up by a slow
// client's close handshake.
func (h *Hub) disconnect(c *client) {
	c.closeOnce.Do(func() { close(c.closeCh) })
}

// runClient owns one connection's read+write goroutines until close.
func (h *Hub) runClient(ctx context.Context, c *client, life time.Duration) {
	// Deferred calls run last-in first-out: stop receiving events, release the
	// connection (which also ends the reader goroutine), then report done.
	defer close(c.done)
	defer func() { _ = c.conn.CloseNow() }()
	defer h.unsubscribeAll(c)

	// Reader goroutine — we don't expect messages from the client right
	// now, but reading drains the connection so close frames arrive.
	readDone := make(chan struct{})
	go func() {
		defer close(readDone)
		for {
			if _, _, err := c.conn.Read(ctx); err != nil {
				return
			}
		}
	}()

	// Writer loop.
	pingTicker := time.NewTicker(25 * time.Second)
	defer pingTicker.Stop()
	lifeTimer := time.NewTimer(life)
	defer lifeTimer.Stop()

	writeCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	for {
		select {
		case <-c.closeCh:
			h.unsubscribeAll(c) // the close handshake can take seconds
			_ = c.conn.Close(websocket.StatusPolicyViolation, "slow consumer")
			return
		case <-lifeTimer.C:
			h.unsubscribeAll(c)
			_ = c.conn.Close(websocket.StatusServiceRestart, "reconnect")
			return
		case <-readDone:
			return
		case <-pingTicker.C:
			pingCtx, cancelPing := context.WithTimeout(writeCtx, 5*time.Second)
			err := c.conn.Ping(pingCtx)
			cancelPing()
			if err != nil {
				return
			}
		case ev := <-c.send:
			b, err := json.Marshal(ev)
			if err != nil {
				continue
			}
			wctx, wcancel := context.WithTimeout(writeCtx, 5*time.Second)
			err = c.conn.Write(wctx, websocket.MessageText, b)
			wcancel()
			if err != nil {
				if !errors.Is(err, context.Canceled) {
					h.logger.Debug("ws write failed", "err", err)
				}
				return
			}
		}
	}
}

// newClient constructs a client and starts its lifecycle goroutine. The
// caller should add it to topics before/after calling this — both are safe.
//
// The caller must wait on the returned client's done channel: once a connection
// is hijacked, net/http no longer cancels the request context when the peer
// goes away, so nothing else says the client has left.
func (h *Hub) newClient(ctx context.Context, conn *websocket.Conn, tenantID uuid.UUID, topics []Topic, life time.Duration) *client {
	c := &client{
		conn:     conn,
		tenantID: tenantID,
		topics:   make(map[Topic]struct{}, len(topics)),
		send:     make(chan Event, 32),
		closeCh:  make(chan struct{}),
		done:     make(chan struct{}),
	}
	for _, t := range topics {
		h.subscribe(c, t)
	}
	go h.runClient(ctx, c, life)
	return c
}
