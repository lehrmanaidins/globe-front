/**
 * Missiles in the air over a globe map: where their straight ground tracks
 * run on the sphere, how high they are (engine-lib FlightAltitude, the same
 * model the simulation's SAMs use), and the line strips that draw their
 * paths in 3D.
 */

import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { CubeTopology } from "@openfront/engine-lib/game/CubeTopology";
import { RADAR_CONE_COS2 } from "@openfront/engine-lib/game/Detection";
import {
  flightAltitude,
  flightGroundLength,
  inSamDome,
  mirvSeparationOffset,
} from "@openfront/engine-lib/game/FlightAltitude";
import { CubeProjection } from "../../../globe/CubeGlobe";
import type { UnitState } from "../../types";
import { HORIZON_SLOPE, type SAMInfo } from "./NukeTrajectory";

/** Floats per line-strip vertex: point xyz, neighbour xyz, side, t, distance. */
export const TRACK_FLOATS = 9;

export class GlobeTrack {
  readonly topo: CubeTopology;
  private readonly scratch = new Float32Array(3);

  constructor(readonly proj: CubeProjection) {
    this.topo = new CubeTopology(proj.n);
  }

  get width(): number {
    return this.topo.width;
  }

  /** Unfolded offset (tiles) from one tile to another, in from's face frame. */
  delta(from: number, to: number): [number, number] {
    const d = this.topo.delta(from, to);
    return [d[0], d[1]];
  }

  /** Unit direction of a tile's centre. */
  dir(tile: number): [number, number, number] {
    const w = this.topo.width;
    const v = this.proj.tileToVec((tile % w) + 0.5, Math.floor(tile / w) + 0.5);
    return v ? [v[0], v[1], v[2]] : [0, 0, 1];
  }

  /**
   * The world point (unit sphere) `alt` tiles above fraction u of the great
   * circle from `src` to `end`. The simulation's tiles follow the cube's
   * grid, which bends at face edges; on screen the flight is the true arc.
   */
  point(
    src: number,
    end: number,
    u: number,
    alt: number,
    out: Float32Array,
    o: number,
  ): void {
    slerpInto(this.dir(src), this.dir(end), u, out, o);
    const k = 1 + alt / this.proj.tilesPerRadian;
    out[o] *= k;
    out[o + 1] *= k;
    out[o + 2] *= k;
  }

  /** The atlas position (fractional tiles) under fraction u of the arc. */
  ground(src: number, end: number, u: number): { x: number; y: number } {
    const p = this.scratch;
    slerpInto(this.dir(src), this.dir(end), u, p, 0);
    return this.proj.vecToTile([p[0], p[1], p[2]]);
  }

  /**
   * Writes a line strip (2 vertices per sample, TRACK_FLOATS each) for the
   * part [u0, u1] of the flight of a `type` missile from src to end, from
   * `offset` floats into out; returns the floats written. t runs 0..1 over
   * the part drawn.
   */
  strip(
    type: string,
    src: number,
    end: number,
    u0: number,
    u1: number,
    samples: number,
    out: Float32Array,
    offset: number,
  ): number {
    const [dx, dy] = this.delta(src, end);
    const len = flightGroundLength(dx, dy);
    const pts = new Float32Array((samples + 1) * 3);
    for (let i = 0; i <= samples; i++) {
      const u = u0 + ((u1 - u0) * i) / samples;
      this.point(src, end, u, flightAltitude(type, u, len), pts, i * 3);
    }
    return this.stripThrough(pts, out, offset);
  }

  /**
   * As strip, through world points of any path (xyz each, at least two):
   * t runs 0..1 by point, evenly, and the distance along it in tiles.
   */
  stripThrough(pts: Float32Array, out: Float32Array, offset: number): number {
    const samples = pts.length / 3 - 1;
    const p = this.scratch;
    let dist = 0;
    let o = offset;
    for (let i = 0; i <= samples; i++) {
      const a = i * 3;
      if (i > 0) {
        const ddx = pts[a] - pts[a - 3];
        const ddy = pts[a + 1] - pts[a - 2];
        const ddz = pts[a + 2] - pts[a - 1];
        dist +=
          Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz) *
          this.proj.tilesPerRadian;
      }
      // The neighbour sets the line's direction: the next point, or past
      // the last one, the previous mirrored.
      if (i < samples) {
        p[0] = pts[a + 3];
        p[1] = pts[a + 4];
        p[2] = pts[a + 5];
      } else {
        p[0] = 2 * pts[a] - pts[a - 3];
        p[1] = 2 * pts[a + 1] - pts[a - 2];
        p[2] = 2 * pts[a + 2] - pts[a - 1];
      }
      for (const side of [-1, 1]) {
        out[o] = pts[a];
        out[o + 1] = pts[a + 1];
        out[o + 2] = pts[a + 2];
        out[o + 3] = p[0];
        out[o + 4] = p[1];
        out[o + 5] = p[2];
        out[o + 6] = side;
        out[o + 7] = i / samples;
        out[o + 8] = dist;
        o += TRACK_FLOATS;
      }
    }
    return o - offset;
  }
}

