import Phaser from 'phaser';
import type { GameEventBus } from '@/bridge/gameEvents';
import type { OfficeViewModel } from '@/bridge/officeViewModel';
import type { EmployeeId } from '@/domain/ids';
import type { OfficeLayout } from '@/domain/types';
import { captureBootListeners, releaseTextureCamera, type BootListeners } from './phaserGlobals';
import { OfficeScene } from './scenes/OfficeScene';
import type { DirectionInput } from './world/movement';

export type { DirectionInput } from './world/movement';

/** What the application can do with a running office. Everything else goes through the bus. */
export interface GameHandle {
  /** Pushes the latest state-derived view model (cheap to call; the scene diffs). */
  setViewModel(view: OfficeViewModel): void;
  /** Steps the integer zoom in or out. */
  zoomBy(delta: -1 | 1): void;
  /** Touch direction pad; null releases it. */
  setVirtualDirection(input: DirectionInput | null): void;
  /** Colour of the space around the office, as 0xrrggbb (follows the app theme). */
  setBackdrop(color: number): void;
  /** Marks a target as selected (e.g. `employee:emp_…`), or clears the selection. */
  select(targetKey: string | null): void;
  /**
   * R2: stops (true) or restarts (false) the render loop, e.g. while a sheet covers
   * the office. Idempotent; safe before the game has booted. Only drawing and the
   * office's own animation stop: application state, agent runs and the workforce
   * services never depend on it.
   */
  setPaused(paused: boolean): void;
  /**
   * R2: pixels of the office covered on the right (by a side sheet). The camera
   * keeps the founder centred in the part that is still visible. 0 = none.
   */
  setViewportInset(right: number): void;
  /**
   * R3: moves the camera to an employee, smoothly (instantly with reduced motion),
   * zooming in to at least 2×. Camera only: selection, the founder and every piece of
   * business state stay as they are. False when the employee is not in the office
   * (or the office has not started yet).
   */
  focusEmployee(employeeId: EmployeeId): boolean;
  /**
   * R7.4: whose status markers to report through `markers.moved` (an empty list:
   * none). Safe before the office has started; the first report follows its start.
   */
  trackMarkers(employeeIds: readonly EmployeeId[]): void;
  /** R3: the camera follows the founder again after the user moved it. */
  recenter(): void;
  destroy(): void;
}

export interface CreateGameOptions {
  /** Element the canvas is mounted into. The canvas tracks this element's size. */
  parent: HTMLElement;
  /** Focusable element whose key presses drive the founder (never the window). */
  keyboardTarget: HTMLElement;
  /** Game → application events. */
  bus: GameEventBus;
  layout: OfficeLayout;
  reducedMotion: boolean;
  /** Initial backdrop colour, 0xrrggbb. */
  backdrop: number;
}

/**
 * The single entry point the UI uses to start the game. It is imported lazily so
 * Phaser stays out of the initial bundle, and it is the only game/ module UI code
 * is allowed to import.
 */
/** Development diagnostics: games created in this page (R2: identity across navigation). */
let gamesCreated = 0;

