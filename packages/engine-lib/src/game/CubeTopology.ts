/**
 * The tile grid of a globe map: a cube whose six faces are N x N tiles,
 * projected onto the sphere. The faces are stored as a cross-shaped net in a
 * 4N x 3N atlas:
 *
 *        .   T   .   .
 *        F0  F1  F2  F3
 *        .   B   .   .
 *
 * T and B are the polar faces, F0..F3 run eastward around the equator, and
 * the six "." cells are void (impassable tiles nobody can reach). Tiles that
 * sit side by side in the atlas are always side by side on the cube too, so
 * the plain grid arithmetic of a flat map stays right everywhere except at a
 * face edge whose neighbour is not next to it in the atlas. There the step
 * folds over the cube edge onto the right face: every real tile has exactly
 * four distinct neighbours, and the globe has no edge.
 *
 * Everything is exact integer arithmetic on the cube surface, so the result
 * is bit-identical on every client. Positions are kept doubled: tile i of a
 * face has its centre at 2i + 1 - N along the face's axis, so the face spans
 * [-N, N] and tile centres are odd numbers. A face's frame is its centre
 * direction c, its atlas +x direction r and its atlas +y direction d, each a
 * unit axis vector; a surface point P has P.c = N.
 *
 * How a face maps onto the sphere (equiangular) is a rendering and
 * map-making choice that lives in GlobeGeometry; the topology doesn't
 * depend on it.
 */

type Axis = readonly [number, number, number];

interface Face {
  /** Atlas cell, in units of N. */
  readonly cx: number;
  readonly cy: number;
  readonly c: Axis;
  readonly r: Axis;
  readonly d: Axis;
}

const X: Axis = [1, 0, 0];
const Y: Axis = [0, 1, 0];
const Z: Axis = [0, 0, 1];
const neg = (a: Axis): Axis => [-a[0], -a[1], -a[2]];

/**
 * The six faces. Face index order is T, F0, F1, F2, F3, B. +Z is the north
 * pole; the equatorial faces face -Y, +X, +Y, -X, so stepping right in the
 * atlas goes east.
 */
export const CUBE_FACES: readonly Face[] = [
  { cx: 1, cy: 0, c: Z, r: Y, d: X },
  { cx: 0, cy: 1, c: neg(Y), r: X, d: neg(Z) },
  { cx: 1, cy: 1, c: X, r: Y, d: neg(Z) },
  { cx: 2, cy: 1, c: Y, r: neg(X), d: neg(Z) },
  { cx: 3, cy: 1, c: neg(X), r: neg(Y), d: neg(Z) },
  { cx: 1, cy: 2, c: neg(Z), r: Y, d: neg(X) },
];

/** Atlas size in faces. */
export const CUBE_ATLAS_COLS = 4;
export const CUBE_ATLAS_ROWS = 3;

function axisKey(a: Axis): number {
  // 0..5 for +X, -X, +Y, -Y, +Z, -Z
  if (a[0] !== 0) return a[0] > 0 ? 0 : 1;
  if (a[1] !== 0) return a[1] > 0 ? 2 : 3;
  return a[2] > 0 ? 4 : 5;
}

const FACE_BY_AXIS = new Int8Array(6);
CUBE_FACES.forEach((f, i) => (FACE_BY_AXIS[axisKey(f.c)] = i));

const CELL_FACE = new Int8Array(CUBE_ATLAS_COLS * CUBE_ATLAS_ROWS).fill(-1);
CUBE_FACES.forEach((f, i) => (CELL_FACE[f.cy * CUBE_ATLAS_COLS + f.cx] = i));

/** The face whose centre is the axis direction (x, y, z). */
function faceAt(x: number, y: number, z: number): number {
  if (x !== 0) return FACE_BY_AXIS[x > 0 ? 0 : 1];
  if (y !== 0) return FACE_BY_AXIS[y > 0 ? 2 : 3];
  return FACE_BY_AXIS[z > 0 ? 4 : 5];
}

/** Whether an atlas of width x height is a cube net with faces of size n. */
export function isCubeAtlas(width: number, height: number, n: number): boolean {
  return (
    n > 0 &&
    n % 2 === 0 &&
    width === CUBE_ATLAS_COLS * n &&
    height === CUBE_ATLAS_ROWS * n
  );
}

export class CubeTopology {
  readonly width: number;
  readonly height: number;

  // A point on the cube surface while a call works on it (doubled units),
  // and its face. Fields, not allocations: these run in hot loops.
  private px = 0;
  private py = 0;
  private pz = 0;
  private pf = 0;

  /** delta()'s result, overwritten by the next call. */
  private readonly deltaOut: [number, number] = [0, 0];

