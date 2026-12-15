import { describe, expect, it, vi } from 'vitest';
import { fakeBrowserLocks } from '@/test/webLocks';
import { createPausableLocks } from './pausableLocks';

/* Issue #24: a page that is put away gives up the locks it holds; only those, and only then. */

const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
};
/** Work that ends when the test says so. */
const work = () => {
  let finish: () => void = () => undefined;
  const fn = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  return {
    fn,
    finish: () => {
      finish();
    },
  };
};
const setup = (pages = 3) => {
  const browser = fakeBrowserLocks();
  const tabs = Array.from({ length: pages }, () => {
    const page = browser.page();
    const onLost = vi.fn();
    return {
      page,
      onLost,
      locks: createPausableLocks(page.manager, [page.lifecycle], undefined, onLost),
    };
  });
  const [a, b, c] = tabs as [(typeof tabs)[0], (typeof tabs)[0], (typeof tabs)[0]];
  return { browser, a, b, c };
};

describe('a page put away while holding a lock', () => {
  it('the issue: another tab already waits, a third then asks; the waiting tab is served', async () => {
    const { browser, a, b, c } = setup();
    const held = work();
    const waiting = vi.fn(() => Promise.resolve());
    const attempt = a.locks.tryExclusive('emp', held.fn);
    b.locks.whenFree('emp', waiting);
    await settle();
    await a.page.putAway();
    const third = await c.locks.tryExclusive('emp', () => Promise.resolve('c'), 50);
    await settle();
    expect(browser.stalled('emp')).toBe(false);
    expect(waiting).toHaveBeenCalledTimes(1);
    expect(third).toEqual({ acquired: true, value: 'c' });
    expect(await attempt).toEqual({ acquired: false });
    expect(browser.holder('emp')).toBeNull();
    expect(browser.pending('emp')).toBe(0);
  });

  it.each([
    ['an immediate attempt', 0],
    ['a timed attempt', 60_000],
  ])('%s releases and reports "not acquired"', async (_name, waitMs) => {
    const { browser, a } = setup();
    const held = work();
    const attempt = a.locks.tryExclusive('emp', held.fn, waitMs);
    await settle();
    expect(browser.holder('emp')).toBe(a.page);
    await a.page.putAway();
    expect(browser.holder('emp')).toBeNull();
    expect(await attempt).toEqual({ acquired: false });
  });

  it('a queued callback that was granted releases, and does not run again later', async () => {
    const { browser, a } = setup();
    const held = work();
    a.locks.whenFree('emp', held.fn);
    await settle();
    await a.page.putAway();
    expect(browser.holder('emp')).toBeNull();
    a.page.comeBack();
    held.finish();
    await settle();
    expect(held.fn).toHaveBeenCalledTimes(1);
  });

  it('gives up all of its own locks and nobody else’s', async () => {
    const { browser, a, b } = setup();
    void a.locks.tryExclusive('emp1', work().fn);
    void a.locks.tryExclusive('emp2', work().fn);
    void b.locks.tryExclusive('emp3', work().fn);
    await settle();
    await a.page.putAway();
    expect([browser.holder('emp1'), browser.holder('emp2')]).toEqual([null, null]);
    expect(browser.holder('emp3')).toBe(b.page);
    expect(b.locks.lost()).toBe(false);
  });

  it('several waiting tabs are each served once, in order', async () => {
    const { a, b, c } = setup();
    const order: string[] = [];
    void a.locks.tryExclusive('emp', work().fn);
    b.locks.whenFree('emp', () => Promise.resolve(void order.push('b')));
    c.locks.whenFree('emp', () => Promise.resolve(void order.push('c')));
    await settle();
    await a.page.putAway();
    await settle();
    expect(order).toEqual(['b', 'c']);
  });

  it('a tab that leaves while only WAITING is not "lost": it asks again when it returns', async () => {
    const { browser, a, b } = setup();
    const held = work();
    const waiting = vi.fn(() => Promise.resolve());
    void a.locks.tryExclusive('emp', held.fn);
    b.locks.whenFree('emp', waiting);
    await settle();
    await b.page.putAway();
    expect(browser.pending('emp')).toBe(0);
    expect(browser.holder('emp')).toBe(a.page);
    b.page.comeBack();
    held.finish();
    await settle();
    expect(b.onLost).not.toHaveBeenCalled();
    expect(waiting).toHaveBeenCalledTimes(1);
  });
});

