/**
 * Satellites and rods from god over a globe map: how high each one is and
 * where to draw it between ticks, and the plane of its orbit.
 *
 * The simulation moves them along a ring of ground tiles (engine-lib Orbit).
 * Drawn, they climb from their launch complex to orbit altitude while the
 * engine has them under construction (moving off along the orbit as they
 * go: an arc), circle at that altitude, and a rod the engine marks
 * descending comes down along its deorbit curve onto its target.
 *
 * The engine sends each craft's orbit as its launch tile and heading tile
 * (UnitState.orbitFrom / orbitToward), and the ring is rebuilt from them
 * with the engine's own greatCircleTiles: tile for tile what the simulation
 * flies, from the moment of launch. (Without them, e.g. an old replay, any
 * two positions far enough apart fix the circle.) previewTrajectory gives a
 * satellite ghost's flight path for the build preview, strikeTrajectory a
 * rod's, dropped from a satellite.
 */

import { UnitType } from "@openfront/engine-api/game/GameTypes";
import {
  greatCircleTiles,
  type OrbitMap,
  tileDirection,
} from "@openfront/engine-lib/game/Orbit";
import type { NukeTrajectoryData, UnitState } from "../../types";
import { type GlobeTrack, slerpInto } from "./GlobeFlights";

export type Vec3 = [number, number, number];

const ORBITAL: ReadonlySet<string> = new Set([
  UnitType.Satellite,
  UnitType.RodFromGod,
]);

/** Below this |cross| two positions are too close to fix the orbit. */
const MIN_RING_SPREAD = 0.05;
/** The ring is rebuilt when a pair this much wider apart turns up. */
const RING_REFIT = 1.25;

export interface Orbit {
  id: number;
  type: string;
  ownerID: number;
  lastPos: number;
  pos: number;
  /** Climb from the complex at the last and current tick (0..1); 1 in orbit. */
  climb0: number;
  climb1: number;
  /** A rod coming down out of orbit (the engine says so). */
  descending: boolean;
  /** Where it left its orbit, where it's headed, and how much of the way down it was at the last and current tick (0..1). */
  dropTile: number;
  target: number;
  fall0: number;
  fall1: number;
  /** The orbit's tiles in order, null until two far enough points were seen. */
  ring: number[] | null;
  /** The first tile seen (on the orbit: its launch tile, if seen from launch). */
  anchor: number;
  spread: number;
  /** The ring came from the engine's own orbit tiles (ring[0]: the launch tile). */
  exact: boolean;
  /** Where it is on the ring (an index), or -1 when off it or unknown. */
  index: number;
}

export interface OrbitTiming {
  /** Ticks a craft climbs from its complex (Config.orbitalLaunchTicks). */
  launchTicks: number;
  /** Orbit altitude in tiles. */
  altitude: number;
  /** Tiles a tick in orbit (Config.orbitalSpeed). */
  speed: number;
}

export class OrbitTracker {
  readonly orbits = new Map<number, Orbit>();
  private readonly seen = new Set<number>();
  private readonly a = new Float32Array(3);
  private readonly map: OrbitMap;

  constructor(
    readonly track: GlobeTrack,
    private readonly timing: OrbitTiming,
  ) {
    const n = track.proj.n;
    this.map = { cubeFaceSize: () => n };
  }

  get altitude(): number {
    return this.timing.altitude;
  }

  update(units: ReadonlyMap<number, UnitState>, gameTick: number): void {
    this.seen.clear();
    for (const u of units.values()) {
      if (!u.isActive || !ORBITAL.has(u.unitType)) continue;
      this.seen.add(u.id);
      let o = this.orbits.get(u.id);
      const isNew = o === undefined;
      if (o === undefined) {
        o = {
          id: u.id,
          type: u.unitType,
          ownerID: u.ownerID,
          lastPos: u.pos,
          pos: u.pos,
          climb0: 1,
          climb1: 1,
          descending: false,
          dropTile: u.pos,
          target: u.pos,
          fall0: 0,
          fall1: 0,
          ring: null,
          anchor: u.pos,
          spread: 0,
          exact: false,
          index: -1,
        };
        this.orbits.set(u.id, o);
      }
      o.ownerID = u.ownerID;
      o.lastPos = o.pos;
      o.pos = u.pos;
      if (!o.exact && u.orbitFrom !== null && u.orbitToward !== null) {
        const ring = greatCircleTiles(this.map, u.orbitFrom, u.orbitToward);
        if (ring.length >= 2) {
          o.ring = ring;
          o.anchor = u.orbitFrom;
          o.exact = true;
        }
      }

      const climb = u.underConstruction
        ? u.constructionStartTick === null
          ? 0
          : clamp01(
              (gameTick - u.constructionStartTick) / this.timing.launchTicks,
            )
        : 1;
      o.climb0 = isNew ? climb : o.climb1;
      o.climb1 = climb;
      if (o.climb0 > o.climb1) o.climb0 = o.climb1;

      // A deorbiting rod comes down over the run from where it left its
      // orbit to its target: how far along it is sets how far down.
      if (u.descending && u.targetTile !== null) {
        if (!o.descending) {
          o.descending = true;
          o.dropTile = o.lastPos;
          o.target = u.targetTile;
          o.fall1 = 0;
        }
        const total = this.angle(o.dropTile, o.target);
        const left = this.angle(o.pos, o.target);
        o.fall0 = o.fall1;
        o.fall1 = total > 0 ? Math.max(o.fall0, clamp01(1 - left / total)) : 1;
      } else {
        o.descending = false;
        o.fall0 = 0;
        o.fall1 = 0;
        // It climbs along its orbit too, so every tile it's on fixes it.
        if (!o.exact) this.fitRing(o);
      }
      o.index = o.descending ? -1 : this.ringIndex(o);
    }
    for (const id of this.orbits.keys()) {
      if (!this.seen.has(id)) this.orbits.delete(id);
    }
  }

