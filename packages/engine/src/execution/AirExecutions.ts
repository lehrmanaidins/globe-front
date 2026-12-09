import { TileRef } from "@openfront/engine-api/game/GameMap";
import { Structures, UnitType } from "@openfront/engine-api/game/GameTypes";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import {
  zFinite,
  zInt,
  zPlayerRef,
  zRandom,
  zRef,
} from "@openfront/engine-lib/snapshot/SnapshotType";
import { z } from "zod";
import { Execution, Game, Player, Unit } from "../game/Game";
import { PathFinding } from "../pathfinding/PathFinder";
import { PathStatus, SteppingPathFinder } from "../pathfinding/types";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import {
  AirPathFinderSchema,
  airPathFinderState,
  restoreAirPathFinder,
} from "../snapshot/PathfinderSnapshots";
import type {
  ExecRecord,
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";
import { AttackExecution } from "./AttackExecution";
import { readyForWar } from "./utils/War";

/** How often an airport may send a trade plane, in ticks. */
export const AIRPORT_INTERVAL = 50;
/** The share of the player's troops a paratrooper drop takes by default. */
export const DEFAULT_PARATROOPER_SHARE = 0.2;

/** Flies `plane` up to `speed` tiles toward `to`; true once it is there. */
function flyToward(
  pathFinder: SteppingPathFinder<TileRef>,
  plane: Unit,
  to: TileRef,
  speed: number,
): boolean {
  for (let i = 0; i < speed; i++) {
    if (plane.tile() === to) return true;
    const result = pathFinder.next(plane.tile(), to);
    if (result.status === PathStatus.COMPLETE) {
      plane.move(to);
      return true;
    }
    if (result.status === PathStatus.NEXT) {
      plane.move(result.node);
    } else {
      return false;
    }
  }
  return plane.tile() === to;
}

/**
 * A finished airport: every AIRPORT_INTERVAL ticks, one trade plane per
 * level (by chance) to another trading player's airport, the farther the
 * better paid. Trade planes fly over anything and SAMs leave them alone.
 */
export class AirportExecution implements Execution {
  private active = true;
  private mg: Game;
  private random: PseudoRandom;

  constructor(private airport: Unit) {}

  init(mg: Game, ticks: number): void {
    this.mg = mg;
    this.random = new PseudoRandom(mg.ticks() + this.airport.id());
  }

  tick(ticks: number): void {
    if (!this.airport.isActive()) {
      this.active = false;
      return;
    }
    if (this.airport.isUnderConstruction()) return;
    if (this.mg.ticks() % AIRPORT_INTERVAL !== 0) return;
    const owner = this.airport.owner();
    const range = this.mg.config().airRange();
    const destinations = this.mg
      .players()
      .filter((p) => p !== owner && p.canTrade(owner))
      .flatMap((p) => p.units(UnitType.Airport))
      .filter(
        (a) =>
          !a.isUnderConstruction() &&
          this.mg.euclideanDistSquared(a.tile(), this.airport.tile()) <=
            range * range,
      );
    if (destinations.length === 0) return;
    for (let i = 0; i < this.airport.level(); i++) {
      if (!this.random.chance(3)) continue;
      const dst = destinations[this.random.nextInt(0, destinations.length)];
      this.mg.addExecution(new TradePlaneExecution(owner, this.airport, dst));
    }
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return AirportExecutionSnapshot.write({
      active: this.active,
      airport: w.unit(this.airport),
      random: this.mg === undefined ? null : w.random(this.random),
    });
  }

  restoreSnapshot(s: AirportState, r: SnapshotReader): void {
    this.active = s.active;
    this.airport = r.unit(s.airport);
    if (s.random !== null) {
      this.mg = r.game;
      this.random = r.random(s.random);
    }
  }
}

const AirportStateSchema = z.object({
  active: z.boolean(),
  airport: zRef(),
  // Set by init.
  random: zRandom().nullable(),
});
type AirportState = z.infer<typeof AirportStateSchema>;

export const AirportExecutionSnapshot = execSnapshotType({
  name: "Airport",
  version: 1,
  schema: AirportStateSchema,
  cls: () => AirportExecution,
});

/**
 * A trade plane flying straight from one airport to another. On arrival
 * both owners are paid as for a trade ship of the same distance.
 */
export class TradePlaneExecution implements Execution {
  private active = true;
  private mg: Game;
  private plane: Unit | null = null;
  private pathFinder: SteppingPathFinder<TileRef>;
  private tilesTraveled = 0;

  constructor(
    private owner: Player,
    private src: Unit,
    private dst: Unit,
  ) {}

  init(mg: Game, ticks: number): void {
    this.mg = mg;
    this.pathFinder = PathFinding.Air(mg);
  }

  tick(ticks: number): void {
    if (this.plane === null) {
      if (!this.src.isActive() || !this.dst.isActive()) {
        this.active = false;
        return;
      }
      this.plane = this.owner.buildUnit(UnitType.TradePlane, this.src.tile(), {
        targetUnit: this.dst,
      });
      this.plane.setAltitude(this.mg.config().aircraftAltitude());
      return;
    }
    if (!this.plane.isActive()) {
      this.active = false;
      return;
    }
    if (
      !this.dst.isActive() ||
      this.dst.owner() === this.plane.owner() ||
      !this.dst.owner().canTrade(this.plane.owner())
    ) {
      this.plane.delete(false);
      this.active = false;
      return;
    }
    const speed = this.mg.config().planeSpeed(UnitType.TradePlane);
    const before = this.plane.tile();
    const arrived = flyToward(
      this.pathFinder,
      this.plane,
      this.dst.tile(),
      speed,
    );
    if (this.plane.tile() !== before) this.tilesTraveled += speed;
    if (arrived) this.complete();
  }

  private complete(): void {
    const plane = this.plane!;
    const gold = this.mg
      .config()
      .tradeShipGold(this.tilesTraveled, plane.owner());
    plane.owner().addGold(gold, this.src.tile());
    this.dst.owner().addGold(gold, this.dst.tile());
    plane.owner().addTradeGold(gold);
    this.dst.owner().addTradeGold(gold);
    plane.delete(false);
    this.active = false;
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return TradePlaneExecutionSnapshot.write({
      active: this.active,
      pathFinder:
        this.mg === undefined ? null : airPathFinderState(this.pathFinder),
      owner: w.player(this.owner),
      src: w.unit(this.src),
      dst: w.unit(this.dst),
      plane: w.unitOrNull(this.plane),
      tilesTraveled: this.tilesTraveled,
    });
  }

  restoreSnapshot(s: TradePlaneState, r: SnapshotReader): void {
    this.active = s.active;
    if (s.pathFinder !== null) {
      this.mg = r.game;
      this.pathFinder = restoreAirPathFinder(r.game, s.pathFinder);
    }
    this.owner = r.player(s.owner);
    this.src = r.unit(s.src);
    this.dst = r.unit(s.dst);
    this.plane = r.unitOrNull(s.plane);
    this.tilesTraveled = s.tilesTraveled;
  }
}

const TradePlaneStateSchema = z.object({
  active: z.boolean(),
  // Set by init.
  pathFinder: AirPathFinderSchema.nullable(),
  owner: zPlayerRef(),
  src: zRef(),
  dst: zRef(),
  plane: zRef().nullable(),
  tilesTraveled: zInt(),
});
type TradePlaneState = z.infer<typeof TradePlaneStateSchema>;

export const TradePlaneExecutionSnapshot = execSnapshotType({
  name: "TradePlane",
  version: 1,
  schema: TradePlaneStateSchema,
  cls: () => TradePlaneExecution,
});

export type AirStrikeType = UnitType.Bomber | UnitType.Paratrooper;

/**
 * A bomber or a paratrooper plane, flying from the player's nearest airport
 * in range to the target tile. SAMs on the way can shoot it down.
 *
 * A bomber knocks a level off every enemy structure within bomberRadius
 * (destroying those at level 1) and kills a share of the troops of each
 * enemy whose land it hits. A paratrooper plane drops its troops, taken
 * from the player at take-off: they take the tile and attack from it as a
 * landing transport ship's troops do.
 */
export class AirStrikeExecution implements Execution {
  private active = true;
  private mg: Game;
  private plane: Unit | null = null;
  private pathFinder: SteppingPathFinder<TileRef>;

  constructor(
    private owner: Player,
    private type: AirStrikeType,
    private target: TileRef,
    private troops: number | undefined = undefined,
  ) {}

  init(mg: Game, ticks: number): void {
    this.mg = mg;
    this.pathFinder = PathFinding.Air(mg);
  }

  private takeOff(): boolean {
    if (!this.mg.isValidRef(this.target)) return false;
    if (!readyForWar(this.mg, this.owner, this.mg.owner(this.target))) {
      return false;
    }
    const spawn = this.owner.canBuild(this.type, this.target);
    if (spawn === false) return false;
    if (this.type === UnitType.Paratrooper) {
      const wanted =
        this.troops ?? this.owner.troops() * DEFAULT_PARATROOPER_SHARE;
      const troops = Math.floor(Math.min(wanted, this.owner.troops()));
      if (troops <= 0) return false;
      this.troops = this.owner.removeTroops(troops);
      this.plane = this.owner.buildUnit(UnitType.Paratrooper, spawn, {
        targetTile: this.target,
        troops: this.troops,
      });
    } else {
      this.plane = this.owner.buildUnit(UnitType.Bomber, spawn, {
        targetTile: this.target,
      });
    }
    // Cruising height, for radars and SAMs.
    this.plane.setAltitude(this.mg.config().aircraftAltitude());
    return true;
  }

  tick(ticks: number): void {
    if (this.plane === null) {
      if (!this.takeOff()) {
        console.warn(`cannot send ${this.type}`);
        this.active = false;
      }
      return;
    }
    if (!this.plane.isActive()) {
      this.active = false;
      return;
    }
    const speed = this.mg.config().planeSpeed(this.type);
    if (!flyToward(this.pathFinder, this.plane, this.target, speed)) return;
    if (this.type === UnitType.Bomber) {
      this.bomb();
    } else {
      this.drop();
    }
    this.plane.setReachedTarget();
    this.plane.delete(false);
    this.active = false;
  }

  private bomb(): void {
    const mg = this.mg;
    const r = mg.config().bomberRadius();
    const hits = mg
      .nearbyUnits(this.target, r, Structures.types)
      .map(({ unit }) => unit)
      .filter(
        (u) =>
          u.isActive() &&
          u.owner() !== this.owner &&
          this.owner.isHostileTo(u.owner()),
      )
      .sort((a, b) => a.id() - b.id());
    for (const u of hits) {
      if (u.level() > 1) {
        u.decreaseLevel(this.owner);
      } else {
        u.delete(true, this.owner);
      }
    }
    const owner = mg.owner(this.target);
    if (
      owner.isPlayer() &&
      owner !== this.owner &&
      this.owner.isHostileTo(owner)
    ) {
      owner.removeTroops(Math.floor(owner.troops() * 0.05));
    }
  }

  private drop(): void {
    const mg = this.mg;
    const troops = this.troops ?? 0;
    const target = mg.owner(this.target);
    if (target === this.owner) {
      this.owner.addTroops(troops);
      return;
    }
    if (
      !mg.isLand(this.target) ||
      (target.isPlayer() && !this.owner.isHostileTo(target))
    ) {
      // Nowhere to land: the troops fly home.
      this.owner.addTroops(troops);
      return;
    }
    this.owner.conquer(this.target);
    mg.addExecution(
      new AttackExecution(troops, this.owner, target.id(), this.target, false),
    );
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return AirStrikeExecutionSnapshot.write({
      active: this.active,
      pathFinder:
        this.mg === undefined ? null : airPathFinderState(this.pathFinder),
      owner: w.player(this.owner),
      type: this.type,
      target: this.target,
      troops: this.troops,
      plane: w.unitOrNull(this.plane),
    });
  }

  restoreSnapshot(s: AirStrikeState, r: SnapshotReader): void {
    this.active = s.active;
    if (s.pathFinder !== null) {
      this.mg = r.game;
      this.pathFinder = restoreAirPathFinder(r.game, s.pathFinder);
    }
    this.owner = r.player(s.owner);
    this.type = s.type;
    this.target = s.target;
    this.troops = s.troops;
    this.plane = r.unitOrNull(s.plane);
  }
}

const AirStrikeStateSchema = z.object({
  active: z.boolean(),
  // Set by init.
  pathFinder: AirPathFinderSchema.nullable(),
  owner: zPlayerRef(),
  type: z.enum([UnitType.Bomber, UnitType.Paratrooper]),
  // Untrusted intent data until take-off validates it.
  target: zInt(),
  troops: zFinite().optional(),
  plane: zRef().nullable(),
});
type AirStrikeState = z.infer<typeof AirStrikeStateSchema>;

export const AirStrikeExecutionSnapshot = execSnapshotType({
  name: "AirStrike",
  version: 1,
  schema: AirStrikeStateSchema,
  cls: () => AirStrikeExecution,
});
