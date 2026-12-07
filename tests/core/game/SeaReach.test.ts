import {
  forEachSeaReachTile,
  type SeaReachMap,
} from "@openfront/engine-lib/game/SeaReach";
import { describe, expect, test } from "vitest";

/** A map drawn as rows: `.` water, `a` land of player 1, `b` of player 2, `-` unowned land. */
function drawn(rows: string[]): SeaReachMap & { w: number; h: number } {
  const h = rows.length;
  const w = rows[0].length;
  const at = (t: number) => rows[Math.floor(t / w)][t % w];
  const offset = (t: number, dx: number, dy: number) => {
    const x = (t % w) + dx;
    const y = Math.floor(t / w) + dy;
    return x < 0 || y < 0 || x >= w || y >= h ? -1 : y * w + x;
  };
  return {
    w,
    h,
    ownerID: (t) => ({ a: 1, b: 2 })[at(t)] ?? 0,
    isWater: (t) => at(t) === ".",
    isImpassable: () => false,
    forEachNeighbor: (t, cb) => {
      for (const [dx, dy] of [
        [0, -1],
        [0, 1],
        [-1, 0],
        [1, 0],
      ]) {
        const n = offset(t, dx, dy);
        if (n >= 0) cb(n);
      }
    },
    offset,
  };
}

function reached(
  rows: string[],
  reach: number,
  seaSources: number[] = [],
): string[] {
  const map = drawn(rows);
  const all = Array.from({ length: map.w * map.h }, (_, t) => t);
  const hit = new Set<number>();
  forEachSeaReachTile(map, 1, all, reach, (t) => hit.add(t), seaSources);
  return rows.map((row, y) =>
    [...row].map((c, x) => (hit.has(y * map.w + x) ? "*" : c)).join(""),
  );
}

describe("sea reach", () => {
  test("measures from the player's own coast, not from inland", () => {
    expect(reached(["aaa.....", "aaa.....", "aaa....."], 2)).toEqual([
      "aaa**...",
      "aaa**...",
      "aaa**...",
    ]);
  });

  test("doesn't cross another player's land to the water behind it", () => {
    expect(reached(["a.bbb...", "a.bbb...", "a.bbb..."], 6)).toEqual([
      "a*bbb...",
      "a*bbb...",
      "a*bbb...",
    ]);
  });

  test("goes round land by sea, counting the longer way", () => {
    // Round the end of the wall: 3 tiles to the far side's first tile.
    const rows = ["a.b.", "a.b.", "a..."];
    expect(reached(rows, 2)).toEqual(["a*b.", "a*b.", "a**."]);
    expect(reached(rows, 3)).toEqual(["a*b.", "a*b.", "a***"]);
    expect(reached(rows, 5)).toEqual(["a*b*", "a*b*", "a***"]);
  });

  test("doesn't slip between two land tiles meeting at a corner", () => {
    // A diagonal step would put (2,1) at 1 + 1.4 tiles; there's no other way.
    expect(reached(["a.-.", "--.."], 3)).toEqual(["a*-.", "--.."]);
  });

  test("a player with no coast reaches nothing", () => {
    expect(reached(["bab...", "bbb..."], 5)).toEqual(["bab...", "bbb..."]);
  });

  test("an oil rig out at sea reaches on from where it stands", () => {
    // A rig at x=3 (in reach of the coast): reach goes 3 on from it too.
    // (Its own tile isn't listed: it's taken. A diagonal step costs ~1.4.)
    const rows = ["a.........", "a........."];
    expect(reached(rows, 3)).toEqual(["a***......", "a***......"]);
    expect(reached(rows, 3, [3])).toEqual(["a**.***...", "a*****...."]);
  });
});
