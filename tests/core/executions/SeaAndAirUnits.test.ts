import {
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import {
  detectionRanges,
  unitVisibleTo,
} from "@openfront/engine-lib/game/Detection";
import {
  AirportExecution,
  AirStrikeExecution,
  TradePlaneExecution,
} from "@openfront/engine/execution/AirExecutions";
import { ConstructionExecution } from "@openfront/engine/execution/ConstructionExecution";
import { PortExecution } from "@openfront/engine/execution/PortExecution";
import { SAMLauncherExecution } from "@openfront/engine/execution/SAMLauncherExecution";
import {
  HydrophoneExecution,
  OIL_RIG_INTERVAL,
  OilRigExecution,
} from "@openfront/engine/execution/SeaStructureExecutions";
import { SubmarineExecution } from "@openfront/engine/execution/SubmarineExecution";
import { TradeShipExecution } from "@openfront/engine/execution/TradeShipExecution";
import { WarshipExecution } from "@openfront/engine/execution/WarshipExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { vi } from "vitest";
import { setup } from "../../util/Setup";
import { expectSnapshotRoundTrip } from "../../util/Snapshot";
import { TestConfig } from "../../util/TestConfig";
import { executeTicks } from "../../util/utils";

// 16 x 16: land in columns 0..7, sea from column 8.
const MAP = "half_land_half_ocean";
const COAST = 7;

const friendly = (a: unknown, b: unknown) =>
  (a as Player).isFriendly(b as Player);

function humans(...ids: string[]): PlayerInfo[] {
  return ids.map((id) => new PlayerInfo(id, PlayerType.Human, null, id));
}

function conquerColumns(game: Game, p: Player, y0: number, y1: number) {
  for (let x = 0; x <= COAST; x++) {
    for (let y = y0; y < y1; y++) {
      const t = game.ref(x, y);
      if (game.isLand(t)) p.conquer(t);
    }
  }
}

async function seaGame() {
  const game = await setup(
    MAP,
    { infiniteGold: true, instantBuild: true, infiniteTroops: true },
    humans("a", "b"),
  );
  const a = game.player("a");
  const b = game.player("b");
  conquerColumns(game, a, 0, 8);
  conquerColumns(game, b, 8, 16);
  executeTicks(game, 2);
  return { game, a, b };
}

describe("sea structures", () => {
  test("a hydrophone or oil rig stands on water off its owner's coast", async () => {
    const { game, a } = await seaGame();
    expect(game.isWater(game.ref(COAST + 2, 3))).toBe(true);
    expect(a.canBuild(UnitType.Hydrophone, game.ref(COAST + 2, 3))).toBe(
      game.ref(COAST + 2, 3),
    );
    // Asked for inland, it goes to the nearest water instead.
    const fromLand = a.canBuild(UnitType.Hydrophone, game.ref(5, 3));
    expect(fromLand).toBe(game.ref(COAST + 1, 3));

    game.addExecution(
      new ConstructionExecution(a, UnitType.Hydrophone, game.ref(COAST + 2, 3)),
    );
    executeTicks(game, 3);
    const [hydrophone] = a.units(UnitType.Hydrophone);
    expect(hydrophone).toBeDefined();
    // Unowned water doesn't make the player sweep delete it.
    executeTicks(game, 20);
    expect(hydrophone.isActive()).toBe(true);
  });

  test("a sea structure snaps to the nearest water it can stand on", async () => {
    const { game, a } = await seaGame();
    // Asked for on our own coast: the nearest water off it.
    const spot = a.canBuild(UnitType.OilRig, game.ref(COAST, 3));
    expect(spot).not.toBe(false);
    expect(game.isWater(spot as number)).toBe(true);
    expect(game.manhattanDist(spot as number, game.ref(COAST, 3))).toBe(1);
    // Too near another structure: moved to the nearest tile clear of it
    // (structures stand structureMinDist apart), and built there.
    const other = game.ref(COAST + 1, 0);
    a.buildUnit(UnitType.Hydrophone, other, {});
    const asked = game.ref(COAST + 1, 13);
    expect(a.canBuild(UnitType.OilRig, asked)).toBe(game.ref(COAST + 2, 15));
    game.addExecution(new ConstructionExecution(a, UnitType.OilRig, asked));
    executeTicks(game, 3);
    expect(a.units(UnitType.OilRig).map((u) => u.tile())).toEqual([
      game.ref(COAST + 2, 15),
    ]);
  });

  test("oil rigs reach further out to sea from the rigs already there", async () => {
    // Short reach and spacing, to fit this small sea.
    class ShortReach extends TestConfig {
      seaStructureMaxCoastDistance(): number {
        return 3;
      }
      structureMinDist(): number {
        return 1;
      }
    }
    const game = await setup(
      MAP,
      { infiniteGold: true, instantBuild: true, infiniteTroops: true },
      humans("a", "b"),
      undefined,
      ShortReach,
    );
    const a = game.player("a");
    conquerColumns(game, a, 0, 16);
    executeTicks(game, 2);
    const far = game.ref(COAST + 6, 3);
    // Out of reach of the coast: it snaps back toward it.
    expect(a.canBuild(UnitType.OilRig, far)).not.toBe(far);

    const rig = a.buildUnit(UnitType.OilRig, game.ref(COAST + 3, 3), {});
    game.addExecution(new OilRigExecution(rig));
    // 3 on from that rig: now in reach, for an oil rig only.
    expect(a.canBuild(UnitType.OilRig, far)).toBe(far);
    expect(a.canBuild(UnitType.Hydrophone, far)).not.toBe(far);
  });

  test("an oil rig earns nothing by itself", async () => {
    const { game, a } = await seaGame();
    const rig = a.buildUnit(UnitType.OilRig, game.ref(COAST + 2, 3), {});
    game.addExecution(new OilRigExecution(rig));
    const addGold = vi.spyOn(a, "addGold");
    executeTicks(game, OIL_RIG_INTERVAL * 5);
    expect(addGold.mock.calls.filter(([, at]) => at === rig.tile())).toEqual(
      [],
    );
  });

  test("ports send trade ships to oil rigs, their owner's too", async () => {
    const { game, a, b } = await seaGame();
    game.makePeace(a, b); // No trade at war.
    const port = a.buildUnit(UnitType.Port, game.ref(COAST, 3), {});
    const mine = a.buildUnit(UnitType.OilRig, game.ref(COAST + 6, 2), {});
    const theirs = b.buildUnit(UnitType.OilRig, game.ref(COAST + 6, 14), {});
    const exec = new PortExecution(port);
    exec.init(game, game.ticks());
    const targets = exec.tradingPorts().map((w) => w.port);
    expect(targets).toContain(mine);
    expect(targets).toContain(theirs);
    // An unfinished rig takes no ships yet.
    mine.setUnderConstruction(true);
    expect(exec.tradingPorts().map((w) => w.port)).not.toContain(mine);
  });

  test("a trade ship loads at your rig, then is paid back at a port", async () => {
    const { game, a } = await seaGame();
    const port = a.buildUnit(UnitType.Port, game.ref(COAST, 3), {});
    const rig = a.buildUnit(UnitType.OilRig, game.ref(COAST + 6, 6), {});
    const addGold = vi.spyOn(a, "addGold");
    game.addExecution(new TradeShipExecution(a, port, rig));
    executeTicks(game, 2);
    const [ship] = a.units(UnitType.TradeShip);
    expect(ship).toBeDefined();
    // Out to the rig: nothing paid there.
    let reached = false;
    for (let i = 0; i < 40 && !reached; i++) {
      executeTicks(game, 1);
      reached = ship.tile() === rig.tile();
    }
    expect(reached).toBe(true);
    executeTicks(game, 1);
    expect(ship.isActive()).toBe(true);
    expect(ship.targetUnit()).toBe(port);
    expect(addGold).not.toHaveBeenCalled();
    // Back home: paid once, at the port.
    executeTicks(game, 40);
    expect(ship.isActive()).toBe(false);
    expect(addGold).toHaveBeenCalledTimes(1);
    expect(addGold.mock.calls[0][1]).toBe(port.tile());
    expect(addGold.mock.calls[0][0]).toBeGreaterThan(0n);
  });

  test("oil from another player's rig pays both, once back at port", async () => {
    const { game, a, b } = await seaGame();
    game.makePeace(a, b); // No trade at war.
    const port = a.buildUnit(UnitType.Port, game.ref(COAST, 3), {});
    const rig = b.buildUnit(UnitType.OilRig, game.ref(COAST + 6, 12), {});
    const paidA = vi.spyOn(a, "addGold");
    const paidB = vi.spyOn(b, "addGold");
    game.addExecution(new TradeShipExecution(a, port, rig));
    executeTicks(game, 100);
    expect(a.units(UnitType.TradeShip)).toHaveLength(0);
    expect(paidA.mock.calls.map(([, at]) => at)).toEqual([port.tile()]);
    expect(paidB.mock.calls.map(([, at]) => at)).toEqual([rig.tile()]);
    expect(paidA.mock.calls[0][0]).toBe(paidB.mock.calls[0][0]);
  });

  test("a loaded ship whose port is gone docks at its owner's nearest other port", async () => {
    const { game, a } = await seaGame();
    const port = a.buildUnit(UnitType.Port, game.ref(COAST, 1), {});
    const other = a.buildUnit(UnitType.Port, game.ref(COAST, 6), {});
    const rig = a.buildUnit(UnitType.OilRig, game.ref(COAST + 6, 3), {});
    const addGold = vi.spyOn(a, "addGold");
    game.addExecution(new TradeShipExecution(a, port, rig));
    executeTicks(game, 2);
    const [ship] = a.units(UnitType.TradeShip);
    for (let i = 0; i < 40 && ship.targetUnit() !== port; i++) {
      executeTicks(game, 1);
    }
    expect(ship.targetUnit()).toBe(port);
    port.delete(false);
    executeTicks(game, 60);
    expect(ship.isActive()).toBe(false);
    expect(addGold.mock.calls.map(([, at]) => at)).toEqual([other.tile()]);
  });

  test("snapshot keeps a loaded ship heading home", async () => {
    const { game, a } = await seaGame();
    const port = a.buildUnit(UnitType.Port, game.ref(COAST, 3), {});
    const rig = a.buildUnit(UnitType.OilRig, game.ref(COAST + 6, 6), {});
    game.addExecution(new TradeShipExecution(a, port, rig));
    executeTicks(game, 2);
    const [ship] = a.units(UnitType.TradeShip);
    for (let i = 0; i < 40 && ship.targetUnit() !== port; i++) {
      executeTicks(game, 1);
    }
    expect(ship.targetUnit()).toBe(port);
    await expectSnapshotRoundTrip(game, MAP, 60);
  });

  test("an enemy warship left alone by the rig takes it over", async () => {
    const { game, a, b } = await seaGame();
    const rig = a.buildUnit(UnitType.OilRig, game.ref(COAST + 4, 3), {});
    game.addExecution(new OilRigExecution(rig));
    const ship = b.buildUnit(UnitType.Warship, game.ref(COAST + 5, 3), {
      patrolTile: game.ref(COAST + 5, 3),
    });
    // Parked, so it stays in capture range.
    ship.setTargetTile(ship.tile());
    executeTicks(
      game,
      game.config().oilRigCaptureTicks() + 2 * OIL_RIG_INTERVAL,
    );
    expect(rig.owner()).toBe(b);
  });

  test("a warship sails up to an enemy oil rig and captures it, unshelled", async () => {
    const { game, a, b } = await seaGame();
    const rig = a.buildUnit(UnitType.OilRig, game.ref(COAST + 4, 3), {});
    game.addExecution(new OilRigExecution(rig));
    // Out of capture range to start with.
    const start = game.ref(COAST + 6, 13);
    expect(game.euclideanDistSquared(start, rig.tile())).toBeGreaterThan(
      game.config().oilRigCaptureRange() ** 2,
    );
    const ship = b.buildUnit(UnitType.Warship, start, { patrolTile: start });
    game.addExecution(new WarshipExecution(ship));
    for (let t = 0; t < 400 && rig.owner() !== b; t++) executeTicks(game, 1);
    expect(rig.owner()).toBe(b);
    expect(rig.health()).toBe(rig.maxHealth());
  });

  test("a port's health grows with its level", async () => {
    const { game, a } = await seaGame();
    const port = a.buildUnit(UnitType.Port, game.ref(COAST, 3), {});
    expect(port.maxHealth()).toBe(1000);
    expect(port.health()).toBe(1000);
    port.modifyHealth(-400);
    port.increaseLevel();
    // The new level brings its own health; the damage stays.
    expect(port.maxHealth()).toBe(2000);
    expect(port.health()).toBe(1600);
    // At zero it goes, whatever its level.
    port.increaseLevel();
    port.modifyHealth(-port.health());
    expect(port.isActive()).toBe(false);
  });

  test("a warship shells an enemy port until it sinks, level and all", async () => {
    const { game, a, b } = await seaGame();
    const port = b.buildUnit(UnitType.Port, game.ref(COAST, 12), {});
    port.increaseLevel();
    expect(port.health()).toBe(2000);
    const warship = a.buildUnit(UnitType.Warship, game.ref(COAST + 3, 12), {
      patrolTile: game.ref(COAST + 3, 12),
    });
    warship.setTargetTile(warship.tile());
    game.addExecution(new WarshipExecution(warship));
    executeTicks(game, 30);
    expect(port.isActive()).toBe(true);
    expect(port.health()).toBeLessThan(2000);
    // Shells take health, not levels.
    expect(port.level()).toBe(2);
    for (let t = 0; t < 600 && port.isActive(); t++) executeTicks(game, 1);
    expect(port.isActive()).toBe(false);
  });

  test("a hydrophone hears submarines, not land units", async () => {
    const { game, a, b } = await seaGame();
    const sub = b.buildUnit(UnitType.Submarine, game.ref(COAST + 6, 12), {
      patrolTile: game.ref(COAST + 6, 12),
    });
    const ranges = detectionRanges(game.config());
    expect(unitVisibleTo(game, sub, ranges, friendly, b)).toBe(true);
    expect(unitVisibleTo(game, sub, ranges, friendly, a)).toBe(false);
    a.buildUnit(UnitType.Hydrophone, game.ref(COAST + 2, 3), {});
    expect(unitVisibleTo(game, sub, ranges, friendly, a)).toBe(true);
  });

  test("snapshot round trip", async () => {
    const { game, a, b } = await seaGame();
    const h = a.buildUnit(UnitType.Hydrophone, game.ref(COAST + 2, 3), {});
    const rig = a.buildUnit(UnitType.OilRig, game.ref(COAST + 4, 8), {});
    game.addExecution(new HydrophoneExecution(h), new OilRigExecution(rig));
    b.buildUnit(UnitType.Port, game.ref(COAST, 12), {});
    game.addExecution(
      new SubmarineExecution({ owner: b, patrolTile: game.ref(COAST + 4, 12) }),
    );
    await expectSnapshotRoundTrip(game, MAP, 30);
  });
});

describe("submarines", () => {
  test("built from a port, hidden until it fires", async () => {
    const { game, a, b } = await seaGame();
    b.buildUnit(UnitType.Port, game.ref(COAST, 12), {});
    game.addExecution(
      new SubmarineExecution({ owner: b, patrolTile: game.ref(COAST + 3, 12) }),
    );
    executeTicks(game, 2);
    const [sub] = b.units(UnitType.Submarine);
    expect(sub).toBeDefined();
    const ranges = detectionRanges(game.config());
    expect(sub.isRevealed()).toBe(false);
    expect(unitVisibleTo(game, sub, ranges, friendly, a)).toBe(false);

    // An enemy warship in reach: the sub fires and gives itself away.
    const warship = a.buildUnit(UnitType.Warship, game.ref(COAST + 4, 12), {
      patrolTile: game.ref(COAST + 4, 12),
    });
    warship.setTargetTile(warship.tile());
    executeTicks(game, 3);
    expect(sub.isRevealed()).toBe(true);
    expect(unitVisibleTo(game, sub, ranges, friendly, a)).toBe(true);
  });

  test("a warship ignores a submarine it can't detect", async () => {
    const { game, a, b } = await seaGame();
    const sub = b.buildUnit(UnitType.Submarine, game.ref(COAST + 6, 12), {
      patrolTile: game.ref(COAST + 6, 12),
    });
    // The sub has no target of its own (it holds fire while nothing it
    // hunts is near) only if the warship is friendly-blind: give it a
    // torpedo cooldown so it can't fire, then check the warship.
    const exec = new WarshipExecution({
      owner: a,
      patrolTile: game.ref(COAST + 5, 12),
    });
    a.buildUnit(UnitType.Port, game.ref(COAST, 3), {});
    game.addExecution(exec);
    executeTicks(game, 2);
    const [warship] = a.units(UnitType.Warship);
    expect(warship).toBeDefined();
    expect(warship.targetUnit()).not.toBe(sub);
    a.buildUnit(UnitType.Hydrophone, game.ref(COAST + 2, 12), {});
    executeTicks(game, 2);
    expect(warship.targetUnit()).toBe(sub);
  });

  test("a submarine leaves trade ships alone: only warships take them", async () => {
    const { game, a, b } = await seaGame();
    const port = a.buildUnit(UnitType.Port, game.ref(COAST, 3), {});
    const ship = a.buildUnit(UnitType.TradeShip, game.ref(COAST + 4, 12), {
      targetUnit: port,
    });
    game.addExecution(
      new SubmarineExecution({ owner: b, patrolTile: game.ref(COAST + 6, 12) }),
    );
    executeTicks(game, 30);
    expect(ship.isActive()).toBe(true);
    expect(ship.owner()).toBe(a);
  });

  test("a loaded submarine launches an atom bomb, unseen", async () => {
    const { game, b } = await seaGame();
    const sub = b.buildUnit(UnitType.Submarine, game.ref(COAST + 6, 12), {
      patrolTile: game.ref(COAST + 6, 12),
    });
    expect(b.canBuild(UnitType.AtomBomb, game.ref(2, 2))).toBe(sub.tile());
    // Only atom bombs.
    expect(b.canBuild(UnitType.HydrogenBomb, game.ref(2, 2))).toBe(false);
    game.addExecution(
      new ConstructionExecution(b, UnitType.AtomBomb, game.ref(2, 2)),
    );
    executeTicks(game, 3);
    expect(sub.isInCooldown()).toBe(true);
    expect(sub.isRevealed()).toBe(false);
  });
});

describe("air units", () => {
  async function airGame() {
    const env = await seaGame();
    const { game, a, b } = env;
    const ap = a.buildUnit(UnitType.Airport, game.ref(2, 3), {});
    const bp = b.buildUnit(UnitType.Airport, game.ref(2, 12), {});
    return { ...env, ap, bp, game, a, b };
  }

  test("paratroopers take enemy land and attack from it", async () => {
    const { game, a, b } = await airGame();
    const target = game.ref(5, 13);
    expect(a.canBuild(UnitType.Paratrooper, target)).not.toBe(false);
    // Not onto your own land.
    expect(a.canBuild(UnitType.Paratrooper, game.ref(5, 3))).toBe(false);
    const troopsBefore = a.troops();
    game.addExecution(
      new AirStrikeExecution(a, UnitType.Paratrooper, target, 1000),
    );
    executeTicks(game, 2);
    expect(a.troops()).toBeLessThan(troopsBefore);
    for (let i = 0; i < 20 && game.owner(target) !== a; i++) {
      executeTicks(game, 1);
    }
    expect(game.owner(target)).toBe(a);
    executeTicks(game, 1);
    expect(a.outgoingAttacks().some((at) => at.target() === b)).toBe(true);
  });

  test("a bomber knocks a level off an enemy structure", async () => {
    const { game, a, b } = await airGame();
    const city = b.buildUnit(UnitType.City, game.ref(5, 13), {});
    city.increaseLevel();
    expect(city.level()).toBe(2);
    game.addExecution(
      new AirStrikeExecution(a, UnitType.Bomber, game.ref(5, 13)),
    );
    executeTicks(game, 20);
    expect(city.level()).toBe(1);
  });

  test("an enemy SAM shoots bombers down, not trade planes", async () => {
    const { game, a, b, ap, bp } = await airGame();
    const sam = b.buildUnit(UnitType.SAMLauncher, game.ref(4, 9), {});
    game.addExecution(new SAMLauncherExecution(b, null, sam));
    // Its side's radar, facing the incoming flights, cues it.
    b.buildUnit(UnitType.Radar, game.ref(4, 11), {}).aimRadar(
      game.ref(4, 3),
      0,
    );
    game.addExecution(new TradePlaneExecution(a, ap, bp));
    game.addExecution(
      new AirStrikeExecution(a, UnitType.Bomber, game.ref(5, 14)),
    );
    executeTicks(game, 2);
    const [bomber] = a.units(UnitType.Bomber);
    const [plane] = a.units(UnitType.TradePlane);
    expect(bomber).toBeDefined();
    expect(plane).toBeDefined();
    executeTicks(game, 6);
    expect(bomber.targetedBySAM()).toBe(true);
    expect(plane.targetedBySAM()).toBe(false);
  });

  test("a trade plane pays both airports' owners", async () => {
    const { game, a, b, ap, bp } = await airGame();
    game.makePeace(a, b); // No trade at war.
    const goldA = a.gold();
    const goldB = b.gold();
    game.addExecution(new TradePlaneExecution(a, ap, bp));
    executeTicks(game, 20);
    expect(a.units(UnitType.TradePlane)).toHaveLength(0);
    expect(a.gold()).toBeGreaterThan(goldA);
    expect(b.gold()).toBeGreaterThan(goldB);
  });

  test("snapshot round trip", async () => {
    const { game, a, ap, bp } = await airGame();
    game.addExecution(
      new AirportExecution(ap),
      new AirportExecution(bp),
      new TradePlaneExecution(a, ap, bp),
      new AirStrikeExecution(a, UnitType.Paratrooper, game.ref(5, 13), 500),
      new AirStrikeExecution(a, UnitType.Bomber, game.ref(4, 14)),
    );
    await expectSnapshotRoundTrip(game, MAP, 30);
  });
});
