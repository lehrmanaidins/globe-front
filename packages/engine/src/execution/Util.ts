import { GameMap, TileRef } from "@openfront/engine-api/game/GameMap";
import { ReadonlyTileSet } from "@openfront/engine-api/game/ReadViews";
import { euclDistFN } from "@openfront/engine-lib/game/GameMapImpl";
import { Game, Player } from "../game/Game";

export function getSpawnTiles(
  gm: GameMap,
  tile: TileRef,
  requireAllValid: true,
): TileRef[] | null;
export function getSpawnTiles(
  gm: GameMap,
  tile: TileRef,
  requireAllValid?: false,
): TileRef[];
export function getSpawnTiles(
  gm: GameMap,
  tile: TileRef,
  requireAllValid = false,
): TileRef[] | null {
  const spawnTiles = Array.from(gm.bfs(tile, euclDistFN(tile, 4, true)));

  const isInvalid = (t: TileRef) =>
    gm.hasOwner(t) || !gm.isLand(t) || gm.isImpassable(t);

  if (!requireAllValid) {
    return spawnTiles.filter((t) => !isInvalid(t));
  }

  if (spawnTiles.some(isInvalid)) {
    return null;
  }

  return spawnTiles;
}

export function closestTile(
  gm: GameMap,
  refs: Iterable<TileRef>,
  tile: TileRef,
): [TileRef | null, number] {
  let minDistance = Infinity;
  let minRef: TileRef | null = null;
  for (const ref of refs) {
    const distance = gm.manhattanDist(ref, tile);
    if (distance < minDistance) {
      minDistance = distance;
      minRef = ref;
    }
  }
  return [minRef, minDistance];
}

/**
 * Manhattan distance from `tile` to the nearest member of `tiles`, or Infinity
 * when `tiles` is empty. Same value as closestTile()[1] without the sort and
 * copies of closestTwoTiles(); use when only the distance matters.
 */
