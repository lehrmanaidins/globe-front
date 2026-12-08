import {
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import {
  flightAltitude,
  flightApex,
  inSamDome,
  MIRV_SEPARATION_ALTITUDE,
  mirvSeparationOffset,
} from "@openfront/engine-lib/game/FlightAltitude";
import { NukeExecution } from "@openfront/engine/execution/NukeExecution";
import { SAMLauncherExecution } from "@openfront/engine/execution/SAMLauncherExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { beforeEach, describe, expect, it } from "vitest";
import { setup } from "../../util/Setup";
import { TestConfig } from "../../util/TestConfig";
import { executeTicks } from "../../util/utils";

// The Globe test map: 64-tile cube faces; the equator is row 96 and runs
// left to right across F0..F3 (x 0..255).
const EQ = 96;

class FlightConfig extends TestConfig {
  radarRangeTiles = 150;
  override radarRange(_level: number): number {
    return this.radarRangeTiles;
  }
}

function addHuman(game: Game, name: string): Player {
  const info = new PlayerInfo(name, PlayerType.Human, null, `${name}_id`);
  game.addPlayer(info);
  return game.player(info.id);
}

describe("FlightAltitude", () => {
  it("bombs rise to their apex mid-flight and land", () => {
    const apex = flightApex(1000);
    expect(flightAltitude(UnitType.AtomBomb, 0, 1000)).toBe(0);
    expect(flightAltitude(UnitType.AtomBomb, 1, 1000)).toBe(0);
    expect(flightAltitude(UnitType.AtomBomb, 0.5, 1000)).toBe(apex);
    // A long flight climbs out of every radar's reach in mid-course.
    expect(apex).toBeGreaterThan(150);
    // A short one stays low.
    expect(flightApex(100)).toBeLessThan(40);
  });

  it("MIRVs climb to the separation height; warheads fall from it", () => {
    expect(flightAltitude(UnitType.MIRV, 1, 800)).toBe(
      MIRV_SEPARATION_ALTITUDE,
    );
    expect(flightAltitude(UnitType.MIRVWarhead, 0, 200)).toBe(
      MIRV_SEPARATION_ALTITUDE,
    );
    expect(flightAltitude(UnitType.MIRVWarhead, 1, 200)).toBe(0);
    expect(flightAltitude(UnitType.SAMMissile, 0.5, 200)).toBe(0);
  });

  it("a radar's reach is a half-ball", () => {
    expect(inSamDome(30 * 30, 40, 50)).toBe(true);
    expect(inSamDome(30 * 30, 41, 50)).toBe(false);
    expect(inSamDome(0, 50, 50)).toBe(true);
  });

  it("MIRVs release short of their target, on the track", () => {
    expect(mirvSeparationOffset(1000, 0)).toEqual([300, 0]);
    expect(mirvSeparationOffset(0, -200)).toEqual([0, -100]);
    expect(mirvSeparationOffset(0, 0)).toEqual([0, 0]);
  });
});

describe("Missiles on a globe map", () => {
  let game: Game;
  let config: FlightConfig;
  let attacker: Player;
  let defender: Player;
  const silo = () => game.ref(10, EQ);
  const target = () => game.ref(110, EQ);

  beforeEach(async () => {
    game = await setup(
      "globe",
      { infiniteGold: true, instantBuild: true, infiniteTroops: true },
      [],
      undefined,
      FlightConfig,
    );
    config = game.config() as FlightConfig;
    config.setDefaultNukeSpeed(2);
    attacker = addHuman(game, "attacker");
    defender = addHuman(game, "defender");
    attacker.conquer(silo());
    attacker.buildUnit(UnitType.MissileSilo, silo(), {});
  });

  function launch(): NukeExecution {
    const exec = new NukeExecution(
      UnitType.AtomBomb,
      attacker,
      target(),
      silo(),
    );
    game.addExecution(exec);
    return exec;
  }

  it("flies a straight ground track", () => {
    const exec = launch();
    executeTicks(game, 2);
    const trajectory = exec.getNuke()!.trajectory();
    expect(trajectory.length).toBeGreaterThan(20);
    for (const t of trajectory) expect(game.y(t)).toBe(EQ);
    expect(trajectory[0]).toBe(silo());
    expect(trajectory[trajectory.length - 1]).toBe(target());
  });

  it("stays targetable all the way: radars decide what is seen", () => {
    const exec = launch();
    executeTicks(game, 25);
    expect(exec.getNuke()!.isTargetable()).toBe(true);
  });

  /**
   * A radar of the defender's two thirds along, where the arc is about 27
   * tiles up (land: x 75..116), facing the incoming bomb, `range` tiles
   * out; and a SAM of theirs beside it.
   */
  function radarUnderArc(range: number) {
    config.radarRangeTiles = range;
    const radarTile = game.ref(76, EQ);
    defender.conquer(radarTile);
    const radar = defender.buildUnit(UnitType.Radar, radarTile, {});
    radar.aimRadar(game.ref(66, EQ), 0);
    const samTile = game.ref(80, EQ);
    defender.conquer(samTile);
    const sam = defender.buildUnit(UnitType.SAMLauncher, samTile, {});
    game.addExecution(new SAMLauncherExecution(defender, null, sam));
    return sam;
  }

  it("a radar under the arc that sees the bomb has the SAM shoot it down", () => {
    radarUnderArc(50); // the arc is about 27 up right above it
    const exec = launch();
    executeTicks(game, 80);
    expect(exec.isActive()).toBe(false);
    expect(attacker.units(UnitType.AtomBomb)).toHaveLength(0);
    expect(game.owner(target())).not.toBe(attacker);
    expect(game.hasOwner(target())).toBe(false);
  });

  it("a bomb flying over a radar's dome isn't seen", () => {
    // A 20-tile dome under a 27-tile arc: no point of the flight is inside.
    const sam = radarUnderArc(20);
    defender.conquer(target());
    const exec = launch();
    executeTicks(game, 80);
    expect(exec.isActive()).toBe(false);
    expect(sam.isInCooldown()).toBe(false);
    // It landed.
    expect(game.owner(target())).not.toBe(defender);
  });
});
