import { authoredTerrain } from "@openfront/engine-api/EditorCommands";
import { GameMap, TileRef } from "@openfront/engine-api/game/GameMap";
import { CubeTopology } from "@openfront/engine-lib/game/CubeTopology";
import { GameMapImpl } from "@openfront/engine-lib/game/GameMapImpl";
import { deriveTerrain } from "@openfront/engine-lib/mapgen/DeriveTerrain";
import {
  countLandTiles,
  downscaledTile,
  downscaleTerrain,
  terrainKind,
} from "@openfront/engine-lib/mapgen/TerrainBytes";
import {
  SnapshotError,
  snapshotType,
  zBytes,
  zInt,
  zTiles,
  zU16Array,
} from "@openfront/engine-lib/snapshot/SnapshotType";
import { z } from "zod";
import {
  AbstractGraph,
  AbstractGraphBuilder,
} from "../pathfinding/algorithms/AbstractGraph";
import { AStarWaterHierarchical } from "../pathfinding/algorithms/AStar.WaterHierarchical";
import { BFSGrid } from "../pathfinding/algorithms/BFS.Grid";
import { ConnectedComponents } from "../pathfinding/algorithms/ConnectedComponents";
import { PathFinder } from "../pathfinding/types";
import { DebugSpan } from "../utilities/DebugSpan";

const WATER_GRAPH_REBUILD_INTERVAL = 20;

// Max BFS hops from a coastline that can affect a magnitude value:
// magnitude = ceil(dist / 2) capped at 31, so 62 hops.
const MAX_MAG_DIST = 62;

// Direct terrain-byte masks, mirroring GameMapImpl's private constants
// (bit 7 = land, low 5 bits = magnitude, magnitude 31 on land = impassable).
// The magnitude BFS reads terrain bytes directly because method calls
// dominate its cost on large maps (same precedent as
// ConnectedComponents.premarkLandTilesDirect).
const TERRAIN_LAND_MASK = 0x80;
const TERRAIN_MAG_MASK = 0x1f;
const IMPASSABLE_MAG = 31;
const TERRAIN_SHORELINE_BIT = 0x40;
// The map generator's depth for water next to impassable terrain (packed).
const IMPASSABLE_NEIGHBOR_MAG = 10;

interface CraterBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export class WaterManager {
  private _miniWaterGraph: AbstractGraph | null = null;
  private _miniWaterHPA: AStarWaterHierarchical | null = null;
  // Persistent minimap water components, updated incrementally as nukes
  // convert land→water (components only grow/merge, never split), so
  // graph rebuilds skip the full-minimap flood fill.
  private _miniWaterCC: ConnectedComponents | null = null;
  // Reusable minimap-sized BFS scratch for graph rebuilds (~20MB on
  // large maps — allocated once instead of per rebuild).
  private _builderBFS: BFSGrid | null = null;
  private _waterGraphVersion: number = 0;
  private _waterGraphDirty: boolean = false;
  private _waterGraphLastRebuildTick: number = 0;

  private _dirtyMiniTiles: Set<TileRef> = new Set();

  // Reusable stamp-based distance tracking for magnitude BFS (avoids allocation per nuke)
  private _waterDistArr: Uint16Array | null = null;
  private _waterStampArr: Uint16Array | null = null;
  private _waterStamp: number = 0;

  // Separate stamp arrays for minimap magnitude BFS (runs after full-map BFS)
  private _miniDistArr: Uint16Array | null = null;
  private _miniStampArr: Uint16Array | null = null;
  private _miniStamp: number = 0;

  constructor(
    private map: GameMap,
    private miniMap: GameMap,
    private disableNavMesh: boolean,
  ) {
    if (!disableNavMesh) {
      this._miniWaterCC = new ConnectedComponents(miniMap);
      this._miniWaterCC.initialize();
      this._builderBFS = new BFSGrid(miniMap.width() * miniMap.height());
      const graphBuilder = new AbstractGraphBuilder(
        miniMap,
        AbstractGraphBuilder.CLUSTER_SIZE,
        undefined,
        undefined,
        this._miniWaterCC,
        this._builderBFS,
      );
      this._miniWaterGraph = graphBuilder.build();
      this._miniWaterHPA = new AStarWaterHierarchical(
        miniMap,
        this._miniWaterGraph,
        { cachePaths: true },
      );
    }
  }

