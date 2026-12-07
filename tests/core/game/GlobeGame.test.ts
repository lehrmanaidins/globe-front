import {
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { AttackExecution } from "@openfront/engine/execution/AttackExecution";
import { NukeExecution } from "@openfront/engine/execution/NukeExecution";
import { SpawnExecution } from "@openfront/engine/execution/SpawnExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { PathFinding } from "@openfront/engine/pathfinding/PathFinder";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setup } from "../../util/Setup";
import { TestConfig } from "../../util/TestConfig";
import { executeTicks } from "../../util/utils";

// The Globe test map (map-generator/assets/test_maps/globe) is a cube of
// 64-tile faces in a 256 x 192 atlas. Its equatorial faces F0..F3 fill rows
// 64..127, left to right; F3's right edge (x = 255) folds onto F0's left edge
// (x = 0). A continent straddles that fold on the equator (row 96), with sea
// north and south of it.
const N = 64;
const EQ = 96;

function addHuman(game: Game, name: string): Player {
  const info = new PlayerInfo(name, PlayerType.Human, null, `${name}_id`);
  game.addPlayer(info);
  return game.player(info.id);
}

describe("A game on a globe map", () => {
  let game: Game;

  beforeEach(async () => {
    game = await setup("globe", {
      infiniteGold: true,
      instantBuild: true,
      infiniteTroops: true,
    });
  });

  it("has no map edge: the equator wraps", () => {
    const map = game.map();
    expect(map.cubeFaceSize()).toBe(N);
    expect(map.width()).toBe(4 * N);
    expect(map.height()).toBe(3 * N);

    const east = map.ref(4 * N - 1, EQ);
    const west = map.ref(0, EQ);
    expect(map.neighbors(east)).toContain(west);
    expect(map.neighbors(west)).toContain(east);
    expect(map.manhattanDist(east, west)).toBe(1);
    for (let x = 0; x < map.width(); x += 7) {
      expect(map.isOnEdgeOfMap(map.ref(x, EQ))).toBe(false);
    }
    // The seam runs through land.
    expect(map.isLand(east)).toBe(true);
    expect(map.isLand(west)).toBe(true);
  });

  it("grows territory across the folded seam", () => {
    const player = addHuman(game, "p1");
    const spawn = game.ref(4 * N - 6, EQ);
    game.addExecution(new SpawnExecution("game_id", player.info(), spawn));
    executeTicks(game, 2);
    expect(player.isAlive()).toBe(true);

    game.addExecution(
      new AttackExecution(1000, player, game.terraNullius().id()),
    );
    // The attack starts on the next tick; then let it spread a while.
    executeTicks(game, 300);
    // Land on F0, the other side of the seam, is ours too.
    expect(game.owner(game.ref(3, EQ))).toBe(player);
    expect(game.owner(game.ref(0, EQ))).toBe(player);
  });

  it("sails across the seam instead of round the world", () => {
    const map = game.map();
    // Sea north of the continent, either side of the fold.
    const from = map.ref(3, EQ - 26);
    const to = map.ref(4 * N - 4, EQ - 26);
    expect(map.isWater(from)).toBe(true);
    expect(map.isWater(to)).toBe(true);

    const path = PathFinding.Water(game).findPath(from, to);
    expect(path).not.toBeNull();
    // Straight across is 7 tiles; round the globe would be ~250.
    expect(path!.length).toBeLessThan(20);
    for (let i = 1; i < path!.length; i++) {
      expect(map.manhattanDist(path![i - 1], path![i])).toBe(1);
    }
  });

  it("finds units across the seam", () => {
    const player = addHuman(game, "p1");
    const cityTile = game.ref(4 * N - 2, EQ);
    player.conquer(cityTile);
    player.buildUnit(UnitType.City, cityTile, {});

    const near = game.nearbyUnits(game.ref(2, EQ), 10, UnitType.City);
    expect(near).toHaveLength(1);
    expect(near[0].distSquared).toBe(16);
  });

  it("nukes reach across the seam", () => {
    (game.config() as TestConfig).setDefaultNukeSpeed(50);
    (game.config() as TestConfig).nukeMagnitudes = vi.fn(() => ({
      inner: 6,
      outer: 6,
    }));
    const attacker = addHuman(game, "attacker");
    const victim = addHuman(game, "victim");
    // The victim holds a strip either side of the fold.
    for (let x = -8; x <= 8; x++) {
      victim.conquer(game.ref((x + 4 * N) % (4 * N), EQ));
    }
    const silo = game.ref(20, EQ);
    attacker.conquer(silo);
    attacker.buildUnit(UnitType.MissileSilo, silo, {});

    game.addExecution(
      new NukeExecution(UnitType.AtomBomb, attacker, game.ref(1, EQ), silo),
    );
    executeTicks(game, 20);

    // Within the blast on both sides of the fold, out of it beyond.
    expect(game.owner(game.ref(3, EQ))).not.toBe(victim);
    expect(game.owner(game.ref(4 * N - 3, EQ))).not.toBe(victim);
    expect(game.owner(game.ref(4 * N - 8, EQ))).toBe(victim);
  });
});
