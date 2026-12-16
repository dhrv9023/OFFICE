import { describe, expect, it, vi } from 'vitest';
import { createPausableLocks, type LockRequests, type PageLifecycle } from './pausableLocks';

/** One named lock manager shared by "tabs": FIFO per name, honours `ifAvailable` and signals. */
function fakeManager() {
  interface Entry {
    readonly name: string;
    readonly callback: (lock: unknown) => Promise<unknown>;
    readonly resolve: (value: unknown) => void;
    readonly reject: (error: unknown) => void;
  }
  const queue: Entry[] = [];
  const held = new Set<string>();
  const grant = (name: string) => {
    if (held.has(name)) return;
    const index = queue.findIndex((entry) => entry.name === name);
    if (index < 0) return;
    const [next] = queue.splice(index, 1);
    if (!next) return;
    held.add(name);
    void Promise.resolve()
      .then(() => next.callback({}))
      .then(next.resolve, next.reject)
      .finally(() => {
        held.delete(name);
        grant(name);
      });
  };
  const manager: LockRequests = {
    request(name, options, callback) {
      if (options.ifAvailable) {
        if (held.has(name) || queue.some((entry) => entry.name === name)) return callback(null);
        held.add(name);
        return Promise.resolve()
          .then(() => callback({}))
          .finally(() => {
            held.delete(name);
            grant(name);
          });
      }
      return new Promise((resolve, reject) => {
        const { signal } = options;
        const reason = (): Error =>
          signal?.reason instanceof DOMException
            ? signal.reason
            : new DOMException('Aborted', 'AbortError');
        if (signal?.aborted) {
          reject(reason());
          return;
        }
        const entry: Entry = {
          name,
          callback,
          resolve: resolve as Entry['resolve'],
          reject,
        };
        signal?.addEventListener('abort', () => {
          const index = queue.indexOf(entry);
          if (index >= 0) {
            queue.splice(index, 1);
            reject(reason());
          }
        });
        queue.push(entry);
        grant(name);
      });
    },
  };
  /** Holds `name` until the returned function is called (another tab working). */
  const hold = (name: string) => {
    let release: () => void = () => undefined;
    void manager.request(
      name,
      {},
      () =>
        new Promise<void>((done) => {
          release = done;
        }),
    );
    return () => {
      release();
    };
  };
  return { manager, hold, pending: (name: string) => queue.filter((e) => e.name === name).length };
}

function fakePage(): PageLifecycle & { fire(type: string): void } {
  const listeners = new Map<string, Set<() => void>>();
  return {
    addEventListener(type, listener) {
      listeners.set(type, (listeners.get(type) ?? new Set()).add(listener));
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    fire(type) {
      for (const listener of [...(listeners.get(type) ?? [])]) listener();
    },
  };
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('pausable locks', () => {
  it('runs a queued callback once the lock frees', async () => {
    const { manager, hold } = fakeManager();
    const locks = createPausableLocks(manager, [fakePage()]);
    const release = hold('emp');
    const fn = vi.fn(() => Promise.resolve());
    locks.whenFree('emp', fn);
    await settle();
    expect(fn).not.toHaveBeenCalled();
    release();
    await settle();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('withdraws a queued request while the page is cached or frozen, so it is never granted then', async () => {
    const { manager, hold, pending } = fakeManager();
    const page = fakePage();
    const locks = createPausableLocks(manager, [page]);
    const release = hold('emp');
    const fn = vi.fn(() => Promise.resolve());
    locks.whenFree('emp', fn);
    await settle();
    expect(pending('emp')).toBe(1);
    page.fire('pagehide');
    await settle();
    expect(pending('emp')).toBe(0);
    release();
    await settle();
    expect(fn).not.toHaveBeenCalled();
    // Another tab can take the lock in the meantime.
    const other = createPausableLocks(manager, [fakePage()]);
    expect((await other.tryExclusive('emp', () => Promise.resolve('ok'))).acquired).toBe(true);
  });

  it('queues the same request again when the page returns', async () => {
    const { manager, hold } = fakeManager();
    const page = fakePage();
    const locks = createPausableLocks(manager, [page]);
    const release = hold('emp');
    const fn = vi.fn(() => Promise.resolve());
    locks.whenFree('emp', fn);
    page.fire('freeze');
    page.fire('resume');
    await settle();
    expect(fn).not.toHaveBeenCalled();
    release();
    await settle();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('a withdrawn watcher is not queued again', async () => {
    const { manager, hold, pending } = fakeManager();
    const page = fakePage();
    const locks = createPausableLocks(manager, [page]);
    const release = hold('emp');
    const fn = vi.fn(() => Promise.resolve());
    const withdraw = locks.whenFree('emp', fn);
    page.fire('pagehide');
    withdraw();
    page.fire('pageshow');
    await settle();
    expect(pending('emp')).toBe(0);
    release();
    await settle();
    expect(fn).not.toHaveBeenCalled();
  });

  it('makes no request while suspended; a new watcher waits for the page to return', async () => {
    const { manager, pending } = fakeManager();
    const page = fakePage();
    const locks = createPausableLocks(manager, [page]);
    page.fire('pagehide');
    expect(locks.suspended()).toBe(true);
    expect((await locks.tryExclusive('emp', () => Promise.resolve(1))).acquired).toBe(false);
    expect((await locks.tryExclusive('emp', () => Promise.resolve(1), 1000)).acquired).toBe(false);
    const fn = vi.fn(() => Promise.resolve());
    locks.whenFree('emp', fn);
    await settle();
    expect(pending('emp')).toBe(0);
    expect(fn).not.toHaveBeenCalled();
    page.fire('pageshow');
    await settle();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('a timed attempt reports "not acquired" when the page is hidden while it waits', async () => {
    const { manager, hold } = fakeManager();
    const page = fakePage();
    const locks = createPausableLocks(manager, [page]);
    const release = hold('emp');
    const fn = vi.fn(() => Promise.resolve('x'));
    const attempt = locks.tryExclusive('emp', fn, 60_000);
    await settle();
    page.fire('pagehide');
    expect(await attempt).toEqual({ acquired: false });
    release();
    await settle();
    expect(fn).not.toHaveBeenCalled();
  });

  it('a timed attempt times out as "not acquired" and acquires when free in time', async () => {
    const { manager, hold } = fakeManager();
    const locks = createPausableLocks(manager, [fakePage()]);
    const release = hold('emp');
    expect(await locks.tryExclusive('emp', () => Promise.resolve(1), 20)).toEqual({
      acquired: false,
    });
    const later = locks.tryExclusive('emp', () => Promise.resolve(2), 1000);
    release();
    expect(await later).toEqual({ acquired: true, value: 2 });
  });

  it('runs at once when the lock is free and reports a busy lock without waiting', async () => {
    const { manager, hold } = fakeManager();
    const locks = createPausableLocks(manager, [fakePage()]);
    expect(await locks.tryExclusive('emp', () => Promise.resolve('now'))).toEqual({
      acquired: true,
      value: 'now',
    });
    hold('emp');
    expect(await locks.tryExclusive('emp', () => Promise.resolve('no'))).toEqual({
      acquired: false,
    });
  });
});
