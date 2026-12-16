import { describe, expect, it, vi } from 'vitest';
import {
  createLeadership,
  type LeadershipStatus,
  type LifecycleSource,
  type LockRequester,
} from './workforceLeadership';

/** One lock shared by every "tab": FIFO, honours abort signals while pending. */
function fakeLocks() {
  interface Entry {
    readonly callback: (lock: unknown) => Promise<void>;
    readonly resolve: (value: unknown) => void;
    readonly reject: (error: unknown) => void;
  }
  const queue: Entry[] = [];
  let held = false;
  let requests = 0;
  const grantNext = () => {
    if (held) return;
    const next = queue.shift();
    if (!next) return;
    held = true;
    void Promise.resolve()
      .then(() => next.callback({}))
      .then(next.resolve, next.reject)
      .finally(() => {
        held = false;
        grantNext();
      });
  };
  const locks: LockRequester = {
    request(_name, { signal }, callback) {
      requests += 1;
      return new Promise((resolve, reject) => {
        const abort = () => new DOMException('Aborted', 'AbortError');
        if (signal.aborted) {
          reject(abort());
          return;
        }
        const entry: Entry = { callback, resolve, reject };
        signal.addEventListener('abort', () => {
          const index = queue.indexOf(entry);
          if (index >= 0) {
            queue.splice(index, 1);
            reject(abort());
          }
        });
        queue.push(entry);
        grantNext();
      });
    },
  };
  return {
    locks,
    isHeld: () => held,
    pending: () => queue.length,
    requests: () => requests,
  };
}

