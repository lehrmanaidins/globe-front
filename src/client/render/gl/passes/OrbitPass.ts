/**
 * OrbitPass — globe maps only: what orbits the globe, drawn in 3D.
 *
 * - Each satellite's view: a cone from the satellite down to the ground it
 *   sees (Config.satelliteConeRange tiles round the point under it), and that
 *   ground, faintly filled. The local player's are one colour, everyone
 *   else's another.
 * - A selected rod from god's reach: the band of ground it can be ordered to
 *   strike (Config.rodDropTolerance tiles either side of its orbit's tiles).
 * - A selected satellite's sweep: the band of ground its view passes over
 *   (Config.satelliteConeRange either side of its orbit). A selected craft's
 *   path is drawn as a nuke's trajectory, as while it was placed.
 * - While a satellite or rod is being placed: the band of ground it would
 *   cover. Its flight path (the climb from the nearest launch complex toward
 *   the cursor, where SAMs would shoot it down, and its orbit) is drawn as
 *   a nuke's trajectory preview, by a NukeTrajectoryPass of its own
 *   (OrbitTracker.previewTrajectory).
 *
 * Satellites and rods come from GlobeOrbits' OrbitTracker. Everything is
 * rebuilt each frame (there are only a few of them) and drawn as triangles
 * in world space; the fragment shader hides what the globe is in front of.
 *
 * Where satellites' views overlap they don't add up: with a stencil buffer,
 * each pixel takes at most one footprint and one cone side (the local
 * player's drawn first, so theirs shows where views meet).
 *
 * - While hydrophones are being placed or highlighted: the sea each one
 *   hears (Config.hydrophoneRange round it), filled like a satellite's
 *   footprint and capped the same way, on a stencil bit of its own.
 */

import {
  type OrbitPreviewData,
  UT_ROD_FROM_GOD,
  UT_SATELLITE,
} from "../../types";
import type { RenderSettings } from "../RenderSettings";
import fragSrc from "../shaders/orbit/orbit.frag.glsl?raw";
import vertSrc from "../shaders/orbit/orbit.vert.glsl?raw";
import type { Orbit, OrbitTracker, Vec3 } from "../utils/GlobeOrbits";
import { createProgram } from "../utils/GlUtils";

/** Floats per vertex: point xyz, meta (rim fraction, across). */
const FLOATS = 5;
const CONE_SEGMENTS = 48;
const FOOTPRINT_RINGS = 6;
const BAND_SEGMENTS = 256;
const BAND_STRIPS = 6;
/** A band's direction along its orbit is taken this many tiles either side. */
const TANGENT_TILES = 4;
/** Lifts ground shapes this many tiles, so the globe doesn't hide them. */
const GROUND_LIFT = 0.6;

const MODE_CONE = 0;
const MODE_FOOTPRINT = 1;
const MODE_BAND = 2;
/** A hydrophone's hearing: drawn as a footprint (shader mode 1). */
const MODE_HEARING = 4;
/** The outlines round footprints and hearing (shader mode 4): thin rings just outside them. */
const MODE_FOOTPRINT_RIM = 5;
const MODE_HEARING_RIM = 6;
/** The outlines along a band's two edges (shader mode 4): thin strips just outside it. */
const MODE_BAND_RIM = 7;
const SHADER_MODE: Record<number, number> = {
  [MODE_HEARING]: MODE_FOOTPRINT,
  [MODE_FOOTPRINT_RIM]: 4,
  [MODE_HEARING_RIM]: 4,
  [MODE_BAND_RIM]: 4,
};
const RIM_MODES: ReadonlySet<number> = new Set([
  MODE_FOOTPRINT_RIM,
  MODE_HEARING_RIM,
  MODE_BAND_RIM,
]);
/** A disc's outline ring is this share of its radius wide (at least RIM_MIN_TILES); the line drawn in it is a couple of pixels. */
const RIM_SHARE = 0.08;
const RIM_MIN_TILES = 1.5;

