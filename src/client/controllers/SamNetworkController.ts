import { TileRef } from "@openfront/engine-api/game/GameMap";
import { UnitType } from "@openfront/engine-api/game/GameTypes";
import type { PlayerLike, UnitLike } from "@openfront/engine-api/game/ReadViews";
import {
  DetectionRanges,
  detectionRanges,
  radarWorking,
} from "@openfront/engine-lib/game/Detection";
import { EventBus, GameEvent } from "@openfront/shared/EventBus";
import { Controller } from "../Controller";
import { MapRenderer } from "../render/gl";
import type { SamCoverShape } from "../render/types";
import { GameView, PlayerView } from "../view";

/** The SAM or radar the local player is placing (or upgrading), or null. */
export class CoverGhostEvent implements GameEvent {
  constructor(
    public readonly ghost: {
      type: UnitType.SAMLauncher | UnitType.Radar;
      tile: TileRef;
      /** A radar's aim tile. */
      aim: TileRef | null;
      level: number;
    } | null,
  ) {}
}

/** A radar of the local player's shown facing `aim` while it's re-aimed, or null. */
export class RadarAimPreviewEvent implements GameEvent {
  constructor(
    public readonly preview: { unitId: number; aim: TileRef } | null,
  ) {}
}

/** Alpha of a radar whose side has no SAM: it watches, but cues no missile. */
const UNARMED_ALPHA = 0.35;
/** Alpha of a radar that is turning (blind, linking nothing). */
const TURNING_ALPHA = 0.2;

/**
 * Pushes every radar's coverage to the renderer as shapes to draw unioned:
 * each radar's lifted 60° cone, one group per owner, so a side's radar
 * cover shows as one continuous volume. That cover is where its SAMs fire
 * (SamDispatch: the nearest SAM with a missile loaded fires at whatever a
 * radar of its side sees); radars whose side has no SAM are faint. The
 * radar being placed or re-aimed shows where it would look.
 */
export class SamNetworkController implements Controller {
  private ghost: CoverGhostEvent["ghost"] = null;
  private aimPreview: RadarAimPreviewEvent["preview"] = null;
  private ranges: DetectionRanges | null = null;
  private lastKey = "";

  constructor(
    private game: GameView,
    private eventBus: EventBus,
    private view: MapRenderer,
  ) {}

  init(): void {
    this.eventBus.on(CoverGhostEvent, (e) => {
      this.ghost = e.ghost;
      this.refresh();
    });
    this.eventBus.on(RadarAimPreviewEvent, (e) => {
      this.aimPreview = e.preview;
      this.view.setRadarAimPreview(e.preview);
      this.refresh();
    });
  }

  tick(): void {
    this.refresh();
  }

  private refresh(): void {
    const shapes = samCoverShapes(
      this.game,
      (this.ranges ??= detectionRanges(this.game.config())),
      this.ghost,
      this.aimPreview,
    );
    // Unchanged networks: nothing to upload.
    const key = shapes
      .map((s) => `${s.group}/${s.pos}/${s.range}/${s.aim}/${s.alpha}`)
      .join(";");
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.view.setSamNetworks(shapes);
  }
}

/** Whether `a` and `b` are on one side (the same player, or friendly). */
function sameSide(a: PlayerLike, b: PlayerLike): boolean {
  if (a.smallID() === b.smallID()) return true;
  return (a as PlayerView).isFriendly?.(b as PlayerView) ?? false;
}

/** A radar cueing SAMs, one with no SAM to cue, and a turning one. */
const ARMED = 0;
const UNARMED = 1;
const TURNING = 2;
const STATE_ALPHA = [1, UNARMED_ALPHA, TURNING_ALPHA];

/**
 * The radar cones to draw (see SamNetworkController), grouped so each
 * owner's radars in one state union into one volume. SAMs have no range of
 * their own, so they add no shape: a radar is drawn in full while its side
 * has a SAM it cues. Exported for tests.
 */
export function samCoverShapes(
  game: GameView,
  ranges: DetectionRanges,
  ghost: CoverGhostEvent["ghost"],
  aimPreview: RadarAimPreviewEvent["preview"],
): SamCoverShape[] {
  const me = game.myPlayer();
  // Owners with a finished SAM (and me, placing one): their side's radars cue it.
  const samOwners: PlayerLike[] = [];
  for (const sam of game.units(UnitType.SAMLauncher)) {
    if (!sam.isActive() || sam.isUnderConstruction()) continue;
    const owner = sam.owner();
    if (!samOwners.some((o) => o.smallID() === owner.smallID())) {
      samOwners.push(owner);
    }
  }
  if (ghost?.type === UnitType.SAMLauncher && me !== null) samOwners.push(me);
  const armed = (owner: PlayerLike) =>
    samOwners.some((o) => sameSide(o, owner));

  const aimOf = (radar: UnitLike): TileRef | null =>
    aimPreview !== null && aimPreview.unitId === radar.id()
      ? aimPreview.aim
      : (radar.radarAim() ?? null);

  const shapes: SamCoverShape[] = [];
  const push = (ownerID: number, state: number, pos: TileRef, range: number, aim: TileRef) =>
    shapes.push({
      group: ownerID * 3 + state,
      ownerID,
      pos,
      range,
      aim,
      alpha: STATE_ALPHA[state],
    });

  for (const radar of game.units(UnitType.Radar).sort((a, b) => a.id() - b.id())) {
    if (!radar.isActive() || radar.isUnderConstruction()) continue;
    const aim = aimOf(radar);
    if (aim === null) continue;
    const looking =
      aimPreview?.unitId === radar.id() || radarWorking(game, radar);
    const owner = radar.owner();
    const state = !looking ? TURNING : armed(owner) ? ARMED : UNARMED;
    push(owner.smallID(), state, radar.tile(), ranges.radar(radar.level()), aim);
  }

  // The radar being placed (or upgraded).
  if (ghost?.type === UnitType.Radar && ghost.aim !== null && me !== null) {
    push(
      me.smallID(),
      armed(me) ? ARMED : UNARMED,
      ghost.tile,
      ranges.radar(ghost.level),
      ghost.aim,
    );
  }
  return shapes;
}
