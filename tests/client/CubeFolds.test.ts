import { CubeTopology } from "@openfront/engine-lib/game/CubeTopology";
import { describe, expect, it } from "vitest";
import { CubeFolds } from "../../src/client/render/gl/utils/CubeFolds";

// Mirrors stepOwner in border-compute.frag.glsl.
function shaderStep(
  folds: CubeFolds,
  x: number,
  y: number,
  dir: number,
): number {
  const n = folds.n;
  const [dx, dy] = [
    [0, -1],
    [0, 1],
    [-1, 0],
    [1, 0],
  ][dir];
  let cx = x + dx;
  let cy = y + dy;
  const cellX = Math.floor(x / n);
  const cellY = Math.floor(y / n);
  const off =
    cx < 0 ||
    cy < 0 ||
    Math.floor(cx / n) !== cellX ||
    Math.floor(cy / n) !== cellY;
  if (off) {
    const f = folds.cellFace[cellY * 4 + cellX];
    const t = dir < 2 ? x - cellX * n : y - cellY * n;
    const o = (f * 4 + dir) * 4;
    cx = folds.folds[o] + t * folds.folds[o + 2];
    cy = folds.folds[o + 1] + t * folds.folds[o + 3];
  }
  return cy * folds.width + cx;
}

// Mirrors ringOwner in border-compute.frag.glsl: the tile `off` from (x, y)
// when the offset leaves the face across one edge (null past a corner).
function shaderRing(
  folds: CubeFolds,
  x: number,
  y: number,
  ox: number,
  oy: number,
): number | null {
  const n = folds.n;
  const cx = x + ox;
  const cy = y + oy;
  const cellX = Math.floor(x / n);
  const cellY = Math.floor(y / n);
  const lox = cellX * n;
  const loy = cellY * n;
  const outX = cx < lox || cx > lox + n - 1;
  const outY = cy < loy || cy > loy + n - 1;
  if (!outX && !outY) return cy * folds.width + cx;
  if (outX && outY) return null;
  const f = folds.cellFace[cellY * 4 + cellX];
  let dir: number, t: number, k: number;
  if (outY) {
    dir = cy < loy ? 0 : 1;
    t = cx - lox;
    k = dir === 0 ? loy - cy : cy - (loy + n - 1);
  } else {
    dir = cx < lox ? 2 : 3;
    t = cy - loy;
    k = dir === 2 ? lox - cx : cx - (lox + n - 1);
  }
  const o = (f * 4 + dir) * 4;
  const px = folds.folds[o] + t * folds.folds[o + 2];
  const py = folds.folds[o + 1] + t * folds.folds[o + 3];
  const centreX = Math.floor(px / n) * n + n / 2;
  const centreY = Math.floor(py / n) * n + n / 2;
  const [ix, iy] =
    Math.abs(folds.folds[o + 2]) > 0.5
      ? [0, py < centreY ? 1 : -1]
      : [px < centreX ? 1 : -1, 0];
  return (py + iy * (k - 1)) * folds.width + (px + ix * (k - 1));
}

describe("CubeFolds", () => {
  it("rings past a face edge carry on into the next face", () => {
    const n = 16;
    const folds = new CubeFolds(n);
    const topo = new CubeTopology(n);
    let checked = 0;
    for (let y = 0; y < topo.height; y++) {
      for (let x = 0; x < topo.width; x++) {
        if (topo.faceOfXY(x, y) < 0) continue;
        for (let d = 1; d <= 6; d++) {
          for (const [ox, oy] of [
            [0, -d],
            [0, d],
            [-d, 0],
            [d, 0],
            [2, -d],
            [-d, 3],
          ]) {
            const got = shaderRing(folds, x, y, ox, oy);
            if (got === null) continue;
            expect(got).toBe(topo.offset(y * topo.width + x, ox, oy));
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it.each([8, 64])(
    "matches the engine's neighbours on every face edge (n=%i)",
    (n) => {
      const folds = new CubeFolds(n);
      const topo = new CubeTopology(n);
      const out = [0, 0, 0, 0];
      for (let y = 0; y < topo.height; y++) {
        for (let x = 0; x < topo.width; x++) {
          if (topo.faceOfXY(x, y) < 0 || !topo.isSpecial(x, y)) continue;
          topo.neighbors4(y * topo.width + x, out);
          for (let d = 0; d < 4; d++) {
            expect(shaderStep(folds, x, y, d)).toBe(out[d]);
          }
        }
      }
    },
  );
});