/**
 * Whether radar cover `c` (its lifted dome, and with an aim its 60° cone:
 * Detection.radarSees) holds something `alt` tiles above `tile`.
 */
export function coverHolds(
  topo: CubeTopology,
  c: SAMInfo,
  tile: number,
  alt: number,
): boolean {
  const w = topo.width;
  const at = c.y * w + c.x;
  // delta reuses one scratch array: read the first before the second.
  const d = topo.delta(at, tile);
  const gx = d[0];
  const gy = d[1];
  const distSq = gx * gx + gy * gy;
  if (!inSamDome(distSq, alt, c.r, HORIZON_SLOPE)) return false;
  if (c.aim === undefined) return true;
  const f = topo.delta(at, c.aim.y * w + c.aim.x);
  const fx = f[0];
  const fy = f[1];
  const dot = fx * gx + fy * gy;
  return dot >= 0 && dot * dot >= RADAR_CONE_COS2 * (fx * fx + fy * fy) * distSq;
}

/**
 * Where a bomb's flight leaves and re-enters the reach of the hostile radar
 * cover it passes under (above the highest of those ranges: all of it if it
 * passes under none), and where one of those radars first sees it, which
 * is when the nearest hostile SAM fires (SamDispatch), as fractions of the
 * flight, like computeTrajectoryThresholds on a flat map.
 */
export function globeTrajectoryThresholds(
  track: GlobeTrack,
  type: string,
  src: number,
  dst: number,
  covers: readonly SAMInfo[],
): {
  tUntargetableStart: number;
  tUntargetableEnd: number;
  tSamIntercept: number;
} {
  const [dx, dy] = track.delta(src, dst);
  const len = flightGroundLength(dx, dy);
  const w = track.width;
  const topo = track.topo;
  const steps = 160;
  const tiles: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    tiles.push(topo.offset(src, Math.floor(dx * u), Math.floor(dy * u)));
  }
  // The cover the track passes under, and the highest any of it reaches.
  let ceiling = 0;
  const near = covers.filter((c) => {
    const at = c.y * w + c.x;
    const r2 = c.r * c.r;
    if (!tiles.some((t) => sqDist(topo.delta(at, t)) <= r2)) return false;
    ceiling = Math.max(ceiling, c.r);
    return true;
  });
  // Bombs fly apex·4u(1-u): above the ceiling between the two roots.
  let tUntargetableStart = -1;
  let tUntargetableEnd = -1;
  const apex = flightAltitude(type, 0.5, len);
  if (apex > ceiling) {
    const r = Math.sqrt(1 - ceiling / apex);
    tUntargetableStart = (1 - r) / 2;
    tUntargetableEnd = (1 + r) / 2;
  }
  let tSamIntercept = 1;
  outer: for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const alt = flightAltitude(type, u, len);
    if (alt > ceiling) continue;
    for (const c of near) {
      if (coverHolds(topo, c, tiles[i], alt)) {
        tSamIntercept = u;
        break outer;
      }
    }
  }
  return { tUntargetableStart, tUntargetableEnd, tSamIntercept };
}

function sqDist(d: readonly number[]): number {
  return d[0] * d[0] + d[1] * d[1];
}

const FLYING: ReadonlySet<string> = new Set([
  UnitType.AtomBomb,
  UnitType.HydrogenBomb,
  UnitType.MIRV,
  UnitType.MIRVWarhead,
  UnitType.SAMMissile,
]);

export interface Flight {
  id: number;
  type: string;
  ownerID: number;
  /** Launch tile. */
  src: number;
  /** Where the flight ends (a MIRV's: where it releases its warheads). */
  end: number;
  len: number;
  /** Fraction flown at the last and the current tick. */
  u0: number;
  u1: number;
}

/**
 * Follows missiles in flight from tick to tick: their launch tile (from
 * their motion plan, else where they were first seen) and how far along
 * their track they are, for altitudes and contrails.
 */
export class FlightTracker {
  readonly flights = new Map<number, Flight>();
  private readonly seen = new Set<number>();

  constructor(readonly track: GlobeTrack) {}

