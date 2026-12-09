import { TileRef } from "@openfront/engine-api/game/GameMap";
import { UnitType } from "@openfront/engine-api/game/GameTypes";

/**
 * What the local player sees of other players' units.
 *
 * Most units are in plain view for everyone: cities, factories, trains,
 * airports, ports, oil rigs, launch complexes, defense posts, transport and
 * trade ships, trade planes. Only the military ones below are hidden from
 * players outside the owner's side.
 *
 * Who counts as the owner's side depends on the unit:
 * - Any ally (or teammate) sees the rest: warships, hydrophones, bombers,
 *   paratroopers.
 * - INTEL_SHARED: only teammates and allies sharing intelligence see them.
 *
 * Everyone else sees a hidden unit only when they find it:
 * - SECRET units (nukes, submarines, satellites, rods, bombers,
 *   paratroopers) need a sensor (Detection.unitVisibleTo), as before.
 * - FOGGED units (warships, hydrophones, missile silos, SAMs, radars) show
 *   while in sight of the viewer's side: its land, its units, its
 *   satellites (FogVision). A unit lost from sight stays drawn where it was
 *   last seen until the side sees that spot again (GameView ghosts).
 *
 * The simulation runs whole on every client; this only decides what the
 * renderer is given. Territory itself stays visible.
 */
export const SECRET_UNITS: ReadonlySet<UnitType> = new Set([
  UnitType.AtomBomb,
  UnitType.HydrogenBomb,
  UnitType.MIRV,
  UnitType.MIRVWarhead,
  UnitType.Submarine,
  UnitType.Satellite,
  UnitType.RodFromGod,
  UnitType.Bomber,
  UnitType.Paratrooper,
]);

export const FOGGED_UNITS: ReadonlySet<UnitType> = new Set([
  UnitType.Warship,
  UnitType.Hydrophone,
  UnitType.MissileSilo,
  UnitType.SAMLauncher,
  UnitType.Radar,
]);

/** Hidden units only intelligence partners share; the rest go to any ally. */
export const INTEL_SHARED: ReadonlySet<UnitType> = new Set([
  UnitType.Submarine,
  UnitType.MissileSilo,
  UnitType.SAMLauncher,
  UnitType.Radar,
  UnitType.AtomBomb,
  UnitType.HydrogenBomb,
  UnitType.MIRV,
  UnitType.MIRVWarhead,
  UnitType.RodFromGod,
  UnitType.Satellite,
]);

/** How far past its land, and around its units, a side sees (tiles). */
export const LAND_VISION = 12;
export const UNIT_VISION = 10;

/** Vision is kept per CELL x CELL block of tiles. */
export const FOG_CELL = 4;

/** Chamfer step costs (orthogonal, diagonal) between neighbouring cells. */
const ORTHO = 2;
const DIAG = 3;

/** A vision radius in tiles as a chamfer budget in cell steps. */
function budget(tiles: number): number {
  return Math.ceil((tiles / FOG_CELL) * ORTHO);
}

export interface FogMap {
  width(): number;
  height(): number;
  ownerID(ref: TileRef): number;
  offset(ref: TileRef, dx: number, dy: number): TileRef;
}

export interface FogEye {
  tile(): TileRef;
  type(): UnitType;
}

/**
 * The fog of war's vision grid: which cells the local player's side sees.
 *
 * A cell is in sight within LAND_VISION tiles of a cell holding the side's
 * land, UNIT_VISION of one of its units, or a satellite's cone. Distances
 * are walked cell to cell through the map's own neighbours, so sight crosses
 * a cube's face edges like anything else on the globe.
 *
 * Land is counted incrementally (setSide, tilesChanged); recompute() redoes
 * the spread each tick from the land and the side's units.
 */
export class FogVision {
  readonly cellsW: number;
  readonly cellsH: number;
  private readonly w: number;
  /** Per tile: 1 if the side owns it. */
  private readonly owned: Uint8Array;
  /** Per cell: tiles of it the side owns. */
  private readonly ownedCount: Int32Array;
  /** Per cell: its 8 neighbours (-1 none), orthogonal first. */
  private readonly neighbours: Int32Array;
  /** Per cell: the best budget left reaching it (0 = out of sight). */
  private readonly reach: Int16Array;
  /** Per cell: 255 in sight, 0 in fog (the renderer's mask). */
  readonly mask: Uint8Array;
  /** Bumped whenever the mask changes. */
  version = 0;
  private side: ReadonlySet<number> = new Set();
  private buckets: number[][] = [];

