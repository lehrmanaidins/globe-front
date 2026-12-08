/**
 * BuildPreviewController — build-ghost state machine + click-to-build flow.
 *
 * All rendering for the build ghost (outline, range circle, rail snap,
 * crosshair) lives in the WebGL renderer. This controller owns the state:
 * it queries buildables for the cursor tile, tracks whether the placement
 * is valid, and pushes preview data straight to the WebGL view.
 */

import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  BuildableUnit,
  bulkCost,
  Cell,
  PlayerBuildableUnitType,
  SeaStructures,
  Structures,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import {
  listNukeBreakAlliance,
  wouldNukeBreakAlliance,
} from "@openfront/engine-lib/execution/NukeAlliance";
import {
  detectionRanges,
  outwardAim,
  radarWorking,
} from "@openfront/engine-lib/game/Detection";
import {
  greatCircleTiles,
  rodDropPlan,
} from "@openfront/engine-lib/game/Orbit";
import { EventBus } from "@openfront/shared/EventBus";
import { Controller } from "../Controller";
import { CubeProjection } from "../globe/CubeGlobe";
import {
  ConfirmGhostStructureEvent,
  MouseMoveEvent,
  MouseUpEvent,
  TouchGhostPlacementDragStartEvent,
  TouchGhostPlacementEvent,
  TouchGhostPlacementMoveEvent,
  TouchGhostPlacementSelectEvent,
  ToggleStructureEvent,
} from "../InputHandler";
import type { MapRenderer } from "../render/gl";
import { GlobeTrack } from "../render/gl/utils/GlobeFlights";
import {
  buildGlobeNukeTrajectory,
  buildNukeTrajectory,
  type SAMInfo,
} from "../render/gl/utils/NukeTrajectory";
import type { GhostPreviewData, RangeWarning } from "../render/types";
import { TransformHandler } from "../TransformHandler";
import {
  BuildUnitIntentEvent,
  SendUpgradeStructureIntentEvent,
} from "../Transport";
import { UIState } from "../UIState";
import { UserSettings } from "../UserSettings";
import { GameView, PlayerView } from "../view";
import { CoverGhostEvent } from "./SamNetworkController";
import { seaPlacementMask } from "./SeaPlacementMask";

function requiresMissileSilo(unitType: UnitType | null | undefined): boolean {
  return (
    unitType === UnitType.AtomBomb ||
    unitType === UnitType.HydrogenBomb ||
    unitType === UnitType.MIRV
  );
}

// tSamIntercept value used to flag an untargetable (impassable) destination:
// draws the red X marker essentially at the destination while leaving the
// visible line unchanged (1.0 would mean "no marker").
const T_BLOCKED_DST = 0.9999;
const TOUCH_CONFIRM_DISTANCE_PX = 32;

/**
 * Whether a SAM belongs in the nuke trajectory preview's threat set.
 * Mirrors SAMLauncherExecution: a SAM ignores a nuke whose owner it's
 * friendly with (same team OR allied).
 * Teammates are excluded unconditionally — a strike can break an alliance
 * but never a team relationship, so a teammate's SAM never engages.
 * Allied SAMs are excluded unless the strike would betray that ally — the
 * alliance breaks at launch, so their SAMs will engage the nuke.
 * (Own SAMs never threaten; the caller filters those out first.)
 */
export function samThreatensNukePreview(
  samOwnerSmallId: number,
  teammateSmallIds: ReadonlySet<number>,
  allySmallIds: ReadonlySet<number>,
  betrayedSmallIds: ReadonlySet<number>,
): boolean {
  if (teammateSmallIds.has(samOwnerSmallId)) return false;
  return (
    !allySmallIds.has(samOwnerSmallId) || betrayedSmallIds.has(samOwnerSmallId)
  );
}

interface NukeTrajectoryStatic {
  srcX: number;
  srcY: number;
  targetTile: TileRef;
  directionUp: boolean;
  sams: SAMInfo[];
}

interface PendingConfirmation {
  tile: TileRef;
  ghostType: PlayerBuildableUnitType;
  preventStacking: boolean;
  ghostGeneration: number;
  endsPlacement: boolean;
}

const EMPTY_ID_SET: ReadonlySet<number> = new Set();

function samArraysEqual(a: readonly SAMInfo[], b: readonly SAMInfo[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const s1 = a[i];
    const s2 = b[i];
    if (
      s1.x !== s2.x ||
      s1.y !== s2.y ||
      s1.r !== s2.r ||
      s1.aim?.x !== s2.aim?.x ||
      s1.aim?.y !== s2.aim?.y
    ) {
      return false;
    }
  }
  return true;
}

function tileRefArraysEqual(
  a: readonly TileRef[] | undefined,
  b: readonly TileRef[] | undefined,
): boolean {
  if (a === b) return true;
  const aLen = a?.length ?? 0;
  const bLen = b?.length ?? 0;
  if (aLen !== bLen) return false;
  if (aLen === 0) return true;
  for (let i = 0; i < aLen; i++) {
    if (a![i] !== b![i]) return false;
  }
  return true;
}

function ghostRailPathsEqual(
  a: readonly (readonly TileRef[])[] | undefined,
  b: readonly (readonly TileRef[])[] | undefined,
): boolean {
  if (a === b) return true;
  const aLen = a?.length ?? 0;
  const bLen = b?.length ?? 0;
  if (aLen !== bLen) return false;
  if (aLen === 0) return true;
  for (let i = 0; i < aLen; i++) {
    if (!tileRefArraysEqual(a![i], b![i])) return false;
  }
  return true;
}

function isGhostDataEqual(
  prev: GhostPreviewData,
  next: GhostPreviewData,
): boolean {
  if (
    prev.ghostType !== next.ghostType ||
    prev.tileX !== next.tileX ||
    prev.tileY !== next.tileY ||
    prev.snapToPlacement !== next.snapToPlacement ||
    prev.radiusTileX !== next.radiusTileX ||
    prev.radiusTileY !== next.radiusTileY ||
    prev.canBuild !== next.canBuild ||
    prev.canUpgrade !== next.canUpgrade ||
    prev.cost !== next.cost ||
    prev.multiplier !== next.multiplier ||
    prev.showCost !== next.showCost ||
    prev.canAfford !== next.canAfford ||
    prev.ownerID !== next.ownerID ||
    prev.upgradeTargetTile !== next.upgradeTargetTile ||
    prev.rangeRadius !== next.rangeRadius ||
    prev.rangeWarning !== next.rangeWarning ||
    prev.radarAim !== next.radarAim
  ) {
    return false;
  }
  return (
    tileRefArraysEqual(prev.overlappingRailroads, next.overlappingRailroads) &&
    ghostRailPathsEqual(prev.ghostRailPaths, next.ghostRailPaths)
  );
}

/**
 * The launcher the engine fires a nuke of `nukeType` at `target` from
 * (PlayerImpl.nukeSpawn): my nearest ready missile silo or, for an atom
 * bomb, submarine with its missile loaded, by the map's own distance (on a
 * globe, across its faces' folds).
 */
function findBestSilo(
  myPlayer: NonNullable<ReturnType<GameView["myPlayer"]>>,
  game: GameView,
  target: TileRef,
  nukeType: UnitType,
) {
  const silos = myPlayer.units(
    ...(nukeType === UnitType.AtomBomb
      ? [UnitType.MissileSilo, UnitType.Submarine]
      : [UnitType.MissileSilo]),
  );
  let bestSilo: (typeof silos)[number] | null = null;
  let minDistance = Infinity;
  for (let i = 0; i < silos.length; i++) {
    const u = silos[i];
    if (!u.isActive() || u.isInCooldown() || u.isUnderConstruction()) {
      continue;
    }
    const dist = game.manhattanDist(u.tile(), target);
    if (dist < minDistance) {
      minDistance = dist;
      bestSilo = u;
    }
  }
  return bestSilo;
}

/** A satellite's orbit as tiles, worked out once per satellite. */
const satelliteRings = new Map<number, readonly number[]>();

