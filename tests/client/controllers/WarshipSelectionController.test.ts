import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { WarshipSelectionController } from "../../../src/client/controllers/WarshipSelectionController";
import {
  MouseUpEvent,
  UnitSelectionEvent,
} from "../../../src/client/InputHandler";
import renderSettings from "../../../src/client/render/gl/render-settings.json";
import { MoveWarshipIntentEvent } from "../../../src/client/Transport";

const ORBIT_ALT = renderSettings.orbit.altitudeRadii;

describe("WarshipSelectionController", () => {
  let game: any;
  let eventBus: any;
  let transformHandler: any;
  let view: any;

  beforeEach(() => {
    game = {
      width: () => 100,
      height: () => 100,
      config: () => ({
        theme: () => ({
          territoryColor: () => ({
            lighten: () => ({ alpha: () => ({ toRgbString: () => "#fff" }) }),
          }),
        }),
      }),
      x: () => 10,
      y: () => 10,
      unitInfo: () => ({ maxHealth: 10, constructionDuration: 5 }),
      myPlayer: () => ({ id: () => 1 }),
      ticks: () => 1,
      updatesSinceLastTick: () => undefined,
    };
    eventBus = { on: vi.fn() };
    transformHandler = {};
    view = { setSelectedUnits: vi.fn() };
  });

  it("tracks the selected unit on single-unit selection (rendering is WebGL)", () => {
    const ui = new WarshipSelectionController(
      game,
      eventBus,
      transformHandler,
      view,
    );
    const unit = {
      id: () => 1,
      type: () => "Warship",
      isActive: () => true,
      tile: () => ({}),
      owner: () => ({}),
    };
    const event = { isSelected: true, unit };
    ui["onUnitSelection"](event as UnitSelectionEvent);
    // selectedUnit is held for game-logic callers (the click handlers). The
    // visual selection box is drawn by WebGL SelectionBoxPass — wired from
    // ClientGameRunner via view.setSelectedUnits([unit.id()]).
    expect(ui["selectedUnit"]).toBe(unit);
  });

  it("clears selection on deselect", () => {
    const ui = new WarshipSelectionController(
      game,
      eventBus,
      transformHandler,
      view,
    );
    const unit = {
      id: () => 1,
      type: () => "Warship",
      isActive: () => true,
      tile: () => ({}),
      owner: () => ({}),
    };
    ui["onUnitSelection"]({ isSelected: true, unit } as UnitSelectionEvent);
    ui["onUnitSelection"]({
      isSelected: false,
      unit: null,
    } as unknown as UnitSelectionEvent);
    expect(ui["selectedUnit"]).toBeNull();
  });

  it("tracks multi-selection list", () => {
    const ui = new WarshipSelectionController(
      game,
      eventBus,
      transformHandler,
      view,
    );
    const units = [
      { id: () => 1, isActive: () => true },
      { id: () => 2, isActive: () => true },
    ];
    ui["onUnitSelection"]({
      isSelected: true,
      unit: null,
      units,
    } as unknown as UnitSelectionEvent);
    expect(ui["multiSelectedWarships"]).toEqual(units);
    expect(ui["selectedUnit"]).toBeNull();
  });

  describe("a satellite in orbit, over land", () => {
    const me = { id: () => 1 };
    const sat = {
      id: () => 9,
      type: () => UnitType.Satellite,
      isActive: () => true,
      tile: () => 505,
      owner: () => me,
      isUnderConstruction: () => false,
      state: { constructionStartTick: null, descending: false },
    };

    function controller() {
      game.myPlayer = () => me;
      game.units = (...types: string[]) =>
        [sat].filter((u) => types.includes(u.type()));
      game.isValidCoord = () => true;
      game.ref = (x: number, y: number) => y * 100 + x;
      game.isWater = () => false;
      game.manhattanDist = () => 50;
      eventBus.emit = vi.fn();
      // Drawn up in the sky at (300, 200), far from the ground under it.
      transformHandler.screenToWorldCoordinates = () => ({ x: 5, y: 5 });
      transformHandler.airToScreenCoordinates = () => ({ x: 300, y: 200 });
      transformHandler.worldToScreenCoordinates = () => ({ x: 0, y: 0 });
      return new WarshipSelectionController(
        game,
        eventBus,
        transformHandler,
        view,
      );
    }

    it("is picked where it's drawn, and the click is no attack", () => {
      const ui = controller();
      const click = new MouseUpEvent(310, 195);
      ui["onMouseUp"](click);
      expect(click.claimed).toBe(true);
      const [event] = eventBus.emit.mock.calls[0];
      expect(event).toBeInstanceOf(UnitSelectionEvent);
      expect(event.unit).toBe(sat);
    });

    it("isn't picked by a click away from it", () => {
      const ui = controller();
      const click = new MouseUpEvent(100, 100);
      ui["onMouseUp"](click);
      expect(click.claimed).toBe(false);
      expect(eventBus.emit).not.toHaveBeenCalled();
    });

    it("a rod from god, fired like a nuke, isn't picked", () => {
      const ui = controller();
      const rod = { ...sat, type: () => UnitType.RodFromGod };
      game.units = (...types: string[]) =>
        [rod].filter((u) => types.includes(u.type()));
      const click = new MouseUpEvent(305, 200);
      ui["onMouseUp"](click);
      expect(click.claimed).toBe(false);
      expect(eventBus.emit).not.toHaveBeenCalled();
    });

    it("is picked while it climbs, where it's drawn lower down", () => {
      const ui = controller();
      const climbing = {
        ...sat,
        isUnderConstruction: () => true,
        state: { constructionStartTick: 0, descending: false },
      };
      game.units = () => [climbing];
      game.ticks = () => 30;
      game.config = () => ({ orbitalLaunchTicks: () => 60 });
      // Drawn at the height it has climbed to, not orbit height.
      const asked: number[] = [];
      transformHandler.airToScreenCoordinates = (_c: unknown, alt: number) => {
        asked.push(alt);
        return alt < ORBIT_ALT * 0.9 ? { x: 300, y: 200 } : { x: 900, y: 900 };
      };
      ui["onMouseUp"](new MouseUpEvent(305, 200));
      const [event] = eventBus.emit.mock.calls[0];
      expect(event.unit).toBe(climbing);
      // Halfway through its climb: 1 - 0.5² of orbit height.
      expect(asked[0]).toBeCloseTo(0.75 * ORBIT_ALT);
    });
  });

  describe("a satellite in orbit", () => {
    const me = { id: () => 1 };
    const sat = {
      id: () => 5,
      type: () => UnitType.Satellite,
      isActive: () => true,
      tile: () => 505,
      owner: () => me,
      isUnderConstruction: () => false,
      state: { constructionStartTick: null, descending: false },
    };

    function controller() {
      game.myPlayer = () => me;
      game.units = () => [sat];
      game.isValidCoord = () => true;
      game.ref = (x: number, y: number) => y * 100 + x;
      game.isWater = () => true;
      game.manhattanDist = () => 50;
      eventBus.emit = vi.fn();
      transformHandler.screenToWorldCoordinates = () => ({ x: 5, y: 5 });
      transformHandler.airToScreenCoordinates = () => ({ x: 300, y: 200 });
      transformHandler.worldToScreenCoordinates = () => ({ x: 0, y: 0 });
      return new WarshipSelectionController(
        game,
        eventBus,
        transformHandler,
        view,
      );
    }

    it("is picked where it's drawn", () => {
      const ui = controller();
      ui["onMouseUp"](new MouseUpEvent(305, 205));
      const [event] = eventBus.emit.mock.calls[0];
      expect(event).toBeInstanceOf(UnitSelectionEvent);
      expect(event.unit).toBe(sat);
      expect(event.isSelected).toBe(true);
    });

    it("takes no orders: the next click only lets it go", () => {
      const ui = controller();
      ui["onUnitSelection"]({ isSelected: true, unit: sat } as never);
      const click = new MouseUpEvent(100, 100);
      ui["onMouseUp"](click);
      expect(click.claimed).toBe(true);
      const events = eventBus.emit.mock.calls.map(([e]: [unknown]) => e);
      expect(
        events.some((e: unknown) => e instanceof MoveWarshipIntentEvent),
      ).toBe(false);
      expect(events[0]).toBeInstanceOf(UnitSelectionEvent);
      expect((events[0] as UnitSelectionEvent).isSelected).toBe(false);
    });

    it("isn't gathered by a selection box", () => {
      const ui = controller();
      ui["onSelectionBoxComplete"]({
        startX: 0,
        startY: 0,
        endX: 1000,
        endY: 1000,
      } as never);
      const [event] = eventBus.emit.mock.calls[0];
      expect(event.units).toEqual([]);
    });
  });
});
