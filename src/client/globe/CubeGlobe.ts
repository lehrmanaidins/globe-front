import {
  CUBE_ATLAS_COLS,
  CUBE_ATLAS_ROWS,
  CUBE_FACES,
} from "@openfront/engine-lib/game/CubeTopology";

/**
 * How a globe map's cube atlas (see CubeTopology) sits on the sphere.
 *
 * Each face is projected equiangularly: atlas position x across a face of
 * size n (local u = 2x/n - 1 in [-1, 1]) points along
 * c + tan(u pi/4) r + tan(v pi/4) d, for the face's centre axis c, atlas-right
 * axis r and atlas-down axis d. Equal steps in u are equal angles at the
 * face's centre line, so tiles keep close to the same size everywhere and
 * nothing pinches at the poles. map-generator/globe/build_globe.py draws the
 * maps with the same mapping.
 *
 * +Z is the north pole and +X is longitude 0. This is rendering and picking
 * only: the simulation never needs it.
 */

export type Vec3 = [number, number, number];

const QUARTER_PI = Math.PI / 4;

/** Face index of each atlas cell, -1 for void. */
const CELL_FACE = new Int8Array(CUBE_ATLAS_COLS * CUBE_ATLAS_ROWS).fill(-1);
CUBE_FACES.forEach((f, i) => (CELL_FACE[f.cy * CUBE_ATLAS_COLS + f.cx] = i));

function dot(a: Vec3, b: readonly number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** The face whose centre axis is nearest a direction. */
export function faceOfDir(q: Vec3): number {
  let best = 0;
  let bestDot = -Infinity;
  for (let i = 0; i < CUBE_FACES.length; i++) {
    const d = dot(q, CUBE_FACES[i].c);
    if (d > bestDot) {
      bestDot = d;
      best = i;
    }
  }
  return best;
}

export class CubeProjection {
  readonly mapW: number;
  readonly mapH: number;
  /** Tiles per radian at a face's centre: fixes the globe's size in tiles. */
  readonly tilesPerRadian: number;

  constructor(readonly n: number) {
    this.mapW = CUBE_ATLAS_COLS * n;
    this.mapH = CUBE_ATLAS_ROWS * n;
    this.tilesPerRadian = (2 * n) / Math.PI;
  }

  /** The face an atlas position is on, or -1 for void and off the atlas. */
  faceAt(x: number, y: number): number {
    const cx = Math.floor(x / this.n);
    const cy = Math.floor(y / this.n);
    if (cx < 0 || cy < 0 || cx >= CUBE_ATLAS_COLS || cy >= CUBE_ATLAS_ROWS) {
      return -1;
    }
    return CELL_FACE[cy * CUBE_ATLAS_COLS + cx];
  }

  /** Unit vector of an atlas position (fractional tiles), or null on void. */
  tileToVec(x: number, y: number): Vec3 | null {
    const face = this.faceAt(x, y);
    if (face < 0) return null;
    const f = CUBE_FACES[face];
    const a = Math.tan(((2 * (x - f.cx * this.n)) / this.n - 1) * QUARTER_PI);
    const b = Math.tan(((2 * (y - f.cy * this.n)) / this.n - 1) * QUARTER_PI);
    const v: Vec3 = [0, 0, 0];
    for (let i = 0; i < 3; i++) v[i] = f.c[i] + a * f.r[i] + b * f.d[i];
    const len = Math.hypot(v[0], v[1], v[2]);
    v[0] /= len;
    v[1] /= len;
    v[2] /= len;
    return v;
  }

  /**
   * Atlas position of a direction (fractional tiles), on `face` if given:
   * a direction just off that face then comes out just past its edge.
   */
  vecToTile(q: Vec3, face = faceOfDir(q)): { x: number; y: number } {
    const f = CUBE_FACES[face];
    const k = dot(q, f.c);
    const u = (Math.atan(dot(q, f.r) / k) / QUARTER_PI + 1) / 2;
    const v = (Math.atan(dot(q, f.d) / k) / QUARTER_PI + 1) / 2;
    return { x: (f.cx + u) * this.n, y: (f.cy + v) * this.n };
  }
}

const DEG = Math.PI / 180;

/** Unit vector for a latitude/longitude (degrees). z is the north pole. */
export function latLonToVec(lat: number, lon: number): Vec3 {
  const p = lat * DEG;
  const l = lon * DEG;
  return [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)];
}

