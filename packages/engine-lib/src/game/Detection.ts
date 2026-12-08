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
  UnitType.Bomber,
  UnitType.Paratrooper,
  UnitType.TradePlane,
  UnitType.Submarine,
  UnitType.Satellite,
  UnitType.RodFromGod,
] as const);

/** Hidden units under the sea: hydrophones hear them, satellites see them. */
export const HiddenSeaUnits = unitTypeGroup([UnitType.Submarine] as const);

/** Hidden units in space: only a radar finds them. */
export const HiddenSpaceUnits = unitTypeGroup([
  UnitType.Satellite,
  UnitType.RodFromGod,
] as const);

/** How far each kind of sensor sees, and where above the horizon radars start. */
export interface DetectionRanges {
  hydrophone: number;
  satellite: number;
  /** Height / ground distance below which a radar or SAM sees nothing. */
  slope: number;
  radar: (level: number) => number;
  maxRadar: number;
}

export function detectionRanges(config: {
  hydrophoneRange(): number;
  satelliteConeRange(): number;
  horizonSlope(): number;
  radarRange(level: number): number;
  maxRadarRange(): number;
}): DetectionRanges {
  return {
    hydrophone: config.hydrophoneRange(),
    satellite: config.satelliteConeRange(),
    slope: config.horizonSlope(),
    radar: (level) => config.radarRange(level),
    maxRadar: config.maxRadarRange(),
  };
}

/**
 * Whether something `alt` tiles above `tile` is at least `slope` above the
 * horizon seen from `from`, and within `range` of it (a dome lifted off the
 * ground: what flies low far out passes under it).
 */
export function inLiftedDome(
  game: GameLike,
  from: TileRef,
  tile: TileRef,
  alt: number,
  range: number,
  slope: number,
): boolean {
  const d2 = game.euclideanDistSquared(from, tile);
  if (d2 + alt * alt > range * range) return false;
  return alt >= 0 && alt * alt >= slope * slope * d2;
}

/** cos² of half a radar's beam: it sees 30° either side of its aim (60° wide). */
export const RADAR_CONE_COS2 = 0.75;

/**
 * Whether `tile` lies in the 60° cone `radar` faces: within 30° of the
 * direction from the radar to its aim tile (offsets unfolded across a
 * globe's cube folds, GameMap.delta). Exact: cos² 30° is 3/4.
 */
export function radarFaces(
  game: GameLike,
  radar: TileRef,
  aim: TileRef,
  tile: TileRef,
): boolean {
  // delta reuses one scratch array: read the first before the second.
  const f = game.delta(radar, aim);
  const fx = f[0];
  const fy = f[1];
  const g = game.delta(radar, tile);
  const gx = g[0];
  const gy = g[1];
  const dot = fx * gx + fy * gy;
  if (dot < 0) return false;
  return (
    dot * dot >= RADAR_CONE_COS2 * (fx * fx + fy * fy) * (gx * gx + gy * gy)
  );
}

/** How far around a new radar its owner's land is weighed to face away from it. */
const OUTWARD_SAMPLE_RADIUS = 12;
/** How far out from the radar its aim tile sits. */
const AIM_DISTANCE = 10;

/**
 * The tile a radar at `tile` built by player `ownerID` (small id) faces at
 * first: away from that player's land around it, so it looks out over the
 * border. Straight up the map (north) when the land around is even.
 */
