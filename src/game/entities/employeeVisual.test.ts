import { describe, expect, it } from 'vitest';
import type { OfficeEmployee, OfficeIndicator } from '@/bridge/officeViewModel';
import { employeeVisual } from './employeeVisual';

/*
 * R7.2: what a sprite shows, from the view model's activity only (the sprite
 * applies this; Phaser itself is checked in the browser).
 */

const visual = (
  indicator: OfficeIndicator,
  executing = false,
  presence: OfficeEmployee['presence'] = 'at_desk',
) => employeeVisual({ activity: { indicator, executing }, presence });

describe('employee sprite visual (R7.2)', () => {
  it('types only while a run actually executes, at their desk', () => {
    expect(visual('running', true).typing).toBe(true);
    // Assigned work, in progress or in review, with no run: never typing.
    expect(visual('assigned', false).typing).toBe(false);
    // Waiting for approval, failed, blocked, suspended, available: never typing by themselves.
    for (const indicator of [
      'waiting_for_approval',
      'failed',
      'blocked',
      'suspended',
      'in_meeting',
      null,
    ] as const) {
      expect(visual(indicator, false).typing, String(indicator)).toBe(false);
    }
    // In a meeting they sit and listen, even while a run executes.
    expect(visual('running', true, 'in_meeting').typing).toBe(false);
  });

  it('keeps typing for a real run whatever marker is shown above it (truth, not the marker)', () => {
    expect(visual('blocked', true).typing).toBe(true);
    expect(visual('failed', true).typing).toBe(true);
  });

  it('gives each state its own marker; failed and blocked differ; available has none', () => {
    expect(visual('failed').bubble).toBe('failed');
    expect(visual('blocked').bubble).toBe('blocked');
    expect(visual('waiting_for_approval').bubble).toBe('waiting_for_approval');
    expect(visual('running', true).bubble).toBe('working');
    expect(visual('suspended').bubble).toBe('suspended');
    expect(visual('in_meeting').bubble).toBe('meeting');
    expect(visual('assigned').bubble).toBe('assigned');
    expect(visual(null).bubble).toBeNull();
    expect(visual('assigned').bubble).not.toBe('working');
  });

  it('a meeting does not hide failure or approval (the marker follows the rule’s order)', () => {
    expect(visual('failed', false, 'in_meeting').bubble).toBe('failed');
    expect(visual('waiting_for_approval', false, 'in_meeting').bubble).toBe('waiting_for_approval');
  });

  it('only the approval hourglass pulses, once on entry', () => {
    expect(visual('waiting_for_approval').pulseOnEntry).toBe(true);
    for (const indicator of [
      'failed',
      'blocked',
      'running',
      'suspended',
      'in_meeting',
      'assigned',
      null,
    ] as const) {
      expect(visual(indicator).pulseOnEntry, String(indicator)).toBe(false);
    }
  });
});
