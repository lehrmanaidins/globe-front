/**
 * OrbitPass's shapes, built via its prototype (no GL): a rod's band runs the
 * rod's reach either side of its orbit's tiles, and a satellite's cone reaches down to the ground it sees.
 */

import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { greatCircleTiles } from "@openfront/engine-lib/game/Orbit";
import { describe, expect, it } from "vitest";
import { CubeProjection } from "../../../../src/client/globe/CubeGlobe";
import { OrbitPass } from "../../../../src/client/render/gl/passes/OrbitPass";
import { GlobeTrack } from "../../../../src/client/render/gl/utils/GlobeFlights";
import { OrbitTracker } from "../../../../src/client/render/gl/utils/GlobeOrbits";
import type { UnitState } from "../../../../src/client/render/types";

const N = 32;
const W = 4 * N;
const ALT = 12;
const REACH = 6;
const VIEW = 9;
const at = (x: number, y: number) => y * W + x;

function harness() {
  const track = new GlobeTrack(new CubeProjection(N));
  const orbits = new OrbitTracker(track, {
    launchTicks: 20,
    altitude: ALT,
    speed: 2,
  });
  const pass = Object.create(OrbitPass.prototype) as OrbitPass;
  Object.assign(pass, {
    orbits,
    settings: { orbit: {} },
    ranges: { satelliteView: VIEW, rodReach: REACH },
    verts: new Float32Array(1024 * 5),
    count: 0,
    calls: [],
    localPlayerID: 1,
    scratch: new Float32Array(3),
  });
  return { track, orbits, pass: pass as any };
}

/** The vertices of draw call `i`: [x, y, z, rimFraction, across]. */
function vertices(pass: any, i: number): number[][] {
  const [first, count] = pass.calls.slice(i * 4, i * 4 + 2);
  const out: number[][] = [];
  for (let v = first; v < first + count; v++) {
    out.push(Array.from(pass.verts.slice(v * 5, v * 5 + 5)));
  }
  return out;
}

const angle = (a: number[], b: number[]) => {
  const la = Math.hypot(a[0], a[1], a[2]);
  const lb = Math.hypot(b[0], b[1], b[2]);
  const d = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (la * lb);
  return Math.acos(Math.min(1, Math.max(-1, d)));
};

describe("OrbitPass geometry", () => {
  it("a rod's band runs its reach either side of its orbit", () => {
    const { track, pass } = harness();
    const ring = greatCircleTiles(
      { cubeFaceSize: () => N },
      at(N + N / 2, N + N / 2),
      at(2 * N + N / 2, N + N / 4),
    );
    pass.addBand(ring, REACH, 2);
    const R = track.proj.tilesPerRadian;
    const dirs = ring.map((t: number) => track.dir(t));
    const fromOrbit = (p: number[]) =>
      Math.min(...dirs.map((d: number[]) => angle(p, d))) * R;

    const band = vertices(pass, 0);
    expect(band.length).toBeGreaterThan(0);
    for (const v of band.filter((v) => Math.abs(v[4]) === 1)) {
      // Within a tile or so: measured to the nearest orbit tile's centre,
      // and those are rounded to the grid.
      expect(Math.abs(fromOrbit(v) - REACH)).toBeLessThan(1.5);
    }
    // The band and its outline (the path in the sky is drawn as a
    // trajectory instead).
    expect(pass.calls.length).toBe(8);
    // The outline: strips starting at the band's edges and going out, drawn
    // apart from the fill so only the outer edge of overlapping bands shows.
    expect(pass.calls[6]).toBe(7);
    const rim = vertices(pass, 1);
    for (const v of rim.filter((v) => v[3] === 0)) {
      expect(Math.abs(fromOrbit(v) - REACH)).toBeLessThan(1.5);
    }
    for (const v of rim.filter((v) => v[3] === 1)) {
      expect(fromOrbit(v)).toBeGreaterThan(REACH);
    }
    expect(pass.drawOrder()).toEqual([0, 4]);
    pass.calls = [...pass.calls.slice(4), ...pass.calls.slice(0, 4)];
    // Outlines after every fill, whatever order they were built in.
    expect(pass.drawOrder()).toEqual([4, 0]);
  });

  it("a satellite's cone runs from it down to the ground it sees", () => {
    const { track, orbits, pass } = harness();
    const pos = at(N + 10, N + 12);
    const sat = {
      id: 3,
      unitType: UnitType.Satellite,
      ownerID: 1,
      pos,
      lastPos: pos,
      isActive: true,
      underConstruction: false,
      constructionStartTick: null,
      targetTile: null,
    } as unknown as UnitState;
    orbits.update(new Map([[3, sat]]), 0);
    pass.addCone(orbits.orbits.get(3), 1);
    const R = track.proj.tilesPerRadian;
    const under = track.dir(pos);

    // Calls: the ground it sees, its outline, then the cone's sides.
    const sides = vertices(pass, 2);
    const tips = sides.filter((v) => v[3] === 0);
    const rims = sides.filter((v) => v[3] === 1);
    for (const tip of tips) {
      expect(Math.hypot(tip[0], tip[1], tip[2])).toBeCloseTo(1 + ALT / R, 5);
      expect(angle(tip, under)).toBeLessThan(1e-5);
    }
    for (const rim of rims) {
      expect(angle(rim, under) * R).toBeCloseTo(VIEW, 3);
    }
    // The ground it sees is filled out to the same rim; the local player's.
    const ground = vertices(pass, 0);
    expect(Math.max(...ground.map((v) => angle(v, under) * R))).toBeCloseTo(
      VIEW,
      3,
    );
    expect(pass.calls[3]).toBe(0);
    // The outline runs just outside the ground it sees.
    const outline = vertices(pass, 1).map((v) => angle(v, under) * R);
    expect(Math.min(...outline)).toBeCloseTo(VIEW, 3);
    expect(Math.max(...outline)).toBeGreaterThan(VIEW);
  });

  it("draws the local player's satellite views first, so theirs show where views meet", () => {
    const { pass } = harness();
    // first, count, mode, colour: another's footprint and cone, a band,
    // then mine. Bands are capped too (overlapping ones don't darken).
    pass.calls = [0, 3, 1, 1, 3, 3, 0, 1, 6, 3, 2, 2, 9, 3, 1, 0, 12, 3, 0, 0];
    expect(pass.drawOrder()).toEqual([12, 16, 0, 4, 8]);
  });

  it("a hydrophone's hearing is a disc of its range on the sea, capped like a footprint", () => {
    const { track, pass } = harness();
    const R = track.proj.tilesPerRadian;
    const pos = at(N + 8, N + 20);
    const under = track.dir(pos);
    pass.addDisc(under, 7 / R, 1, 4);
    const disc = vertices(pass, 0);
    expect(Math.max(...disc.map((v) => angle(v, under) * R))).toBeCloseTo(7, 3);
    for (const v of disc) {
      expect(Math.hypot(v[0], v[1], v[2])).toBeCloseTo(1 + 0.6 / R, 5);
    }
    // Hearing is capped too: another player's after mine.
    pass.calls = [0, 3, 4, 1, 3, 3, 4, 0];
    expect(pass.drawOrder()).toEqual([4, 0]);
  });

  it("outlines draw after every fill, so each shows only off the others", () => {
    const { pass } = harness();
    // first, count, mode, colour: my footprint's outline (5), another's
    // hearing (4), my footprint (1), another's hearing outline (6).
    pass.calls = [0, 3, 5, 0, 3, 3, 4, 1, 6, 3, 1, 0, 9, 3, 6, 1];
    expect(pass.drawOrder()).toEqual([8, 4, 0, 12]);
  });
});
