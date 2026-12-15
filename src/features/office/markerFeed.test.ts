import { describe, expect, it, vi } from 'vitest';
import type { MarkerSnapshot } from '@/bridge/markerGeometry';
import { createMarkerFeed } from './markerFeed';

const report = (revision: number, left = 1): MarkerSnapshot => ({
  revision,
  width: 600,
  height: 400,
  visibleRight: 600,
  markers: [{ employeeId: 'a' as never, rect: { left, top: 0, right: left + 10, bottom: 10 } }],
});

describe('marker feed (R7.4)', () => {
  it('passes a report on once; one that says the same changes nothing and wakes nobody', () => {
    const feed = createMarkerFeed();
    const listener = vi.fn();
    feed.subscribe(listener);
    const first = report(1);
    feed.report(first);
    feed.report(report(2));
    expect(feed.read()).toBe(first);
    expect(listener).toHaveBeenCalledTimes(1);
    feed.report(report(3, 50));
    expect(listener).toHaveBeenCalledTimes(2);
  });
  it('forgets everything when cleared, so an identical report of a new scene counts again', () => {
    const feed = createMarkerFeed();
    const listener = vi.fn();
    feed.report(report(1));
    feed.subscribe(listener);
    feed.clear();
    expect(feed.read()).toBeNull();
    feed.clear();
    expect(listener).toHaveBeenCalledTimes(1);
    feed.report(report(1));
    expect(feed.read()).not.toBeNull();
  });
  it('wakes nobody who has unsubscribed', () => {
    const feed = createMarkerFeed();
    const listener = vi.fn();
    feed.subscribe(listener)();
    feed.report(report(1));
    expect(listener).not.toHaveBeenCalled();
  });
});
