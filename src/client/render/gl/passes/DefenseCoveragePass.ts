/**
 * DefenseCoveragePass — per-tile "is this tile defended by a same-owner Defense
 * Post?" flag, computed by stamping one instanced circle per post.
 *
 * Replaces the old per-fragment scan (border-compute looped over a uniform array
 * of up to 64 posts for every border tile). Here we invert the loop: each post
 * draws a filled circle of its range into a map-resolution R8 texture, writing
 * 1.0 on tiles it owns and within range. Cost is O(posts × circle area) with no
 * cap on post count, and it's a single instanced draw call regardless of how
 * many posts exist — the same pattern UnitPass/StructurePass already use.
 *
 * BorderStampPass samples the resulting `coverageTex` (one texel per border
 * tile) instead of the old uniform loop. The texture marks every same-owner
 * in-range tile, interior included — so a future PR can darken the territory
 * fill by sampling the same texture in TerritoryPass.
 *
 * The result depends on tile ownership (the same-owner test), so coverage must
 * be re-stamped whenever posts OR territory change. Territory drips every frame
 * during combat, so a full map re-stamp every frame would be wasteful at high
 * post counts. Instead we track a grid of dirty BLOCKs: a tile changing owner
 * only changes its own coverage, so we recompute just the blocks containing
 * changed tiles, scissored to each block (clear the block, redraw the posts —
 * the scissor confines the GPU work to the changed region). A post add/remove
 * or full tile upload sets `fullDirty` for one whole-map stamp; if too many
 * blocks are dirty we fall back to a full stamp too.
 *
 * Exit GL state: default framebuffer bound; viewport left at map size; scissor
 * test disabled. The caller (Renderer.renderFrame) rebinds framebuffer +
 * viewport before screen draws.
 */

import { CUBE_FACES } from "@openfront/engine-lib/game/CubeTopology";
import {
  type CubeProjection,
  faceOfDir,
  type Vec3,
} from "../../../globe/CubeGlobe";
import { DynamicInstanceBuffer } from "../DynamicBuffer";
import type { RenderSettings } from "../RenderSettings";
import coverageFragSrc from "../shaders/defense-coverage/defense-coverage.frag.glsl?raw";
import coverageVertSrc from "../shaders/defense-coverage/defense-coverage.vert.glsl?raw";
import { createProgram, createTexture2D, shaderSrc } from "../utils/GlUtils";
import { TILE_DEFINES } from "../utils/TileCodec";

/**
 * Per-instance data (12 floats): tileX, tileY, ownerID; the tile box the quad
 * covers (minX, minY, maxX, maxY); the post's direction on the globe (xyz)
 * and the cube face the box lies on (-1 on a flat map); the post's range in
 * tiles (wider each level, Config.defensePostRange).
 */
export const FLOATS_PER_INSTANCE = 12;

/** A finished defense post to stamp: where, whose, and how far it defends. */
export interface DefensePostStamp {
  x: number;
  y: number;
  ownerID: number;
  range: number;
}

/** Angles sampled around each ring when finding the faces a circle reaches. */
const RING_SAMPLES = 72;

/**
 * The stamp quads for a set of posts. On a flat map: one box per post,
 * range + 1 tiles each way. On a globe the circle is round on the sphere, so
 * it can spill over a face edge (or a corner) onto neighbouring faces, which
 * sit elsewhere in the atlas: one box per face it reaches, found by sampling
 * points inside the circle and taking each face's bounding box of them.
 */
