// WebSocket client.
//
// Connects to /ws?tenant=<slug>&ticket=<t>. The browser WebSocket API can't
// send an Authorization header, so we first fetch a short-lived single-use
// ticket over the authenticated REST API (POST /v1/ws-ticket) and pass it in
// the URL. On reconnect, uses exponential backoff. On message, invalidates the
// appropriate TanStack Query keys so consumers refetch.
//
// HTTP fallback: when the WS fails to open POLL_AFTER_FAILURES times in a
// row (network block, edge proxy that won't upgrade, etc.) we start
// polling the same query keys at POLL_INTERVAL_MS so the UI keeps moving.
// Reconnect attempts continue in the background; the moment the WS opens
// again the polling stops.
//
// Events do NOT carry full state — they are cache-bust hints. The query
// re-fetch is the source of truth.

import { useEffect, useRef } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  mapEventToInvalidations,
  pollInvalidations,
  reconnectInvalidations,
  type InvalidationKey,
  type WSEvent,
} from '@cafe-mgmt/api-types';

// After this many connect attempts that never reached `onopen`, switch to
// HTTP polling. Keep low enough that a user on a flaky network sees data
// flow within ~10–15 s, high enough that a single dropped packet doesn't
// trigger the slower path.
const POLL_AFTER_FAILURES = 3;

// Polling cadence when the WS is unreachable. Matches the "good enough for
// a busy floor" feel without hammering the API.
const POLL_INTERVAL_MS = 5000;

import { API_BASE, getWSTicket, wasRecentlyMutatedLocally } from './api';
import { setConnectivityMode, isOffline } from './connectivity';
import { useTenant } from './tenant';

// WS_BASE is the explicit origin for the WebSocket. It exists because REST
// and WS can need different origins in prod: REST often goes through a
// CDN/edge rewrite (e.g. Vercel rewrites /api/* to the API), but WebSocket
// upgrades are not proxied by most edge platforms — they 502 or just fail.
// Set VITE_WS_BASE_URL to the direct API origin (e.g. wss://api.cafe.com)
// when REST is proxied. Falls back to API_BASE, then to the page origin.
const WS_BASE = (import.meta.env.VITE_WS_BASE_URL ?? '').replace(/\/+$/, '');

/**
 * Mount this once at the app root (after auth + tenant are resolved).
 * It owns a single WS connection that lives as long as the tenant slug
 * is set. Every received event is mapped to a TanStack Query
 * invalidation so the affected views re-fetch fresh data.
 */
