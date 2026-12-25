import { beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyFailure, getQueuedOps, sendOrQueue, setOpStatus, useOfflineQueue } from './offline-queue';
import { markOffline, markSynced } from './connectivity';

const op = { tenantSlug: 'himal', orderId: 'o1', kind: 'send_kitchen' as const, payload: {}, label: 'Send' };
const fail = (status: number) => () => Promise.reject({ status, message: 'x' });
const kick = vi.fn();
const run = (send: () => Promise<string>, orderId = 'o1') =>
  sendOrQueue({ ...op, orderId }, send, () => 'queued', kick);

beforeEach(() => {
  useOfflineQueue.setState({ ops: [] });
  markSynced();
  kick.mockClear();
});

describe('sendOrQueue', () => {
  it('sends straight away when online and nothing is waiting', async () => {
    expect(await run(() => Promise.resolve('sent'))).toBe('sent');
    expect(getQueuedOps()).toHaveLength(0);
  });

  it('queues without trying while offline', async () => {
    markOffline();
    const send = vi.fn(() => Promise.resolve('sent'));
    expect(await run(send)).toBe('queued');
    expect(send).not.toHaveBeenCalled();
  });

  // Wifi up, internet down: nothing says "offline" until a request fails. That
  // first change used to be thrown away with an error.
  it('queues the change that discovers the connection is gone', async () => {
    expect(await run(fail(0))).toBe('queued');
    expect(getQueuedOps()).toHaveLength(1);
  });

  it('does not overtake earlier changes to the same tab', async () => {
    await run(fail(0));
    const send = vi.fn(() => Promise.resolve('sent'));
    expect(await run(send)).toBe('queued');
    expect(send).not.toHaveBeenCalled();
    expect(kick).toHaveBeenCalledOnce();
    // Another tab is independent.
    expect(await run(() => Promise.resolve('sent'), 'o2')).toBe('sent');
  });

  it('a change parked for review does not hold up new ones', async () => {
    await run(fail(0));
    setOpStatus(getQueuedOps()[0]!.id, 'needs_review');
    expect(await run(() => Promise.resolve('sent'))).toBe('sent');
  });

  it('passes a real refusal on instead of queueing it', async () => {
    await expect(run(fail(409))).rejects.toMatchObject({ status: 409 });
    expect(getQueuedOps()).toHaveLength(0);
  });
});

describe('classifyFailure', () => {
  it.each([0, 401, 408, 429, 500, 503])('%i keeps the change queued', (s) => {
    expect(classifyFailure(s)).toBe('retry');
  });
  it.each([400, 403, 404, 409, 422])('%i asks a person', (s) => {
    expect(classifyFailure(s)).toBe('review');
  });
});