const OWN_COLOR = 0;
const OTHER_COLOR = 1;
const BAND_COLOR = 2;

export interface OrbitRanges {
  /** Ground radius a satellite sees, in tiles (Config.satelliteConeRange). */
  satelliteView: number;
  /** How far off its orbit a rod can strike, in tiles (Config.rodDropTolerance). */
  rodReach: number;
  /** How far a hydrophone hears, in tiles (Config.hydrophoneRange). */
  hearing: number;
}

/** A hydrophone whose hearing is shown: its tile and owner. */
export interface HearingSite {
  pos: number;
  ownerID: number;
}

/** Stencil bits: a pixel already has a satellite's footprint, or a cone side. */
const STENCIL_FOOTPRINT = 1;
const STENCIL_CONE = 2;
const STENCIL_HEARING = 4;
const STENCIL_FOOTPRINT_RIM = 8;
const STENCIL_HEARING_RIM = 16;
/** A band: where several overlap (or one crosses itself) it isn't darker. */
const STENCIL_BAND = 32;
const STENCIL_BAND_RIM = 64;

/**
 * Each capped mode's stencil test (bits that must be clear) and the bit it
 * sets. Outlines are drawn after every fill and only off them, so a disc's
 * outline shows only where no other disc covers it: the outer edge of all of
 * them together.
 */
const STENCIL: Record<number, { test: number; set: number }> = {
  [MODE_FOOTPRINT]: { test: STENCIL_FOOTPRINT, set: STENCIL_FOOTPRINT },
  [MODE_CONE]: { test: STENCIL_CONE, set: STENCIL_CONE },
  [MODE_HEARING]: { test: STENCIL_HEARING, set: STENCIL_HEARING },
  [MODE_BAND]: { test: STENCIL_BAND, set: STENCIL_BAND },
  [MODE_BAND_RIM]: {
    test: STENCIL_BAND | STENCIL_BAND_RIM,
    set: STENCIL_BAND_RIM,
  },
  [MODE_FOOTPRINT_RIM]: {
    test: STENCIL_FOOTPRINT | STENCIL_FOOTPRINT_RIM,
    set: STENCIL_FOOTPRINT_RIM,
  },
  [MODE_HEARING_RIM]: {
    test: STENCIL_HEARING | STENCIL_HEARING_RIM,
    set: STENCIL_HEARING_RIM,
  },
};

