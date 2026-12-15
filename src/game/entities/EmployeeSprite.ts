import type Phaser from 'phaser';
import type { ScreenRect } from '@/bridge/markerGeometry';
import type { OfficeEmployee } from '@/bridge/officeViewModel';
import type { Facing } from '@/domain/types';
import { ISO_GRID } from '../config';
import { CHARACTER_FRAME, employeeLook } from '@/art/characters';
import {
  agentBubbleTexture,
  assignedBubbleTexture,
  characterTexture,
  failedBubbleTexture,
  meetingBubbleTexture,
  ringTexture,
  shadowTexture,
  statusBubbleTexture,
} from '../assets/textures';
import { employeeVisual, type BubbleKind } from './employeeVisual';
import { tileDepth } from '../iso/isoMath';
import type { SpriteFacing } from '../world/movement';

/** Seated people draw over their chair (layer 6), so they are never hidden by it. */
const SEATED_LAYER = 7;
/** Lifts a seated person onto the chair cushion, in pixels. */
const SEAT_LIFT = 9;

const SEATED_FACING: Readonly<Record<Facing, SpriteFacing>> = {
  north: 'back-right',
  west: 'back-left',
  south: 'front-left',
  east: 'front-right',
};

/**
 * An employee at their desk. What they show — typing, a status bubble — comes
 * only from the view model; the sprite holds no business data of its own.
 */
export class EmployeeSprite {
  readonly sprite: Phaser.GameObjects.Sprite;
  private readonly shadow: Phaser.GameObjects.Image;
  private readonly ring: Phaser.GameObjects.Image;
  private readonly bubble: Phaser.GameObjects.Image;
  private readonly label: Phaser.GameObjects.Text;
  private readonly textureKey: string;
  private readonly facing: SpriteFacing;
  /** The view-model inputs last applied (R7.2: activity and presence only). */
  private indicator: OfficeEmployee['activity']['indicator'] | undefined = undefined;
  private executing: boolean | null = null;
  private presence: OfficeEmployee['presence'] | null = null;
  private shown: BubbleKind = null;
  /** The one attention pulse in flight, if any (never more than one per sprite). */
  private pulse: Phaser.Tweens.Tween | null = null;
  private readonly reducedMotion: boolean;
  /** Where this sprite was placed; a different seat means a new sprite. */
  readonly seatKey: string;
  private highlighted = false;
  private selected = false;

  constructor(
    private readonly scene: Phaser.Scene,
    employee: OfficeEmployee,
    reducedMotion: boolean,
  ) {
    this.reducedMotion = reducedMotion;
    this.textureKey = characterTexture(
      scene,
      `character.${employee.id}`,
      employeeLook(employee.avatarId, employee.color),
    );
    this.facing = SEATED_FACING[employee.facing];
    this.seatKey = seatKeyOf(employee);
    const centre = { col: employee.seat.col + 0.5, row: employee.seat.row + 0.5 };
    const x = ((centre.col - centre.row) * ISO_GRID.tileWidth) / 2;
    const floorY = ((centre.col + centre.row) * ISO_GRID.tileHeight) / 2;
    const y = floorY - SEAT_LIFT;
    const depth = tileDepth(centre, SEATED_LAYER);

    this.ring = scene.add
      .image(x, y, ringTexture(scene))
      .setDepth(depth - 0.6)
      .setVisible(false);
    this.shadow = scene.add.image(x, floorY, shadowTexture(scene)).setDepth(depth - 0.5);
    this.sprite = scene.add
      .sprite(x, y, this.textureKey, `${this.facing}.sit`)
      .setOrigin(
        CHARACTER_FRAME.footX / CHARACTER_FRAME.width,
        CHARACTER_FRAME.footY / CHARACTER_FRAME.height,
      )
      .setDepth(depth);
    this.bubble = scene.add
      .image(x + 7, y - 40, '__DEFAULT')
      .setOrigin(0.5, 1)
      .setDepth(depth + 0.4)
      .setVisible(false);
    this.label = scene.add
      .text(x, y - 56, employee.name, {
        fontFamily: 'ui-sans-serif, system-ui, sans-serif',
        fontSize: '10px',
        fontStyle: 'bold',
        color: '#ffffff',
        backgroundColor: '#1a1d2bdd',
        padding: { x: 4, y: 2 },
      })
      .setResolution(3)
      .setOrigin(0.5, 1)
      .setDepth(1e6)
      .setVisible(false);
    // R7.2: no endless bobbing. Markers are still; only the approval hourglass
    // pulses, once, when it appears (see update).
    this.update(employee);
  }

