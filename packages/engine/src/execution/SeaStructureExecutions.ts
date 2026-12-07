import { UnitType } from "@openfront/engine-api/game/GameTypes";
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

/**
 * A finished hydrophone. Like the radar it does nothing on its own: the
 * shared detection rule asks which hidden sea units a player's hydrophones
 * hear. It sinks when submarines or warships shoot it down to no health.
 */
export class HydrophoneExecution implements Execution {
  private active = true;

  constructor(private hydrophone: Unit) {}

  init(mg: Game, ticks: number): void {}

  tick(ticks: number): void {
    if (!this.hydrophone.isActive()) {
      this.active = false;
      return;
    }
    if (this.hydrophone.health() <= 0) {
      this.hydrophone.delete();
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
    return HydrophoneExecutionSnapshot.write({
      active: this.active,
      hydrophone: w.unit(this.hydrophone),
    });
  }

  restoreSnapshot(s: HydrophoneState, r: SnapshotReader): void {
    this.active = s.active;
    this.hydrophone = r.unit(s.hydrophone);
  }
}

const HydrophoneStateSchema = z.object({
  active: z.boolean(),
  hydrophone: zRef(),
});
type HydrophoneState = z.infer<typeof HydrophoneStateSchema>;

export const HydrophoneExecutionSnapshot = execSnapshotType({
  name: "Hydrophone",
  version: 1,
  schema: HydrophoneStateSchema,
  cls: () => HydrophoneExecution,
});

/** How often an oil rig checks for a capture, in ticks. */
export const OIL_RIG_INTERVAL = 10;

/**
 * A finished oil rig. It earns nothing by itself: like a port it is a trade
 * destination, and pays out when a trade ship reaches it (PortExecution
 * sends them, from its owner's ports and from those of players it trades
 * with; TradeShipExecution pays). An enemy
 * warship that stays within capture range, with no warship of the owner or
 * a friend there to contest it, takes the rig over after
 * oilRigCaptureTicks. Submarine torpedoes (and warship shells) can sink it.
 */
export class OilRigExecution implements Execution {
  private active = true;
  private mg: Game;
  /** The player whose warships are taking the rig, and since when. */
  private captor: Player | null = null;
  private captureStart = 0;

  constructor(private rig: Unit) {}

  init(mg: Game, ticks: number): void {
    this.mg = mg;
  }

  tick(ticks: number): void {
    if (!this.rig.isActive()) {
      this.active = false;
      return;
    }
    if (this.rig.health() <= 0) {
      this.rig.delete();
      this.active = false;
      return;
    }
    if (this.mg.ticks() % OIL_RIG_INTERVAL !== 0) return;
    this.checkCapture();
  }

  private checkCapture(): void {
    const mg = this.mg;
    const owner = this.rig.owner();
    const near = mg.nearbyUnits(
      this.rig.tile(),
      mg.config().oilRigCaptureRange(),
      UnitType.Warship,
    );
    let captor: Player | null = null;
    for (const { unit } of near) {
      const shipOwner = unit.owner();
      if (shipOwner === owner || shipOwner.isFriendly(owner)) {
        // Defended: the capture starts over.
        this.captor = null;
        return;
      }
      if (!shipOwner.canAttackPlayer(owner, true)) continue;
      // The nearest hostile ship's owner claims it (nearbyUnits is unordered,
      // so pick deterministically by player small id).
      if (captor === null || shipOwner.smallID() < captor.smallID()) {
        captor = shipOwner;
      }
    }
    if (captor === null) {
      this.captor = null;
      return;
    }
    if (this.captor !== captor) {
      this.captor = captor;
      this.captureStart = mg.ticks();
      return;
    }
    if (mg.ticks() - this.captureStart >= mg.config().oilRigCaptureTicks()) {
      captor.captureUnit(this.rig);
      this.captor = null;
    }
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return OilRigExecutionSnapshot.write({
      active: this.active,
      initialized: this.mg !== undefined,
      rig: w.unit(this.rig),
      captor: this.captor === null ? null : w.player(this.captor),
      captureStart: this.captureStart,
    });
  }

  restoreSnapshot(s: OilRigState, r: SnapshotReader): void {
    this.active = s.active;
    if (s.initialized) this.mg = r.game;
    this.rig = r.unit(s.rig);
    this.captor = s.captor === null ? null : r.player(s.captor);
    this.captureStart = s.captureStart;
  }
}

const OilRigStateSchema = z.object({
  active: z.boolean(),
  initialized: z.boolean(),
  rig: zRef(),
  captor: zPlayerRef().nullable(),
  captureStart: zInt(),
});
type OilRigState = z.infer<typeof OilRigStateSchema>;

export const OilRigExecutionSnapshot = execSnapshotType({
  name: "OilRig",
  version: 1,
  schema: OilRigStateSchema,
  cls: () => OilRigExecution,
});