  snapshot(): WaterManagerState {
    return {
      waterGraphVersion: this._waterGraphVersion,
      waterGraphDirty: this._waterGraphDirty,
      waterGraphLastRebuildTick: this._waterGraphLastRebuildTick,
      dirtyMiniTiles: Uint32Array.from(this._dirtyMiniTiles),
      // Components only diverge from a fresh labeling of the (restored)
      // minimap once water has been added; skip the arrays until then.
      components:
        this.miniMap.waterVersion() > 0
          ? (this._miniWaterCC?.snapshot() ?? null)
          : null,
    };
  }

  /**
   * Applies a snapshot to a manager just constructed on the restored maps.
   *
   * The water graph is rebuilt from the restored components rather than
   * stored. While the graph is dirty (up to WATER_GRAPH_REBUILD_INTERVAL
   * ticks after a terrain edit) the live game still routes on the stale graph,
   * which a restore cannot reproduce.
   */
  restoreSnapshot(s: WaterManagerState): void {
    this._waterGraphVersion = s.waterGraphVersion;
    this._waterGraphDirty = s.waterGraphDirty;
    this._waterGraphLastRebuildTick = s.waterGraphLastRebuildTick;
    // zTiles checks refs against the full map; these are minimap tiles.
    const miniTiles = this.miniMap.width() * this.miniMap.height();
    if (s.dirtyMiniTiles.some((t) => t >= miniTiles)) {
      throw new SnapshotError("dirty minimap tile is off the minimap");
    }
    this._dirtyMiniTiles = new Set(s.dirtyMiniTiles);
    if (s.components !== null && this._miniWaterCC !== null) {
      this._miniWaterCC.restoreSnapshot(s.components);
      this._miniWaterGraph = new AbstractGraphBuilder(
        this.miniMap,
        AbstractGraphBuilder.CLUSTER_SIZE,
        undefined,
        undefined,
        this._miniWaterCC,
        this._builderBFS ?? undefined,
      ).build();
      this._miniWaterHPA?.setGraph(this._miniWaterGraph);
    }
  }

  /**
   * The throttled water graph rebuild. Returns tiles whose terrain changed
   * (for recording): none, as terrain only changes through editTerrain.
   */
  tick(currentTick: number): TileRef[] {
    const changedTiles: TileRef[] = [];

    // Throttled water graph rebuild: at most once every 20 ticks
    if (
      this._waterGraphDirty &&
      !this.disableNavMesh &&
      currentTick - this._waterGraphLastRebuildTick >=
        WATER_GRAPH_REBUILD_INTERVAL
    ) {
      this._waterGraphDirty = false;
      this._waterGraphLastRebuildTick = currentTick;
      DebugSpan.start("WaterManager:rebuildWaterGraph");
      const graphBuilder = new AbstractGraphBuilder(
        this.miniMap,
        AbstractGraphBuilder.CLUSTER_SIZE,
        this._miniWaterGraph ?? undefined,
        this._dirtyMiniTiles.size > 0 ? this._dirtyMiniTiles : undefined,
        this._miniWaterCC ?? undefined,
        this._builderBFS ?? undefined,
      );
      this._miniWaterGraph = graphBuilder.build();
      this._dirtyMiniTiles.clear();
      DebugSpan.start("hpa");
      if (this._miniWaterHPA) {
        // Reuse map-sized scratch buffers; only swap the graph
        this._miniWaterHPA.setGraph(this._miniWaterGraph);
      } else {
        this._miniWaterHPA = new AStarWaterHierarchical(
          this.miniMap,
          this._miniWaterGraph,
          { cachePaths: true },
        );
      }
      DebugSpan.end("hpa");
      DebugSpan.end("WaterManager:rebuildWaterGraph");
      this._waterGraphVersion++;
    }

    return changedTiles;
  }

  waterGraphVersion(): number {
    return this._waterGraphVersion;
  }

  miniWaterHPA(): PathFinder<number> | null {
    return this._miniWaterHPA;
  }

  miniWaterGraph(): AbstractGraph | null {
    return this._miniWaterGraph;
  }

