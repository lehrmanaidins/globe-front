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
 * A finished radar. It does nothing on its own: SAM launchers count the
 * radars near them (SAMLauncherExecution), and the client asks the shared
 * detection rule which hidden units a player's radars see. This execution
 * only lives as long as the radar does, like the other structures'.
 */
export class RadarExecution implements Execution {
  private active = true;

  constructor(private radar: Unit) {}

  init(mg: Game, ticks: number): void {}

  tick(ticks: number): void {
    if (!this.radar.isActive()) {
      this.active = false;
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
