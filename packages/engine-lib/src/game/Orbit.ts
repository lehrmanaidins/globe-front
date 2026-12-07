import { GameMap, TileRef } from "@openfront/engine-api/game/GameMap";
import { CUBE_FACES, CubeTopology } from "./CubeTopology";

/*
 * Orbits of satellites and rods from god: the great circle through a launch
 * site, heading toward a point the player picked. The simulation runs it as
 * a ring of tiles, so it uses only + - * / and sqrt (correctly rounded):
 * every client gets the same tiles.
 *
 * A tile's direction from the globe's centre is its point on the cube,
 * normalised. Turning that direction by small fixed steps about the orbit's
 * axis traces the circle; each step's direction is put back on the cube to
 * find its tile.
 */

const topologies = new Map<number, CubeTopology>();

function topology(n: number): CubeTopology {
  let t = topologies.get(n);
  if (t === undefined) {
    t = new CubeTopology(n);
    topologies.set(n, t);
  }
  return t;
}

/** The unit direction of a tile's centre from the globe's centre. */
export function tileDirection(map: GameMap, tile: TileRef): number[] {
  const p = topology(map.cubeFaceSize()).cubePoint(tile);
  const len = Math.sqrt(p[0] * p[0] + p[1] * p[1] + p[2] * p[2]);
  return [p[0] / len, p[1] / len, p[2] / len];
}

/** The tile a direction from the globe's centre points at. */
export function directionTile(map: GameMap, v: readonly number[]): TileRef {
  const n = map.cubeFaceSize();
  const ax = Math.abs(v[0]);
  const ay = Math.abs(v[1]);
  const az = Math.abs(v[2]);
  let c: readonly number[];
  let m: number;
  if (ax >= ay && ax >= az) {
    c = [v[0] > 0 ? 1 : -1, 0, 0];
    m = ax;
  } else if (ay >= az) {
    c = [0, v[1] > 0 ? 1 : -1, 0];
    m = ay;
  } else {
    c = [0, 0, v[2] > 0 ? 1 : -1];
    m = az;
  }
  const face = CUBE_FACES.find(
    (f) => f.c[0] === c[0] && f.c[1] === c[1] && f.c[2] === c[2],
  )!;
  // On the face plane, in doubled tile units: the face spans [-n, n].
  const s = n / m;
  const a = s * (v[0] * face.r[0] + v[1] * face.r[1] + v[2] * face.r[2]);
  const b = s * (v[0] * face.d[0] + v[1] * face.d[1] + v[2] * face.d[2]);
  const i = Math.max(0, Math.min(n - 1, Math.floor((a + n) / 2)));
  const j = Math.max(0, Math.min(n - 1, Math.floor((b + n) / 2)));
  const width = 4 * n;
  return (face.cy * n + j) * width + face.cx * n + i;
}

/**
 * The tiles of the great circle that starts at `from` and heads toward
 * `toward`, about one tile apart, once round the globe (not repeating
 * `from` at the end). Empty off a globe, or when the two tiles are the same
 * or opposite (no single circle through them).
 */
export function greatCircleTiles(
  map: GameMap,
  from: TileRef,
  toward: TileRef,
): TileRef[] {
  const n = map.cubeFaceSize();
  if (n <= 0) return [];
  const u = tileDirection(map, from);
  const t = tileDirection(map, toward);
  // w: the part of t square to u, so (u, w) span the orbit's plane.
  const dot = u[0] * t[0] + u[1] * t[1] + u[2] * t[2];
  const w = [t[0] - dot * u[0], t[1] - dot * u[1], t[2] - dot * u[2]];
  const wl = Math.sqrt(w[0] * w[0] + w[1] * w[1] + w[2] * w[2]);
  if (wl < 1e-9) return [];
  w[0] /= wl;
  w[1] /= wl;
  w[2] /= wl;

  // The cube's equator is 4n tiles round, so one tile is about 2π/(4n)
  // radians. A rotation built from a half-angle tangent q is exact up to
  // rounding: cos = (1-q²)/(1+q²), sin = 2q/(1+q²). Half a tile a step
  // keeps neighbouring tiles from being skipped.
  const q = Math.PI / (16 * n);
  const stepCos = (1 - q * q) / (1 + q * q);
  const stepSin = (2 * q) / (1 + q * q);

  const tiles: TileRef[] = [from];
  let cs = 1;
  let sn = 0;
  let wentNegative = false;
  // Twice the steps a full turn needs, as a guard.
  const maxSteps = 32 * n;
  for (let k = 0; k < maxSteps; k++) {
    const c2 = cs * stepCos - sn * stepSin;
    const s2 = sn * stepCos + cs * stepSin;
    const len = Math.sqrt(c2 * c2 + s2 * s2);
    cs = c2 / len;
    sn = s2 / len;
    if (sn < 0) wentNegative = true;
    // Back where it started: the angle passed 2π.
    if (wentNegative && sn >= 0) break;
    const tile = directionTile(map, [
      cs * u[0] + sn * w[0],
      cs * u[1] + sn * w[1],
      cs * u[2] + sn * w[2],
    ]);
    if (tile !== tiles[tiles.length - 1] && tile !== from) tiles.push(tile);
  }
  return tiles;
}

/**
 * The index of the orbit tile nearest `target`, and its squared distance,
 * by the map's distance. -1 for an empty orbit.
 */
export function nearestOrbitIndex(
  map: GameMap,
  orbit: readonly TileRef[],
  target: TileRef,
): { index: number; distSquared: number } {
  let index = -1;
  let best = Infinity;
  for (let i = 0; i < orbit.length; i++) {
    const d = map.euclideanDistSquared(orbit[i], target);
    if (d < best) {
      best = d;
      index = i;
    }
  }
  return { index, distSquared: best };
}