export function createGame({
  parent,
  keyboardTarget,
  bus,
  layout,
  reducedMotion,
  backdrop,
}: CreateGameOptions): GameHandle {
  const scene = new OfficeScene({ bus, layout, keyboardTarget, reducedMotion, backdrop });
  /** Set once `destroy()` is called: the handle then ignores every call (R1.1). */
  let destroyed = false;
  /** R2: the requested pause state, and whether Phaser has started (it is applied then). */
  let paused = false;
  let started = false;
  const applyPause = () => {
    if (!started || destroyed) return;
    if (paused) {
      game.loop.sleep();
    } else {
      // No jump: the time spent paused is not fed to movement, tweens or animations.
      game.loop.resetDelta();
      game.loop.wake();
    }
  };
  let bootListeners: BootListeners | null = null;
  /**
   * R1.1: release the page- and module-level state Phaser keeps for this game
   * (see phaserGlobals.ts). Idempotent; called when destroy is requested and
   * again when Phaser actually tears the game down (it does so on its next loop
   * step, which can come later, e.g. after boot or when a hidden tab returns).
   */
  const releaseGlobals = () => {
    releaseTextureCamera(Phaser.GameObjects.Graphics.TargetCamera, game);
    bootListeners?.release();
  };
  const game = new Phaser.Game({
    type: Phaser.AUTO,
    parent,
    backgroundColor: backdrop,
    // Crisp pixel art: no texture smoothing, whole-pixel rendering.
    pixelArt: true,
    roundPixels: true,
    // R1: the office uses no pre- or post-FX (glow, blur, bloom, …). Phaser otherwise
    // allocates their render targets at several sizes: about 83 MB of textures on
    // a 1440×900 window, measured (docs/PHASE_R1_REPORT.md).
    disablePreFX: true,
    disablePostFX: true,
    // R1: the office plays no sound. Phaser's sound manager would otherwise add five
    // `document.body` listeners per game that are never removed.
    audio: { noAudio: true },
    // R1: render at most every 10 ms. Phaser draws only when 1000/limit ms have
    // accumulated and drops the remainder, so a limit of exactly 60 skips frames on
    // 60 Hz screens (measured). With 100: 60 Hz and 90 Hz screens keep every frame;
    // 120/144/165 Hz screens draw about 60/72/82 times a second instead of 120–165.
    // Movement, animation and tweens are time-based, so speed does not change.
    fps: { limit: 100 },
    scale: {
      mode: Phaser.Scale.RESIZE,
      width: '100%',
      height: '100%',
    },
    // Keyboard input is read from `keyboardTarget` by the scene, never captured
    // globally, so the rest of the app keeps its keys.
    // R3: two touch points, for pinch zoom (the default is one).
    input: { keyboard: false, activePointers: 2 },
    banner: false,
    scene: [scene],
    callbacks: {
      // Runs synchronously just before Phaser installs its visibility listener and
      // window focus handlers for this game, so exactly those can be removed later.
      postBoot: (booted) => {
        // R3: the canvas handles its own drags and pinches; the browser must not
        // scroll or zoom the page for touches that start on it.
        booted.canvas.style.touchAction = 'none';
        bootListeners = captureBootListeners({
          document,
          window,
          queueMicrotask: (callback) => {
            queueMicrotask(callback);
          },
        });
        // Destroyed before boot finished: Phaser still runs start(); undo it at once.
        if (destroyed) bootListeners.release();
        // start() begins the loop right after this callback; a pause requested
        // before boot is applied once it has.
        queueMicrotask(() => {
          started = true;
          if (paused) applyPause();
        });
      },
    },
  });
  game.events.once(Phaser.Core.Events.DESTROY, releaseGlobals);

  // Development only (removed from production builds): lets browser tests read
  // the founder's position. The application never uses it.
  const gameId = ++gamesCreated;
  const debugHandle = {
    state: () => {
      const state = scene.debugState();
      return state && { ...state, gameId, paused, loopRunning: game.loop.running };
    },
  };
  if (import.meta.env.DEV) Object.assign(window, { __projectHqOffice: debugHandle });

  return {
    setViewModel(view) {
      if (!destroyed) scene.applyViewModel(view);
    },
    zoomBy(delta) {
      if (!destroyed) scene.zoomBy(delta);
    },
    setVirtualDirection(input) {
      if (!destroyed) scene.setVirtualDirection(input);
    },
    setBackdrop(color) {
      if (!destroyed) scene.setBackdrop(color);
    },
    select(targetKey) {
      if (!destroyed) scene.select(targetKey);
    },
    setPaused(next) {
      if (destroyed || next === paused) return;
      paused = next;
      // R3: a gesture cannot continue under a sheet, nor end as a tap afterwards.
      if (paused) scene.resetGestures();
      applyPause();
    },
    setViewportInset(right) {
      if (!destroyed) scene.setViewportInset(right);
    },
    focusEmployee(employeeId) {
      return !destroyed && scene.focusEmployee(employeeId);
    },
    trackMarkers(employeeIds) {
      if (!destroyed) scene.trackMarkers(employeeIds);
    },
    recenter() {
      if (!destroyed) scene.recenter();
    },
    destroy() {
      if (destroyed) return;
      // Phaser tears a game down on its next loop step: a paused loop must run
      // again for that to happen.
      if (paused && started) {
        paused = false;
        applyPause();
      }
      destroyed = true;
      // Never remove a newer game's debug handle.
      const current = (window as { __projectHqOffice?: unknown }).__projectHqOffice;
      if (import.meta.env.DEV && current === debugHandle) {
        Object.assign(window, { __projectHqOffice: undefined });
      }
      game.destroy(true);
      // R7.4: Phaser takes the canvas out on its next loop step, which after a quick restart
      // can come after the next office has started. Out now, so the page never holds two and
      // nothing measures, or keeps, the old one.
      (game.canvas as HTMLCanvasElement | null)?.remove();
      releaseGlobals();
    },
  };
}
