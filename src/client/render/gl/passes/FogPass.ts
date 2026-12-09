/**
 * FogPass — the fog of war's look: the map outside the local player's
 * side's sight is drawn a little darker. The client pushes the vision mask
 * (FogOfWar.FogVision: one byte per FOG_CELL x FOG_CELL block of tiles,
 * 255 = in sight); null turns the fog off (spectators, replays).
 *
 * Drawn with the map's surface, so on a globe it goes onto the cube faces
 * under the units and labels.
 */

import type { RenderSettings } from "../RenderSettings";
import fogFragSrc from "../shaders/fog/fog.frag.glsl?raw";
import mapQuadVertSrc from "../shaders/shared/map-quad.vert.glsl?raw";
import {
  createMapQuad,
  createProgram,
  createTexture2D,
} from "../utils/GlUtils";

export class FogPass {
  private program: WebGLProgram;
  private uCamera: WebGLUniformLocation;
  private uMapSize: WebGLUniformLocation;
  private uStrength: WebGLUniformLocation;
  private vao: WebGLVertexArrayObject;
  private tex: WebGLTexture;
  private texW = 1;
  private texH = 1;
  /** The mask's extent in tiles (whole cells, so past the map's edge). */
  private maskTilesW = 1;
  private maskTilesH = 1;
  private active = false;

  constructor(
    private gl: WebGL2RenderingContext,
    mapW: number,
    mapH: number,
    private settings: RenderSettings["fog"],
  ) {
    this.program = createProgram(gl, mapQuadVertSrc, fogFragSrc, "FogPass");
    this.uCamera = gl.getUniformLocation(this.program, "uCamera")!;
    this.uMapSize = gl.getUniformLocation(this.program, "uMapSize")!;
    this.uStrength = gl.getUniformLocation(this.program, "uStrength")!;
    gl.useProgram(this.program);
    gl.uniform1i(gl.getUniformLocation(this.program, "uFog"), 0);
    this.tex = createTexture2D(gl, {
      width: 1,
      height: 1,
      internalFormat: gl.R8,
      format: gl.RED,
      type: gl.UNSIGNED_BYTE,
      data: new Uint8Array([255]),
      filter: gl.LINEAR,
    });
    this.vao = createMapQuad(gl, mapW, mapH);
  }

  /**
   * The vision mask (cellsW x cellsH bytes, row-major) and the cell size in
   * tiles, or null for no fog.
   */
  update(
    mask: Uint8Array | null,
    cellsW: number,
    cellsH: number,
    cell: number,
  ): void {
    if (mask === null) {
      this.active = false;
      return;
    }
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (cellsW !== this.texW || cellsH !== this.texH) {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.R8,
        cellsW,
        cellsH,
        0,
        gl.RED,
        gl.UNSIGNED_BYTE,
        mask,
      );
      this.texW = cellsW;
      this.texH = cellsH;
    } else {
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        cellsW,
        cellsH,
        gl.RED,
        gl.UNSIGNED_BYTE,
        mask,
      );
    }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    this.maskTilesW = cellsW * cell;
    this.maskTilesH = cellsH * cell;
    this.active = true;
  }

  draw(cameraMatrix: Float32Array): void {
    const strength = this.settings.strength;
    if (!this.active || strength <= 0) return;
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.uniformMatrix3fv(this.uCamera, false, cameraMatrix);
    gl.uniform2f(this.uMapSize, this.maskTilesW, this.maskTilesH);
    gl.uniform1f(this.uStrength, Math.min(1, strength));
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteProgram(this.program);
    gl.deleteTexture(this.tex);
    gl.deleteVertexArray(this.vao);
  }
}
