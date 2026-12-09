/**
 * Enemy nukes are hidden units: the client leaves them out of what it draws
 * and lists, and holds back their inbound warning, until a radar of the local
 * player's (or a friend's) covers them. Once seen, a nuke stays shown for
 * the rest of its flight.
 */
import { MessageType, UnitType } from "@openfront/engine-api/game/GameTypes";
import {
  GameUpdateType,
  UnitIncomingUpdate,
  UnitUpdate,
} from "@openfront/engine-api/game/GameUpdates";
import { describe, expect, it } from "vitest";
import {
  makeEmptyGu,
  makeGameView,
  makeNameViewData,
  makePlayerUpdate,
  makeUnitUpdate,
  stubConfig,
} from "../../util/viewStubs";

const W = 400;
const NUKE = 10;
const RADAR = 11;

function setupView(opts: { allied?: boolean; intel?: boolean } = {}) {
  const game = makeGameView({
    myClientID: "c-me",
    width: W,
    height: 4,
    config: stubConfig({
      radarRange: () => 150,
      maxRadarRange: () => 300,
      horizonSlope: () => 0.1,
      hydrophoneRange: () => 100,
      satelliteConeRange: () => 70,
      isReplay: () => false,
    }),
  });
  let tick = 0;
  const step = (
    units: UnitUpdate[] = [],
    incoming: UnitIncomingUpdate[] = [],
  ) => {
    const gu = makeEmptyGu(++tick);
    if (tick === 1) {
      gu.updates[GameUpdateType.Player] = [
        makePlayerUpdate({
          id: "me",
          smallID: 1,
          clientID: "c-me",
          allies: opts.allied ? [3] : [],
          intelPartners: opts.intel ? [3] : [],
        }),
        makePlayerUpdate({ id: "enemy", smallID: 2, clientID: "c-enemy" }),
        makePlayerUpdate({
          id: "friend",
          smallID: 3,
          clientID: "c-friend",
          allies: opts.allied ? [1] : [],
          intelPartners: opts.intel ? [1] : [],
        }),
      ];
      gu.playerNameViewData = {
        me: makeNameViewData(),
        enemy: makeNameViewData(),
        friend: makeNameViewData(),
      };
    }
    gu.updates[GameUpdateType.Unit] = units;
    gu.updates[GameUpdateType.UnitIncoming] = incoming;
    game.update(gu);
    return gu.updates[GameUpdateType.UnitIncoming] as UnitIncomingUpdate[];
  };
  return { game, step };
}

const nuke = (pos: number, isActive = true, altitude = 50) =>
  makeUnitUpdate({
    id: NUKE,
    unitType: UnitType.AtomBomb,
    ownerID: 2,
    pos,
    lastPos: pos,
    isActive,
    altitude,
  });

/** A radar at `pos` facing `aim` (east by default), turning until `turnUntil`. */
const radar = (owner: number, pos: number, aim = pos + 10, turnUntil = 0) =>
  makeUnitUpdate({
    id: RADAR,
    unitType: UnitType.Radar,
    ownerID: owner,
    pos,
    lastPos: pos,
    radarAim: aim,
    radarTurnUntil: turnUntil,
  });

const warning: UnitIncomingUpdate = {
  type: GameUpdateType.UnitIncoming,
  unitID: NUKE,
  message: "events_display.atom_bomb_inbound",
  messageType: MessageType.NUKE_INBOUND,
  playerID: 1,
};

describe("hidden nukes on the client", () => {
  it("an enemy nuke no radar of mine covers is left out", () => {
    const { game, step } = setupView();
    step([nuke(300)]);
    expect(game.unitStates().has(NUKE)).toBe(false);
    expect(game.units(UnitType.AtomBomb)).toEqual([]);
    // The view still tracks it, to show it once it's seen.
    expect(game.unit(NUKE)).toBeDefined();
  });

  it("shows up once my radar covers it, and stays when it leaves", () => {
    const { game, step } = setupView();
    step([nuke(300)]);
    step([radar(1, 200)]);
    expect(game.unitStates().has(NUKE)).toBe(true);
    expect(game.units(UnitType.AtomBomb)).toHaveLength(1);

    // 199 tiles off: out of the radar's 150, but already seen.
    step([nuke(399)]);
    expect(game.unitStates().has(NUKE)).toBe(true);
    expect(game.units(UnitType.AtomBomb)).toHaveLength(1);
    // Gone once it lands.
    step([nuke(399, false)]);
    expect(game.units(UnitType.AtomBomb)).toEqual([]);
  });

  it("a nuke never seen stays hidden as it flies on", () => {
    const { game, step } = setupView();
    // Facing west, away from the nuke.
    step([nuke(300), radar(1, 200, 190)]);
    step([nuke(350)]);
    step([nuke(399)]);
    expect(game.unitStates().has(NUKE)).toBe(false);
  });

  it("a radar sees only the half it faces", () => {
    const { game, step } = setupView();
    // Facing west, away from the nuke 100 tiles east.
    step([nuke(300), radar(1, 200, 190)]);
    expect(game.unitStates().has(NUKE)).toBe(false);
    step([radar(1, 200, 210)]);
    expect(game.unitStates().has(NUKE)).toBe(true);
  });

  it("a radar is blind while it turns", () => {
    const { game, step } = setupView();
    step([nuke(300), radar(1, 200, 210, 50)]);
    expect(game.unitStates().has(NUKE)).toBe(false);
  });

  it("what flies low far out passes under the radar's dome", () => {
    const { game, step } = setupView();
    // 100 tiles out, 5 up: under the horizon slope (0.1 needs 10).
    step([nuke(300, true, 5), radar(1, 200)]);
    expect(game.unitStates().has(NUKE)).toBe(false);
    step([nuke(300, true, 12)]);
    expect(game.unitStates().has(NUKE)).toBe(true);
  });

  it("only a shared-intelligence ally's radar shows me nukes", () => {
    const enemyRadar = setupView();
    enemyRadar.step([nuke(300), radar(2, 290)]);
    expect(enemyRadar.game.unitStates().has(NUKE)).toBe(false);

    const allyRadar = setupView({ allied: true });
    allyRadar.step([nuke(300), radar(3, 290)]);
    expect(allyRadar.game.unitStates().has(NUKE)).toBe(false);

    const intelRadar = setupView({ allied: true, intel: true });
    intelRadar.step([nuke(300), radar(3, 290)]);
    expect(intelRadar.game.unitStates().has(NUKE)).toBe(true);
  });

  it("holds the inbound warning until the nuke is seen", () => {
    const { step } = setupView();
    expect(step([nuke(300)], [warning])).toEqual([]);
    expect(step()).toEqual([]);
    expect(step([radar(1, 250)])).toEqual([warning]);
    // Shown once only.
    expect(step()).toEqual([]);
  });

  it("drops the held warning when the nuke dies unseen", () => {
    const { step } = setupView();
    step([nuke(300)], [warning]);
    step([nuke(300, false)]);
    expect(step([radar(1, 250)])).toEqual([]);
  });
});
