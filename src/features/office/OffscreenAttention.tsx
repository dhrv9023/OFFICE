import {
  ArrowRight,
  CircleAlert,
  Hourglass,
  ListPlus,
  OctagonX,
  type LucideIcon,
} from 'lucide-react';
import {
  memo,
  useCallback,
  useReducer,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { useShowInOffice } from '@/app/useShowInOffice';
import { markerFullyVisible, toOverlay, type ScreenRect } from '@/bridge/markerGeometry';
import { cn } from '@/components/cn';
import { useDismiss } from '@/components/overlay';
import type { EmployeeId } from '@/domain/ids';
import { useWorkforceActivity } from '@/features/common/useWorkforceActivity';
import { ACTIVITY_STATUS } from '@/features/common/workforceActivity';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { getWorkspace, useWorkspace } from '@/stores/workspace';
import { layoutAttention, type AttentionLayout, type AttentionTarget } from './attentionLayout';
import {
  peopleNeedingFounder,
  type AttentionState,
  type PersonNeedingFounder,
} from './attentionPeople';
import type { MarkerFeed } from './markerFeed';

/*
 * R7.4: people who need the founder but whose status marker cannot be read on the
 * office floor right now, as buttons at the edge it is beyond. Real HTML buttons:
 * crisp names, keyboard, screen readers and 44 px targets for free.
 *
 * Who: the shared R7.3 activity, the three states that ask for the founder, and
 * nothing else. Where: the scene's marker report. What a button does: exactly what
 * choosing the person in People does. Nothing here is stored, and showing or hiding
 * a button changes no record and no "seen" mark.
 */

/** The icons people already know: Needs you's for failed and blocked, the office's hourglass. */
const LOOK: Readonly<Record<AttentionState, { icon: LucideIcon; tone: string }>> = {
  failed: { icon: OctagonX, tone: 'text-danger' },
  waiting_for_approval: { icon: Hourglass, tone: 'text-warning' },
  blocked: { icon: CircleAlert, tone: 'text-warning' },
};
/**
 * A press that moved further than this (px) was a drag, and a drag chooses nobody: the
 * office's own rule (its touch threshold). A button can move along under the pointer
 * with the view, which the browser would still call a click.
 */
const DRAG_THRESHOLD = 10;

/* ───────────────────────── Measuring ───────────────────────── */

const FONT_SIZE = 13;
/** Padding, border, icon, arrow and gaps around the name (must match the button's classes). */
const CHROME = 66;
let pen: CanvasRenderingContext2D | null | undefined;

/** The width the name needs, so no name is ever cut off. */
function textWidth(text: string, family: string): number {
  if (pen === undefined) {
    pen =
      typeof CanvasRenderingContext2D === 'undefined'
        ? null
        : document.createElement('canvas').getContext('2d');
  }
  if (!pen) return text.length * 8;
  pen.font = `500 ${String(FONT_SIZE)}px ${family}`;
  return pen.measureText(text).width;
}

interface Measured {
  readonly canvas: ScreenRect;
  readonly obstacles: readonly ScreenRect[];
  readonly family: string;
}

/**
 * The canvas's box and those of the controls over it, relative to the overlay.
 * Measured when one of them appears, goes or changes size, never per frame.
 */
function useMeasured(overlay: RefObject<HTMLElement | null>, layoutKey: string): Measured | null {
  const [measured, setMeasured] = useState<Measured | null>(null);
  useLayoutEffect(() => {
    const root = overlay.current;
    const frame = root?.parentElement;
    if (!root || !frame) return;
    const canvas = frame.querySelector('canvas');
    const controls = [...frame.querySelectorAll('[data-office-overlay]')];
    const measure = () => {
      const origin = root.getBoundingClientRect();
      const relative = (element: Element): ScreenRect => {
        const box = element.getBoundingClientRect();
        return {
          left: box.left - origin.left,
          top: box.top - origin.top,
          right: box.right - origin.left,
          bottom: box.bottom - origin.top,
        };
      };
      setMeasured({
        canvas: relative(canvas ?? frame),
        obstacles: controls
          .map(relative)
          .filter((box) => box.right > box.left && box.bottom > box.top),
        family: getComputedStyle(root).fontFamily || 'sans-serif',
      });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    for (const element of [frame, ...(canvas ? [canvas] : []), ...controls]) {
      observer.observe(element);
    }
    return () => {
      observer.disconnect();
    };
  }, [overlay, layoutKey]);
  return measured;
}

/* ───────────────────────── The buttons ───────────────────────── */

const SURFACE =
  'absolute top-0 left-0 rounded-full border border-line-strong bg-surface text-content shadow-card transition-colors hover:bg-surface-hover';

const AttentionButton = memo(function AttentionButton({
  id,
  name,
  role,
  label,
  state,
  width,
  height,
  onChoose,
  onFocusLost,
}: PersonNeedingFounder & {
  width: number;
  height: number;
  onChoose: (employeeId: EmployeeId) => void;
  onFocusLost: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  // Gone while it had the keyboard (their marker came into view, or it was resolved):
  // the office takes the focus, so it is not lost to the page.
  useLayoutEffect(() => {
    const element = button.current;
    return () => {
      if (element && document.activeElement === element) onFocusLost();
    };
  }, [onFocusLost]);
  const { icon: Icon, tone } = LOOK[state];
  return (
    <button
      ref={button}
      type="button"
      data-attention={id}
      data-attention-state={state}
      aria-label={`${name}, ${role}. ${ACTIVITY_STATUS[state].label}. Show in the office`}
      onClick={() => {
        onChoose(id);
      }}
      style={{
        width,
        height,
      }}
      className={cn(
        SURFACE,
        'pointer-events-auto flex items-center gap-1.5 px-2.5 text-[13px] font-medium whitespace-nowrap motion-reduce:transition-none',
      )}
    >
      <Icon className={cn('size-4 shrink-0', tone)} aria-hidden="true" />
      <span className="flex-1 text-left">{label}</span>
      <ArrowRight className="size-4 shrink-0 text-muted" aria-hidden="true" data-attention-arrow />
    </button>
  );
});

/** Everyone there was no room for: one button that lists them, each choosable. */
function MoreButton({
  people,
  box,
  area,
  onChoose,
  onFocusLost,
}: {
  people: readonly PersonNeedingFounder[];
  box: ScreenRect;
  area: ScreenRect;
  onChoose: (employeeId: EmployeeId) => void;
  onFocusLost: () => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useDismiss(root, open, (reason) => {
    setOpen(false);
    if (reason === 'escape') button.current?.focus();
  });
  useLayoutEffect(() => {
    const element = root.current;
    return () => {
      if (element?.contains(document.activeElement)) onFocusLost();
    };
  }, [onFocusLost]);
  const count = String(people.length);
  return (
    <div ref={root} className="contents">
      <button
        ref={button}
        type="button"
        data-attention-more={people.length}
        aria-expanded={open}
        aria-label={`${count} more ${people.length === 1 ? 'person needs' : 'people need'} you off screen. List them`}
        onClick={() => {
          setOpen((was) => !was);
        }}
        style={{
          width: box.right - box.left,
          height: box.bottom - box.top,
        }}
        className={cn(
          SURFACE,
          'pointer-events-auto flex items-center justify-center gap-1 text-[13px] font-semibold whitespace-nowrap tabular-nums',
        )}
      >
        <ListPlus className="size-4 shrink-0 text-muted" aria-hidden="true" />+{count}
      </button>
      {open ? (
        <ul
          aria-label="More people who need you"
          style={{
            left: area.left + 8,
            top: area.top + 8,
            width: Math.min(280, area.right - area.left - 16),
            maxHeight: area.bottom - area.top - 16,
          }}
          className="pointer-events-auto absolute z-10 overflow-y-auto overscroll-contain rounded-xl border border-line bg-popover p-1.5 shadow-overlay"
        >
          {people.map((person) => {
            const { icon: Icon, tone } = LOOK[person.state];
            return (
              <li key={person.id}>
                <button
                  type="button"
                  data-attention-listed={person.id}
                  onClick={() => {
                    setOpen(false);
                    onChoose(person.id);
                  }}
                  className="flex min-h-11 w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm transition-colors hover:bg-surface-hover"
                >
                  <Icon className={cn('size-4 shrink-0', tone)} aria-hidden="true" />
                  <span className="min-w-0 flex-1 break-words">
                    {person.name}
                    <span className="block text-xs text-muted">
                      {ACTIVITY_STATUS[person.state].label}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

/* ───────────────────────── The overlay ───────────────────────── */

interface Model {
  readonly layout: AttentionLayout;
  readonly area: ScreenRect;
}

/** Whether only positions differ: the same buttons, of the same size, in the same area. */
function sameButtons(a: Model | null, b: Model | null): boolean {
  if (a === null || b === null) return a === b;
  const [was, is] = [a.layout, b.layout];
  return (
    was.buttons.length === is.buttons.length &&
    was.buttons.every((button, index) => {
      const other = is.buttons[index];
      return (
        button.employeeId === other?.employeeId &&
        button.width === other.width &&
        button.height === other.height
      );
    }) &&
    was.more.length === is.more.length &&
    was.more.every((id, index) => id === is.more[index]) &&
    (was.moreBox === null) === (is.moreBox === null) &&
    a.area.left === b.area.left &&
    a.area.top === b.area.top &&
    a.area.right === b.area.right &&
    a.area.bottom === b.area.bottom
  );
}

/**
 * R7.7: puts the buttons where the layout says. The only place that sets their position:
 * React draws which buttons there are, this moves them, so a moving camera renders nothing.
 */
function position(root: HTMLElement | null, model: Model | null): void {
  if (!root || !model) return;
  const places = new Map(model.layout.buttons.map((place) => [place.employeeId as string, place]));
  for (const button of root.querySelectorAll<HTMLElement>('[data-attention]')) {
    const place = places.get(button.dataset.attention ?? '');
    if (!place) continue;
    button.style.transform = `translate(${String(place.left)}px, ${String(place.top)}px)`;
    const arrow = button.querySelector<SVGElement>('[data-attention-arrow]');
    if (arrow) arrow.style.transform = `rotate(${String(place.angle)}deg)`;
  }
  const box = model.layout.moreBox;
  const more = root.querySelector<HTMLElement>('[data-attention-more]');
  if (box && more) more.style.transform = `translate(${String(box.left)}px, ${String(box.top)}px)`;
}

export function OffscreenAttention({
  feed,
  onTrack,
  onFocusLost,
  suppressed,
  layoutKey,
}: {
  feed: MarkerFeed;
  /** Tells the running office whose markers to report. Stable. */
  onTrack: (employeeIds: readonly EmployeeId[]) => void;
  /** The focused button went away: give the office the focus. Stable. */
  onFocusLost: () => void;
  /** Something covers the lower office (a phone's employee card): show nothing for now. */
  suppressed: boolean;
  /** Changes when the controls over the office may have changed. */
  layoutKey: string;
}) {
  const employees = useWorkspace((state) => state.employees);
  const activity = useWorkforceActivity();
  const people = useMemo(() => peopleNeedingFounder(employees, activity), [employees, activity]);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const overlay = useRef<HTMLDivElement>(null);
  const measured = useMeasured(overlay, layoutKey);
  const coarse = useMediaQuery('(pointer: coarse)', false);
  const showInOffice = useShowInOffice();

  // The scene reports only these people, and nobody while nothing is shown.
  const trackKey = suppressed ? '' : people.map((person) => person.id).join(' ');
  useEffect(() => {
    onTrack(trackKey === '' ? [] : (trackKey.split(' ') as EmployeeId[]));
  }, [onTrack, trackKey]);
  useEffect(
    () => () => {
      onTrack([]);
    },
    [onTrack],
  );

  const choose = useRef(showInOffice);
  useEffect(() => {
    choose.current = showInOffice;
  });
  const onChoose = useCallback((employeeId: EmployeeId) => {
    // They may have gone between drawing the button and pressing it.
    if (getWorkspace().employees[employeeId]) choose.current(employeeId);
  }, []);

  const compute = useCallback((): Model | null => {
    const snapshot = feed.read();
    if (suppressed || !snapshot || !measured) return null;
    const rects = new Map(snapshot.markers.map((marker) => [marker.employeeId, marker.rect]));
    const height = coarse ? 44 : 32;
    const targets: AttentionTarget[] = [];
    for (const person of people) {
      const rect = rects.get(person.id);
      // Not in the office (no desk), or not reported yet: there is nowhere to point.
      if (!rect || markerFullyVisible(rect, snapshot)) continue;
      const box = toOverlay(rect, snapshot, measured.canvas);
      targets.push({
        employeeId: person.id,
        x: (box.left + box.right) / 2,
        y: (box.top + box.bottom) / 2,
        width: Math.ceil(CHROME + textWidth(person.label, measured.family)),
      });
    }
    const area = toOverlay(
      { left: 0, top: 0, right: snapshot.visibleRight, bottom: snapshot.height },
      snapshot,
      measured.canvas,
    );
    const layout = layoutAttention({
      targets,
      area,
      obstacles: measured.obstacles,
      height,
      moreWidth: 64,
    });
    return { layout, area };
  }, [feed, suppressed, measured, people, coarse]);
  const model = compute();
  const drawn = useRef<Model | null>(null);
  useLayoutEffect(() => {
    drawn.current = model;
    position(overlay.current, model);
  });
  // A report moves the buttons that are there; React draws again only when someone
  // appears or goes, or the room they share changes.
  useEffect(
    () =>
      feed.subscribe(() => {
        const next = compute();
        if (sameButtons(drawn.current, next)) position(overlay.current, next);
        else redraw();
      }),
    [feed, compute],
  );

  const pressed = useRef<{ x: number; y: number } | null>(null);

  const byId = new Map(people.map((person) => [person.id, person]));
  const more = model?.layout.more.flatMap((id) => byId.get(id) ?? []) ?? [];
  return (
    <div
      ref={overlay}
      role="group"
      aria-label="People off screen who need you"
      data-attention-overlay={suppressed ? 'suppressed' : 'on'}
      onPointerDownCapture={(event) => {
        pressed.current = { x: event.clientX, y: event.clientY };
      }}
      onClickCapture={(event) => {
        const from = pressed.current;
        pressed.current = null;
        // Keyboard and assistive technology: a click without a press.
        if (event.detail === 0 || !from) return;
        if (Math.hypot(event.clientX - from.x, event.clientY - from.y) > DRAG_THRESHOLD) {
          event.stopPropagation();
        }
      }}
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      {model?.layout.buttons.map(({ employeeId, ...place }) => {
        const person = byId.get(employeeId);
        return person ? (
          <AttentionButton
            key={employeeId}
            {...person}
            {...place}
            onChoose={onChoose}
            onFocusLost={onFocusLost}
          />
        ) : null;
      })}
      {model?.layout.moreBox && more.length > 0 ? (
        <MoreButton
          people={more}
          box={model.layout.moreBox}
          area={model.area}
          onChoose={onChoose}
          onFocusLost={onFocusLost}
        />
      ) : null}
    </div>
  );
}