  update(
    units: ReadonlyMap<number, UnitState>,
    origins?: ReadonlyMap<number, number>,
  ): void {
    this.seen.clear();
    for (const u of units.values()) {
      if (!u.isActive || u.waitTicks > 0 || !FLYING.has(u.unitType)) continue;
      this.seen.add(u.id);
      let f = this.flights.get(u.id);
      if (f === undefined) {
        const src = origins?.get(u.id) ?? u.lastPos ?? u.pos;
        f = {
          id: u.id,
          type: u.unitType,
          ownerID: u.ownerID,
          src,
          end: src,
          len: 0,
          u0: 0,
          u1: 0,
        };
        this.setEnd(f, u);
        this.flights.set(u.id, f);
      }
      f.u0 = f.u1;
      f.u1 = this.progress(f, u.pos);
      if (f.u0 > f.u1) f.u0 = f.u1;
    }
    for (const id of this.flights.keys()) {
      if (!this.seen.has(id)) this.flights.delete(id);
    }
  }

  private setEnd(f: Flight, u: UnitState): void {
    const target = u.targetTile ?? u.pos;
    if (u.unitType === UnitType.MIRV) {
      const [dx, dy] = this.track.delta(target, f.src);
      const [ox, oy] = mirvSeparationOffset(dx, dy);
      f.end = this.track.topo.offset(target, ox, oy);
    } else {
      f.end = target;
    }
    const [dx, dy] = this.track.delta(f.src, f.end);
    f.len = flightGroundLength(dx, dy);
  }

  /** Fraction of the track flown at a tile: its distance from launch. */
  private progress(f: Flight, pos: number): number {
    if (f.len <= 0) return 1;
    const [dx, dy] = this.track.delta(f.src, pos);
    return Math.min(1, flightGroundLength(dx, dy) / f.len);
  }

  /** Whether a unit is drawn on its flight's great-circle arc. */
  onArc(id: number): boolean {
    const f = this.flights.get(id);
    return f !== undefined && f.type !== UnitType.SAMMissile && f.len > 0;
  }

  /**
   * Where to draw a flight `alpha` of the way through the current tick: its
   * atlas position (fractional tiles) on the arc, and its altitude.
   */
  place(id: number, alpha: number): { x: number; y: number; alt: number } {
    const f = this.flights.get(id)!;
    const u = f.u0 + (f.u1 - f.u0) * alpha;
    const g = this.track.ground(f.src, f.end, u);
    return { x: g.x, y: g.y, alt: flightAltitude(f.type, u, f.len) };
  }

  /** A flight's altitude (tiles) at fraction u. */
  altitudeAt(f: Flight, u: number): number {
    if (f.type !== UnitType.SAMMissile) return flightAltitude(f.type, u, f.len);
    return 0;
  }

  /**
   * Altitude of a unit at the current tick (ut = 1) or the last (ut = 0). A
   * SAM missile climbs towards the bomb it was fired at.
   */
  altitude(
    u: UnitState,
    units: ReadonlyMap<number, UnitState>,
    ut: 0 | 1,
  ): number {
    const f = this.flights.get(u.id);
    if (f === undefined) return 0;
    if (f.type !== UnitType.SAMMissile) {
      return flightAltitude(f.type, ut === 1 ? f.u1 : f.u0, f.len);
    }
    const targetId = u.targetUnitId;
    const tf = targetId === null ? undefined : this.flights.get(targetId);
    const target = targetId === null ? undefined : units.get(targetId);
    if (tf === undefined || target === undefined) return 0;
    const bombAlt = flightAltitude(tf.type, ut === 1 ? tf.u1 : tf.u0, tf.len);
    const pos = ut === 1 ? u.pos : u.lastPos;
    const [ax, ay] = this.track.delta(f.src, pos);
    const [bx, by] = this.track.delta(pos, target.pos);
    const flown = flightGroundLength(ax, ay);
    const left = flightGroundLength(bx, by);
    return flown + left > 0 ? (bombAlt * flown) / (flown + left) : 0;
  }
}

/** Great-circle interpolation between unit vectors a and b, into out. */
export function slerpInto(
  a: readonly number[],
  b: readonly number[],
  u: number,
  out: Float32Array,
  o: number,
): void {
  const d = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  const om = Math.acos(d);
  let wa = 1 - u;
  let wb = u;
  if (om > 1e-6) {
    const so = Math.sin(om);
    wa = Math.sin((1 - u) * om) / so;
    wb = Math.sin(u * om) / so;
  }
  let x = wa * a[0] + wb * b[0];
  let y = wa * a[1] + wb * b[1];
  let z = wa * a[2] + wb * b[2];
  const l = Math.hypot(x, y, z) || 1;
  x /= l;
  y /= l;
  z /= l;
  out[o] = x;
  out[o + 1] = y;
  out[o + 2] = z;
}