  getWaterComponent(tile: TileRef): number | null {
    // Permissive fallback for tests with disableNavMesh
    if (!this._miniWaterGraph) return 0;

    const miniX = Math.floor(this.map.x(tile) / 2);
    const miniY = Math.floor(this.map.y(tile) / 2);
    const miniTile = this.miniMap.ref(miniX, miniY);

    if (this.miniMap.isWater(miniTile)) {
      return this._miniWaterGraph.getComponentId(miniTile);
    }

    // Shore tile: find water neighbor (expand search for minimap resolution loss)
    for (const n of this.miniMap.neighbors(miniTile)) {
      if (this.miniMap.isWater(n)) {
        return this._miniWaterGraph.getComponentId(n);
      }
    }

    // Extended search: check 2-hop neighbors for narrow straits
    for (const n of this.miniMap.neighbors(miniTile)) {
      for (const n2 of this.miniMap.neighbors(n)) {
        if (this.miniMap.isWater(n2)) {
          return this._miniWaterGraph.getComponentId(n2);
        }
      }
    }
    return null;
  }

  hasWaterComponent(tile: TileRef, component: number): boolean {
    // Permissive fallback for tests with disableNavMesh
    if (!this._miniWaterGraph) return true;

    const miniX = Math.floor(this.map.x(tile) / 2);
    const miniY = Math.floor(this.map.y(tile) / 2);
    const miniTile = this.miniMap.ref(miniX, miniY);

    // Check miniTile itself (shore in full map may be water in minimap)
    if (
      this.miniMap.isWater(miniTile) &&
      this._miniWaterGraph.getComponentId(miniTile) === component
    ) {
      return true;
    }

    // Check neighbors
    for (const n of this.miniMap.neighbors(miniTile)) {
      if (
        this.miniMap.isWater(n) &&
        this._miniWaterGraph.getComponentId(n) === component
      ) {
        return true;
      }
    }

    // Extended search: check 2-hop neighbors for narrow straits
    for (const n of this.miniMap.neighbors(miniTile)) {
      for (const n2 of this.miniMap.neighbors(n)) {
        if (
          this.miniMap.isWater(n2) &&
          this._miniWaterGraph.getComponentId(n2) === component
        ) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Returns the approximate number of water tiles in the component
   * containing `tile`, or null if the tile has no water component.
   *
   * The underlying ConnectedComponents are computed on the 2× downsampled
   * minimap, so each minimap tile represents up to 4 full-map tiles.  We
   * multiply by 4 to give callers a value in full-map-tile units.
   */
  getWaterComponentSize(tile: TileRef): number | null {
    const componentId = this.getWaterComponent(tile);
    if (componentId === null) return null;
    if (!this._miniWaterGraph) return 0;
    return this._miniWaterGraph.getComponentSize(componentId) * 4;
  }

  /**
   * The scenario editor's terrain edit (docs/ScenarioEditor.md, "Terrain").
   * Writes the authored part of each tile's terrain byte, `terrain[i]` for
   * `tiles[i]` (water 0, land 0x80 | elevation, impassable 0x9f), and
   * repairs what the map generator derives from it around the tiles: the
   * shoreline bits, the water depth, and the minimap tiles above them, with
   * the generator's rules.
   *
   * What needs the whole map waits for endTerrainEdit(): new water has no
   * ocean bit, a water body with no coast gets depth 31 instead of the
   * generator's, and the water components and graph are not updated.
   * Returns the full-map tiles whose terrain changed.
   */
  editTerrain(
    tiles: readonly TileRef[],
    terrain: readonly number[],
  ): TileRef[] {
    const map = this.map;
    const changed = new Set<TileRef>();
    const edited: TileRef[] = [];
    const kindChanged = new Set<TileRef>();
    for (let i = 0; i < tiles.length; i++) {
      if (writeAuthored(map, tiles[i], terrain[i], kindChanged)) {
        edited.push(tiles[i]);
        changed.add(tiles[i]);
      }
    }
    if (edited.length === 0) return [];
    this.repairAround(map, edited, kindChanged, false, changed);

    const mini = this.miniMap;
    const miniEdited: TileRef[] = [];
    const miniKindChanged = new Set<TileRef>();
    for (const tile of edited) {
      const mx = map.x(tile) >> 1;
      const my = map.y(tile) >> 1;
      if (!mini.isValidCoord(mx, my)) continue;
      const miniTile = mini.ref(mx, my);
      const value = downscaledTile(terrainOf(map), map.width(), mx, my);
      if (writeAuthored(mini, miniTile, value, miniKindChanged)) {
        miniEdited.push(miniTile);
      }
    }
    if (miniEdited.length > 0) {
      this.repairAround(mini, miniEdited, miniKindChanged, true, null);
    }
    return [...changed];
  }

  /**
   * Ends a run of editTerrain() calls. Derives every tile's terrain byte
   * from its authored part again, on both maps, as the map generator does:
   * this sets the ocean bit and the depth of water bodies with no coast,
   * which editTerrain() leaves. The minimap is downscaled from the full map
   * again first, so it depends on the full map alone, not on which tiles
   * were edited: a stock map's minimap had small islands and lakes removed
   * that editTerrain() would otherwise restore only where it was painted.
   * The water components and graph wait for rebuildWaterGraph(). Returns
   * the full-map tiles whose terrain changed.
   */
  endTerrainEdit(): TileRef[] {
    DebugSpan.start("WaterManager:endTerrainEdit");
    const changed: TileRef[] = [];
    this.deriveTerrain(this.map, null, changed);
    const mini = this.miniMap;
    const miniTerrain = terrainOf(mini);
    const terrain = terrainOf(this.map);
    const w = this.map.width();
    for (let my = 0, t = 0; my < mini.height(); my++) {
      for (let mx = 0; mx < mini.width(); mx++, t++) {
        const value = downscaledTile(terrain, w, mx, my);
        if (authoredTerrain(miniTerrain[t]) !== value) {
          mini.setTerrainByte(t, value);
        }
      }
    }
    this.deriveTerrain(mini, this.map, null);
    DebugSpan.end("WaterManager:endTerrainEdit");
    return changed;
  }

  /**
   * The map generator's map16x: the minimap downscaled by the minimap's
   * rule and derived, with no small islands removed, as the generator makes
   * it from map4x. For the scenario editor's export, after endTerrainEdit()
   * has derived the minimap.
   */
  downscaleMiniMap(): GameMap {
    const mini = this.miniMap;
    const w = mini.width() >> 1;
    const h = mini.height() >> 1;
    const terrain = downscaleTerrain(
      terrainOf(mini),
      mini.width(),
      mini.height(),
    );
    const face = mini.cubeFaceSize() / 2;
    deriveTerrain(terrain, w, h, {
      source: { terrain: terrainOf(mini), width: mini.width() },
      cube: face > 0 ? new CubeTopology(face) : undefined,
    });
    return new GameMapImpl(w, h, terrain, countLandTiles(terrain), face);
  }

  /**
   * Labels the water components and builds the water graph afresh, as game
   * load does, after terrain edits: an edit can split a body of water,
   * which the water nukes' incremental updates never have to handle. The
   * scenario editor runs this before test play rather than at each
   * stroke's end: on the largest map it costs about as much as the game's
   * load (docs/ScenarioEditor.md, "Terrain").
   */
  rebuildWaterGraph(): void {
    DebugSpan.start("WaterManager:rebuildWaterGraphFully");
    if (this._miniWaterCC !== null) {
      this._miniWaterCC.initialize();
      this._miniWaterGraph = new AbstractGraphBuilder(
        this.miniMap,
        AbstractGraphBuilder.CLUSTER_SIZE,
        undefined,
        undefined,
        this._miniWaterCC,
        this._builderBFS ?? undefined,
      ).build();
      this._miniWaterHPA?.setGraph(this._miniWaterGraph);
    }
    this._waterGraphDirty = false;
    this._dirtyMiniTiles.clear();
    this._waterGraphVersion++;
    DebugSpan.end("WaterManager:rebuildWaterGraphFully");
  }

  /**
   * After editTerrain() wrote `edited`: fixes the shoreline bits of the
   * edited tiles and the neighbours of those that changed kind, and the
   * water depth around the latter.
   */
  private repairAround(
    map: GameMap,
    edited: TileRef[],
    kindChanged: Set<TileRef>,
    mini: boolean,
    changed: Set<TileRef> | null,
  ): void {
    const w = map.width();
    const terrain = terrainOf(map);
    const check = new Set<TileRef>(edited);
    const nb: TileRef[] = [0, 0, 0, 0];
    for (const tile of kindChanged) {
      const k = map.neighbors4(tile, nb);
      for (let i = 0; i < k; i++) check.add(nb[i]);
    }
    for (const tile of check) {
      const b = terrain[tile];
      const value = isShorelineTile(map, terrain, tile, nb)
        ? b | TERRAIN_SHORELINE_BIT
        : b & ~TERRAIN_SHORELINE_BIT;
      if (value !== b) {
        map.setTerrainByte(tile, value);
        changed?.add(tile);
      }
    }
    if (kindChanged.size === 0) return;
    const { stampArr, distArr } = this.magnitudeScratch(mini);
    for (const g of this.computeCraterGroups(kindChanged, w, MAX_MAG_DIST)) {
      this.recomputeMagnitudesInBox(
        map,
        g,
        stampArr,
        distArr,
        mini ? this.bumpMiniStamp() : this.bumpFullMapStamp(),
        true,
        changed,
        true,
      );
    }
  }

  /**
   * deriveTerrain (mapgen/DeriveTerrain) on `map`, through setTerrainByte.
   * `source` is the map `map` was downscaled from, if any.
   */
  private deriveTerrain(
    map: GameMap,
    source: GameMap | null,
    changed: TileRef[] | null,
  ): void {
    deriveTerrain(terrainOf(map), map.width(), map.height(), {
      source:
        source === null
          ? undefined
          : { terrain: terrainOf(source), width: source.width() },
      dist: this.magnitudeScratch(source !== null).distArr,
      cube: cubeOf(map),
      set: (tile, value) => {
        map.setTerrainByte(tile, value);
        changed?.push(tile);
      },
    });
  }

  private magnitudeScratch(mini: boolean): {
    stampArr: Uint16Array;
    distArr: Uint16Array;
  } {
    const map = mini ? this.miniMap : this.map;
    const total = map.width() * map.height();
    if (mini) {
      if (!this._miniDistArr || this._miniDistArr.length !== total) {
        this._miniDistArr = new Uint16Array(total);
        this._miniStampArr = new Uint16Array(total);
        this._miniStamp = 0;
      }
      return { stampArr: this._miniStampArr!, distArr: this._miniDistArr };
    }
    if (!this._waterDistArr || this._waterDistArr.length !== total) {
      this._waterDistArr = new Uint16Array(total);
      this._waterStampArr = new Uint16Array(total);
      this._waterStamp = 0;
    }
    return { stampArr: this._waterStampArr!, distArr: this._waterDistArr };
  }

  private bumpFullMapStamp(): number {
    this._waterStamp++;
    if (this._waterStamp >= 0xffff) {
      this._waterStampArr!.fill(0);
      this._waterStamp = 1;
    }
    return this._waterStamp;
  }

  private bumpMiniStamp(): number {
    this._miniStamp++;
    if (this._miniStamp >= 0xffff) {
      this._miniStampArr!.fill(0);
      this._miniStamp = 1;
    }
    return this._miniStamp;
  }

  /**
   * Group converted tiles into spatially separate crater clusters.
   *
   * Tiles are bucketed into coarse cells of maxMagDist, adjacent occupied
   * cells are unioned into groups, and groups are then merged whenever
   * merging shrinks the total BFS work (union box area smaller than the
   * separate box areas combined).  Far-apart simultaneous nukes therefore
   * keep small independent BFS boxes, while dense clusters collapse into
   * one box instead of overlapping duplicates.
   *
   * Correctness does not depend on the grouping: each group's BFS seeds
   * every coastline inside its own seed box, so overlapping boxes only
   * duplicate work, never change results.
   */
  private computeCraterGroups(
    converted: Set<TileRef>,
    w: number,
    maxMagDist: number,
  ): CraterBounds[] {
    const cellSize = maxMagDist;
    const cellsX = Math.ceil(w / cellSize);

    // Bucket tiles into coarse cells, tracking per-cell crater bounds
    const cells = new Map<number, CraterBounds>();
    for (const tile of converted) {
      const tx = tile % w;
      const ty = (tile - tx) / w;
      const key =
        Math.floor(ty / cellSize) * cellsX + Math.floor(tx / cellSize);
      const b = cells.get(key);
      if (b === undefined) {
        cells.set(key, { minX: tx, maxX: tx, minY: ty, maxY: ty });
      } else {
        if (tx < b.minX) b.minX = tx;
        if (tx > b.maxX) b.maxX = tx;
        if (ty < b.minY) b.minY = ty;
        if (ty > b.maxY) b.maxY = ty;
      }
    }

    // Union-find over occupied cells; adjacent cells (8-neighborhood)
    // belong to the same crater cluster.
    const parent = new Map<number, number>();
    for (const key of cells.keys()) parent.set(key, key);
    const find = (k: number): number => {
      let root = k;
      while (parent.get(root)! !== root) root = parent.get(root)!;
      let cur = k;
      while (parent.get(cur)! !== root) {
        const next = parent.get(cur)!;
        parent.set(cur, root);
        cur = next;
      }
      return root;
    };
    for (const key of cells.keys()) {
      const cx = key % cellsX;
      const cy = (key - cx) / cellsX;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || nx >= cellsX || ny < 0) continue;
          const nk = ny * cellsX + nx;
          if (!cells.has(nk)) continue;
          const ra = find(key);
          const rb = find(nk);
          if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
        }
      }
    }

    // Merge cell bounds per root (Map iteration order is deterministic)
    const byRoot = new Map<number, CraterBounds>();
    for (const [key, b] of cells) {
      const root = find(key);
      const g = byRoot.get(root);
      if (g === undefined) {
        byRoot.set(root, { ...b });
      } else {
        if (b.minX < g.minX) g.minX = b.minX;
        if (b.maxX > g.maxX) g.maxX = b.maxX;
        if (b.minY < g.minY) g.minY = b.minY;
        if (b.maxY > g.maxY) g.maxY = b.maxY;
      }
    }
    const groups = [...byRoot.values()];

    // Greedily merge groups when the merged seed box is cheaper to
    // process than the two separate (possibly overlapping) seed boxes.
    const pad = 4 * maxMagDist; // seed box adds 2*maxMagDist on each side
    const boxArea = (g: CraterBounds): number =>
      (g.maxX - g.minX + pad) * (g.maxY - g.minY + pad);
    let merged = true;
    while (merged) {
      merged = false;
      for (let i = 0; i < groups.length && !merged; i++) {
        for (let j = i + 1; j < groups.length; j++) {
          const a = groups[i];
          const b = groups[j];
          const union: CraterBounds = {
            minX: Math.min(a.minX, b.minX),
            maxX: Math.max(a.maxX, b.maxX),
            minY: Math.min(a.minY, b.minY),
            maxY: Math.max(a.maxY, b.maxY),
          };
          if (boxArea(union) < boxArea(a) + boxArea(b)) {
            groups[i] = union;
            groups.splice(j, 1);
            merged = true;
            break;
          }
        }
      }
    }
    return groups;
  }