  constructor(readonly n: number) {
    if (n <= 0 || n % 2 !== 0) {
      throw new Error(
        `cube face size must be a positive even number, not ${n}`,
      );
    }
    this.width = CUBE_ATLAS_COLS * n;
    this.height = CUBE_ATLAS_ROWS * n;
  }

  /** The face of an atlas position, or -1 for void. */
  faceOfXY(x: number, y: number): number {
    const n = this.n;
    return CELL_FACE[((y / n) | 0) * CUBE_ATLAS_COLS + ((x / n) | 0)];
  }

  faceOf(ref: number): number {
    const w = this.width;
    return this.faceOfXY(ref % w, (ref / w) | 0);
  }

  isVoid(ref: number): boolean {
    return this.faceOf(ref) < 0;
  }

  /**
   * Whether a step from the tile can leave its face: the tile is in a face's
   * outer ring, or void. Every other tile's neighbours are the flat ones.
   */
  isSpecial(x: number, y: number): boolean {
    const n = this.n;
    const i = x % n;
    const j = y % n;
    return (
      i === 0 ||
      j === 0 ||
      i === n - 1 ||
      j === n - 1 ||
      this.faceOfXY(x, y) < 0
    );
  }

  /**
   * The tile's cardinal neighbours in N, S, W, E order, into out; returns
   * how many. A real tile always has four real ones; a void tile has the
   * void tiles beside it in the atlas.
   */
  neighbors4(ref: number, out: number[] | Int32Array): number {
    const w = this.width;
    const x = ref % w;
    const y = (ref / w) | 0;
    if (this.faceOfXY(x, y) < 0) {
      let k = 0;
      if (y > 0 && this.faceOfXY(x, y - 1) < 0) out[k++] = ref - w;
      if (y < this.height - 1 && this.faceOfXY(x, y + 1) < 0)
        out[k++] = ref + w;
      if (x > 0 && this.faceOfXY(x - 1, y) < 0) out[k++] = ref - 1;
      if (x < w - 1 && this.faceOfXY(x + 1, y) < 0) out[k++] = ref + 1;
      return k;
    }
    if (!this.isSpecial(x, y)) {
      out[0] = ref - w;
      out[1] = ref + w;
      out[2] = ref - 1;
      out[3] = ref + 1;
      return 4;
    }
    out[0] = this.offset(ref, 0, -1);
    out[1] = this.offset(ref, 0, 1);
    out[2] = this.offset(ref, -1, 0);
    out[3] = this.offset(ref, 1, 0);
    return 4;
  }

  /** Loads the tile's centre into the scratch point. False for void. */
  private load(ref: number, dx: number, dy: number): boolean {
    const w = this.width;
    const n = this.n;
    const x = ref % w;
    const y = (ref / w) | 0;
    const f = this.faceOfXY(x, y);
    if (f < 0) return false;
    const F = CUBE_FACES[f];
    const a = 2 * (x - F.cx * n + dx) + 1 - n;
    const b = 2 * (y - F.cy * n + dy) + 1 - n;
    this.px = n * F.c[0] + a * F.r[0] + b * F.d[0];
    this.py = n * F.c[1] + a * F.r[1] + b * F.d[1];
    this.pz = n * F.c[2] + a * F.r[2] + b * F.d[2];
    this.pf = f;
    return true;
  }

  /**
   * Folds the scratch point over cube edges until it lies on a face, and
   * returns its tile. A point beyond an edge by k folds onto the next face k
   * in from that edge, so long offsets keep walking round the cube.
   */
  private settle(): number {
    const n = this.n;
    for (let guard = 0; guard < 64; guard++) {
      const F = CUBE_FACES[this.pf];
      const a = this.px * F.r[0] + this.py * F.r[1] + this.pz * F.r[2];
      const b = this.px * F.d[0] + this.py * F.d[1] + this.pz * F.d[2];
      const absA = a < 0 ? -a : a;
      const absB = b < 0 ? -b : b;
      if (absA < n && absB < n) {
        const i = (a + n - 1) >> 1;
        const j = (b + n - 1) >> 1;
        return (F.cy * n + j) * this.width + F.cx * n + i;
      }
      // Fold over the edge the point is furthest past (the r edge on a
      // tie), onto the face that edge leads to: P += (N - over)(e + c).
      let ex: number, ey: number, ez: number, over: number;
      if (absA >= absB) {
        const s = a > 0 ? 1 : -1;
        ex = s * F.r[0];
        ey = s * F.r[1];
        ez = s * F.r[2];
        over = absA;
      } else {
        const s = b > 0 ? 1 : -1;
        ex = s * F.d[0];
        ey = s * F.d[1];
        ez = s * F.d[2];
        over = absB;
      }
      const k = n - over;
      this.px += k * (ex + F.c[0]);
      this.py += k * (ey + F.c[1]);
      this.pz += k * (ez + F.c[2]);
      this.pf = faceAt(ex, ey, ez);
    }
    return -1;
  }

