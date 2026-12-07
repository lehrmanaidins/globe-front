/**
 * GlobePass — draws the cube-sphere globe from per-face flat renders.
 *
 * The rest of the renderer draws exactly as it does in flat mode, once per
 * visible cube face, into an offscreen target with a 2D camera framing the
 * visible part of that face in the atlas. This pass then ray-casts the sphere
 * for every screen pixel, finds the face and tile under it and samples that
 * face's target, so every existing pass shows up on the globe unchanged.
 */

import { CUBE_FACES } from "@openfront/engine-lib/game/CubeTopology";
import type { GlobeCamera } from "../../../globe/CubeGlobe";
import { createFullscreenQuad, createProgram } from "../utils/GlUtils";

import globeFragSrc from "../shaders/globe/globe.frag.glsl?raw";
import fullscreenVertSrc from "../shaders/shared/fullscreen.vert.glsl?raw";

const UNIFORMS = [
  "uFaceCam",
  "uFaceOn",
  "uFaceInset",
  "uFaceC",
  "uFaceR",
  "uFaceD",
  "uFaceCell",
  "uFaceSize",
  "uRes",
  "uEye",
  "uForward",
  "uEast",
  "uNorth",
  "uFocal",
  "uFallbackColor",
  "uSpaceColor",
  "uAtmoColor",
] as const;

/** One face's render this frame, or null when it isn't visible. */
export interface FaceRender {
  tex: WebGLTexture;
  /** Atlas tile -> clip, the camera the face was drawn with. */
  cam: Float32Array;
  /** Pixels per tile it was drawn at. */
  zoom: number;
}

export class GlobePass {
  private prog: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private u: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;
  private readonly cams = new Float32Array(9 * 6);
  private readonly on = new Float32Array(6);
  private readonly inset = new Float32Array(6);

  constructor(private gl: WebGL2RenderingContext) {
    this.prog = createProgram(gl, fullscreenVertSrc, globeFragSrc, "GlobePass");
    this.vao = createFullscreenQuad(gl);
    const u = {} as Record<
      (typeof UNIFORMS)[number],
      WebGLUniformLocation | null
    >;
    for (const name of UNIFORMS)
      u[name] = gl.getUniformLocation(this.prog, name);
    this.u = u;
    gl.useProgram(this.prog);
    for (let i = 0; i < 6; i++) {
      gl.uniform1i(gl.getUniformLocation(this.prog, `uFaceTex${i}`), i);
    }
    const axes = (k: "c" | "r" | "d") =>
      new Float32Array(CUBE_FACES.flatMap((f) => [...f[k]]));
    gl.uniform3fv(u.uFaceC, axes("c"));
    gl.uniform3fv(u.uFaceR, axes("r"));
    gl.uniform3fv(u.uFaceD, axes("d"));
    gl.uniform2fv(
      u.uFaceCell,
      new Float32Array(CUBE_FACES.flatMap((f) => [f.cx, f.cy])),
    );
  }

  /**
   * @param globe camera in device pixels (width/height = the drawing buffer)
   * @param faces each face's render, by face index
   * @param fallbackColor what a face with no render shows
   */
  draw(
    globe: GlobeCamera,
    faces: readonly (FaceRender | null)[],
    fallbackColor: readonly [number, number, number],
  ): void {
    const gl = this.gl;
    const u = this.u;
    gl.disable(gl.BLEND);
    gl.useProgram(this.prog);
    for (let i = 0; i < 6; i++) {
      const f = faces[i];
      this.on[i] = f ? 1 : 0;
      // A target pixel and a half inside the edge, so linear filtering never
      // reaches the void or the unrelated face beyond it in the atlas. A
      // target pixel is 1/zoom tiles, so zoomed out that is several tiles.
      this.inset[i] = f
        ? Math.min(globe.proj.n / 4, 1.5 / Math.max(f.zoom, 1e-3))
        : 0;
      if (f) this.cams.set(f.cam, i * 9);
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, f ? f.tex : null);
    }
    gl.uniformMatrix3fv(u.uFaceCam, false, this.cams);
    gl.uniform1fv(u.uFaceOn, this.on);
    gl.uniform1fv(u.uFaceInset, this.inset);
    gl.uniform1f(u.uFaceSize, globe.proj.n);
    gl.uniform2f(u.uRes, globe.width, globe.height);
    gl.uniform3fv(u.uEye, globe.eye);
    gl.uniform3fv(u.uForward, globe.forward);
    gl.uniform3fv(u.uEast, globe.east);
    gl.uniform3fv(u.uNorth, globe.north);
    gl.uniform1f(u.uFocal, globe.focal);
    gl.uniform3f(
      u.uFallbackColor,
      fallbackColor[0],
      fallbackColor[1],
      fallbackColor[2],
    );
    gl.uniform3f(u.uSpaceColor, 0.015, 0.02, 0.045);
    gl.uniform3f(u.uAtmoColor, 0.35, 0.6, 1.0);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
  }

  dispose(): void {
    this.gl.deleteProgram(this.prog);
    this.gl.deleteVertexArray(this.vao);
  }
}
