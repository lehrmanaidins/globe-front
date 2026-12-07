import { rodDropPlan } from "@openfront/engine-lib/game/Orbit";
import { describe, expect, it } from "vitest";

// A straight "orbit" of tiles 0..99 along one row; distance is squared
// difference in tile number plus `off` rows squared (target encodes both).
const ring = Array.from({ length: 100 }, (_, i) => i);
const map = {
  euclideanDistSquared: (a: number, b: number) => {
    const dx = (a % 1000) - (b % 1000);
    const dy = Math.floor(a / 1000) - Math.floor(b / 1000);
    return dx * dx + dy * dy;
  },
};

describe("rodDropPlan", () => {
  it("drops at the orbit tile nearest the target, that many tiles ahead", () => {
    expect(rodDropPlan(map, ring, 10, 3060, 5, 20)).toEqual({
      drop: 60,
      ahead: 50,
    });
  });

  it("waits a lap when the drop point is too close to deorbit onto", () => {
    expect(rodDropPlan(map, ring, 50, 60, 5, 20)).toEqual({
      drop: 60,
      ahead: 110,
    });
    // Behind it: round the rest of the way.
    expect(rodDropPlan(map, ring, 70, 60, 5, 20)?.ahead).toBe(90);
  });

  it("refuses a target too far off the orbit, or an orbit too short", () => {
    expect(rodDropPlan(map, ring, 10, 6060, 5, 20)).toBeNull();
    expect(rodDropPlan(map, ring.slice(0, 10), 0, 5, 5, 20)).toBeNull();
    expect(rodDropPlan(map, ring, -1, 60, 5, 20)).toBeNull();
  });
});
