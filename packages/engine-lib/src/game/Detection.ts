import { TileRef } from "@openfront/engine-api/game/GameMap";
import { UnitType, unitTypeGroup } from "@openfront/engine-api/game/GameTypes";
import type {
  GameLike,
  PlayerLike,
  UnitLike,
} from "@openfront/engine-api/game/ReadViews";

/**
 * Units only their owner, and players friendly to the owner, see, unless a
 * sensor watching for the viewer covers them or they have revealed
 * themselves.
 */
export const HiddenUnits = unitTypeGroup([
  UnitType.AtomBomb,
  UnitType.HydrogenBomb,
  UnitType.MIRV,
  UnitType.MIRVWarhead,
  UnitType.Submarine,
] as const);

/** Hidden units under the sea, which hydrophones also hear. */
export const HiddenSeaUnits = unitTypeGroup([UnitType.Submarine] as const);

/** How far each kind of sensor sees. */
export interface DetectionRanges {
  radar: number;
  hydrophone: number;
  satellite: number;
}

export function detectionRanges(config: {
  radarDetectionRange(): number;
  hydrophoneRange(): number;
  satelliteConeRange(): number;
}): DetectionRanges {
  return {
    radar: config.radarDetectionRange(),
    hydrophone: config.hydrophoneRange(),
    satellite: config.satelliteConeRange(),
  };
}

/**
 * Whether a finished radar that `watches` accepts (by its owner) stands
 * within `range` of `tile`.
 */
export function radarCovers(
  game: GameLike,
  tile: TileRef,
  range: number,
  watches: (radarOwner: PlayerLike) => boolean,
): boolean {
  return sensorNearby(game, tile, range, UnitType.Radar, watches);
}

function sensorNearby(
  game: GameLike,
  tile: TileRef,
  range: number,
  type: UnitType,
  watches: (owner: PlayerLike) => boolean,
): boolean {
  // A sensor still being built, or a satellite still climbing, sees nothing.
  return game.anyUnitNearby(
    tile,
    range,
    [type],
    (sensor: UnitLike) =>
      sensor.isActive() &&
      !sensor.isUnderConstruction() &&
      watches(sensor.owner()),
  );
}

/**
 * Whether a sensor `watches` accepts covers `tile`: a radar or a satellite
 * overhead sees any hidden unit; a hydrophone hears only those at sea.
 */
export function sensorsCover(
  game: GameLike,
  tile: TileRef,
  atSea: boolean,
  ranges: DetectionRanges,
  watches: (owner: PlayerLike) => boolean,
): boolean {
  return (
    sensorNearby(game, tile, ranges.radar, UnitType.Radar, watches) ||
    (atSea &&
      sensorNearby(
        game,
        tile,
        ranges.hydrophone,
        UnitType.Hydrophone,
        watches,
      )) ||
    sensorNearby(game, tile, ranges.satellite, UnitType.Satellite, watches)
  );
}

/**
 * Whether a viewer sees `unit`. Visible units always are. A hidden unit is
 * seen by its owner's side (`friendly` says who that is), by everyone while
 * it is revealed, and by anyone else only while one of their side's sensors
 * covers it.
 */
export function unitVisibleTo(
  game: GameLike,
  unit: UnitLike,
  ranges: DetectionRanges,
  friendly: (a: PlayerLike, b: PlayerLike) => boolean,
  viewer: PlayerLike,
): boolean {
  if (!HiddenUnits.has(unit.type())) return true;
  const owner = unit.owner();
  if (owner.smallID() === viewer.smallID() || friendly(viewer, owner)) {
    return true;
  }
  if (unit.isRevealed()) return true;
  return sensorsCover(
    game,
    unit.tile(),
    HiddenSeaUnits.has(unit.type()),
    ranges,
    (sensorOwner) =>
      sensorOwner.smallID() === viewer.smallID() ||
      friendly(viewer, sensorOwner),
  );
}