/** My satellites in orbit with a rod loaded: each one's orbit and where on it it is. */
export function loadedSatellites(
  myPlayer: NonNullable<ReturnType<GameView["myPlayer"]>>,
  game: GameView,
): { id: number; ring: readonly number[]; at: number }[] {
  const n = game.cubeFaceSize?.() ?? 0;
  if (n <= 0) return [];
  const out: { id: number; ring: readonly number[]; at: number }[] = [];
  for (const sat of myPlayer.units(UnitType.Satellite)) {
    if (!sat.isActive() || sat.isUnderConstruction() || sat.isInCooldown()) {
      continue;
    }
    const { orbitFrom, orbitToward } = sat.state;
    if (orbitFrom === null || orbitToward === null) continue;
    let ring = satelliteRings.get(sat.id());
    if (ring === undefined) {
      ring = greatCircleTiles({ cubeFaceSize: () => n }, orbitFrom, orbitToward);
      satelliteRings.set(sat.id(), ring);
    }
    out.push({ id: sat.id(), ring, at: ring.indexOf(sat.tile()) });
  }
  return out;
}

/**
 * The satellite the engine would drop a rod from god on `target` from
 * (PlayerImpl.rodSatellite): of the loaded ones, whose band reaches the
 * target, the one there soonest; with its ring and the drop (rodDropPlan).
 * Null when none can.
 */
export function findRodSatellite(
  game: GameView,
  target: TileRef,
  loaded: readonly { id: number; ring: readonly number[]; at: number }[],
): {
  id: number;
  ring: readonly number[];
  at: number;
  ahead: number;
} | null {
  const config = game.config();
  let best: ReturnType<typeof findRodSatellite> = null;
  for (const { id, ring, at } of loaded) {
    const plan = rodDropPlan(
      game,
      ring,
      at,
      target,
      config.rodDropTolerance(),
      config.rodDeorbitMinLead(),
    );
    if (plan !== null && (best === null || plan.ahead < best.ahead)) {
      best = { id, ring, at, ahead: plan.ahead };
    }
  }
  return best;
}

/**
 * The tile of the launch complex the engine would launch from toward
 * `target` (PlayerImpl.orbitalSpawn): my nearest one, by atlas distance,
 * that is finished, active and has a pad free. Null when none can.
 */
function findLaunchComplex(
  myPlayer: NonNullable<ReturnType<GameView["myPlayer"]>>,
  game: GameView,
  target: TileRef,
): TileRef | null {
  const tx = game.x(target);
  const ty = game.y(target);
  let best: TileRef | null = null;
  let bestDist = Infinity;
  for (const c of myPlayer.units(UnitType.LaunchComplex)) {
    if (!c.isActive() || c.isUnderConstruction() || c.isInCooldown()) continue;
    if (c.tile() === target) continue;
    const dx = game.x(c.tile()) - tx;
    const dy = game.y(c.tile()) - ty;
    const d = dx * dx + dy * dy;
    if (d < bestDist) {
      bestDist = d;
      best = c.tile();
    }
  }
  return best;
}

function samThreatens(
  s: ReturnType<GameView["units"]>[number],
  myPlayer: NonNullable<ReturnType<GameView["myPlayer"]>>,
  teammateIds: ReadonlySet<number>,
  allyIds: ReadonlySet<number>,
  betrayedIds: ReadonlySet<number>,
): boolean {
  if (!s.isActive()) return false;
  const owner = s.owner();
  if (owner === myPlayer) return false;
  return samThreatensNukePreview(
    owner.smallID(),
    teammateIds,
    allyIds,
    betrayedIds,
  );
}

/**
 * The radar cover a hostile SAM fires into (SamDispatch: the nearest SAM of
 * a side fires at whatever its radars see, at any distance): every working
 * radar of a player that is, or is friendly with, the owner of a finished
 * SAM that would shoot at me. SAMs have no range of their own, so they add
 * no cover by themselves.
 */
function collectThreateningCover(
  game: GameView,
  myPlayer: NonNullable<ReturnType<GameView["myPlayer"]>>,
  teammateIds: ReadonlySet<number>,
  allyIds: ReadonlySet<number>,
  betrayedIds: ReadonlySet<number>,
): SAMInfo[] {
  const shooters: PlayerView[] = [];
  for (const s of game.units(UnitType.SAMLauncher)) {
    if (s.isUnderConstruction()) continue;
    if (!samThreatens(s, myPlayer, teammateIds, allyIds, betrayedIds)) continue;
    const owner = s.owner();
    if (!shooters.some((o) => o.smallID() === owner.smallID())) {
      shooters.push(owner);
    }
  }
  if (shooters.length === 0) return [];
  const ranges = detectionRanges(game.config());
  const cover: SAMInfo[] = [];
  const radars = game
    .units(UnitType.Radar)
    .sort((a, b) => a.id() - b.id());
  for (const radar of radars) {
    if (!radarWorking(game, radar)) continue;
    const owner = radar.owner();
    const cues = shooters.some(
      (o) => o.smallID() === owner.smallID() || o.isFriendly(owner),
    );
    if (!cues) continue;
    const aim = radar.radarAim()!;
    cover.push({
      x: game.x(radar.tile()),
      y: game.y(radar.tile()),
      r: ranges.radar(radar.level()),
      aim: { x: game.x(aim), y: game.y(aim) },
    });
  }
  return cover;
}

function isTrajectoryEqual(
  prev: NukeTrajectoryStatic | null,
  next: NukeTrajectoryStatic,
): boolean {
  return (
    prev !== null &&
    prev.srcX === next.srcX &&
    prev.srcY === next.srcY &&
    prev.targetTile === next.targetTile &&
    prev.directionUp === next.directionUp &&
    samArraysEqual(prev.sams, next.sams)
  );
}

/** How often the sea placement mask is recomputed while held, in ticks. */
const PLACEMENT_MASK_REFRESH_TICKS = 10;

export class BuildPreviewController implements Controller {
  /** Current ghost (null when no build type is active). */
  private ghostUnit: { buildableUnit: BuildableUnit } | null = null;
  private readonly traitorMarkAllySmallIds: Set<number> = new Set();
  private readonly noMarkAllySmallIds: Set<number> = new Set();
  private readonly usedSafetyAllies: Set<number> = new Set();
  private readonly teammateIds: Set<number> = new Set();
  private readonly allyIds: Set<number> = new Set();
  private readonly mousePos = { x: 0, y: 0 };
  private lastGhostQueryAt: number = 0;
  private lastQueriedTileRef: TileRef | undefined = undefined;
  private isQueryInFlight: boolean = false;
  private pendingTileRef: TileRef | undefined | null = null;
  private querySeq: number = 0;
  private readonly pendingConfirmations: PendingConfirmation[] = [];
  private activeConfirmation: PendingConfirmation | null = null;
  private ghostGeneration = 0;
  private resolvedGhostTile: TileRef | undefined;
  private ghostResolved = false;
  private touchPreviewTile: TileRef | null = null;
  // Where in touchPreviewTile the finger was, so the ghost floats with the
  // finger as it does with the mouse rather than jumping tile to tile.
  private touchPreviewPoint: { x: number; y: number } | null = null;
  // Whether the preview last moved by a drag rather than a tap. A drag keeps
  // showing the last answer until the next arrives, as the mouse does; a tap
  // shows nothing valid until its own tile is checked.
  private touchPreviewDragged = false;
  private touchPlacementMode = false;
  // At the last sync: whether the player was alive, and whether it held a
  // nuke ghost with a silo to fire it. Losing either drops the ghost.
  private wasAlive = false;
  private hadSilo = false;

  // Buildable validation runs on the snapped tile under the cursor, but the
  // rendered icon follows the cursor at sub-tile precision so motion is
  // continuous instead of stepping tile-to-tile. cursorLoop re-emits each
  // frame with the current cursor world position.
  private lastGhostData: GhostPreviewData | null = null;

  // Static inputs for the nuke trajectory preview (source silo + threatening
  // SAMs). Recomputed in the throttled renderGhost path; cursorLoop rebuilds
  // the Bezier each frame with the live cursor position as the destination so
  // the arc tracks the cursor smoothly instead of snapping tile-to-tile.
  private nukeTrajectoryStatic: NukeTrajectoryStatic | null = null;