export function vecToLatLon(q: Vec3): { lat: number; lon: number } {
  return {
    lat: Math.asin(Math.max(-1, Math.min(1, q[2]))) / DEG,
    lon: Math.atan2(q[1], q[0]) / DEG,
  };
}

/** Rotates p about the axis taking `from` to `to` by the angle between them. */
export function rotateTowards(p: Vec3, from: Vec3, to: Vec3): Vec3 {
  const ax: Vec3 = [
    from[1] * to[2] - from[2] * to[1],
    from[2] * to[0] - from[0] * to[2],
    from[0] * to[1] - from[1] * to[0],
  ];
  const s = Math.hypot(ax[0], ax[1], ax[2]);
  const c = dot(from, to);
  if (s < 1e-12) return [p[0], p[1], p[2]];
  ax[0] /= s;
  ax[1] /= s;
  ax[2] /= s;
  // Rodrigues: p cos + (k x p) sin + k (k.p)(1 - cos)
  const kp = dot(ax, p);
  const cross: Vec3 = [
    ax[1] * p[2] - ax[2] * p[1],
    ax[2] * p[0] - ax[0] * p[2],
    ax[0] * p[1] - ax[1] * p[0],
  ];
  const out: Vec3 = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    out[i] = p[i] * c + cross[i] * s + ax[i] * kp * (1 - c);
  }
  const len = Math.hypot(out[0], out[1], out[2]);
  return [out[0] / len, out[1] / len, out[2] / len];
}

/** Vertical field of view of the globe camera. */
export const GLOBE_FOV = 30 * DEG;
/** Highest latitude the view centre may reach (the camera keeps north up). */
export const GLOBE_MAX_CENTER_LAT = 80;
/** Fraction of the shorter screen side the globe fills when zoomed out fully. */
const GLOBE_MIN_FILL = 0.42;

/** The part of one face that is on screen, in atlas tiles. */
export interface FaceBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * Perspective camera looking at the globe, defined from the same state the
 * flat camera uses — a centre tile and a zoom in pixels per tile — so pan,
 * zoom and "go to" keep working unchanged.
 *
 * The globe is a unit sphere. The camera sits above the centre point, north
 * up, at the distance where one tile at a face's centre spans `zoom` pixels.
 * Pixel units are whatever `width`/`height`/`zoom` are given in (CSS or
 * device pixels — the maths is scale-free).
 */
export class GlobeCamera {
  centerX = 0;
  centerY = 0;
  zoom = 1;
  width = 1;
  height = 1;

  // Derived each update().
  readonly center: Vec3 = [1, 0, 0];
  readonly eye: Vec3 = [0, 0, 0];
  readonly forward: Vec3 = [0, 0, 0];
  readonly east: Vec3 = [0, 0, 0];
  readonly north: Vec3 = [0, 0, 0];
  focal = 1;
  distance = 2;

  constructor(readonly proj: CubeProjection) {}

  set(
    centerX: number,
    centerY: number,
    zoom: number,
    width: number,
    height: number,
  ): this {
    this.centerX = centerX;
    this.centerY = centerY;
    this.zoom = zoom;
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    // A centre on void (mid-way through a "go to" across the atlas) keeps
    // the last real one.
    const v = this.proj.tileToVec(centerX, centerY);
    if (v !== null) {
      const { lat, lon } = vecToLatLon(v);
      const p =
        Math.max(-GLOBE_MAX_CENTER_LAT, Math.min(GLOBE_MAX_CENTER_LAT, lat)) *
        DEG;
      const l = lon * DEG;
      this.center[0] = Math.cos(p) * Math.cos(l);
      this.center[1] = Math.cos(p) * Math.sin(l);
      this.center[2] = Math.sin(p);
    }
    const c = this.center;
    const { lat, lon } = vecToLatLon(c);
    const p = lat * DEG;
    const l = lon * DEG;
    this.east[0] = -Math.sin(l);
    this.east[1] = Math.cos(l);
    this.east[2] = 0;
    this.north[0] = -Math.sin(p) * Math.cos(l);
    this.north[1] = -Math.sin(p) * Math.sin(l);
    this.north[2] = Math.cos(p);
    this.focal = this.height / 2 / Math.tan(GLOBE_FOV / 2);
    const pxPerRadian = Math.max(1e-9, zoom * this.proj.tilesPerRadian);
    this.distance = 1 + this.focal / pxPerRadian;
    for (let i = 0; i < 3; i++) {
      this.forward[i] = -c[i];
      this.eye[i] = c[i] * this.distance;
    }
    return this;
  }

