import {
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import {
  detectionRanges,
  unitVisibleTo,
} from "@openfront/engine-lib/game/Detection";
import { MoveWarshipExecution } from "@openfront/engine/execution/MoveWarshipExecution";
import {
  LaunchComplexExecution,
  OrbitalExecution,
} from "@openfront/engine/execution/OrbitalExecution";
import { SAMLauncherExecution } from "@openfront/engine/execution/SAMLauncherExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { setup } from "../../util/Setup";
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

async function spaceGame() {
  const game = await setup(MAP, {
    infiniteGold: true,
    instantBuild: true,
    infiniteTroops: true,
  });
  const a = addHuman(game, "a");
  const b = addHuman(game, "b");
  const site = game.ref(4, EQ);
  a.conquer(site);
  const complex = a.buildUnit(UnitType.LaunchComplex, site, {});
  game.addExecution(new LaunchComplexExecution(complex));
  while (game.inSpawnPhase()) executeTicks(game, 1);
  return { game, a, b, complex };
}

/** Launches a satellite or rod east along the equator. */
function launch(
  game: Game,
  p: Player,
  type: UnitType.Satellite | UnitType.RodFromGod,
) {
  game.addExecution(new OrbitalExecution(p, type, game.ref(34, EQ)));
  for (let i = 0; i < 3 && p.units(type).length === 0; i++) {
    executeTicks(game, 1);
  }
  return p.units(type)[0];
}

describe("satellites and rods from god", () => {
  test("a satellite climbs, then circles its band out of reach", async () => {
    const { game, a, complex } = await spaceGame();
    expect(a.canBuild(UnitType.Satellite, game.ref(34, EQ))).toBe(
      complex.tile(),
    );
    const sat = launch(game, a, UnitType.Satellite);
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

  test("no more than maxSatellites up at once", async () => {
    const { game, a } = await spaceGame();
    for (let i = 0; i < game.config().maxSatellites(); i++) {
      a.buildUnit(UnitType.Satellite, game.ref(4, EQ), {});
    }
    expect(a.canBuild(UnitType.Satellite, game.ref(34, EQ))).toBe(false);
    // Rods aren't capped.
    expect(a.canBuild(UnitType.RodFromGod, game.ref(34, EQ))).not.toBe(false);
  });

  test("a satellite overhead reveals hidden submarines", async () => {
    const { game, a, b } = await spaceGame();
    const sat = launch(game, a, UnitType.Satellite);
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
    const sat = launch(game, a, UnitType.Satellite);
    executeTicks(game, 2);
    expect(sat.targetedBySAM()).toBe(true);
    executeTicks(game, 20);
    expect(sat.isActive()).toBe(false);
  });

  test("a rod drops where it was told and leaves no fallout", async () => {
    const { game, a, b } = await spaceGame();
    for (let x = -8; x <= -2; x++) b.conquer(game.ref(4 * N + x, EQ));
    const strike = game.ref(4 * N - 5, EQ);
    const rod = launch(game, a, UnitType.RodFromGod);
    executeTicks(game, game.config().orbitalLaunchTicks() + 1);
    expect(rod.isTargetable()).toBe(false);

    game.addExecution(new MoveWarshipExecution(a, [rod.id()], strike));
    executeTicks(game, 1);
    expect(rod.targetTile()).toBe(strike);
    // Round the globe at orbital speed, then the fall.
    const lap = Math.ceil((4 * N) / game.config().orbitalSpeed());
    executeTicks(game, lap + game.config().rodFallTicks() + 5);
    expect(rod.isActive()).toBe(false);
    expect(game.owner(strike)).not.toBe(b);
    // Ground, not a crater lake.
    expect(game.isLand(strike)).toBe(true);
  });

  test("a drop order far off the band is void", async () => {
    const { game, a } = await spaceGame();
    const rod = launch(game, a, UnitType.RodFromGod);
    executeTicks(game, game.config().orbitalLaunchTicks() + 1);
    const pole = game.ref(N + N / 2, N / 2);
    game.addExecution(new MoveWarshipExecution(a, [rod.id()], pole));
    executeTicks(game, 3);
    expect(rod.targetTile()).toBeUndefined();
    expect(rod.isActive()).toBe(true);
  });

  test("snapshot round trip, climbing and in orbit", async () => {
    const { game, a } = await spaceGame();
    game.addExecution(
      new OrbitalExecution(a, UnitType.Satellite, game.ref(34, EQ)),
    );
    await expectSnapshotRoundTrip(game, MAP, 10);
    executeTicks(game, game.config().orbitalLaunchTicks());
    const [complex] = a.units(UnitType.LaunchComplex);
    expect(complex.isInCooldown()).toBe(false);
    game.addExecution(
      new OrbitalExecution(a, UnitType.RodFromGod, game.ref(34, EQ)),
    );
    await expectSnapshotRoundTrip(game, MAP, 10);
  });
});
