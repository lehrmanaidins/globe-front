import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { CubeTopology } from "@openfront/engine-lib/game/CubeTopology";
import { greatCircleTiles } from "@openfront/engine-lib/game/Orbit";
import { describe, expect, it } from "vitest";
import { CubeProjection } from "../../../../src/client/globe/CubeGlobe";
import { GlobeTrack } from "../../../../src/client/render/gl/utils/GlobeFlights";
import {
  type OrbitTiming,
  OrbitTracker,
} from "../../../../src/client/render/gl/utils/GlobeOrbits";
import type { UnitState } from "../../../../src/client/render/types";

const N = 32;
const W = 4 * N;
const ALT = 20;
const at = (x: number, y: number) => y * W + x;

function tracker(timing: Partial<OrbitTiming> = {}): OrbitTracker {
  return new OrbitTracker(new GlobeTrack(new CubeProjection(N)), {
    launchTicks: 60,
    altitude: ALT,
    speed: 2,
    ...timing,
  });
}

function craft(
  type: UnitType,
  pos: number,
  extra: Partial<UnitState> = {},
): UnitState {
  return {
    id: 7,
    unitType: type,
    ownerID: 1,
    pos,
    lastPos: pos,
    isActive: true,
    underConstruction: false,
    constructionStartTick: null,
    targetTile: null,
    descending: false,
    orbitFrom: null,
    orbitToward: null,
    ...extra,
  } as UnitState;
}

const units = (u: UnitState) => new Map([[u.id, u]]);

