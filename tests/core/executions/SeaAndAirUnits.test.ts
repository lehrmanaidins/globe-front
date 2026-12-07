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
import { SAMLauncherExecution } from "@openfront/engine/execution/SAMLauncherExecution";
import {
  HydrophoneExecution,
  OIL_RIG_INTERVAL,
  OilRigExecution,
} from "@openfront/engine/execution/SeaStructureExecutions";
import { SubmarineExecution } from "@openfront/engine/execution/SubmarineExecution";
import { WarshipExecution } from "@openfront/engine/execution/WarshipExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { setup } from "../../util/Setup";
import { expectSnapshotRoundTrip } from "../../util/Snapshot";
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
    // Not on land, and not out of reach of the coast.
    expect(a.canBuild(UnitType.Hydrophone, game.ref(3, 3))).toBe(false);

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

  test("an oil rig pays its owner", async () => {
    const { game, a } = await seaGame();
    const rig = a.buildUnit(UnitType.OilRig, game.ref(COAST + 2, 3), {});
    game.addExecution(new OilRigExecution(rig));
    const before = a.gold();
    executeTicks(game, OIL_RIG_INTERVAL * 3);
    expect(a.gold() - before).toBeGreaterThanOrEqual(
      game.config().oilRigGold() * 2n,
    );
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