export function useRealtime() {
  const qc = useQueryClient();
  const { slug } = useTenant();
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimer = useRef<number | null>(null);
  const pollTimer = useRef<number | null>(null);
  const closedByUs = useRef(false);
  const attempts = useRef(0);
  // Consecutive connections that closed without ever opening. Resets on a
  // successful open; used to decide when to spin up HTTP polling.
  const failedOpens = useRef(0);
  // Per-connection flag: did this socket reach onopen? Distinguishes
  // "couldn't connect" from "connected then dropped" in onclose.
  const openedOnce = useRef(false);
  // Has ANY socket opened for this workspace? The next open is then a
  // reconnect, and whatever was announced in between has to be fetched.
  const everOpened = useRef(false);

  useEffect(() => {
    if (!slug) return;
    closedByUs.current = false;
    failedOpens.current = 0;
    everOpened.current = false;

    const apiBaseIsAbsolute = /^https?:\/\//i.test(API_BASE);
    const rawOrigin = WS_BASE || (apiBaseIsAbsolute ? API_BASE : location.origin);
    const wsOrigin = rawOrigin.replace(/^http/i, 'ws');

    const stopPolling = () => {
      if (pollTimer.current !== null) {
        clearInterval(pollTimer.current);
        pollTimer.current = null;
      }
    };
    const startPolling = () => {
      if (pollTimer.current !== null) return;
      // Degraded-but-alive. Don't overwrite 'offline' — api.ts owns that
      // signal and upgrades us back the moment a request succeeds.
      if (!isOffline()) setConnectivityMode('polling');
      // Fire one immediate refresh so users don't wait the full interval
      // for the first sync after we fall back.
      pollAll(qc, slug);
      pollTimer.current = window.setInterval(() => pollAll(qc, slug), POLL_INTERVAL_MS);
    };

    // scheduleReconnect mirrors the onclose backoff so a failed ticket fetch
    // (usually a transient auth/network blip) retries on the same schedule and
    // falls back to HTTP polling after POLL_AFTER_FAILURES.
    const scheduleReconnect = () => {
      const delay = Math.min(30_000, 1000 * Math.pow(2, attempts.current));
      attempts.current += 1;
      reconnectTimer.current = window.setTimeout(connect, delay);
    };

    const connect = async () => {
      openedOnce.current = false;

      let ticket: string;
      try {
        ticket = (await getWSTicket(slug)).ticket;
      } catch {
        if (closedByUs.current) return;
        failedOpens.current += 1;
        if (failedOpens.current >= POLL_AFTER_FAILURES) startPolling();
        scheduleReconnect();
        return;
      }
      if (closedByUs.current) return;

      const url = `${wsOrigin}/ws?tenant=${encodeURIComponent(slug)}&ticket=${encodeURIComponent(ticket)}`;
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        attempts.current = 0;
        failedOpens.current = 0;
        openedOnce.current = true;
        stopPolling();
        setConnectivityMode('ws');
        if (everOpened.current) refreshAfterGap(qc, slug);
        everOpened.current = true;
      };
      ws.onmessage = (msg) => {
        try {
          const ev = JSON.parse(msg.data as string) as WSEvent;
          dispatch(qc, slug, ev);
        } catch {
          /* ignore malformed */
        }
      };
      ws.onclose = () => {
        wsRef.current = null;
        if (closedByUs.current) return;
        // Socket gone — drop the indicator out of 'ws' immediately; the next
        // poll/request decides between 'polling' and 'offline'.
        if (!isOffline()) setConnectivityMode('polling');
        if (!openedOnce.current) {
          failedOpens.current += 1;
          if (failedOpens.current >= POLL_AFTER_FAILURES) startPolling();
        }
        const delay = Math.min(30_000, 1000 * Math.pow(2, attempts.current));
        attempts.current += 1;
        reconnectTimer.current = window.setTimeout(connect, delay);
      };
      ws.onerror = () => {
        // The close handler will fire next; nothing else to do here.
      };
    };

    connect();

    return () => {
      closedByUs.current = true;
      if (reconnectTimer.current) {
        clearTimeout(reconnectTimer.current);
        reconnectTimer.current = null;
      }
      stopPolling();
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [slug, qc]);
}

// invalidateQueries does a prefix match and (by default) only refetches
// queries that are currently mounted, so these are cheap when the user isn't
// looking at a given view — at most one round-trip per active query.
function invalidate(qc: QueryClient, keys: InvalidationKey[]) {
  for (const queryKey of keys) qc.invalidateQueries({ queryKey: [...queryKey] });
}

/** Stay close to live while the socket is unreachable. */
function pollAll(qc: QueryClient, slug: string) {
  invalidate(qc, pollInvalidations(slug));
}

/** Catch up after the socket was down: events are never replayed. */
function refreshAfterGap(qc: QueryClient, slug: string) {
  invalidate(qc, reconnectInvalidations(slug));
}

/** The order queries this browser keeps canonical itself while editing a tab. */
const SELF_MAINTAINED = new Set(['order', 'order-quote', 'order-adjustments']);

/** Which queries an event makes stale, for THIS browser.
 *
 *  If it just changed the order itself, the change is already applied
 *  optimistically and reconciled — refetching would only churn the open tab pad
 *  and shift cards under the user's finger. Other devices, which never marked
 *  the order, still refetch. Payments and discounts aren't applied
 *  optimistically, so for those only the tab itself is skipped. */
export function keysForEvent(ev: WSEvent, slug: string, ownEcho: boolean): InvalidationKey[] {
  const keys = mapEventToInvalidations(ev, slug);
  if (!ownEcho || ev.topic !== 'orders') return keys;
  const lineChange = ev.action.startsWith('order.item');
  return keys.filter((k) => (lineChange ? !SELF_MAINTAINED.has(String(k[0])) : k[0] !== 'order'));
}

function dispatch(qc: QueryClient, slug: string, ev: WSEvent) {
  const orderID = ev.ref?.order_id;
  invalidate(qc, keysForEvent(ev, slug, !!orderID && wasRecentlyMutatedLocally(orderID)));
}
