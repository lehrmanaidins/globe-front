import { PlayerType, UnitType } from "@openfront/engine-api/game/GameTypes";
import { AllianceRequestExecution } from "@openfront/engine/execution/alliance/AllianceRequestExecution";
import { AttackExecution } from "@openfront/engine/execution/AttackExecution";
import { DiplomacyExecution } from "@openfront/engine/execution/DiplomacyExecution";
import { EmbargoExecution } from "@openfront/engine/execution/EmbargoExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { snapshotGame } from "@openfront/engine/snapshot/GameSnapshot";
import { playerInfo, setup, setupNeutral } from "./util/Setup";
import { restoreTestGame } from "./util/Snapshot";

// Every pair of nations starts neutral: no fighting until one declares war.
// War holds both ways and ends only when a peace offer is accepted. Allies
// can go on to share intelligence. Tribes fight everyone.

let game: Game;
let human: Player;
let other: Player;
let nation: Player;
let tribe: Player;

function conquerRows(player: Player, y0: number) {
  for (let y = y0; y < y0 + 5; y++)
    for (let x = 0; x < game.width(); x++) player.conquer(game.ref(x, y));
}

function diplomacy(
  player: Player,
  target: Player,
  action: ConstructorParameters<typeof DiplomacyExecution>[2],
) {
  game.addExecution(new DiplomacyExecution(player, target.id(), action));
  // Initialized on the first tick, applied on the next.
  game.executeNextTick();
  game.executeNextTick();
}

function ally(a: Player, b: Player) {
  game.addExecution(new AllianceRequestExecution(a, b.id()));
  game.executeNextTick();
  game.addExecution(new AllianceRequestExecution(b, a.id()));
  game.executeNextTick();
  expect(a.isAlliedWith(b)).toBe(true);
}