  /** The sea structure the placement mask is shown for, or null. */
  private placementMaskType: UnitType | null = null;
  private placementMaskTick = 0;

  // Cached state for cursorLoop idle-diffing.
  private prevGhostDataRef: GhostPreviewData | null = null;
  private prevTrajRef: NukeTrajectoryStatic | null = null;
  private lastWorldX: number | null = null;
  private lastWorldY: number | null = null;
  private renderedGhostBuffer: GhostPreviewData | null = null;

  constructor(
    private game: GameView,
    private eventBus: EventBus,
    public uiState: UIState,
    private transformHandler: TransformHandler,
    private view: MapRenderer,
    private userSettings: UserSettings,
  ) {}

  init() {
    this.eventBus.on(MouseMoveEvent, (e) => this.moveGhost(e));
    this.eventBus.on(MouseUpEvent, (e) => this.requestConfirmStructure(e));
    this.eventBus.on(TouchGhostPlacementEvent, (e) =>
      this.handleTouchPlacement(e),
    );
    this.eventBus.on(TouchGhostPlacementMoveEvent, (e) =>
      this.moveTouchPreview(e.x, e.y, true),
    );
    this.eventBus.on(TouchGhostPlacementSelectEvent, () => {
      this.touchPlacementMode = true;
      this.syncGhostState();
      this.renderGhost();
    });
    this.eventBus.on(TouchGhostPlacementDragStartEvent, (e) => {
      e.handled =
        this.touchPreviewTile === null || this.isNearTouchPreview(e.x, e.y);
    });
    this.eventBus.on(ConfirmGhostStructureEvent, (e) => {
      this.syncGhostState();
      if (this.touchPlacementMode) {
        const target = this.touchPreviewScreenPosition();
        if (target === null) {
          if (e.endsPlacement) this.removeGhostStructure();
          return;
        }
        this.requestConfirmStructure(
          new MouseUpEvent(target.x, target.y),
          e.endsPlacement,
        );
        return;
      }
      this.requestConfirmStructure(
        new MouseUpEvent(this.mousePos.x, this.mousePos.y),
        e.endsPlacement,
      );
    });

    const rafLoop = () => {
      this.cursorLoop();
      requestAnimationFrame(rafLoop);
    };
    requestAnimationFrame(rafLoop);
  }

  private resetCursorCaches(): void {
    this.lastWorldX = null;
    this.lastWorldY = null;
    this.prevGhostDataRef = null;
    this.prevTrajRef = null;
    this.renderedGhostBuffer = null;
  }

  private cursorLoop(): void {
    const ghost = this.lastGhostData;
    const traj = this.nukeTrajectoryStatic;
    if (ghost === null && traj === null) {
      this.resetCursorCaches();
      return;
    }

    const w =
      this.touchPlacementMode && this.touchPreviewTile !== null
        ? this.touchPreviewWorld(this.touchPreviewTile)
        : this.transformHandler.screenToWorldCoordinatesFloat(
            this.mousePos.x,
            this.mousePos.y,
          );
    if (!Number.isFinite(w.x) || !Number.isFinite(w.y)) {
      return;
    }

    const posChanged =
      this.lastWorldX === null ||
      this.lastWorldY === null ||
      w.x !== this.lastWorldX ||
      w.y !== this.lastWorldY;

    this.updateGhostFrame(ghost, w, posChanged);
    this.updateTrajectoryFrame(traj, w, posChanged);
    this.lastWorldX = w.x;
    this.lastWorldY = w.y;
  }

  private updateGhostFrame(
    ghost: GhostPreviewData | null,
    w: { x: number; y: number },
    posChanged: boolean,
  ): void {
    if (ghost === null) {
      this.prevGhostDataRef = null;
      this.renderedGhostBuffer = null;
      return;
    }
    if (!posChanged && ghost === this.prevGhostDataRef) return;
    let buf = this.renderedGhostBuffer;
    if (ghost !== this.prevGhostDataRef || buf === null) {
      buf = { ...ghost };
      this.renderedGhostBuffer = buf;
    }
    buf.tileX = ghost.snapToPlacement ? ghost.tileX : w.x - 0.5;
    buf.tileY = ghost.snapToPlacement ? ghost.tileY : w.y - 0.5;
    const follows =
      !ghost.snapToPlacement &&
      !(ghost.canUpgrade && ghost.upgradeTargetTile !== null);
    buf.radiusTileX = follows ? w.x - 0.5 : ghost.radiusTileX;
    buf.radiusTileY = follows ? w.y - 0.5 : ghost.radiusTileY;
    this.view.updateGhostPreview(buf);
    this.prevGhostDataRef = ghost;
  }

  private updateTrajectoryFrame(
    traj: NukeTrajectoryStatic | null,
    w: { x: number; y: number },
    posChanged: boolean,
  ): void {
    if (traj === null) {
      this.prevTrajRef = null;
      return;
    }
    if (!posChanged && traj === this.prevTrajRef) return;
    const data =
      this.globeTrack() !== null
        ? buildGlobeNukeTrajectory(
            this.globeTrack()!,
            traj.srcX,
            traj.srcY,
            w.x - 0.5,
            w.y - 0.5,
            traj.sams,
          )
        : buildNukeTrajectory(
            traj.srcX,
            traj.srcY,
            w.x - 0.5,
            w.y - 0.5,
            this.game.height(),
            traj.directionUp,
            traj.sams,
          );
    const tx = Math.floor(w.x);
    const ty = Math.floor(w.y);
    if (
      this.game.isValidCoord(tx, ty) &&
      this.game.isImpassable(this.game.ref(tx, ty))
    ) {
      data.tSamIntercept = Math.min(data.tSamIntercept, T_BLOCKED_DST);
    }
    this.view.updateNukeTrajectory(data);
    this.prevTrajRef = traj;
  }

  private track: GlobeTrack | null | undefined;
  /** What the orbit preview shows (type, complex, target); null when off. */
  private orbitPreviewKey: string | null = null;

  /** The globe's track geometry, or null on a flat map. */
  private globeTrack(): GlobeTrack | null {
    if (this.track === undefined) {
      const n = this.game.cubeFaceSize?.() ?? 0;
      this.track = n > 0 ? new GlobeTrack(new CubeProjection(n)) : null;
    }
    return this.track;
  }

  private getTileForCoordinates(x: number, y: number): TileRef | undefined {
    const tile = this.transformHandler.screenToWorldCoordinates(x, y);
    if (!this.game.isValidCoord(tile.x, tile.y)) {
      return undefined;
    }
    return this.game.ref(tile.x, tile.y);
  }

  private getHoveredTile(): TileRef | undefined {
    return this.getTileForCoordinates(this.mousePos.x, this.mousePos.y);
  }

  private getTileForEvent(e: MouseUpEvent): TileRef | undefined {
    return this.getTileForCoordinates(e.x, e.y);
  }

  tick() {
    // Re-query buildables periodically (world state can change — tiles may
    // become buildable as troops/territory move).
    this.syncGhostState();
    if (!this.isQueryInFlight) {
      this.renderGhost();
    }
    this.updatePlacementMask();
  }

  /**
   * While an oil rig or hydrophone is held, tint the sea where it may go.
   * Computed when it is picked and every PLACEMENT_MASK_REFRESH_TICKS after,
   * as borders and structures change; cleared when it is put down.
   */
  private updatePlacementMask(): void {
    const type = this.uiState.ghostStructure;
    const me = this.game.myPlayer();
    const sea = type !== null && SeaStructures.has(type) && me !== null;
    if (!sea) {
      if (this.placementMaskType !== null) {
        this.placementMaskType = null;
        this.view.setPlacementMask(null);
      }
      return;
    }
    const tick = this.game.ticks();
    if (
      this.placementMaskType === type &&
      tick - this.placementMaskTick < PLACEMENT_MASK_REFRESH_TICKS
    ) {
      return;
    }
    this.placementMaskType = type;
    this.placementMaskTick = tick;
    const config = this.game.config();
    const structures = this.game
      .units(...Structures.types)
      .map((u) => u.tile());
    this.view.setPlacementMask(
      seaPlacementMask(
        this.game,
        me.smallID(),
        structures,
        config.seaStructureMaxCoastDistance(),
        config.structureMinDist(),
        // An oil rig reaches out from my oil rigs too.
        type === UnitType.OilRig
          ? me
              .units(UnitType.OilRig)
              .filter((u) => u.isActive())
              .map((u) => u.tile())
          : [],
      ),
    );
  }

