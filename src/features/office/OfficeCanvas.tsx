import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  LocateFixed,
  Minus,
  MousePointerClick,
  Plus,
  type LucideIcon,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { Link } from 'react-router';
import { ROUTES } from '@/app/navigation';
import { createEventBus } from '@/bridge/eventBus';
import type { GameEvents, InteractionTarget } from '@/bridge/gameEvents';
import type { OfficeViewModel } from '@/bridge/officeViewModel';
import { Button, IconButton } from '@/components/Button';
import { buttonClasses } from '@/components/buttonStyles';
import { cn } from '@/components/cn';
import { ErrorState } from '@/components/ErrorState';
import { Spinner } from '@/components/Spinner';
import type { EmployeeId, RoomId } from '@/domain/ids';
import { signalApprovalExpiry } from '@/features/common/expirySignal';
import { OFFICE_LAYOUT } from '@/domain/seed';
import type { DirectionInput, GameHandle } from '@/game/createGame';
import { useResolvedTheme } from '@/hooks/useTheme';
import { createMarkerFeed } from './markerFeed';
import { OffscreenAttention } from './OffscreenAttention';
import {
  loadOfficeIntroSeen,
  prefersReducedMotion,
  saveOfficeIntroSeen,
} from '@/services/preferences';

/** R3: camera operations the page may ask for (camera only, never business state). */
export interface OfficeCamera {
  /** Moves the view to an employee. False if the office is not running or they are not in it. */
  focusEmployee(employeeId: EmployeeId): boolean;
}

/** R3: below this much visible office (px), its on-canvas controls are not shown. */
const MIN_CONTROLS_WIDTH = 192;
/**
 * R4 (#22): below MIN_CONTROLS_WIDTH, down to this, the camera controls stack in a
 * column (one button wide) in the strip a side sheet leaves (tablets: ~128 px).
 */
const MIN_COMPACT_WIDTH = 56;

type CanvasStatus = { kind: 'loading' } | { kind: 'ready' } | { kind: 'error'; message: string };
const LOADING: CanvasStatus = { kind: 'loading' };

export interface OfficeCanvasCallbacks {
  onRoomChange?: (roomId: RoomId | null) => void;
  onFocusChange?: (target: InteractionTarget | null, label: string | null) => void;
  onActivate?: (target: InteractionTarget, label: string, source: 'keyboard' | 'pointer') => void;
}

interface OfficeCanvasProps extends OfficeCanvasCallbacks {
  /** State-derived view of the office; pushed to the running scene on change. */
  view: OfficeViewModel;
  /** Target to show as selected (e.g. `employee:emp_…`), or null. */
  selectedKey: string | null;
  /** Overlay shown in the top-left corner (e.g. the current room). */
  hud?: ReactNode;
  /** R2: stop drawing (a sheet covers the office). The game stays mounted. */
  paused?: boolean;
  /**
   * R2: left edge, in viewport pixels, of a sheet covering the right of the office
   * (null: nothing covers it). The camera keeps the founder in the visible part.
   */
  coverLeft?: number | null;
  /** R3: receives the camera operations. */
  cameraRef?: Ref<OfficeCamera>;
  /**
   * R7.4: a phone's employee card covers the lower office: the off-screen attention
   * buttons step aside until it closes (nothing about the attention itself changes).
   */
  attentionHidden?: boolean;
}

/** The space around the office follows the app theme; the office art never changes. */
const BACKDROPS = { dark: 0x0e0e11, light: 0xe4e4e0 } as const;

/**
 * Hosts the Phaser office. Owns its lifecycle (lazy import, StrictMode-safe
 * create/destroy), focus (keys only drive the founder while this area has focus)
 * and the on-canvas controls. The game is created once per mount: view-model and
 * selection changes are pushed into the running scene, never by recreating it.
 */
