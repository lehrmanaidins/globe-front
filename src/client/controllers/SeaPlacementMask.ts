import type { TileRef } from "@openfront/engine-api/game/GameMap";
import {
  forEachSeaReachTile,
  type SeaReachMap,
} from "@openfront/engine-lib/game/SeaReach";

/** What the mask reads of the map (GameView implements it). */
export interface SeaMaskMap extends SeaReachMap {
  width(): number;
  height(): number;
  euclideanDistSquared(a: TileRef, b: TileRef): number;
}

function* allTiles(size: number): Generator<TileRef> {
  for (let t = 0; t < size; t++) yield t;
}

/**
 * Where the player could put a sea structure (oil rig, hydrophone): one byte
 * per tile, 255 on water within `reach` of their own coast, measured over
 * water, and more than `minDist` from every structure, 0 elsewhere. It uses
 * the engine's own reach rule (forEachSeaReachTile, as
 * PlayerImpl.seaStructureSpawn does) for the build preview to tint; the
 * build itself still snaps to a site the engine checks. `seaSources`:
 * water tiles reach is also measured from (an oil rig's: the player's own
 * oil rigs, PlayerImpl.oilRigReachSources).
 */
export function seaPlacementMask(
  map: SeaMaskMap,
  me: number,
  structureTiles: readonly TileRef[],
  reach: number,
  minDist: number,
  seaSources: readonly TileRef[] = [],
): Uint8Array {
  const size = map.width() * map.height();
  const mask = new Uint8Array(size);
  if (me === 0) return mask;
  forEachSeaReachTile(
    map,
    me,
    allTiles(size),
    reach,
    (t) => {
      mask[t] = 255;
    },
    seaSources,
  );

  // Structures keep others more than minDist away (the engine counts one
  // exactly minDist off as too near).
  const min2 = minDist * minDist;
  for (const s of structureTiles) {
    for (let dy = -minDist; dy <= minDist; dy++) {
      for (let dx = -minDist; dx <= minDist; dx++) {
        if (dx * dx + dy * dy > min2) continue;
        const t = map.offset(s, dx, dy);
        if (t >= 0 && map.euclideanDistSquared(t, s) <= min2) mask[t] = 0;
      }
    }
  }
  return mask;
}
