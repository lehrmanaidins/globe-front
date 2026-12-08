import { TileRef } from "@openfront/engine-api/game/GameMap";
import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { EventBus, GameEvent } from "@openfront/shared/EventBus";
import { Controller } from "../Controller";
import {
  CloseViewEvent,
  ContextMenuEvent,
  MouseMoveEvent,
  MouseUpEvent,
  UnitSelectionEvent,
} from "../InputHandler";
import { TransformHandler } from "../TransformHandler";
import { SendAimRadarIntentEvent } from "../Transport";
import { RadarAimPreviewEvent } from "./SamNetworkController";
import { GameView } from "../view";

const IGNORE_CLICK_MS = 150;

/** Start re-aiming radar `unitId`: the next click on the map is where it faces. */
export class StartRadarAimEvent implements GameEvent {
  constructor(public readonly unitId: number) {}
}

/**
 * Re-aiming a radar (from its radial-menu entry): while it's on, the radar's
 * cone follows the cursor (SamNetworkController draws it), and the next left click sends the order
 * (the radar is then blind while it turns). A right click, Escape, or the
 * radar's loss calls it off.
 */
export class RadarAimController implements Controller {
  private unitId: number | null = null;
  private lastAim: TileRef | null = null;
  /** When aiming began: the click that picked the menu entry isn't the aim. */
  private startedAt = 0;

  constructor(
    private game: GameView,
    private eventBus: EventBus,
    private transformHandler: TransformHandler,
  ) {}

  init(): void {
    this.eventBus.on(StartRadarAimEvent, (e) => this.start(e.unitId));
    this.eventBus.on(MouseMoveEvent, (e) => this.onMove(e.x, e.y));
    this.eventBus.on(MouseUpEvent, (e) => this.onClick(e));
    this.eventBus.on(ContextMenuEvent, () => this.stop());
    this.eventBus.on(CloseViewEvent, () => this.stop());
  }

  tick(): void {
    if (this.unitId !== null && this.radar() === null) this.stop();
  }

  /** The radar being aimed, while it's still mine. */
  private radar() {
    if (this.unitId === null) return null;
    const u = this.game.unit(this.unitId);
    const me = this.game.myPlayer();
    if (
      u === undefined ||
      me === null ||
      !u.isActive() ||
      u.type() !== UnitType.Radar ||
      u.owner().smallID() !== me.smallID()
    ) {
      return null;
    }
    return u;
  }

  private start(unitId: number): void {
    this.unitId = unitId;
    this.startedAt = performance.now();
    const radar = this.radar();
    if (radar === null) {
      this.unitId = null;
      return;
    }
    // Whatever ships were selected would take the click otherwise.
    this.eventBus.emit(new UnitSelectionEvent(null, false));
    this.lastAim = radar.radarAim() ?? null;
    if (this.lastAim !== null) {
      this.eventBus.emit(
        new RadarAimPreviewEvent({ unitId, aim: this.lastAim }),
      );
    }
  }

  private stop(): void {
    if (this.unitId === null) return;
    this.unitId = null;
    this.lastAim = null;
    this.eventBus.emit(new RadarAimPreviewEvent(null));
  }

  private tileAt(x: number, y: number): TileRef | null {
    const cell = this.transformHandler.screenToWorldCoordinates(x, y);
    if (!this.game.isValidCoord(cell.x, cell.y)) return null;
    return this.game.ref(cell.x, cell.y);
  }

  private onMove(x: number, y: number): void {
    const radar = this.radar();
    if (radar === null) return;
    const tile = this.tileAt(x, y);
    if (tile === null || tile === radar.tile() || tile === this.lastAim) {
      return;
    }
    this.lastAim = tile;
    this.eventBus.emit(
      new RadarAimPreviewEvent({ unitId: radar.id(), aim: tile }),
    );
  }

  private onClick(event: MouseUpEvent): void {
    const radar = this.radar();
    if (radar === null) return;
    event.claimed = true;
    if (performance.now() - this.startedAt < IGNORE_CLICK_MS) return;
    const tile = this.tileAt(event.x, event.y);
    if (tile !== null && tile !== radar.tile()) {
      this.eventBus.emit(new SendAimRadarIntentEvent(radar.id(), tile));
    }
    this.stop();
  }
}