export function outwardAim(
  game: GameLike,
  ownerID: number,
  tile: TileRef,
): TileRef {
  let sx = 0;
  let sy = 0;
  const r = OUTWARD_SAMPLE_RADIUS;
  for (let dy = -r; dy <= r; dy += 2) {
    for (let dx = -r; dx <= r; dx += 2) {
      if (dx * dx + dy * dy > r * r) continue;
      const t = game.offset(tile, dx, dy);
      if (t < 0 || game.ownerID(t) !== ownerID) continue;
      sx += dx;
      sy += dy;
    }
  }
  const len = Math.sqrt(sx * sx + sy * sy);
  let ax = 0;
  let ay = -AIM_DISTANCE;
  if (len > 0) {
    ax = -Math.round((AIM_DISTANCE * sx) / len);
    ay = -Math.round((AIM_DISTANCE * sy) / len);
  }
  // Off the map's edge: come in until it fits.
  for (let k = AIM_DISTANCE; k > 0; k--) {
    const t = game.offset(
      tile,
      Math.round((ax * k) / AIM_DISTANCE),
      Math.round((ay * k) / AIM_DISTANCE),
    );
    if (t >= 0 && t !== tile) return t;
  }
  return tile;
}

/** Whether `radar` is looking: finished, aimed, and not turning. */
export function radarWorking(game: GameLike, radar: UnitLike): boolean {
  return (
    radar.isActive() &&
    !radar.isUnderConstruction() &&
    radar.radarAim() !== undefined &&
    game.ticks() >= radar.radarTurnUntil()
  );
}

/**
 * Whether `radar` sees something `alt` tiles above `tile`: working, facing
 * it, and it is inside the radar's lifted dome.
 */
export function radarSees(
  game: GameLike,
  radar: UnitLike,
  tile: TileRef,
  alt: number,
  ranges: DetectionRanges,
): boolean {
  if (!radarWorking(game, radar)) return false;
  const aim = radar.radarAim()!;
  return (
    inLiftedDome(
      game,
      radar.tile(),
      tile,
      alt,
      ranges.radar(radar.level()),
      ranges.slope,
    ) && radarFaces(game, radar.tile(), aim, tile)
  );
}

/** Whether a radar `watches` accepts (by its owner) is tracking `unit`. */
export function radarTracks(
  game: GameLike,
  unit: UnitLike,
  ranges: DetectionRanges,
  watches: (radarOwner: PlayerLike) => boolean,
): boolean {
  const tile = unit.tile();
  const alt = unit.altitude();
  return game.anyUnitNearby(
    tile,
    ranges.maxRadar,
    [UnitType.Radar],
    (radar: UnitLike) =>
      watches(radar.owner()) && radarSees(game, radar, tile, alt, ranges),
  );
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
 * Whether the sensors `watches` accepts find `unit`, a hidden one:
 * - in space (satellites, rods): only a radar tracking it;
 * - under the sea (submarines): a hydrophone hearing it, or a satellite
 *   overhead;
 * - in the air (nukes, bombers, planes): over the watcher's own land, or a
 *   radar tracking it, or a satellite overhead.
 */
export function sensorsFind(
  game: GameLike,
  unit: UnitLike,
  ranges: DetectionRanges,
  watches: (owner: PlayerLike) => boolean,
): boolean {
  const type = unit.type();
  const tile = unit.tile();
  if (HiddenSpaceUnits.has(type)) {
    return radarTracks(game, unit, ranges, watches);
  }
  const overhead = () =>
    sensorNearby(game, tile, ranges.satellite, UnitType.Satellite, watches);
  if (HiddenSeaUnits.has(type)) {
    return (
      sensorNearby(
        game,
        tile,
        ranges.hydrophone,
        UnitType.Hydrophone,
        watches,
      ) || overhead()
    );
  }
  const below = game.owner(tile);
  return (
    (below.isPlayer() && watches(below as PlayerLike)) ||
    radarTracks(game, unit, ranges, watches) ||
    overhead()
  );
}

/**
 * Whether a viewer sees `unit`. Visible units always are. A hidden unit is
 * seen by its owner's side (`friendly` says who that is), by everyone while
 * it is revealed, and by anyone else only while one of their side's sensors
 * finds it (sensorsFind).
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
  return sensorsFind(
    game,
    unit,
    ranges,
    (sensorOwner) =>
      sensorOwner.smallID() === viewer.smallID() ||
      friendly(viewer, sensorOwner),
  );
}
