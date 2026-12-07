import { CubeTopology } from "@openfront/engine-lib/game/CubeTopology";
import { describe, expect, it } from "vitest";
import {
  CubeProjection,
  faceOfDir,
  GlobeCamera,
  latLonToVec,
  rotateTowards,
  type Vec3,
  vecToLatLon,
} from "../../src/client/globe/CubeGlobe";

const N = 64;
const proj = new CubeProjection(N);

function angle(a: Vec3, b: Vec3): number {
  const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return Math.acos(Math.max(-1, Math.min(1, d)));
}

describe("CubeProjection", () => {
  it("round-trips every face's tiles through directions", () => {
    const topo = new CubeTopology(N);
    for (let y = 0.5; y < proj.mapH; y += 7) {
      for (let x = 0.5; x < proj.mapW; x += 7) {
        const v = proj.tileToVec(x, y);
        if (topo.isVoid(topo.width * Math.floor(y) + Math.floor(x))) {
          expect(v).toBeNull();
          continue;
        }
        const t = proj.vecToTile(v!);
        expect(t.x).toBeCloseTo(x, 6);
        expect(t.y).toBeCloseTo(y, 6);
      }
    }
  });

  it("puts the poles and longitude 0 where the map generator does", () => {
    // Face T (cell 1,0) is the north pole, B (1,2) the south, F1 (1,1) faces
    // longitude 0 and F2 (2,1) faces 90E.
    const at = (x: number, y: number) => vecToLatLon(proj.tileToVec(x, y)!);
    expect(at(1.5 * N, 0.5 * N).lat).toBeCloseTo(90, 6);
    expect(at(1.5 * N, 2.5 * N).lat).toBeCloseTo(-90, 6);
    const f1 = at(1.5 * N, 1.5 * N);
    expect(f1.lat).toBeCloseTo(0, 6);
    expect(f1.lon).toBeCloseTo(0, 6);
    expect(at(2.5 * N, 1.5 * N).lon).toBeCloseTo(90, 6);
    // Up the atlas is north on the equatorial faces, right is east.
    expect(at(1.5 * N, 1.2 * N).lat).toBeGreaterThan(0);
    expect(at(1.7 * N, 1.5 * N).lon).toBeGreaterThan(0);
  });

  it("joins atlas neighbours across folded face edges", () => {
    // The point just past the right edge of F3 (atlas x = 4N) is the left
    // edge of F0 (x = 0): the equatorial ring wraps.
    const a = proj.tileToVec(4 * N - 1e-6, 1.5 * N)!;
    const b = proj.tileToVec(1e-6, 1.5 * N)!;
    expect(angle(a, b)).toBeLessThan(1e-6);
    // T's left edge is F0's top edge.
    const t = proj.tileToVec(N + 1e-6, 0.25 * N)!;
    expect(faceOfDir(t)).toBe(0);
    const tile = proj.vecToTile(t, 1);
    expect(tile.y).toBeCloseTo(N, 3);
  });

  it("keeps tile sizes even, with no pinch at the poles", () => {
    const size = (x: number, y: number) =>
      angle(proj.tileToVec(x, y)!, proj.tileToVec(x + 1, y)!);
    const centre = size(1.5 * N, 1.5 * N);
    const corner = size(1, N + 1);
    const pole = size(1.5 * N, 0.5 * N);
    expect(pole / centre).toBeCloseTo(1, 6);
    expect(corner / centre).toBeGreaterThan(0.7);
    expect(corner / centre).toBeLessThan(1.4);
  });
});

describe("rotateTowards", () => {
  it("turns the source onto the target and keeps angles", () => {
    const from = latLonToVec(10, 20);
    const to = latLonToVec(-30, 100);
    const p = latLonToVec(40, -60);
    const r = rotateTowards(from, from, to);
    expect(angle(r, to)).toBeLessThan(1e-9);
    const rp = rotateTowards(p, from, to);
    expect(angle(rp, r)).toBeCloseTo(angle(p, from), 9);
  });
});

describe("GlobeCamera", () => {
  const cam = new GlobeCamera(proj);

  it("projects a tile and picks it back", () => {
    cam.set(1.5 * N, 1.5 * N, 4, 800, 600);
    for (const [x, y] of [
      [1.5 * N, 1.5 * N],
      [1.6 * N, 1.4 * N],
      [1.3 * N, 1.7 * N],
    ]) {
      const s = cam.tileToScreen(x, y)!;
      expect(s).not.toBeNull();
      const t = cam.screenToTile(s.x, s.y)!;
      expect(t.x).toBeCloseTo(x, 4);
      expect(t.y).toBeCloseTo(y, 4);
    }
    // The centre tile is at the centre of the screen.
    const c = cam.tileToScreen(1.5 * N, 1.5 * N)!;
    expect(c.x).toBeCloseTo(400, 6);
    expect(c.y).toBeCloseTo(300, 6);
  });

  it("hides the far side", () => {
    cam.set(1.5 * N, 1.5 * N, 4, 800, 600);
    expect(cam.tileToScreen(3.5 * N, 1.5 * N)).toBeNull();
  });

  it("finds every face in view and only those", () => {
    cam.set(1.5 * N, 1.5 * N, GlobeCamera.minZoom(proj, 800, 600), 800, 600);
    const all = cam.visibleFaceBounds();
    // Zoomed out over F1: F1 and its four neighbours show, F3 doesn't.
    expect(all[2]).not.toBeNull();
    expect(all[0]).not.toBeNull();
    expect(all[1]).not.toBeNull();
    expect(all[3]).not.toBeNull();
    expect(all[5]).not.toBeNull();
    expect(all[4]).toBeNull();
    // Bounds stay inside the face's atlas cell.
    const b = all[2]!;
    expect(b.minX).toBeGreaterThanOrEqual(N);
    expect(b.maxX).toBeLessThanOrEqual(2 * N);

    cam.set(1.5 * N, 1.5 * N, 40, 800, 600);
    const close = cam.visibleFaceBounds();
    expect(close.filter((f) => f !== null)).toHaveLength(1);
    expect(close[2]).not.toBeNull();
  });

  it("keeps the last real centre when asked for a void one", () => {
    cam.set(1.5 * N, 1.5 * N, 4, 800, 600);
    const before = [...cam.center];
    cam.set(0.5 * N, 0.5 * N, 4, 800, 600);
    expect([...cam.center]).toEqual(before);
  });
});
