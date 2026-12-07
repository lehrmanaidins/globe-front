/**
 * Health bars (BarPass) measure each unit against its own type's max health:
 * a full submarine or hydrophone shows no bar, a damaged one its real share.
 * The pass is built via its prototype, skipping the GL-heavy constructor.
 */

import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { describe, expect, it } from "vitest";
import { BarPass } from "../../../../src/client/render/gl/passes/BarPass";
import type { UnitState } from "../../../../src/client/render/types";

const MAX_HEALTH: Partial<Record<UnitType, number>> = {
  [UnitType.Warship]: 1000,
  [UnitType.Submarine]: 600,
  [UnitType.Hydrophone]: 500,
  [UnitType.Port]: 1000,
};

function makePass(): BarPass {
  const pass = Object.create(BarPass.prototype) as BarPass;
  Object.assign(pass, {
    maxBars: 16,
    mapW: 100,
    healthData: new Float32Array(16 * 4),
    progressData: new Float32Array(16 * 4),
    veterancyData: new Float32Array(16 * 4),
    skyIds: [],
    skyProgress: [],
    orbits: null,
    baseMaxHealth: new Map(),
    veterancyHealthBonus: 0,
    config: {
      unitInfo: (t: UnitType) => ({ maxHealth: MAX_HEALTH[t] }),
      rodReloadTicks: () => 300,
    },
  });
  return pass;
}

function unit(id: number, unitType: UnitType, health: number): UnitState {
  return { id, unitType, pos: 205, health, veterancy: 0 } as UnitState;
}

function bars(units: UnitState[]): number[] {
  const pass = makePass();
  pass.updateBars(new Map(units.map((u) => [u.id, u])), new Map(), 0);
  const p = pass as unknown as {
    healthCount: number;
    healthData: Float32Array;
  };
  return Array.from(
    { length: p.healthCount },
    (_, i) => p.healthData[i * 4 + 2],
  );
}

describe("BarPass health bars", () => {
  it("shows no bar on units at their own full health", () => {
    expect(
      bars([
        unit(1, UnitType.Submarine, 600),
        unit(2, UnitType.Hydrophone, 500),
        unit(3, UnitType.Warship, 1000),
      ]),
    ).toEqual([]);
  });

  it("shows a damaged unit's share of its own max", () => {
    expect(
      bars([
        unit(1, UnitType.Submarine, 300),
        unit(2, UnitType.Hydrophone, 400),
      ]),
    ).toEqual([0.5, 0.800000011920929]);
  });

  it("draws no bar over a satellite or rod while it climbs to orbit", () => {
    const pass = makePass();
    const climbing = (id: number, unitType: UnitType): UnitState =>
      ({
        id,
        unitType,
        pos: 205,
        health: null,
        veterancy: 0,
        isActive: true,
        markedForDeletion: false,
        underConstruction: true,
        constructionStartTick: 0,
      }) as unknown as UnitState;
    const all = new Map(
      [
        climbing(1, UnitType.Satellite),
        climbing(2, UnitType.RodFromGod),
        climbing(3, UnitType.Port),
      ].map((u) => [u.id, u]),
    );
    pass.updateBars(all, all, 10);
    // Only the port under construction gets a progress bar.
    expect((pass as unknown as { progressCount: number }).progressCount).toBe(
      1,
    );
  });

  it("shows a shelled port's health against its level's max", () => {
    const pass = makePass();
    const port = (id: number, level: number, health: number): UnitState =>
      ({
        id,
        unitType: UnitType.Port,
        pos: 205,
        health,
        level,
        veterancy: 0,
        isActive: true,
        markedForDeletion: false,
        underConstruction: false,
        constructionStartTick: null,
        missileTimerQueue: [],
      }) as unknown as UnitState;
    const all = new Map(
      [port(1, 2, 1500), port(2, 1, 1000), port(3, 3, 3000)].map((u) => [
        u.id,
        u,
      ]),
    );
    pass.updateBars(new Map(), all, 0);
    const p = pass as unknown as {
      healthCount: number;
      healthData: Float32Array;
    };
    // Only the damaged one: 1500 of a level-2 port's 2000.
    expect(p.healthCount).toBe(1);
    expect(p.healthData[2]).toBeCloseTo(0.75);
  });

  it("shows a satellite in orbit reloading its rod, up where it flies", () => {
    const pass = makePass();
    const sat = (id: number, queue: number[]): UnitState =>
      ({
        id,
        unitType: UnitType.Satellite,
        pos: 205,
        health: null,
        veterancy: 0,
        isActive: true,
        markedForDeletion: false,
        underConstruction: false,
        constructionStartTick: null,
        missileTimerQueue: queue,
      }) as unknown as UnitState;
    const all = new Map([sat(1, [0]), sat(2, [])].map((u) => [u.id, u]));
    pass.updateBars(all, all, 75);
    const p = pass as unknown as {
      progressCount: number;
      skyIds: number[];
      skyProgress: number[];
      progressData: Float32Array;
    };
    // Not on the ground: placed each frame where the satellite is drawn.
    expect(p.progressCount).toBe(0);
    expect(p.skyIds).toEqual([1]);
    expect(p.skyProgress).toEqual([0.25]);
  });
});