export class OrbitPass {
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly buf: WebGLBuffer;
  private readonly uColor: WebGLUniformLocation | null;
  private readonly uAlpha: WebGLUniformLocation | null;
  private readonly uMode: WebGLUniformLocation | null;
  private verts = new Float32Array(4096 * FLOATS);
  private count = 0;
  private capacityBytes = 0;
  /** Draw calls: first vertex, vertex count, mode, colour index. */
  private readonly calls: number[] = [];
  private localPlayerID = 0;
  private readonly scratch = new Float32Array(3);
  private preview: OrbitPreviewData | null = null;
  private hearing: readonly HearingSite[] = [];

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly orbits: OrbitTracker,
    private readonly settings: RenderSettings,
    private readonly ranges: OrbitRanges,
  ) {
    this.program = createProgram(gl, vertSrc, fragSrc, "OrbitPass");
    this.uColor = gl.getUniformLocation(this.program, "uColor");
    this.uAlpha = gl.getUniformLocation(this.program, "uAlpha");
    this.uMode = gl.getUniformLocation(this.program, "uMode");
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    this.buf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, FLOATS * 4, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, FLOATS * 4, 12);
    gl.bindVertexArray(null);
  }

  setLocalPlayer(id: number): void {
    this.localPlayerID = id;
  }

  /** Hydrophones whose hearing to show (empty hides it). */
  setHearing(sites: readonly HearingSite[]): void {
    this.hearing = sites;
  }

  /** The orbit a satellite or rod ghost would fly; null hides it. */
  setPreview(data: OrbitPreviewData | null): void {
    this.preview =
      data !== null && (data.ring.length >= 3 || (data.reach?.length ?? 0) > 0)
        ? data
        : null;
  }

  /**
   * `tickAlpha`: how far the current tick has run (0..1), as the units move.
   * `selected`: the selected units' ids; selected rods show their reach.
   */
  draw(tickAlpha: number, selected: readonly number[]): void {
    const orbits = this.orbits.orbits;
    const preview = this.preview;
    if (orbits.size === 0 && preview === null && this.hearing.length === 0) {
      return;
    }
    this.count = 0;
    this.calls.length = 0;

    const R = this.orbits.track.proj.tilesPerRadian;
    for (const h of this.hearing) {
      const d = this.orbits.track.dir(h.pos);
      this.addDisc(
        d,
        this.ranges.hearing / R,
        h.ownerID === this.localPlayerID ? OWN_COLOR : OTHER_COLOR,
        MODE_HEARING,
      );
    }

    if (preview !== null) {
      // The path itself is the trajectory preview's line.
      if (preview.unitType === UT_ROD_FROM_GOD) {
        // Everywhere a rod can be fired at now: every loaded satellite's band.
        for (const ring of preview.reach ?? [preview.ring]) {
          if (ring.length >= 3) {
            this.addBand(ring, this.ranges.rodReach, BAND_COLOR);
          }
        }
      } else {
        this.addBand(preview.ring, this.ranges.satelliteView, OWN_COLOR);
      }
    }
    for (const id of selected) {
      const o = orbits.get(id);
      if (o === undefined || o.ring === null || o.descending) continue;
      // As while it was placed: the ground it covers; its path is drawn as
      // a nuke's trajectory (Renderer.refreshSelectedPath).
      if (o.type === UT_ROD_FROM_GOD) {
        this.addBand(o.ring, this.ranges.rodReach, BAND_COLOR);
      } else if (o.type === UT_SATELLITE) {
        // All the ground it sweeps, lap after lap.
        this.addBand(o.ring, this.ranges.satelliteView, this.colorOf(o));
      }
    }
    for (const o of orbits.values()) {
      if (o.type === UT_SATELLITE) this.addCone(o, tickAlpha);
    }
    if (this.calls.length === 0) return;

    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    const bytes = this.count * FLOATS * 4;
    if (bytes > this.capacityBytes) {
      this.capacityBytes = this.verts.byteLength;
      gl.bufferData(gl.ARRAY_BUFFER, this.capacityBytes, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.verts, 0, this.count * FLOATS);

    const s = this.settings.orbit;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    const stencil = this.hasStencil();
    if (stencil) {
      gl.stencilMask(0xff);
      gl.clear(gl.STENCIL_BUFFER_BIT);
      // Drawn only where its bit is clear, and sets it: once per pixel.
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.INVERT);
    }
    for (const i of this.drawOrder()) {
      const mode = this.calls[i + 2];
      const color = this.calls[i + 3];
      const cap = STENCIL[mode];
      if (stencil && cap !== undefined) {
        gl.enable(gl.STENCIL_TEST);
        gl.stencilFunc(gl.EQUAL, 0, cap.test);
        // INVERT sets the bit: it was clear, or the test would have failed.
        gl.stencilMask(cap.set);
      } else if (stencil) {
        gl.disable(gl.STENCIL_TEST);
      }
      if (color === OWN_COLOR)
        gl.uniform3f(this.uColor, s.ownR, s.ownG, s.ownB);
      else if (color === OTHER_COLOR)
        gl.uniform3f(this.uColor, s.otherR, s.otherG, s.otherB);
      else gl.uniform3f(this.uColor, s.bandR, s.bandG, s.bandB);
      gl.uniform1f(
        this.uAlpha,
        mode === MODE_CONE
          ? s.coneAlpha
          : mode === MODE_HEARING || mode === MODE_HEARING_RIM
            ? s.hearingAlpha
          : mode === MODE_FOOTPRINT || mode === MODE_FOOTPRINT_RIM
            ? s.footprintAlpha
            : s.bandAlpha,
      );
      gl.uniform1i(this.uMode, SHADER_MODE[mode] ?? mode);
      gl.drawArrays(gl.TRIANGLES, this.calls[i], this.calls[i + 1]);
    }
    if (stencil) {
      gl.disable(gl.STENCIL_TEST);
      gl.stencilMask(0xff);
    }
    gl.bindVertexArray(null);
  }

  private stencilBits: boolean | null = null;

  /** Whether the canvas has a stencil buffer to cap overlaps with. */
  private hasStencil(): boolean {
    this.stencilBits ??= this.gl.getParameter(this.gl.STENCIL_BITS) > 0;
    return this.stencilBits;
  }

  /**
   * The draw calls' offsets in this.calls: outlines after everything else
   * (they're cut where any fill is), and within each, the local player's
   * satellite views and hearing first: with the overlap cap, whoever draws
   * first shows.
   */
  drawOrder(): number[] {
    const order: number[] = [];
    for (let i = 0; i < this.calls.length; i += 4) order.push(i);
    const rank = (i: number) => {
      const mode = this.calls[i + 2];
      const rim = RIM_MODES.has(mode);
      const capped = STENCIL[mode] !== undefined;
      return (
        (rim ? 2 : 0) + (capped && this.calls[i + 3] !== OWN_COLOR ? 1 : 0)
      );
    };
    // Stable: otherwise in the order built.
    return order.sort((a, b) => rank(a) - rank(b));
  }

  private colorOf(o: Orbit): number {
    return o.ownerID === this.localPlayerID ? OWN_COLOR : OTHER_COLOR;
  }

  /** The cone from a satellite down to the ground it sees, and that ground. */
  private addCone(o: Orbit, alpha: number): void {
    const track = this.orbits.track;
    const R = track.proj.tilesPerRadian;
    const c = this.scratch;
    const alt = this.orbits.groundDir(o, alpha, c, 0);
    const centre: Vec3 = [c[0], c[1], c[2]];
    const rho = this.ranges.satelliteView / R;
    const k = 1 + alt / R;
    const tip: Vec3 = [centre[0] * k, centre[1] * k, centre[2] * k];
    const color = this.colorOf(o);
    const rim = this.addDisc(centre, rho, color, MODE_FOOTPRINT);

    // Its sides, from the satellite down to the rim.
    const first = this.count;
    for (let i = 0; i < CONE_SEGMENTS; i++) {
      const b = rim(rho, (2 * Math.PI * i) / CONE_SEGMENTS);
      const d = rim(rho, (2 * Math.PI * (i + 1)) / CONE_SEGMENTS);
      this.tri(tip, 0, 0, b, 1, 0, d, 1, 0);
    }
    this.calls.push(first, this.count - first, MODE_CONE, color);
  }

  /**
   * The ground `rho` radians round unit direction `centre`, filled with a
   * crisp rim (a satellite's footprint, a hydrophone's hearing). Returns
   * the point `r` radians from the centre at angle phi round it.
   */
  private addDisc(
    centre: ArrayLike<number>,
    rho: number,
    color: number,
    mode: number,
  ): (r: number, phi: number) => Vec3 {
    const R = this.orbits.track.proj.tilesPerRadian;
    const c: Vec3 = [centre[0], centre[1], centre[2]];
    const [e1, e2] = tangentBasis(c);
    const lift = 1 + GROUND_LIFT / R;
    const rim = (r: number, phi: number): Vec3 => {
      const cr = Math.cos(r);
      const sr = Math.sin(r);
      const cp = Math.cos(phi);
      const sp = Math.sin(phi);
      return [
        (cr * c[0] + sr * (cp * e1[0] + sp * e2[0])) * lift,
        (cr * c[1] + sr * (cp * e1[1] + sp * e2[1])) * lift,
        (cr * c[2] + sr * (cp * e1[2] + sp * e2[2])) * lift,
      ];
    };

    // In rings so it follows the globe's curve.
    const first = this.count;
    for (let ring = 0; ring < FOOTPRINT_RINGS; ring++) {
      const r0 = (rho * ring) / FOOTPRINT_RINGS;
      const r1 = (rho * (ring + 1)) / FOOTPRINT_RINGS;
      for (let i = 0; i < CONE_SEGMENTS; i++) {
        const p0 = (2 * Math.PI * i) / CONE_SEGMENTS;
        const p1 = (2 * Math.PI * (i + 1)) / CONE_SEGMENTS;
        const a = rim(r0, p0);
        const b = rim(r1, p0);
        const d = rim(r1, p1);
        const e = rim(r0, p1);
        const m0 = ring / FOOTPRINT_RINGS;
        const m1 = (ring + 1) / FOOTPRINT_RINGS;
        this.tri(a, m0, 0, b, m1, 0, d, m1, 0);
        if (ring > 0) this.tri(a, m0, 0, d, m1, 0, e, m0, 0);
      }
    }
    this.calls.push(first, this.count - first, mode, color);

    // Its outline: a thin ring just outside it, 0 at its edge to 1 out.
    const width = Math.max(RIM_MIN_TILES / R, rho * RIM_SHARE);
    const outer = rho + width;
    const ringFirst = this.count;
    for (let i = 0; i < CONE_SEGMENTS; i++) {
      const p0 = (2 * Math.PI * i) / CONE_SEGMENTS;
      const p1 = (2 * Math.PI * (i + 1)) / CONE_SEGMENTS;
      const a = rim(rho, p0);
      const b = rim(outer, p0);
      const d = rim(outer, p1);
      const e = rim(rho, p1);
      this.tri(a, 0, 0, b, 1, 0, d, 1, 0);
      this.tri(a, 0, 0, d, 1, 0, e, 0, 0);
    }
    this.calls.push(
      ringFirst,
      this.count - ringFirst,
      mode === MODE_HEARING ? MODE_HEARING_RIM : MODE_FOOTPRINT_RIM,
      color,
    );
    return rim;
  }

  /**
   * The ground a rod can strike, either side of its orbit. It follows the
   * orbit's own tiles, as drawn (a circle on the engine's cube bends a little
   * on the rounder globe drawn).
   */
  private addBand(
    ring: readonly number[],
    reach: number,
    color: number,
  ): void {
    const track = this.orbits.track;
    const R = track.proj.tilesPerRadian;
    const step = Math.max(1, Math.floor(ring.length / BAND_SEGMENTS));
    const centres: Vec3[] = [];
    for (let i = 0; i < ring.length; i += step) {
      const d = track.dir(ring[i]);
      centres.push([d[0], d[1], d[2]]);
    }
    const m = centres.length;
    if (m < 3) return;
    // Across the path at each sample: square to it and to the ground there.
    // Its direction is taken a few tiles either side, over the zigzag of
    // tile centres.
    const span = Math.max(1, Math.round(TANGENT_TILES / step));
    const sides: Vec3[] = [];
    for (let i = 0; i < m; i++) {
      const c = centres[i];
      const prev = centres[(i + m - span) % m];
      const next = centres[(i + span) % m];
      const t = projectOut(
        [next[0] - prev[0], next[1] - prev[1], next[2] - prev[2]],
        c,
      );
      sides.push([
        c[1] * t[2] - c[2] * t[1],
        c[2] * t[0] - c[0] * t[2],
        c[0] * t[1] - c[1] * t[0],
      ]);
    }
    // `s` radians across from sample i, `k` times the globe's radius out.
    const point = (i: number, s: number, k: number): Vec3 => {
      const c = centres[i % m];
      const d = sides[i % m];
      const cs = Math.cos(s) * k;
      const ss = Math.sin(s) * k;
      return [
        cs * c[0] + ss * d[0],
        cs * c[1] + ss * d[1],
        cs * c[2] + ss * d[2],
      ];
    };

    const first = this.count;
    const beta = reach / R;
    const lift = 1 + GROUND_LIFT / R;
    for (let i = 0; i < m; i++) {
      for (let j = 0; j < BAND_STRIPS; j++) {
        const m0 = -1 + (2 * j) / BAND_STRIPS;
        const m1 = -1 + (2 * (j + 1)) / BAND_STRIPS;
        const p00 = point(i, beta * m0, lift);
        const p01 = point(i, beta * m1, lift);
        const p10 = point(i + 1, beta * m0, lift);
        const p11 = point(i + 1, beta * m1, lift);
        this.tri(p00, 0, m0, p01, 0, m1, p11, 0, m1);
        this.tri(p00, 0, m0, p11, 0, m1, p10, 0, m0);
      }
    }
    this.calls.push(first, this.count - first, MODE_BAND, color);

    // Its outlines: a thin strip just outside each edge, 0 at the edge to 1
    // out. Drawn after every fill and only off them, so where bands overlap
    // only the outer edge of them all is outlined.
    const width = Math.max(RIM_MIN_TILES / R, beta * RIM_SHARE);
    const rimFirst = this.count;
    for (const side of [1, -1]) {
      const inner = side * beta;
      const outer = side * (beta + width);
      for (let i = 0; i < m; i++) {
        const a = point(i, inner, lift);
        const b = point(i, outer, lift);
        const c = point(i + 1, outer, lift);
        const d = point(i + 1, inner, lift);
        this.tri(a, 0, 0, b, 1, 0, c, 1, 0);
        this.tri(a, 0, 0, c, 1, 0, d, 0, 0);
      }
    }
    this.calls.push(rimFirst, this.count - rimFirst, MODE_BAND_RIM, color);
  }

  private tri(
    a: Vec3,
    ax: number,
    ay: number,
    b: Vec3,
    bx: number,
    by: number,
    c: Vec3,
    cx: number,
    cy: number,
  ): void {
    this.reserve(3);
    this.vertex(a, ax, ay);
    this.vertex(b, bx, by);
    this.vertex(c, cx, cy);
  }

  private vertex(p: Vec3, mx: number, my: number): void {
    const o = this.count * FLOATS;
    const v = this.verts;
    v[o] = p[0];
    v[o + 1] = p[1];
    v[o + 2] = p[2];
    v[o + 3] = mx;
    v[o + 4] = my;
    this.count++;
  }

  private reserve(vertices: number): void {
    const need = (this.count + vertices) * FLOATS;
    if (need <= this.verts.length) return;
    const bigger = new Float32Array(Math.max(need, this.verts.length * 2));
    bigger.set(this.verts.subarray(0, this.count * FLOATS));
    this.verts = bigger;
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteProgram(this.program);
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.buf);
  }
}

/** Two unit vectors square to each other and to unit vector c. */
function tangentBasis(c: Vec3): [Vec3, Vec3] {
  const helper: Vec3 = Math.abs(c[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const e1 = projectOut(helper, c);
  const e2: Vec3 = [
    c[1] * e1[2] - c[2] * e1[1],
    c[2] * e1[0] - c[0] * e1[2],
    c[0] * e1[1] - c[1] * e1[0],
  ];
  return [e1, e2];
}

/** v with its part along unit n taken out, normalised. */
function projectOut(v: readonly number[], n: Vec3): Vec3 {
  const d = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
  const x = v[0] - d * n[0];
  const y = v[1] - d * n[1];
  const z = v[2] - d * n[2];
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}
