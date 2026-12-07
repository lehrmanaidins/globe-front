import {
  flightAltitude,
  flightGroundLength,
} from "@openfront/engine-lib/game/FlightAltitude";
import { Game, Unit } from "../game/Game";

/**
 * A bomb's altitude (tiles) at index `index` of its trajectory, on a globe
 * map (see FlightAltitude). Zero without a trajectory.
 */
export function nukeAltitude(mg: Game, unit: Unit, index: number): number {
  const traj = unit.trajectory();
  const n = traj.length;
  if (n < 2) return 0;
  const d = mg.delta(traj[0], traj[n - 1]);
  return flightAltitude(
    unit.type(),
    index / (n - 1),
    flightGroundLength(d[0], d[1]),
  );
}
