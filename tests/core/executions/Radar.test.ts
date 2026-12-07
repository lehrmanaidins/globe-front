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
  radarCovers,
  unitVisibleTo,
} from "@openfront/engine-lib/game/Detection";
import {
  packUnitUpdates,
  unpackUnitUpdates,
} from "@openfront/engine-lib/game/PackedUnitUpdates";
import { NukeExecution } from "@openfront/engine/execution/NukeExecution";
import {
  countRadarLinks,
  SAMLauncherExecution,
} from "@openfront/engine/execution/SAMLauncherExecution";
import { SpawnExecution } from "@openfront/engine/execution/SpawnExecution";
import { Game, Player } from "@openfront/engine/game/Game";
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

function buildSam(x: number, y: number) {
  const sam = defender.buildUnit(UnitType.SAMLauncher, game.ref(x, y), {});
  game.addExecution(new SAMLauncherExecution(defender, null, sam));
  return sam;
}

/**
 * An atom bomb from far away at (x, 1). TestConfig gives every SAM a plain
 * range of 20, so one aimed 25 tiles from a SAM at (1, 1) lands out of its
 * plain reach but inside the 30 one radar gives it.
 */
function launchAt(x: number): NukeExecution {
  const exec = new NukeExecution(
    UnitType.AtomBomb,
    attacker,
    game.ref(x, 1),
    game.ref(60, 60),
  );
  game.addExecution(exec);
  return exec;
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

  describe("range from radars", () => {
    test("none keeps the plain range; each radar adds half what the last did", () => {
      const config = game.config();
      expect([0, 1, 2, 3, 4, 5].map((k) => config.samRadarPct(k))).toEqual([
        100, 150, 175, 188, 194, 197,
      ]);
      expect(config.samRadarPct(40)).toBe(200);
      expect(config.samRangeWithRadars(3, 0)).toBe(config.samRange(3));
      expect(config.samRangeWithRadars(3, 2)).toBe(config.samRange(3) * 1.75);
      // The farthest reach still bounds every SAM's range.
      expect(config.samRangeWithRadars(1000, 1000)).toBeLessThanOrEqual(
        config.maxSamRange(),
      );
    });

    test("a SAM counts only its owner's finished radars within link range", () => {
      const sam = buildSam(1, 1);
      const link = game.config().radarLinkRange();
      defender.buildUnit(UnitType.Radar, game.ref(5, 5), {});
      defender.buildUnit(UnitType.Radar, game.ref(1 + link + 5, 1), {});
      attacker.buildUnit(UnitType.Radar, game.ref(3, 1), {});
      const building = defender.buildUnit(UnitType.Radar, game.ref(1, 6), {});
      building.setUnderConstruction(true);
      expect(countRadarLinks(game, sam)).toBe(1);

      building.setUnderConstruction(false);
      expect(countRadarLinks(game, sam)).toBe(2);
    });

    test("the launcher picks up its radar count and extends its range", () => {
      const sam = buildSam(1, 1);
      executeTicks(game, 10);
      expect(sam.radarLinks()).toBe(0);
      expect(game.config().dynamicSamRange(sam, game.ticks())).toBe(
        game.config().samRange(1),
      );

      defender.buildUnit(UnitType.Radar, game.ref(2, 2), {});
      defender.buildUnit(UnitType.Radar, game.ref(1, 3), {});
      executeTicks(game, 10);
      expect(sam.radarLinks()).toBe(2);
      expect(game.config().dynamicSamRange(sam, game.ticks())).toBe(
        game.config().samRange(1) * 1.75,
      );
    });

    test("a radar link change reaches the client in the unit update", () => {
      const sam = buildSam(1, 1);
      executeTicks(game, 1);
      defender.buildUnit(UnitType.Radar, game.ref(2, 2), {});
      const updates = executeTicksCollecting(10);
      const mine = updates.filter((u) => u.id === sam.id());
      const last = mine[mine.length - 1];
      expect(last?.radarLinks).toBe(1);
      const packed = packUnitUpdates([last!]);
      const [round] = unpackUnitUpdates(
        packed.packedUnitUpdates,
        packed.packedMissileTimers,
      );
      expect(round.radarLinks).toBe(1);
    });
  });

  describe("interception", () => {
    test("a SAM without a radar still shoots down a nuke in its plain range", () => {
      const sam = buildSam(1, 1);
      executeTicks(game, 10);
      launchAt(3);
      executeTicks(game, 40);
      expect(sam.isInCooldown()).toBe(true);
      expect(attacker.units(UnitType.AtomBomb)).toHaveLength(0);
    });

    test("a nuke past its plain range gets through", () => {
      const sam = buildSam(1, 1);
      executeTicks(game, 10);
      const nuke = launchAt(26);
      executeTicks(game, 2);
      expect(attacker.units(UnitType.AtomBomb)).toHaveLength(1);
      executeTicks(game, 40);
      expect(nuke.isActive()).toBe(false);
      expect(sam.isInCooldown()).toBe(false);
    });

    test("a radar next to the SAM extends its reach to that nuke", () => {
      const sam = buildSam(1, 1);
      defender.buildUnit(UnitType.Radar, game.ref(2, 2), {});
      executeTicks(game, 10);
      expect(sam.radarLinks()).toBe(1);
      launchAt(26);
      executeTicks(game, 40);
      expect(sam.isInCooldown()).toBe(true);
      expect(attacker.units(UnitType.AtomBomb)).toHaveLength(0);
    });
  });

  describe("detection", () => {
    test("nukes are hidden units; structures are not", () => {
      expect(HiddenUnits.has(UnitType.AtomBomb)).toBe(true);
      expect(HiddenUnits.has(UnitType.HydrogenBomb)).toBe(true);
      expect(HiddenUnits.has(UnitType.MIRV)).toBe(true);
      expect(HiddenUnits.has(UnitType.MIRVWarhead)).toBe(true);
      expect(HiddenUnits.has(UnitType.SAMLauncher)).toBe(false);
    });

    test("an enemy nuke shows only under the viewer's radar", () => {
      const range = detectionRanges(game.config());
      const nuke = attacker.buildUnit(UnitType.AtomBomb, game.ref(10, 10), {
        targetTile: game.ref(12, 10),
        trajectory: [game.ref(10, 10), game.ref(12, 10)],
      });
      expect(unitVisibleTo(game, nuke, range, friendly, attacker)).toBe(true);
      expect(unitVisibleTo(game, nuke, range, friendly, defender)).toBe(false);

      const radar = defender.buildUnit(UnitType.Radar, game.ref(2, 2), {});
      expect(unitVisibleTo(game, nuke, range, friendly, defender)).toBe(true);
      // Someone else's radar shows them nothing.
      expect(unitVisibleTo(game, nuke, range, friendly, bystander)).toBe(false);

      radar.setUnderConstruction(true);
      expect(unitVisibleTo(game, nuke, range, friendly, defender)).toBe(false);
    });

    test("an ally's radar covers for you", () => {
      const range = detectionRanges(game.config());
      bystander.buildUnit(UnitType.Radar, game.ref(20, 10), {});
      const nuke = attacker.buildUnit(UnitType.AtomBomb, game.ref(10, 10), {
        targetTile: game.ref(12, 10),
        trajectory: [game.ref(10, 10), game.ref(12, 10)],
      });
      expect(unitVisibleTo(game, nuke, range, friendly, defender)).toBe(false);
      defender.createAllianceRequest(bystander)?.accept();
      expect(unitVisibleTo(game, nuke, range, friendly, defender)).toBe(true);
    });

    test("radar cover ends at the detection range", () => {
      const range = game.config().radarDetectionRange();
      defender.buildUnit(UnitType.Radar, game.ref(1, 1), {});
      const mine = (p: PlayerLike) => p.smallID() === defender.smallID();
      expect(radarCovers(game, game.ref(1 + range - 1, 1), range, mine)).toBe(
        true,
      );
      expect(radarCovers(game, game.ref(1 + range + 5, 1), range, mine)).toBe(
        false,
      );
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
