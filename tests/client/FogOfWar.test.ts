import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { describe, expect, test } from "vitest";
import {
  FOGGED_UNITS,
  FogVision,
  INTEL_SHARED,
  SECRET_UNITS,
} from "../../src/client/view/FogOfWar";

const hidden = (t: UnitType) => SECRET_UNITS.has(t) || FOGGED_UNITS.has(t);

describe("FogOfWar unit classes", () => {
  test("civilian units and most structures are shown to everyone", () => {
    for (const t of [
      UnitType.City,
      UnitType.Factory,
      UnitType.Train,
      UnitType.Airport,
      UnitType.Port,
      UnitType.OilRig,
      UnitType.LaunchComplex,
      UnitType.DefensePost,
      UnitType.TradeShip,
      UnitType.TradePlane,
      UnitType.TransportShip,
    ]) {
      expect(hidden(t), t).toBe(false);
    }
  });

  test("military units are hidden from non-allies", () => {
    for (const t of [
      UnitType.Hydrophone,
      UnitType.Warship,
      UnitType.Submarine,
      UnitType.MissileSilo,
      UnitType.SAMLauncher,
      UnitType.Radar,
      UnitType.Satellite,
      UnitType.AtomBomb,
      UnitType.HydrogenBomb,
      UnitType.MIRV,
      UnitType.MIRVWarhead,
      UnitType.RodFromGod,
      UnitType.Bomber,
      UnitType.Paratrooper,
    ]) {
      expect(hidden(t), t).toBe(true);
    }
  });

  test("only shared-intelligence allies see the strategic ones", () => {
    expect([...INTEL_SHARED].sort()).toEqual(
      [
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
      ].sort(),
    );
    for (const t of INTEL_SHARED) expect(hidden(t), t).toBe(true);
  });
});

/** A flat W x H map whose owners the test sets. */
function flatMap(w: number, h: number) {
  const owners = new Uint16Array(w * h);
  return {
    owners,
    width: () => w,
    height: () => h,
    ownerID: (t: number) => owners[t],
    offset: (t: number, dx: number, dy: number) => {
      const x = (t % w) + dx;
      const y = Math.floor(t / w) + dy;
      return x < 0 || y < 0 || x >= w || y >= h ? -1 : y * w + x;
    },
  };
}

describe("FogVision", () => {
  const W = 80;
  const H = 40;
  const at = (x: number, y: number) => y * W + x;

  test("sees around the side's land, not far from it", () => {
    const map = flatMap(W, H);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < 8; x++) map.owners[at(x, y)] = 1;
    const fog = new FogVision(map);
    fog.setSide(new Set([1]));
    fog.recompute([], 70);
    expect(fog.sees(at(2, 20))).toBe(true);
    expect(fog.sees(at(14, 20))).toBe(true);
    expect(fog.sees(at(60, 20))).toBe(false);
  });

  test("a unit sees around itself; a satellite sees further", () => {
    const map = flatMap(W, H);
    const fog = new FogVision(map);
    fog.setSide(new Set([1]));
    const ship = { tile: () => at(40, 20), type: () => UnitType.Warship };
    fog.recompute([ship], 70);
    expect(fog.sees(at(44, 20))).toBe(true);
    expect(fog.sees(at(70, 20))).toBe(false);
    const sat = { tile: () => at(40, 20), type: () => UnitType.Satellite };
    fog.recompute([sat], 70);
    expect(fog.sees(at(70, 20))).toBe(true);
  });

  test("land changing hands moves the fog, and the mask's version", () => {
    const map = flatMap(W, H);
    const fog = new FogVision(map);
    fog.setSide(new Set([1]));
    fog.recompute([], 70);
    expect(fog.sees(at(60, 20))).toBe(false);
    const v = fog.version;
    map.owners[at(60, 20)] = 1;
    fog.tilesChanged([at(60, 20)]);
    fog.recompute([], 70);
    expect(fog.sees(at(60, 20))).toBe(true);
    expect(fog.version).toBeGreaterThan(v);
  });
});
