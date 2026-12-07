import { TileRef } from "@openfront/engine-api/game/GameMap";
import { MessageType, UnitType } from "@openfront/engine-api/game/GameTypes";
import { renderNumber } from "@openfront/engine-lib/Format";
import {
  zInt,
  zPlayerRef,
  zRef,
  zTile,
} from "@openfront/engine-lib/snapshot/SnapshotType";
import { findClosestBy } from "@openfront/engine-lib/Util";
import { z } from "zod";
import { Execution, Game, Player, Unit } from "../game/Game";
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

export class TradeShipExecution implements Execution {
  private active = true;
  private mg: Game;
  private tradeShip: Unit | undefined;
  private wasCaptured = false;
  private pathFinder: WaterPathFinder;
  private tilesTraveled = 0;
  private motionPlanId = 1;
  private motionPlanDst: TileRef | null = null;
  /** The oil rig this ship loaded at, once it has; it is then sailing back to a port. */
  private oilRig: Unit | null = null;

  constructor(
    private origOwner: Player,
    private srcPort: Unit,
    private _dstPort: Unit,
  ) {}

  init(mg: Game, ticks: number): void {
    this.mg = mg;
    const stagger = mg.nextShipStagger("tradeShip");
    this.pathFinder = new WaterPathFinder(mg, stagger, true); // memoized: port tile to port tile repeats
  }

  tick(ticks: number): void {
    if (this.pathFinder.rebuilt) {
      this.motionPlanDst = null; // Force motion plan re-recording
    }

    if (this.tradeShip === undefined) {
      const spawn = this.origOwner.canBuild(
        UnitType.TradeShip,
        this.srcPort.tile(),
      );
      if (spawn === false) {
        console.warn(`cannot build trade ship`);
        this.active = false;
        return;
      }
      this.tradeShip = this.origOwner.buildUnit(UnitType.TradeShip, spawn, {
        targetUnit: this._dstPort,
        lastSetSafeFromPirates: ticks,
      });
      this.mg.stats().boatSendTrade(this.origOwner, this._dstPort.owner());
    }

    if (!this.tradeShip.isActive()) {
      this.active = false;
      return;
    }

    const tradeShipOwner = this.tradeShip.owner();
    const dstPortOwner = this._dstPort.owner();
    if (this.wasCaptured !== true && this.origOwner !== tradeShipOwner) {
      // Store as variable in case ship is recaptured by previous owner
      this.wasCaptured = true;
      this.mg.displayMessage(
        "events_display.trade_ship_captured",
        MessageType.UNIT_DESTROYED,
        this.origOwner.id(),
        undefined,
        { name: tradeShipOwner.displayName() },
        this.tradeShip.id(),
        tradeShipOwner.id(),
      );
    }

    const curTile = this.tradeShip.tile();

    if (this.oilRig !== null && !this.wasCaptured) {
      // Loaded with oil and sailing home: any port of the ship's owner will do.
      if (!this.isOwnPort(this._dstPort, tradeShipOwner, curTile)) {
        if (!this.retarget(this.nearestOwnPort(tradeShipOwner, curTile))) {
          return;
        }
      }
    } else {
      // If a player captures another player's port while trading we should
      // delete the ship. An oil rig is the exception: a player's ports ship its
      // own rigs' oil too.
      if (!this.toOilRig() && dstPortOwner.id() === this.srcPort.owner().id()) {
        this.tradeShip.delete(false);
        this.active = false;
        return;
      }

      if (
        !this.wasCaptured &&
        (!this._dstPort.isActive() ||
          !(
            tradeShipOwner.canTrade(dstPortOwner) ||
            (this.toOilRig() && dstPortOwner === tradeShipOwner)
          ))
      ) {
        this.tradeShip.delete(false);
        this.active = false;
        return;
      }
    }

    if (
      this.wasCaptured &&
      (tradeShipOwner !== dstPortOwner || !this._dstPort.isActive())
    ) {
      if (!this.retarget(this.nearestOwnPort(tradeShipOwner, curTile))) {
        return;
      }
    }

    if (curTile === this.dstPort()) {
      this.arrive(curTile);
      return;
    }

    const dst = this._dstPort.tile();
    const result = this.pathFinder.next(curTile, dst);

    switch (result.status) {
      case PathStatus.NEXT:
        if (dst !== this.motionPlanDst) {
          this.motionPlanId++;
          const from = result.node;
          const path = this.pathFinder.pathForTraversal(from, dst);

          this.mg.recordMotionPlan({
            kind: "grid",
            unitId: this.tradeShip.id(),
            planId: this.motionPlanId,
            startTick: ticks + 1,
            ticksPerStep: 1,
            path,
          });
          this.motionPlanDst = dst;
        }
        // Update safeFromPirates status
        if (this.mg.isWater(result.node) && this.mg.isShoreline(result.node)) {
          this.tradeShip.setSafeFromPirates();
        }
        this.tradeShip.move(result.node);
        this.tilesTraveled++;
        break;
      case PathStatus.COMPLETE:
        this.arrive(curTile);
        return;
      case PathStatus.NOT_FOUND:
        console.warn("captured trade ship cannot find route");
        if (this.tradeShip.isActive()) {
          this.tradeShip.delete(false);
        }
        this.active = false;
        return;
    }
  }

