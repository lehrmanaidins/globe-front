import {
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import {
  detectionRanges,
  unitVisibleTo,
} from "@openfront/engine-lib/game/Detection";
import {
  PackedUnitUpdateDecoder,
  packUnitUpdates,
} from "@openfront/engine-lib/game/PackedUnitUpdates";
import {
  LaunchComplexExecution,
  OrbitalExecution,
} from "@openfront/engine/execution/OrbitalExecution";
import { SAMLauncherExecution } from "@openfront/engine/execution/SAMLauncherExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { setup } from "../../util/Setup";
import { TestConfig } from "../../util/TestConfig";
import { expectSnapshotRoundTrip } from "../../util/Snapshot";
import { executeTicks } from "../../util/utils";

// The Globe test map: 64-tile cube faces; the equator is row 96, and a
// continent straddles the fold between x = 255 and x = 0 there.
const MAP = "globe";
const N = 64;
const EQ = 96;

const friendly = (a: unknown, b: unknown) =>
  (a as Player).isFriendly(b as Player);

function addHuman(game: Game, name: string): Player {
  const info = new PlayerInfo(name, PlayerType.Human, null, `${name}_id`);
  game.addPlayer(info);
  return game.player(info.id);
}

/**
 * Orbit timings for the small test globe (about 256 tiles round): the
 * game's own are tuned for real maps, where a climb or a deorbit lead can
 * be longer than this whole globe's lap.
 */
class SmallGlobeConfig extends TestConfig {
  orbitalLaunchTicks(): number {
    return 60;
  }
  orbitalSpeed(): number {
    return 2;
  }
  rodDropTolerance(): number {
    return 40;
  }
  rodDeorbitLead(): number {
    return 160;
  }
  rodDeorbitMinLead(): number {
    return 40;
  }
  rodReloadTicks(): number {
    return 50;
  }
}

async function spaceGame() {
  const game = await setup(
    MAP,
    {
      infiniteGold: true,
      instantBuild: true,
      infiniteTroops: true,
    },
    [],
    undefined,
    SmallGlobeConfig,
  );
  const a = addHuman(game, "a");
  const b = addHuman(game, "b");
  const site = game.ref(4, EQ);
  a.conquer(site);
  const complex = a.buildUnit(UnitType.LaunchComplex, site, {});
  game.addExecution(new LaunchComplexExecution(complex));
  while (game.inSpawnPhase()) executeTicks(game, 1);
  return { game, a, b, complex };
}

/** Launches a satellite east along the equator. */
function launch(game: Game, p: Player) {
  const before = p.units(UnitType.Satellite).length;
  game.addExecution(
    new OrbitalExecution(p, UnitType.Satellite, game.ref(34, EQ)),
  );
  for (let i = 0; i < 3 && p.units(UnitType.Satellite).length === before; i++) {
    executeTicks(game, 1);
  }
  return p.units(UnitType.Satellite)[before];
}

/** A satellite launched east along the equator, and up in orbit. */
function orbiting(game: Game, p: Player) {
  const sat = launch(game, p);
  executeTicks(game, game.config().orbitalLaunchTicks() + 1);
  return sat;
}

/** Fires a rod from god at `target`; the rod, once a satellite drops it. */
function fireRod(game: Game, p: Player, target: number) {
  game.addExecution(new OrbitalExecution(p, UnitType.RodFromGod, target));
  for (let i = 0; i < 3 && p.units(UnitType.RodFromGod).length === 0; i++) {
    executeTicks(game, 1);
  }
  return p.units(UnitType.RodFromGod)[0];
}

describe("satellites and rods from god", () => {
  test("a satellite climbs, then circles its band out of reach", async () => {
    const { game, a, complex } = await spaceGame();
    expect(a.canBuild(UnitType.Satellite, game.ref(34, EQ))).toBe(
      complex.tile(),
    );
    const sat = launch(game, a);
    expect(sat).toBeDefined();
    expect(sat.isUnderConstruction()).toBe(true);
    expect(sat.isTargetable()).toBe(true);
    // The complex is busy until the craft is up.
    expect(complex.isInCooldown()).toBe(true);
    expect(a.canBuild(UnitType.Satellite, game.ref(34, EQ))).toBe(false);

    executeTicks(game, game.config().orbitalLaunchTicks() + 1);
    expect(sat.isUnderConstruction()).toBe(false);
    expect(sat.isTargetable()).toBe(false);
    expect(complex.isInCooldown()).toBe(false);
    const at = sat.tile();
    executeTicks(game, 5);
    expect(sat.tile()).not.toBe(at);
    // It stays on the equator band.
    expect(Math.abs(game.y(sat.tile()) - EQ)).toBeLessThanOrEqual(1);
  });

  test("satellites aren't capped", async () => {
    const { game, a, complex } = await spaceGame();
    for (let i = 0; i < 20; i++) {
      a.buildUnit(UnitType.Satellite, game.ref(4, EQ), {});
    }
    expect(a.canBuild(UnitType.Satellite, game.ref(34, EQ))).toBe(
      complex.tile(),
    );
  });

  test("a launch complex stacks: each level is one more pad", async () => {
    const { game, a, complex } = await spaceGame();
    expect(a.canUpgradeUnit(complex)).toBe(true);
    a.upgradeUnit(complex);
    expect(complex.level()).toBe(2);

    // Two launches back to back while the first is still climbing.
    const first = launch(game, a);
    expect(first.isUnderConstruction()).toBe(true);
    expect(complex.isInCooldown()).toBe(false);
    expect(a.canBuild(UnitType.Satellite, game.ref(34, EQ))).toBe(
      complex.tile(),
    );
    launch(game, a);
    expect(a.units(UnitType.Satellite)).toHaveLength(2);
    // Both pads busy now.
    expect(complex.isInCooldown()).toBe(true);
    expect(a.canBuild(UnitType.Satellite, game.ref(34, EQ))).toBe(false);

    // Each pad comes back launchTicks after its own launch, in order.
    const reload = game.config().orbitalLaunchTicks();
    const [t1, t2] = [...complex.missileTimerQueue()];
    expect(t2).toBeGreaterThan(t1);
    while (complex.missileTimerQueue().length === 2) executeTicks(game, 1);
    expect(game.ticks() - t1).toBe(reload + 1);
    expect(complex.isInCooldown()).toBe(false);
    while (complex.missileTimerQueue().length === 1) executeTicks(game, 1);
    expect(game.ticks() - t2).toBe(reload + 1);
  });

  test("only a launch complex launches into orbit, not a missile silo", async () => {
    const { game, a, complex } = await spaceGame();
    const siloTile = game.ref(8, EQ);
    a.conquer(siloTile);
    a.buildUnit(UnitType.MissileSilo, siloTile, {});
    // The silo is nearer the heading, but the complex launches.
    expect(a.canBuild(UnitType.Satellite, game.ref(34, EQ))).toBe(
      complex.tile(),
    );
    complex.delete(false);
    expect(a.canBuild(UnitType.Satellite, game.ref(34, EQ))).toBe(false);
  });

  test("it climbs on an arc: off along its orbit, faster and faster", async () => {
    const { game, a, complex } = await spaceGame();
    const sat = launch(game, a);
    const L = game.config().orbitalLaunchTicks();
    const speed = game.config().orbitalSpeed();
    const flown: number[] = [];
    let last = sat.tile();
    for (let t = 0; t < L; t++) {
      executeTicks(game, 1);
      flown.push(game.manhattanDist(last, sat.tile()));
      last = sat.tile();
    }
    expect(sat.isUnderConstruction()).toBe(false);
    // Barely moves off the pad, then up to orbital speed by the end.
    expect(flown.slice(0, 5).reduce((x, y) => x + y)).toBeLessThanOrEqual(1);
    expect(flown.slice(-5).reduce((x, y) => x + y)).toBeGreaterThanOrEqual(
      4 * speed,
    );
    // Half the distance a full-speed climb would cover.
    const away = game.manhattanDist(complex.tile(), sat.tile());
    expect(Math.abs(away - (speed * L) / 2)).toBeLessThanOrEqual(3);
    expect(Math.abs(game.y(sat.tile()) - EQ)).toBeLessThanOrEqual(1);
  });

  test("a satellite overhead reveals hidden submarines", async () => {
    const { game, a, b } = await spaceGame();
    const sat = launch(game, a);
    // Climbing: it sees nothing yet.
    const sea = game.ref(3, EQ - 26);
    expect(game.isWater(sea)).toBe(true);
    const sub = b.buildUnit(UnitType.Submarine, sea, { patrolTile: sea });
    const ranges = detectionRanges(game.config());
    expect(unitVisibleTo(game, sub, ranges, friendly, a)).toBe(false);
    sat.setUnderConstruction(false);
    expect(unitVisibleTo(game, sub, ranges, friendly, a)).toBe(true);
  });

  test("an enemy SAM can shoot it down only while it climbs", async () => {
    const { game, a, b } = await spaceGame();
    const samTile = game.ref(4 * N - 4, EQ);
    b.conquer(samTile);
    const sam = b.buildUnit(UnitType.SAMLauncher, samTile, {});
    game.addExecution(new SAMLauncherExecution(b, null, sam));
    // Its radar, facing the launch site across the wrap, cues it.
    const radarTile = game.ref(4 * N - 6, EQ);
    b.conquer(radarTile);
    b.buildUnit(UnitType.Radar, radarTile, {}).aimRadar(game.ref(10, EQ), 0);
    const sat = launch(game, a);
    executeTicks(game, 2);
    expect(sat.targetedBySAM()).toBe(true);
    executeTicks(game, 20);
    expect(sat.isActive()).toBe(false);
  });

  test("a rod drops from a satellite onto its target, with no fallout", async () => {
    const { game, a, b } = await spaceGame();
    for (let x = -8; x <= -2; x++) b.conquer(game.ref(4 * N + x, EQ));
    const strike = game.ref(4 * N - 5, EQ);
    // No satellite up yet: nothing to drop it.
    expect(a.canBuild(UnitType.RodFromGod, strike)).toBe(false);
    const sat = orbiting(game, a);
    expect(a.canBuild(UnitType.RodFromGod, strike)).toBe(sat.tile());

    const rod = fireRod(game, a, strike);
    expect(rod).toBeDefined();
    expect(rod.targetTile()).toBe(strike);
    expect(rod.isTargetable()).toBe(false);
    expect(rod.isUnderConstruction()).toBe(false);
    // It rides its satellite's band, sent to clients with it.
    expect(rod.orbit()).toEqual(sat.orbit());
    // Round the globe at orbital speed, coming down on the way.
    const lap = Math.ceil((4 * N) / game.config().orbitalSpeed());
    executeTicks(game, lap + 5);
    expect(rod.isActive()).toBe(false);
    expect(game.owner(strike)).not.toBe(b);
    // Ground, not a crater lake.
    expect(game.isLand(strike)).toBe(true);
  });

  test("a satellite carries one rod and loads another after a while", async () => {
    const { game, a } = await spaceGame();
    const strike = game.ref(4 * N - 5, EQ);
    const sat = orbiting(game, a);
    fireRod(game, a, strike);
    expect(sat.isInCooldown()).toBe(true);
    expect(a.canBuild(UnitType.RodFromGod, strike)).toBe(false);
    executeTicks(game, game.config().rodReloadTicks() + 1);
    expect(sat.isInCooldown()).toBe(false);
    expect(a.canBuild(UnitType.RodFromGod, strike)).toBe(sat.tile());
  });

  test("a satellite still climbing can't drop a rod", async () => {
    const { game, a } = await spaceGame();
    const strike = game.ref(4 * N - 5, EQ);
    const sat = launch(game, a);
    expect(sat.isUnderConstruction()).toBe(true);
    expect(a.canBuild(UnitType.RodFromGod, strike)).toBe(false);
  });

  test("the satellite that passes over the target soonest drops the rod", async () => {
    const { game, a, complex } = await spaceGame();
    a.upgradeUnit(complex);
    const behind = launch(game, a);
    executeTicks(game, 20);
    const ahead = launch(game, a);
    executeTicks(game, game.config().orbitalLaunchTicks() + 1);
    // Both on the equator band, `behind` further along it.
    const target = game.ref(4 * N - 5, EQ);
    expect(a.canBuild(UnitType.RodFromGod, target)).toBe(behind.tile());
    expect(ahead.tile()).not.toBe(behind.tile());
  });

  test("no satellite's band reaches a target far off it", async () => {
    const { game, a } = await spaceGame();
    orbiting(game, a);
    const pole = game.ref(N + N / 2, N / 2);
    expect(a.canBuild(UnitType.RodFromGod, pole)).toBe(false);
  });

  test("a SAM can't stop a rod coming down", async () => {
    const { game, a, b } = await spaceGame();
    const strike = game.ref(4 * N - 5, EQ);
    for (let x = -8; x <= -2; x++) b.conquer(game.ref(4 * N + x, EQ));
    // Built once the satellite is up, out of its reach.
    orbiting(game, a);
    const samTile = game.ref(4 * N - 8, EQ);
    const sam = b.buildUnit(UnitType.SAMLauncher, samTile, {});
    game.addExecution(new SAMLauncherExecution(b, null, sam));
    const rod = fireRod(game, a, strike);
    const lap = Math.ceil((4 * N) / game.config().orbitalSpeed());
    executeTicks(game, lap + 5);
    expect(rod.isActive()).toBe(false);
    expect(rod.targetedBySAM()).toBe(false);
    expect(game.owner(strike)).not.toBe(b);
  });

  test("its orbit goes out with it from launch, and survives a snapshot", async () => {
    const { game, a, complex } = await spaceGame();
    const sat = launch(game, a);
    expect(sat.isUnderConstruction()).toBe(true);
    expect(sat.orbit()).toEqual({
      from: complex.tile(),
      toward: game.ref(34, EQ),
    });
    const update = sat.toUpdate();
    expect([update.orbitFrom, update.orbitToward]).toEqual([
      complex.tile(),
      game.ref(34, EQ),
    ]);
    // Packed for the client and back.
    const { packedUnitUpdates } = packUnitUpdates([update]);
    const back = new PackedUnitUpdateDecoder(
      packedUnitUpdates,
      0,
    ).toUnitUpdate();
    expect([back.orbitFrom, back.orbitToward]).toEqual([
      complex.tile(),
      game.ref(34, EQ),
    ]);
    // Restored, it still knows its orbit.
    const restored = await expectSnapshotRoundTrip(game, MAP, 1);
    const [copy] = restored.player(a.id()).units(UnitType.Satellite);
    expect(copy.orbit()).toEqual(sat.orbit());
  });

  test("a rod eases off its orbit and down onto its target", async () => {
    const { game, a } = await spaceGame();
    orbiting(game, a);
    // Off the band to the north, far enough ahead for a full deorbit.
    const target = game.ref(4 + 230, EQ - 20);
    const rod = fireRod(game, a, target);
    expect(rod).toBeDefined();
    const off: number[] = [];
    let struck = false;
    let lastTile = rod.tile();
    for (let t = 0; t < 400 && !struck; t++) {
      executeTicks(game, 1);
      if (!rod.isActive()) {
        struck = true;
        break;
      }
      lastTile = rod.tile();
      if (rod.isDescending()) off.push(EQ - game.y(rod.tile()));
    }
    expect(struck).toBe(true);
    // It came down over many ticks, not in one drop.
    const lead = game.config().rodDeorbitLead();
    expect(off.length).toBeGreaterThan(lead / game.config().orbitalSpeed() - 5);
    // It left the band little by little: never sideways in a jump.
    for (let i = 1; i < off.length; i++) {
      expect(Math.abs(off[i] - off[i - 1])).toBeLessThanOrEqual(2);
    }
    expect(off[0]).toBeLessThanOrEqual(1);
    // And its last tile before striking was beside the target.
    expect(game.manhattanDist(lastTile, target)).toBeLessThanOrEqual(4);
  });

  test("snapshot round trip, climbing, in orbit and with a rod on its way", async () => {
    const { game, a } = await spaceGame();
    game.addExecution(
      new OrbitalExecution(a, UnitType.Satellite, game.ref(34, EQ)),
    );
    await expectSnapshotRoundTrip(game, MAP, 10);
    executeTicks(game, game.config().orbitalLaunchTicks());
    const [complex] = a.units(UnitType.LaunchComplex);
    expect(complex.isInCooldown()).toBe(false);
    fireRod(game, a, game.ref(4 * N - 5, EQ));
    await expectSnapshotRoundTrip(game, MAP, 10);
  });
});