export function OfficeCanvas({
  view,
  selectedKey,
  hud,
  paused = false,
  coverLeft = null,
  cameraRef,
  attentionHidden = false,
  ...callbacks
}: OfficeCanvasProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<GameHandle | null>(null);
  const viewRef = useRef(view);
  const selectedRef = useRef(selectedKey);
  const callbacksRef = useRef(callbacks);
  const [attempt, setAttempt] = useState(0);
  /**
   * R7.4: what a game reported, and which one. A game being restarted can still report
   * before it is torn down; that says nothing about the next one, which is loading.
   */
  const [reported, setReported] = useState({ attempt, status: LOADING });
  const status = reported.attempt === attempt ? reported.status : LOADING;
  const [focused, setFocused] = useState(false);
  const [showIntro, setShowIntro] = useState(() => !loadOfficeIntroSeen());
  const [zoom, setZoom] = useState<number | null>(null);
  /** R4: an employee to show once the office has started. */
  const pendingFocusRef = useRef<EmployeeId | null>(null);
  const statusRef = useRef<CanvasStatus>(status);
  useEffect(() => {
    statusRef.current = status;
  }, [status]);
  /** R3: false once the user moved the camera away from the founder. */
  const [following, setFollowing] = useState(true);
  /** R3: frame pixels covered by a side sheet, and the frame's width. */
  const [cover, setCover] = useState({ covered: 0, width: 0 });
  const instructionsId = useId();
  const theme = useResolvedTheme();
  const themeRef = useRef(theme);
  /** R7.4: marker positions go straight to the attention overlay, not through this component. */
  const [markerFeed] = useState(createMarkerFeed);
  const trackMarkers = useCallback((employeeIds: readonly EmployeeId[]) => {
    handleRef.current?.trackMarkers(employeeIds);
  }, []);
  const focusOffice = useCallback(() => {
    frameRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    callbacksRef.current = callbacks;
  });

  useEffect(() => {
    const host = hostRef.current;
    const frame = frameRef.current;
    if (!host || !frame) return;

    let cancelled = false;
    const setStatus = (next: CanvasStatus) => {
      setReported({ attempt, status: next });
    };
    const bus = createEventBus<GameEvents>();
    bus.on('scene.ready', () => {
      setStatus({ kind: 'ready' });
      // R4: someone was chosen while the office was still starting.
      const pending = pendingFocusRef.current;
      pendingFocusRef.current = null;
      if (pending) handleRef.current?.focusEmployee(pending);
    });
    bus.on('scene.error', ({ message }) => {
      pendingFocusRef.current = null;
      setStatus({ kind: 'error', message });
    });
    bus.on('camera.zoom', ({ zoom: next }) => {
      setZoom(next);
    });
    bus.on('camera.follow', ({ following: next }) => {
      setFollowing(next);
    });
    // R7.4: a waiting request expired; every surface derives again (no record changed).
    bus.on('view.expired', signalApprovalExpiry);
    bus.on('markers.moved', markerFeed.report);
    bus.on('player.moved', ({ roomId }) => callbacksRef.current.onRoomChange?.(roomId));
    bus.on('interaction.focus', ({ target, label }) =>
      callbacksRef.current.onFocusChange?.(target, label),
    );
    bus.on('interaction.activate', ({ target, label, source }) =>
      callbacksRef.current.onActivate?.(target, label, source),
    );

    import('@/game/createGame')
      .then(({ createGame }) => {
        if (cancelled) return;
        const handle = createGame({
          parent: host,
          keyboardTarget: frame,
          bus,
          layout: OFFICE_LAYOUT,
          reducedMotion: prefersReducedMotion(),
          backdrop: BACKDROPS[themeRef.current],
        });
        handle.setViewModel(viewRef.current);
        handleRef.current = handle;
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : 'The office failed to load.';
        setStatus({ kind: 'error', message });
      });

    return () => {
      cancelled = true;
      bus.clear();
      markerFeed.clear();
      handleRef.current?.destroy();
      handleRef.current = null;
    };
  }, [attempt, markerFeed]);

  // Development only (removed from production builds): lets browser tests exercise
  // the real teardown and re-creation of the game (the same path as "Try again"),
  // now that navigation no longer destroys it (R2).
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const remount = () => {
      setAttempt((n) => n + 1);
    };
    Object.assign(window, { __projectHqOfficeRemount: remount });
    return () => {
      const current = (window as { __projectHqOfficeRemount?: unknown }).__projectHqOfficeRemount;
      if (current === remount) Object.assign(window, { __projectHqOfficeRemount: undefined });
    };
  }, []);

  useImperativeHandle(
    cameraRef,
    () => ({
      focusEmployee: (employeeId) => {
        const current = statusRef.current.kind;
        if (current === 'error') return false;
        if (current === 'loading' || !handleRef.current) {
          // Shown as soon as the office is ready (the game is still loading).
          pendingFocusRef.current = employeeId;
          return true;
        }
        return handleRef.current.focusEmployee(employeeId);
      },
    }),
    [],
  );

  useEffect(() => {
    viewRef.current = view;
    handleRef.current?.setViewModel(view);
  }, [view]);

  useEffect(() => {
    themeRef.current = theme;
    handleRef.current?.setBackdrop(BACKDROPS[theme]);
  }, [theme, status]);

  useEffect(() => {
    selectedRef.current = selectedKey;
    handleRef.current?.select(selectedKey);
  }, [selectedKey, status]);

  // R2: pause while covered; resume when shown again (idempotent in the handle).
  useEffect(() => {
    handleRef.current?.setPaused(paused);
  }, [paused, status]);

  // R2: how much of this frame a side sheet covers, kept up to date on resize.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const apply = () => {
      const rect = frame.getBoundingClientRect();
      const covered = Math.min(
        coverLeft === null ? 0 : Math.max(0, Math.round(rect.right - coverLeft)),
        rect.width,
      );
      handleRef.current?.setViewportInset(covered);
      const width = Math.round(rect.width);
      setCover((previous) =>
        previous.covered === covered && previous.width === width ? previous : { covered, width },
      );
    };
    apply();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(apply);
    observer.observe(frame);
    return () => {
      observer.disconnect();
    };
  }, [coverLeft, status]);

  // R3 (#22): the controls sit in the visible part of the office, beside a side sheet,
  // instead of under it. Too little office left to use: no controls at all.
  const controlsRight = cover.covered + 12;
  const visible = cover.width - cover.covered;
  const controls: 'row' | 'column' | 'none' =
    cover.width === 0 || visible >= MIN_CONTROLS_WIDTH
      ? 'row'
      : visible >= MIN_COMPACT_WIDTH
        ? 'column'
        : 'none';
  const showControls = controls === 'row';

  const startPlaying = () => {
    saveOfficeIntroSeen();
    setShowIntro(false);
    frameRef.current?.focus();
  };

  return (
    <div
      ref={frameRef}
      role="application"
      tabIndex={0}
      aria-label="Virtual office"
      aria-describedby={instructionsId}
      onFocus={() => {
        setFocused(true);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
      onPointerDown={(event) => {
        // Clicking the office gives it the keyboard (but not when using its buttons).
        if (!(event.target instanceof HTMLElement && event.target.closest('button'))) {
          frameRef.current?.focus({ preventScroll: true });
        }
      }}
      className="relative h-full w-full overflow-hidden bg-office-backdrop outline-none focus-visible:ring-2 focus-visible:ring-focus/70 focus-visible:ring-inset"
    >
      <div ref={hostRef} className="absolute inset-0" aria-hidden="true" />

      <p id={instructionsId} className="sr-only">
        Walk with the arrow keys or W, A, S and D. Press E, Enter or Space to interact with the
        person or object you are next to. Plus and minus zoom. With a mouse or touch screen, drag to
        look around and scroll or pinch to zoom. Choosing someone in the team list moves the view to
        them. Everything here can also be done from the Employees, Projects and Tasks pages.
      </p>

      {status.kind === 'loading' ? (
        <div className="absolute inset-0 flex items-center justify-center">
          <Spinner label="Loading the office…" />
        </div>
      ) : null}

      {status.kind === 'error' ? (
        <div className="absolute inset-0 flex items-center justify-center bg-canvas">
          <ErrorState
            title="The office couldn't be displayed"
            description={`${status.message} Everything else still works: open your team from the list beside the office, or use the navigation for work, approvals and runs.`}
            onRetry={() => {
              setAttempt((n) => n + 1);
            }}
          />
        </div>
      ) : null}

      {status.kind === 'ready' ? (
        <>
          {hud && showControls ? (
            <div
              data-office-overlay="room"
              className="pointer-events-none absolute top-3 left-3 max-w-[calc(100%-11rem)] pointer-coarse:max-w-[calc(100%-14rem)]"
            >
              {hud}
            </div>
          ) : null}

          {controls !== 'none' ? (
            <div
              role="group"
              aria-label="Camera"
              data-office-overlay="camera"
              data-layout={controls}
              style={{ right: controlsRight }}
              className={cn(
                'absolute top-3 flex items-center rounded-lg border border-line bg-surface/90 p-0.5 shadow-card backdrop-blur',
                controls === 'column' && 'flex-col',
              )}
            >
              <IconButton
                icon={LocateFixed}
                label="Recenter on you"
                disabled={following}
                className="size-7 pointer-coarse:size-11"
                onClick={() => {
                  handleRef.current?.recenter();
                }}
              />
              <span
                className={
                  controls === 'column' ? 'my-0.5 h-px w-4 bg-line' : 'mx-0.5 h-4 w-px bg-line'
                }
                aria-hidden="true"
              />
              <IconButton
                icon={Minus}
                label="Zoom out"
                disabled={zoom !== null && zoom <= 1}
                className="size-7 pointer-coarse:size-11"
                onClick={() => handleRef.current?.zoomBy(-1)}
              />
              <span
                className={cn(
                  'text-center text-xs font-medium text-muted tabular-nums',
                  controls === 'column' ? 'py-1' : 'w-8',
                )}
                aria-live="polite"
              >
                {zoom ?? '–'}×
              </span>
              <IconButton
                icon={Plus}
                label="Zoom in"
                disabled={zoom !== null && zoom >= 3}
                className="size-7 pointer-coarse:size-11"
                onClick={() => handleRef.current?.zoomBy(1)}
              />
            </div>
          ) : null}

          {showControls ? (
            <div
              style={{ right: controlsRight }}
              className="pointer-events-none absolute bottom-3 left-3 flex justify-center"
            >
              <p
                aria-hidden="true"
                data-office-overlay="hint"
                className={cn(
                  'flex items-center gap-2 rounded-lg border border-line bg-surface/90 px-3 py-1.5 text-xs text-muted shadow-card backdrop-blur transition-opacity duration-300',
                )}
              >
                {focused ? (
                  <>
                    <span className="pointer-coarse:hidden">
                      <Kbd>WASD</Kbd> to walk · <Kbd>E</Kbd> to interact · drag to look around
                    </span>
                    <span className="hidden pointer-coarse:inline">
                      Drag to look around · pinch to zoom · tap people for details
                    </span>
                  </>
                ) : (
                  <>
                    <MousePointerClick className="size-3.5 shrink-0 text-accent-strong" />
                    <span className="pointer-coarse:hidden">
                      Click, then WASD to walk · drag to look around
                    </span>
                    <span className="hidden pointer-coarse:inline">
                      Drag to look around · pinch to zoom · tap people for details
                    </span>
                  </>
                )}
              </p>
            </div>
          ) : null}

          {/* R6: start delegating from the office floor. */}
          {showControls ? (
            <Link
              to={ROUTES.newWork}
              data-office-overlay="new-work"
              style={{ right: controlsRight }}
              className={cn(
                buttonClasses('primary'),
                'absolute bottom-[4.5rem] shadow-card pointer-coarse:h-11',
              )}
            >
              <Plus aria-hidden="true" />
              New work
            </Link>
          ) : null}

          {/* R4: not in a narrow strip beside a side sheet (it would be cut off). */}
          {controls === 'row' ? (
            <DirectionPad
              onChange={(input) => {
                handleRef.current?.setVirtualDirection(input);
              }}
            />
          ) : null}

          {/* R7.4: after the controls in the tab order. Hidden, like the controls, where too
              little of the office is left, and behind the first-visit dialog. */}
          {showControls && !showIntro ? (
            <OffscreenAttention
              feed={markerFeed}
              onTrack={trackMarkers}
              onFocusLost={focusOffice}
              suppressed={attentionHidden}
              layoutKey={`${controls} ${String(cover.width)} ${String(cover.covered)}`}
            />
          ) : null}

          {showIntro ? (
            <div className="absolute inset-0 flex items-center justify-center bg-overlay p-4">
              <div
                role="dialog"
                aria-labelledby={`${instructionsId}-intro`}
                className="w-full max-w-sm animate-pop-in rounded-2xl border border-line bg-surface p-6 text-content shadow-overlay"
              >
                <h2 id={`${instructionsId}-intro`} className="text-lg font-semibold">
                  Welcome to your office
                </h2>
                <p className="mt-1.5 text-sm text-muted">
                  You are the founder in the amber jacket. Walk around, visit each department and
                  see your team at work.
                </p>
                <dl className="mt-5 flex flex-col gap-2.5 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-muted">Walk</dt>
                    <dd>
                      <Kbd>WASD</Kbd> or <Kbd>↑↓←→</Kbd>
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-muted">Interact with what is next to you</dt>
                    <dd>
                      <Kbd>E</Kbd>
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-muted">Look around</dt>
                    <dd className="text-muted">Drag the office</dd>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-muted">Zoom</dt>
                    <dd>
                      <Kbd>+</Kbd> <Kbd>−</Kbd> <span className="text-muted">scroll or pinch</span>
                    </dd>
                  </div>
                </dl>
                <p className="mt-4 text-xs text-subtle">
                  Pick anyone in the team list to jump to them. Keys only work while the office has
                  focus, so typing anywhere else never moves you.
                </p>
                <Button
                  variant="primary"
                  className="mt-5 w-full"
                  data-autofocus
                  onClick={startPlaying}
                >
                  Start exploring
                </Button>
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/** A key cap, shared by the hint bar, the intro and the inspector. */
export function Kbd({ children }: { children: string | string[] }) {
  return (
    <kbd className="mx-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-sm border border-line-strong bg-surface-raised px-1 font-sans text-xs font-medium text-content">
      {children}
    </kbd>
  );
}

const PAD: readonly { key: keyof DirectionInput; label: string; icon: LucideIcon; area: string }[] =
  [
    { key: 'up', label: 'Walk up', icon: ChevronUp, area: 'col-start-2 row-start-1' },
    { key: 'left', label: 'Walk left', icon: ChevronLeft, area: 'col-start-1 row-start-2' },
    { key: 'right', label: 'Walk right', icon: ChevronRight, area: 'col-start-3 row-start-2' },
    { key: 'down', label: 'Walk down', icon: ChevronDown, area: 'col-start-2 row-start-3' },
  ];

/** On-screen direction pad for touch screens (hidden where a fine pointer exists). */
function DirectionPad({ onChange }: { onChange: (input: DirectionInput | null) => void }) {
  const held = useRef<DirectionInput>({ up: false, down: false, left: false, right: false });
  const update = (key: keyof DirectionInput, on: boolean) => {
    held.current = { ...held.current, [key]: on };
    const any = Object.values(held.current).some(Boolean);
    onChange(any ? held.current : null);
  };
  const press = (key: keyof DirectionInput) => (event: ReactPointerEvent<HTMLButtonElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    update(key, true);
  };
  const release = (key: keyof DirectionInput) => () => {
    update(key, false);
  };

  return (
    <div
      data-office-overlay="pad"
      className="absolute bottom-14 left-3 hidden grid-cols-3 grid-rows-3 gap-1 pointer-coarse:grid"
    >
      {PAD.map(({ key, label, icon: Icon, area }) => (
        <button
          key={key}
          type="button"
          aria-label={label}
          onPointerDown={press(key)}
          onPointerUp={release(key)}
          onPointerCancel={release(key)}
          onLostPointerCapture={release(key)}
          className={cn(
            'flex size-11 touch-none items-center justify-center rounded-lg border border-line bg-surface/90 text-content shadow-card backdrop-blur select-none active:bg-accent active:text-accent-contrast',
            area,
          )}
        >
          <Icon className="size-5" aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}
