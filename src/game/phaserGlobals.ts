/**
 * R1.1: Phaser 3.90 leaves module- and page-level state behind when a game is
 * destroyed. The office creates a new game each time it is mounted, so without
 * these helpers every visit kept a whole game (and its live WebGL context) alive.
 * docs/PHASE_R1_1_REPORT.md explains the lifecycle.
 *
 * Both helpers take plain objects (no Phaser import), so they are unit-tested
 * without a browser.
 */

/** A game object as the texture camera's render list holds it. */
interface RenderListEntry {
  /** Phaser clears this to `undefined` when the object is destroyed. */
  readonly scene?: { readonly sys: { readonly game: unknown } } | undefined;
}

/** The parts of `Phaser.GameObjects.Graphics.TargetCamera` that keep a game reachable. */
export interface TextureCameraLike {
  scene: { readonly sys: { readonly game: unknown } } | null | undefined;
  sceneManager: unknown;
  scaleManager: unknown;
  cameraManager: unknown;
  renderList: RenderListEntry[];
}

/**
 * `Graphics.generateTexture` draws through ONE camera shared by every game
 * (`Graphics.TargetCamera`, a module singleton). It points the camera at the
 * calling scene and appends the Graphics object to the camera's render list,
 * which nothing ever clears. So the camera keeps the last scene (→ game →
 * renderer → WebGL context) and every Graphics object ever drawn (each → its
 * pipeline → its context).
 *
 * Releases only what belongs to `game`: the scene fields are cleared only if
 * they point at this game, so tearing down an old game never breaks a newer
 * one. Destroyed objects (no scene) and this game's objects leave the render
 * list; live objects of any other game stay.
 *
 * The scene fields are cleared together: `setScene` updates the previous scene
 * manager's viewport count only when `scene` is set, so a `scene` without a
 * `sceneManager` would crash the next `generateTexture`.
 */
export function releaseTextureCamera(camera: TextureCameraLike, game: unknown): void {
  if (camera.scene?.sys.game === game) {
    camera.scene = null;
    camera.sceneManager = null;
    camera.scaleManager = null;
    camera.cameraManager = null;
  }
  camera.renderList = camera.renderList.filter(
    (entry) => entry.scene !== undefined && entry.scene.sys.game !== game,
  );
}

type Handler = Window['onblur'];

/** What `captureBootListeners` needs from the page (the real `document` and `window`, or fakes). */
export interface BootListenerTargets {
  readonly document: Pick<Document, 'addEventListener' | 'removeEventListener'>;
  readonly window: Pick<Window, 'onblur' | 'onfocus'>;
  readonly queueMicrotask: (callback: () => void) => void;
}

export interface BootListeners {
  /** Removes what this game installed. Safe to call before the capture completes, and twice. */
  release(): void;
}

/**
 * Phaser's `VisibilityHandler`, run once per game in `Game.start()`, adds a
 * `visibilitychange` listener to `document` that is never removed and assigns
 * `window.onblur` / `window.onfocus`. `start()` calls the `postBoot` callback
 * synchronously just before it, so calling this from `postBoot` records exactly
 * the listener and handlers that game installs (the interception ends at the
 * next microtask, after `start()` has returned).
 *
 * `release()` removes that listener, and clears the window handlers only if
 * they are still this game's (a newer game may have replaced them).
 */
export function captureBootListeners(targets: BootListenerTargets): BootListeners {
  const { document: doc, window: win } = targets;
  const captured: EventListenerOrEventListenerObject[] = [];
  let handlers: { onblur: Handler; onfocus: Handler } | null = null;
  let released = false;

  const original = doc.addEventListener;
  const hadOwn = Object.prototype.hasOwnProperty.call(doc, 'addEventListener');
  const intercepting: typeof original = function (
    this: unknown,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) {
    if (type === 'visibilitychange') captured.push(listener);
    original.call(doc, type, listener, options);
  };
  doc.addEventListener = intercepting;

  const removeAll = () => {
    for (const listener of captured.splice(0)) {
      doc.removeEventListener('visibilitychange', listener, false);
    }
    if (handlers) {
      if (win.onblur === handlers.onblur) win.onblur = null;
      if (win.onfocus === handlers.onfocus) win.onfocus = null;
      handlers = null;
    }
  };

  targets.queueMicrotask(() => {
    // Restore only our own interception (never undo someone else's later patch).
    if (doc.addEventListener === intercepting) {
      if (hadOwn) doc.addEventListener = original;
      else delete (doc as { addEventListener?: unknown }).addEventListener;
    }
    handlers = { onblur: win.onblur, onfocus: win.onfocus };
    if (released) removeAll();
  });

  return {
    release() {
      released = true;
      removeAll();
    },
  };
}
