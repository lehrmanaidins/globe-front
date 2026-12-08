/**
 * The client draws radar cones, one group per owner and state, unioned on
 * the GPU. SAMs have no range: a radar is drawn in full while its side has a
 * SAM it cues.
 */
import { UnitType } from "@openfront/engine-api/game/GameTypes";
import {
  GameUpdateType,
  UnitUpdate,
} from "@openfront/engine-api/game/GameUpdates";
import { detectionRanges } from "@openfront/engine-lib/game/Detection";
import { describe, expect, it } from "vitest";
import { samCoverShapes } from "../../../src/client/controllers/SamNetworkController";
import { layoutNetworkShapes } from "../../../src/client/render/gl/passes/SamNetworkVolume";
import type { SamCoverShape } from "../../../src/client/render/types";
import {
  makeEmptyGu,
  makeGameView,
  makeNameViewData,
  makePlayerUpdate,
  makeUnitUpdate,
  stubConfig,
} from "../../util/viewStubs";

const W = 200;

function setupView() {
  const game = makeGameView({
    myClientID: "c-me",
    width: W,
    height: W,
    config: stubConfig({
      radarRange: () => 150,
      maxRadarRange: () => 300,
      horizonSlope: () => 0.1,
    }),
  });
  let tick = 0;
  const step = (units: UnitUpdate[] = []) => {
    const gu = makeEmptyGu(++tick);
    if (tick === 1) {
      gu.updates[GameUpdateType.Player] = [
        makePlayerUpdate({ id: "me", smallID: 1, clientID: "c-me" }),
        makePlayerUpdate({ id: "enemy", smallID: 2, clientID: "c-enemy" }),
      ];
      gu.playerNameViewData = {
        me: makeNameViewData(),
        enemy: makeNameViewData(),
      };
    }
    gu.updates[GameUpdateType.Unit] = units;
    game.update(gu);
  };
  return { game, step };
}

const at = (x: number, y: number) => y * W + x;

const sam = (id: number, owner: number, pos: number) =>
  makeUnitUpdate({
    id,
    unitType: UnitType.SAMLauncher,
    ownerID: owner,
    pos,
    lastPos: pos,
  });

const radar = (id: number, owner: number, pos: number, aim: number) =>
  makeUnitUpdate({
    id,
    unitType: UnitType.Radar,
    ownerID: owner,
    pos,
    lastPos: pos,
    radarAim: aim,
  });

function shapes(
  game: ReturnType<typeof setupView>["game"],
  ghost: Parameters<typeof samCoverShapes>[2] = null,
) {
  return samCoverShapes(game, detectionRanges(game.config()), ghost, null);
}

describe("radar cover shapes", () => {
  it("SAMs add no shape; a radar with a SAM on its side is drawn in full", () => {
    const { game, step } = setupView();
    step([
      sam(1, 1, at(50, 50)),
      radar(2, 1, at(55, 50), at(65, 50)),
      // Far from the SAM: SAMs fire at any distance, so it cues it too.
      radar(3, 1, at(150, 150), at(160, 150)),
    ]);
    const s = shapes(game);
    expect(s).toHaveLength(2);
    expect(new Set(s.map((x) => x.group)).size).toBe(1);
    expect(s.every((x) => x.alpha === 1 && x.ownerID === 1)).toBe(true);
    expect(s.find((x) => x.pos === at(150, 150))!.aim).toBe(at(160, 150));
  });

  it("a radar with no SAM on its side is drawn faint", () => {
    const { game, step } = setupView();
    step([radar(2, 1, at(150, 150), at(160, 150))]);
    const [r] = shapes(game);
    expect(r.alpha).toBeLessThan(1);
  });

  it("another player's radars are a group of their own, armed by their SAMs", () => {
    const { game, step } = setupView();
    step([
      sam(1, 1, at(50, 50)),
      radar(2, 1, at(55, 50), at(65, 50)),
      // The enemy's radar by my SAM isn't armed by it.
      radar(3, 2, at(52, 50), at(62, 50)),
    ]);
    const s = shapes(game);
    const mine = s.find((x) => x.pos === at(55, 50))!;
    const theirs = s.find((x) => x.pos === at(52, 50))!;
    expect(mine.group).not.toBe(theirs.group);
    expect(theirs.ownerID).toBe(2);
    expect(theirs.alpha).toBeLessThan(1);
  });

  it("placing a SAM arms my radars; the radar being placed is drawn too", () => {
    const { game, step } = setupView();
    step([radar(2, 1, at(55, 50), at(65, 50))]);
    const withSam = shapes(game, {
      type: UnitType.SAMLauncher,
      tile: at(150, 150),
      aim: null,
      level: 1,
    });
    expect(withSam).toHaveLength(1);
    expect(withSam[0].alpha).toBe(1);

    const placing = shapes(game, {
      type: UnitType.Radar,
      tile: at(150, 150),
      aim: at(160, 150),
      level: 1,
    });
    expect(placing).toHaveLength(2);
    expect(placing[1].pos).toBe(at(150, 150));
    expect(placing[1].group).toBe(placing[0].group);
  });
});

describe("network volume layout", () => {
  const shape = (group: number, pos: number, aim: number | null = null) =>
    ({ group, ownerID: 1, pos, range: 20, aim, alpha: 1 }) as SamCoverShape;

  it("lays shapes out group by group, each knowing its group's span", () => {
    const { instances, texels } = layoutNetworkShapes(
      [shape(5, 10), shape(2, 20, 25), shape(5, 30)],
      W,
      () => [1, 0, 0],
    );
    const at = (i: number, f: number) => instances[i * 13 + f];
    // Group 2 first, then group 5's two shapes in their order.
    expect([at(0, 0), at(1, 0), at(2, 0)]).toEqual([20, 10, 30]);
    expect([at(0, 10), at(0, 11), at(0, 12)]).toEqual([0, 1, 0]);
    expect([at(1, 10), at(1, 11), at(1, 12)]).toEqual([1, 2, 1]);
    expect([at(2, 10), at(2, 11), at(2, 12)]).toEqual([1, 2, 2]);
    // A radar's aim; a SAM has none (x -1).
    expect([at(0, 8), at(1, 8)]).toEqual([25, -1]);
    // The texture holds the same shapes, two texels each.
    expect([texels[0], texels[2], texels[4]]).toEqual([20, 20, 25]);
    expect(texels[8]).toBe(10);
  });
});
