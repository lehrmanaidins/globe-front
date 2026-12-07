import { TileRef } from "@openfront/engine-api/game/GameMap";
import { UnitType } from "@openfront/engine-api/game/GameTypes";
import {
  greatCircleTiles,
  nearestOrbitIndex,
} from "@openfront/engine-lib/game/Orbit";
import {
  zInt,
  zPlayerRef,
  zRef,
  zTile,
} from "@openfront/engine-lib/snapshot/SnapshotType";
import { z } from "zod";
import { Execution, Game, Player, Unit } from "../game/Game";
import { UnitTypeSchema } from "../snapshot/CommonSchemas";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import type {
  ExecRecord,
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";

export type OrbitalType = UnitType.Satellite | UnitType.RodFromGod;

/** Units an impact or blast leaves alone: they are up in the sky. */
const SKYBORNE = new Set<UnitType>([
  UnitType.AtomBomb,
  UnitType.HydrogenBomb,
  UnitType.MIRV,
  UnitType.MIRVWarhead,
  UnitType.SAMMissile,
  UnitType.Satellite,
  UnitType.RodFromGod,
]);

/**
 * A satellite or a rod from god. It lifts off from the player's ready launch
 * complex nearest the heading point and climbs for orbitalLaunchTicks, while
 * enemy SAMs can shoot it down. Then it circles the great circle through the
 * complex and the heading point for good, out of every SAM's reach.
 *
 * A satellite's cone reveals hidden units under it (the shared detection
 * rule reads it like a radar). A rod waits for a drop order: its target tile
 * (set by a move order) must lie within rodDropTolerance of its band. When it
 * passes over that point it falls for rodFallTicks and strikes: a smaller
 * blast than a nuke's, with no fallout and no water left behind.
 */
export class OrbitalExecution implements Execution {
  private active = true;
  private mg: Game;
  private unit: Unit | null = null;
  private orbit: TileRef[] = [];
  private index = 0;
  private climbLeft = 0;
  /** Ticks until a falling rod strikes, or -1 while it isn't falling. */
  private fallLeft = -1;
  private impactTile: TileRef = 0;
  private launchTile: TileRef = 0;

  constructor(
    private owner: Player,
    private type: OrbitalType,
    private heading: TileRef,
  ) {}

  init(mg: Game, ticks: number): void {
    this.mg = mg;
  }

  private launch(): boolean {
    const mg = this.mg;
    if (!mg.isValidRef(this.heading)) return false;
    const spawn = this.owner.canBuild(this.type, this.heading);
    if (spawn === false) return false;
    const complex = this.owner
      .units(UnitType.LaunchComplex)
      .find((c) => c.tile() === spawn);
    if (complex === undefined) return false;
    const orbit = greatCircleTiles(mg, spawn, this.heading);
    if (orbit.length < 2) return false;
    complex.launch();
    this.launchTile = spawn;
    this.orbit = orbit;
    this.unit = this.owner.buildUnit(this.type, spawn, {});
    this.unit.setUnderConstruction(true);
    this.unit.setTargetable(true);
    this.climbLeft = mg.config().orbitalLaunchTicks();
    return true;
  }

  tick(ticks: number): void {
    if (this.unit === null) {
      if (!this.launch()) {
        console.warn(`cannot launch ${this.type}`);
        this.active = false;
      }
      return;
    }
    const unit = this.unit;
    if (!unit.isActive()) {
      this.active = false;
      return;
    }
    if (this.climbLeft > 0) {
      this.climbLeft--;
      if (this.climbLeft === 0) {
        unit.setUnderConstruction(false);
        unit.setTargetable(false);
        unit.setTargetedBySAM(false);
      }
      return;
    }
    if (this.fallLeft >= 0) {
      if (this.fallLeft === 0) {
        this.strike();
        return;
      }
      this.fallLeft--;
      return;
    }
    const speed = this.mg.config().orbitalSpeed();
    const n = this.orbit.length;
    const drop = this.type === UnitType.RodFromGod ? this.dropIndex() : -1;
    for (let i = 0; i < speed; i++) {
      this.index = (this.index + 1) % n;
      if (this.index === drop) {
        this.impactTile = unit.targetTile()!;
        unit.move(this.impactTile);
        this.fallLeft = this.mg.config().rodFallTicks();
        return;
      }
    }
    unit.move(this.orbit[this.index]);
  }

  /** Where along the band a rod's drop order says to fall, or -1. */
  private dropIndex(): number {
    const target = this.unit!.targetTile();
    if (target === undefined || !this.mg.isValidRef(target)) return -1;
    const { index, distSquared } = nearestOrbitIndex(
      this.mg,
      this.orbit,
      target,
    );
    const tol = this.mg.config().rodDropTolerance();
    if (distSquared > tol * tol) {
      // Too far off the band: the order is void.
      this.unit!.setTargetTile(undefined);
      return -1;
    }
    return index;
  }

  private strike(): void {
    const mg = this.mg;
    const config = mg.config();
    const rod = this.unit!;
    const at = this.impactTile;
    const { inner, outer } = config.rodMagnitude();

    const perPlayer = new Map<Player, number>();
    for (let dy = -inner; dy <= inner; dy++) {
      for (let dx = -inner; dx <= inner; dx++) {
        if (dx * dx + dy * dy > inner * inner) continue;
        const t = mg.offset(at, dx, dy);
        if (t < 0 || mg.isImpassable(t)) continue;
        const owner = mg.owner(t);
        if (!owner.isPlayer()) continue;
        owner.relinquish(t);
        perPlayer.set(owner, (perPlayer.get(owner) ?? 0) + 1);
      }
    }
    for (const [player, lost] of perPlayer) {
      const before = player.numTilesOwned() + lost;
      const maxTroops = config.maxTroops(player);
      for (let i = 0; i < lost; i++) {
        player.removeTroops(
          config.nukeDeathFactor(
            UnitType.AtomBomb,
            player.troops(),
            before - i,
            maxTroops,
          ),
        );
      }
    }

    const outer2 = outer * outer;
    for (const { unit } of mg.nearbyUnits(at, outer, [
      ...Object.values(UnitType),
    ])) {
      if (SKYBORNE.has(unit.type()) || !unit.isActive()) continue;
      if (mg.euclideanDistSquared(at, unit.tile()) > outer2) continue;
      const friendly = this.owner.isFriendly(unit.owner(), true);
      unit.delete(true, friendly ? undefined : this.owner);
    }

    rod.setReachedTarget();
    rod.delete(false);
    this.active = false;
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return OrbitalExecutionSnapshot.write({
      active: this.active,
      initialized: this.mg !== undefined,
      owner: w.player(this.owner),
      type: this.type,
      heading: this.heading,
      unit: w.unitOrNull(this.unit),
      launchTile: this.launchTile,
      index: this.index,
      climbLeft: this.climbLeft,
      fallLeft: this.fallLeft,
      impactTile: this.impactTile,
    });
  }

  restoreSnapshot(s: OrbitalState, r: SnapshotReader): void {
    this.active = s.active;
    if (s.initialized) this.mg = r.game;
    this.owner = r.player(s.owner);
    this.type = s.type as OrbitalType;
    this.heading = s.heading;
    this.unit = r.unitOrNull(s.unit);
    this.launchTile = s.launchTile;
    this.index = s.index;
    this.climbLeft = s.climbLeft;
    this.fallLeft = s.fallLeft;
    this.impactTile = s.impactTile;
    // The band is a pure function of the launch and heading tiles.
    this.orbit =
      this.unit === null
        ? []
        : greatCircleTiles(r.game, this.launchTile, this.heading);
  }
}

const OrbitalStateSchema = z.object({
  active: z.boolean(),
  initialized: z.boolean(),
  owner: zPlayerRef(),
  type: UnitTypeSchema,
  // Untrusted intent data until launch validates it.
  heading: zInt(),
  unit: zRef().nullable(),
  launchTile: zTile(),
  index: zInt(),
  climbLeft: zInt(),
  fallLeft: zInt(),
  impactTile: zTile(),
});
type OrbitalState = z.infer<typeof OrbitalStateSchema>;

export const OrbitalExecutionSnapshot = execSnapshotType({
  name: "Orbital",
  version: 1,
  schema: OrbitalStateSchema,
  cls: () => OrbitalExecution,
});

/**
 * A finished space launch complex. It holds one launch at a time: after a
 * launch it is busy until the craft reaches orbit.
 */
export class LaunchComplexExecution implements Execution {
  private active = true;
  private mg: Game;

  constructor(private complex: Unit) {}

  init(mg: Game, ticks: number): void {
    this.mg = mg;
  }

  tick(ticks: number): void {
    if (!this.complex.isActive()) {
      this.active = false;
      return;
    }
    const front = this.complex.missileTimerQueue()[0];
    if (
      front !== undefined &&
      this.mg.ticks() - front >= this.mg.config().orbitalLaunchTicks()
    ) {
      this.complex.reloadMissile();
    }
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return LaunchComplexExecutionSnapshot.write({
      active: this.active,
      initialized: this.mg !== undefined,
      complex: w.unit(this.complex),
    });
  }

  restoreSnapshot(s: LaunchComplexState, r: SnapshotReader): void {
    this.active = s.active;
    if (s.initialized) this.mg = r.game;
    this.complex = r.unit(s.complex);
  }
}

const LaunchComplexStateSchema = z.object({
  active: z.boolean(),
  initialized: z.boolean(),
  complex: zRef(),
});
type LaunchComplexState = z.infer<typeof LaunchComplexStateSchema>;

export const LaunchComplexExecutionSnapshot = execSnapshotType({
  name: "LaunchComplex",
  version: 1,
  schema: LaunchComplexStateSchema,
  cls: () => LaunchComplexExecution,
});