export function nearestTileDist(
  gm: GameMap,
  tiles: Iterable<TileRef>,
  tile: TileRef,
): number {
  let best = Infinity;
  for (const t of tiles) {
    const d = gm.manhattanDist(t, tile);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Manhattan distance from `tile` to the nearest member of `tiles` when that
 * distance is at most `cap`, otherwise Infinity. Walks Manhattan rings of
 * growing radius around `tile` instead of scanning the whole set, so the
 * cost is O(cap^2) membership checks rather than O(|tiles|) — for "distance
 * to my border, clamped at the spacing constant" that is a few hundred
 * lookups instead of thousands. Exact: a ring is only reached after every
 * closer ring came up empty.
 */
function isTileSetLike(
  tiles: ReadonlyTileSet | Iterable<TileRef>,
): tiles is ReadonlyTileSet {
  return typeof (tiles as ReadonlyTileSet).has === "function";
}

export function nearestTileDistCapped(
  gm: GameMap,
  tiles: ReadonlyTileSet | Iterable<TileRef>,
  tile: TileRef,
  cap: number,
): number {
  if (!isTileSetLike(tiles)) {
    // Plain iterable (tests hand in arrays): fall back to the linear scan.
    const d = nearestTileDist(gm, tiles, tile);
    return d <= cap ? d : Infinity;
  }
  if (tiles.size === 0) return Infinity;
  if (tiles.has(tile)) return 0;
  // Ring offsets from the tile (folded over cube edges on a globe; -1 off a
  // flat map's edge).
  for (let d = 1; d <= cap; d++) {
    for (let dx = -d; dx <= d; dx++) {
      const dy = d - Math.abs(dx);
      const t1 = gm.offset(tile, dx, -dy);
      if (t1 >= 0 && tiles.has(t1)) return d;
      if (dy !== 0) {
        const t2 = gm.offset(tile, dx, dy);
        if (t2 >= 0 && tiles.has(t2)) return d;
      }
    }
  }
  return Infinity;
}

// Above this many tiles a counting sort beats the comparison sort
const COUNTING_SORT_MIN = 1024;

/** Tiles in column order, ties in input order; exported for tests. */
export function sortByColumn(tiles: Iterable<TileRef>, w: number): TileRef[] {
  const arr = Array.from(tiles);
  if (arr.length < COUNTING_SORT_MIN) {
    return arr.sort((a, b) => (a % w) - (b % w));
  }
  const next = new Int32Array(w + 1);
  for (const t of arr) next[(t % w) + 1]++;
  for (let col = 0; col < w; col++) next[col + 1] += next[col];
  const out = new Array<TileRef>(arr.length);
  for (const t of arr) out[next[t % w]++] = t;
  return out;
}

export function closestTwoTiles(
  gm: GameMap,
  x: Iterable<TileRef>,
  y: Iterable<TileRef>,
): { x: TileRef; y: TileRef } | null {
  if (gm.cubeFaceSize() > 0) return closestTwoTilesGlobe(gm, x, y);
  // Coordinates inlined (ref = y * width + x): the sort and the sweep below
  // run over every border tile of both players.
  const w = gm.width();
  const xSorted = sortByColumn(x, w);
  const ySorted = sortByColumn(y, w);

  if (xSorted.length === 0 || ySorted.length === 0) {
    return null;
  }

  let i = 0;
  let j = 0;
  let minDistance = Infinity;
  let result = { x: xSorted[0], y: ySorted[0] };

  while (i < xSorted.length && j < ySorted.length) {
    const currentX = xSorted[i];
    const currentY = ySorted[j];

    const cxX = currentX % w;
    const cyX = currentY % w;
    const distance =
      Math.abs(cxX - cyX) +
      Math.abs(((currentX / w) | 0) - ((currentY / w) | 0));

    if (distance < minDistance) {
      minDistance = distance;
      result = { x: currentX, y: currentY };
    }

    // If we're at the end of X, must move Y forward
    if (i === xSorted.length - 1) {
      j++;
    }
    // If we're at the end of Y, must move X forward
    else if (j === ySorted.length - 1) {
      i++;
    }
    // Otherwise, move whichever pointer has smaller x value
    else if (cxX < cyX) {
      i++;
    } else {
      j++;
    }
  }

  return result;
}

/**
 * closestTwoTiles on a globe, where a sweep by map column means nothing
 * across cube faces: every pair by manhattanDist, thinned to every k-th
 * tile of the larger set past a budget of pairs. First minimum wins.
 */
function closestTwoTilesGlobe(
  gm: GameMap,
  xs: Iterable<TileRef>,
  ys: Iterable<TileRef>,
): { x: TileRef; y: TileRef } | null {
  const a = Array.from(xs);
  const b = Array.from(ys);
  if (a.length === 0 || b.length === 0) return null;
  const budget = 250_000;
  let sa = 1;
  let sb = 1;
  while ((a.length / sa) * (b.length / sb) > budget) {
    if (a.length / sa >= b.length / sb) sa++;
    else sb++;
  }
  let best = Infinity;
  let result = { x: a[0], y: b[0] };
  for (let i = 0; i < a.length; i += sa) {
    for (let j = 0; j < b.length; j += sb) {
      const d = gm.manhattanDist(a[i], b[j]);
      if (d < best) {
        best = d;
        result = { x: a[i], y: b[j] };
      }
    }
  }
  return result;
}

/**
 * Calculates the center of a player's territory using geometric approach.
 * Uses the bounding box center and verifies ownership, falling back to nearest border tile if necessary.
 *
 * @param game - The game instance
 * @param target - The player whose territory center to calculate
 * @returns The tile reference for the territory center, or null if no valid center found
 */
export function calculateTerritoryCenter(
  game: Game,
  target: Player,
): TileRef | null {
  const borderTiles = target.borderTiles();
  if (borderTiles.size === 0) return null;

  // Calculate bounding box center in a single pass through border tiles,
  // measured from one of them (GameMap.delta): on a globe a territory can
  // straddle cube faces that lie apart in the map's x/y.
  let anchor: TileRef = 0;
  for (const tile of borderTiles) {
    anchor = tile;
    break;
  }
  let minX = Infinity,
    maxX = -Infinity;
  let minY = Infinity,
    maxY = -Infinity;

  for (const tile of borderTiles) {
    const d = game.delta(anchor, tile);
    const x = d[0];
    const y = d[1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const centerX = Math.floor((minX + maxX) / 2);
  const centerY = Math.floor((minY + maxY) / 2);

  const centerTile = game.offset(anchor, centerX, centerY);

  // Verify ownership of the center tile
  if (game.owner(centerTile) === target) {
    return centerTile;
  }

  // Fall back to nearest border tile if center is not owned
  let closestTile: TileRef | null = null;
  let closestDistanceSquared = Infinity;

  for (const tile of borderTiles) {
    const d = game.delta(anchor, tile);
    const dx = d[0] - centerX;
    const dy = d[1] - centerY;
    const distSquared = dx * dx + dy * dy;

    if (distSquared < closestDistanceSquared) {
      closestDistanceSquared = distSquared;
      closestTile = tile;
    }
  }

  return closestTile;
}
