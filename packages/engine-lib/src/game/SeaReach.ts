import type { TileRef } from "@openfront/engine-api/game/GameMap";

/** What sea reach reads of the map (the engine's map and the client's GameView both have it). */
export interface SeaReachMap {
  ownerID(ref: TileRef): number;
  isWater(ref: TileRef): boolean;
  isImpassable(ref: TileRef): boolean;
  forEachNeighbor(ref: TileRef, callback: (neighbor: TileRef) => void): void;
  offset(ref: TileRef, dx: number, dy: number): TileRef;
}

/** Cost of a straight and a diagonal step: 7/5 is close to √2, so reach is nearly round. */
const STEP = 5;
const DIAG = 7;

const DIRS: readonly (readonly [number, number])[] = [
  [0, -1],
  [0, 1],
  [-1, 0],
  [1, 0],
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1],
];

function sailable(map: SeaReachMap, t: TileRef): boolean {
  return t >= 0 && map.isWater(t) && !map.isImpassable(t);
}

/** Land of `me` that touches water: where a sea structure's reach is measured from. */
export function isOwnCoast(map: SeaReachMap, me: number, t: TileRef): boolean {
  if (map.ownerID(t) !== me || map.isWater(t)) return false;
  let coast = false;
  map.forEachNeighbor(t, (n) => {
    if (sailable(map, n)) coast = true;
  });
  return coast;
}

/**
 * The water a player's sea structures (oil rigs, hydrophones) may stand on:
 * every tile within `reach` tiles of the player's own coast, measured over
 * water, so it never reaches round or across anyone else's land. `visit` gets
 * each such tile once, nearest first.
 *
 * Only coast tiles among `candidates` are sources (pass all tiles, or the
 * ones near where you look: a source more than `reach` tiles away in any
 * axis can't reach a tile). The distance is an exact shortest path on
 * 8-connected water with steps costing 5 and 7 (no cutting between two land
 * tiles that meet at a corner), so the result doesn't depend on the order
 * tiles are seen in.
 *
 * `seaSources` are more water tiles reach is measured from, as if they were
 * coast: the player's own oil rigs, so rigs chain further out to sea.
 */
export function forEachSeaReachTile(
  map: SeaReachMap,
  me: number,
  candidates: Iterable<TileRef>,
  reach: number,
  visit: (tile: TileRef) => void,
  seaSources: Iterable<TileRef> = [],
): void {
  if (me === 0 || reach <= 0) return;
  const limit = reach * STEP;
  const dist = new Map<TileRef, number>();
  // Bucket queue: costs are small integers bounded by `limit`.
  const buckets: TileRef[][] = [];
  const push = (t: TileRef, d: number) => {
    (buckets[d] ??= []).push(t);
  };

  for (const t of candidates) {
    if (dist.has(t) || !isOwnCoast(map, me, t)) continue;
    dist.set(t, 0);
    push(t, 0);
  }
  for (const t of seaSources) {
    if (dist.has(t) || !sailable(map, t)) continue;
    dist.set(t, 0);
    push(t, 0);
  }

  for (let d = 0; d <= limit; d++) {
    const bucket = buckets[d];
    if (bucket === undefined) continue;
    for (let i = 0; i < bucket.length; i++) {
      const t = bucket[i];
      if (dist.get(t) !== d) continue; // reached cheaper since
      if (d > 0) visit(t);
      for (const [dx, dy] of DIRS) {
        const n = map.offset(t, dx, dy);
        if (!sailable(map, n)) continue;
        let cost = STEP;
        if (dx !== 0 && dy !== 0) {
          // A diagonal step needs water beside it on at least one side.
          if (
            !sailable(map, map.offset(t, dx, 0)) &&
            !sailable(map, map.offset(t, 0, dy))
          ) {
            continue;
          }
          cost = DIAG;
        }
        const nd = d + cost;
        if (nd > limit) continue;
        const cur = dist.get(n);
        if (cur !== undefined && cur <= nd) continue;
        dist.set(n, nd);
        push(n, nd);
      }
    }
    buckets[d] = [];
  }
}