  /**
   * Reconcile our internal ghost state with uiState.ghostStructure. Other
   * UI bits (build menu, key bindings) toggle uiState; we mirror it here.
   * @returns true when synchronization clears a ghost selection.
   */
  private syncGhostState(): boolean {
    // Dying, or losing the last silo while aiming a nuke, drops the ghost
    // held at that moment. It would stay forever otherwise: on touch every
    // map tap is routed to it and a nuke never cancels on an invalid tap, so
    // the radial menu is unreachable. A ghost picked afterwards by hotkey (a
    // dead player, a spectator, or a player planning before building a silo)
    // stays: it can't build, it just shows SAM ranges and the nuke radius.
    const myPlayer = this.game.myPlayer();
    const alive = myPlayer?.isAlive() === true;
    const died = this.wasAlive && !alive;
    this.wasAlive = alive;
    const target = this.uiState.ghostStructure;
    const ghostType = target ?? this.ghostUnit?.buildableUnit.type;
    const needsSilo = requiresMissileSilo(ghostType);
    const hasSilo = (myPlayer?.units(UnitType.MissileSilo).length ?? 0) > 0;
    const lostSilo = needsSilo && this.hadSilo && !hasSilo;
    this.hadSilo = hasSilo;
    if (died || lostSilo) {
      this.removeGhostStructure();
      return true;
    }
    if (this.ghostUnit) {
      if (target === null) {
        this.removeGhostStructure();
        return true;
      } else if (target !== this.ghostUnit.buildableUnit.type) {
        const touchPreviewTile = this.touchPlacementMode
          ? this.touchPreviewTile
          : null;
        this.clearGhostStructure();
        this.createGhostStructure(target);
        if (this.ghostUnit && touchPreviewTile !== null) {
          this.touchPreviewTile = touchPreviewTile;
          this.renderGhost();
        }
      }
    } else if (target !== null) {
      this.createGhostStructure(target);
    }
    return false;
  }

  private checkRangeWarning(tileRef: TileRef | undefined): RangeWarning {
    if (tileRef === undefined || !this.ghostUnit) return "none";
    const myPlayer = this.game.myPlayer();
    const nukeType = this.ghostUnit.buildableUnit.type;
    if (
      !myPlayer ||
      (nukeType !== UnitType.AtomBomb && nukeType !== UnitType.HydrogenBomb)
    ) {
      return "none";
    }
    // Nuking any ally breaks the alliance, but only betraying a connected,
    // non-traitor ally marks us a traitor (GameImpl.breakAlliance).
    this.traitorMarkAllySmallIds.clear();
    this.noMarkAllySmallIds.clear();
    for (const ally of myPlayer.allies()) {
      if (ally.isTraitor() || ally.isDisconnected()) {
        this.noMarkAllySmallIds.add(ally.smallID());
      } else {
        this.traitorMarkAllySmallIds.add(ally.smallID());
      }
    }
    const magnitude = this.game.config().nukeMagnitudes(nukeType);
    const threshold = this.game.config().nukeAllianceBreakThreshold(nukeType);
    if (
      wouldNukeBreakAlliance({
        game: this.game,
        targetTile: tileRef,
        magnitude,
        allySmallIds: this.traitorMarkAllySmallIds,
        threshold,
      })
    ) {
      return "traitor";
    }
    if (
      wouldNukeBreakAlliance({
        game: this.game,
        targetTile: tileRef,
        magnitude,
        allySmallIds: this.noMarkAllySmallIds,
        threshold,
      })
    ) {
      return "breaksAlliance";
    }
    return "none";
  }

  private resolveGhostTarget(
    targetX = this.mousePos.x,
    targetY = this.mousePos.y,
  ): {
    tileRef: TileRef | undefined;
    trajectoryTileRef: TileRef | undefined;
    rangeWarning: RangeWarning;
  } {
    let tileRef: TileRef | undefined;
    let trajectoryTileRef: TileRef | undefined;
    // Touch previews stay anchored to their selected map tile while the pointer moves.
    const tile =
      this.touchPlacementMode && this.touchPreviewTile !== null
        ? {
            x: this.game.x(this.touchPreviewTile),
            y: this.game.y(this.touchPreviewTile),
          }
        : this.transformHandler.screenToWorldCoordinates(targetX, targetY);
    if (this.game.isValidCoord(tile.x, tile.y)) {
      tileRef = this.game.ref(tile.x, tile.y);
      trajectoryTileRef = tileRef;
      const impassable = this.game.isImpassable
        ? this.game.isImpassable(tileRef)
        : false;
      if (impassable) {
        tileRef = undefined;
      }
    }
    const rangeWarning = this.checkRangeWarning(tileRef);
    return { tileRef, trajectoryTileRef, rangeWarning };
  }

  private handleBuildablesResponse(
    buildables: BuildableUnit[],
    tileRef: TileRef | undefined,
    rangeWarning: RangeWarning,
    trajectoryTileRef: TileRef | undefined,
  ): void {
    if (!this.ghostUnit) {
      this.emitGhostPreview(tileRef, rangeWarning, trajectoryTileRef);
      return;
    }

    const unit = buildables.find(
      (u) => u.type === this.ghostUnit!.buildableUnit.type,
    );
    if (!unit) {
      Object.assign(this.ghostUnit.buildableUnit, {
        canBuild: false,
        canUpgrade: false,
      });
      this.emitGhostPreview(tileRef, rangeWarning, trajectoryTileRef);
      return;
    }

    this.ghostUnit.buildableUnit = unit;

    this.emitGhostPreview(tileRef, rangeWarning, trajectoryTileRef);
  }

  private onQueryFinished(seq: number): void {
    if (seq !== this.querySeq) return;
    this.isQueryInFlight = false;
    if (this.pendingTileRef !== null) {
      const nextTile = this.pendingTileRef;
      this.pendingTileRef = null;
      if (nextTile !== this.lastQueriedTileRef) {
        this.renderGhost();
      }
    }
  }

  private dispatchBuildablesQuery(
    seq: number,
    tileRef: TileRef | undefined,
    rangeWarning: RangeWarning,
    trajectoryTileRef: TileRef | undefined,
  ): void {
    const ghost = this.ghostUnit;
    const myPlayer = this.game?.myPlayer();
    if (!ghost) {
      this.isQueryInFlight = false;
      return;
    }

    const preventStacking = !!this.uiState.preventStacking;
    // A spectator has nothing to query: its ghost only previews ranges.
    const promise = myPlayer?.buildables
      ? myPlayer.buildables(
          tileRef,
          [ghost.buildableUnit.type],
          preventStacking,
        )
      : null;

    if (!promise) {
      this.isQueryInFlight = false;
      this.emitGhostPreview(tileRef, rangeWarning, trajectoryTileRef);
      return;
    }

    const queriedTouchPreview = this.touchPreviewTile;
    promise
      .then((b) => {
        if (
          queriedTouchPreview !== this.touchPreviewTile &&
          !this.touchPreviewDragged
        ) {
          return;
        }
        if (this.ghostUnit !== ghost || seq !== this.querySeq) {
          return;
        }
        if (this.uiState.ghostStructure !== ghost.buildableUnit.type) {
          this.syncGhostState();
          return;
        }
        this.isQueryInFlight = false;
        if (preventStacking !== !!this.uiState.preventStacking) {
          this.lastGhostQueryAt = -Infinity;
          this.renderGhost();
          return;
        }
        this.ghostResolved = true;
        this.resolvedGhostTile = tileRef;
        this.handleBuildablesResponse(
          b,
          tileRef,
          rangeWarning,
          trajectoryTileRef,
        );
      })
      .catch((err) => {
        if (this.ghostUnit !== ghost || seq !== this.querySeq) return;
        console.error("Failed to query buildables:", err);
      })
      .finally(() => this.onQueryFinished(seq));
  }