  /**
   * Rebuilds the ring through the first point seen and the current one, as
   * they get further apart: the wider the pair, the less a tile's rounding
   * tilts the circle through them.
   */
  private fitRing(o: Orbit): void {
    const p = tileDirection(this.map, o.anchor);
    const q = tileDirection(this.map, o.pos);
    const m = Math.hypot(
      p[1] * q[2] - p[2] * q[1],
      p[2] * q[0] - p[0] * q[2],
      p[0] * q[1] - p[1] * q[0],
    );
    if (m < MIN_RING_SPREAD) return;
    if (o.ring !== null && m < o.spread * RING_REFIT) return;
    const ring = greatCircleTiles(this.map, o.anchor, o.pos);
    if (ring.length < 2) return;
    o.spread = m;
    o.ring = ring;
  }

  /** Where o.pos is on its ring, searching on from where it was. */
  private ringIndex(o: Orbit): number {
    const ring = o.ring;
    if (ring === null) return -1;
    const n = ring.length;
    const from = o.index < 0 ? 0 : o.index;
    for (let k = 0; k < n; k++) {
      const i = (from + k) % n;
      if (ring[i] === o.pos) return i;
    }
    return -1;
  }

  /** Ring index where a climb ends: the engine flies speed*(L+1)/2 tiles. */
  climbEndIndex(ring: readonly number[]): number {
    const L = this.timing.launchTicks;
    return Math.floor((this.timing.speed * L * (L + 1)) / 2 / L) % ring.length;
  }

  /** Orbit altitude (tiles) after `s` tiles of climb, as groundDir draws it. */
  climbAltitude(s: number): number {
    const total = (this.timing.speed * (this.timing.launchTicks + 1)) / 2;
    const c = clamp01(Math.sqrt(Math.max(0, s) / total));
    return this.timing.altitude * (1 - (1 - c) * (1 - c));
  }

  /**
   * The flight path a satellite or rod ghost would fly, as a nuke's
   * trajectory preview draws it: up its climb from the complex (ring[0]),
   * then a lap of its orbit. It can be shot down only while it climbs, so
   * the climb is the targetable part and the orbit the untargetable one;
   * tSamIntercept is where the climb first passes over a hostile SAM's
   * range (SAMLauncherExecution fires at a climbing craft whose tile is in
   * range). `samples` + 1 points: `climbSamples` of them up the climb.
   */
  previewTrajectory(
    ring: readonly number[],
    type: string,
    sams: readonly { x: number; y: number; r: number }[],
    samples: number,
    climbSamples = Math.round(samples * 0.4),
  ): NukeTrajectoryData | null {
    const n = ring.length;
    if (n < 3) return null;
    const track = this.track;
    const R = track.proj.tilesPerRadian;
    const end = this.climbEndIndex(ring);
    const lap = samples - climbSamples;
    const points = new Float32Array((samples + 1) * 3);
    const put = (j: number, s: number, alt: number) => {
      const i = Math.floor(s);
      const f = s - i;
      const a = track.dir(ring[i % n]);
      const b = track.dir(ring[(i + 1) % n]);
      const x = a[0] + (b[0] - a[0]) * f;
      const y = a[1] + (b[1] - a[1]) * f;
      const z = a[2] + (b[2] - a[2]) * f;
      const k = (1 + alt / R) / (Math.hypot(x, y, z) || 1);
      points[j * 3] = x * k;
      points[j * 3 + 1] = y * k;
      points[j * 3 + 2] = z * k;
    };

    let tSamIntercept = 1;
    const w = track.width;
    for (let j = 0; j <= climbSamples; j++) {
      const s = (end * j) / climbSamples;
      put(j, s, this.climbAltitude(s));
      if (tSamIntercept < 1) continue;
      const tile = ring[Math.floor(s) % n];
      for (const sam of sams) {
        const d = track.topo.delta(sam.y * w + sam.x, tile);
        if (d[0] * d[0] + d[1] * d[1] <= sam.r * sam.r) {
          tSamIntercept = j / samples;
          break;
        }
      }
    }
    for (let j = 1; j <= lap; j++) {
      put(climbSamples + j, end + (n * j) / lap, this.timing.altitude);
    }
    return {
      p0x: 0,
      p0y: 0,
      p1x: 0,
      p1y: 0,
      p2x: 0,
      p2y: 0,
      p3x: 0,
      p3y: 0,
      // Out of every SAM's reach from orbit on, to the end of the lap.
      tUntargetableStart: climbSamples / samples,
      tUntargetableEnd: 1,
      tSamIntercept,
      globe: { src: ring[0], dst: ring[end], type, points },
    };
  }

