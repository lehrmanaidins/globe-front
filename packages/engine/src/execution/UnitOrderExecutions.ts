import { TileRef } from "@openfront/engine-api/game/GameMap";
import { UnitType } from "@openfront/engine-api/game/GameTypes";
import {
  zInt,
  zPlayerRef,
} from "@openfront/engine-lib/snapshot/SnapshotType";
import { z } from "zod";
import { Execution, Game, Player } from "../game/Game";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import type {
  ExecRecord,
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";

/**
 * Turns a player's finished radar to face `aim`. It is blind while it turns,
 * for radarTurnTicks.
 */
export class AimRadarExecution implements Execution {
  constructor(
    private player: Player,
    private unitId: number,
    private aim: TileRef,
  ) {}

  init(mg: Game, ticks: number): void {
    const radar = mg.unit(this.unitId);
    if (
      radar === undefined ||
      !radar.isActive() ||
      radar.type() !== UnitType.Radar ||
      radar.owner() !== this.player ||
      radar.isUnderConstruction() ||
      !mg.isValidRef(this.aim) ||
      this.aim === radar.tile()
    ) {
      console.warn(`cannot aim radar ${this.unitId}`);
      return;
    }
    radar.aimRadar(this.aim, mg.ticks() + mg.config().radarTurnTicks());
  }

  tick(ticks: number): void {}

  isActive(): boolean {
    return false;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return AimRadarExecutionSnapshot.write({
      player: w.player(this.player),
      unitId: this.unitId,
      aim: this.aim,
    });
  }

  restoreSnapshot(s: AimRadarState, r: SnapshotReader): void {
    this.player = r.player(s.player);
    this.unitId = s.unitId;
    this.aim = s.aim;
  }
}

const AimRadarStateSchema = z.object({
  player: zPlayerRef(),
  unitId: zInt(),
  // Untrusted intent data until init validates it.
  aim: zInt(),
});
type AimRadarState = z.infer<typeof AimRadarStateSchema>;

export const AimRadarExecutionSnapshot = execSnapshotType({
  name: "AimRadar",
  version: 1,
  schema: AimRadarStateSchema,
  cls: () => AimRadarExecution,
});
