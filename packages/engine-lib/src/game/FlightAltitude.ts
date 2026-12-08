import { UnitType } from "@openfront/engine-api/game/GameTypes";

/**
 * How high a missile flies on a globe map, in tiles, shared by the
 * simulation (which SAMs can reach it) and the renderer (where it is drawn).
 *
 * On a globe a missile's ground track runs straight from launch to target
 * (see PathFinder.Parabola) and its height above the ground is a function of
 * how far along that track it is. A SAM reaches the half-ball of its range
 * above it: a missile at ground distance d from the SAM and altitude h is in
 * reach when d² + h² ≤ range². Long flights climb above every SAM's reach in
 * mid-course, which is what the flat map's "untargetable" stretch stands for.
 *
 * Only + - * / and min/max: identical on every client.
 */

/** Height a MIRV releases its warheads at; above every SAM's reach. */
export const MIRV_SEPARATION_ALTITUDE = 160;

/** Peak height of a bomb's arc over a ground track of `groundLen` tiles. */
export function flightApex(groundLen: number): number {
  return Math.max(12, Math.min(0.3 * groundLen, 120 + 0.1 * groundLen));
}

/**
 * Altitude, in tiles, of a missile of `type` that has covered fraction `s`
 * (0 at launch, 1 at the target) of a ground track `groundLen` tiles long.
 * Zero for anything that does not fly.
 */
export function flightAltitude(
  type: string,
  s: number,
  groundLen: number,
): number {
  const t = s < 0 ? 0 : s > 1 ? 1 : s;
  const bump = 4 * t * (1 - t);
  switch (type) {
    case UnitType.AtomBomb:
    case UnitType.HydrogenBomb:
      return flightApex(groundLen) * bump;
    case UnitType.MIRV:
      // Climbs to the separation height, bowing up on the way.
      return MIRV_SEPARATION_ALTITUDE * t + 0.5 * flightApex(groundLen) * bump;
    case UnitType.MIRVWarhead:
      // Falls from the separation height onto its target.
      return MIRV_SEPARATION_ALTITUDE * (1 - t) + 0.15 * groundLen * bump;
    default:
      return 0;
  }
}

/** Ground length of a track from an unfolded offset (dx, dy) in tiles. */
export function flightGroundLength(dx: number, dy: number): number {
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * Whether a missile at altitude `alt` over ground distance² `distSq` from a
 * SAM is inside its range: within `range` of it, and at least `slope` (height
 * / ground distance) above its horizon. The dome is lifted off the ground,
 * so a missile flying low far out passes under it.
 */
export function inSamDome(
  distSq: number,
  alt: number,
  range: number,
  slope = 0,
): boolean {
  return (
    distSq + alt * alt <= range * range &&
    alt >= 0 &&
    alt * alt >= slope * slope * distSq
  );
}

/** Furthest a MIRV releases its warheads from their target area, in tiles. */
export const MIRV_SEPARATION_DISTANCE = 300;

/**
 * Where a MIRV releases its warheads on a globe: on its straight track,
 * MIRV_SEPARATION_DISTANCE back from the target towards the launch (or half
 * way, for a short flight). Takes the launch's unfolded offset from the
 * target and returns the release point's, both in tiles.
 */
export function mirvSeparationOffset(dx: number, dy: number): [number, number] {
  const len = flightGroundLength(dx, dy);
  if (len === 0) return [0, 0];
  const k = Math.min(0.5, MIRV_SEPARATION_DISTANCE / len);
  return [Math.trunc(dx * k), Math.trunc(dy * k)];
}