/** A minimal event source for pagehide/pageshow/freeze/resume. */
function fakePage(): LifecycleSource & { fire(type: string): void } {
  const listeners = new Map<string, Set<() => void>>();
  return {
    addEventListener(type, listener) {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    fire(type) {
      for (const listener of [...(listeners.get(type) ?? [])]) listener();
    },
  };
}

/** One tab: its own page, eligibility and services, sharing the lock. */
function tab(shared: ReturnType<typeof fakeLocks>, options: { locks?: boolean } = {}) {
  const page = fakePage();
  let reason: string | null = null;
  const eligibility = new Set<() => void>();
  let running = 0;
  let started = 0;
  const run = vi.fn(() => {
    running += 1;
    started += 1;
    return () => {
      running -= 1;
    };
  });
  const leadership = createLeadership({
    locks: options.locks === false ? null : shared.locks,
    lockName: 'leader',
    ineligibleReason: () => reason,
    onEligibilityChange: (listener) => {
      eligibility.add(listener);
      return () => {
        eligibility.delete(listener);
      };
    },
    lifecycle: [page],
    run,
    now: () => 0,
  });
  return {
    page,
    leadership,
    run,
    running: () => running,
    started: () => started,
    role: () => leadership.status().role,
    setReason(next: string | null) {
      reason = next;
      for (const listener of [...eligibility]) listener();
    },
  };
}

/** Lets queued promise callbacks (lock grants and releases) run. */
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('workforce leadership', () => {
  it('elects exactly one leader; the others wait', async () => {
    const shared = fakeLocks();
    const a = tab(shared);
    const b = tab(shared);
    a.leadership.start();
    b.leadership.start();
    await settle();
    expect(a.role()).toBe('leader');
    expect(b.role()).toBe('waiting');
    expect(a.running() + b.running()).toBe(1);
  });

  it('hands over when the leader’s tab closes', async () => {
    const shared = fakeLocks();
    const a = tab(shared);
    const b = tab(shared);
    const stopA = a.leadership.start();
    b.leadership.start();
    await settle();
    stopA();
    await settle();
    expect(a.running()).toBe(0);
    expect(a.role()).toBe('stopped');
    expect(b.role()).toBe('leader');
    expect(b.running()).toBe(1);
  });

  it('gives leadership up when the page is hidden in the cache or frozen, and asks again on return', async () => {
    const shared = fakeLocks();
    const a = tab(shared);
    const b = tab(shared);
    a.leadership.start();
    b.leadership.start();
    await settle();
    a.page.fire('pagehide');
    await settle();
    expect(a.role()).toBe('paused');
    expect(a.running()).toBe(0);
    expect(b.role()).toBe('leader');
    a.page.fire('pageshow');
    await settle();
    expect(a.role()).toBe('waiting');
    b.page.fire('freeze');
    await settle();
    expect(a.role()).toBe('leader');
    expect(b.role()).toBe('paused');
    expect(a.running() + b.running()).toBe(1);
  });

  it('withdraws a pending request when frozen, so a frozen page is never granted the lock', async () => {
    const shared = fakeLocks();
    const a = tab(shared);
    const b = tab(shared);
    const stopA = a.leadership.start();
    b.leadership.start();
    await settle();
    expect(shared.pending()).toBe(1);
    b.page.fire('freeze');
    await settle();
    expect(shared.pending()).toBe(0);
    stopA();
    await settle();
    expect(b.started()).toBe(0);
    expect(shared.isHeld()).toBe(false);
    b.page.fire('resume');
    await settle();
    expect(b.role()).toBe('leader');
  });

  it('steps down while it cannot save, and asks again once it can', async () => {
    const shared = fakeLocks();
    const a = tab(shared);
    const b = tab(shared);
    a.leadership.start();
    const stopB = b.leadership.start();
    await settle();
    a.setReason('This tab cannot save its changes.');
    await settle();
    expect(a.role()).toBe('standby');
    expect(a.leadership.status().reason).toBe('This tab cannot save its changes.');
    expect(a.running()).toBe(0);
    expect(b.role()).toBe('leader');
    a.setReason(null);
    await settle();
    expect(a.role()).toBe('waiting');
    stopB();
    await settle();
    expect(a.role()).toBe('leader');
  });

  it('a lone tab that cannot save does not lead, then leads when it can', async () => {
    const shared = fakeLocks();
    const a = tab(shared);
    a.setReason('This tab cannot save its changes.');
    a.leadership.start();
    await settle();
    expect(a.role()).toBe('standby');
    expect(a.started()).toBe(0);
    expect(shared.requests()).toBe(0);
    a.setReason(null);
    await settle();
    expect(a.role()).toBe('leader');
  });

  it('stopping while waiting never starts the services', async () => {
    const shared = fakeLocks();
    const a = tab(shared);
    const b = tab(shared);
    const stopA = a.leadership.start();
    const stopB = b.leadership.start();
    await settle();
    stopB();
    stopA();
    await settle();
    expect(b.started()).toBe(0);
    expect(shared.isHeld()).toBe(false);
    expect(shared.pending()).toBe(0);
  });

  it('start, stop, start (React StrictMode) leaves exactly one term running', async () => {
    const shared = fakeLocks();
    const a = tab(shared);
    const stop = a.leadership.start();
    stop();
    a.leadership.start();
    await settle();
    expect(a.role()).toBe('leader');
    expect(a.started()).toBe(1);
    expect(a.running()).toBe(1);
  });

  it('a second start while running is ignored', async () => {
    const shared = fakeLocks();
    const a = tab(shared);
    a.leadership.start();
    a.leadership.start();
    await settle();
    expect(shared.requests()).toBe(1);
    expect(a.running()).toBe(1);
  });

  it('services that fail to start leave the tab in standby instead of retrying in a loop', async () => {
    const shared = fakeLocks();
    const onError = vi.fn();
    const page = fakePage();
    const leadership = createLeadership({
      locks: shared.locks,
      lockName: 'leader',
      ineligibleReason: () => null,
      onEligibilityChange: () => () => undefined,
      lifecycle: [page],
      run: () => {
        throw new Error('boom');
      },
      now: () => 0,
      onError,
    });
    leadership.start();
    await settle();
    await settle();
    expect(leadership.status().role).toBe('standby');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(shared.requests()).toBe(1);
    expect(shared.isHeld()).toBe(false);
  });

  it('without Web Locks a single tab leads at once and stops cleanly', async () => {
    const shared = fakeLocks();
    const a = tab(shared, { locks: false });
    const stop = a.leadership.start();
    await settle();
    expect(a.role()).toBe('leader');
    expect(a.running()).toBe(1);
    stop();
    expect(a.running()).toBe(0);
  });

  it('reports every role change with the number of terms', async () => {
    const shared = fakeLocks();
    const a = tab(shared);
    const seen: LeadershipStatus[] = [];
    a.leadership.subscribe((status) => seen.push(status));
    a.leadership.start();
    await settle();
    a.page.fire('pagehide');
    a.page.fire('pageshow');
    await settle();
    expect(seen.map((s) => s.role)).toEqual(['waiting', 'leader', 'paused', 'waiting', 'leader']);
    expect(a.leadership.status().terms).toBe(2);
  });
});
