import Phaser from 'phaser';
import type { GameEventBus } from '@/bridge/gameEvents';
import type { MarkerSnapshot, ScreenRect } from '@/bridge/markerGeometry';
import type { OfficeViewModel } from '@/bridge/officeViewModel';
import type { EmployeeId } from '@/domain/ids';
import { roomAt } from '@/domain/rules/officeLayout';
import type { OfficeLayout } from '@/domain/types';
import { ISO_GRID, SCENE_KEYS } from '../config';
import { chairTexture, deskTexture, furnitureTexture } from '../assets/furnitureArt';
import {
  BACK_WALL_HEIGHT,
  officeBaseTexture,
  partitionTexture,
  promptTexture,
  ringTexture,
} from '../assets/textures';
import { EmployeeSprite, seatKeyOf } from '../entities/EmployeeSprite';
import { Founder } from '../entities/Founder';
import { footprintDepth, tileDepth, tileToScreen } from '../iso/isoMath';
import { attachKeyboardControls, type KeyboardControls } from '../systems/keyboardControls';
import { cameraBounds, defaultZoom, scrollForZoomAt, stepZoom, worldBounds } from '../world/camera';
import { createGestures, type GestureAction } from '../world/gestures';
import { buildCollisionWorld, type CollisionWorld } from '../world/collision';
import { buildInteractables, nearestInteractable, type Interactable } from '../world/interaction';
import { createReportGate, worldToCanvas, type CameraPose } from '../world/markers';
import { inputDirection, type DirectionInput, type Vector } from '../world/movement';
import { viewJustExpired } from '../world/validity';
import { deriveWalls } from '../world/walls';

export interface OfficeSceneOptions {
  readonly bus: GameEventBus;
  readonly layout: OfficeLayout;
  /** The focusable element keyboard input is read from (never the window). */
  readonly keyboardTarget: HTMLElement;
  readonly reducedMotion: boolean;
  /** Colour of the empty space around the office (follows the app theme). */
  readonly backdrop: number;
}

/** Where the founder starts: the corridor, just outside Reception. */
export const FOUNDER_SPAWN = { col: 2.5, row: 8.5 } as const;

const FURNITURE_LAYER = 3;
const WALL_LAYER = 2;
const CHAIR_LAYER = 6;
const OVERLAY_DEPTH = 1e6;
/** The founder sits slightly below the camera centre (pixels, world space). */
const FOLLOW_OFFSET_Y = 18;
/** How the camera follows the founder (fraction of the gap closed per frame). */
const FOLLOW_LERP = 0.16;
/** R3: zoom used when jumping to an employee, at least. */
const FOCUS_ZOOM = 2;
/** R3: a jump to an employee takes this long (ms); instant with reduced motion. */
const FOCUS_PAN_MS = 420;
/** R3: an employee's sprite stands on its tile; centre a little above the feet. */
const FOCUS_LIFT = 22;

/** Height above an object's base where its prompt floats, in pixels. */
const PROMPT_HEIGHT: Readonly<Record<string, number>> = {
  employee: 88,
  desk: 40,
  room_entrance: 22,
  object: 58,
};

interface ObjectView {
  /** Brightens the object while hovered or focused. */
  highlight(on: boolean): void;
  select(on: boolean): void;
}

/**
 * The playable office. Renders the layout (floor, walls, furniture), the founder
 * and the employees from the view model, and reports interactions over the bus.
 * It never reads or writes application state: everything arrives through
 * `applyViewModel` and leaves through events.
 */
