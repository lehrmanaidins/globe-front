import { describe, expect, it } from "vitest";
import { CubeProjection } from "../../src/client/globe/CubeGlobe";
import { GlobeTrack } from "../../src/client/render/gl/utils/GlobeFlights";

const angle = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  const la = Math.hypot(a[0], a[1], a[2]);
  const lb = Math.hypot(b[0], b[1], b[2]);
  const d = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (la * lb);
  return Math.acos(Math.max(-1, Math.min(1, d)));
};

describe("GlobeTrack", () => {
  const n = 64;
  const track = new GlobeTrack(new CubeProjection(n));
  const w = 4 * n;
  // From face F1 (x 64..127) across its edge onto F2 (x 128..191).
  const src = 96 * w + 100;
  const end = 80 * w + 170;

  it("draws a flight along the great circle, evenly, across face edges", () => {
    const a = track.dir(src);
    const b = track.dir(end);
    const total = angle(a, b);
    // The arc's plane: every point lies in it, and progress is uniform.
    const nx = a[1] * b[2] - a[2] * b[1];
    const ny = a[2] * b[0] - a[0] * b[2];
    const nz = a[0] * b[1] - a[1] * b[0];
    const p = new Float32Array(3);
    for (let i = 0; i <= 10; i++) {
      const u = i / 10;
      track.point(src, end, u, 0, p, 0);
      expect(Math.hypot(p[0], p[1], p[2])).toBeCloseTo(1, 5);
      expect(angle(a, p)).toBeCloseTo(u * total, 4);
      expect(p[0] * nx + p[1] * ny + p[2] * nz).toBeCloseTo(0, 5);
    }
  });

  it("lifts the flight by its altitude", () => {
    const p = new Float32Array(3);
    track.point(src, end, 0.5, 20, p, 0);
    expect(Math.hypot(p[0], p[1], p[2])).toBeCloseTo(
      1 + 20 / track.proj.tilesPerRadian,
      5,
    );
  });

  it("puts the ground under the arc back on the atlas", () => {
    const g0 = track.ground(src, end, 0);
    expect(g0.x).toBeCloseTo(100.5, 3);
    expect(g0.y).toBeCloseTo(96.5, 3);
    const g1 = track.ground(src, end, 1);
    expect(g1.x).toBeCloseTo(170.5, 3);
    expect(g1.y).toBeCloseTo(80.5, 3);
  });
});