  /**
   * Recompute water magnitudes (ceil(dist_to_nearest_coast / 2), capped
   * at 31) for all water tiles within MAX_MAG_DIST of the crater bounds.
   *
   * Dirty box (±MAX_MAG_DIST from crater bounds): the region where
   * magnitudes may have changed.  Only tiles here get updated.
   *
   * Seed box (±2*MAX_MAG_DIST from crater bounds): coastlines here are
   * seeded for BFS.  This ensures that every coastline that could be
   * nearest to a dirty-box tile is included (a dirty-box tile is at most
   * MAX_MAG_DIST from the crater, and the nearest coast is at most
   * MAX_MAG_DIST from the tile, so the coast is at most 2*MAX_MAG_DIST
   * from the crater).  The BFS runs WITHOUT convergence inside the seed
   * box so that wavefronts from distant coastlines correctly reach the
   * dirty box, and is clipped at the seed box boundary for performance.
   *
   * Reads terrain bytes directly — these loops dominate finalize cost on
   * large maps.
   *
   * @param passableCoastOnly When true, impassable terrain is void (like
   *   the map edge), so water tiles adjacent only to impassable terrain
   *   are NOT coastline — they stay uniformly deep with no gradient.
   *   (Used on the full map; the minimap counts any land as coastline.)
   * @param changed When set, tiles whose magnitude changed are recorded
   *   for client updates.
   * @param impassableNeighborDepth When true, water next to impassable
   *   terrain gets the map generator's fixed depth instead (editor edits).
   */
  private recomputeMagnitudesInBox(
    map: GameMap,
    bounds: CraterBounds,
    stampArr: Uint16Array,
    distArr: Uint16Array,
    stamp: number,
    passableCoastOnly: boolean,
    changed: Set<TileRef> | null,
    impassableNeighborDepth = false,
  ): void {
    const w = map.width();
    const h = map.height();
    // Direct terrain access, same precedent as ConnectedComponents
    const terrain = (map as unknown as { terrain: Uint8Array }).terrain;

    // Dirty box: tiles whose magnitude may need updating.
    const dMinX = Math.max(0, bounds.minX - MAX_MAG_DIST);
    const dMaxX = Math.min(w - 1, bounds.maxX + MAX_MAG_DIST);
    const dMinY = Math.max(0, bounds.minY - MAX_MAG_DIST);
    const dMaxY = Math.min(h - 1, bounds.maxY + MAX_MAG_DIST);
    // Seed box: coastlines here are seeded; BFS is clipped here.
    const sMinX = Math.max(0, bounds.minX - MAX_MAG_DIST * 2);
    const sMaxX = Math.min(w - 1, bounds.maxX + MAX_MAG_DIST * 2);
    const sMinY = Math.max(0, bounds.minY - MAX_MAG_DIST * 2);
    const sMaxY = Math.min(h - 1, bounds.maxY + MAX_MAG_DIST * 2);

    const isCoastByte = (b: number): boolean =>
      (b & TERRAIN_LAND_MASK) !== 0 &&
      (!passableCoastOnly || (b & TERRAIN_MAG_MASK) !== IMPASSABLE_MAG);

    // Seed from coastline water tiles inside the seed box.
    const queue: TileRef[] = [];
    for (let y = sMinY; y <= sMaxY; y++) {
      const rowStart = y * w;
      for (let x = sMinX; x <= sMaxX; x++) {
        const tile = (rowStart + x) as TileRef;
        if ((terrain[tile] & TERRAIN_LAND_MASK) !== 0) continue;
        if (stampArr[tile] === stamp) continue;
        const isCoast =
          (y > 0 && isCoastByte(terrain[tile - w])) ||
          (y < h - 1 && isCoastByte(terrain[tile + w])) ||
          (x > 0 && isCoastByte(terrain[tile - 1])) ||
          (x < w - 1 && isCoastByte(terrain[tile + 1]));
        if (isCoast) {
          stampArr[tile] = stamp;
          distArr[tile] = 0;
          queue.push(tile);
        }
      }
    }

    // BFS outward through water, clipped to the seed box. It stops at
    // MAX_MAG_DIST, from where the depth is 31 either way, so the distance
    // fits distArr however far the water runs.
    let head = 0;
    while (head < queue.length) {
      const tile = queue[head++];
      if (distArr[tile] >= MAX_MAG_DIST) continue;
      const nextDist = distArr[tile] + 1;
      const x = tile % w;
      const y = (tile - x) / w;
      if (y > sMinY) {
        const n = tile - w;
        if ((terrain[n] & TERRAIN_LAND_MASK) === 0 && stampArr[n] !== stamp) {
          stampArr[n] = stamp;
          distArr[n] = nextDist;
          queue.push(n as TileRef);
        }
      }
      if (y < sMaxY) {
        const n = tile + w;
        if ((terrain[n] & TERRAIN_LAND_MASK) === 0 && stampArr[n] !== stamp) {
          stampArr[n] = stamp;
          distArr[n] = nextDist;
          queue.push(n as TileRef);
        }
      }
      if (x > sMinX) {
        const n = tile - 1;
        if ((terrain[n] & TERRAIN_LAND_MASK) === 0 && stampArr[n] !== stamp) {
          stampArr[n] = stamp;
          distArr[n] = nextDist;
          queue.push(n as TileRef);
        }
      }
      if (x < sMaxX) {
        const n = tile + 1;
        if ((terrain[n] & TERRAIN_LAND_MASK) === 0 && stampArr[n] !== stamp) {
          stampArr[n] = stamp;
          distArr[n] = nextDist;
          queue.push(n as TileRef);
        }
      }
    }

    // Update magnitudes only for dirty-box tiles.
    for (let y = dMinY; y <= dMaxY; y++) {
      const rowStart = y * w;
      for (let x = dMinX; x <= dMaxX; x++) {
        const tile = (rowStart + x) as TileRef;
        const b = terrain[tile];
        if ((b & TERRAIN_LAND_MASK) !== 0) continue;
        // Reached by BFS → magnitude from distance; unreached → nearest
        // coast is >MAX_MAG_DIST away → deep water (31).
        const newMag =
          impassableNeighborDepth && touchesImpassable(map, terrain, tile)
            ? IMPASSABLE_NEIGHBOR_MAG
            : stampArr[tile] === stamp
              ? Math.min(Math.ceil(distArr[tile] / 2), 31)
              : 31;
        if ((b & TERRAIN_MAG_MASK) !== newMag) {
          map.setMagnitude(tile, newMag);
          changed?.add(tile);
        }
      }
    }
  }
}

