import { describe, expect, it } from "vitest";
import { CubeProjection } from "../../src/client/globe/CubeGlobe";
import {
  defenseCoverageInstances,
  FLOATS_PER_INSTANCE,
} from "../../src/client/render/gl/passes/DefenseCoveragePass";

const N = 64;
const RANGE = 20;
const proj = new CubeProjection(N);

function angleTiles(ax: number, ay: number, bx: number, by: number): number {
  const a = proj.tileToVec(ax, ay)!;
  const b = proj.tileToVec(bx, by)!;
  const chord = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  return 2 * Math.asin(Math.min(1, chord / 2)) * proj.tilesPerRadian;
}

/** Every atlas tile within range of the post on the sphere sits in a box on its own face. */
function checkCovered(px: number, py: number): number {
  const { data, count } = defenseCoverageInstances(
    [{ x: px, y: py, ownerID: 1, range: RANGE }],
    proj,
  );
  const boxes = [];
  for (let i = 0; i < count; i++) {
    const o = i * FLOATS_PER_INSTANCE;
    boxes.push({
      x0: data[o + 3],
      y0: data[o + 4],
      x1: data[o + 5],
      y1: data[o + 6],
      face: data[o + 10],
    });
  }
  let inRange = 0;
  for (let y = 0; y < proj.mapH; y++) {
    for (let x = 0; x < proj.mapW; x++) {
      const face = proj.faceAt(x, y);
      if (face < 0) continue;
      if (angleTiles(px + 0.5, py + 0.5, x + 0.5, y + 0.5) > RANGE) continue;
      inRange++;
      const hit = boxes.some(
        (b) =>
          b.face === face &&
          x + 0.5 >= b.x0 &&
          x + 0.5 <= b.x1 &&
          y + 0.5 >= b.y0 &&
          y + 0.5 <= b.y1,
      );
      expect(hit, `tile ${x},${y} (face ${face})`).toBe(true);
    }
  }
  return boxes.length;
}

describe("defense coverage on a globe", () => {
  it("stays on one face away from the edges", () => {
    expect(checkCovered(N * 1.5, N * 1.5)).toBe(1);
  });

  it("carries across a face edge", () => {
    // Near the top edge of F1 (atlas row N), which folds onto the top face.
    expect(checkCovered(N * 1.5, N + 5)).toBe(2);
  });

  it("reaches all three faces around a cube corner", () => {
    expect(checkCovered(N * 2 - 3, N + 3)).toBe(3);
  });

  it("keeps one plain box per post on a flat map", () => {
    const { data, count } = defenseCoverageInstances(
      [{ x: 10, y: 20, ownerID: 3, range: RANGE }],
      null,
    );
    expect(count).toBe(1);
    expect(Array.from(data)).toEqual([
      10,
      20,
      3,
      10 - 21,
      20 - 21,
      10 + 21,
      20 + 21,
      0,
      0,
      0,
      -1,
      RANGE,
    ]);
  });

  it("stamps each post as wide as its level reaches", () => {
    const { data } = defenseCoverageInstances(
      [
        { x: 100, y: 100, ownerID: 3, range: 30 },
        { x: 100, y: 100, ownerID: 3, range: 50 },
      ],
      null,
    );
    const at = (i: number, f: number) => data[i * FLOATS_PER_INSTANCE + f];
    expect([at(0, 3), at(0, 11)]).toEqual([100 - 31, 30]);
    expect([at(1, 3), at(1, 11)]).toEqual([100 - 51, 50]);
  });
});
