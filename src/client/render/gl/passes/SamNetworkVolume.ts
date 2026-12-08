/**
 * SamNetworkVolume: on a globe, each SAM network's reach as one volume. A
 * network is a group of shapes (SamCoverShape): SAM domes lifted off the
 * horizon and radar 60° cones. Every shape is ray-cast on its own quad; the
 * fragment shader drops whatever of its surface falls inside another shape
 * of its group, so only the outside of the union is drawn, one continuous
 * shell, however the pieces overlap.
 *
 * The shapes of all groups sit in a float texture, group by group, which
 * the shader walks for the inside test.
 */

import type { SamCoverShape } from "../../types";
import { DynamicInstanceBuffer } from "../DynamicBuffer";
import { createProgram } from "../utils/GlUtils";
import { HORIZON_SLOPE } from "../utils/NukeTrajectory";

import domeFragSrc from "../shaders/sam-radius/sam-dome.frag.glsl?raw";
import domeVertSrc from "../shaders/sam-radius/sam-dome.vert.glsl?raw";

/** Per instance: x, y, range, r, g, b, alpha, slope, aim x, aim y, group start, group count, own index. */
export const VOLUME_FLOATS = 13;
/** Texels across the shape texture (two per shape, so 512 shapes a row). */
const TEX_WIDTH = 1024;

/**
 * Orders shapes group by group and lays out the instance data and the
 * shape texture for them. Pure, for tests.
 */
export function layoutNetworkShapes(
  shapes: readonly SamCoverShape[],
  mapW: number,
  color: (ownerID: number) => readonly number[],
): { instances: Float32Array; texels: Float32Array; rows: number } {
  const order = shapes
    .map((s, i) => ({ s, i }))
    .sort((a, b) => a.s.group - b.s.group || a.i - b.i)
    .map((e) => e.s);
  const n = order.length;
  const instances = new Float32Array(n * VOLUME_FLOATS);
  const rows = Math.max(1, Math.ceil((2 * n) / TEX_WIDTH));
  const texels = new Float32Array(rows * TEX_WIDTH * 4);
  let start = 0;
  for (let i = 0; i < n; i++) {
    const s = order[i];
    if (i > 0 && order[i - 1].group !== s.group) start = i;
    let end = i;
    while (end + 1 < n && order[end + 1].group === s.group) end++;
    const x = s.pos % mapW;
    const y = (s.pos - x) / mapW;
    const ax = s.aim === null ? -1 : s.aim % mapW;
    const ay = s.aim === null ? 0 : (s.aim - (s.aim % mapW)) / mapW;
    const rgb = color(s.ownerID);
    const off = i * VOLUME_FLOATS;
    instances[off + 0] = x;
    instances[off + 1] = y;
    instances[off + 2] = s.range;
    instances[off + 3] = rgb[0];
    instances[off + 4] = rgb[1];
    instances[off + 5] = rgb[2];
    instances[off + 6] = s.alpha;
    instances[off + 7] = HORIZON_SLOPE;
    instances[off + 8] = ax;
    instances[off + 9] = ay;
    instances[off + 10] = start;
    instances[off + 11] = end - start + 1;
    instances[off + 12] = i;
    const t = i * 8;
    texels[t + 0] = x;
    texels[t + 1] = y;
    texels[t + 2] = s.range;
    texels[t + 3] = HORIZON_SLOPE;
    texels[t + 4] = ax;
    texels[t + 5] = ay;
  }
  return { instances, texels, rows };
}

export class SamNetworkVolume {
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly buf: DynamicInstanceBuffer;
  private readonly texture: WebGLTexture;
  private readonly uTime: WebGLUniformLocation | null;
  private readonly uAlpha: WebGLUniformLocation | null;
  private readonly uShapes: WebGLUniformLocation | null;
  private count = 0;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly mapW: number,
  ) {
    this.program = createProgram(
      gl,
      domeVertSrc,
      domeFragSrc,
      "SamNetworkVolume",
    );
    this.uTime = gl.getUniformLocation(this.program, "uTime");
    this.uAlpha = gl.getUniformLocation(this.program, "uAlpha");
    this.uShapes = gl.getUniformLocation(this.program, "uShapes");

    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const quad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const glBuf = gl.createBuffer()!;
    this.buf = new DynamicInstanceBuffer(gl, glBuf, 16, VOLUME_FLOATS);
    gl.bindBuffer(gl.ARRAY_BUFFER, glBuf);
    const stride = VOLUME_FLOATS * 4;
    const attrib = (loc: number, size: number, offsetFloats: number) => {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offsetFloats * 4);
      gl.vertexAttribDivisor(loc, 1);
    };
    attrib(1, 3, 0);
    attrib(2, 4, 3);
    attrib(3, 3, 7);
    attrib(4, 3, 10);
    gl.bindVertexArray(null);

    this.texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /** The networks to draw; `color` gives an owner's relation colour. */
  update(
    shapes: readonly SamCoverShape[],
    color: (ownerID: number) => readonly number[],
  ): void {
    const gl = this.gl;
    const { instances, texels, rows } = layoutNetworkShapes(
      shapes,
      this.mapW,
      color,
    );
    this.count = shapes.length;
    if (this.count === 0) return;
    this.buf.ensureCapacity(this.count);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, instances);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA32F,
      TEX_WIDTH,
      rows,
      0,
      gl.RGBA,
      gl.FLOAT,
      texels,
    );
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  draw(time: number): void {
    if (this.count === 0) return;
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.uniform1f(this.uTime, time);
    gl.uniform1f(this.uAlpha, 1.0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(this.uShapes, 0);
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.count);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteProgram(this.program);
    this.buf.dispose();
    gl.deleteVertexArray(this.vao);
    gl.deleteTexture(this.texture);
  }
}