function terrainOf(map: GameMap): Uint8Array {
  // Direct terrain access, same precedent as ConnectedComponents
  return (map as unknown as { terrain: Uint8Array }).terrain;
}

/**
 * Writes the authored byte `value` to the tile, clearing what is derived
 * from it, unless the tile has it already. Returns whether it wrote.
 */
function writeAuthored(
  map: GameMap,
  tile: TileRef,
  value: number,
  kindChanged: Set<TileRef>,
): boolean {
  const b = map.terrainByte(tile);
  if (authoredTerrain(b) === value) return false;
  if (terrainKind(b) !== terrainKind(value)) kindChanged.add(tile);
  map.setTerrainByte(tile, value);
  return true;
}

/**
 * The map generator's shoreline rule: land next to water, or water next to
 * passable land. Impassable terrain is never shoreline. `nb` is a scratch
 * of at least four.
 */
function isShorelineTile(
  map: GameMap,
  terrain: Uint8Array,
  tile: number,
  nb: TileRef[],
): boolean {
  const kind = terrainKind(terrain[tile]);
  if (kind === 2) return false;
  const coast = kind === 0 ? 1 : 0;
  const k = map.neighbors4(tile, nb);
  for (let i = 0; i < k; i++) {
    if (terrainKind(terrain[nb[i]]) === coast) return true;
  }
  return false;
}

