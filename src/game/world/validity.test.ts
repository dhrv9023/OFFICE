import { describe, expect, it } from 'vitest';
import { isExpired } from '@/domain/rules/runs';
import { viewJustExpired } from './validity';

describe('when the scene reports an out-of-date view (R7.4)', () => {
  const at = Date.parse('2026-12-10T12:00:00.000Z');

  it('reports from the instant of expiry, like isExpired, and not a millisecond before', () => {
    for (const now of [at - 1, at, at + 1]) {
      expect(viewJustExpired(at, null, now)).toBe(
        isExpired(new Date(at).toISOString(), new Date(now).toISOString()),
      );
    }
    expect(viewJustExpired(at, null, at - 1)).toBe(false);
    expect(viewJustExpired(at, null, at)).toBe(true);
  });

  it('reports each moment once, and never when nothing expires', () => {
    expect(viewJustExpired(at, at, at + 60_000)).toBe(false);
    expect(viewJustExpired(at + 5_000, at, at + 5_000)).toBe(true);
    expect(viewJustExpired(null, null, at)).toBe(false);
  });
});