describe("Diplomacy: neutral, war, peace and shared intelligence", () => {
  beforeEach(async () => {
    game = await setupNeutral("plains", {}, [
      playerInfo("human", PlayerType.Human),
      playerInfo("other", PlayerType.Human),
      playerInfo("nation", PlayerType.Nation),
      playerInfo("tribe", PlayerType.Bot),
    ]);
    human = game.player("human");
    other = game.player("other");
    nation = game.player("nation");
    tribe = game.player("tribe");
    // Stacked bands: human borders other and nation; nation borders tribe.
    conquerRows(other, 0);
    conquerRows(human, 5);
    conquerRows(nation, 10);
    conquerRows(tribe, 15);
    for (const p of [human, other, nation, tribe]) p.addTroops(100_000);
    while (game.inSpawnPhase()) game.executeNextTick();
  });

  test("players start neutral: no attacks, trade allowed", () => {
    expect(human.isAtWarWith(other)).toBe(false);
    expect(human.isHostileTo(other)).toBe(false);
    expect(human.canAttackPlayer(other)).toBe(false);
    expect(human.canTrade(other)).toBe(true);

    const tilesBefore = other.numTilesOwned();
    game.addExecution(new AttackExecution(5_000, human, other.id()));
    for (let i = 0; i < 20; i++) game.executeNextTick();
    expect(human.outgoingAttacks()).toHaveLength(0);
    expect(other.numTilesOwned()).toBe(tilesBefore);
  });

  test("tribes are hostile to everyone", () => {
    expect(nation.isHostileTo(tribe)).toBe(true);
    expect(tribe.isHostileTo(nation)).toBe(true);
    expect(human.canDeclareWar(tribe)).toBe(false);
  });

  test("an embargo stops trade and nothing else", () => {
    game.addExecution(new EmbargoExecution(human, other.id(), "start"));
    game.executeNextTick();
    game.executeNextTick();
    expect(human.canTrade(other)).toBe(false);
    expect(human.isHostileTo(other)).toBe(false);
    expect(human.canAttackPlayer(other)).toBe(false);
  });

  test("declaring war is mutual, stops trade and allows attacks", () => {
    diplomacy(human, other, "declare_war");
    expect(human.isAtWarWith(other)).toBe(true);
    expect(other.isAtWarWith(human)).toBe(true);
    expect(other.canAttackPlayer(human)).toBe(true);
    expect(human.canTrade(other)).toBe(false);

    const tilesBefore = other.numTilesOwned();
    game.addExecution(new AttackExecution(20_000, human, other.id()));
    for (let i = 0; i < 20; i++) game.executeNextTick();
    expect(other.numTilesOwned()).toBeLessThan(tilesBefore);
  });

  test("peace needs both sides", () => {
    diplomacy(human, other, "declare_war");
    diplomacy(human, other, "peace");
    expect(human.hasOfferedPeaceTo(other)).toBe(true);
    expect(human.isAtWarWith(other)).toBe(true);

    diplomacy(other, human, "peace");
    expect(human.isAtWarWith(other)).toBe(false);
    expect(other.isAtWarWith(human)).toBe(false);
    expect(human.hasOfferedPeaceTo(other)).toBe(false);
    expect(human.canTrade(other)).toBe(true);
  });

  test("an attack under way is called off when peace is made", () => {
    diplomacy(human, other, "declare_war");
    game.addExecution(new AttackExecution(20_000, human, other.id()));
    game.executeNextTick();
    expect(human.outgoingAttacks()).toHaveLength(1);
    diplomacy(human, other, "peace");
    diplomacy(other, human, "peace");
    for (let i = 0; i < 30; i++) game.executeNextTick();
    expect(human.outgoingAttacks()).toHaveLength(0);
  });

  test("a nation declares war before it attacks a neutral player", () => {
    expect(nation.isAtWarWith(human)).toBe(false);
    game.addExecution(new AttackExecution(5_000, nation, human.id()));
    game.executeNextTick();
    expect(nation.isAtWarWith(human)).toBe(true);
    expect(nation.outgoingAttacks()).toHaveLength(1);
  });

  test("allies can't be warred on; an alliance ends a war", () => {
    diplomacy(human, other, "declare_war");
    ally(human, other);
    expect(human.isAtWarWith(other)).toBe(false);
    expect(human.canDeclareWar(other)).toBe(false);
  });

  test("shared intelligence needs both allies and stops on request", () => {
    expect(human.sharesIntelWith(other)).toBe(false);
    diplomacy(human, other, "intel_request");
    expect(human.sharesIntelWith(other)).toBe(false);

    ally(human, other);
    diplomacy(human, other, "intel_request");
    expect(human.allianceWith(other)!.intelRequestedBy(human)).toBe(true);
    expect(human.sharesIntelWith(other)).toBe(false);
    diplomacy(other, human, "intel_request");
    expect(human.sharesIntelWith(other)).toBe(true);
    expect(other.sharesIntelWith(human)).toBe(true);

    diplomacy(other, human, "intel_stop");
    expect(human.sharesIntelWith(other)).toBe(false);
  });

  test("a nuke can't target a neutral player's land", () => {
    human.addGold(100_000_000n);
    human.buildUnit(UnitType.MissileSilo, game.ref(1, 6), {});
    const target = game.ref(5, 2);
    expect(game.owner(target)).toBe(other);
    expect(human.canBuild(UnitType.AtomBomb, target)).toBe(false);
    diplomacy(human, other, "declare_war");
    expect(human.canBuild(UnitType.AtomBomb, target)).not.toBe(false);
  });

  test("wars, peace offers and shared intelligence survive a snapshot", async () => {
    diplomacy(human, other, "declare_war");
    diplomacy(human, other, "peace");
    ally(human, nation);
    diplomacy(human, nation, "intel_request");
    diplomacy(nation, human, "intel_request");

    const restored = await restoreTestGame(snapshotGame(game), "plains");
    const h = restored.player("human");
    expect(h.isAtWarWith(restored.player("other"))).toBe(true);
    expect(h.hasOfferedPeaceTo(restored.player("other"))).toBe(true);
    expect(h.sharesIntelWith(restored.player("nation"))).toBe(true);
  });
});

describe("Config.playersStartAtWar", () => {
  test("off (the real default): newcomers join neutral", async () => {
    const g = await setupNeutral("plains", {}, [
      playerInfo("a", PlayerType.Human),
      playerInfo("b", PlayerType.Human),
    ]);
    const c = g.addPlayer(playerInfo("c", PlayerType.Nation));
    expect(g.player("a").isAtWarWith(g.player("b"))).toBe(false);
    expect(c.wars()).toEqual([]);
  });

  test("on: every player joins at war with everyone already there", async () => {
    const g = await setup("plains", {}, [
      playerInfo("a", PlayerType.Human),
      playerInfo("b", PlayerType.Human),
    ]);
    const a = g.player("a");
    const b = g.player("b");
    const c = g.addPlayer(playerInfo("c", PlayerType.Nation));
    expect(a.isAtWarWith(b)).toBe(true);
    expect(c.isAtWarWith(a)).toBe(true);
    expect(b.isAtWarWith(c)).toBe(true);
    // Peace still ends it.
    g.makePeace(a, b);
    expect(a.isAtWarWith(b)).toBe(false);
  });
});
