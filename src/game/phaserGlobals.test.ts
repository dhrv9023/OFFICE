import { describe, expect, it } from 'vitest';
import {
  captureBootListeners,
  releaseTextureCamera,
  type BootListenerTargets,
  type TextureCameraLike,
} from './phaserGlobals';

const sceneOf = (game: object) => ({ sys: { game } });

function camera(scene: TextureCameraLike['scene'], renderList: TextureCameraLike['renderList']) {
  return {
    scene,
    sceneManager: scene ? { owner: scene } : null,
    scaleManager: scene ? {} : null,
    cameraManager: scene ? {} : null,
    renderList,
  } satisfies TextureCameraLike;
}

describe('releaseTextureCamera', () => {
  it('clears the scene references when they belong to the destroyed game', () => {
    const game = {};
    const cam = camera(sceneOf(game), []);
    releaseTextureCamera(cam, game);
    expect(cam.scene).toBeNull();
    expect(cam.sceneManager).toBeNull();
    expect(cam.scaleManager).toBeNull();
    expect(cam.cameraManager).toBeNull();
  });

  it('never clears a newer game’s references', () => {
    const old = {};
    const newer = {};
    const newerScene = sceneOf(newer);
    const cam = camera(newerScene, []);
    const { sceneManager } = cam;
    releaseTextureCamera(cam, old);
    expect(cam.scene).toBe(newerScene);
    expect(cam.sceneManager).toBe(sceneManager);
  });

  it('drops destroyed objects and the game’s own objects, keeps other games’ live objects', () => {
    const old = {};
    const newer = {};
    const destroyed = { scene: undefined };
    const oldLive = { scene: sceneOf(old) };
    const newerLive = { scene: sceneOf(newer) };
    const cam = camera(null, [destroyed, oldLive, newerLive]);
    releaseTextureCamera(cam, old);
    expect(cam.renderList).toEqual([newerLive]);
  });

  it('is idempotent', () => {
    const game = {};
    const cam = camera(sceneOf(game), [{ scene: undefined }]);
    releaseTextureCamera(cam, game);
    releaseTextureCamera(cam, game);
    expect(cam.scene).toBeNull();
    expect(cam.renderList).toEqual([]);
  });
});

/** A fake page: an event target with real add/remove semantics and window handlers. */
function fakePage() {
  const listeners = new Set<EventListenerOrEventListenerObject>();
  const microtasks: (() => void)[] = [];
  const doc = {
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      if (type === 'visibilitychange') listeners.add(listener);
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      if (type === 'visibilitychange') listeners.delete(listener);
    },
  } as unknown as BootListenerTargets['document'];
  const win: BootListenerTargets['window'] = { onblur: null, onfocus: null };
  const targets: BootListenerTargets = {
    document: doc,
    window: win,
    queueMicrotask: (callback) => {
      microtasks.push(callback);
    },
  };
  /** What Phaser's VisibilityHandler does for one game. */
  const phaserStart = () => {
    const onChange = () => undefined;
    doc.addEventListener('visibilitychange', onChange, false);
    const onblur = () => undefined;
    const onfocus = () => undefined;
    win.onblur = onblur;
    win.onfocus = onfocus;
    return { onChange, onblur, onfocus };
  };
  const flush = () => {
    for (const task of microtasks.splice(0)) task();
  };
  return { doc, win, targets, listeners, phaserStart, flush };
}

describe('captureBootListeners', () => {
  it('removes exactly the listener and handlers the game installed', () => {
    const page = fakePage();
    const unrelated = () => undefined;
    page.doc.addEventListener('visibilitychange', unrelated);
    const boot = captureBootListeners(page.targets);
    page.phaserStart();
    page.flush();
    expect(page.listeners.size).toBe(2);
    boot.release();
    expect([...page.listeners]).toEqual([unrelated]);
    expect(page.win.onblur).toBeNull();
    expect(page.win.onfocus).toBeNull();
  });

  it('stops intercepting after the microtask (later listeners are not captured)', () => {
    const page = fakePage();
    const originalAdd = page.doc.addEventListener;
    const boot = captureBootListeners(page.targets);
    page.phaserStart();
    page.flush();
    expect(page.doc.addEventListener).toBe(originalAdd);
    const later = () => undefined;
    page.doc.addEventListener('visibilitychange', later);
    boot.release();
    expect([...page.listeners]).toEqual([later]);
  });

  it('works when released before the capture completes (destroyed during boot)', () => {
    const page = fakePage();
    const boot = captureBootListeners(page.targets);
    page.phaserStart();
    boot.release();
    page.flush();
    expect(page.listeners.size).toBe(0);
    expect(page.win.onblur).toBeNull();
  });

  it('keeps window handlers a newer game has installed since', () => {
    const page = fakePage();
    const first = captureBootListeners(page.targets);
    page.phaserStart();
    page.flush();
    const second = captureBootListeners(page.targets);
    const newer = page.phaserStart();
    page.flush();
    first.release();
    expect(page.win.onblur).toBe(newer.onblur);
    expect(page.win.onfocus).toBe(newer.onfocus);
    expect([...page.listeners]).toEqual([newer.onChange]);
    second.release();
    expect(page.listeners.size).toBe(0);
    expect(page.win.onblur).toBeNull();
  });

  it('can be released twice', () => {
    const page = fakePage();
    const boot = captureBootListeners(page.targets);
    page.phaserStart();
    page.flush();
    boot.release();
    expect(() => {
      boot.release();
    }).not.toThrow();
    expect(page.listeners.size).toBe(0);
  });
});
