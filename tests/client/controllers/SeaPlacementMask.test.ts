import {
  PlayerInfo,
  PlayerType,
  Structures,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { Game, Player } from "@openfront/engine/game/Game";
import { seaPlacementMask } from "../../../src/client/controllers/SeaPlacementMask";
import { setup } from "../../util/Setup";

function addHuman(game: Game, id: string): Player {
  game.addPlayer(new PlayerInfo(id, PlayerType.Human, null, id));
  return game.player(id);
}

function maskOf(game: Game, p: Player): Uint8Array {
  const config = game.config();
  return seaPlacementMask(
    game,
    p.smallID(),
    game
      .units()
      .filter((u) => Structures.has(u.type()))
      .map((u) => u.tile()),
    config.seaStructureMaxCoastDistance(),
    config.structureMinDist(),
  );
}

/**
 * The engine's rule: a site is valid exactly when a sea structure asked for
 * there is built there (canBuild snaps an invalid one elsewhere).
 */
function mismatches(
  game: Game,
  p: Player,
  mask: Uint8Array,
  onlyNearMask = false,
): number[] {
  const out: number[] = [];
  for (let t = 0; t < mask.length; t++) {
    // On a big map only the mask and its edge are asked about: the engine's
    // check is slow off the coast, and nothing far from the mask is valid.
    if (onlyNearMask && mask[t] === 0) {
      let edge = false;
      game.forEachNeighbor(t, (n) => {
        if (mask[n] !== 0) edge = true;
      });
      if (!edge) continue;
    }
    const valid = p.canBuild(UnitType.OilRig, t) === t;
    if (valid !== (mask[t] !== 0)) out.push(t);
  }
  return out;
}

describe("sea placement mask", () => {
  test("matches where the engine lets a sea structure stand (flat map)", async () => {
    const game = await setup("half_land_half_ocean", {
      infiniteGold: true,
      instantBuild: true,
    });
    const p = addHuman(game, "p");
    for (let x = 0; x <= 7; x++) {
      for (let y = 0; y < 6; y++) p.conquer(game.ref(x, y));
    }
    while (game.inSpawnPhase()) game.executeNextTick();

    const open = maskOf(game, p);
    expect(open.some((v) => v !== 0)).toBe(true);
    expect(open[game.ref(3, 3)]).toBe(0); // land
    expect(mismatches(game, p, open)).toEqual([]);

    // On this 16 x 16 map a hydrophone is within structureMinDist of all
    // the sea: nothing is left.
    p.buildUnit(UnitType.Hydrophone, game.ref(9, 2), {});
    const taken = maskOf(game, p);
    expect(taken.every((v) => v === 0)).toBe(true);
    expect(mismatches(game, p, taken)).toEqual([]);
  });

  test(
    "matches on a globe, across a cube face's fold",
    { timeout: 120_000 },
    async () => {
      const game = await setup("globe", {
        infiniteGold: true,
        instantBuild: true,
      });
      const p = addHuman(game, "p");
      // Coast either side of the x = 255 / x = 0 fold.
      let conquered = 0;
      for (let x = -10; x <= 10; x++) {
        for (let y = 0; y < game.height(); y++) {
          const t = game.ref((x + 256) % 256, y);
          if (game.isLand(t) && game.isShore(t)) {
            p.conquer(t);
            conquered++;
          }
        }
      }
      expect(conquered).toBeGreaterThan(0);
      while (game.inSpawnPhase()) game.executeNextTick();

      const mask = maskOf(game, p);
      expect(mask.some((v) => v !== 0)).toBe(true);
      expect(mismatches(game, p, mask, true)).toEqual([]);
    },
  );

  test("nobody to place for: empty", async () => {
    const game = await setup("half_land_half_ocean", {});
    const mask = seaPlacementMask(game, 0, [], 40, 15);
    expect(mask.every((v) => v === 0)).toBe(true);
  });
});
