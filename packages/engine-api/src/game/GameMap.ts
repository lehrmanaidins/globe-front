import { Cell, TerrainType } from "./GameTypes";
import { ReadonlyTileSet } from "./ReadViews";

export type TileRef = number;

export interface GameMap {
  ref(x: number, y: number): TileRef;
  isValidRef(ref: TileRef): boolean;
  x(ref: TileRef): number;
  y(ref: TileRef): number;
  cell(ref: TileRef): Cell;
  width(): number;
  height(): number;
  numLandTiles(): number;

  isValidCoord(x: number, y: number): boolean;
  // Terrain getters
  isLand(ref: TileRef): boolean;
  isImpassable(ref: TileRef): boolean;
  isOceanShore(ref: TileRef): boolean;
  isOcean(ref: TileRef): boolean;
  isShoreline(ref: TileRef): boolean;
  magnitude(ref: TileRef): number;
  terrainByte(ref: TileRef): number;
  // Terrain setters
  setWater(ref: TileRef): void;
  /** Bumped every time a land tile turns to water; lets callers cache anything derived from water components. */
  waterVersion(): number;
  /** Bumped by every terrain write, whatever it changes. */
  terrainVersion(): number;
  setShorelineBit(ref: TileRef): void;
  clearShorelineBit(ref: TileRef): void;
  setOcean(ref: TileRef): void;
  setMagnitude(ref: TileRef, value: number): void;
  /** Writes the whole terrain byte (the scenario editor's terrain edits). */
  setTerrainByte(ref: TileRef, value: number): void;
  // State getters and setters (mutable)
  ownerID(ref: TileRef): number;
  hasOwner(ref: TileRef): boolean;

  setOwnerID(ref: TileRef, playerId: number): void;
  hasFallout(ref: TileRef): boolean;
  setFallout(ref: TileRef, value: boolean): void;
  isOnEdgeOfMap(ref: TileRef): boolean;
  isBorder(ref: TileRef): boolean;
  neighbors(ref: TileRef): TileRef[];
  // Zero-allocation neighbor iteration (cardinal only), in the same N, S, W, E
  // order as neighbors(). All cardinal-neighbor helpers share this order so
  // they are interchangeable even in order-sensitive simulation code.
  forEachNeighbor(ref: TileRef, callback: (neighbor: TileRef) => void): void;
  // Writes the cardinal neighbors of ref into out (same N, S, W, E order as
  // neighbors()) and returns the count. out must have length >= 4; reuse it
  // across calls to avoid allocation in hot loops.
  neighbors4(ref: TileRef, out: TileRef[]): number;
  neighbors8(ref: TileRef, out: TileRef[]): number;
  // Zero-allocation neighbor iteration including diagonals, in dx-major
  // order: (-1,-1),(-1,0),(-1,1),(0,-1),(0,1),(1,-1),(1,0),(1,1).
  forEachNeighborWithDiag(
    ref: TileRef,
    callback: (neighbor: TileRef) => void,
  ): void;
  isWater(ref: TileRef): boolean;
  isShore(ref: TileRef): boolean;
  cost(ref: TileRef): number;
  terrainType(ref: TileRef): TerrainType;
  forEachTile(fn: (tile: TileRef) => void): void;

  /**
   * The tile (dx, dy) tiles from ref, or -1 off the map. On a globe map the
   * offset is measured in ref's cube face and folds over cube edges, so it
   * is never off the map; use it, not ref(x(t) + dx, ...), for anything
   * spatial.
   */
  offset(ref: TileRef, dx: number, dy: number): TileRef;
  /**
   * Where `to` lies relative to `from` in tiles: [x(to) - x(from),
   * y(to) - y(from)] on a flat map; on a globe, measured in from's cube face
   * with to's face unfolded next to it. The pair is reused by the next call:
   * read it at once.
   */
  delta(from: TileRef, to: TileRef): readonly [number, number];
  /** Tiles along a cube face's side on a globe map; 0 on a flat map. */
  cubeFaceSize(): number;
  /**
   * Whether some neighbour of the tile is not the flat grid's: a tile on the
   * outer ring of a globe's cube face (or void). Always false on a flat map.
   * Code that steps with ref +- 1 / +- width checks it to fold correctly.
   */
  isFaceEdge(ref: TileRef): boolean;

  manhattanDist(c1: TileRef, c2: TileRef): number;
  euclideanDistSquared(c1: TileRef, c2: TileRef): number;
  circleSearch(
    tile: TileRef,
    radius: number,
    filter?: (tile: TileRef, d2: number) => boolean,
  ): Set<TileRef>;
  bfsSearch(
    tile: TileRef,
    filter: (gm: GameMap, tile: TileRef) => boolean,
    onVisit?: (tile: TileRef) => boolean | void,
  ): boolean;
  bfs(
    tile: TileRef,
    filter: (gm: GameMap, tile: TileRef) => boolean,
  ): ReadonlyTileSet;

  /**
   * Returns the packed per-tile state as an unsigned 16-bit value (`0..65535`).
   *
   * Backed by a `Uint16Array` in `GameMapImpl`, so callers must treat this as `uint16`.
   */
  tileState(tile: TileRef): number;

  /**
   * Applies a packed per-tile state value.
   *
   * `state` must be an unsigned 16-bit value (`0..65535`). Implementations may
   * store this in a `Uint16Array` and will truncate higher bits if provided.
   *
   * Returns `true` when the terrain byte changed (land/water/shoreline/magnitude).
   */
  updateTile(tile: TileRef, state: number): boolean;

  /**
   * Direct access to the per-tile state buffer for zero-copy consumers
   * (e.g. WebGL renderer uploading to a R16UI texture).
   *
   * The returned array is a live reference — it is mutated by `updateTile()`
   * each tick. Callers must not write to it.
   *
   * The bit layout of each `uint16` matches the renderer's tile state:
   *   bits  0-11: ownerID
   *   bit   13:  fallout
   *   bit   14:  defense bonus
   */
  tileStateBuffer(): Uint16Array;

  numTilesWithFallout(): number;
}
