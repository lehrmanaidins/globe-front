import { GameMap, TileRef } from "@openfront/engine-api/game/GameMap";
import { within } from "@openfront/engine-lib/Util";
import { DistanceBasedBezierCurve } from "../utilities/Line";
import { PathResult, PathStatus, SteppingPathFinder } from "./types";

export interface ParabolaOptions {
  increment?: number;
  distanceBasedHeight?: boolean;
  directionUp?: boolean;
  ignoreMapBounds?: boolean;
}

const PARABOLA_MIN_HEIGHT = 50;

export function getParabolaControlPoints(
  gameMap: GameMap,
  from: TileRef,
  to: TileRef,
  options?: ParabolaOptions,
): [
  { x: number; y: number },
  { x: number; y: number },
  { x: number; y: number },
  { x: number; y: number },
] {
  const distanceBasedHeight = options?.distanceBasedHeight ?? true;
  const directionUp = options?.directionUp ?? true;
  // A globe has no map edge to keep the arc inside. Its curve is measured
  // from `from` in from's cube face (see parabolaTile), not in map x/y.
  const globe = gameMap.cubeFaceSize() > 0;
  const ignoreMapBounds = (options?.ignoreMapBounds ?? false) || globe;

  let p0: { x: number; y: number };
  let p3: { x: number; y: number };
  if (globe) {
    const d = gameMap.delta(from, to);
    p0 = { x: 0, y: 0 };
    p3 = { x: d[0], y: d[1] };
  } else {
    p0 = { x: gameMap.x(from), y: gameMap.y(from) };
    p3 = { x: gameMap.x(to), y: gameMap.y(to) };
  }
  const dx = p3.x - p0.x;
  const dy = p3.y - p0.y;
  const distance = Math.sqrt(dx * dx + dy * dy);
  // On a globe the ground track is straight: the missile's height is its
  // altitude above the sphere (FlightAltitude), not a sideways bow.
  const maxHeight =
    distanceBasedHeight && !globe
      ? Math.max(distance / 3, PARABOLA_MIN_HEIGHT)
      : 0;
  const heightMult = directionUp ? -1 : 1;
  const mapHeight = gameMap.height();

  const p1y = p0.y + dy / 4 + heightMult * maxHeight;
  const p2y = p0.y + (dy * 3) / 4 + heightMult * maxHeight;

  const p1 = {
    x: p0.x + dx / 4,
    y: ignoreMapBounds ? p1y : within(p1y, 0, mapHeight - 1),
  };
  const p2 = {
    x: p0.x + (dx * 3) / 4,
    y: ignoreMapBounds ? p2y : within(p2y, 0, mapHeight - 1),
  };

  return [p0, p1, p2, p3];
}

/**
 * The tile under a point of a curve from getParabolaControlPoints: map x/y
 * on a flat map; on a globe, an offset from the curve's origin tile.
 */
export function parabolaTile(
  gameMap: GameMap,
  origin: TileRef,
  p: { x: number; y: number },
): TileRef {
  if (gameMap.cubeFaceSize() > 0) {
    return gameMap.offset(origin, Math.floor(p.x), Math.floor(p.y));
  }
  return gameMap.ref(Math.floor(p.x), Math.floor(p.y));
}

export class ParabolaUniversalPathFinder implements SteppingPathFinder<TileRef> {
  private curve: DistanceBasedBezierCurve | null = null;
  private lastTo: TileRef | null = null;
  /** The tile the curve was made from (its points are relative on a globe). */
  private origin: TileRef = 0;

  constructor(
    private gameMap: GameMap,
    private options?: ParabolaOptions,
  ) {}

  private createCurve(from: TileRef, to: TileRef): DistanceBasedBezierCurve {
    const increment = this.options?.increment ?? 3;
    const [p0, p1, p2, p3] = getParabolaControlPoints(
      this.gameMap,
      from,
      to,
      this.options,
    );
    return new DistanceBasedBezierCurve(p0, p1, p2, p3, increment);
  }

  findPath(from: TileRef | TileRef[], to: TileRef): TileRef[] | null {
    if (Array.isArray(from)) {
      throw new Error(
        "ParabolaUniversalPathFinder does not support multiple start points",
      );
    }
    const curve = this.createCurve(from, to);
    return curve.getAllPoints().map((p) => parabolaTile(this.gameMap, from, p));
  }

  next(from: TileRef, to: TileRef, speed?: number): PathResult<TileRef> {
    if (this.lastTo !== to) {
      this.curve = this.createCurve(from, to);
      this.lastTo = to;
      // Only a globe's curve is relative to where it started.
      if (this.gameMap.cubeFaceSize() > 0) this.origin = from;
    }

    const nextPoint = this.curve!.increment(speed ?? 1);
    if (!nextPoint) {
      return { status: PathStatus.COMPLETE, node: to };
    }
    const tile = parabolaTile(this.gameMap, this.origin, nextPoint);
    return { status: PathStatus.NEXT, node: tile };
  }

  invalidate(): void {
    this.curve = null;
    this.lastTo = null;
  }

  currentIndex(): number {
    return this.curve?.getCurrentIndex() ?? 0;
  }

  /** Flight progress, for game snapshots (see PathfinderSnapshots). */
  getState(): {
    options: ParabolaOptions | null;
    lastTo: TileRef | null;
    origin?: TileRef;
    curve: ReturnType<DistanceBasedBezierCurve["getState"]> | null;
  } {
    return {
      options: this.options ? { ...this.options } : null,
      lastTo: this.lastTo,
      // Only a globe's curve is relative to its origin.
      ...(this.gameMap.cubeFaceSize() > 0 && this.curve !== null
        ? { origin: this.origin }
        : {}),
      curve: this.curve?.getState() ?? null,
    };
  }

  setState(s: ReturnType<ParabolaUniversalPathFinder["getState"]>): void {
    this.options = s.options ?? undefined;
    this.lastTo = s.lastTo;
    this.origin = s.origin ?? 0;
    this.curve = null;
    if (s.curve !== null) {
      const [p0, p1, p2, p3] = s.curve.points;
      this.curve = new DistanceBasedBezierCurve(
        p0,
        p1,
        p2,
        p3,
        this.options?.increment ?? 3,
      );
      this.curve.setProgress(
        s.curve.currentIndex,
        s.curve.accumulatedDistanceScaled,
      );
    }
  }
}
