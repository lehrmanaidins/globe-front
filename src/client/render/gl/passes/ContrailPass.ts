/**
 * ContrailPass — globe maps only: the path each missile has flown, drawn in
 * 3D from its launch up to where it is now, fading out towards the launch.
 * Flights come from GlobeFlights' FlightTracker; the line is the same strip
 * the nuke trajectory preview draws.
 */

import { type FlightTracker, TRACK_FLOATS } from "../utils/GlobeFlights";
import { createProgram } from "../utils/GlUtils";
import { bindTrackAttribs } from "./NukeTrajectoryPass";

import fragSrc from "../shaders/nuke-trajectory/contrail.frag.glsl?raw";
import vertSrc from "../shaders/nuke-trajectory/globe-track.vert.glsl?raw";

const MAX_SAMPLES = 48;
const HALF_WIDTH_PX = 2.5;

export class ContrailPass {
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly buf: WebGLBuffer;
  private verts = new Float32Array(0);
  private capacityBytes = 0;
  private readonly uQuadHalfPx: WebGLUniformLocation | null;
  private readonly uColor: WebGLUniformLocation | null;
  private readonly uAlpha: WebGLUniformLocation | null;
  /** First vertex and vertex count of each flight's strip. */
  private readonly strips: number[] = [];

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly flights: FlightTracker,
  ) {
    this.program = createProgram(gl, vertSrc, fragSrc, "ContrailPass");
    this.uQuadHalfPx = gl.getUniformLocation(this.program, "uQuadHalfPx");
    this.uColor = gl.getUniformLocation(this.program, "uColor");
    this.uAlpha = gl.getUniformLocation(this.program, "uAlpha");
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    this.buf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    bindTrackAttribs(gl);
    gl.bindVertexArray(null);
  }

  /** `tickAlpha`: how far the current tick has run (0..1), as missiles move. */
  draw(tickAlpha: number): void {
    const flights = this.flights.flights;
    if (flights.size === 0) return;
    const track = this.flights.track;
    const need = flights.size * (MAX_SAMPLES + 1) * 2 * TRACK_FLOATS;
    if (this.verts.length < need) this.verts = new Float32Array(need * 2);
    this.strips.length = 0;
    let floats = 0;
    for (const f of flights.values()) {
      const u = f.u0 + (f.u1 - f.u0) * tickAlpha;
      if (u <= 0 || f.len <= 0) continue;
      const samples = Math.max(
        2,
        Math.min(MAX_SAMPLES, Math.ceil((f.len * u) / 8)),
      );
      const n = track.strip(
        f.type,
        f.src,
        f.end,
        0,
        u,
        samples,
        this.verts,
        floats,
      );
      this.strips.push(floats / TRACK_FLOATS, n / TRACK_FLOATS);
      floats += n;
    }
    if (floats === 0) return;

    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    const bytes = floats * 4;
    if (bytes > this.capacityBytes) {
      this.capacityBytes = this.verts.byteLength;
      gl.bufferData(gl.ARRAY_BUFFER, this.capacityBytes, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.verts, 0, floats);

    gl.useProgram(this.program);
    gl.uniform1f(this.uQuadHalfPx, HALF_WIDTH_PX);
    gl.uniform3f(this.uColor, 0.96, 0.96, 0.98);
    gl.uniform1f(this.uAlpha, 0.6);
    gl.bindVertexArray(this.vao);
    for (let i = 0; i < this.strips.length; i += 2) {
      gl.drawArrays(gl.TRIANGLE_STRIP, this.strips[i], this.strips[i + 1]);
    }
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteProgram(this.program);
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.buf);
  }
}