  /** Applies a (possibly changed) view model entry. Cheap when nothing changed. */
  update(employee: OfficeEmployee): void {
    // The name tag always shows the current name (e.g. after a rename).
    if (this.label.text !== employee.name) this.label.setText(employee.name);
    if (
      employee.activity.indicator === this.indicator &&
      employee.activity.executing === this.executing &&
      employee.presence === this.presence
    ) {
      return;
    }
    this.indicator = employee.activity.indicator;
    this.executing = employee.activity.executing;
    this.presence = employee.presence;
    // R7.2: everything below comes from the R7.1 activity, via the view model.
    const visual = employeeVisual(employee);
    if (visual.typing) {
      this.sprite.play(`${this.textureKey}.type.${this.facing}`, true);
    } else {
      this.sprite.stop();
      this.sprite.setFrame(`${this.facing}.sit`);
    }
    const entered = visual.bubble !== this.shown;
    this.shown = visual.bubble;
    const texture = this.bubbleTexture(visual.bubble);
    this.bubble.setVisible(texture !== null);
    if (texture) this.bubble.setTexture(texture);
    if (entered) this.stopPulse();
    if (entered && visual.pulseOnEntry && !this.reducedMotion) {
      this.pulse = this.scene.tweens.add({
        targets: this.bubble,
        scale: 1.3,
        duration: 220,
        yoyo: true,
        repeat: 0,
        ease: 'Sine.easeOut',
        onComplete: () => {
          this.pulse = null;
        },
      });
    }
  }

  private bubbleTexture(kind: BubbleKind): string | null {
    switch (kind) {
      case null:
        return null;
      case 'failed':
        return failedBubbleTexture(this.scene);
      case 'waiting_for_approval':
        return agentBubbleTexture(this.scene, 'waiting_for_approval');
      case 'suspended':
        return agentBubbleTexture(this.scene, 'unavailable');
      case 'blocked':
        return statusBubbleTexture(this.scene, 'blocked');
      case 'working':
        return statusBubbleTexture(this.scene, 'working');
      case 'meeting':
        return meetingBubbleTexture(this.scene);
      case 'assigned':
        return assignedBubbleTexture(this.scene);
    }
  }

  /** Ends a pulse early (state changed) and leaves the marker at its normal size. */
  private stopPulse(): void {
    if (this.pulse) {
      this.pulse.stop();
      this.pulse = null;
    }
    this.bubble.setScale(1);
  }

  /**
   * R7.4: the marker's box in world pixels at its resting size (the approval pulse
   * is momentary), or null while no marker is shown.
   */
  markerBounds(): ScreenRect | null {
    const { bubble } = this;
    if (!bubble.visible) return null;
    const left = bubble.x - bubble.width * bubble.originX;
    const top = bubble.y - bubble.height * bubble.originY;
    return { left, top, right: left + bubble.width, bottom: top + bubble.height };
  }

  /** What the sprite shows right now (development verification only). */
  debugState(): { bubble: string | null; typing: boolean; pulsing: boolean } {
    return {
      bubble: this.bubble.visible ? this.bubble.texture.key : null,
      typing: this.sprite.anims.isPlaying,
      pulsing: this.pulse !== null,
    };
  }

  /** Hovered or nearby: show the name tag and brighten. */
  setHighlighted(highlighted: boolean): void {
    if (highlighted === this.highlighted) return;
    this.highlighted = highlighted;
    this.refreshDecorations();
  }

  setSelected(selected: boolean): void {
    if (selected === this.selected) return;
    this.selected = selected;
    this.refreshDecorations();
  }

  private refreshDecorations(): void {
    this.label.setVisible(this.highlighted || this.selected);
    this.ring.setVisible(this.selected);
    if (this.highlighted) this.sprite.setTint(0xfff1d0);
    else this.sprite.clearTint();
  }

  destroy(): void {
    this.stopPulse();
    for (const object of [this.sprite, this.shadow, this.ring, this.bubble, this.label])
      object.destroy();
  }
}

/** Seat and facing as one comparable key. */
export function seatKeyOf(employee: Pick<OfficeEmployee, 'seat' | 'facing'>): string {
  return `${String(employee.seat.col)},${String(employee.seat.row)},${employee.facing}`;
}
