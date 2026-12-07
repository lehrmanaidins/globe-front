import { GameMap, TileRef } from "@openfront/engine-api/game/GameMap";
import { atan, tan } from "../DetMath";
import { CUBE_FACES } from "./CubeTopology";

/** All the orbit's tile math reads of a map: the globe's face size. */
export type OrbitMap = Pick<GameMap, "cubeFaceSize">;

/*
 * Orbits of satellites and rods from god: the great circle through a launch
 * site, heading toward a point the player picked. The simulation runs it as
 * a ring of tiles, so it uses only + - * /, sqrt and DetMath (correctly
 * rounded or built from those): every client gets the same tiles.
 *
 * A tile's direction from the globe's centre follows the globe as drawn:
 * across a face, equal steps in tiles are equal steps in angle (the face
 * axes are scaled by tan, as the client's CubeProjection does). On a plain
 * cube projection a great circle comes out bent on the drawn globe. Turning
 * a direction by small fixed steps about the orbit's axis traces the
 * circle; each step's direction is put back on the cube to find its tile.
 */

const QUARTER_PI = Math.PI / 4;

/** The unit direction of a tile's centre from the globe's centre (0s on void). */
export function tileDirection(map: OrbitMap, tile: TileRef): number[] {
  const n = map.cubeFaceSize();
  const width = 4 * n;
  const x = tile % width;
  const y = (tile - x) / width;
  const cx = Math.floor(x / n);
  const cy = Math.floor(y / n);
  const face = CUBE_FACES.find((f) => f.cx === cx && f.cy === cy);
  if (face === undefined) return [0, 0, 0];
  // The tile centre on the face, in [-1, 1] across it, as an angle.
  const a = tan(((2 * (x - cx * n) + 1) / n - 1) * QUARTER_PI);
  const b = tan(((2 * (y - cy * n) + 1) / n - 1) * QUARTER_PI);
  const v = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    v[i] = face.c[i] + a * face.r[i] + b * face.d[i];
  }
  const len = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
  return [v[0] / len, v[1] / len, v[2] / len];
}

/** The tile a direction from the globe's centre points at (need not be unit). */
export function directionTile(map: OrbitMap, v: readonly number[]): TileRef {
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
  // Where it meets the face plane, then back from angle to tiles: [0, n).
  const pa = (v[0] * face.r[0] + v[1] * face.r[1] + v[2] * face.r[2]) / m;
  const pb = (v[0] * face.d[0] + v[1] * face.d[1] + v[2] * face.d[2]) / m;
  const a = ((atan(pa) / QUARTER_PI + 1) * n) / 2;
  const b = ((atan(pb) / QUARTER_PI + 1) * n) / 2;
  const i = Math.max(0, Math.min(n - 1, Math.floor(a)));
  const j = Math.max(0, Math.min(n - 1, Math.floor(b)));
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
  map: OrbitMap,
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

/**
 * Where a rod dropped from a satellite at `at` on `orbit` comes down on
 * `target`: `drop`, the orbit tile nearest the target, and `ahead`, how many
 * tiles the satellite still flies to reach it. A drop point nearer than
 * `minLead` (too close to deorbit onto) waits a lap. Null when the target
 * lies more than `tolerance` tiles off the orbit, or the orbit is too short
 * to deorbit from.
 */
export function rodDropPlan(
  map: Pick<GameMap, "euclideanDistSquared">,
  orbit: readonly TileRef[],
  at: number,
  target: TileRef,
  tolerance: number,
  minLead: number,
): { drop: number; ahead: number } | null {
  const n = orbit.length;
  if (n <= minLead || at < 0) return null;
  let index = -1;
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    const d = map.euclideanDistSquared(orbit[i], target);
    if (d < best) {
      best = d;
      index = i;
    }
  }
  if (index < 0 || best > tolerance * tolerance) return null;
  let ahead = (index - at + n) % n;
  if (ahead < minLead) ahead += n;
  return { drop: index, ahead };
}