export class OfficeScene extends Phaser.Scene {
  private founder!: Founder;
  private world!: CollisionWorld;
  private controls!: KeyboardControls;
  private interactables: Interactable[] = [];
  private readonly employees = new Map<EmployeeId, EmployeeSprite>();
  private readonly objects = new Map<string, ObjectView>();
  private readonly promptPoints = new Map<string, { x: number; y: number }>();
  private prompt!: Phaser.GameObjects.Image;
  private objectRing!: Phaser.GameObjects.Image;
  private view: OfficeViewModel = { employees: [], selectedEmployeeId: null, validUntil: null };
  /** R7.4: the `validUntil` already reported, so each is reported once. */
  private reportedExpiry: number | null = null;
  /** R7.4: whose markers the application asked to be told about (none: nothing is done). */
  private tracked: readonly EmployeeId[] = [];
  /** Rises when people, seats or `tracked` change. */
  private markerLayout = 0;
  private readonly markerGate = createReportGate();
  private markerReports = 0;
  private markersReported = false;
  private created = false;
  private focusedKey: string | null = null;
  private hoveredKey: string | null = null;
  private selectedKey: string | null = null;
  private lastTile = { col: -1, row: -1 };
  private virtualInput: DirectionInput | null = null;
  private readonly mergedInput: DirectionInput = {
    up: false,
    down: false,
    left: false,
    right: false,
  };
  private readonly direction: Vector = { x: 0, y: 0 };
  /** R2: screen pixels covered on the right by a side sheet. */
  private insetRight = 0;
  /** R3: drag, pinch and wheel gestures over the canvas. */
  private readonly gestures = createGestures();
  /** R3: whether the camera follows the founder (false after the user moved it). */
  private following = true;
  /**
   * R3: the free camera's exact scroll. Phaser floors the camera's own scroll each
   * frame (round pixels), which would swallow slow drags at zoom 2 and 3.
   */
  private readonly freeScroll = { x: 0, y: 0 };
  /** R4: world point of the person last jumped to, until the camera is moved. */
  private focusPoint: { x: number; y: number } | null = null;

  constructor(private readonly options: OfficeSceneOptions) {
    super(SCENE_KEYS.office);
  }

  create(): void {
    const { layout, bus, reducedMotion } = this.options;
    this.cameras.main.setBackgroundColor(this.options.backdrop);

    // Static world: floor + tall back walls in one image, then partitions and furniture.
    const base = officeBaseTexture(this, layout);
    this.add.image(0, 0, base.key).setOrigin(base.originX, base.originY).setDepth(-1e6);
    this.addRoomLabels(layout);

    const walls = deriveWalls(layout);
    for (const wall of walls) {
      if (wall.kind === 'back') continue;
      const texture = partitionTexture(this, wall.axis);
      const start =
        wall.axis === 'col' ? { col: wall.at, row: wall.index } : { col: wall.index, row: wall.at };
      const middle =
        wall.axis === 'col'
          ? { col: wall.at, row: wall.index + 0.5 }
          : { col: wall.index + 0.5, row: wall.at };
      const point = tileToScreen(start, ISO_GRID);
      this.add
        .image(point.x, point.y, texture.key)
        .setOrigin(texture.originX, texture.originY)
        .setDepth(tileDepth(middle, WALL_LAYER));
    }

    for (const item of layout.furniture) {
      const texture = furnitureTexture(this, item.kind, { ...item.footprint, facing: item.facing });
      const point = tileToScreen(item.tile, ISO_GRID);
      const image = this.add
        .image(point.x, point.y, texture.key)
        .setOrigin(texture.originX, texture.originY)
        .setDepth(
          footprintDepth(
            item.tile,
            item.footprint,
            item.kind === 'chair' ? CHAIR_LAYER : FURNITURE_LAYER,
          ),
        );
      if (item.interaction) this.makeInteractive(`object:${item.id}`, image);
    }

    for (const desk of layout.desks) {
      const desktop = deskTexture(this, desk.facing);
      const deskPoint = tileToScreen(desk.tile, ISO_GRID);
      this.add
        .image(deskPoint.x, deskPoint.y, desktop.key)
        .setOrigin(desktop.originX, desktop.originY)
        .setDepth(footprintDepth(desk.tile, { cols: 1, rows: 1 }, FURNITURE_LAYER));
      const chair = chairTexture(this, desk.facing);
      const seatPoint = tileToScreen(desk.seat, ISO_GRID);
      this.add
        .image(seatPoint.x, seatPoint.y, chair.key)
        .setOrigin(chair.originX, chair.originY)
        .setDepth(footprintDepth(desk.seat, { cols: 1, rows: 1 }, CHAIR_LAYER));
    }

    for (const door of layout.doors) {
      const edgeRow = Math.max(door.tile.row, door.opensTo.row);
      const c = door.tile.col;
      const points = [
        tileToScreen({ col: c, row: edgeRow - 0.5 }, ISO_GRID),
        tileToScreen({ col: c + 1, row: edgeRow - 0.5 }, ISO_GRID),
        tileToScreen({ col: c + 1, row: edgeRow + 0.5 }, ISO_GRID),
        tileToScreen({ col: c, row: edgeRow + 0.5 }, ISO_GRID),
      ];
      const zone = this.add.zone(0, 0, 1, 1).setOrigin(0, 0);
      zone.setInteractive(
        new Phaser.Geom.Polygon(points),
        (shape: Phaser.Geom.Polygon, x: number, y: number) =>
          Phaser.Geom.Polygon.Contains(shape, x, y),
      );
      if (zone.input) zone.input.cursor = 'pointer';
      this.bindPointer(`door:${door.id}`, zone);
    }

    this.world = buildCollisionWorld(layout, walls);
    this.founder = new Founder(this, FOUNDER_SPAWN.col, FOUNDER_SPAWN.row, reducedMotion);

    this.prompt = this.add
      .image(0, 0, promptTexture(this))
      .setOrigin(0.5, 1)
      .setDepth(OVERLAY_DEPTH)
      .setVisible(false);
    this.objectRing = this.add.image(0, 0, ringTexture(this)).setVisible(false);
    if (!reducedMotion) {
      this.tweens.add({
        targets: this.prompt,
        scale: 1.12,
        duration: 520,
        yoyo: true,
        repeat: -1,
        ease: 'Sine.easeInOut',
      });
    }

    this.controls = attachKeyboardControls(this.options.keyboardTarget, {
      onInteract: () => {
        this.activateFocused();
      },
      onZoom: (delta) => {
        this.zoomBy(delta);
      },
    });

    // Camera: integer zoom, follows the founder, never shows much beyond the office.
    const camera = this.cameras.main;
    camera.setZoom(defaultZoom(this.scale.width));
    camera.setRoundPixels(true);
    camera.startFollow(this.founder.sprite, true, FOLLOW_LERP, FOLLOW_LERP, 0, FOLLOW_OFFSET_Y);
    this.applyInset();
    this.updateCameraBounds();
    this.scale.on(Phaser.Scale.Events.RESIZE, this.onResize, this);
    this.bindGestures();
    // R7.4: after the cameras have drawn, when their position for this frame is final
    // (Phaser applies the eased follow and the bounds while rendering, after update).
    this.events.on(Phaser.Scenes.Events.RENDER, this.reportMarkers);

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.cleanUp);
    this.events.once(Phaser.Scenes.Events.DESTROY, this.cleanUp);

