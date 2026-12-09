import { TileRef } from "@openfront/engine-api/game/GameMap";
import { UnitType } from "@openfront/engine-api/game/GameTypes";
import {
  directionTile,
  greatCircleTiles,
  nearestOrbitIndex,
  tileDirection,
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
import { readyForWar } from "./utils/War";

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
 * A satellite, or a rod from god dropped from one.
 *
 * A satellite lifts off from the player's ready launch complex nearest the
 * heading point and climbs for orbitalLaunchTicks, while enemy SAMs can
 * shoot it down. It climbs on an arc: from a standstill on the pad it picks
 * up speed along its orbit, reaching orbitalSpeed as it reaches orbit. Then
 * it circles the great circle through the complex and the heading point for
 * good, out of every SAM's reach. Its cone reveals hidden units under it
 * (the shared detection rule reads it like a radar). It carries one rod,
 * loaded again rodReloadTicks after it drops it.
 *
 * A rod is fired at a target tile (the heading) like a nuke. The satellite
 * that will pass over it soonest (Player.rodSatellite) lets it go: the rod
 * rides the satellite's band, and about rodDeorbitLead tiles before the
 * point of the band nearest the target it deorbits: it eases off its orbit
 * on a curve that starts along it and ends on the target, coming down all
 * the way, and strikes there: a smaller blast than a nuke's, with no fallout
 * and no water left behind. Nothing can shoot it down.
 */
export class OrbitalExecution implements Execution {
  private active = true;
  private mg: Game;
  private unit: Unit | null = null;
  private orbit: TileRef[] = [];
  private index = 0;
  private climbLeft = 0;
  /** Ticks until a deorbiting rod strikes, or -1 while it isn't coming down. */
  private fallLeft = -1;
  private impactTile: TileRef = 0;
  private launchTile: TileRef = 0;
  /** Climbing: distance flown along the orbit, in 1/orbitalLaunchTicks tiles, not yet a whole step. */
  private climbAcc = 0;
  /** Deorbiting: its ticks in all, and the curve's start and bend tiles. */
  private deorbitTicks = 0;
  private deorbitFrom: TileRef = 0;
  private deorbitVia: TileRef = 0;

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
    if (this.type === UnitType.RodFromGod) return this.drop();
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
    // Sent to clients, which rebuild the same ring to draw its path.
    this.unit.setOrbit(spawn, this.heading);
    this.unit.setUnderConstruction(true);
    this.unit.setTargetable(true);
    this.climbLeft = mg.config().orbitalLaunchTicks();
    return true;
  }

  /** A rod: let go from the satellite that passes over the target soonest. */
  private drop(): boolean {
    const target = this.heading;
    if (!readyForWar(this.mg, this.owner, this.mg.owner(target))) return false;
    const spawn = this.owner.canBuild(UnitType.RodFromGod, target);
    if (spawn === false) return false;
    const sat = this.owner.rodSatellite(target);
    const orbit = sat?.orbit();
    if (sat === null || orbit === undefined) return false;
    const { ring, at } = this.owner.orbitRing(sat);
    if (at < 0) return false;
    sat.launch();
    this.launchTile = orbit.from;
    this.orbit = [...ring];
    this.index = at;
    this.unit = this.owner.buildUnit(UnitType.RodFromGod, sat.tile(), {});
    this.unit.setOrbit(orbit.from, orbit.toward);
    this.unit.setTargetTile(target);
    this.unit.setTargetable(false);
    this.unit.setAltitude(this.mg.config().orbitAltitude());
    return true;
  }

  /** A satellite loads another rod once rodReloadTicks have passed. */
  private reloadRod(): void {
    const sat = this.unit!;
    const front = sat.missileTimerQueue()[0];
    if (
      front !== undefined &&
      this.mg.ticks() - front >= this.mg.config().rodReloadTicks()
    ) {
      sat.reloadMissile();
    }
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
    const config = this.mg.config();
    const speed = config.orbitalSpeed();
    const n = this.orbit.length;
    if (this.climbLeft > 0) {
      // Speeding up evenly from 0 to orbital speed: the k-th tick of L flies
      // speed * k / L tiles, counted in whole 1/L tiles.
      const launchTicks = config.orbitalLaunchTicks();
      this.climbAcc += speed * (launchTicks - this.climbLeft + 1);
      const steps = Math.floor(this.climbAcc / launchTicks);
      this.climbAcc -= steps * launchTicks;
      this.index = (this.index + steps) % n;
      // Rising, easing off as it nears orbit (as the client draws it).
      const c = (launchTicks - this.climbLeft + 1) / launchTicks;
      unit.setAltitude(config.orbitAltitude() * (1 - (1 - c) * (1 - c)));
      unit.move(this.orbit[this.index]);
      this.climbLeft--;
      if (this.climbLeft === 0) {
        unit.setUnderConstruction(false);
        unit.setTargetable(false);
        unit.setTargetedBySAM(false);
      }
      return;
    }
    if (this.fallLeft >= 0) {
      this.deorbitStep();
      return;
    }
    if (this.type === UnitType.Satellite) this.reloadRod();
    const drop = this.type === UnitType.RodFromGod ? this.dropIndex() : -1;
    for (let i = 0; i < speed; i++) {
      if (drop >= 0) {
        const ahead = (drop - this.index + n) % n;
        if (
          ahead <= config.rodDeorbitLead() &&
          ahead >= config.rodDeorbitMinLead()
        ) {
          this.startDeorbit(ahead);
          this.deorbitStep();
          return;
        }
      }
      this.index = (this.index + 1) % n;
    }
    unit.move(this.orbit[this.index]);
  }

  /**
   * Leaves the orbit `ahead` tiles before the point of the band nearest the
   * target: the curve bends at the band halfway there, so it sets off along
   * the orbit and comes down on the target at about orbital speed.
   */
  private startDeorbit(ahead: number): void {
    const n = this.orbit.length;
    const unit = this.unit!;
    this.impactTile = unit.targetTile()!;
    this.deorbitFrom = this.orbit[this.index];
    this.deorbitVia = this.orbit[(this.index + Math.floor(ahead / 2)) % n];
    this.deorbitTicks = Math.max(
      1,
      Math.ceil(ahead / this.mg.config().orbitalSpeed()),
    );
    this.fallLeft = this.deorbitTicks;
    unit.setDescending(true);
  }

  /** One tick down the deorbit curve; the strike at its end. */
  private deorbitStep(): void {
    const unit = this.unit!;
    this.fallLeft--;
    if (this.fallLeft <= 0) {
      unit.setAltitude(0);
      unit.move(this.impactTile);
      this.strike();
      return;
    }
    // A quadratic Bezier on the globe's directions, put back on the cube.
    const f = (this.deorbitTicks - this.fallLeft) / this.deorbitTicks;
    // Slow to leave orbit, steep at the end (as the client draws it).
    unit.setAltitude(this.mg.config().orbitAltitude() * (1 - f * f));
    const a = tileDirection(this.mg, this.deorbitFrom);
    const b = tileDirection(this.mg, this.deorbitVia);
    const c = tileDirection(this.mg, this.impactTile);
    const wa = (1 - f) * (1 - f);
    const wb = 2 * f * (1 - f);
    const wc = f * f;
    unit.move(
      directionTile(this.mg, [
        wa * a[0] + wb * b[0] + wc * c[0],
        wa * a[1] + wb * b[1] + wc * c[1],
        wa * a[2] + wb * b[2] + wc * c[2],
      ]),
    );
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
        if (!owner.isPlayer() || !this.hits(owner)) continue;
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
      if (!this.hits(unit.owner())) continue;
      const friendly = this.owner.isFriendly(unit.owner(), true);
      unit.delete(true, friendly ? undefined : this.owner);
    }

    rod.setReachedTarget();
    rod.delete(false);
    this.active = false;
  }

  /** A rod harms only its owner's side's enemies (and its owner). */
  private hits(owner: Player): boolean {
    return owner === this.owner || this.owner.isHostileTo(owner);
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
      climbAcc: this.climbAcc,
      deorbitTicks: this.deorbitTicks,
      deorbitFrom: this.deorbitFrom,
      deorbitVia: this.deorbitVia,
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
    this.climbAcc = s.climbAcc ?? 0;
    this.deorbitTicks = s.deorbitTicks ?? 0;
    this.deorbitFrom = s.deorbitFrom ?? 0;
    this.deorbitVia = s.deorbitVia ?? 0;
    // The band is a pure function of the unit's orbit tiles (for a rod,
    // its satellite's).
    const orbit = this.unit?.orbit();
    this.orbit =
      this.unit === null
        ? []
        : orbit === undefined
          ? // From before units carried their orbit: a satellite's own.
            greatCircleTiles(r.game, this.launchTile, this.heading)
          : greatCircleTiles(r.game, orbit.from, orbit.toward);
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
  // Absent in snapshots from before the arched climb and the deorbit curve.
  climbAcc: zInt().optional(),
  deorbitTicks: zInt().optional(),
  deorbitFrom: zTile().optional(),
  deorbitVia: zTile().optional(),
});
type OrbitalState = z.infer<typeof OrbitalStateSchema>;

export const OrbitalExecutionSnapshot = execSnapshotType({
  name: "Orbital",
  version: 1,
  schema: OrbitalStateSchema,
  cls: () => OrbitalExecution,
});

/**
 * A finished space launch complex. Each of its levels is a pad: a pad that
 * launched is busy until its craft reaches orbit, and the complex is busy
 * once every pad is (like a missile silo's slots).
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
    // Every pad whose craft has reached orbit is free again.
    const launchTicks = this.mg.config().orbitalLaunchTicks();
    for (;;) {
      const front = this.complex.missileTimerQueue()[0];
      if (front === undefined || this.mg.ticks() - front < launchTicks) break;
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
