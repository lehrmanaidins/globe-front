import { PlayerID } from "@openfront/engine-api/game/GameTypes";
import { zPlayerRef } from "@openfront/engine-lib/snapshot/SnapshotType";
import { z } from "zod";
import { Execution, Game, Player } from "../game/Game";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import type {
  ExecRecord,
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";

export type DiplomacyAction =
  | "declare_war"
  | "peace"
  | "intel_request"
  | "intel_stop";

/**
 * One player's diplomatic move toward another: declaring war, offering (or
 * accepting) peace, and offering, accepting or dropping shared intelligence
 * with an ally. The rules live on Player; this applies an intent.
 */
export class DiplomacyExecution implements Execution {
  private active = true;
  private target: Player | null = null;

  constructor(
    private player: Player,
    private targetID: PlayerID,
    private action: DiplomacyAction,
  ) {}

  init(mg: Game, _: number): void {
    if (!mg.hasPlayer(this.targetID)) {
      console.warn(`DiplomacyExecution: target ${this.targetID} not found`);
      this.active = false;
      return;
    }
    this.target = mg.player(this.targetID);
  }

  tick(_: number): void {
    this.active = false;
    const target = this.target;
    if (target === null || target === this.player) return;
    switch (this.action) {
      case "declare_war":
        this.player.declareWar(target);
        return;
      case "peace":
        this.player.requestPeace(target);
        return;
      case "intel_request":
        this.player.requestSharedIntel(target);
        return;
      case "intel_stop":
        this.player.stopSharedIntel(target);
        return;
    }
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return DiplomacyExecutionSnapshot.write({
      active: this.active,
      player: w.player(this.player),
      target: this.target === null ? null : w.player(this.target),
      targetID: this.targetID,
      action: this.action,
    });
  }

  restoreSnapshot(s: DiplomacyState, r: SnapshotReader): void {
    this.active = s.active;
    this.player = r.player(s.player);
    this.target = s.target === null ? null : r.player(s.target);
    this.targetID = s.targetID;
    this.action = s.action;
  }
}

const DiplomacyStateSchema = z.object({
  active: z.boolean(),
  player: zPlayerRef(),
  target: zPlayerRef().nullable(),
  targetID: z.string(),
  action: z.enum(["declare_war", "peace", "intel_request", "intel_stop"]),
});
type DiplomacyState = z.infer<typeof DiplomacyStateSchema>;

export const DiplomacyExecutionSnapshot = execSnapshotType({
  name: "Diplomacy",
  version: 1,
  schema: DiplomacyStateSchema,
  cls: () => DiplomacyExecution,
});