  /**
   * Reached the destination. At an oil rig the ship loads and turns back to
   * its owner's nearest port; everywhere else the voyage ends and pays.
   */
  private arrive(curTile: TileRef) {
    if (!this.toOilRig()) {
      this.complete();
      return;
    }
    this.oilRig = this._dstPort;
    const ship = this.tradeShip!;
    const home = this.isOwnPort(this.srcPort, ship.owner(), curTile)
      ? this.srcPort
      : this.nearestOwnPort(ship.owner(), curTile);
    this.retarget(home);
  }

  /** A finished, standing port of `owner` reachable by water from `from`. */
  private isOwnPort(port: Unit, owner: Player, from: TileRef): boolean {
    const component = this.mg.getWaterComponent(from);
    return (
      port.type() === UnitType.Port &&
      port.owner() === owner &&
      port.isActive() &&
      !port.isMarkedForDeletion() &&
      !port.isUnderConstruction() &&
      component !== null &&
      this.mg.hasWaterComponent(port.tile(), component)
    );
  }

  private nearestOwnPort(owner: Player, from: TileRef): Unit | null {
    return findClosestBy(
      owner.units(UnitType.Port),
      (port) => this.mg.manhattanDist(port.tile(), from),
      (port) => this.isOwnPort(port, owner, from),
    );
  }

  /** Sends the ship to `port`, or sinks it if there is none. */
  private retarget(port: Unit | null): boolean {
    const ship = this.tradeShip!;
    if (port === null) {
      ship.delete(false);
      this.active = false;
      return false;
    }
    this._dstPort = port;
    ship.setTargetUnit(port);
    // Plan-driven units don't emit per-tick unit updates, so force a sync for the new target.
    ship.touch();
    this.motionPlanDst = null;
    return true;
  }