    this.created = true;
    this.applyViewModel(this.view);
    this.reportTile();
    bus.emit('camera.zoom', { zoom: camera.zoom });
    bus.emit('scene.ready', { sceneKey: SCENE_KEYS.office });
  }

  override update(_time: number, deltaMs: number): void {
    if (!this.created) return;
    // Clamp long frames (tab switches, breakpoints) so nobody teleports through walls.
    const dt = Math.min(deltaMs / 1000, 1 / 20);
    const keys = this.controls.input;
    const virtual = this.virtualInput;
    const input = this.mergedInput;
    input.up = keys.up || (virtual?.up ?? false);
    input.down = keys.down || (virtual?.down ?? false);
    input.left = keys.left || (virtual?.left ?? false);
    input.right = keys.right || (virtual?.right ?? false);
    // R3: walking brings the camera back to the founder.
    if (!this.following && (input.up || input.down || input.left || input.right)) this.recenter();

    const moved = this.founder.update(dt, inputDirection(input, this.direction), this.world);
    if (moved) this.reportTile();
    this.updateFocus();
    this.reportExpiry();
  }

  /** R7.4: says once that the current view is out of date (no timer: this loop already runs). */
  private reportExpiry(): void {
    const { validUntil } = this.view;
    if (!viewJustExpired(validUntil, this.reportedExpiry, Date.now())) return;
    this.reportedExpiry = validUntil;
    this.options.bus.emit('view.expired', { validUntil });
  }

  /** Receives the latest application view model. Idempotent; diffs against existing sprites. */
  applyViewModel(view: OfficeViewModel): void {
    this.view = view;
    if (!this.created) return;
    const seen = new Set<EmployeeId>();
    for (const employee of view.employees) {
      seen.add(employee.id);
      const existing = this.employees.get(employee.id);
      if (existing?.seatKey === seatKeyOf(employee)) {
        existing.update(employee);
      } else {
        // New, or seated somewhere else (e.g. a meeting started): place them afresh.
        // Movement between seats is instant for now; walking comes with pathfinding.
        existing?.destroy();
        const sprite = new EmployeeSprite(this, employee, this.options.reducedMotion);
        this.employees.set(employee.id, sprite);
        const key = `employee:${employee.id}`;
        if (key === this.selectedKey) sprite.setSelected(true);
        if (key === this.focusedKey) sprite.setHighlighted(true);
        this.objects.set(key, {
          highlight: (on) => {
            sprite.setHighlighted(on);
          },
          select: (on) => {
            sprite.setSelected(on);
          },
        });
        // R3: people are tappable. Before R3 the listeners were bound but the sprite
        // was never made interactive, so a click on a person did nothing. The whole
        // frame (not just the drawn pixels) is the target: a small character is
        // still easy to hit with a finger.
        sprite.sprite.setInteractive({ useHandCursor: true });
        this.bindPointer(key, sprite.sprite);
      }
    }
    for (const [id, sprite] of this.employees) {
      if (seen.has(id)) continue;
      sprite.destroy();
      this.employees.delete(id);
      this.objects.delete(`employee:${id}`);
    }

    // R7.4: someone may have been added, removed, reseated or marked differently.
    this.markerLayout += 1;

    this.interactables = buildInteractables(this.options.layout, view);
    this.promptPoints.clear();
    for (const item of this.interactables) {
      const base = tileToScreen({ col: item.col, row: item.row }, ISO_GRID);
      this.promptPoints.set(item.key, {
        x: base.x,
        y: base.y - (PROMPT_HEIGHT[item.target.kind] ?? 40),
      });
    }
    this.select(
      view.selectedEmployeeId
        ? `employee:${view.selectedEmployeeId}`
        : this.selectedKey?.startsWith('employee:')
          ? null
          : this.selectedKey,
    );
  }

  /** R7.4: whose markers to report (`markers.moved`). Ids only; what they mean is not told. */
  trackMarkers(employeeIds: readonly EmployeeId[]): void {
    this.tracked = [...employeeIds];
    this.markerLayout += 1;
  }

  private readonly reportMarkers = (): void => {
    if (!this.created) return;
    // Nobody to report: one last empty report, so no old position is kept, then nothing.
    if (this.tracked.length === 0 && !this.markersReported) return;
    const pose = this.pose();
    if (!this.markerGate.due(pose, this.game.loop.time)) return;
    const markers: MarkerSnapshot['markers'][number][] = [];
    for (const employeeId of this.tracked) {
      const rect = this.markerOnCanvas(employeeId, pose);
      if (rect) markers.push({ employeeId, rect });
    }
    this.markersReported = this.tracked.length > 0;
    this.markerReports += 1;
    this.options.bus.emit('markers.moved', {
      revision: this.markerReports,
      width: pose.width,
      height: pose.height,
      visibleRight: pose.width - pose.covered,
      markers,
    });
  };

  private pose(): CameraPose {
    const { scrollX, scrollY, zoom, width, height } = this.cameras.main;
    const covered = Math.min(this.insetRight, width);
    return { scrollX, scrollY, zoom, width, height, covered, layout: this.markerLayout };
  }

  private markerOnCanvas(employeeId: EmployeeId, pose: CameraPose): ScreenRect | null {
    const bounds = this.employees.get(employeeId)?.markerBounds();
    return bounds ? worldToCanvas(bounds, pose) : null;
  }

  zoomBy(delta: -1 | 1): void {
    if (!this.created) return;
    const camera = this.cameras.main;
    if (!this.following) {
      // A free camera zooms about the middle of what is visible, not the founder.
      this.zoomAt(delta, (camera.width - this.insetRight) / 2, camera.height / 2);
      return;
    }
    const zoom = stepZoom(camera.zoom, delta);
    if (zoom === camera.zoom) return;
    camera.setZoom(zoom);
    this.applyInset();
    this.updateCameraBounds();
    this.options.bus.emit('camera.zoom', { zoom });
  }

  /**
   * R3: moves the camera to an employee (from the team list). Changes nothing else:
   * no selection, no movement, no business state. False when they are not in the office.
   */
  focusEmployee(employeeId: EmployeeId): boolean {
    if (!this.created) return false;
    const sprite = this.employees.get(employeeId)?.sprite;
    if (!sprite) return false;
    const camera = this.cameras.main;
    this.detachCamera();
    if (camera.zoom < FOCUS_ZOOM) {
      camera.setZoom(FOCUS_ZOOM);
      this.applyInset();
      this.updateCameraBounds();
      this.options.bus.emit('camera.zoom', { zoom: camera.zoom });
    }
    this.focusPoint = { x: sprite.x, y: sprite.y - FOCUS_LIFT };
    this.centreOnFocus(!this.options.reducedMotion);
    return true;
  }

  /**
   * Centres the focused person in the part of the view a side sheet leaves
   * visible. R4: called again when that part changes (a sheet closes while the
   * camera is on its way), until the user moves the camera themselves.
   */
  private centreOnFocus(animate: boolean): void {
    const point = this.focusPoint;
    if (!point) return;
    const camera = this.cameras.main;
    const x = point.x + this.insetRight / 2 / camera.zoom;
    if (animate) {
      camera.pan(x, point.y, FOCUS_PAN_MS, 'Sine.easeInOut', true);
    } else {
      camera.panEffect.reset();
      camera.centerOn(x, point.y);
      this.syncFreeScroll();
    }
  }

  /** R3: the camera follows the founder again (button, or the founder walks). */
  recenter(): void {
    if (!this.created || this.following) return;
    this.focusPoint = null;
    const camera = this.cameras.main;
    const { scrollX, scrollY } = camera;
    camera.panEffect.reset();
    camera.startFollow(this.founder.sprite, true, FOLLOW_LERP, FOLLOW_LERP, 0, FOLLOW_OFFSET_Y);
    this.applyInset();
    // startFollow snaps; glide back instead, unless motion is reduced.
    if (!this.options.reducedMotion) camera.setScroll(scrollX, scrollY);
    this.following = true;
    this.options.bus.emit('camera.follow', { following: true });
  }

  /** R3: drops any gesture in progress (paused, blurred). Never produces a tap. */
  readonly resetGestures = (): void => {
    this.gestures.reset();
    if (this.created) this.setPanCursor(false);
  };

  /** Founder position and camera state, for development diagnostics and browser tests. */
  debugState(): {
    col: number;
    row: number;
    zoom: number;
    fps: number;
    inset: number;
    following: boolean;
    gesture: string;
    camera: { scrollX: number; scrollY: number; width: number; height: number; panning: boolean };
    /** R3: world point at the middle of the view, the founder, and the office's extent. */
    mid: { x: number; y: number };
    founder: { x: number; y: number };
    office: { x: number; y: number; width: number; height: number };
    bounds: { x: number; y: number; width: number; height: number };
    employees: Record<
      string,
      { bubble: string | null; typing: boolean; pulsing: boolean; x: number; y: number }
    >;
    /** R7.2: tweens alive in the scene (status changes must not accumulate them). */
    tweens: number;
    /** R7.4: how many times the markers were reported, and to whom that applies. */
    markerReports: number;
    tracked: readonly string[];
    /** R7.4: every shown marker on the canvas now, whether or not it is reported. */
    markers: Record<string, ScreenRect | null>;
    visibleRight: number;
  } | null {
    if (!this.created) return null;
    return {
      col: this.founder.col,
      row: this.founder.row,
      zoom: this.cameras.main.zoom,
      fps: this.game.loop.actualFps,
      inset: this.insetRight,
      following: this.following,
      gesture: this.gestures.mode,
      camera: {
        scrollX: this.cameras.main.scrollX,
        scrollY: this.cameras.main.scrollY,
        width: this.cameras.main.width,
        height: this.cameras.main.height,
        panning: this.cameras.main.panEffect.isRunning,
      },
      // Phase 2.6: what each sprite actually shows, for browser verification.
      mid: { x: this.cameras.main.midPoint.x, y: this.cameras.main.midPoint.y },
      founder: { x: this.founder.sprite.x, y: this.founder.sprite.y },
      office: worldBounds(this.options.layout.size, ISO_GRID, BACK_WALL_HEIGHT, 0),
      bounds: (({ x, y, width, height }) => ({ x, y, width, height }))(
        this.cameras.main.getBounds(),
      ),
      employees: Object.fromEntries(
        [...this.employees].map(([id, sprite]) => [
          id,
          { ...sprite.debugState(), x: sprite.sprite.x, y: sprite.sprite.y },
        ]),
      ),
      tweens: this.tweens.getTweens().length,
      markerReports: this.markerReports,
      tracked: this.tracked,
      markers: Object.fromEntries(
        [...this.employees.keys()].map((id) => [id, this.markerOnCanvas(id, this.pose())]),
      ),
      visibleRight: this.cameras.main.width - this.insetRight,
    };
  }

  /**
   * R2: part of the view is covered on the right (a side sheet). Keeps the founder
   * centred in the visible part. Idempotent; applied once the scene exists.
   */
  setViewportInset(right: number): void {
    const next = Math.max(0, Math.round(right));
    if (next === this.insetRight) return;
    this.insetRight = next;
    if (!this.created) return;
    this.applyInset();
    // R4: a person just jumped to stays centred in what is now visible.
    if (this.focusPoint && !this.following) {
      this.centreOnFocus(!this.options.reducedMotion);
    }
  }

  private applyInset(): void {
    const camera = this.cameras.main;
    // The camera centres on target − offset: a negative x offset moves the founder
    // left, into the middle of what is still visible.
    camera.setFollowOffset(-this.insetRight / 2 / camera.zoom, FOLLOW_OFFSET_Y);
  }

  /** Changes the colour around the office (theme switch). The art itself never changes. */
  setBackdrop(color: number): void {
    if (this.created) this.cameras.main.setBackgroundColor(color);
  }

  /** On-screen direction pad (touch). Null releases it. */
  setVirtualDirection(input: DirectionInput | null): void {
    this.virtualInput = input;
  }

  /** Highlights a target as selected (the application decides what is selected). */
  select(key: string | null): void {
    if (!this.created || key === this.selectedKey) return;
    if (this.selectedKey) this.objects.get(this.selectedKey)?.select(false);
    this.selectedKey = key;
    this.objectRing.setVisible(false);
    if (!key) return;
    const view = this.objects.get(key);
    if (view) {
      view.select(true);
    } else {
      const item = this.interactables.find((candidate) => candidate.key === key);
      if (item && !key.startsWith('employee:')) {
        const point = tileToScreen({ col: item.col, row: item.row }, ISO_GRID);
        this.objectRing.setPosition(point.x, point.y).setDepth(tileDepth(item, 0)).setVisible(true);
      }
    }
  }

  private updateFocus(): void {
    const { founder } = this;
    const nearest = nearestInteractable(
      founder.col,
      founder.row,
      founder.heading.dc,
      founder.heading.dr,
      this.interactables,
    );
    const key = nearest?.key ?? null;
    if (key !== this.focusedKey) {
      const previous = this.focusedKey;
      this.focusedKey = key;
      this.refreshHighlight(previous);
      this.refreshHighlight(key);
      this.options.bus.emit('interaction.focus', {
        target: nearest?.target ?? null,
        label: nearest?.label ?? null,
      });
    }
    const point = key ? this.promptPoints.get(key) : undefined;
    if (point) this.prompt.setPosition(point.x, point.y).setVisible(true);
    else this.prompt.setVisible(false);
  }

  private refreshHighlight(key: string | null): void {
    if (!key) return;
    this.objects.get(key)?.highlight(key === this.focusedKey || key === this.hoveredKey);
  }

  private activateFocused(): void {
    const item = this.interactables.find((candidate) => candidate.key === this.focusedKey);
    if (item) this.activate(item, 'keyboard');
  }

  private activate(item: Interactable, source: 'keyboard' | 'pointer'): void {
    this.select(item.key);
    this.options.bus.emit('interaction.activate', {
      target: item.target,
      label: item.label,
      source,
    });
  }

  /** Hover and click on an object's visual. */
  private bindPointer(key: string, object: Phaser.GameObjects.GameObject): void {
    object.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OVER, () => {
      const previous = this.hoveredKey;
      this.hoveredKey = key;
      this.refreshHighlight(previous);
      this.refreshHighlight(key);
      const item = this.interactables.find((candidate) => candidate.key === key);
      this.options.bus.emit('interaction.hover', {
        target: item?.target ?? null,
        label: item?.label ?? null,
      });
    });
    object.on(Phaser.Input.Events.GAMEOBJECT_POINTER_OUT, () => {
      if (this.hoveredKey !== key) return;
      this.hoveredKey = null;
      this.refreshHighlight(key);
      this.options.bus.emit('interaction.hover', { target: null, label: null });
    });
    // R3: only a tap activates. This runs before the scene's own pointer-up, so the
    // gesture still knows whether this release ends a drag, a pinch or a cancel.
    object.on(Phaser.Input.Events.GAMEOBJECT_POINTER_UP, (pointer: Phaser.Input.Pointer) => {
      if (pointer.wasCanceled || !this.gestures.wouldTap(pointer.id)) return;
      const item = this.interactables.find((candidate) => candidate.key === key);
      if (item) this.activate(item, 'pointer');
    });
  }

  private makeInteractive(key: string, image: Phaser.GameObjects.Image): void {
    image.setInteractive({ pixelPerfect: true, alphaTolerance: 1, useHandCursor: true });
    this.objects.set(key, {
      highlight: (on) => {
        if (on) image.setTint(0xfff1d0);
        else image.clearTint();
      },
      select: () => undefined,
    });
    this.bindPointer(key, image);
  }

  private bindGestures(): void {
    const { input } = this;
    input.on(Phaser.Input.Events.POINTER_DOWN, (pointer: Phaser.Input.Pointer) => {
      this.gestures.down(pointer.id, pointer.x, pointer.y, pointer.wasTouch ? 'touch' : 'mouse');
    });
    input.on(Phaser.Input.Events.POINTER_MOVE, (pointer: Phaser.Input.Pointer) => {
      this.applyGesture(this.gestures.move(pointer.id, pointer.x, pointer.y));
    });
    const release = (pointer: Phaser.Input.Pointer) => {
      if (pointer.wasCanceled) this.gestures.cancel(pointer.id);
      else this.gestures.up(pointer.id);
      if (this.gestures.mode === 'idle') this.setPanCursor(false);
    };
    input.on(Phaser.Input.Events.POINTER_UP, release);
    input.on(Phaser.Input.Events.POINTER_UP_OUTSIDE, release);
    input.on(
      Phaser.Input.Events.POINTER_WHEEL,
      (pointer: Phaser.Input.Pointer, _over: unknown, _dx: number, deltaY: number) => {
        const event = pointer.event as WheelEvent | undefined;
        // Lines (Firefox) and pages, to pixels.
        const scale = event?.deltaMode === 1 ? 40 : event?.deltaMode === 2 ? 800 : 1;
        const time = event?.timeStamp ?? this.time.now;
        this.applyGesture(this.gestures.wheel(deltaY * scale, pointer.x, pointer.y, time));
      },
    );
    this.game.events.on(Phaser.Core.Events.BLUR, this.resetGestures);
  }

  private applyGesture(actions: readonly GestureAction[]): void {
    for (const action of actions) {
      if (action.kind === 'pan') this.panBy(action.dx, action.dy);
      else this.zoomAt(action.step, action.x, action.y);
    }
  }

  /** Moves the view with the pointer: dragging right shows what is to the left. */
  private panBy(dx: number, dy: number): void {
    const camera = this.cameras.main;
    this.detachCamera();
    this.setPanCursor(true);
    this.freeScroll.x = camera.clampX(this.freeScroll.x - dx / camera.zoom);
    this.freeScroll.y = camera.clampY(this.freeScroll.y - dy / camera.zoom);
    camera.setScroll(this.freeScroll.x, this.freeScroll.y);
  }

  /** One whole zoom step, keeping the world point under (x, y) where it is. */
  private zoomAt(step: 1 | -1, x: number, y: number): void {
    const camera = this.cameras.main;
    const from = camera.zoom;
    const to = stepZoom(from, step);
    if (to === from) return;
    this.detachCamera();
    const scroll = scrollForZoomAt(this.freeScroll, camera, { x, y }, from, to);
    camera.setZoom(to);
    this.applyInset();
    this.updateCameraBounds();
    this.freeScroll.x = camera.clampX(scroll.x);
    this.freeScroll.y = camera.clampY(scroll.y);
    camera.setScroll(this.freeScroll.x, this.freeScroll.y);
    this.options.bus.emit('camera.zoom', { zoom: to });
  }

  /** The user takes the camera: stop following and stop any jump in progress. */
  private detachCamera(): void {
    const camera = this.cameras.main;
    // The user (or a new jump) takes over: stop re-centring on the last person.
    this.focusPoint = null;
    if (camera.panEffect.isRunning) camera.panEffect.reset();
    this.syncFreeScroll();
    if (!this.following) return;
    camera.stopFollow();
    this.following = false;
    this.options.bus.emit('camera.follow', { following: false });
  }

  /** Takes up the camera's scroll unless ours is the same up to Phaser's rounding. */
  private syncFreeScroll(): void {
    const camera = this.cameras.main;
    if (Math.abs(camera.scrollX - this.freeScroll.x) >= 1) this.freeScroll.x = camera.scrollX;
    if (Math.abs(camera.scrollY - this.freeScroll.y) >= 1) this.freeScroll.y = camera.scrollY;
  }

  private setPanCursor(on: boolean): void {
    this.input.setDefaultCursor(on ? 'grabbing' : '');
  }

  private reportTile(): void {
    const col = Math.floor(this.founder.col);
    const row = Math.floor(this.founder.row);
    if (col === this.lastTile.col && row === this.lastTile.row) return;
    this.lastTile = { col, row };
    const room = roomAt(this.options.layout, { col, row });
    this.options.bus.emit('player.moved', { tile: { col, row }, roomId: room?.id ?? null });
  }

  /**
   * The canvas changed size (window resize, phone rotation). Phaser has already
   * resized the camera. A free camera keeps the same point in the middle, so the
   * person you were looking at stays in view; a following camera re-centres itself.
   */
  private readonly onResize = (
    _game: unknown,
    _base: unknown,
    _display: unknown,
    previousWidth: number,
    previousHeight: number,
  ): void => {
    this.updateCameraBounds();
    if (this.following || !this.created) return;
    const camera = this.cameras.main;
    this.syncFreeScroll();
    this.freeScroll.x = camera.clampX(this.freeScroll.x + (previousWidth - camera.width) / 2);
    this.freeScroll.y = camera.clampY(this.freeScroll.y + (previousHeight - camera.height) / 2);
    camera.setScroll(this.freeScroll.x, this.freeScroll.y);
  };

  private readonly updateCameraBounds = (): void => {
    const camera = this.cameras.main;
    const world = worldBounds(this.options.layout.size, ISO_GRID, BACK_WALL_HEIGHT, 48);
    const bounds = cameraBounds(world, this.scale.width, this.scale.height, camera.zoom);
    camera.setBounds(bounds.x, bounds.y, bounds.width, bounds.height);
  };

  private addRoomLabels(layout: OfficeLayout): void {
    for (const room of layout.rooms) {
      if (room.kind === 'corridor') continue;
      const point = tileToScreen(
        {
          col: room.bounds.col + room.bounds.cols / 2,
          row: room.bounds.row + room.bounds.rows / 2,
        },
        ISO_GRID,
      );
      this.add
        .text(point.x, point.y, room.name.toUpperCase(), {
          fontFamily: 'ui-sans-serif, system-ui, sans-serif',
          fontSize: '9px',
          fontStyle: 'bold',
          color: '#1a1d2b',
        })
        .setResolution(3)
        .setOrigin(0.5)
        .setAlpha(0.42)
        .setDepth(-9e5);
    }
  }

  private readonly cleanUp = (): void => {
    this.controls.dispose();
    this.events.off(Phaser.Scenes.Events.RENDER, this.reportMarkers);
    this.game.events.off(Phaser.Core.Events.BLUR, this.resetGestures);
    this.scale.off(Phaser.Scale.Events.RESIZE, this.onResize, this);
    for (const sprite of this.employees.values()) sprite.destroy();
    this.employees.clear();
    this.objects.clear();
    this.created = false;
  };
}
