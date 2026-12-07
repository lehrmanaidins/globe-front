import { describe, expect, it } from "vitest";
import {
  CUBE_FACES,
  CubeTopology,
} from "../../../packages/engine-lib/src/game/CubeTopology";
import { GameMapImpl } from "../../../packages/engine-lib/src/game/GameMapImpl";

const N = 8;
const cube = new CubeTopology(N);
const W = cube.width;

/** Every real (non-void) tile of the atlas. */
function realTiles(): number[] {
  const out: number[] = [];
  for (let ref = 0; ref < cube.width * cube.height; ref++) {
    if (!cube.isVoid(ref)) out.push(ref);
  }
  return out;
}

const ref = (face: number, i: number, j: number) =>
  (CUBE_FACES[face].cy * N + j) * W + CUBE_FACES[face].cx * N + i;

/** A globe map, all water but the given land tiles, void made impassable. */
function globeMap(land: number[] = []): GameMapImpl {
  const terrain = new Uint8Array(cube.width * cube.height);
  for (let t = 0; t < terrain.length; t++) {
    if (cube.isVoid(t)) terrain[t] = 0x80 | 31; // impassable
  }
  for (const t of land) terrain[t] = 0x80 | 5;
  return new GameMapImpl(cube.width, cube.height, terrain, land.length, N);
}

describe("CubeTopology", () => {
  it("has 6N² real tiles", () => {
    expect(realTiles()).toHaveLength(6 * N * N);
  });

  it("gives every tile four distinct real neighbours, symmetrically", () => {
    const steps = [
      [0, -1],
      [0, 1],
      [-1, 0],
      [1, 0],
    ];
    for (const t of realTiles()) {
      const ns = steps.map(([dx, dy]) => cube.offset(t, dx, dy));
      expect(new Set(ns).size, `tile ${t}`).toBe(4);
      for (const n of ns) {
        expect(n).toBeGreaterThanOrEqual(0);
        expect(cube.isVoid(n)).toBe(false);
        expect(n).not.toBe(t);
        // n lists t among its own neighbours.
        const back = steps.map(([dx, dy]) => cube.offset(n, dx, dy));
        expect(back, `${t} -> ${n}`).toContain(t);
      }
    }
  });

  it("keeps plain grid neighbours inside a face and across atlas-adjacent faces", () => {
    // F0's east edge runs into F1 in the atlas: plain x + 1.
    expect(cube.offset(ref(1, N - 1, 3), 1, 0)).toBe(ref(2, 0, 3));
    // T sits above F1: T's bottom row steps down into F1's top row.
    expect(cube.offset(ref(0, 5, N - 1), 0, 1)).toBe(ref(2, 5, 0));
    expect(cube.offset(ref(2, 4, 4), 1, 1)).toBe(ref(2, 5, 5));
  });

  it("wraps the equator: east of F3 is F0", () => {
    expect(cube.offset(ref(4, N - 1, 2), 1, 0)).toBe(ref(1, 0, 2));
    expect(cube.offset(ref(1, 0, 2), -1, 0)).toBe(ref(4, N - 1, 2));
  });

  it("walks once round the equator back to the start", () => {
    const start = ref(2, 3, 5);
    expect(cube.offset(start, 4 * N, 0)).toBe(start);
    expect(cube.offset(start, -4 * N, 0)).toBe(start);
  });

  it("walks over the pole and back", () => {
    const start = ref(2, 3, 5);
    // North over T and down the far side is 4N tiles round a great circle.
    expect(cube.offset(start, 0, -4 * N)).toBe(start);
  });

  it("measures delta as the inverse of offset near a tile", () => {
    for (const t of realTiles()) {
      for (const [dx, dy] of [
        [0, 0],
        [3, -2],
        [-5, 1],
        [2, 6],
        [-1, -7],
      ]) {
        const o = cube.offset(t, dx, dy);
        const [ex, ey] = cube.delta(t, o);
        // Folding round a cube corner can land on a tile that's nearer
        // another way; the round trip must never be longer.
        expect(ex * ex + ey * ey).toBeLessThanOrEqual(dx * dx + dy * dy);
        if (Math.abs(dx) + Math.abs(dy) <= 1) {
          expect([ex, ey]).toEqual([dx, dy]);
        }
      }
    }
  });

  it("measures distance symmetrically", () => {
    const tiles = realTiles();
    for (let k = 0; k < 2000; k++) {
      const a = tiles[(k * 7919) % tiles.length];
      const b = tiles[(k * 104729 + 13) % tiles.length];
      const [x1, y1] = cube.delta(a, b);
      const d1 = x1 * x1 + y1 * y1;
      const [x2, y2] = cube.delta(b, a);
      expect(x2 * x2 + y2 * y2, `${a} <-> ${b}`).toBe(d1);
    }
  });

  it("puts antipodal tiles about half the globe apart", () => {
    // Near the centres of F1 and F3: two faces of N tiles apart, give or
    // take the half tile the centre tile is off the true centre.
    const [dx, dy] = cube.delta(ref(2, N / 2, N / 2), ref(4, N / 2, N / 2));
    expect(Math.hypot(dx, dy)).toBeGreaterThanOrEqual(2 * N - 1);
    expect(Math.hypot(dx, dy)).toBeLessThanOrEqual(2 * N + 1);
  });
});