  /**
   * The tile (dx, dy) tiles from ref, measured in ref's face frame and
   * folded over cube edges. -1 when ref is void.
   */
  offset(ref: number, dx: number, dy: number): number {
    if (!this.load(ref, dx, dy)) return -1;
    return this.settle();
  }

  /**
   * Where `to` lies relative to `from`, in tiles along from's face frame,
   * with to's face unfolded flat next to from's: the shortest of the
   * unfoldings straight over the shared edge (adjacent faces) or through a
   * side face (adjacent faces near a cube corner, and opposite faces). The
   * returned pair is reused by the next call.
   */
  delta(from: number, to: number): readonly [number, number] {
    const out = this.deltaOut;
    out[0] = 0;
    out[1] = 0;
    if (!this.load(to, 0, 0)) return out;
    const tx = this.px;
    const ty = this.py;
    const tz = this.pz;
    const tf = this.pf;
    if (!this.load(from, 0, 0)) return out;
    const A = CUBE_FACES[this.pf];
    const B = CUBE_FACES[tf];
    this.fx = this.px;
    this.fy = this.py;
    this.fz = this.pz;
    this.best = Infinity;
    const cdot = A.c[0] * B.c[0] + A.c[1] * B.c[1] + A.c[2] * B.c[2];
    if (cdot > 0) {
      this.consider(A, tx, ty, tz);
    } else {
      if (cdot === 0) this.unfoldInto(A, B.c, tx, ty, tz);
      // Through each side face of A that also borders B.
      for (let side = 0; side < 4; side++) {
        const axis = side < 2 ? A.r : A.d;
        const s = side % 2 === 0 ? 1 : -1;
        const e0 = s * axis[0];
        const e1 = s * axis[1];
        const e2 = s * axis[2];
        if (e0 * B.c[0] + e1 * B.c[1] + e2 * B.c[2] !== 0) continue;
        // B into the side face e: U = Q + (N - Q.e)(c_B + e).
        const k = this.n - (tx * e0 + ty * e1 + tz * e2);
        this.unfoldIntoAxis(
          A,
          e0,
          e1,
          e2,
          tx + k * (B.c[0] + e0),
          ty + k * (B.c[1] + e1),
          tz + k * (B.c[2] + e2),
        );
      }
    }
    out[0] = this.bestX;
    out[1] = this.bestY;
    return out;
  }

  // delta()'s working state.
  private fx = 0;
  private fy = 0;
  private fz = 0;
  private best = 0;
  private bestX = 0;
  private bestY = 0;

  /** Unfolds a point on the face centred on axis g into A's plane. */
  private unfoldInto(A: Face, g: Axis, x: number, y: number, z: number): void {
    this.unfoldIntoAxis(A, g[0], g[1], g[2], x, y, z);
  }

  private unfoldIntoAxis(
    A: Face,
    g0: number,
    g1: number,
    g2: number,
    x: number,
    y: number,
    z: number,
  ): void {
    // U = Q + (N - Q.c_A)(g + c_A)
    const k = this.n - (x * A.c[0] + y * A.c[1] + z * A.c[2]);
    this.consider(
      A,
      x + k * (g0 + A.c[0]),
      y + k * (g1 + A.c[1]),
      z + k * (g2 + A.c[2]),
    );
  }

  /** Keeps a point in A's plane as the answer if it's the nearest yet. */
  private consider(A: Face, x: number, y: number, z: number): void {
    const vx = x - this.fx;
    const vy = y - this.fy;
    const vz = z - this.fz;
    // Even in doubled units, so the shift is exact (and never -0).
    const dx = (vx * A.r[0] + vy * A.r[1] + vz * A.r[2]) >> 1;
    const dy = (vx * A.d[0] + vy * A.d[1] + vz * A.d[2]) >> 1;
    const d2 = dx * dx + dy * dy;
    if (d2 < this.best) {
      this.best = d2;
      this.bestX = dx;
      this.bestY = dy;
    }
  }

  /**
   * The tile's position on the cube surface, as a unit-cube point in
   * [-1, 1]^3 (one coordinate is +-1). For rendering and map making, not
   * the simulation: it's floating point.
   */
  cubePoint(ref: number, out: number[] = [0, 0, 0]): number[] {
    if (!this.load(ref, 0, 0)) {
      out[0] = out[1] = out[2] = 0;
      return out;
    }
    const n = this.n;
    out[0] = this.px / n;
    out[1] = this.py / n;
    out[2] = this.pz / n;
    return out;
  }
}