  renderGhost(): void {
    if (!this.ghostUnit) {
      return;
    }

    if (this.touchPlacementMode && this.touchPreviewTile === null) {
      if (this.isQueryInFlight) {
        this.querySeq++;
        this.isQueryInFlight = false;
        this.pendingTileRef = null;
        this.lastQueriedTileRef = undefined;
      }
      this.ghostResolved = false;
      this.resolvedGhostTile = undefined;
      this.lastGhostData = null;
      this.setCoverGhost(null);
      this.view.updateGhostPreview(null);
      this.clearNukeTrajectory();
      this.clearOrbitPreview();
      return;
    }

    if (this.isQueryInFlight) return;

    this.isQueryInFlight = true;
    const { tileRef, trajectoryTileRef, rangeWarning } =
      this.resolveGhostTarget();
    this.lastQueriedTileRef = tileRef;

    const seq = ++this.querySeq;
    this.dispatchBuildablesQuery(seq, tileRef, rangeWarning, trajectoryTileRef);
  }

  /**
   * Push a GhostPreviewData snapshot to the WebGL view (StructurePass /
   * RangeCirclePass / RailroadPass / CrosshairPass all read it). null when
   * the ghost can't be placed. smoothLoop interpolates displayed position
   * toward the target tile each frame.
   */
  private emitGhostPreview(
    tileRef: TileRef | undefined,
    rangeWarning: RangeWarning,
    trajectoryTileRef: TileRef | undefined,
  ): void {
    const data = this.buildGhostPreviewData(tileRef, rangeWarning);
    if (data === null) {
      this.lastGhostData = null;
      this.setCoverGhost(null);
      this.prevGhostDataRef = null;
      this.renderedGhostBuffer = null;
      this.view.updateGhostPreview(null);
    } else {
      this.lastGhostData = data;
      this.setCoverGhost(data);
    }
    // The trajectory target is tracked separately from the ghost tile:
    // impassable terrain voids the ghost but still gets a trajectory arc.
    this.updateNukeTrajectoryPreview(trajectoryTileRef);
    this.updateOrbitPreview(trajectoryTileRef);
  }

  /**
   * For a Satellite ghost on a globe, push the orbit it would fly: from the
   * launch complex the engine would pick (PlayerImpl.orbitalSpawn: my
   * nearest finished complex with a pad free) toward the cursor. For a
   * RodFromGod ghost, the drop: the band of the satellite that would drop
   * it, and its path down onto the cursor. Cleared otherwise, or when
   * nothing can launch.
   */
  private updateOrbitPreview(tileRef: TileRef | undefined): void {
    const type = this.ghostUnit?.buildableUnit.type;
    const myPlayer = this.game.myPlayer();
    const n = this.game.cubeFaceSize?.() ?? 0;
    if (
      (type !== UnitType.Satellite && type !== UnitType.RodFromGod) ||
      tileRef === undefined ||
      myPlayer === null ||
      n <= 0
    ) {
      this.clearOrbitPreview();
      return;
    }
    if (type === UnitType.RodFromGod) {
      this.updateRodPreview(myPlayer, tileRef);
      return;
    }
    const complex = findLaunchComplex(myPlayer, this.game, tileRef);
    if (complex === null) {
      this.clearOrbitPreview();
      return;
    }
    // Radar cover hostile SAMs fire into on its way up: any SAM not
    // friendly to me fires at a climbing craft its side's radars see.
    this.populateAlliesAndTeammates(myPlayer);
    const sams = collectThreateningCover(
      this.game,
      myPlayer,
      this.teammateIds,
      this.allyIds,
      EMPTY_ID_SET,
    );
    const key = `${type}:${complex}:${tileRef}:${sams
      .map((m) => `${m.x},${m.y},${m.r}`)
      .join(";")}`;
    if (key === this.orbitPreviewKey) return;
    const ring = greatCircleTiles({ cubeFaceSize: () => n }, complex, tileRef);
    if (ring.length < 3) {
      this.clearOrbitPreview();
      return;
    }
    this.orbitPreviewKey = key;
    this.view.updateOrbitPreview({ ring, unitType: type, sams });
  }

  private updateRodPreview(
    myPlayer: NonNullable<ReturnType<GameView["myPlayer"]>>,
    target: TileRef,
  ): void {
    const loaded = loadedSatellites(myPlayer, this.game);
    if (loaded.length === 0) {
      this.clearOrbitPreview();
      return;
    }
    const sat = findRodSatellite(this.game, target, loaded);
    // The satellite moves every tick, so the path is redrawn as it does;
    // the bands change as satellites drop and load rods.
    const key = `rod:${loaded.map((s) => s.id).join(",")}:${
      sat === null ? "-" : `${sat.id}:${sat.at}:${target}`
    }`;
    if (key === this.orbitPreviewKey) return;
    this.orbitPreviewKey = key;
    this.view.updateOrbitPreview({
      ring: sat?.ring ?? [],
      unitType: UnitType.RodFromGod,
      sams: [],
      strike:
        sat === null
          ? undefined
          : {
              at: sat.at,
              ahead: sat.ahead,
              target,
              lead: this.game.config().rodDeorbitLead(),
            },
      // Everywhere a rod can be fired at now, highlighted while it's held.
      reach: loaded.map((s) => s.ring),
    });
  }

  private clearOrbitPreview(): void {
    if (this.orbitPreviewKey === null) return;
    this.orbitPreviewKey = null;
    this.view.updateOrbitPreview(null);
  }

  /**
   * For AtomBomb / HydrogenBomb ghosts, push the Bezier trajectory preview
   * (closest player-owned silo → target, accounting for non-allied SAMs).
   * Cleared whenever the ghost isn't a nuke, has no target, or the player
   * has no silos. Unlike the ghost icon, the trajectory also renders when
   * hovering impassable terrain (cursorLoop adds the blocked X there).
   */
  private canShowNukeTrajectory(tileRef: TileRef | undefined): boolean {
    if (!this.ghostUnit || tileRef === undefined) return false;
    const type = this.ghostUnit.buildableUnit.type;
    return type === UnitType.AtomBomb || type === UnitType.HydrogenBomb;
  }

  private buildTrajectoryStatic(
    myPlayer: NonNullable<ReturnType<GameView["myPlayer"]>>,
    bestSilo: NonNullable<ReturnType<typeof findBestSilo>>,
    tileRef: TileRef,
  ): NukeTrajectoryStatic {
    this.populateAlliesAndTeammates(myPlayer);
    const type = this.ghostUnit!.buildableUnit.type;
    const betrayedIds = this.getBetrayedAllianceIds(type, tileRef);
    const sams = collectThreateningCover(
      this.game,
      myPlayer,
      this.teammateIds,
      this.allyIds,
      betrayedIds,
    );
    return {
      srcX: this.game.x(bestSilo.tile()),
      srcY: this.game.y(bestSilo.tile()),
      targetTile: tileRef,
      directionUp: this.uiState.rocketDirectionUp,
      sams,
    };
  }

  private updateNukeTrajectoryPreview(tileRef: TileRef | undefined): void {
    const myPlayer = this.game.myPlayer();
    if (!this.canShowNukeTrajectory(tileRef) || !myPlayer) {
      this.clearNukeTrajectory();
      return;
    }
    const bestSilo = findBestSilo(
      myPlayer,
      this.game,
      tileRef!,
      this.ghostUnit!.buildableUnit.type,
    );
    if (!bestSilo) {
      this.clearNukeTrajectory();
      return;
    }
    const next = this.buildTrajectoryStatic(myPlayer, bestSilo, tileRef!);
    if (!isTrajectoryEqual(this.nukeTrajectoryStatic, next)) {
      this.nukeTrajectoryStatic = next;
    }
  }

