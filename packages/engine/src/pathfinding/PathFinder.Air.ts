import { TileRef } from "@openfront/engine-api/game/GameMap";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import { Game } from "../game/Game";
import { PathFinder } from "./types";

export class AirPathFinder implements PathFinder<TileRef> {
  private seed: number;

  constructor(private game: Game) {
    this.seed = game.ticks();
  }

  /** Paths are drawn from a generator re-seeded with this on every query. */
  getSeed(): number {
    return this.seed;
  }

  setSeed(seed: number): void {
    this.seed = seed;
  }

  findPath(from: TileRef | TileRef[], to: TileRef): TileRef[] | null {
    if (Array.isArray(from)) {
      throw new Error("AirPathFinder does not support multiple start points");
    }

    const random = new PseudoRandom(this.seed);
    const path: TileRef[] = [from];
    let current = from;

    while (current !== to) {
      const next = this.computeNext(current, to, random);
      if (next === current) break; // Prevent infinite loop if something breaks
      current = next;
      path.push(current);
    }

    return path;
  }

  private computeNext(
    from: TileRef,
    to: TileRef,
    random: PseudoRandom,
  ): TileRef {
    // Where `to` is from `from`: map x/y on a flat map, the local frame of
    // from's cube face on a globe (so a flight over a cube edge goes
    // straight on).
    const d = this.game.delta(from, to);
    const dx = d[0];
    const dy = d[1];

    if (dx === 0 && dy === 0) {
      return to;
    }

    let stepX = 0;
    let stepY = 0;
    const ratio = Math.floor(1 + Math.abs(dy) / (Math.abs(dx) + 1));

    if (dx === 0) {
      // Can only move in Y
      stepY = dy > 0 ? 1 : -1;
    } else if (dy === 0) {
      // Can only move in X
      stepX = dx > 0 ? 1 : -1;
    } else {
      if (random.chance(ratio)) {
        stepX = dx > 0 ? 1 : -1;
      } else {
        stepY = dy > 0 ? 1 : -1;
      }
    }

    return this.game.offset(from, stepX, stepY);
  }
}
