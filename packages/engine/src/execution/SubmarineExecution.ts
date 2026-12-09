import { TileRef } from "@openfront/engine-api/game/GameMap";
import { UnitType } from "@openfront/engine-api/game/GameTypes";
import {
  detectionRanges,
  unitVisibleTo,
} from "@openfront/engine-lib/game/Detection";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import {
  zInt,
  zPlayerRef,
  zRandom,
  zRef,
  zTile,
} from "@openfront/engine-lib/snapshot/SnapshotType";
import { z } from "zod";
import {
  Execution,
  Game,
  isUnit,
  OwnerComp,
  Player,
  Unit,
  UnitParams,
} from "../game/Game";
import { WaterPathFinder } from "../pathfinding/PathFinder";
import { PathStatus } from "../pathfinding/types";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import {
  restoreWaterPathFinder,
  WaterPathFinderSchema,
  waterPathFinderState,
} from "../snapshot/PathfinderSnapshots";
import type {
  ExecRecord,
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";
import { ShellExecution } from "./ShellExecution";

/**
 * What a submarine's torpedoes go after, most wanted first. Not trade
 * ships: only warships take enemy vessels (they capture them).
 */
export const SUBMARINE_TARGETS = [
  UnitType.Submarine,
  UnitType.Warship,
  UnitType.TransportShip,
  UnitType.OilRig,
  UnitType.Hydrophone,
] as const;

/**
 * Whether `viewer`'s side can see `unit` (a hidden one needs a sensor). The
 * side for secret units is the players sharing intelligence: teammates, and
 * allies who agreed to it.
 */
export function canSee(mg: Game, viewer: Player, unit: Unit): boolean {
  return unitVisibleTo(
    mg,
    unit,
    detectionRanges(mg.config()),
    (a, b) => (a as Player).sharesIntelWith(b as Player),
    viewer,
  );
}

/**
 * A submarine: patrols round its patrol tile unseen and torpedoes enemy sea
 * units in reach. Firing gives it away for submarineRevealTicks; launching
 * its atom bomb (it holds one, reloaded like a silo's) does not.
 */
export class SubmarineExecution implements Execution {
  private random: PseudoRandom;
  private sub: Unit;
  private mg: Game;
  private pathfinder: WaterPathFinder;
  private lastTorpedo = -Infinity;
  private wasRevealed = false;

  constructor(
    private input: (UnitParams<UnitType.Submarine> & OwnerComp) | Unit,
  ) {}

  init(mg: Game, ticks: number): void {
    this.mg = mg;
    this.pathfinder = new WaterPathFinder(mg);
    this.random = new PseudoRandom(mg.ticks());
    if (isUnit(this.input)) {
      this.sub = this.input;
      return;
    }
    const spawn = this.input.owner.canBuild(
      UnitType.Submarine,
      this.input.patrolTile,
    );
    if (spawn === false) {
      console.warn(`Failed to spawn submarine at ${this.input.patrolTile}`);
      return;
    }
    this.sub = this.input.owner.buildUnit(UnitType.Submarine, spawn, {
      patrolTile: this.input.patrolTile,
    });
  }

  tick(ticks: number): void {
    if (this.sub === undefined) return;
    if (this.sub.health() <= 0) {
      this.sub.delete();
      return;
    }
    // The reveal lapses by the clock alone: send one update when it does.
    const revealed = this.sub.isRevealed();
    if (this.wasRevealed && !revealed) this.sub.touch();
    this.wasRevealed = revealed;

    this.reload();

    const target = this.findTarget();
    this.sub.setTargetUnit(target);
    if (target !== undefined) this.fire(target);
    this.patrol();
  }

  private reload(): void {
    const front = this.sub.missileTimerQueue()[0];
    if (
      front !== undefined &&
      this.mg.ticks() - front >= this.mg.config().SiloCooldown()
    ) {
      this.sub.reloadMissile();
    }
  }

  private findTarget(): Unit | undefined {
    const owner = this.sub.owner();
    const near = this.mg.nearbyUnits(
      this.sub.tile(),
      this.mg.config().warshipTargettingRange(),
      SUBMARINE_TARGETS,
    );
    let best: Unit | undefined;
    let bestRank = 0;
    let bestDist = 0;
    for (const { unit, distSquared } of near) {
      if (
        unit === this.sub ||
        unit.owner() === owner ||
        !owner.canAttackPlayer(unit.owner(), true) ||
        unit.isUnderConstruction()
      ) {
        continue;
      }
      if (unit.type() === UnitType.Submarine && !canSee(this.mg, owner, unit)) {
        continue;
      }
      const rank = SUBMARINE_TARGETS.indexOf(
        unit.type() as (typeof SUBMARINE_TARGETS)[number],
      );
      if (
        best === undefined ||
        rank < bestRank ||
        (rank === bestRank &&
          (distSquared < bestDist ||
            (distSquared === bestDist && unit.id() < best.id())))
      ) {
        best = unit;
        bestRank = rank;
        bestDist = distSquared;
      }
    }
    return best;
  }

  private fire(target: Unit): void {
    const rate = this.mg.config().submarineTorpedoRate();
    if (this.mg.ticks() - this.lastTorpedo < rate) return;
    this.lastTorpedo = this.mg.ticks();
    this.sub.revealUntil(
      this.mg.ticks() + this.mg.config().submarineRevealTicks(),
    );
    this.wasRevealed = true;
    this.mg.addExecution(
      new ShellExecution(this.sub.tile(), this.sub.owner(), this.sub, target),
    );
  }

  private patrol(): void {
    if (this.sub.targetTile() === undefined) {
      this.sub.setTargetTile(this.randomTile());
      if (this.sub.targetTile() === undefined) return;
    }
    const result = this.pathfinder.next(
      this.sub.tile(),
      this.sub.targetTile()!,
    );
    switch (result.status) {
      case PathStatus.COMPLETE:
        this.sub.setTargetTile(undefined);
        this.sub.move(result.node);
        break;
      case PathStatus.NEXT:
        this.sub.move(result.node);
        break;
      case PathStatus.NOT_FOUND:
        this.sub.setTargetTile(undefined);
        break;
    }
  }

  private randomTile(): TileRef | undefined {
    const patrolTile = this.sub.warshipState().patrolTile;
    if (patrolTile === undefined || !this.mg.isValidRef(patrolTile)) {
      return undefined;
    }
    const range = this.mg.config().warshipPatrolRange();
    const component = this.mg.getWaterComponent(this.sub.tile());
    for (let attempt = 0; attempt < 200; attempt++) {
      const dx = this.random.nextInt(-range / 2, range / 2);
      const dy = this.random.nextInt(-range / 2, range / 2);
      const tile = this.mg.offset(patrolTile, dx, dy);
      if (tile < 0 || !this.mg.isWater(tile)) continue;
      if (component !== null && !this.mg.hasWaterComponent(tile, component)) {
        continue;
      }
      return tile;
    }
    return undefined;
  }

  isActive(): boolean {
    return this.sub?.isActive() ?? false;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return SubmarineExecutionSnapshot.write({
      input: isUnit(this.input)
        ? { unit: w.unit(this.input) }
        : {
            owner: w.player(this.input.owner),
            patrolTile: this.input.patrolTile,
          },
      initialized: this.mg !== undefined,
      random: this.random === undefined ? null : w.random(this.random),
      sub: this.sub === undefined ? null : w.unit(this.sub),
      pathfinder:
        this.pathfinder === undefined
          ? null
          : waterPathFinderState(this.pathfinder),
      lastTorpedo: Number.isFinite(this.lastTorpedo) ? this.lastTorpedo : null,
      wasRevealed: this.wasRevealed,
    });
  }

  restoreSnapshot(s: SubmarineState, r: SnapshotReader): void {
    this.input =
      "unit" in s.input
        ? r.unit(s.input.unit)
        : { owner: r.player(s.input.owner), patrolTile: s.input.patrolTile };
    if (s.initialized) this.mg = r.game;
    if (s.random !== null) this.random = r.random(s.random);
    if (s.sub !== null) this.sub = r.unit(s.sub);
    if (s.pathfinder !== null) {
      this.pathfinder = restoreWaterPathFinder(r.game, s.pathfinder);
    }
    this.lastTorpedo = s.lastTorpedo ?? -Infinity;
    this.wasRevealed = s.wasRevealed;
  }
}

const SubmarineStateSchema = z.object({
  /** An existing submarine, or the params to build one in init(). */
  input: z.union([
    z.object({ unit: zRef() }),
    z.object({ owner: zPlayerRef(), patrolTile: zTile() }),
  ]),
  initialized: z.boolean(),
  random: zRandom().nullable(),
  /** Null before init() or when the spawn failed. */
  sub: zRef().nullable(),
  pathfinder: WaterPathFinderSchema.nullable(),
  /** Null until the first torpedo. */
  lastTorpedo: zInt().nullable(),
  wasRevealed: z.boolean(),
});
type SubmarineState = z.infer<typeof SubmarineStateSchema>;

export const SubmarineExecutionSnapshot = execSnapshotType({
  name: "Submarine",
  version: 1,
  schema: SubmarineStateSchema,
  cls: () => SubmarineExecution,
});