describe("OrbitTracker", () => {
  it("climbs from the launch complex to orbit altitude, then stays there", () => {
    const t = tracker();
    const launch = at(N + N / 2, N + N / 2);
    const climbing = { underConstruction: true, constructionStartTick: 0 };
    t.update(units(craft(UnitType.Satellite, launch, climbing)), 0);
    expect(t.place(7, 1).alt).toBe(0);
    t.update(units(craft(UnitType.Satellite, launch, climbing)), 30);
    // Half the climb's time: eased, three quarters of the way up.
    expect(t.place(7, 1).alt).toBeCloseTo(ALT * 0.75);
    expect(t.place(7, 0).alt).toBe(0);
    t.update(units(craft(UnitType.Satellite, launch)), 60);
    expect(t.place(7, 1).alt).toBeCloseTo(ALT);
  });

  it("rebuilds the engine's orbit from the tiles it flies over", () => {
    const from = at(N + N / 2, N + N / 2);
    const toward = at(2 * N + N / 2, N + N / 4);
    const orbit = greatCircleTiles({ cubeFaceSize: () => N }, from, toward);
    expect(orbit.length).toBeGreaterThan(3 * N);
    const t = tracker();
    for (let i = 0; i < orbit.length / 3; i += 2) {
      t.update(units(craft(UnitType.RodFromGod, orbit[i])), i);
    }
    const ring = t.orbits.get(7)!.ring!;
    expect(ring).not.toBeNull();
    // Each tile seen is rounded, which can tilt the circle a hair: every
    // tile of the rebuilt ring is on the engine's or right beside it.
    const topo = new CubeTopology(N);
    const off = Math.max(
      ...ring.map((tile) =>
        Math.min(
          ...orbit.map((o) => {
            const [dx, dy] = topo.delta(o, tile);
            return Math.hypot(dx, dy);
          }),
        ),
      ),
    );
    expect(off).toBeLessThanOrEqual(1.5);
    expect(ring.length).toBeGreaterThan(orbit.length * 0.9);
  });

  it("brings a descending rod down as it nears its target", () => {
    const t = tracker();
    const over = at(N + 4, N + 10);
    const mid = at(N + 12, N + 11);
    const target = at(N + 20, N + 12);
    const rod = (pos: number, descending: boolean) =>
      units(
        craft(UnitType.RodFromGod, pos, { targetTile: target, descending }),
      );
    t.update(rod(over, false), 0);
    expect(t.place(7, 1).alt).toBeCloseTo(ALT);
    // The engine marks it descending once it has left its orbit.
    t.update(rod(over, true), 1);
    expect(t.place(7, 1).alt).toBeCloseTo(ALT);
    t.update(rod(mid, true), 2);
    const half = t.place(7, 1).alt;
    expect(half).toBeGreaterThan(ALT * 0.6);
    expect(half).toBeLessThan(ALT * 0.85);
    t.update(rod(target, true), 3);
    expect(t.place(7, 1).alt).toBeCloseTo(0);
    // Between ticks it slides from where it was to where it is.
    const p = t.place(7, 0);
    expect([Math.floor(p.x), Math.floor(p.y)]).toEqual([N + 12, N + 11]);
  });

  it("an orbit is a true circle on the globe as drawn", () => {
    const proj = new CubeProjection(N);
    const ring = greatCircleTiles(
      { cubeFaceSize: () => N },
      at(N + 3, N + 5),
      at(2 * N + 20, N + 27),
    );
    expect(ring.length).toBeGreaterThan(3 * N);
    const dirs = ring.map((tile) => {
      const v = proj.tileToVec((tile % W) + 0.5, Math.floor(tile / W) + 0.5)!;
      return v;
    });
    const a = dirs[0];
    const b = dirs[Math.floor(dirs.length / 4)];
    const n = [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
    const l = Math.hypot(n[0], n[1], n[2]);
    // Every tile within a tile or so of the circle's plane.
    for (const d of dirs) {
      const off = (d[0] * n[0] + d[1] * n[1] + d[2] * n[2]) / l;
      expect(Math.abs(off) * proj.tilesPerRadian).toBeLessThan(1.5);
    }
  });

  it("forgets crafts that are gone, and ignores everything else", () => {
    const t = tracker();
    t.update(units(craft(UnitType.Satellite, at(N + 1, N + 1))), 0);
    expect(t.has(7)).toBe(true);
    t.update(units(craft(UnitType.Warship, at(N + 1, N + 1))), 1);
    expect(t.has(7)).toBe(false);
  });

  describe("with the orbit the engine sends", () => {
    const from = at(N + N / 2, N + N / 2);
    const toward = at(2 * N + N / 2, N + N / 4);
    const orbit = greatCircleTiles({ cubeFaceSize: () => N }, from, toward);
    const sent = { orbitFrom: from, orbitToward: toward };
    // Timings that fit this small globe (its orbit is ~128 tiles round):
    // a climb ends speed*(L+1)/2 = 21 tiles along.
    const small = () => tracker({ launchTicks: 20 });

    it("knows the whole orbit from launch, tile for tile", () => {
      const t = small();
      t.update(
        units(
          craft(UnitType.Satellite, from, {
            ...sent,
            underConstruction: true,
            constructionStartTick: 0,
          }),
        ),
        0,
      );
      const o = t.orbits.get(7)!;
      expect(o.ring).toEqual(orbit);
      expect(o.index).toBe(0);
      expect(t.climbEndIndex(orbit)).toBe(21);
    });

    it("previews the flight path as a nuke's: climb targetable, then orbit out of reach", () => {
      const t = small();
      const R = t.track.proj.tilesPerRadian;
      const path = t.previewTrajectory(orbit, UnitType.RodFromGod, [], 100, 40)!;
      const pts = path.globe!.points!;
      expect(pts.length).toBe(101 * 3);
      const height = (j: number) =>
        (Math.hypot(pts[j * 3], pts[j * 3 + 1], pts[j * 3 + 2]) - 1) * R;
      // From the pad on the ground, up to orbit height by the climb's end.
      expect(height(0)).toBeCloseTo(0, 5);
      expect(height(40)).toBeCloseTo(ALT, 3);
      expect(height(100)).toBeCloseTo(ALT, 3);
      for (let j = 1; j <= 40; j++) {
        expect(height(j)).toBeGreaterThanOrEqual(height(j - 1));
      }
      // Targetable while it climbs; out of every SAM's reach after.
      expect(path.tUntargetableStart).toBeCloseTo(0.4);
      expect(path.tUntargetableEnd).toBe(1);
      expect(path.tSamIntercept).toBe(1);
      expect(path.globe!.src).toBe(orbit[0]);
      expect(path.globe!.dst).toBe(orbit[21]);
    });

    it("marks where a hostile radar first sees its climb", () => {
      const t = small();
      // An all-round radar 4 tiles from orbit tile 12, a half-ball 25
      // tiles round: the climb passes into it.
      const under = orbit[12];
      const radar = { x: (under % W) + 4, y: Math.floor(under / W), r: 25 };
      const path = t.previewTrajectory(
        orbit,
        UnitType.Satellite,
        [radar],
        100,
        40,
      )!;
      // Somewhere up the climb, before tile 12 is passed.
      expect(path.tSamIntercept).toBeGreaterThan(0);
      // (The climb is sampled evenly along the ground: 40 samples to 21 tiles.)
      expect(path.tSamIntercept).toBeLessThanOrEqual((40 * 13) / 21 / 100);
      // A small radar out under the orbit can't see it: it's up by then.
      const far = orbit[60];
      const high = t.previewTrajectory(
        orbit,
        UnitType.Satellite,
        [{ x: far % W, y: Math.floor(far / W), r: 5 }],
        100,
        40,
      )!;
      expect(high.tSamIntercept).toBe(1);
    });
  });

  describe("a rod dropped from a satellite", () => {
    const orbit = greatCircleTiles(
      { cubeFaceSize: () => N },
      at(N + 2, N + N / 2),
      at(N + 20, N + N / 2),
    );
    const R = new CubeProjection(N).tilesPerRadian;
    const height = (p: Float32Array, j: number) =>
      (Math.hypot(p[j * 3], p[j * 3 + 1], p[j * 3 + 2]) - 1) * R;

    it("rides the band at orbit height, then comes down onto its target", () => {
      const t = tracker();
      const target = orbit[70] - 3 * W;
      const path = t.strikeTrajectory(
        orbit,
        { at: 10, ahead: 60, target, lead: 20 },
        100,
      )!;
      const pts = path.globe!.points!;
      // Starts at the satellite, up in orbit.
      expect(height(pts, 0)).toBeCloseTo(ALT, 3);
      const track = new GlobeTrack(new CubeProjection(N));
      const start = track.dir(orbit[10]);
      const k = 1 + ALT / R;
      expect(pts[0]).toBeCloseTo(start[0] * k, 3);
      // Two thirds of the run along the orbit before it drops.
      expect(height(pts, 60)).toBeCloseTo(ALT, 3);
      expect(height(pts, 80)).toBeLessThan(ALT);
      // Ends on the target, on the ground.
      const end = track.dir(target);
      expect(height(pts, 100)).toBeCloseTo(0, 3);
      for (let i = 0; i < 3; i++) expect(pts[300 + i]).toBeCloseTo(end[i], 3);
      // Nothing can shoot it down.
      expect(path.tUntargetableStart).toBe(0);
      expect(path.tUntargetableEnd).toBe(1);
      expect(path.tSamIntercept).toBe(1);
      expect(path.globe!.dst).toBe(target);
    });

    it("deorbits at once when the drop point is within its lead", () => {
      const path = tracker().strikeTrajectory(
        orbit,
        { at: 10, ahead: 15, target: orbit[25], lead: 20 },
        50,
      )!;
      const pts = path.globe!.points!;
      expect(height(pts, 0)).toBeCloseTo(ALT, 3);
      expect(height(pts, 1)).toBeLessThan(ALT);
    });
  });
});
