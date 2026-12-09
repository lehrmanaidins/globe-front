import {
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { AllianceRequestExecution } from "@openfront/engine/execution/alliance/AllianceRequestExecution";
import { MirvExecution } from "@openfront/engine/execution/MIRVExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { setup } from "./util/Setup";
import { executeTicks } from "./util/utils";

let game: Game;
let player1: Player;
let player2: Player;

describe("MIRV betrayal side effects", () => {
  beforeEach(async () => {
    game = await setup("plains", { instantBuild: true }, [
      new PlayerInfo("player1", PlayerType.Human, "c1", "p1"),
      new PlayerInfo("player2", PlayerType.Human, "c2", "p2"),
    ]);

    player1 = game.player("p1");
    player2 = game.player("p2");

    player1.conquer(game.ref(0, 0));
    player2.conquer(game.ref(10, 10));

    player1.addGold(1_000_000_000n);
    player2.addGold(1_000_000_000n);

    game.addExecution(new AllianceRequestExecution(player1, player2.id()));
    game.executeNextTick();
    game.addExecution(new AllianceRequestExecution(player2, player1.id()));
    game.executeNextTick();
    expect(player1.isAlliedWith(player2)).toBe(true);
  });

  test("an ally can't be MIRVed, so the alliance holds", () => {
    player1.buildUnit(UnitType.MissileSilo, game.ref(0, 0), {});

    game.addExecution(new MirvExecution(player1, game.ref(10, 10)));
    executeTicks(game, 2); // init + spawn

    expect(player1.units(UnitType.MIRV)).toHaveLength(0);
    expect(player1.isAlliedWith(player2)).toBe(true);
    expect(player1.isTraitor()).toBe(false);
  });

  test("once the alliance is broken, the launch goes ahead", () => {
    player1.buildUnit(UnitType.MissileSilo, game.ref(0, 0), {});
    player1.breakAlliance(player1.allianceWith(player2)!);
    expect(player1.isTraitor()).toBe(true);
    // Breaking an alliance leaves the two at peace: war comes next.
    player1.declareWar(player2);

    game.addExecution(new MirvExecution(player1, game.ref(10, 10)));
    executeTicks(game, 2);

    expect(player1.units(UnitType.MIRV)).toHaveLength(1);
  });

  test("a fizzled launch applies no betrayal side effects", () => {
    // player1 has no silo, so canBuild fails and the execution fizzles.
    game.addExecution(new MirvExecution(player1, game.ref(10, 10)));
    executeTicks(game, 2);

    expect(player1.units(UnitType.MIRV)).toHaveLength(0);
    expect(player1.isAlliedWith(player2)).toBe(true);
    expect(player1.isTraitor()).toBe(false);
  });
});