  constructor(private readonly map: FogMap) {
    this.w = map.width();
    const h = map.height();
    this.cellsW = Math.ceil(this.w / FOG_CELL);
    this.cellsH = Math.ceil(h / FOG_CELL);
    const cells = this.cellsW * this.cellsH;
    this.owned = new Uint8Array(this.w * h);
    this.ownedCount = new Int32Array(cells);
    this.reach = new Int16Array(cells);
    this.mask = new Uint8Array(cells);
    this.neighbours = new Int32Array(cells * 8).fill(-1);
    const steps = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [1, 1],
      [1, -1],
      [-1, 1],
      [-1, -1],
    ];
    for (let cy = 0; cy < this.cellsH; cy++) {
      for (let cx = 0; cx < this.cellsW; cx++) {
        const x = Math.min(this.w - 1, cx * FOG_CELL + (FOG_CELL >> 1));
        const y = Math.min(h - 1, cy * FOG_CELL + (FOG_CELL >> 1));
        const centre = y * this.w + x;
        const c = cy * this.cellsW + cx;
        for (let i = 0; i < 8; i++) {
          const t = map.offset(
            centre,
            steps[i][0] * FOG_CELL,
            steps[i][1] * FOG_CELL,
          );
          if (t < 0) continue;
          const n = this.cellOf(t);
          if (n !== c) this.neighbours[c * 8 + i] = n;
        }
      }
    }
  }

  cellOf(tile: TileRef): number {
    const x = tile % this.w;
    const y = (tile - x) / this.w;
    return ((y / FOG_CELL) | 0) * this.cellsW + ((x / FOG_CELL) | 0);
  }

  /** Whether the side sees a tile. */
  sees(tile: TileRef): boolean {
    return this.reach[this.cellOf(tile)] > 0;
  }

  /** A new side (small ids): recounts its land over the whole map. */
  setSide(side: ReadonlySet<number>): void {
    if (sameSet(side, this.side)) return;
    this.side = side;
    this.ownedCount.fill(0);
    const n = this.owned.length;
    for (let t = 0; t < n; t++) {
      const mine = side.has(this.map.ownerID(t)) ? 1 : 0;
      this.owned[t] = mine;
      if (mine) this.ownedCount[this.cellOf(t)]++;
    }
  }

  /** Tiles whose owner may have changed this tick. */
  tilesChanged(tiles: readonly TileRef[]): void {
    for (const t of tiles) {
      const mine = this.side.has(this.map.ownerID(t)) ? 1 : 0;
      if (mine === this.owned[t]) continue;
      this.owned[t] = mine;
      this.ownedCount[this.cellOf(t)] += mine ? 1 : -1;
    }
  }

  /** Spreads sight from the side's land and `eyes` (the side's units). */
  recompute(eyes: Iterable<FogEye>, satelliteRange: number): void {
    const reach = this.reach;
    reach.fill(0);
    const land = budget(LAND_VISION);
    const unit = budget(UNIT_VISION);
    const sat = budget(satelliteRange);
    const top = Math.max(land, unit, sat);
    const buckets = this.buckets;
    for (let b = 0; b <= top; b++) {
      if (buckets[b] === undefined) buckets[b] = [];
      else buckets[b].length = 0;
    }
    const seed = (c: number, b: number) => {
      if (b > reach[c]) {
        reach[c] = b;
        buckets[b].push(c);
      }
    };
    const count = this.ownedCount;
    for (let c = 0; c < count.length; c++) {
      if (count[c] > 0) seed(c, land);
    }
    for (const eye of eyes) {
      seed(
        this.cellOf(eye.tile()),
        eye.type() === UnitType.Satellite ? sat : unit,
      );
    }
    // Highest budget first: a cell's best budget is final when popped.
    const nb = this.neighbours;
    for (let b = top; b > 0; b--) {
      const list = buckets[b];
      for (let k = 0; k < list.length; k++) {
        const c = list[k];
        if (reach[c] !== b) continue;
        for (let i = 0; i < 8; i++) {
          const n = nb[c * 8 + i];
          if (n < 0) continue;
          const left = b - (i < 4 ? ORTHO : DIAG);
          if (left > reach[n]) {
            reach[n] = left;
            buckets[left].push(n);
          }
        }
      }
    }
    // Cells reached with nothing left still count as seen (the edge).
    let changed = false;
    const mask = this.mask;
    for (let c = 0; c < mask.length; c++) {
      const v = reach[c] > 0 ? 255 : 0;
      if (mask[c] !== v) {
        mask[c] = v;
        changed = true;
      }
    }
    if (changed) this.version++;
  }
}

function sameSet(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}