  /** Smallest zoom (pixels per tile) at which the globe still fills the view. */
  static minZoom(proj: CubeProjection, width: number, height: number): number {
    const focal = height / 2 / Math.tan(GLOBE_FOV / 2);
    const r = GLOBE_MIN_FILL * Math.min(width, height);
    const d = Math.sqrt(1 + (focal / r) * (focal / r));
    return focal / (d - 1) / proj.tilesPerRadian;
  }

  /** Point on the unit sphere under a screen pixel, or null off the globe. */
  rayHit(sx: number, sy: number): Vec3 | null {
    const u = (sx - this.width / 2) / this.focal;
    const v = -(sy - this.height / 2) / this.focal;
    const d: Vec3 = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      d[i] = this.forward[i] + u * this.east[i] + v * this.north[i];
    }
    const len = Math.hypot(d[0], d[1], d[2]);
    d[0] /= len;
    d[1] /= len;
    d[2] /= len;
    const b = dot(this.eye, d);
    const c = dot(this.eye, this.eye) - 1;
    const disc = b * b - c;
    if (disc < 0) return null;
    const t = -b - Math.sqrt(disc);
    if (t < 0) return null;
    return [
      this.eye[0] + t * d[0],
      this.eye[1] + t * d[1],
      this.eye[2] + t * d[2],
    ];
  }

  /** Tile under a screen pixel (fractional), or null off the globe. */
  screenToTile(sx: number, sy: number): { x: number; y: number } | null {
    const q = this.rayHit(sx, sy);
    return q === null ? null : this.proj.vecToTile(q);
  }

  /** Screen position of a tile, or null when it is on the far side or void. */
  tileToScreen(x: number, y: number): { x: number; y: number } | null {
    const q = this.proj.tileToVec(x, y);
    return q === null ? null : this.vecToScreen(q);
  }

  /**
   * Screen position of the point `altRadii` globe radii above tile (x, y)
   * (a satellite or rod in orbit), or null when the globe is in front of it.
   */
  airToScreen(
    x: number,
    y: number,
    altRadii: number,
  ): { x: number; y: number } | null {
    const q = this.proj.tileToVec(x, y);
    if (q === null) return null;
    const k = 1 + altRadii;
    const v: Vec3 = [
      q[0] * k - this.eye[0],
      q[1] * k - this.eye[1],
      q[2] * k - this.eye[2],
    ];
    // Hidden if the line from the eye meets the globe before the point.
    const a = dot(v, v);
    const b = dot(this.eye, v);
    const c = dot(this.eye, this.eye) - 1;
    const disc = b * b - a * c;
    if (disc > 0) {
      const t = (-b - Math.sqrt(disc)) / a;
      if (t > 0 && t < 1) return null;
    }
    return this.project(v);
  }

  vecToScreen(q: Vec3): { x: number; y: number } | null {
    const v: Vec3 = [
      q[0] - this.eye[0],
      q[1] - this.eye[1],
      q[2] - this.eye[2],
    ];
    // Back-facing: the surface normal points away from the camera.
    if (dot(q, v) > 0) return null;
    return this.project(v);
  }

  private project(v: Vec3): { x: number; y: number } | null {
    const depth = dot(v, this.forward);
    if (depth <= 1e-9) return null;
    return {
      x: this.width / 2 + (this.focal * dot(v, this.east)) / depth,
      y: this.height / 2 - (this.focal * dot(v, this.north)) / depth,
    };
  }

  private onScreen(p: { x: number; y: number } | null): boolean {
    return (
      p !== null &&
      p.x >= 0 &&
      p.y >= 0 &&
      p.x <= this.width &&
      p.y <= this.height
    );
  }

  /**
   * For each face, the bounding box in atlas tiles of the part that is on
   * screen, or null where none of it is. Sampled — generous rather than
   * exact.
   */
  visibleFaceBounds(): (FaceBounds | null)[] {
    const n = this.proj.n;
    const out: (FaceBounds | null)[] = CUBE_FACES.map(() => null);
    const add = (face: number, q: Vec3) => {
      const t = this.proj.vecToTile(q, face);
      const b = (out[face] ??= {
        minX: Infinity,
        minY: Infinity,
        maxX: -Infinity,
        maxY: -Infinity,
      });
      if (t.x < b.minX) b.minX = t.x;
      if (t.x > b.maxX) b.maxX = t.x;
      if (t.y < b.minY) b.minY = t.y;
      if (t.y > b.maxY) b.maxY = t.y;
    };

    const N = 32;
    for (let j = 0; j <= N; j++) {
      for (let i = 0; i <= N; i++) {
        const q = this.rayHit((i / N) * this.width, (j / N) * this.height);
        if (q !== null) add(faceOfDir(q), q);
      }
    }
    // The globe's rim, where it is on screen (screen samples miss it).
    const c: Vec3 = [-this.forward[0], -this.forward[1], -this.forward[2]];
    const k = 1 / this.distance;
    const s = Math.sqrt(Math.max(0, 1 - k * k));
    for (let a = 0; a < 96; a++) {
      const th = (a / 96) * Math.PI * 2;
      const q: Vec3 = [0, 0, 0];
      for (let i = 0; i < 3; i++) {
        q[i] =
          k * c[i] +
          s * (Math.cos(th) * this.east[i] + Math.sin(th) * this.north[i]);
      }
      const v: Vec3 = [
        q[0] - this.eye[0],
        q[1] - this.eye[1],
        q[2] - this.eye[2],
      ];
      if (this.onScreen(this.project(v))) add(faceOfDir(q), q);
    }
    // Face edges and corners: a sliver of a face between screen samples.
    const E = 16;
    for (let f = 0; f < CUBE_FACES.length; f++) {
      const { cx, cy } = CUBE_FACES[f];
      for (let e = 0; e <= E; e++) {
        const t = e / E;
        for (const [u, v] of [
          [t, 0],
          [t, 1],
          [0, t],
          [1, t],
        ]) {
          const x = (cx + Math.min(u, 1 - 1e-9)) * n;
          const y = (cy + Math.min(v, 1 - 1e-9)) * n;
          const q = this.proj.tileToVec(x, y);
          if (q !== null && this.onScreen(this.vecToScreen(q))) add(f, q);
        }
      }
    }

    for (let f = 0; f < out.length; f++) {
      const b = out[f];
      if (b === null) continue;
      const { cx, cy } = CUBE_FACES[f];
      const mx = (b.maxX - b.minX) * 0.03 + 2;
      const my = (b.maxY - b.minY) * 0.03 + 2;
      b.minX = Math.max(cx * n, b.minX - mx);
      b.minY = Math.max(cy * n, b.minY - my);
      b.maxX = Math.min((cx + 1) * n, b.maxX + mx);
      b.maxY = Math.min((cy + 1) * n, b.maxY + my);
      if (b.minX >= b.maxX || b.minY >= b.maxY) out[f] = null;
    }
    return out;
  }

  /** Bounding box in atlas tiles of everything on screen, or null. */
  visibleTileBounds(): FaceBounds | null {
    let r: FaceBounds | null = null;
    for (const b of this.visibleFaceBounds()) {
      if (b === null) continue;
      if (r === null) {
        r = { ...b };
        continue;
      }
      r.minX = Math.min(r.minX, b.minX);
      r.minY = Math.min(r.minY, b.minY);
      r.maxX = Math.max(r.maxX, b.maxX);
      r.maxY = Math.max(r.maxY, b.maxY);
    }
    return r;
  }
}