const touchScratch: TileRef[] = [0, 0, 0, 0];

function touchesImpassable(
  map: GameMap,
  terrain: Uint8Array,
  tile: number,
): boolean {
  const k = map.neighbors4(tile, touchScratch);
  for (let i = 0; i < k; i++) {
    if (terrainKind(terrain[touchScratch[i]]) === 2) return true;
  }
  return false;
}

export const WaterManagerSnapshot = snapshotType({
  name: "WaterManager",
  version: 2,
  schema: z.object({
    waterGraphVersion: zInt(),
    waterGraphDirty: z.boolean(),
    waterGraphLastRebuildTick: zInt(),
    dirtyMiniTiles: zTiles(),
    components: z
      .object({
        componentIds: z.union([zBytes(), zU16Array()]),
        // Indexed by component id, which starts at 1: slot 0 is a hole.
        componentSizes: z.array(zInt().optional()),
        parents: z.array(zInt()),
        maxId: zInt(),
        landMarker: zInt(),
      })
      .nullable(),
  }),
  migrations: {
    // Version 1 queued water nukes' tiles; they were removed.
    1: ({ pendingWaterTiles: _, ...d }) => d,
  },
});
export type WaterManagerState = z.infer<typeof WaterManagerSnapshot.schema>;

/** A globe map's cube grid, for the map generator's routines. */
function cubeOf(map: GameMap): CubeTopology | undefined {
  const n = map.cubeFaceSize();
  return n > 0 ? new CubeTopology(n) : undefined;
}
