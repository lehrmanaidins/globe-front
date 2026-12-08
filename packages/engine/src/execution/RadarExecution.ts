import { outwardAim } from "@openfront/engine-lib/game/Detection";
import { zRef } from "@openfront/engine-lib/snapshot/SnapshotType";
import { z } from "zod";
import { Execution, Game, Unit } from "../game/Game";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import type {
  ExecRecord,
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";

/**
 * A finished radar. It sees a 60° cone of the sky (Detection.radarSees): at
 * first facing away from its owner's land (outwardAim); its owner can turn
 * it (AimRadarExecution). A SAM it links to fires at whatever it sees
 * (Detection.linkedRadars), and the client asks the shared detection rule
 * which hidden units a player's radars see.
 */
export class RadarExecution implements Execution {
  private active = true;

  constructor(private radar: Unit) {}

  private mg: Game;

  init(mg: Game, ticks: number): void {
    this.mg = mg;
  }

  tick(ticks: number): void {
    if (!this.radar.isActive()) {
      this.active = false;
      return;
    }
    if (this.radar.radarAim() === undefined) {
      this.radar.aimRadar(
        outwardAim(this.mg, this.radar.owner().smallID(), this.radar.tile()),
        0,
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
    return RadarExecutionSnapshot.write({
      active: this.active,
      radar: w.unit(this.radar),
    });
  }

  restoreSnapshot(s: RadarState, r: SnapshotReader): void {
    this.mg = r.game;
    this.active = s.active;
    this.radar = r.unit(s.radar);
  }
}

const RadarStateSchema = z.object({
  active: z.boolean(),
  radar: zRef(),
});
type RadarState = z.infer<typeof RadarStateSchema>;

export const RadarExecutionSnapshot = execSnapshotType({
  name: "Radar",
  version: 1,
  schema: RadarStateSchema,
  cls: () => RadarExecution,
});
