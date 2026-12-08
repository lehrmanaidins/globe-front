import {
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { GameUpdateType } from "@openfront/engine-api/game/GameUpdates";
import type { PlayerLike } from "@openfront/engine-api/game/ReadViews";
import { GameID } from "@openfront/engine-api/Schemas";
import {
  detectionRanges,
  HiddenUnits,
  inLiftedDome,
  outwardAim,
  radarFaces,
  radarSees,
  unitVisibleTo,
} from "@openfront/engine-lib/game/Detection";
import { inSamDome } from "@openfront/engine-lib/game/FlightAltitude";
import {
  packUnitUpdates,
  unpackUnitUpdates,
} from "@openfront/engine-lib/game/PackedUnitUpdates";
import { RadarExecution } from "@openfront/engine/execution/RadarExecution";
import { SpawnExecution } from "@openfront/engine/execution/SpawnExecution";
import { AimRadarExecution } from "@openfront/engine/execution/UnitOrderExecutions";
import { Game, Player, Unit } from "@openfront/engine/game/Game";
import { setup } from "../../util/Setup";
import { constructionExecution, executeTicks } from "../../util/utils";

const gameID: GameID = "game_id";
let game: Game;
let defender: Player;
let attacker: Player;
let bystander: Player;

const friendly = (a: PlayerLike, b: PlayerLike) =>
  (a as Player).isFriendly(b as Player);

function addPlayer(id: string, x: number, y: number): Player {
  const info = new PlayerInfo(id, PlayerType.Human, null, id);
  game.addPlayer(info);
  game.addExecution(new SpawnExecution(gameID, info, game.ref(x, y)));
  return game.player(id);
}

/** A finished radar of `owner`'s at (x, y), facing the tile at (ax, ay). */
function buildRadar(
  owner: Player,
  x: number,
  y: number,
  ax: number,
  ay: number,
): Unit {
  const radar = owner.buildUnit(UnitType.Radar, game.ref(x, y), {});
  radar.aimRadar(game.ref(ax, ay), 0);
  return radar;
}

/** An enemy atom bomb at (x, y), `alt` tiles up. */
function nukeAt(x: number, y: number, alt: number): Unit {
  const nuke = attacker.buildUnit(UnitType.AtomBomb, game.ref(x, y), {
    targetTile: game.ref(x + 2, y),
    trajectory: [game.ref(x, y), game.ref(x + 2, y)],
  });
  nuke.setAltitude(alt);
  return nuke;
}

// Structures stand only on their owner's land: the defender's spawn holds
// the tiles around (1, 1), so the radars that must last go there.
describe("Radar", () => {
  beforeEach(async () => {
    game = await setup("big_plains", {
      infiniteGold: true,
      instantBuild: true,
    });
    defender = addPlayer("defender_id", 1, 1);
    bystander = addPlayer("bystander_id", 120, 1);
    attacker = addPlayer("attacker_id", 60, 60);
    executeTicks(game, 2);
    constructionExecution(game, attacker, 60, 60, UnitType.MissileSilo);
  });

  describe("reach", () => {
    test("each level adds half what the last did, up to the farthest reach", () => {
      const config = game.config();
      expect([1, 2, 3, 4, 5].map((l) => config.radarRange(l))).toEqual([
        150, 225, 262.5, 282, 291,
      ]);
      expect(config.radarRange(40)).toBe(config.maxRadarRange());
      expect(config.maxRadarRange()).toBe(300);
    });

    test("the dome is lifted off the horizon", () => {
      const from = game.ref(0, 50);
      const at = game.ref(100, 50);
      // 100 tiles out, it must be 10 up (slope 0.1).
      expect(inLiftedDome(game, from, at, 9, 150, 0.1)).toBe(false);
      expect(inLiftedDome(game, from, at, 11, 150, 0.1)).toBe(true);
      // And within the range as the crow flies.
      expect(inLiftedDome(game, from, at, 120, 150, 0.1)).toBe(false);
      // The SAM dome takes the same lift.
      expect(inSamDome(100 * 100, 9, 150, 0.1)).toBe(false);
      expect(inSamDome(100 * 100, 11, 150, 0.1)).toBe(true);
      expect(inSamDome(100 * 100, 9, 150)).toBe(true);
    });

    test("a radar sees a 60° cone: 30° either side of its aim", () => {
      const r = game.ref(50, 50);
      const east = game.ref(60, 50);
      expect(radarFaces(game, r, east, game.ref(90, 50))).toBe(true);
      // 14° off.
      expect(radarFaces(game, r, east, game.ref(90, 60))).toBe(true);
      // 29.7° and 30.3° off.
      expect(radarFaces(game, r, east, game.ref(87, 71))).toBe(true);
      expect(radarFaces(game, r, east, game.ref(86, 71))).toBe(false);
      expect(radarFaces(game, r, east, game.ref(50, 90))).toBe(false);
      expect(radarFaces(game, r, east, game.ref(20, 50))).toBe(false);
    });
  });

  describe("aim", () => {
    test("a new radar faces away from its owner's land", () => {
      const radar = defender.buildUnit(UnitType.Radar, game.ref(1, 1), {});
      game.addExecution(new RadarExecution(radar));
      executeTicks(game, 2);
      const aim = radar.radarAim();
      expect(aim).toBeDefined();
      expect(aim).toBe(outwardAim(game, defender.smallID(), radar.tile()));
      // Its land lies to the south-east: it doesn't look over it.
      expect(radarFaces(game, radar.tile(), aim!, game.ref(10, 10))).toBe(
        false,
      );
    });

    test("with no land of its owner's around, it faces north", () => {
      const t = game.ref(150, 150);
      expect(outwardAim(game, defender.smallID(), t)).toBe(game.ref(150, 140));
    });

    test("re-aimed, it is blind while it turns", () => {
      const radar = buildRadar(defender, 1, 1, 11, 1);
      const nuke = nukeAt(20, 5, 30);
      const ranges = detectionRanges(game.config());
      expect(radarSees(game, radar, nuke.tile(), 30, ranges)).toBe(true);

      // Turned a little, still toward the nuke.
      game.addExecution(
        new AimRadarExecution(defender, radar.id(), game.ref(11, 3)),
      );
      executeTicks(game, 1);
      expect(radar.radarAim()).toBe(game.ref(11, 3));
      expect(radar.radarTurnUntil()).toBeGreaterThan(game.ticks());
      expect(radarSees(game, radar, nuke.tile(), 30, ranges)).toBe(false);

      executeTicks(game, game.config().radarTurnTicks());
      expect(radarSees(game, radar, nuke.tile(), 30, ranges)).toBe(true);
    });

    test("only its owner can turn it", () => {
      const radar = buildRadar(defender, 1, 1, 11, 1);
      game.addExecution(
        new AimRadarExecution(attacker, radar.id(), game.ref(1, 11)),
      );
      executeTicks(game, 1);
      expect(radar.radarAim()).toBe(game.ref(11, 1));
      expect(radar.radarTurnUntil()).toBe(0);
    });

    test("its aim and turn reach the client in the unit update", () => {
      const radar = buildRadar(defender, 1, 1, 11, 1);
      executeTicks(game, 1);
      game.addExecution(
        new AimRadarExecution(defender, radar.id(), game.ref(1, 11)),
      );
      const updates = executeTicksCollecting(2);
      const mine = updates.filter((u) => u.id === radar.id());
      const last = mine[mine.length - 1];
      expect(last?.radarAim).toBe(game.ref(1, 11));
      const packed = packUnitUpdates([last!]);
      const [round] = unpackUnitUpdates(
        packed.packedUnitUpdates,
        packed.packedMissileTimers,
      );
      expect(round.radarAim).toBe(game.ref(1, 11));
      expect(round.radarTurnUntil).toBe(last!.radarTurnUntil);
    });
  });

  describe("detection", () => {
    test("nukes, subs and craft in orbit are hidden; structures not", () => {
      for (const t of [
        UnitType.AtomBomb,
        UnitType.HydrogenBomb,
        UnitType.MIRV,
        UnitType.MIRVWarhead,
        UnitType.Submarine,
        UnitType.Satellite,
        UnitType.RodFromGod,
      ]) {
        expect(HiddenUnits.has(t)).toBe(true);
      }
      expect(HiddenUnits.has(UnitType.SAMLauncher)).toBe(false);
    });

    test("an enemy nuke shows under the viewer's radar, facing it", () => {
      const range = detectionRanges(game.config());
      const nuke = nukeAt(30, 30, 30);
      expect(unitVisibleTo(game, nuke, range, friendly, attacker)).toBe(true);
      expect(unitVisibleTo(game, nuke, range, friendly, defender)).toBe(false);

      const radar = buildRadar(defender, 2, 2, 12, 12);
      expect(unitVisibleTo(game, nuke, range, friendly, defender)).toBe(true);
      // Someone else's radar shows them nothing.
      expect(unitVisibleTo(game, nuke, range, friendly, bystander)).toBe(false);

      radar.setUnderConstruction(true);
      expect(unitVisibleTo(game, nuke, range, friendly, defender)).toBe(false);
    });

    test("an air unit over the viewer's own land is seen", () => {
      const range = detectionRanges(game.config());
      const nuke = nukeAt(1, 1, 30);
      expect(game.owner(game.ref(1, 1))).toBe(defender);
      expect(unitVisibleTo(game, nuke, range, friendly, defender)).toBe(true);
      expect(unitVisibleTo(game, nuke, range, friendly, bystander)).toBe(false);
    });

    test("a craft in orbit shows only to a radar, even over the viewer's land", () => {
      const range = detectionRanges(game.config());
      const sat = attacker.buildUnit(UnitType.Satellite, game.ref(1, 1), {});
      sat.setAltitude(game.config().orbitAltitude());
      expect(unitVisibleTo(game, sat, range, friendly, defender)).toBe(false);
      buildRadar(defender, 2, 2, 0, 0);
      expect(unitVisibleTo(game, sat, range, friendly, defender)).toBe(true);
    });

    test("an ally's radar covers for you", () => {
      const range = detectionRanges(game.config());
      buildRadar(bystander, 120, 2, 120, 12);
      const nuke = nukeAt(120, 40, 30);
      expect(unitVisibleTo(game, nuke, range, friendly, defender)).toBe(false);
      defender.createAllianceRequest(bystander)?.accept();
      expect(unitVisibleTo(game, nuke, range, friendly, defender)).toBe(true);
    });
  });

  test("a radar is a structure players can build", () => {
    constructionExecution(game, defender, 2, 2, UnitType.Radar);
    expect(defender.units(UnitType.Radar)).toHaveLength(1);
  });
});

function executeTicksCollecting(n: number) {
  const all = [];
  for (let i = 0; i < n; i++) {
    const updates = game.executeNextTick();
    all.push(...(updates[GameUpdateType.Unit] ?? []));
  }
  return all;
}