  private populateAlliesAndTeammates(
    myPlayer: NonNullable<ReturnType<GameView["myPlayer"]>>,
  ): void {
    this.teammateIds.clear();
    for (const p of this.game.players()) {
      if (myPlayer.isOnSameTeam(p)) this.teammateIds.add(p.smallID());
    }
    this.allyIds.clear();
    for (const a of myPlayer.allies()) this.allyIds.add(a.smallID());
  }

  private getBetrayedAllianceIds(
    unitType: UnitType,
    targetTile: TileRef,
  ): ReadonlySet<number> {
    if (this.allyIds.size === 0) return EMPTY_ID_SET;
    return listNukeBreakAlliance({
      game: this.game,
      targetTile,
      magnitude: this.game.config().nukeMagnitudes(unitType),
      threshold: this.game.config().nukeAllianceBreakThreshold(unitType),
    });
  }

  private clearNukeTrajectory(): void {
    this.nukeTrajectoryStatic = null;
    this.prevTrajRef = null;
    this.view.updateNukeTrajectory(null);
  }

  private resolveGhostRangeRadius(u: BuildableUnit, at: TileRef): number {
    switch (u.type) {
      case UnitType.Radar: {
        const level = this.resolveGhostRangeLevel(u) ?? 1;
        return this.game.config().radarRange(level);
      }
      case UnitType.Hydrophone:
        // How far off it hears submarines.
        return this.game.config().hydrophoneRange();
      case UnitType.AtomBomb:
      case UnitType.HydrogenBomb:
        return this.game.config().nukeMagnitudes(u.type).outer;
      case UnitType.RodFromGod:
        return this.game.config().rodMagnitude().outer;
      case UnitType.Factory:
        return this.game.config().trainStationMaxRange();
      case UnitType.DefensePost: {
        const level = this.resolveGhostRangeLevel(u) ?? 1;
        return this.game.config().defensePostRange(level);
      }
      default:
        return 0;
    }
  }

  // With snapping on, a new structure's preview sits on the tile it will
  // actually be built on (the sim moves it off nearby buildings) instead of
  // under the cursor.
  private resolveGhostPlacement(
    u: BuildableUnit,
    tileRef: TileRef,
  ): { placementTile: TileRef; snapToPlacement: boolean } {
    const placementTile =
      this.userSettings?.snapBuildPreview?.() &&
      u.canUpgrade === false &&
      Structures.has(u.type) &&
      u.canBuild !== false
        ? u.canBuild
        : tileRef;
    return { placementTile, snapToPlacement: placementTile !== tileRef };
  }

  private resolveGhostAffordability(
    myPlayer: ReturnType<GameView["myPlayer"]>,
    u: BuildableUnit,
  ): { cost: number; multiplier: number; canAfford: boolean } {
    const isNuke = u.type === UnitType.AtomBomb;
    const multiplier =
      u.canUpgrade !== false || isNuke
        ? (this.uiState.upgradeMultiplier ?? 1)
        : 1;
    const cost = bulkCost(u, multiplier);
    // Spectators and dead players only preview: nothing is affordable.
    if (!myPlayer?.isAlive()) {
      return { cost: Number(cost), multiplier, canAfford: false };
    }
    let canAfford = myPlayer.gold() >= cost;
    if (isNuke) {
      canAfford &&= myPlayer.readyMissileCount() >= multiplier;
    }
    return { cost: Number(cost), multiplier, canAfford };
  }

  private resolveGhostRadiusCenter(
    placementTile: TileRef,
    rangeRadius: number,
    canUpgrade: boolean,
    upgradeTargetTile: number | null,
  ): { radiusTileX: number; radiusTileY: number } {
    if (rangeRadius > 0 && canUpgrade && upgradeTargetTile !== null) {
      return {
        radiusTileX: this.game.x(upgradeTargetTile),
        radiusTileY: this.game.y(upgradeTargetTile),
      };
    }
    return {
      radiusTileX: this.game.x(placementTile),
      radiusTileY: this.game.y(placementTile),
    };
  }

  private buildGhostPreviewData(
    tileRef: TileRef | undefined,
    rangeWarning: RangeWarning,
  ): GhostPreviewData | null {
    if (!this.ghostUnit || tileRef === undefined) return null;
    const myPlayer = this.game.myPlayer();

    const u = this.effectiveBuildableUnit();
    if (!u) return null;
    const { placementTile, snapToPlacement } = this.resolveGhostPlacement(
      u,
      tileRef,
    );
    const upgradeTargetTile =
      u.canUpgrade !== false
        ? (this.game.unit(u.canUpgrade)?.tile() ?? null)
        : null;
    const rangeRadius = this.resolveGhostRangeRadius(
      u,
      upgradeTargetTile ?? placementTile,
    );
    const { radiusTileX, radiusTileY } = this.resolveGhostRadiusCenter(
      placementTile,
      rangeRadius,
      u.canUpgrade !== false,
      upgradeTargetTile,
    );
    const { cost, multiplier, canAfford } = this.resolveGhostAffordability(
      myPlayer,
      u,
    );

    const next: GhostPreviewData = {
      ghostType: u.type,
      tileX: this.game.x(placementTile),
      tileY: this.game.y(placementTile),
      snapToPlacement,
      radiusTileX,
      radiusTileY,
      canBuild: u.canBuild !== false,
      canUpgrade: u.canUpgrade !== false,
      cost,
      multiplier,
      showCost: this.userSettings.cursorCostLabel(),
      canAfford,
      ghostRailPaths: u.canUpgrade === false ? u.ghostRailPaths : [],
      overlappingRailroads:
        u.canUpgrade === false ? u.overlappingRailroads : [],
      // A spectator's ghost takes the same 0 id as the renderer's local player.
      ownerID: myPlayer?.smallID() ?? 0,
      upgradeTargetTile,
      rangeRadius,
      rangeWarning,
      radarAim: this.resolveGhostRadarAim(u, upgradeTargetTile, placementTile),
    };

    if (
      this.lastGhostData !== null &&
      isGhostDataEqual(this.lastGhostData, next)
    ) {
      return this.lastGhostData;
    }
    return next;
  }

  private coverGhostKey = "";

  /**
   * Tells SamNetworkController about the SAM or radar being placed (or the
   * radar being upgraded), to draw it in the network it would join.
   */
  private setCoverGhost(data: GhostPreviewData | null): void {
    let ghost: CoverGhostEvent["ghost"] = null;
    if (data !== null && data.canBuild !== false) {
      const tile =
        data.upgradeTargetTile ?? this.game.ref(data.tileX, data.tileY);
      if (data.ghostType === UnitType.SAMLauncher && !data.canUpgrade) {
        ghost = { type: UnitType.SAMLauncher, tile, aim: null, level: 1 };
      } else if (data.ghostType === UnitType.Radar && data.radarAim) {
        const upgraded = data.canUpgrade
          ? this.game
              .units(UnitType.Radar)
              .find((u) => u.tile() === data.upgradeTargetTile)
          : undefined;
        ghost = {
          type: UnitType.Radar,
          tile,
          aim: data.radarAim,
          level: (upgraded?.level() ?? 0) + 1,
        };
      }
    }
    const key =
      ghost === null
        ? ""
        : `${ghost.type}/${ghost.tile}/${ghost.aim}/${ghost.level}`;
    if (key === this.coverGhostKey) return;
    this.coverGhostKey = key;
    this.eventBus.emit(new CoverGhostEvent(ghost));
  }

  /**
   * Where a radar would face: an upgraded one keeps its aim; a new one faces
   * outward from my land, as RadarExecution aims it once built.
   */
  private resolveGhostRadarAim(
    u: BuildableUnit,
    upgradeTargetTile: TileRef | null,
    placementTile: TileRef,
  ): number | null {
    if (u.type !== UnitType.Radar) return null;
    if (u.canUpgrade !== false) {
      const aim = this.game.unit(u.canUpgrade)?.radarAim();
      if (aim !== undefined) return aim;
    }
    const me = this.game.myPlayer();
    if (me === null) return null;
    return outwardAim(
      this.game,
      me.smallID(),
      upgradeTargetTile ?? placementTile,
    );
  }