describe("GameMapImpl on a globe", () => {
  it("rejects dimensions that aren't a cube atlas", () => {
    expect(() => new GameMapImpl(10, 6, new Uint8Array(60), 0, N)).toThrow(
      /cube atlas/,
    );
  });

  it("matches the topology's neighbours in every neighbour helper", () => {
    const map = globeMap();
    const out4: number[] = [];
    for (const t of realTiles()) {
      const expected = [
        cube.offset(t, 0, -1),
        cube.offset(t, 0, 1),
        cube.offset(t, -1, 0),
        cube.offset(t, 1, 0),
      ];
      expect(map.neighbors(t)).toEqual(expected);
      expect(map.neighbors4(t, out4)).toBe(4);
      expect(out4.slice(0, 4)).toEqual(expected);
      const seen: number[] = [];
      map.forEachNeighbor(t, (n) => seen.push(n));
      expect(seen).toEqual(expected);
    }
  });

  it("lists up to eight distinct diagonal neighbours", () => {
    const map = globeMap();
    const out: number[] = [];
    for (const t of realTiles()) {
      const k = map.neighbors8(t, out);
      const ns = out.slice(0, k);
      expect(new Set(ns).size).toBe(k);
      expect(k).toBeGreaterThanOrEqual(7); // 7 at a cube corner
      for (const n of ns) expect(cube.isVoid(n)).toBe(false);
      const seen: number[] = [];
      map.forEachNeighborWithDiag(t, (n) => seen.push(n));
      expect(seen).toEqual(ns);
    }
  });

  it("has no map edge", () => {
    const map = globeMap();
    for (const t of realTiles()) expect(map.isOnEdgeOfMap(t)).toBe(false);
  });

  it("floods the whole globe from one tile", () => {
    const map = globeMap();
    const seen = map.bfs(ref(2, 0, 0), (gm, t) => !gm.isImpassable(t));
    expect(seen.size).toBe(6 * N * N);
  });

  it("finds a circle across a face edge", () => {
    const map = globeMap();
    // On F3's east edge: half the circle lies on F0, across the atlas.
    const centre = ref(4, N - 1, N / 2);
    const tiles = map.circleSearch(centre, 2);
    expect(tiles.size).toBe(13); // the same 13 tiles as on a flat map
    expect(
      [...tiles].some(
        (t) => CUBE_FACES.indexOf(CUBE_FACES[cube.faceOf(t)]) === 1,
      ),
    ).toBe(true);
  });

  it("measures distance across the wrap like any other step", () => {
    const map = globeMap();
    const a = ref(4, N - 1, 2);
    const b = ref(1, 1, 2);
    expect(map.manhattanDist(a, b)).toBe(2);
    expect(map.euclideanDistSquared(a, b)).toBe(4);
    expect(map.delta(a, b)).toEqual([2, 0]);
  });

  it("marks a border across a cube edge", () => {
    const a = ref(4, N - 1, 2);
    const b = ref(1, 0, 2);
    const map = globeMap([a, b]);
    map.setOwnerID(a, 1);
    expect(map.isBorder(a)).toBe(true);
    map.setOwnerID(b, 1);
    // Every other neighbour of a is unowned water.
    expect(map.neighbors(a).filter((n) => map.ownerID(n) === 1)).toEqual([b]);
  });

  it("leaves a flat map's arithmetic alone", () => {
    const flat = new GameMapImpl(4, 3, new Uint8Array(12), 0);
    expect(flat.cubeFaceSize()).toBe(0);
    expect(flat.offset(flat.ref(3, 1), 1, 0)).toBe(-1);
    expect(flat.offset(flat.ref(1, 1), 2, 1)).toBe(flat.ref(3, 2));
    expect(flat.delta(flat.ref(3, 1), flat.ref(0, 2))).toEqual([-3, 1]);
  });
});