  /**
   * The path a rod from god dropped from a satellite would fly, as a nuke's
   * trajectory preview draws it: along the satellite's orbit from ring[at]
   * at orbit height, then off it and down onto the target over the last
   * `lead` tiles (OrbitalExecution's deorbit: a curve on the globe's
   * directions bending at the orbit halfway along that run, coming down as
   * groundDir draws it). Nothing can shoot a rod down: it is untargetable
   * the whole way.
   */
  strikeTrajectory(
    ring: readonly number[],
    strike: { at: number; ahead: number; target: number; lead: number },
    samples: number,
  ): NukeTrajectoryData | null {
    const n = ring.length;
    if (n < 3 || strike.at < 0) return null;
    const track = this.track;
    const R = track.proj.tilesPerRadian;
    const alt = this.timing.altitude;
    const run = Math.max(1, Math.min(strike.ahead, strike.lead));
    const ride = Math.max(0, strike.ahead - run);
    const rideSamples = ride > 0 ? Math.round((samples * ride) / strike.ahead) : 0;
    const fallSamples = samples - rideSamples;
    const points = new Float32Array((samples + 1) * 3);
    const put = (j: number, v: ArrayLike<number>, h: number) => {
      const k = (1 + h / R) / (Math.hypot(v[0], v[1], v[2]) || 1);
      points[j * 3] = v[0] * k;
      points[j * 3 + 1] = v[1] * k;
      points[j * 3 + 2] = v[2] * k;
    };
    const along = (s: number): number[] => {
      const i = Math.floor(s);
      const f = s - i;
      const a = track.dir(ring[(strike.at + i) % n]);
      const b = track.dir(ring[(strike.at + i + 1) % n]);
      return [
        a[0] + (b[0] - a[0]) * f,
        a[1] + (b[1] - a[1]) * f,
        a[2] + (b[2] - a[2]) * f,
      ];
    };
    for (let j = 0; j < rideSamples; j++) {
      put(j, along((ride * j) / rideSamples), alt);
    }
    const from = track.dir(ring[(strike.at + ride) % n]);
    const via = track.dir(ring[(strike.at + ride + Math.floor(run / 2)) % n]);
    const to = track.dir(strike.target);
    for (let j = 0; j <= fallSamples; j++) {
      const f = j / fallSamples;
      const wa = (1 - f) * (1 - f);
      const wb = 2 * f * (1 - f);
      const wc = f * f;
      put(
        rideSamples + j,
        [
          wa * from[0] + wb * via[0] + wc * to[0],
          wa * from[1] + wb * via[1] + wc * to[1],
          wa * from[2] + wb * via[2] + wc * to[2],
        ],
        alt * (1 - f * f),
      );
    }
    return {
      p0x: 0,
      p0y: 0,
      p1x: 0,
      p1y: 0,
      p2x: 0,
      p2y: 0,
      p3x: 0,
      p3y: 0,
      tUntargetableStart: 0,
      tUntargetableEnd: 1,
      tSamIntercept: 1,
      globe: {
        src: ring[strike.at],
        dst: strike.target,
        type: UnitType.RodFromGod,
        points,
      },
    };
  }

  /** The angle between two tiles' directions (radians). */
  private angle(a: number, b: number): number {
    const p = this.track.dir(a);
    const q = this.track.dir(b);
    const d = p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
    return Math.acos(Math.max(-1, Math.min(1, d)));
  }

  /** Whether `id` is a satellite or rod drawn by the tracker. */
  has(id: number): boolean {
    return this.orbits.has(id);
  }

  /**
   * Where to draw an orbital `alpha` of the way through the current tick:
   * the unit direction under it (into out at o) and its altitude in tiles.
   */
  groundDir(
    orbit: Orbit,
    alpha: number,
    out: Float32Array,
    off: number,
  ): number {
    slerpInto(
      this.track.dir(orbit.lastPos),
      this.track.dir(orbit.pos),
      alpha,
      out,
      off,
    );
    if (orbit.descending) {
      // Slow to leave orbit, steep at the end.
      const fall = orbit.fall0 + (orbit.fall1 - orbit.fall0) * alpha;
      return this.timing.altitude * (1 - fall * fall);
    }
    // Eases off as it nears orbit, like a launch.
    const climb = orbit.climb0 + (orbit.climb1 - orbit.climb0) * alpha;
    return this.timing.altitude * (1 - (1 - climb) * (1 - climb));
  }

  /** As groundDir, as an atlas position (fractional tiles) and altitude. */
  place(id: number, alpha: number): { x: number; y: number; alt: number } {
    const o = this.orbits.get(id)!;
    const a = this.a;
    const alt = this.groundDir(o, alpha, a, 0);
    const g = this.track.proj.vecToTile([a[0], a[1], a[2]]);
    return { x: g.x, y: g.y, alt };
  }
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
