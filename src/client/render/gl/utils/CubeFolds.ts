import { CubeTopology } from "@openfront/engine-lib/game/CubeTopology";

/**
 * Where a cardinal step off each cube face's edge lands in the atlas, for
 * shaders that look at a tile's neighbours (the border compute). Inside a
 * face, and across the atlas's native edges, the neighbour is the flat one;
 * across a folded edge it is on another part of the atlas, possibly rotated.
 * Every fold maps an edge onto an edge, linearly: the tile t along face f's
 * edge in direction d steps onto (P + t * D), with P, D in `folds[f * 4 + d]`
 * (d: 0 north, 1 south, 2 west, 3 east; t counts along x for north/south and
 * along y for west/east).
 */
export class CubeFolds {
  readonly n: number;
  /** 24 vec4: P.xy, D.xy per face and direction. */
  readonly folds = new Float32Array(24 * 4);
  /** Face per atlas cell (row-major, 4 x 3), -1 for void. */
  readonly cellFace = new Int32Array(12);
  private readonly topo: CubeTopology;

  constructor(n: number) {
    this.n = n;
    const topo = new CubeTopology(n);
    this.topo = topo;
    const w = topo.width;
    for (let cy = 0; cy < 3; cy++) {
      for (let cx = 0; cx < 4; cx++) {
        this.cellFace[cy * 4 + cx] = topo.faceOfXY(cx * n, cy * n);
      }
    }
    const steps = [
      [0, -1],
      [0, 1],
      [-1, 0],
      [1, 0],
    ];
    for (let cell = 0; cell < 12; cell++) {
      const f = this.cellFace[cell];
      if (f < 0) continue;
      const x0 = (cell % 4) * n;
      const y0 = Math.floor(cell / 4) * n;
      for (let d = 0; d < 4; d++) {
        const [dx, dy] = steps[d];
        // The edge's first two tiles.
        const edgeTile = (t: number): number => {
          const x = d < 2 ? x0 + t : dx < 0 ? x0 : x0 + n - 1;
          const y = d < 2 ? (dy < 0 ? y0 : y0 + n - 1) : y0 + t;
          return y * w + x;
        };
        const a = topo.offset(edgeTile(0), dx, dy);
        const b = topo.offset(edgeTile(1), dx, dy);
        const ax = a % w;
        const ay = (a / w) | 0;
        const o = (f * 4 + d) * 4;
        this.folds[o] = ax;
        this.folds[o + 1] = ay;
        this.folds[o + 2] = (b % w) - ax;
        this.folds[o + 3] = ((b / w) | 0) - ay;
      }
    }
  }

  /** The atlas tile one cardinal step from (x, y), or -1 from void. */
  neighbor(x: number, y: number, dx: number, dy: number): number {
    const t = this.topo;
    return t.offset(y * t.width + x, dx, dy);
  }

  /** Whether (x, y) is in a face's outer ring (its steps may fold). */
  onFaceEdge(x: number, y: number): boolean {
    return this.topo.isSpecial(x, y);
  }

  get width(): number {
    return this.topo.width;
  }
}

/** Uploads a CubeFolds (or none: a flat map) to a program using the fold uniforms. */
export function setFoldUniforms(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
  folds: CubeFolds | null,
): void {
  gl.uniform1i(gl.getUniformLocation(program, "uCubeN"), folds?.n ?? 0);
  if (folds === null) return;
  gl.uniform4fv(gl.getUniformLocation(program, "uFold"), folds.folds);
  gl.uniform1iv(gl.getUniformLocation(program, "uCellFace"), folds.cellFace);
}