export function defenseCoverageInstances(
  posts: readonly DefensePostStamp[],
  proj: CubeProjection | null,
): { data: Float32Array; count: number } {
  const out: number[] = [];
  for (const p of posts) {
    const range = p.range;
    if (proj === null) {
      const pad = range + 1;
      out.push(p.x, p.y, p.ownerID);
      out.push(p.x - pad, p.y - pad, p.x + pad, p.y + pad);
      out.push(0, 0, 0, -1, range);
      continue;
    }
    const c = proj.tileToVec(p.x + 0.5, p.y + 0.5);
    if (c === null) continue;
    // Orthonormal tangent frame at the post.
    const ref: Vec3 = Math.abs(c[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const e1 = normalize(cross(c, ref));
    const e2 = cross(c, e1);
    const boxes = new Map<number, [number, number, number, number]>();
    const add = (q: Vec3) => {
      const face = faceOfDir(q);
      const t = proj.vecToTile(q, face);
      const b = boxes.get(face);
      if (b === undefined) boxes.set(face, [t.x, t.y, t.x, t.y]);
      else {
        b[0] = Math.min(b[0], t.x);
        b[1] = Math.min(b[1], t.y);
        b[2] = Math.max(b[2], t.x);
        b[3] = Math.max(b[3], t.y);
      }
    };
    add(c);
    for (const frac of [0.35, 0.7, 1]) {
      const ang = ((range + 1.5) * frac) / proj.tilesPerRadian;
      const cs = Math.cos(ang);
      const sn = Math.sin(ang);
      for (let k = 0; k < RING_SAMPLES; k++) {
        const a = (k / RING_SAMPLES) * 2 * Math.PI;
        const ca = Math.cos(a) * sn;
        const sa = Math.sin(a) * sn;
        add([
          cs * c[0] + ca * e1[0] + sa * e2[0],
          cs * c[1] + ca * e1[1] + sa * e2[1],
          cs * c[2] + ca * e1[2] + sa * e2[2],
        ]);
      }
    }
    const n = proj.n;
    for (const [face, b] of boxes) {
      const f = CUBE_FACES[face];
      const x0 = f.cx * n;
      const y0 = f.cy * n;
      out.push(p.x, p.y, p.ownerID);
      out.push(
        Math.max(x0, Math.floor(b[0]) - 2),
        Math.max(y0, Math.floor(b[1]) - 2),
        Math.min(x0 + n, Math.ceil(b[2]) + 2),
        Math.min(y0 + n, Math.ceil(b[3]) + 2),
      );
      out.push(c[0], c[1], c[2], face, range);
    }
  }
  return {
    data: new Float32Array(out),
    count: out.length / FLOATS_PER_INSTANCE,
  };
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalize(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
}

/**
 * Tile block size for incremental scissored re-stamping. ~2× the post diameter
 * (range ≈ 30, so circles ≈ 60 wide): small enough to confine work to the
 * changed region, large enough to keep the per-block draw-call count low.
 */
const BLOCK = 128;

export class DefenseCoveragePass {
  private gl: WebGL2RenderingContext;
  private settings: RenderSettings;
  private mapW: number;
  private mapH: number;
  private tileTex: WebGLTexture;

  private program: WebGLProgram;
  private uMapSize: WebGLUniformLocation;
  private proj: CubeProjection | null = null;
  private posts: readonly DefensePostStamp[] = [];

  private coverageTex: WebGLTexture;
  private fbo: WebGLFramebuffer;

  private quadBuf: WebGLBuffer;
  private vao: WebGLVertexArrayObject;
  private instanceBuf: DynamicInstanceBuffer;
  private count = 0;

  // --- Dirty tracking (block grid) ---
  private blocksX: number;
  private blocksY: number;
  /** Re-stamp the whole map next draw. Starts true so the first frame computes. */
  private fullDirty = true;
  /** Per-block dirty flag (0/1), indexed by blockY * blocksX + blockX. */
  private dirtyBlock: Uint8Array;
  /** Indices of currently-dirty blocks (to iterate + reset without scanning). */
  private dirtyList: number[] = [];
  /** Above this many dirty blocks, a single full stamp is cheaper. */
  private fullFallback: number;

  constructor(
    gl: WebGL2RenderingContext,
    mapW: number,
    mapH: number,
    tileTex: WebGLTexture,
    settings: RenderSettings,
  ) {
    this.gl = gl;
    this.settings = settings;
    this.mapW = mapW;
    this.mapH = mapH;
    this.tileTex = tileTex;

    this.blocksX = Math.ceil(mapW / BLOCK);
    this.blocksY = Math.ceil(mapH / BLOCK);
    this.dirtyBlock = new Uint8Array(this.blocksX * this.blocksY);
    // Past ~half the blocks, one full stamp beats many scissored block draws.
    this.fullFallback = Math.floor((this.blocksX * this.blocksY) / 2);

    this.program = createProgram(
      gl,
      coverageVertSrc,
      shaderSrc(coverageFragSrc, { OWNER_MASK: TILE_DEFINES.OWNER_MASK }),
      "DefenseCoveragePass",
    );
    this.uMapSize = gl.getUniformLocation(this.program, "uMapSize")!;

    gl.useProgram(this.program);
    gl.uniform1i(gl.getUniformLocation(this.program, "uTileTex"), 0);

    // --- R8 coverage texture at tile resolution + its FBO ---
    this.coverageTex = createTexture2D(gl, {
      width: mapW,
      height: mapH,
      internalFormat: gl.R8,
      format: gl.RED,
      type: gl.UNSIGNED_BYTE,
      data: null,
      filter: gl.NEAREST,
    });
    this.fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      this.coverageTex,
      0,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    // --- Shared unit quad [0,1]² ---
    this.quadBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1]),
      gl.STATIC_DRAW,
    );

    // --- Per-post instance buffer + VAO ---
    const instGlBuf = gl.createBuffer()!;
    this.instanceBuf = new DynamicInstanceBuffer(
      gl,
      instGlBuf,
      256,
      FLOATS_PER_INSTANCE,
    );
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, instGlBuf);
    gl.enableVertexAttribArray(1);
    const stride = FLOATS_PER_INSTANCE * 4;
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, 3 * 4);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, stride, 7 * 4);
    gl.vertexAttribDivisor(3, 1);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 1, gl.FLOAT, false, stride, 11 * 4);
    gl.vertexAttribDivisor(4, 1);
    gl.bindVertexArray(null);
  }

  /**
   * Measure ranges on the sphere of a globe map (null: flat). Sets the face
   * uniforms once; they never change for a map.
   */
  setGlobe(proj: CubeProjection | null): void {
    this.proj = proj;
    if (proj !== null) {
      const gl = this.gl;
      const prog = this.program;
      const u = (name: string) => gl.getUniformLocation(prog, name);
      gl.useProgram(prog);
      gl.uniform1f(u("uFaceSize"), proj.n);
      gl.uniform1f(u("uTilesPerRadian"), proj.tilesPerRadian);
      gl.uniform2fv(
        u("uFaceCell"),
        CUBE_FACES.flatMap((f) => [f.cx, f.cy]),
      );
      gl.uniform3fv(
        u("uFaceC"),
        CUBE_FACES.flatMap((f) => [...f.c]),
      );
      gl.uniform3fv(
        u("uFaceR"),
        CUBE_FACES.flatMap((f) => [...f.r]),
      );
      gl.uniform3fv(
        u("uFaceD"),
        CUBE_FACES.flatMap((f) => [...f.d]),
      );
    }
    this.updateDefensePosts(this.posts);
  }

  /** Replace the set of defense posts. No cap. */
  updateDefensePosts(posts: readonly DefensePostStamp[]): void {
    this.posts = posts;
    const { data, count } = defenseCoverageInstances(posts, this.proj);
    this.count = count;
    this.instanceBuf.ensureCapacity(count);
    this.instanceBuf.float32.set(data);
    if (count > 0) {
      const gl = this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuf.buffer);
      gl.bufferSubData(
        gl.ARRAY_BUFFER,
        0,
        this.instanceBuf.float32,
        0,
        count * FLOATS_PER_INSTANCE,
      );
    }
    // A post appearing/disappearing affects its whole circle (possibly several
    // blocks); post-set changes are rare, so just re-stamp the whole map.
    this.fullDirty = true;
  }

  /**
   * Mark the block containing tile (x, y) stale. Call when a tile changed owner
   * — the same-owner test means only that tile's own coverage can flip, so just
   * its block needs recomputing. Coalesced: the block is re-stamped once in the
   * next draw() regardless of how many of its tiles changed.
   */
  markTileDirty(x: number, y: number): void {
    const bx = (x / BLOCK) | 0;
    const by = (y / BLOCK) | 0;
    const b = by * this.blocksX + bx;
    if (this.dirtyBlock[b] === 0) {
      this.dirtyBlock[b] = 1;
      this.dirtyList.push(b);
    }
  }

  /** Force a whole-map re-stamp next draw (full tile upload / seek). */
  markDirty(): void {
    this.fullDirty = true;
  }

  /** The R8 coverage texture (1.0 = tile is defended by a same-owner post). */
  getCoverageTex(): WebGLTexture {
    return this.coverageTex;
  }

  /**
   * Re-stamp coverage if anything changed. Either a whole-map stamp (fullDirty,
   * or too many blocks dirty) or a scissored clear+stamp per dirty block.
   *
   * Exit GL state: default framebuffer bound; scissor test disabled; viewport
   * left at map size (caller resets before screen draws).
   */
  draw(): void {
    if (!this.fullDirty && this.dirtyList.length === 0) return;

    // When there are no defense posts on the map, coverage is always all-zero.
    // Avoid scissored block clears, texture binds, and FBO overhead every tick.
    if (this.count === 0) {
      if (this.fullDirty) {
        const gl = this.gl;
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        gl.viewport(0, 0, this.mapW, this.mapH);
        gl.disable(gl.SCISSOR_TEST);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        this.fullDirty = false;
      }
      for (const b of this.dirtyList) this.dirtyBlock[b] = 0;
      this.dirtyList.length = 0;
      return;
    }

    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.mapW, this.mapH);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);

    // Shared stamp state (uniforms/textures/VAO don't change between blocks).
    gl.useProgram(this.program);
    gl.uniform2f(this.uMapSize, this.mapW, this.mapH);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tileTex);
    gl.bindVertexArray(this.vao);

    if (this.fullDirty || this.dirtyList.length > this.fullFallback) {
      // Whole-map stamp.
      gl.disable(gl.SCISSOR_TEST);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (this.count > 0)
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.count);
    } else {
      // Per-block scissored stamp — confines clear + draw to changed regions.
      gl.enable(gl.SCISSOR_TEST);
      for (const b of this.dirtyList) {
        const bx = (b % this.blocksX) * BLOCK;
        const by = ((b / this.blocksX) | 0) * BLOCK;
        // Tile coords map 1:1 to FBO pixels (no Y flip), so pass the block rect
        // straight to scissor, clamping the right/bottom edge blocks to bounds.
        const bw = Math.min(BLOCK, this.mapW - bx);
        const bh = Math.min(BLOCK, this.mapH - by);
        gl.scissor(bx, by, bw, bh);
        gl.clear(gl.COLOR_BUFFER_BIT);
        if (this.count > 0) {
          gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.count);
        }
      }
      gl.disable(gl.SCISSOR_TEST);
    }

    // Reset dirty state.
    for (const b of this.dirtyList) this.dirtyBlock[b] = 0;
    this.dirtyList.length = 0;
    this.fullDirty = false;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteProgram(this.program);
    gl.deleteTexture(this.coverageTex);
    gl.deleteFramebuffer(this.fbo);
    gl.deleteBuffer(this.quadBuf);
    gl.deleteVertexArray(this.vao);
    this.instanceBuf.dispose();
  }
}