  private complete() {
    this.active = false;
    this.tradeShip!.delete(false);
    const gold = this.mg
      .config()
      .tradeShipGold(this.tilesTraveled, this.tradeShip!.owner());

    if (this.wasCaptured && this.tradeShip!.owner() === this.origOwner) {
      // Retaken by its original owner: the payout stands, but nobody pirated it.
      this.origOwner.addGold(gold, this._dstPort.tile());
    } else if (this.wasCaptured) {
      this.tradeShip!.owner().addGold(gold, this._dstPort.tile());
      this.tradeShip!.owner().addPiracyGold(gold);
      this.mg.displayMessage(
        "events_display.received_gold_from_captured_ship",
        MessageType.CAPTURED_ENEMY_UNIT,
        this.tradeShip!.owner().id(),
        gold,
        {
          gold: renderNumber(gold),
          name: this.origOwner.displayName(),
        },
        undefined,
        this.origOwner.id(),
      );
      // Record stats
      this.mg
        .stats()
        .boatCapturedTrade(this.tradeShip!.owner(), this.origOwner, gold);
    } else if (this.oilRig !== null) {
      // Back from an oil rig: the ship's owner sells the oil at this port, and
      // the rig's owner, if someone else, earns the same, as in port trade.
      const owner = this.tradeShip!.owner();
      owner.addGold(gold, this._dstPort.tile());
      owner.addTradeGold(gold);
      const rigOwner = this.oilRig.owner();
      if (
        rigOwner !== owner &&
        this.oilRig.isActive() &&
        owner.canTrade(rigOwner)
      ) {
        rigOwner.addGold(gold, this.oilRig.tile());
        rigOwner.addTradeGold(gold);
      }
      this.mg.stats().boatArriveTrade(owner, rigOwner, gold);
    } else {
      this.srcPort.owner().addGold(gold, this.srcPort.tile());
      this._dstPort.owner().addGold(gold, this._dstPort.tile());
      this.srcPort.owner().addTradeGold(gold);
      this._dstPort.owner().addTradeGold(gold);
      // Record stats
      this.mg
        .stats()
        .boatArriveTrade(this.srcPort.owner(), this._dstPort.owner(), gold);
    }
    return;
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  dstPort(): TileRef {
    return this._dstPort.tile();
  }

  /** Bound for an oil rig rather than a port. */
  private toOilRig(): boolean {
    return this._dstPort.type() === UnitType.OilRig;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return TradeShipExecutionSnapshot.write({
      active: this.active,
      initialized: this.mg !== undefined,
      tradeShip: this.tradeShip === undefined ? null : w.unit(this.tradeShip),
      wasCaptured: this.wasCaptured,
      pathFinder:
        this.pathFinder === undefined
          ? null
          : waterPathFinderState(this.pathFinder),
      tilesTraveled: this.tilesTraveled,
      motionPlanId: this.motionPlanId,
      motionPlanDst: this.motionPlanDst,
      origOwner: w.player(this.origOwner),
      srcPort: w.unit(this.srcPort),
      dstPort: w.unit(this._dstPort),
      oilRig: this.oilRig === null ? null : w.unit(this.oilRig),
    });
  }

  restoreSnapshot(s: TradeShipExecutionState, r: SnapshotReader): void {
    this.active = s.active;
    if (s.initialized) this.mg = r.game;
    this.tradeShip = s.tradeShip === null ? undefined : r.unit(s.tradeShip);
    this.wasCaptured = s.wasCaptured;
    if (s.pathFinder !== null) {
      this.pathFinder = restoreWaterPathFinder(r.game, s.pathFinder);
    }
    this.tilesTraveled = s.tilesTraveled;
    this.motionPlanId = s.motionPlanId;
    this.motionPlanDst = s.motionPlanDst;
    this.origOwner = r.player(s.origOwner);
    this.srcPort = r.unit(s.srcPort);
    this._dstPort = r.unit(s.dstPort);
    this.oilRig =
      s.oilRig === null || s.oilRig === undefined ? null : r.unit(s.oilRig);
  }
}

const TradeShipExecutionStateSchema = z.object({
  active: z.boolean(),
  initialized: z.boolean(),
  tradeShip: zRef().nullable(),
  wasCaptured: z.boolean(),
  /** Null before init(). */
  pathFinder: WaterPathFinderSchema.nullable(),
  tilesTraveled: zInt(),
  motionPlanId: zInt(),
  motionPlanDst: zTile().nullable(),
  origOwner: zPlayerRef(),
  srcPort: zRef(),
  dstPort: zRef(),
  /** Set once the ship has loaded at an oil rig; absent in older snapshots. */
  oilRig: zRef().nullable().optional(),
});
type TradeShipExecutionState = z.infer<typeof TradeShipExecutionStateSchema>;

export const TradeShipExecutionSnapshot = execSnapshotType({
  name: "TradeShip",
  version: 1,
  schema: TradeShipExecutionStateSchema,
  cls: () => TradeShipExecution,
});
