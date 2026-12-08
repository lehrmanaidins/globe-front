import { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  SamTargetAircraft,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import {
  zInt,
  zPlayerRef,
  zRef,
} from "@openfront/engine-lib/snapshot/SnapshotType";
import { z } from "zod";
import { Execution, Game, Player, Unit } from "../game/Game";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import type {
  ExecRecord,
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";
import { SAM_NUKE_TARGETS, samShots } from "./SamDispatch";
import { SAMMissileExecution } from "./SAMMissileExecution";

/**
 * A SAM launcher. It has no range of its own: it fires only when a radar of
 * its owner or a friend sees a nuke or an aircraft and it is the nearest SAM
 * with a missile loaded (SamDispatch). Its missile chases the target, which
 * gets away if it lands, detonates or reaches orbit first.
 */
export class SAMLauncherExecution implements Execution {
  private mg: Game;
  private active: boolean = true;

  constructor(
    private player: Player,
    private tile: TileRef | null,
    private sam: Unit | null = null,
  ) {
    if (sam !== null) {
      this.tile = sam.tile();
    }
  }

  init(mg: Game, ticks: number): void {
    this.mg = mg;
  }

  tick(ticks: number): void {
    if (this.mg === null || this.player === null) {
      throw new Error("Not initialized");
    }
    if (this.sam === null) {
      if (this.tile === null) {
        throw new Error("tile is null");
      }
      const spawnTile = this.player.canBuild(UnitType.SAMLauncher, this.tile);
      if (spawnTile === false) {
        console.warn("cannot build SAM Launcher");
        this.active = false;
        return;
      }
      this.sam = this.player.buildUnit(UnitType.SAMLauncher, spawnTile, {});
    }

    if (this.sam.isUnderConstruction()) {
      return;
    }

    if (!this.sam.isActive()) {
      this.active = false;
      return;
    }

    if (this.player !== this.sam.owner()) {
      this.player = this.sam.owner();
    }

    const reload = this.mg.config().SAMCooldown();
    while (this.sam.missileTimerQueue().length > 0) {
      const frontTime = this.sam.missileTimerQueue()[0];
      const cooldown = reload - (this.mg.ticks() - frontTime);

      if (cooldown > 0) {
        break;
      }
      this.sam.reloadMissile();
    }
    if (this.sam.isInCooldown()) {
      return;
    }

    // Nothing in the air anywhere: nothing to plan. unitCount is memoised
    // per unit-list version, so this is one shared walk a tick.
    const flying =
      SAM_NUKE_TARGETS.some((t) => this.mg.unitCount(t) > 0) ||
      SamTargetAircraft.types.some((t) => this.mg.unitCount(t) > 0);
    if (!flying) return;

    for (const target of samShots(this.mg, this.sam)) {
      if (this.sam.isInCooldown()) break;
      if (!target.isActive() || target.targetedBySAM()) continue;
      this.sam.launch();
      target.setTargetedBySAM(true);
      this.mg.addExecution(
        new SAMMissileExecution(
          this.sam.tile(),
          this.sam.owner(),
          this.sam,
          target,
          target.tile(),
        ),
      );
    }
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return SAMLauncherExecutionSnapshot.write({
      active: this.active,
      initialized: this.mg !== undefined,
      player: w.player(this.player),
      tile: this.tile,
      sam: w.unitOrNull(this.sam),
    });
  }

  restoreSnapshot(s: SAMLauncherState, r: SnapshotReader): void {
    this.active = s.active;
    if (s.initialized) this.mg = r.game;
    this.player = r.player(s.player);
    this.tile = s.tile;
    this.sam = r.unitOrNull(s.sam);
  }
}

const SAMLauncherStateSchema = z.object({
  active: z.boolean(),
  initialized: z.boolean(),
  player: zPlayerRef(),
  tile: zInt().nullable(),
  sam: zRef().nullable(),
});
type SAMLauncherState = z.infer<typeof SAMLauncherStateSchema>;

// The old fields held the pre-aimed targeting a SAM kept between ticks.
const dropTargeting = ({
  lastLevel: _l,
  targeting: _t,
  network: _n,
  networkKey: _k,
  pseudoRandom: _r,
  ...d
}: Record<string, unknown>) => d;

export const SAMLauncherExecutionSnapshot = execSnapshotType({
  name: "SAMLauncher",
  version: 3,
  schema: SAMLauncherStateSchema,
  cls: () => SAMLauncherExecution,
  migrations: {
    1: (d) => ({ ...d, network: [], networkKey: "" }),
    2: dropTargeting,
  },
});
