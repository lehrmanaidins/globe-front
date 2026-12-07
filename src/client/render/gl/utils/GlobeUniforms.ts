/**
 * GlobeUniforms — the uniform buffer behind shaders/shared/globe-place.glsl.
 *
 * Every program whose vertex shader includes globe-place reads one shared
 * uniform block, bound by createProgram. While it reads "off" the shaders
 * draw flat through their own camera matrix; a globe renderer fills it with
 * the globe camera before drawing the map's labels, icons and units, so they
 * stand on the sphere. One buffer per GL context, created on first use.
 */

import { CUBE_FACES } from "@openfront/engine-lib/game/CubeTopology";
import type { GlobeCamera } from "../../../globe/CubeGlobe";

import globePlaceSrc from "../shaders/shared/globe-place.glsl?raw";

export const GLOBE_BLOCK = "GlobeBlock";
/** Uniform buffer binding point; nothing else in the renderer uses UBOs. */
export const GLOBE_BLOCK_BINDING = 7;
const INCLUDE = '#include "globe-place"';

// vec4 count, in the block's order (std140: every member is vec4-aligned).
const VEC4S = 5 + 6 * 3 + 3;

const buffers = new WeakMap<WebGL2RenderingContext, WebGLBuffer>();

/** The vertex source with the globe-place include expanded. */
export function expandGlobeInclude(src: string): string {
  return src.includes(INCLUDE) ? src.replace(INCLUDE, globePlaceSrc) : src;
}

function bufferFor(gl: WebGL2RenderingContext): WebGLBuffer {
  let buf = buffers.get(gl);
  if (buf === undefined) {
    buf = gl.createBuffer()!;
    gl.bindBuffer(gl.UNIFORM_BUFFER, buf);
    // All zeros: off.
    gl.bufferData(
      gl.UNIFORM_BUFFER,
      new Float32Array(VEC4S * 4),
      gl.DYNAMIC_DRAW,
    );
    gl.bindBuffer(gl.UNIFORM_BUFFER, null);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, GLOBE_BLOCK_BINDING, buf);
    buffers.set(gl, buf);
  }
  return buf;
}

/** Binds a freshly linked program's globe block, if it has one. */
export function bindGlobeBlock(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
): void {
  if (typeof gl.getUniformBlockIndex !== "function") return;
  const idx = gl.getUniformBlockIndex(program, GLOBE_BLOCK);
  if (idx === gl.INVALID_INDEX || idx === undefined || idx === null) return;
  bufferFor(gl);
  gl.uniformBlockBinding(program, idx, GLOBE_BLOCK_BINDING);
}

/** The block's contents for a globe camera (null = flat). */
export function globeBlockData(globe: GlobeCamera | null): Float32Array {
  const d = new Float32Array(VEC4S * 4);
  if (globe === null) return d;
  const put = (i: number, x: number, y: number, z: number, w: number) => {
    d[i * 4] = x;
    d[i * 4 + 1] = y;
    d[i * 4 + 2] = z;
    d[i * 4 + 3] = w;
  };
  put(0, globe.eye[0], globe.eye[1], globe.eye[2], 1);
  put(1, globe.forward[0], globe.forward[1], globe.forward[2], globe.focal);
  put(2, globe.east[0], globe.east[1], globe.east[2], globe.width);
  put(3, globe.north[0], globe.north[1], globe.north[2], globe.height);
  put(4, globe.proj.n, globe.proj.tilesPerRadian, 0, 0);
  CUBE_FACES.forEach((f, i) => {
    put(5 + i, f.c[0], f.c[1], f.c[2], 0);
    put(11 + i, f.r[0], f.r[1], f.r[2], 0);
    put(17 + i, f.d[0], f.d[1], f.d[2], 0);
  });
  const cell = [-1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1];
  CUBE_FACES.forEach((f, i) => (cell[f.cy * 4 + f.cx] = i));
  for (let row = 0; row < 3; row++) {
    put(
      23 + row,
      cell[row * 4],
      cell[row * 4 + 1],
      cell[row * 4 + 2],
      cell[row * 4 + 3],
    );
  }
  return d;
}

/** Points every globe-place shader at a globe camera, or back to flat. */
export function setGlobeUniforms(
  gl: WebGL2RenderingContext,
  globe: GlobeCamera | null,
): void {
  const buf = bufferFor(gl);
  gl.bindBuffer(gl.UNIFORM_BUFFER, buf);
  gl.bufferSubData(gl.UNIFORM_BUFFER, 0, globeBlockData(globe));
  gl.bindBuffer(gl.UNIFORM_BUFFER, null);
}