  private effectiveBuildableUnit(
    preventStacking = this.uiState.preventStacking,
    buildableUnit: BuildableUnit | null = this.ghostUnit?.buildableUnit ?? null,
  ): BuildableUnit | null {
    if (!buildableUnit) return null;
    return preventStacking
      ? { ...buildableUnit, canUpgrade: false, upgradeCosts: undefined }
      : buildableUnit;
  }

  private isGhostReadyForConfirm(
    preventStacking = this.uiState.preventStacking,
  ): boolean {
    const unit = this.effectiveBuildableUnit(preventStacking);
    return unit !== null && this.isBuildableUnitReady(unit, !!preventStacking);
  }

  private requestConfirmStructure(
    e: MouseUpEvent,
    endsPlacement = false,
  ): void {
    this.syncGhostState();
    if (!this.ghostUnit) return;
    const ghostType = this.ghostUnit.buildableUnit.type;
    this.mousePos.x = e.x;
    this.mousePos.y = e.y;
    const position = this.transformHandler.screenToWorldCoordinates(e.x, e.y);
    // A release just outside the map has no tile to validate or build on.
    if (!this.game.isValidCoord(position.x, position.y)) {
      if (endsPlacement) this.removeGhostStructure();
      return;
    }
    const tile = this.game.ref(position.x, position.y);
    if (this.game.isImpassable && this.game.isImpassable(tile)) {
      if (endsPlacement) this.removeGhostStructure();
      return;
    }
    const preventStacking = !!this.uiState.preventStacking;
    if (
      this.pendingConfirmations.length === 0 &&
      this.ghostResolved &&
      this.resolvedGhostTile === tile
    ) {
      const unit = this.effectiveBuildableUnit(preventStacking);
      if (unit && this.isGhostReadyForConfirm(preventStacking)) {
        this.createStructure(tile, preventStacking, unit, endsPlacement);
      } else if (endsPlacement) {
        this.removeGhostStructure();
      }
      return;
    }
    this.pendingConfirmations.push({
      tile,
      ghostType,
      preventStacking,
      ghostGeneration: this.ghostGeneration,
      endsPlacement,
    });
    this.processPendingConfirmations();
  }

  private processPendingConfirmations(): void {
    if (this.activeConfirmation !== null) return;
    while (
      this.pendingConfirmations[0] &&
      !this.isCurrentConfirmation(this.pendingConfirmations[0])
    ) {
      this.pendingConfirmations.shift();
    }
    const confirmation = this.pendingConfirmations[0];
    if (!confirmation) return;

    const player = this.game.myPlayer();
    if (!player?.buildables) {
      // A spectator can't build: drop the queue, and the preview with it
      // when the tap was meant to end placement.
      this.pendingConfirmations.length = 0;
      if (confirmation.endsPlacement) this.removeGhostStructure();
      return;
    }

    this.activeConfirmation = confirmation;
    let query: Promise<BuildableUnit[]>;
    try {
      query = player.buildables(
        confirmation.tile,
        [confirmation.ghostType],
        confirmation.preventStacking,
      );
    } catch (error) {
      this.discardConfirmationBatch(confirmation);
      this.activeConfirmation = null;
      console.error("Failed to query buildables for confirmation:", error);
      void Promise.resolve().then(() => this.processPendingConfirmations());
      return;
    }

    query
      .then((buildables) => {
        if (this.activeConfirmation !== confirmation) return;
        if (!this.isCurrentConfirmation(confirmation)) {
          this.syncGhostState();
          return;
        }

        const unit = buildables.find(
          (candidate) => candidate.type === confirmation.ghostType,
        );
        const batchSize = this.confirmationBatchSize(confirmation);
        if (
          !unit ||
          !this.isBuildableUnitReady(unit, confirmation.preventStacking)
        ) {
          this.pendingConfirmations.splice(0, batchSize);
          if (confirmation.endsPlacement) {
            this.removeGhostStructure();
          }
          return;
        }

        for (let i = 0; i < batchSize; i++) {
          if (
            this.activeConfirmation !== confirmation ||
            !this.isCurrentConfirmation(confirmation)
          ) {
            return;
          }
          this.pendingConfirmations.shift();
          this.createStructure(
            confirmation.tile,
            confirmation.preventStacking,
            unit,
            confirmation.endsPlacement,
          );
        }
      })
      .catch((error) => {
        if (this.activeConfirmation !== confirmation) return;
        this.discardConfirmationBatch(confirmation);
        console.error("Failed to query buildables for confirmation:", error);
      })
      .finally(() => {
        if (this.activeConfirmation !== confirmation) return;
        this.activeConfirmation = null;
        this.processPendingConfirmations();
      });
  }

  private isCurrentConfirmation(confirmation: PendingConfirmation): boolean {
    return (
      confirmation.ghostGeneration === this.ghostGeneration &&
      this.uiState.ghostStructure === confirmation.ghostType &&
      this.ghostUnit?.buildableUnit.type === confirmation.ghostType
    );
  }

  private confirmationBatchSize(confirmation: PendingConfirmation): number {
    let size = 0;
    for (const pending of this.pendingConfirmations) {
      if (
        pending.tile !== confirmation.tile ||
        pending.ghostType !== confirmation.ghostType ||
        pending.preventStacking !== confirmation.preventStacking ||
        pending.ghostGeneration !== confirmation.ghostGeneration ||
        pending.endsPlacement !== confirmation.endsPlacement
      ) {
        break;
      }
      size++;
    }
    return size;
  }

  private discardConfirmationBatch(confirmation: PendingConfirmation): void {
    this.pendingConfirmations.splice(
      0,
      this.confirmationBatchSize(confirmation),
    );
  }

  private isBuildableUnitReady(
    unit: BuildableUnit,
    preventStacking: boolean,
  ): boolean {
    return (
      unit.canBuild !== false || (!preventStacking && unit.canUpgrade !== false)
    );
  }

  private createStructure(
    targetTile: TileRef,
    preventStacking = this.uiState.preventStacking,
    validatedUnit?: BuildableUnit,
    endsPlacement = false,
  ) {
    const unit = this.effectiveBuildableUnit(preventStacking, validatedUnit);
    if (!unit || (unit.canBuild === false && unit.canUpgrade === false)) return;
    if (unit.canUpgrade !== false) {
      this.eventBus.emit(
        new SendUpgradeStructureIntentEvent(
          unit.canUpgrade,
          unit.type,
          this.uiState.upgradeMultiplier || 1,
        ),
      );
      // The pick stays armed until Escape, like a new build.
      if (endsPlacement) this.removeGhostStructure();
    } else if (unit.canBuild !== false) {
      const unitType = unit.type;

      if (this.shouldBlockRecentAllyNuke(targetTile, unitType)) {
        if (endsPlacement) this.removeGhostStructure();
        return;
      }

      const isNuke = unitType === UnitType.AtomBomb;
      const rocketDirectionUp =
        unitType === UnitType.AtomBomb || unitType === UnitType.HydrogenBomb
          ? this.uiState.rocketDirectionUp
          : undefined;
      this.eventBus.emit(
        new BuildUnitIntentEvent(
          unitType,
          targetTile,
          rocketDirectionUp,
          isNuke ? this.uiState.upgradeMultiplier || 1 : undefined,
          unitType === UnitType.Paratrooper
            ? this.paratrooperTroops()
            : undefined,
        ),
      );
      // Every pick stays armed for the next one until Escape (or a right
      // click); a touch drag from the bar ends with its one placement.
      if (endsPlacement) this.removeGhostStructure();
    } else {
      this.removeGhostStructure();
    }
  }

  /** Paratroopers take the attack ratio's share of my troops, as an attack does. */
  private paratrooperTroops(): number | undefined {
    const me = this.game.myPlayer();
    if (me === null) return undefined;
    return Math.floor(me.troops() * this.uiState.attackRatio);
  }