describe('coming back', () => {
  it('a page that lost a lock is told once, stays suspended and asks for nothing', async () => {
    const { browser, a } = setup();
    void a.locks.tryExclusive('emp', work().fn);
    await settle();
    await a.page.putAway();
    expect(a.onLost).not.toHaveBeenCalled(); // only on return
    a.page.comeBack();
    a.page.comeBack();
    expect(a.onLost).toHaveBeenCalledTimes(1);
    expect(a.locks.lost()).toBe(true);
    expect(a.locks.suspended()).toBe(true);
    const fn = vi.fn(() => Promise.resolve());
    a.locks.whenFree('emp', fn);
    expect(await a.locks.tryExclusive('emp', fn)).toEqual({ acquired: false });
    await settle();
    expect(fn).not.toHaveBeenCalled();
    expect(browser.pending('emp')).toBe(0);
  });

  it('a page that held nothing carries on without being told', async () => {
    const { a } = setup();
    expect(await a.locks.tryExclusive('emp', () => Promise.resolve(1))).toEqual({
      acquired: true,
      value: 1,
    });
    await a.page.putAway();
    a.page.comeBack();
    expect(a.onLost).not.toHaveBeenCalled();
    expect(await a.locks.tryExclusive('emp', () => Promise.resolve(2))).toEqual({
      acquired: true,
      value: 2,
    });
  });
});

describe('what does not give a lock up', () => {
  it.each(['freeze', 'visibilitychange', 'blur', 'beforeunload'])(
    '`%s` alone keeps it, and the work finishes as usual',
    async (event) => {
      const { browser, a } = setup();
      const held = work();
      const attempt = a.locks.tryExclusive('emp', held.fn);
      await settle();
      a.page.fire(event);
      await settle();
      expect(browser.holder('emp')).toBe(a.page);
      a.page.fire('resume');
      held.finish();
      expect(await attempt).toEqual({ acquired: true, value: undefined });
      expect(a.locks.lost()).toBe(false);
      expect(a.onLost).not.toHaveBeenCalled();
    },
  );
});

describe('clean-up', () => {
  it('repeated lifecycle events change nothing more', async () => {
    const { browser, a, b } = setup();
    void a.locks.tryExclusive('emp', work().fn);
    await settle();
    a.page.fire('pagehide');
    a.page.fire('pagehide');
    await a.page.putAway();
    const held = work();
    void b.locks.tryExclusive('emp', held.fn);
    await settle();
    a.page.fire('pagehide'); // late, after another tab took the lock
    await settle();
    expect(browser.holder('emp')).toBe(b.page);
  });

  it('work that fails releases the lock and reports its error; work that fails after leaving is silent', async () => {
    const { browser, a, b } = setup();
    await expect(
      a.locks.tryExclusive('emp', () => Promise.reject(new Error('broke'))),
    ).rejects.toThrow('broke');
    expect(browser.holder('emp')).toBeNull();
    let fail: (error: Error) => void = () => undefined;
    const attempt = b.locks.tryExclusive(
      'emp',
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    );
    await settle();
    await b.page.putAway();
    fail(new Error('too late'));
    expect(await attempt).toEqual({ acquired: false });
    await settle(); // an unhandled rejection would fail this test
  });

  it('a withdrawn request never runs, even if it is granted at that moment', async () => {
    const { a, b } = setup();
    const held = work();
    const fn = vi.fn(() => Promise.resolve());
    void a.locks.tryExclusive('emp', held.fn);
    const withdraw = b.locks.whenFree('emp', fn);
    await settle();
    held.finish();
    withdraw();
    await settle();
    expect(fn).not.toHaveBeenCalled();
  });

  it('a lock granted while the page is already leaving is handed back unused', async () => {
    const { browser, a } = setup();
    const fn = vi.fn(() => Promise.resolve());
    const attempt = a.locks.tryExclusive('emp', fn); // granted on a later turn
    await a.page.putAway();
    expect(await attempt).toEqual({ acquired: false });
    expect(fn).not.toHaveBeenCalled();
    expect(browser.holder('emp')).toBeNull();
    expect(a.locks.lost()).toBe(false);
  });

  it('many uses add no listeners and leave nothing held or waiting', async () => {
    const { browser, a } = setup();
    const before = a.page.listeners();
    for (let i = 0; i < 200; i++) {
      await a.locks.tryExclusive('emp', () => Promise.resolve(i), i % 2 === 0 ? 0 : 1000);
      a.locks.whenFree('emp', () => Promise.resolve());
    }
    await settle();
    expect(a.page.listeners()).toBe(before);
    expect(browser.holder('emp')).toBeNull();
    expect(browser.pending('emp')).toBe(0);
    a.locks.dispose();
    expect(a.page.listeners()).toBe(0);
  });
});
