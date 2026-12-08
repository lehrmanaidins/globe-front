import {
  MessageType,
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { GameID } from "@openfront/engine-api/Schemas";
import { NukeType } from "@openfront/engine-api/StatsSchemas";
import { NukeExecution } from "@openfront/engine/execution/NukeExecution";
import { samShots } from "@openfront/engine/execution/SamDispatch";
import { SAMLauncherExecution } from "@openfront/engine/execution/SAMLauncherExecution";
import { SpawnExecution } from "@openfront/engine/execution/SpawnExecution";
import { UpgradeStructureExecution } from "@openfront/engine/execution/UpgradeStructureExecution";
import { Game, Player, Unit } from "@openfront/engine/game/Game";
import { setup } from "../../util/Setup";
import { constructionExecution, executeTicks } from "../../util/utils";

let game: Game;
const gameID: GameID = "game_id";
let attacker: Player;
let defender: Player;
let bystander: Player;

function addPlayer(id: string, x: number, y: number): Player {
  const info = new PlayerInfo(id, PlayerType.Human, null, id);
  game.addPlayer(info);
  game.addExecution(new SpawnExecution(gameID, info, game.ref(x, y)));
  return game.player(id);
}

/** A SAM of `owner`'s at (x, y), on land it takes for it if need be. */
function sam(owner: Player, x: number, y: number): Unit {
  owner.conquer(game.ref(x, y));
  const s = owner.buildUnit(UnitType.SAMLauncher, game.ref(x, y), {});
  game.addExecution(new SAMLauncherExecution(owner, null, s));
  return s;
}

/** A finished radar of `owner`'s at (x, y), facing the tile at (ax, ay). */
function radar(owner: Player, x: number, y: number, ax: number, ay: number) {
  owner.conquer(game.ref(x, y));
  const r = owner.buildUnit(UnitType.Radar, game.ref(x, y), {});
  r.aimRadar(game.ref(ax, ay), 0);
  return r;
}

/** An enemy bomb hanging at (x, y), `alt` tiles up (no execution moves it). */
function bomb(x: number, y: number, alt = 20, type = UnitType.AtomBomb) {
  const b = attacker.buildUnit(type, game.ref(x, y), {
    targetTile: game.ref(x + 2, y),
    trajectory: [game.ref(x, y), game.ref(x + 1, y), game.ref(x + 2, y)],
  });
  b.setAltitude(alt);
  return b;
}

describe("SAM", () => {
  beforeEach(async () => {
    game = await setup("big_plains", { infiniteGold: true, instantBuild: true }, []);
    defender = addPlayer("defender_id", 1, 1);
    bystander = addPlayer("bystander_id", 120, 1);
    attacker = addPlayer("attacker_id", 60, 60);
    executeTicks(game, 2);
    constructionExecution(game, attacker, 60, 60, UnitType.MissileSilo);
  });

  describe("cueing", () => {
    test("with no radar a SAM never fires, however close the bomb", () => {
      const s = sam(defender, 1, 1);
      const b = bomb(2, 1, 1);
      executeTicks(game, 5);
      expect(b.isActive()).toBe(true);
      expect(s.isInCooldown()).toBe(false);
    });

    test("a bomb a radar sees is shot down by the SAM", () => {
      const s = sam(defender, 1, 1);
      radar(defender, 2, 2, 12, 2);
      const b = bomb(30, 2);
      executeTicks(game, 5);
      expect(s.isInCooldown()).toBe(true);
      expect(b.wasDestroyedByEnemy()).toBe(true);
    });

    test("a bomb outside the radar's cone isn't", () => {
      const s = sam(defender, 1, 1);
      radar(defender, 2, 2, 2, 12);
      const b = bomb(30, 2);
      executeTicks(game, 5);
      expect(s.isInCooldown()).toBe(false);
      expect(b.isActive()).toBe(true);
    });

    test("the nearest loaded SAM fires, however far it is", () => {
      const near = sam(defender, 1, 1);
      const far = sam(defender, 150, 2);
      radar(defender, 2, 2, 12, 2);
      const b = bomb(100, 2);
      executeTicks(game, 1);
      expect(samShots(game, far)).toEqual([b]);
      expect(samShots(game, near)).toEqual([]);
      executeTicks(game, 6);
      expect(far.isInCooldown()).toBe(true);
      expect(near.isInCooldown()).toBe(false);
      expect(b.wasDestroyedByEnemy()).toBe(true);
    });

    test("a SAM with no missile loaded leaves it to the next nearest", () => {
      const spent = sam(defender, 1, 1);
      const other = sam(defender, 3, 3);
      spent.launch();
      radar(defender, 2, 2, 12, 2);
      bomb(30, 2);
      executeTicks(game, 2);
      expect(other.isInCooldown()).toBe(true);
    });

    test("an ally's radar cues my SAM; another player's doesn't", () => {
      const s = sam(defender, 1, 1);
      radar(bystander, 120, 2, 120, 12);
      const b = bomb(120, 40);
      executeTicks(game, 3);
      expect(s.isInCooldown()).toBe(false);
      defender.createAllianceRequest(bystander)?.accept();
      // About 125 tiles for its missile.
      executeTicks(game, 20);
      expect(s.isInCooldown()).toBe(true);
      expect(b.wasDestroyedByEnemy()).toBe(true);
    });

    test("a turning radar cues nothing", () => {
      const s = sam(defender, 1, 1);
      const r = radar(defender, 2, 2, 12, 2);
      r.aimRadar(game.ref(12, 2), game.ticks() + 50);
      bomb(30, 2);
      executeTicks(game, 5);
      expect(s.isInCooldown()).toBe(false);
    });

    test("SAMs leave their owner's and friends' bombs alone", () => {
      const s = sam(defender, 1, 1);
      radar(defender, 2, 2, 12, 2);
      defender.createAllianceRequest(attacker)?.accept();
      bomb(30, 2);
      executeTicks(game, 5);
      expect(s.isInCooldown()).toBe(false);
    });
  });

  describe("missiles", () => {
    test("two SAMs don't both fire at one bomb", () => {
      const s1 = sam(defender, 1, 1);
      const s2 = sam(defender, 1, 3);
      radar(defender, 2, 2, 12, 2);
      const b = bomb(30, 2);
      executeTicks(game, 5);
      expect(b.isActive()).toBe(false);
      expect([s1, s2].filter((s) => s.isInCooldown())).toHaveLength(1);
    });

    test("a SAM with two missiles fires at two bombs in one tick", () => {
      const s = sam(defender, 1, 1);
      s.increaseLevel();
      s.reloadMissile();
      radar(defender, 2, 2, 12, 2);
      const b1 = bomb(30, 2);
      const b2 = bomb(40, 2);
      // A new SAM's execution starts on the tick after it's added.
      executeTicks(game, 2);
      expect(s.missileTimerQueue()).toHaveLength(2);
      executeTicks(game, 6);
      expect(b1.wasDestroyedByEnemy()).toBe(true);
      expect(b2.wasDestroyedByEnemy()).toBe(true);
    });

    test("the missile chases the bomb: one flying head on is caught", () => {
      const s = sam(defender, 1, 1);
      radar(defender, 2, 2, 12, 12);
      const exec = new NukeExecution(
        UnitType.AtomBomb,
        attacker,
        game.ref(4, 4),
        game.ref(60, 60),
      );
      game.addExecution(exec);
      executeTicks(game, 40);
      expect(s.isInCooldown()).toBe(true);
      expect(exec.getNuke()!.wasDestroyedByEnemy()).toBe(true);
    });

    test("a bomb that lands before the missile reaches it gets through", () => {
      // The only SAM is far away: its missile can't get there in time.
      const s = sam(defender, 190, 190);
      radar(defender, 2, 2, 12, 12);
      const exec = new NukeExecution(
        UnitType.AtomBomb,
        attacker,
        game.ref(4, 4),
        game.ref(60, 60),
      );
      game.addExecution(exec);
      executeTicks(game, 40);
      expect(s.isInCooldown()).toBe(true);
      const nuke = exec.getNuke()!;
      expect(nuke.wasDestroyedByEnemy()).toBe(false);
      expect(nuke.reachedTarget()).toBe(true);
      // Its missile gave up once there was nothing left to chase.
      expect(game.units(UnitType.SAMMissile)).toHaveLength(0);
    });

    const interceptedNukes: ReadonlyArray<readonly [NukeType, string]> = [
      [UnitType.AtomBomb, "unit_type.atom_bomb"],
      [UnitType.HydrogenBomb, "unit_type.hydrogen_bomb"],
      [UnitType.MIRVWarhead, "unit_type.mirv"],
    ];

    test.each(interceptedNukes)(
      "sends the translation key when intercepting a %s",
      (type, unit) => {
        game.displayMessage = vi.fn();
        sam(defender, 1, 1);
        radar(defender, 2, 2, 12, 2);
        bomb(30, 2, 20, type);
        executeTicks(game, 5);
        expect(game.displayMessage).toHaveBeenCalledWith(
          "events_display.missile_intercepted",
          MessageType.SAM_HIT,
          defender.id(),
          undefined,
          { unit },
        );
      },
    );
  });

  describe("reload", () => {
    test("a SAM cools down as long as configured", () => {
      const s = sam(defender, 1, 1);
      radar(defender, 2, 2, 12, 2);
      bomb(30, 2);
      executeTicks(game, 2);
      expect(s.isInCooldown()).toBe(true);
      const fired = s.missileTimerQueue()[0];
      while (game.ticks() < fired + game.config().SAMCooldown() - 1) {
        game.executeNextTick();
        expect(s.isInCooldown()).toBe(true);
      }
      executeTicks(game, 2);
      expect(s.isInCooldown()).toBe(false);
    });

    test("an upgrade adds a level", () => {
      const s = sam(defender, 1, 1);
      expect(s.level()).toBe(1);
      game.addExecution(new UpgradeStructureExecution(defender, s.id()));
      executeTicks(game, 2);
      expect(s.level()).toBe(2);
    });

    test("expired missile timers reload even when not in cooldown", () => {
      // An upgrade pushes a timer for the new slot: 1 queued of 2, not in cooldown.
      const s = sam(defender, 1, 1);
      s.increaseLevel();
      expect(s.missileTimerQueue()).toHaveLength(1);
      expect(s.isInCooldown()).toBe(false);
      executeTicks(game, game.config().SAMCooldown() + 1);
      expect(s.missileTimerQueue()).toHaveLength(0);
    });

    test("all expired slots reload in one tick", () => {
      const s = sam(defender, 1, 1);
      s.increaseLevel();
      s.increaseLevel();
      s.reloadMissile();
      s.reloadMissile();
      s.launch();
      s.launch();
      s.launch();
      expect(s.isInCooldown()).toBe(true);
      executeTicks(game, game.config().SAMCooldown() + 1);
      expect(s.missileTimerQueue()).toHaveLength(0);
      expect(s.isInCooldown()).toBe(false);
    });

    test("a SAM still reloading fires once it has reloaded", () => {
      const s = sam(defender, 1, 1);
      radar(defender, 2, 2, 12, 2);
      s.launch();
      const b = bomb(30, 2);
      executeTicks(game, game.config().SAMCooldown() - 5);
      expect(b.isActive()).toBe(true);
      executeTicks(game, 12);
      expect(b.wasDestroyedByEnemy()).toBe(true);
    });
  });
});