  private shouldBlockRecentAllyNuke(
    tile: TileRef,
    unitType: UnitType,
  ): boolean {
    const duration = this.userSettings.nukeAllianceSafetyDuration();
    if (
      duration <= 0 ||
      (unitType !== UnitType.AtomBomb &&
        unitType !== UnitType.HydrogenBomb &&
        unitType !== UnitType.MIRV)
    ) {
      return false;
    }

    const alliances = this.game.myPlayer()?.alliances();
    if (!alliances?.length) return false;

    const currentTick = this.game.ticks();
    const freshAllies = new Map<number, number>();
    for (const a of alliances) {
      if (
        !this.usedSafetyAllies.has(a.id) &&
        currentTick - a.createdAt <= duration
      ) {
        freshAllies.set(this.game.player(a.other).smallID(), a.id);
      }
    }
    if (freshAllies.size === 0) return false;

    const broken =
      unitType === UnitType.MIRV
        ? [this.game.ownerID(tile)]
        : listNukeBreakAlliance({
            game: this.game,
            targetTile: tile,
            magnitude: this.game.config().nukeMagnitudes(unitType),
            threshold: this.game.config().nukeAllianceBreakThreshold(unitType),
          });

    let blocked = false;
    for (const smallId of broken) {
      const allianceId = freshAllies.get(smallId);
      if (allianceId !== undefined) {
        this.usedSafetyAllies.add(allianceId);
        blocked = true;
      }
    }

    if (blocked) {
      this.view.triggerBlockedFlash(
        this.game.x(tile) + 0.5,
        this.game.y(tile) + 0.5,
      );
    }
    return blocked;
  }

  private moveGhost(e: MouseMoveEvent): void {
    this.touchPlacementMode = false;
    this.touchPreviewTile = null;
    this.mousePos.x = e.x;
    this.mousePos.y = e.y;
    this.syncGhostState();
    if (!this.ghostUnit) return;

    const currentTile = this.getHoveredTile();
    if (currentTile !== this.lastQueriedTileRef) {
      if (!this.isQueryInFlight) {
        this.lastQueriedTileRef = currentTile;
        this.pendingTileRef = null;
        this.renderGhost();
      } else {
        this.pendingTileRef = currentTile;
      }
    } else if (this.isQueryInFlight && this.pendingTileRef !== null) {
      this.pendingTileRef = null;
    }
  }

  private handleTouchPlacement(e: TouchGhostPlacementEvent): void {
    this.touchPlacementMode = true;
    if (this.syncGhostState()) return;
    if (this.touchPreviewTile !== null && this.isNearTouchPreview(e.x, e.y)) {
      const preview = this.touchPreviewScreenPosition();
      if (preview !== null) {
        // A tap on an invalid structure drops it; nukes and boats stay.
        this.requestConfirmStructure(
          new MouseUpEvent(preview.x, preview.y),
          this.ghostUnit !== null &&
            Structures.has(this.ghostUnit.buildableUnit.type),
        );
      }
      return;
    }

    this.moveTouchPreview(e.x, e.y);
  }

  private moveTouchPreview(x: number, y: number, dragged = false): void {
    this.touchPlacementMode = true;
    this.touchPreviewDragged = dragged;
    if (this.syncGhostState()) return;
    if (!this.ghostUnit) {
      this.touchPlacementMode = false;
      return;
    }
    const point = this.transformHandler.screenToWorldCoordinatesFloat(x, y);
    const tile = { x: Math.floor(point.x), y: Math.floor(point.y) };
    if (!this.game.isValidCoord(tile.x, tile.y)) {
      // A drag past the map's edge leaves no tile under the ghost: hide it,
      // so letting go there drops the unit instead of building on the last
      // tile it crossed.
      if (dragged && this.touchPreviewTile !== null) {
        this.touchPreviewTile = null;
        this.touchPreviewPoint = null;
        this.renderGhost();
      }
      return;
    }
    const next = this.game.ref(tile.x, tile.y);
    this.touchPreviewPoint = point;
    if (next !== this.touchPreviewTile) {
      this.ghostResolved = false;
      this.resolvedGhostTile = undefined;
      if (!this.isQueryInFlight) {
        this.lastQueriedTileRef = undefined;
      }
      if (this.lastGhostData !== null && !dragged) {
        this.lastGhostData = {
          ...this.lastGhostData,
          canBuild: false,
          canUpgrade: false,
        };
        this.resetCursorCaches();
      }
      if (this.ghostUnit) {
        Object.assign(this.ghostUnit.buildableUnit, {
          canBuild: false,
          canUpgrade: false,
        });
      }
    }
    this.touchPreviewTile = next;
    this.lastGhostQueryAt = 0;

    if (next !== this.lastQueriedTileRef) {
      if (!this.isQueryInFlight) {
        this.lastQueriedTileRef = next;
        this.pendingTileRef = null;
        this.renderGhost();
      } else {
        this.pendingTileRef = next;
      }
    } else if (this.isQueryInFlight && this.pendingTileRef !== null) {
      this.pendingTileRef = null;
    }
  }

  private isNearTouchPreview(x: number, y: number): boolean {
    const preview = this.touchPreviewScreenPosition();
    return (
      preview !== null &&
      Math.hypot(x - preview.x, y - preview.y) <= TOUCH_CONFIRM_DISTANCE_PX
    );
  }

  private touchPreviewScreenPosition(): { x: number; y: number } | null {
    if (this.touchPreviewTile === null) return null;
    const point =
      this.lastGhostData?.snapToPlacement === true
        ? {
            x: this.lastGhostData.tileX + 0.5,
            y: this.lastGhostData.tileY + 0.5,
          }
        : this.touchPreviewWorld(this.touchPreviewTile);
    return this.transformHandler.worldToScreenCoordinates(
      new Cell(point.x, point.y),
    );
  }

  /** The touch point in the preview tile, or its center if it's elsewhere. */
  private touchPreviewWorld(tile: TileRef): { x: number; y: number } {
    const point = this.touchPreviewPoint;
    if (
      point !== null &&
      this.game.ref(Math.floor(point.x), Math.floor(point.y)) === tile
    ) {
      return point;
    }
    return { x: this.game.x(tile) + 0.5, y: this.game.y(tile) + 0.5 };
  }

  private createGhostStructure(type: PlayerBuildableUnitType | null) {
    if (type === null) return;
    this.ghostResolved = false;
    this.resolvedGhostTile = undefined;
    this.resetCursorCaches();
    this.ghostUnit = {
      buildableUnit: {
        type,
        canBuild: false,
        canUpgrade: false,
        cost: 0n,
        overlappingRailroads: [],
        ghostRailPaths: [],
      },
    };
  }

  private clearGhostStructure(): void {
    this.querySeq++;
    this.ghostGeneration++;
    this.isQueryInFlight = false;
    this.lastQueriedTileRef = undefined;
    this.pendingTileRef = null;
    this.pendingConfirmations.length = 0;
    this.activeConfirmation = null;
    this.touchPreviewTile = null;
    this.ghostResolved = false;
    this.resolvedGhostTile = undefined;
    this.ghostUnit = null;
    this.lastGhostData = null;
    this.setCoverGhost(null);
    this.renderedGhostBuffer = null;
    this.resetCursorCaches();
    this.view.updateGhostPreview(null);
    this.clearNukeTrajectory();
    this.clearOrbitPreview();
  }

  private removeGhostStructure() {
    const hadGhost =
      this.ghostUnit !== null || this.uiState.ghostStructure !== null;
    this.touchPlacementMode = false;
    this.clearGhostStructure();
    this.uiState.ghostStructure = null;
    if (hadGhost) this.eventBus.emit(new ToggleStructureEvent(null));
  }

  private resolveGhostRangeLevel(
    buildableUnit: BuildableUnit,
  ): number | undefined {
    if (buildableUnit.canUpgrade !== false) {
      const existing = this.game.unit(buildableUnit.canUpgrade);
      if (existing) {
        return existing.level() + 1;
      } else {
        console.warn(`Failed to find existing ${buildableUnit.type} for upgrade`);
      }
    }
    return 1;
  }
}
