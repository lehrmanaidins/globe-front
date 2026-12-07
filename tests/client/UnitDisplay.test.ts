import {
  PlayerBuildableUnitType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { EventBus } from "@openfront/shared/EventBus";
import { describe, expect, test, vi } from "vitest";
import {
  BUILD_CATEGORIES,
  categoryOfUnit,
} from "../../src/client/BuildCategories";
import "../../src/client/hud/layers/UnitDisplay";
import type { UnitDisplay } from "../../src/client/hud/layers/UnitDisplay";
import {
  ConfirmGhostStructureEvent,
  FORWARDED_TOUCH_CLICK,
  ToggleStructureEvent,
  TouchGhostPlacementMoveEvent,
  TouchGhostPlacementSelectEvent,
} from "../../src/client/InputHandler";
import { KEYBOARD_DETECTED_EVENT } from "../../src/client/Platform";

function makeDisplay(
  ghostStructure: UnitType | null = null,
  disabledUnits: UnitType[] = [],
  tutorial = false,
  hasMissileSilo = false,
  /** The category whose list is open: Land (city, factory) unless given. */
  open: number | null = 0,
) {
  const player = {
    gold: () => 1000n,
    isAlive: () => true,
    units: (unitType: UnitType) =>
      hasMissileSilo && unitType === UnitType.MissileSilo ? [{}] : [],
  };
  const eventBus = new EventBus();
  const display = document.createElement("unit-display") as UnitDisplay;
  const inputHandler = {
    setGhostStructure: vi.fn((unitType: PlayerBuildableUnitType | null) => {
      if (display.uiState.ghostStructure !== null && unitType === null) {
        eventBus.emit(new ToggleStructureEvent(null));
      }
      display.uiState.ghostStructure = unitType;
    }),
    setBuildCategory: vi.fn((slot: number | null) => {
      display.uiState.buildCategory = slot;
    }),
  };
  display.game = {
    myPlayer: () => player,
    inSpawnPhase: () => false,
    config: () => ({
      isUnitDisabled: (unitType: UnitType) => disabledUnits.includes(unitType),
      gameConfig: () => ({ tutorial }),
    }),
  } as any;
  display.eventBus = eventBus;
  display.inputHandler = inputHandler as any;
  display.uiState = {
    ghostStructure,
    upgradeMultiplier: 1,
    buildCategory: open,
  } as any;
  if (tutorial) display.classList.add("hidden");
  display.init();
  document.body.appendChild(display);
  display.requestUpdate();
  return { display, inputHandler, eventBus };
}

/**
 * Lets the bar render twice: its open list is placed from the category tile,
 * so it appears in the render after the tiles.
 */
async function settle(display: UnitDisplay) {
  await display.updateComplete;
  await display.updateComplete;
  await display.updateComplete;
}

const UNIT_OF_KEY: Record<string, UnitType> = {
  city: UnitType.City,
  factory: UnitType.Factory,
  port: UnitType.Port,
  defense_post: UnitType.DefensePost,
  missile_silo: UnitType.MissileSilo,
  sam_launcher: UnitType.SAMLauncher,
  warship: UnitType.Warship,
  atom_bomb: UnitType.AtomBomb,
  hydrogen_bomb: UnitType.HydrogenBomb,
  mirv: UnitType.MIRV,
  rod_from_god: UnitType.RodFromGod,
};

/** Opens a unit's category and returns its row in the list. */
async function openItem(display: UnitDisplay, key: string) {
  display.uiState.buildCategory = categoryOfUnit(UNIT_OF_KEY[key]);
  display.requestUpdate();
  await settle(display);
  return unitItem(display, key);
}

/** A unit's row in the open category's list. */
function unitItem(display: UnitDisplay, key: string): HTMLElement {
  return display.querySelector<HTMLElement>(`[data-unit="${key}"]`)!;
}

/**
 * Platform.hasKeyboard reports no keyboard on a touch device that has not
 * typed yet. jsdom answers every media query with "no match", so the coarse
 * pointer has to be faked for the touch case.
 */
async function withCoarsePointer(run: () => void | Promise<void>) {
  await withMediaQueries((query) => query.includes("pointer: coarse"), run);
}

/** A portrait screen narrower than lg, where the bar is a column on the right edge. */
async function withSideBar(run: () => void | Promise<void>) {
  await withMediaQueries(
    (query) =>
      query.includes("orientation: portrait") ||
      query.includes("pointer: coarse"),
    run,
  );
}

async function withMediaQueries(
  matches: (query: string) => boolean,
  run: () => void | Promise<void>,
) {
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: matches(query),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  try {
    await run();
  } finally {
    window.matchMedia = original;
  }
}

function dispatchTouch(target: EventTarget, type: string, identifier: number) {
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, "changedTouches", {
    value: [{ identifier, clientX: 10, clientY: 10 }],
  });
  target.dispatchEvent(event);
}

describe("mobile UnitDisplay layout", () => {
  test("is a row, and a vertically scrolling column below lg in portrait", async () => {
    const { display } = makeDisplay();
    try {
      await settle(display);

      const scroller = display.querySelector(".unit-display-scroll");
      const grid = scroller?.querySelector<HTMLElement>(".unit-display-grid");
      expect(scroller).not.toBeNull();
      expect(scroller?.classList.contains("overflow-x-auto")).toBe(true);
      // No touch panning: a drag from a button goes to the map, whichever
      // way it heads.
      expect(scroller?.classList.contains("touch-none")).toBe(true);
      expect(scroller?.classList.contains("lg:overflow-visible")).toBe(true);
      expect(scroller?.classList.contains("side-bar:overflow-y-auto")).toBe(
        true,
      );
      expect(grid?.classList.contains("grid-flow-col")).toBe(true);
      expect(grid?.classList.contains("auto-cols-fr")).toBe(true);
      expect(grid?.classList.contains("lg:auto-cols-max")).toBe(true);
      expect(grid?.classList.contains("side-bar:grid-flow-row")).toBe(true);
      expect(grid?.classList.contains("side-bar:grid-cols-1")).toBe(true);
      // One tile per category.
      expect(grid?.children).toHaveLength(BUILD_CATEGORIES.length);
    } finally {
      display.remove();
    }
  });

  test("a disabled unit leaves its list, and a category with none left has no tile", async () => {
    const { display } = makeDisplay(null, [UnitType.City, UnitType.Port]);
    try {
      await settle(display);

      const grid = display.querySelector<HTMLElement>(".unit-display-grid");
      expect(grid?.children).toHaveLength(BUILD_CATEGORIES.length - 1);
      expect(
        display.querySelector('[data-category="coast_installations"]'),
      ).toBeNull();
      expect(display.querySelector('[data-unit="city"]')).toBeNull();
      expect(display.querySelector('[data-unit="factory"]')).not.toBeNull();
    } finally {
      display.remove();
    }
  });

  test("the build bar opts into radial-menu click-through", async () => {
    const { display } = makeDisplay();
    try {
      await settle(display);

      const root = display.querySelector(".unit-display-root");
      expect(root?.hasAttribute("data-radial-click-through")).toBe(true);
    } finally {
      display.remove();
    }
  });

  test("button hover backgrounds are limited to fine pointers", async () => {
    const { display } = makeDisplay();
    try {
      await settle(display);
      const cityButton = display.querySelector(".unit-display-grid > * > div");
      const classes = [...(cityButton?.classList ?? [])];

      expect(classes.some((c) => c.startsWith("hover:"))).toBe(false);
      expect(classes.some((c) => c.startsWith("pointer-fine:hover:"))).toBe(
        true,
      );
    } finally {
      display.remove();
    }
  });

  test("shows the hotkeys when a keyboard is present", async () => {
    const { display } = makeDisplay();
    try {
      await settle(display);

      const hotkeys = display.querySelectorAll(".unit-display-hotkey");
      expect(hotkeys.length).toBeGreaterThan(0);
    } finally {
      display.remove();
    }
  });

  test("does not show hotkeys when there is no keyboard", async () => {
    await withCoarsePointer(async () => {
      const { display } = makeDisplay();
      try {
        await settle(display);

        expect(display.querySelectorAll(".unit-display-hotkey")).toHaveLength(
          0,
        );
      } finally {
        display.remove();
      }
    });
  });

  test("holding a build button shows its details without selecting it", async () => {
    vi.useFakeTimers();
    try {
      const { display, inputHandler } = makeDisplay();
      try {
        await settle(display);
        const cityItem = unitItem(display, "city");
        cityItem.dispatchEvent(
          new PointerEvent("pointerdown", {
            button: 0,
            clientX: 10,
            clientY: 10,
            pointerId: 1,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        dispatchTouch(cityItem, "touchstart", 42);

        vi.advanceTimersByTime(500);
        await settle(display);

        // The details are visible, even though the device has no mouse.
        const tooltip = display.querySelector(".unit-display-tooltip");
        expect(tooltip).not.toBeNull();
        expect(tooltip?.classList.contains("block")).toBe(true);
        expect(tooltip?.classList.contains("pointer-fine:block")).toBe(false);

        // Releasing the hold must not build anything.
        cityItem.dispatchEvent(
          new PointerEvent("pointerup", {
            button: 0,
            clientX: 10,
            clientY: 10,
            pointerId: 1,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        dispatchTouch(cityItem, "touchend", 42);
        cityItem
          .querySelector("div > div")
          ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        expect(inputHandler.setGhostStructure).not.toHaveBeenCalled();
      } finally {
        display.remove();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("a short tap on a build button still selects it", async () => {
    vi.useFakeTimers();
    try {
      const { display, inputHandler } = makeDisplay();
      try {
        await settle(display);
        const cityItem = unitItem(display, "city");
        cityItem.dispatchEvent(
          new PointerEvent("pointerdown", {
            button: 0,
            clientX: 10,
            clientY: 10,
            pointerId: 1,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        vi.advanceTimersByTime(100);
        cityItem.dispatchEvent(
          new PointerEvent("pointerup", {
            button: 0,
            clientX: 10,
            clientY: 10,
            pointerId: 1,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        cityItem
          .querySelector("div > div")
          ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

        expect(inputHandler.setGhostStructure).toHaveBeenCalledWith(
          UnitType.City,
          "GUIclick",
        );
        expect(display.querySelector(".unit-display-tooltip")).toBeNull();
      } finally {
        display.remove();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("a touch build selection enables touch placement mode", async () => {
    vi.useFakeTimers();
    try {
      const { display, eventBus } = makeDisplay();
      try {
        const selected: TouchGhostPlacementSelectEvent[] = [];
        eventBus.on(TouchGhostPlacementSelectEvent, (event) =>
          selected.push(event),
        );
        await settle(display);
        const cityItem = unitItem(display, "city");
        const button = cityItem.querySelector("div > div") as HTMLElement;
        cityItem.dispatchEvent(
          new PointerEvent("pointerdown", {
            button: 0,
            pointerId: 1,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        dispatchTouch(cityItem, "touchstart", 42);
        cityItem.dispatchEvent(
          new PointerEvent("pointerup", {
            button: 0,
            pointerId: 1,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        dispatchTouch(cityItem, "touchend", 42);
        button.dispatchEvent(
          new PointerEvent("click", {
            pointerId: 1,
            pointerType: "touch",
            bubbles: true,
          }),
        );

        expect(selected).toHaveLength(1);
      } finally {
        display.remove();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("repeated touch taps reapply build highlights after toggling off", async () => {
    const { display, eventBus } = makeDisplay();
    try {
      const highlights: ToggleStructureEvent[] = [];
      eventBus.on(ToggleStructureEvent, (event) => highlights.push(event));
      await settle(display);
      // A pick closes the list, so each tap opens it again first.
      const tap = async () =>
        (await openItem(display, "sam_launcher"))
          .querySelector("div > div")!
          .dispatchEvent(
            new PointerEvent("click", {
              bubbles: true,
              pointerId: 1,
              pointerType: "touch",
            }),
          );

      await tap();
      expect(highlights[highlights.length - 1]?.structureTypes).toEqual([
        UnitType.SAMLauncher,
        UnitType.Radar,
      ]);
      await settle(display);

      await tap();
      expect(highlights[highlights.length - 1]?.structureTypes).toBeNull();
      await settle(display);

      await tap();
      expect(highlights[highlights.length - 1]?.structureTypes).toEqual([
        UnitType.SAMLauncher,
        UnitType.Radar,
      ]);
    } finally {
      display.remove();
    }
  });

  test("touch pointer leave does not clear a selected build highlight", async () => {
    const { display, eventBus } = makeDisplay();
    try {
      const highlights: ToggleStructureEvent[] = [];
      eventBus.on(ToggleStructureEvent, (event) => highlights.push(event));
      await settle(display);
      const button = unitItem(display, "city").firstElementChild as HTMLElement;

      button.dispatchEvent(
        new PointerEvent("click", {
          bubbles: true,
          pointerId: 1,
          pointerType: "touch",
        }),
      );
      button.dispatchEvent(
        new PointerEvent("pointerleave", {
          bubbles: true,
          pointerId: 1,
          pointerType: "touch",
        }),
      );
      button.dispatchEvent(new MouseEvent("mouseleave"));

      expect(highlights[highlights.length - 1]?.structureTypes).toEqual([
        UnitType.City,
      ]);

      // A real mouse leaving the button is a desktop hover ending: it clears.
      button.dispatchEvent(
        new PointerEvent("pointerleave", {
          bubbles: true,
          pointerId: 2,
          pointerType: "mouse",
        }),
      );
      expect(highlights[highlights.length - 1]?.structureTypes).toBeNull();
    } finally {
      display.remove();
    }
  });

  test("mouse leave clears the hover highlight while a unit is selected", async () => {
    const { display, eventBus } = makeDisplay(UnitType.City);
    try {
      const highlights: ToggleStructureEvent[] = [];
      eventBus.on(ToggleStructureEvent, (event) => highlights.push(event));
      await settle(display);
      const button = unitItem(display, "city").firstElementChild as HTMLElement;

      button.dispatchEvent(
        new PointerEvent("pointerenter", {
          pointerId: 1,
          pointerType: "mouse",
        }),
      );
      expect(highlights[highlights.length - 1]?.structureTypes).toEqual([
        UnitType.City,
      ]);
      button.dispatchEvent(
        new PointerEvent("pointerleave", {
          pointerId: 1,
          pointerType: "mouse",
        }),
      );
      expect(highlights[highlights.length - 1]?.structureTypes).toBeNull();
    } finally {
      display.remove();
    }
  });

  test("a touch tap forwarded as a MouseEvent enables touch placement mode", async () => {
    const { display, eventBus } = makeDisplay();
    try {
      const selected: TouchGhostPlacementSelectEvent[] = [];
      eventBus.on(TouchGhostPlacementSelectEvent, (event) =>
        selected.push(event),
      );
      await settle(display);
      const button = unitItem(display, "city").firstElementChild as HTMLElement;
      const click = new MouseEvent("click", { bubbles: true });
      Object.defineProperty(click, FORWARDED_TOUCH_CLICK, { value: true });
      button.dispatchEvent(click);

      expect(selected).toHaveLength(1);
    } finally {
      display.remove();
    }
  });

  test("an iOS-style MouseEvent click after touchend enters touch placement mode", async () => {
    const { display, eventBus } = makeDisplay();
    try {
      const selected: TouchGhostPlacementSelectEvent[] = [];
      const highlights: ToggleStructureEvent[] = [];
      eventBus.on(TouchGhostPlacementSelectEvent, (event) =>
        selected.push(event),
      );
      eventBus.on(ToggleStructureEvent, (event) => highlights.push(event));
      await settle(display);
      const item = unitItem(display, "city").firstElementChild as HTMLElement;

      item.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          pointerId: 7,
          pointerType: "touch",
        }),
      );
      dispatchTouch(item, "touchstart", 43);
      item.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          pointerId: 7,
          pointerType: "touch",
        }),
      );
      dispatchTouch(item, "touchend", 43);
      item.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));

      expect(selected).toHaveLength(1);
      expect(highlights[highlights.length - 1]?.structureTypes).toEqual([
        UnitType.City,
      ]);
    } finally {
      display.remove();
    }
  });

  test("a second touchstart invalidates a pending iOS-style click", async () => {
    const { display, eventBus } = makeDisplay();
    try {
      const selected: TouchGhostPlacementSelectEvent[] = [];
      eventBus.on(TouchGhostPlacementSelectEvent, (event) =>
        selected.push(event),
      );
      await settle(display);
      const item = unitItem(display, "city").firstElementChild as HTMLElement;

      dispatchTouch(item, "touchstart", 43);
      dispatchTouch(item, "touchend", 43);
      dispatchTouch(item, "touchstart", 44);
      item.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));

      expect(selected).toHaveLength(0);
    } finally {
      display.remove();
    }
  });

  test("a hold without a generated click does not suppress the next mouse click", async () => {
    vi.useFakeTimers();
    try {
      const { display, inputHandler } = makeDisplay();
      try {
        await settle(display);
        const cityItem = unitItem(display, "city");
        cityItem.dispatchEvent(
          new PointerEvent("pointerdown", {
            button: 0,
            pointerId: 1,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        dispatchTouch(cityItem, "touchstart", 42);
        vi.advanceTimersByTime(500);
        cityItem.dispatchEvent(
          new PointerEvent("pointerup", {
            button: 0,
            pointerId: 1,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        dispatchTouch(cityItem, "touchend", 42);

        cityItem.dispatchEvent(
          new PointerEvent("pointerdown", {
            button: 0,
            pointerId: 2,
            pointerType: "mouse",
            bubbles: true,
          }),
        );
        cityItem
          .querySelector("div > div")
          ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

        expect(inputHandler.setGhostStructure).toHaveBeenCalledWith(
          UnitType.City,
          "GUIclick",
        );
      } finally {
        display.remove();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("the peek ends when the button is released", async () => {
    vi.useFakeTimers();
    try {
      const { display } = makeDisplay();
      try {
        await settle(display);
        const cityItem = unitItem(display, "city");
        cityItem.dispatchEvent(
          new PointerEvent("pointerdown", {
            button: 0,
            clientX: 10,
            clientY: 10,
            pointerId: 1,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        vi.advanceTimersByTime(500);
        await settle(display);
        expect(display.querySelector(".unit-display-tooltip")).not.toBeNull();

        cityItem.dispatchEvent(
          new PointerEvent("pointerup", {
            button: 0,
            clientX: 10,
            clientY: 10,
            pointerId: 1,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        await settle(display);

        expect(display.querySelector(".unit-display-tooltip")).toBeNull();
      } finally {
        display.remove();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("pointer cancellation does not hide the peek before touch release", async () => {
    vi.useFakeTimers();
    try {
      const { display } = makeDisplay();
      try {
        await settle(display);
        const cityItem = unitItem(display, "city");

        cityItem.dispatchEvent(
          new PointerEvent("pointerdown", {
            button: 0,
            pointerId: 1,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        dispatchTouch(cityItem, "touchstart", 42);
        vi.advanceTimersByTime(500);
        await settle(display);
        expect(display.querySelector(".unit-display-tooltip")).not.toBeNull();

        cityItem.dispatchEvent(
          new PointerEvent("pointercancel", {
            button: 0,
            pointerId: 1,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        vi.advanceTimersByTime(1300);
        await settle(display);
        expect(display.querySelector(".unit-display-tooltip")).not.toBeNull();

        dispatchTouch(cityItem, "touchend", 42);
        await settle(display);
        expect(display.querySelector(".unit-display-tooltip")).toBeNull();
      } finally {
        display.remove();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("touch cancellation hides the peek after its grace period", async () => {
    vi.useFakeTimers();
    try {
      const { display } = makeDisplay();
      try {
        await settle(display);
        const cityItem = unitItem(display, "city");
        cityItem.dispatchEvent(
          new PointerEvent("pointerdown", {
            button: 0,
            pointerId: 1,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        dispatchTouch(cityItem, "touchstart", 42);
        vi.advanceTimersByTime(500);
        await settle(display);
        expect(display.querySelector(".unit-display-tooltip")).not.toBeNull();

        cityItem.dispatchEvent(
          new PointerEvent("pointercancel", {
            button: 0,
            pointerId: 1,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        dispatchTouch(cityItem, "touchcancel", 42);
        vi.advanceTimersByTime(1300);
        await settle(display);

        expect(display.querySelector(".unit-display-tooltip")).toBeNull();
      } finally {
        display.remove();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("unrelated pointer cancellation does not stop or dismiss the peek", async () => {
    vi.useFakeTimers();
    try {
      const { display } = makeDisplay();
      try {
        await settle(display);
        const cityItem = unitItem(display, "city");
        cityItem.dispatchEvent(
          new PointerEvent("pointerdown", {
            button: 0,
            pointerId: 1,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        dispatchTouch(cityItem, "touchstart", 42);
        vi.advanceTimersByTime(500);
        await settle(display);

        document.body.dispatchEvent(
          new PointerEvent("pointercancel", {
            pointerId: 2,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        document.body.dispatchEvent(
          new PointerEvent("pointerup", {
            pointerId: 2,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        vi.advanceTimersByTime(1300);
        await settle(display);

        expect(display.querySelector(".unit-display-tooltip")).not.toBeNull();
        dispatchTouch(cityItem, "touchend", 42);
        await settle(display);
        expect(display.querySelector(".unit-display-tooltip")).toBeNull();
      } finally {
        display.remove();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("a canceled build touch gets a grace period while another touch remains down", async () => {
    vi.useFakeTimers();
    try {
      const { display } = makeDisplay();
      try {
        await settle(display);
        const cityItem = unitItem(display, "city");

        dispatchTouch(document.body, "touchstart", 7);
        cityItem.dispatchEvent(
          new PointerEvent("pointerdown", {
            button: 0,
            pointerId: 1,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        dispatchTouch(cityItem, "touchstart", 42);
        vi.advanceTimersByTime(500);
        await settle(display);
        expect(display.querySelector(".unit-display-tooltip")).not.toBeNull();

        cityItem.dispatchEvent(
          new PointerEvent("pointercancel", {
            button: 0,
            pointerId: 1,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        vi.advanceTimersByTime(1300);
        await settle(display);

        expect(display.querySelector(".unit-display-tooltip")).toBeNull();
        dispatchTouch(document.body, "touchend", 7);
      } finally {
        display.remove();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("a canceled touch does not leave the next click suppressed", async () => {
    vi.useFakeTimers();
    try {
      const { display, inputHandler } = makeDisplay();
      try {
        await settle(display);
        const cityItem = unitItem(display, "city");
        const button = cityItem.querySelector("div > div") as HTMLElement;
        cityItem.dispatchEvent(
          new PointerEvent("pointerdown", {
            button: 0,
            pointerId: 1,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        dispatchTouch(cityItem, "touchstart", 42);
        vi.advanceTimersByTime(500);
        await settle(display);

        cityItem.dispatchEvent(
          new PointerEvent("pointercancel", {
            button: 0,
            pointerId: 1,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        dispatchTouch(cityItem, "touchcancel", 42);
        button.dispatchEvent(
          new PointerEvent("click", {
            pointerId: 1,
            pointerType: "touch",
            bubbles: true,
          }),
        );

        expect(inputHandler.setGhostStructure).toHaveBeenCalledWith(
          UnitType.City,
          "GUIclick",
        );
      } finally {
        display.remove();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("touch tap on an unbuildable button preserves the selected ghost highlight", async () => {
    const { display, inputHandler, eventBus } = makeDisplay(
      UnitType.SAMLauncher,
    );
    try {
      const emitted: ToggleStructureEvent[] = [];
      eventBus.on(ToggleStructureEvent, (event) => emitted.push(event));
      (display as any).playerBuildables = [
        { type: UnitType.City, cost: 1001n },
      ];
      await settle(display);
      const cityItem = unitItem(display, "city");
      const button = cityItem.querySelector("div > div") as HTMLElement;
      button.dispatchEvent(
        new PointerEvent("pointerenter", {
          pointerId: 1,
          pointerType: "mouse",
        }),
      );
      cityItem.dispatchEvent(
        new PointerEvent("pointerdown", {
          button: 0,
          pointerId: 1,
          pointerType: "touch",
          bubbles: true,
        }),
      );
      dispatchTouch(cityItem, "touchstart", 42);
      cityItem.dispatchEvent(
        new PointerEvent("pointerup", {
          button: 0,
          pointerId: 1,
          pointerType: "touch",
          bubbles: true,
        }),
      );
      dispatchTouch(cityItem, "touchend", 42);
      button.dispatchEvent(
        new PointerEvent("click", {
          pointerId: 1,
          pointerType: "touch",
          bubbles: true,
        }),
      );

      expect(inputHandler.setGhostStructure).not.toHaveBeenCalled();
      expect(emitted[0]?.structureTypes).toEqual([UnitType.City]);
      expect(emitted[emitted.length - 1]?.structureTypes).toEqual([
        UnitType.SAMLauncher,
        UnitType.Radar,
      ]);
    } finally {
      display.remove();
    }
  });

  test("the warship shift hint needs a keyboard", async () => {
    const { display } = makeDisplay();
    try {
      await settle(display);
      const warshipItem = await openItem(display, "warship");
      warshipItem.dispatchEvent(new MouseEvent("mouseenter"));
      await settle(display);

      const tooltip = display.querySelector(".unit-display-tooltip");
      expect(tooltip?.textContent).toContain("warship_shift_hint");
    } finally {
      display.remove();
    }
  });

  test("the warship shift hint is left out without a keyboard", async () => {
    await withCoarsePointer(async () => {
      const { display } = makeDisplay();
      try {
        await settle(display);
        const warshipItem = await openItem(display, "warship");
        warshipItem.dispatchEvent(new MouseEvent("mouseenter"));
        await settle(display);

        const tooltip = display.querySelector(".unit-display-tooltip");
        expect(tooltip).not.toBeNull();
        expect(tooltip?.textContent).not.toContain("warship_shift_hint");
      } finally {
        display.remove();
      }
    });
  });

  test("desktop hover tooltips render outside the horizontal scroller", async () => {
    const { display } = makeDisplay();
    try {
      await settle(display);
      const scroller = display.querySelector(".unit-display-scroll");
      const cityItem = unitItem(display, "city");
      cityItem?.dispatchEvent(new MouseEvent("mouseenter"));
      await settle(display);

      const tooltip = display.querySelector(".unit-display-tooltip");
      expect(tooltip).not.toBeNull();
      expect(scroller?.contains(tooltip)).toBe(false);
      // A mouse shows the tooltip at any width; a touch device does not.
      expect(tooltip?.classList.contains("pointer-fine:block")).toBe(true);
      expect(tooltip?.classList.contains("lg:block")).toBe(false);
    } finally {
      display.remove();
    }
  });

  test("a list row's details sit to its right, centred on it", async () => {
    const { display } = makeDisplay();
    try {
      await settle(display);
      const root = display.querySelector(".unit-display-root") as HTMLElement;
      const cityItem = unitItem(display, "city");
      root.getBoundingClientRect = () => ({ left: 10, top: 100 }) as DOMRect;
      cityItem.getBoundingClientRect = () =>
        ({ left: 60, right: 260, top: 140, width: 200, height: 32 }) as DOMRect;
      cityItem.dispatchEvent(new MouseEvent("mouseenter"));
      await settle(display);

      const tooltip = display.querySelector(
        ".unit-display-tooltip",
      ) as HTMLElement;
      // Beside the row, so it covers none of the others.
      expect(tooltip.style.left).toBe("256px");
      expect(tooltip.style.top).toBe("56px");
      expect(tooltip.classList.contains("-translate-y-1/2")).toBe(true);
    } finally {
      display.remove();
    }
  });

  test("a category tile's name shows above it, until its list is open", async () => {
    const { display } = makeDisplay(null, [], false, false, null);
    try {
      await settle(display);
      const root = display.querySelector(".unit-display-root") as HTMLElement;
      const tile = display.querySelector<HTMLElement>(
        '[data-category="ships"]',
      )!;
      root.getBoundingClientRect = () => ({ left: 10, top: 100 }) as DOMRect;
      tile.getBoundingClientRect = () =>
        ({ left: 60, top: 140, width: 40 }) as DOMRect;
      tile.dispatchEvent(new MouseEvent("mouseenter"));
      await settle(display);

      const tooltip = display.querySelector<HTMLElement>(
        ".unit-display-category-tooltip",
      )!;
      expect(tooltip.textContent?.trim()).toBe("build_menu.category.ships");
      expect(tooltip.style.left).toBe("70px");
      expect(tooltip.style.top).toBe("36px");

      display.uiState.buildCategory = 3;
      display.requestUpdate();
      await settle(display);
      expect(
        display.querySelector(".unit-display-category-tooltip"),
      ).toBeNull();
    } finally {
      display.remove();
    }
  });

  test("fades the end of the row that still hides actions", async () => {
    const { display } = makeDisplay();
    try {
      await settle(display);
      const root = display.querySelector(".unit-display-root") as HTMLElement;
      const scroller = display.querySelector(
        ".unit-display-scroll",
      ) as HTMLElement;
      Object.defineProperty(scroller, "scrollWidth", {
        value: 500,
        configurable: true,
      });
      Object.defineProperty(scroller, "clientWidth", {
        value: 200,
        configurable: true,
      });
      Object.defineProperty(scroller, "scrollLeft", {
        value: 0,
        configurable: true,
      });

      scroller.dispatchEvent(new Event("scroll"));
      await settle(display);

      expect(root.classList.contains("unit-display-more-end")).toBe(true);
      expect(root.classList.contains("unit-display-more-start")).toBe(false);

      Object.defineProperty(scroller, "scrollLeft", {
        value: 300,
        configurable: true,
      });
      scroller.dispatchEvent(new Event("scroll"));
      await settle(display);

      expect(root.classList.contains("unit-display-more-end")).toBe(false);
      expect(root.classList.contains("unit-display-more-start")).toBe(true);
    } finally {
      display.remove();
    }
  });

  test("does not fade an edge when every action fits", async () => {
    const { display } = makeDisplay();
    try {
      await settle(display);
      const root = display.querySelector(".unit-display-root") as HTMLElement;
      const scroller = display.querySelector(
        ".unit-display-scroll",
      ) as HTMLElement;
      Object.defineProperty(scroller, "scrollWidth", {
        value: 200,
        configurable: true,
      });
      Object.defineProperty(scroller, "clientWidth", {
        value: 200,
        configurable: true,
      });

      scroller.dispatchEvent(new Event("scroll"));
      await settle(display);

      expect(root.classList.contains("unit-display-more-end")).toBe(false);
      expect(root.classList.contains("unit-display-more-start")).toBe(false);
    } finally {
      display.remove();
    }
  });

  test("tapping the selected item requests cancellation", async () => {
    const { display, inputHandler } = makeDisplay(UnitType.City);
    try {
      await settle(display);
      const cityButton = unitItem(display, "city").children[0] as
        | HTMLElement
        | undefined;

      expect(cityButton).toBeDefined();
      cityButton!.click();

      expect(inputHandler.setGhostStructure).toHaveBeenCalledWith(
        null,
        "GUIclick",
      );
    } finally {
      display.remove();
    }
  });
});

describe("dragging a build button onto the map", () => {
  function touch(type: string, x: number, y: number) {
    return new PointerEvent(type, {
      button: 0,
      clientX: x,
      clientY: y,
      pointerId: 7,
      pointerType: "touch",
      bubbles: true,
    });
  }

  async function setup(gold = 1000n) {
    const made = makeDisplay();
    await settle(made.display);
    // jsdom has no layout: the bar is a column on the right edge.
    const root = made.display.querySelector(
      ".unit-display-root",
    ) as HTMLElement;
    root.getBoundingClientRect = () =>
      ({ left: 340, right: 390, top: 200, bottom: 540 }) as DOMRect;
    const cityItem = unitItem(made.display, "city");
    const moves: TouchGhostPlacementMoveEvent[] = [];
    const confirms: ConfirmGhostStructureEvent[] = [];
    made.eventBus.on(TouchGhostPlacementMoveEvent, (e) => moves.push(e));
    made.eventBus.on(ConfirmGhostStructureEvent, (e) => confirms.push(e));
    if (gold !== 1000n) {
      (made.display.game.myPlayer() as any).gold = () => gold;
      (made.display as any).playerBuildables = [
        { type: UnitType.City, cost: 500n },
      ];
    }
    return { ...made, cityItem, moves, confirms };
  }

  test("picks the unit once the finger leaves the bar, and builds where it lets go", async () => {
    const { display, inputHandler, cityItem, moves, confirms } = await setup();
    try {
      cityItem.dispatchEvent(touch("pointerdown", 365, 220));
      // Still over the bar: nothing is picked yet.
      cityItem.dispatchEvent(touch("pointermove", 350, 222));
      expect(inputHandler.setGhostStructure).not.toHaveBeenCalled();

      cityItem.dispatchEvent(touch("pointermove", 300, 230));
      expect(inputHandler.setGhostStructure).toHaveBeenCalledWith(
        UnitType.City,
        "GUIclick",
      );
      cityItem.dispatchEvent(touch("pointermove", 200, 260));
      cityItem.dispatchEvent(touch("pointerup", 180, 270));

      // The unit rides above the finger, so the finger doesn't hide it.
      expect(moves.map((m) => [m.x, m.y])).toEqual([
        [300, 186],
        [200, 216],
        [180, 226],
      ]);
      expect(confirms).toHaveLength(1);
      // Where it can't be built, the unit is dropped rather than left held.
      expect(confirms[0].endsPlacement).toBe(true);
      // The release's click (if the browser makes one) must not toggle the
      // unit off again.
      cityItem
        .querySelector("div > div")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(inputHandler.setGhostStructure).toHaveBeenCalledTimes(1);
    } finally {
      display.remove();
    }
  });

  test("dragging the unit that's already held keeps it as it was", async () => {
    const { display, inputHandler, cityItem, confirms } = await setup();
    try {
      display.uiState.ghostStructure = UnitType.City;
      cityItem.dispatchEvent(touch("pointerdown", 365, 220));
      cityItem.dispatchEvent(touch("pointermove", 300, 230));
      cityItem.dispatchEvent(touch("pointerup", 200, 260));

      // Picking it again would raise its upgrade multiplier.
      expect(inputHandler.setGhostStructure).not.toHaveBeenCalled();
      expect(display.uiState.ghostStructure).toBe(UnitType.City);
      expect(confirms).toHaveLength(1);
    } finally {
      display.remove();
    }
  });

  test("letting go back over the bar cancels", async () => {
    const { display, inputHandler, cityItem, confirms } = await setup();
    try {
      cityItem.dispatchEvent(touch("pointerdown", 365, 220));
      cityItem.dispatchEvent(touch("pointermove", 300, 230));
      cityItem.dispatchEvent(touch("pointerup", 360, 300));

      expect(confirms).toHaveLength(0);
      expect(inputHandler.setGhostStructure).toHaveBeenLastCalledWith(
        null,
        "GUIclick",
      );
    } finally {
      display.remove();
    }
  });

  test("a cancelled touch drops the unit", async () => {
    const { display, inputHandler, cityItem, confirms } = await setup();
    try {
      cityItem.dispatchEvent(touch("pointerdown", 365, 220));
      cityItem.dispatchEvent(touch("pointermove", 300, 230));
      cityItem.dispatchEvent(touch("pointercancel", 300, 230));

      expect(confirms).toHaveLength(0);
      expect(inputHandler.setGhostStructure).toHaveBeenLastCalledWith(
        null,
        "GUIclick",
      );
    } finally {
      display.remove();
    }
  });

  test("a press that stays on the bar is not a drag", async () => {
    const { display, inputHandler, cityItem, moves, confirms } = await setup();
    try {
      cityItem.dispatchEvent(touch("pointerdown", 365, 220));
      cityItem.dispatchEvent(touch("pointermove", 362, 226));
      cityItem.dispatchEvent(touch("pointerup", 362, 226));

      expect(moves).toHaveLength(0);
      expect(confirms).toHaveLength(0);
      expect(inputHandler.setGhostStructure).not.toHaveBeenCalled();
    } finally {
      display.remove();
    }
  });

  test("a unit the player can't afford is not dragged out", async () => {
    const { display, inputHandler, cityItem, moves, confirms } =
      await setup(100n);
    try {
      cityItem.dispatchEvent(touch("pointerdown", 365, 220));
      cityItem.dispatchEvent(touch("pointermove", 300, 230));
      cityItem.dispatchEvent(touch("pointerup", 200, 260));

      expect(moves).toHaveLength(0);
      expect(confirms).toHaveLength(0);
      expect(inputHandler.setGhostStructure).not.toHaveBeenCalled();
    } finally {
      display.remove();
    }
  });
});

describe("UnitDisplay as a side column below lg in portrait", () => {
  test("places the tooltip left of the item, centred on it", async () => {
    await withSideBar(async () => {
      const { display } = makeDisplay();
      try {
        await settle(display);
        const root = display.querySelector(".unit-display-root") as HTMLElement;
        const cityItem = unitItem(display, "city");
        root.getBoundingClientRect = () =>
          ({ left: 340, top: 200, width: 50, height: 340 }) as DOMRect;
        cityItem.getBoundingClientRect = () =>
          ({ left: 343, top: 240, width: 44, height: 32 }) as DOMRect;
        cityItem.dispatchEvent(new MouseEvent("mouseenter"));
        await settle(display);

        const tooltip = display.querySelector(
          ".unit-display-tooltip",
        ) as HTMLElement;
        // 6px left of the item and at its middle, in the bar's coordinates;
        // the transform pulls the box fully left and half up from there.
        expect(tooltip.style.left).toBe("-3px");
        expect(tooltip.style.top).toBe("56px");
        expect(tooltip.classList.contains("-translate-x-full")).toBe(true);
        expect(tooltip.classList.contains("-translate-y-1/2")).toBe(true);
      } finally {
        display.remove();
      }
    });
  });

  test("keeps the tooltip on the screen vertically", async () => {
    await withSideBar(async () => {
      const { display } = makeDisplay();
      try {
        await settle(display);
        const root = display.querySelector(".unit-display-root") as HTMLElement;
        const cityItem = unitItem(display, "city");
        root.getBoundingClientRect = () =>
          ({ left: 340, top: 10, width: 50, height: 340 }) as DOMRect;
        cityItem.getBoundingClientRect = () =>
          ({ left: 343, top: 12, width: 44, height: 32 }) as DOMRect;
        cityItem.dispatchEvent(new MouseEvent("mouseenter"));
        await settle(display);

        const tooltip = display.querySelector(
          ".unit-display-tooltip",
        ) as HTMLElement;
        // Centred on the item (y 28) it would start at y -32, off the top.
        tooltip.getBoundingClientRect = () =>
          ({ left: 200, top: -32, width: 130, height: 120 }) as DOMRect;
        display.requestUpdate();
        await settle(display);

        // Pushed down to the 8px margin: top 8, so its centre is at y 68,
        // which is 58 in the bar's coordinates.
        expect(parseFloat(tooltip.style.top)).toBe(58);
      } finally {
        display.remove();
      }
    });
  });

  test("fades the end of the column that still hides actions", async () => {
    await withSideBar(async () => {
      const { display } = makeDisplay();
      try {
        await settle(display);
        const root = display.querySelector(".unit-display-root") as HTMLElement;
        const scroller = display.querySelector(
          ".unit-display-scroll",
        ) as HTMLElement;
        const set = (name: string, value: number) =>
          Object.defineProperty(scroller, name, { value, configurable: true });
        set("scrollHeight", 340);
        set("clientHeight", 280);
        set("scrollTop", 0);
        // The row's measures must not count in the column.
        set("scrollWidth", 50);
        set("clientWidth", 50);

        scroller.dispatchEvent(new Event("scroll"));
        await settle(display);
        expect(root.classList.contains("unit-display-more-end")).toBe(true);
        expect(root.classList.contains("unit-display-more-start")).toBe(false);

        set("scrollTop", 60);
        scroller.dispatchEvent(new Event("scroll"));
        await settle(display);
        expect(root.classList.contains("unit-display-more-end")).toBe(false);
        expect(root.classList.contains("unit-display-more-start")).toBe(true);
      } finally {
        display.remove();
      }
    });
  });
});

describe("UnitDisplay tiles", () => {
  test("each tile is named after its unit, with its count, and says whether it is armed", async () => {
    const { display } = makeDisplay(UnitType.Port, [], false, false, null);
    try {
      await settle(display);

      const tiles = display.querySelectorAll('[role="button"]');
      expect(tiles).toHaveLength(BUILD_CATEGORIES.length);
      // The label replaces the tile's own text, so it carries the count.
      expect(tiles[0].getAttribute("aria-label")).toBe(
        "build_menu.category.land_installations, 0",
      );
      // The armed port's category is pressed.
      const pressed = [...tiles].filter(
        (tile) => tile.getAttribute("aria-pressed") === "true",
      );
      expect(pressed).toHaveLength(1);
      expect(
        pressed[0].closest("[data-category]")?.getAttribute("data-category"),
      ).toBe("coast_installations");

      // Its list names each unit, with its count, and presses the armed one.
      const port = (await openItem(display, "port")).querySelector(
        '[role="menuitem"]',
      );
      expect(port?.getAttribute("aria-label")).toBe("unit_type.port, 0");
      expect(port?.getAttribute("aria-pressed")).toBe("true");
    } finally {
      display.remove();
    }
  });

  test("a unit that costs more than my gold is marked and a click does not pick it", async () => {
    const { display, inputHandler } = makeDisplay();
    try {
      (display as any).playerBuildables = [
        { type: UnitType.City, cost: 1001n },
      ];
      display.requestUpdate();
      await settle(display);

      const city = display.querySelector<HTMLElement>(
        '[data-unit="city"] > [role="menuitem"]',
      );
      const factory = display.querySelector(
        '[data-unit="factory"] > [role="menuitem"]',
      );
      expect(city?.getAttribute("aria-disabled")).toBe("true");
      expect(factory?.getAttribute("aria-disabled")).toBe("false");

      city?.click();
      expect(inputHandler.setGhostStructure).not.toHaveBeenCalled();
    } finally {
      display.remove();
    }
  });

  test("the details show a unit's price", async () => {
    const { display } = makeDisplay();
    try {
      (display as any).playerBuildables = [
        { type: UnitType.City, cost: 1000n },
      ];
      display.requestUpdate();
      await settle(display);
      display
        .querySelector('[data-unit="city"]')
        ?.dispatchEvent(new MouseEvent("mouseenter"));
      await settle(display);

      expect(
        display.querySelector(".unit-display-tooltip")?.textContent,
      ).toContain("1.00K");
    } finally {
      display.remove();
    }
  });

  test("shows a count for buildings and warships, none for bombs", async () => {
    const { display } = makeDisplay();
    try {
      // With a port and a silo, so no tile shows a lock in place of its count.
      (display.game.myPlayer() as any).units = () => [{}];
      display.requestUpdate();
      await settle(display);

      const count = async (unit: string) =>
        (await openItem(display, unit)).querySelector("[data-unit-count]");
      expect(await count("city")).not.toBeNull();
      expect(await count("warship")).not.toBeNull();
      expect(await count("atom_bomb")).toBeNull();
    } finally {
      display.remove();
    }
  });

  test("the grid holds only the tiles, and each tile comes first in its item", async () => {
    const { display } = makeDisplay(null, [UnitType.Factory]);
    try {
      await settle(display);

      const items = [
        ...(display.querySelector(".unit-display-grid")?.children ?? []),
      ];
      // One per category: Land keeps its tile with the city left in it.
      expect(items).toHaveLength(BUILD_CATEGORIES.length);
      for (const item of items) {
        expect(item.firstElementChild?.getAttribute("role")).toBe("button");
      }
    } finally {
      display.remove();
    }
  });
});

describe("why a unit cannot be built", () => {
  /** Gives my player the gold and the buildings a test asks for. */
  function own(display: UnitDisplay, gold: bigint, owned: UnitType[] = []) {
    const player = display.game.myPlayer() as any;
    player.gold = vi.fn(() => gold);
    player.units = vi.fn((unitType: UnitType) =>
      owned.includes(unitType) ? [{}] : [],
    );
    (display as any).playerBuildables = [
      { type: UnitType.City, cost: 1000n },
      { type: UnitType.Warship, cost: 500n },
      { type: UnitType.AtomBomb, cost: 750n },
    ];
    display.requestUpdate();
    return player;
  }

  /** A unit's row button, with its category's list opened. */
  const tile = async (display: UnitDisplay, unit: string) =>
    (await openItem(display, unit))?.querySelector<HTMLElement>(
      '[role="menuitem"]',
    ) ?? null;

  test("canBuild is true exactly when the unit is ready, and answers as before", () => {
    const { display } = makeDisplay(null, [UnitType.Factory]);
    try {
      const cases: [bigint, UnitType[], UnitType, boolean][] = [
        [1000n, [], UnitType.City, true],
        [999n, [], UnitType.City, false],
        [1000n, [], UnitType.AtomBomb, false],
        [1000n, [UnitType.MissileSilo], UnitType.AtomBomb, true],
        [1000n, [], UnitType.Warship, false],
        [1000n, [UnitType.Port], UnitType.Warship, true],
        [1000n, [], UnitType.Factory, false],
      ];
      for (const [gold, owned, unitType, buildable] of cases) {
        own(display, gold, owned);
        const ud = display as any;
        expect(ud.canBuild(unitType)).toBe(buildable);
        expect(ud.buildState(unitType) === "ready").toBe(buildable);
      }
    } finally {
      display.remove();
    }
  });

  test("a missing silo or port locks a unit even with the gold for it", async () => {
    const { display } = makeDisplay();
    try {
      own(display, 999n);
      await settle(display);
      expect((await tile(display, "city"))?.dataset.buildState).toBe("poor");
      expect((await tile(display, "atom_bomb"))?.dataset.buildState).toBe(
        "locked",
      );
      expect((await tile(display, "warship"))?.dataset.buildState).toBe(
        "locked",
      );

      own(display, 1000n);
      await settle(display);
      expect((await tile(display, "city"))?.dataset.buildState).toBe("ready");
      expect((await tile(display, "atom_bomb"))?.dataset.buildState).toBe(
        "locked",
      );

      own(display, 1000n, [UnitType.MissileSilo, UnitType.Port]);
      await settle(display);
      expect((await tile(display, "atom_bomb"))?.dataset.buildState).toBe(
        "ready",
      );
      expect((await tile(display, "warship"))?.dataset.buildState).toBe(
        "ready",
      );
    } finally {
      display.remove();
    }
  });

  test("a tile that cannot be picked is disabled and its name says why", async () => {
    const { display } = makeDisplay();
    try {
      own(display, 999n);
      await settle(display);

      const city = await tile(display, "city");
      expect(city?.getAttribute("aria-disabled")).toBe("true");
      expect(city?.getAttribute("aria-label")).toBe(
        "unit_type.city, 0, build_menu.not_enough_money",
      );
      const bomb = await tile(display, "atom_bomb");
      expect(bomb?.getAttribute("aria-disabled")).toBe("true");
      expect(bomb?.getAttribute("aria-label")).toBe(
        "unit_type.atom_bomb, build_menu.requires",
      );
      const post = await tile(display, "defense_post");
      expect(post?.getAttribute("aria-disabled")).toBe("false");
      expect(post?.getAttribute("aria-label")).toBe(
        "unit_type.defense_post, 0",
      );
    } finally {
      display.remove();
    }
  });

  test("a locked tile shows a lock in place of its count", async () => {
    const { display } = makeDisplay();
    try {
      own(display, 999n);
      await settle(display);

      let warship = await openItem(display, "warship");
      expect(warship?.querySelector("[data-unit-lock]")).not.toBeNull();
      expect(warship?.querySelector("[data-unit-count]")).toBeNull();
      expect(
        (await openItem(display, "atom_bomb")).querySelector(
          "[data-unit-lock]",
        ),
      ).not.toBeNull();
      const city = await openItem(display, "city");
      expect(city?.querySelector("[data-unit-lock]")).toBeNull();
      expect(city?.querySelector("[data-unit-count]")).not.toBeNull();

      own(display, 1000n, [UnitType.Port]);
      warship = await openItem(display, "warship");
      expect(warship?.querySelector("[data-unit-lock]")).toBeNull();
      expect(warship?.querySelector("[data-unit-count]")).not.toBeNull();
    } finally {
      display.remove();
    }
  });

  test("the details say why a unit cannot be picked", async () => {
    const { display } = makeDisplay();
    try {
      own(display, 999n);
      await settle(display);
      const details = async (unit: string) => {
        (await openItem(display, unit))?.dispatchEvent(
          new MouseEvent("mouseenter"),
        );
        await settle(display);
        return display.querySelector(".unit-display-tooltip")?.textContent;
      };

      expect(await details("city")).toContain("build_menu.not_enough_money");
      expect(await details("city")).not.toContain("build_menu.requires");
      expect(await details("atom_bomb")).toContain("build_menu.requires");
      expect(await details("atom_bomb")).not.toContain(
        "build_menu.not_enough_money",
      );
      const ready = await details("defense_post");
      expect(ready).not.toContain("build_menu.not_enough_money");
      expect(ready).not.toContain("build_menu.requires");
    } finally {
      display.remove();
    }
  });

  test("a disabled unit has no tile and cannot be built", async () => {
    const { display } = makeDisplay(null, [UnitType.AtomBomb]);
    try {
      own(display, 1000n, [UnitType.MissileSilo, UnitType.Satellite]);
      await settle(display);

      expect(await openItem(display, "atom_bomb")).toBeNull();
      expect((display as any).canBuild(UnitType.AtomBomb)).toBe(false);
      // The other offensive weapon, dropped from my satellite, still can be.
      expect((await tile(display, "rod_from_god"))?.dataset.buildState).toBe(
        "ready",
      );
    } finally {
      display.remove();
    }
  });

  test("the armed unit stays pressed when I can no longer afford it, and a click puts it down", async () => {
    const { display, inputHandler } = makeDisplay(UnitType.City);
    try {
      own(display, 999n);
      await settle(display);

      const city = await tile(display, "city");
      expect(city?.dataset.buildState).toBe("poor");
      expect(city?.getAttribute("aria-pressed")).toBe("true");
      // Still enabled: a click on it puts it down.
      expect(city?.getAttribute("aria-disabled")).toBe("false");

      city?.click();
      expect(inputHandler.setGhostStructure).toHaveBeenCalledWith(
        null,
        "GUIclick",
      );
    } finally {
      display.remove();
    }
  });

  test("one render reads my gold once and my buildings once each", async () => {
    const { display } = makeDisplay();
    try {
      const player = own(display, 999n);
      await settle(display);
      // With the details open too, which say why for the hovered unit.
      (await openItem(display, "atom_bomb")).dispatchEvent(
        new MouseEvent("mouseenter"),
      );
      await settle(display);
      player.gold.mockClear();
      player.units.mockClear();

      display.requestUpdate();
      await settle(display);
      expect(player.gold).toHaveBeenCalledTimes(1);
      // Once per prerequisite: silo, port, launch complex, satellite, airport.
      expect(player.units).toHaveBeenCalledTimes(5);
    } finally {
      display.remove();
    }
  });
});

describe("what a build tile holds", () => {
  /** Binds build actions to keys, as the keybind settings would. */
  async function bind(
    display: UnitDisplay,
    keybinds: Record<string, { value: string; key: string }>,
  ) {
    (display as any).keybinds = keybinds;
    display.requestUpdate();
    await settle(display);
  }

  /** My gold and buildings (none), and what the city costs. */
  async function own(display: UnitDisplay, gold: bigint) {
    const player = display.game.myPlayer() as any;
    player.gold = () => gold;
    player.units = () => [];
    (display as any).playerBuildables = [
      { type: UnitType.City, cost: 1000n },
      { type: UnitType.Factory, cost: 1500n },
      { type: UnitType.Warship, cost: 500n },
      { type: UnitType.AtomBomb, cost: 750n },
    ];
    display.requestUpdate();
    await settle(display);
  }

  // Tiles are categories now: land (city, factory), coast (port), ships
  // (warship, locked without a port), offensive weapons (bombs, locked
  // without a silo, no count), defensive weapon systems.
  const part = (display: UnitDisplay, category: string, selector: string) =>
    display.querySelector<HTMLElement>(
      `[data-category="${category}"] ${selector}`,
    );
  const key = (display: UnitDisplay, unit: string) =>
    part(display, unit, ".unit-display-hotkey");
  const icon = (display: UnitDisplay, unit: string) =>
    part(display, unit, "of-icon:not([data-unit-lock])");
  const classes = (el: Element | null) => [...(el?.classList ?? [])];

  test("a bound key is drawn as a keycap with its short label", async () => {
    const { display } = makeDisplay(null, [], false, false, null);
    try {
      await bind(display, {
        buildCategory1: { value: "Shift+Digit1", key: "!" },
        buildCategory2: { value: "Backspace", key: "Backspace" },
        buildCategory3: { value: "KeyE", key: "e" },
      });

      expect(key(display, "land_installations")?.textContent?.trim()).toBe(
        "⇧1",
      );
      expect(key(display, "coast_installations")?.textContent?.trim()).toBe(
        "⌫",
      );
      expect(key(display, "sea_installations")?.textContent?.trim()).toBe("E");
      // The others keep their default digits.
      expect(
        key(display, "defensive_weapon_systems")?.textContent?.trim(),
      ).toBe("6");
      expect(classes(key(display, "land_installations"))).toEqual(
        expect.arrayContaining(["bg-white/10", "rounded-[3px]", "truncate"]),
      );
    } finally {
      display.remove();
    }
  });

  test("a tile whose action has no key has no keycap", async () => {
    const { display } = makeDisplay(null, [], false, false, null);
    try {
      await bind(display, { buildCategory1: { value: "Null", key: "" } });

      expect(key(display, "land_installations")).toBeNull();
      expect(icon(display, "land_installations")).not.toBeNull();
      expect(
        part(display, "land_installations", "[data-unit-count]"),
      ).not.toBeNull();
      expect(key(display, "coast_installations")).not.toBeNull();
    } finally {
      display.remove();
    }
  });

  test("a list row shows the number that picks it, and its details name it", async () => {
    const { display } = makeDisplay();
    try {
      await settle(display);
      const factory = unitItem(display, "factory");
      expect(
        factory.querySelector(".unit-display-hotkey")?.textContent?.trim(),
      ).toBe("2");
      factory.dispatchEvent(new MouseEvent("mouseenter"));
      await settle(display);

      expect(
        display.querySelector(".unit-display-tooltip")?.textContent,
      ).toContain("[2]");
    } finally {
      display.remove();
    }
  });

  test("a unit I cannot pick dims its icon and count, never its key", async () => {
    // The city is armed and too dear, the factory is ready, the warship and
    // the atom bomb are locked (no port, no silo).
    const { display } = makeDisplay(UnitType.City, [], false, false, null);
    try {
      await own(display, 999n);

      // Land: nothing in it affordable. A tile is as ready as its readiest unit.
      expect(
        part(display, "land_installations", '[role="button"]')?.dataset
          .buildState,
      ).toBe("poor");
      expect(classes(icon(display, "land_installations"))).toContain(
        "opacity-50",
      );
      expect(
        classes(part(display, "land_installations", "[data-unit-count]")),
      ).toContain("opacity-50");
      expect(classes(icon(display, "ships"))).toContain("opacity-30");
      expect(classes(icon(display, "offensive_weapons"))).toContain(
        "opacity-30",
      );
      expect(
        classes(icon(display, "defensive_weapon_systems")).join(" "),
      ).not.toMatch(/opacity-/);
      for (const category of [
        "land_installations",
        "defensive_weapon_systems",
        "ships",
        "offensive_weapons",
      ]) {
        expect(classes(key(display, category)).join(" ")).not.toMatch(
          /opacity-/,
        );
        expect(classes(key(display, category))).toContain("text-white/60");
      }
      // Nor the lock, which says why.
      expect(
        classes(part(display, "ships", "[data-unit-lock]")).join(" "),
      ).not.toMatch(/opacity-/);
    } finally {
      display.remove();
    }
  });

  test("in a row the key sits over the count, or over the lock, beside the icon", async () => {
    const { display } = makeDisplay(null, [], false, false, null);
    try {
      await own(display, 1000n);

      expect(classes(icon(display, "land_installations"))).toEqual(
        expect.arrayContaining(["col-start-1", "row-span-2"]),
      );
      expect(classes(key(display, "land_installations"))).toEqual(
        expect.arrayContaining(["col-start-2", "row-start-1"]),
      );
      expect(
        classes(part(display, "land_installations", "[data-unit-count]")),
      ).toEqual(
        expect.arrayContaining(["col-start-2", "row-start-2", "lg:block"]),
      );
      expect(part(display, "ships", "[data-unit-count]")).toBeNull();
      expect(classes(part(display, "ships", "[data-unit-lock]"))).toEqual(
        expect.arrayContaining(["col-start-2", "row-start-2"]),
      );
    } finally {
      display.remove();
    }
  });

  test("in the column the key is above the icon and the lock below it", async () => {
    const { display } = makeDisplay(null, [], false, false, null);
    try {
      await own(display, 1000n);

      const grid = icon(display, "land_installations")?.parentElement ?? null;
      expect(classes(grid)).toEqual(
        expect.arrayContaining([
          "side-bar:grid-rows-[1fr_auto_1fr]",
          "side-bar:[container-type:size]",
        ]),
      );
      expect(classes(key(display, "land_installations"))).toContain(
        "side-bar:row-[1]",
      );
      expect(classes(icon(display, "land_installations"))).toContain(
        "side-bar:row-[2]",
      );
      expect(classes(part(display, "ships", "[data-unit-lock]"))).toContain(
        "side-bar:row-[3]",
      );
      // A column tile under 48px has no room for all three: a locked one
      // drops its key, the others keep theirs.
      const dropsKey = "side-bar:[@container(height<46px)]:hidden";
      expect(classes(key(display, "ships"))).toContain(dropsKey);
      expect(classes(key(display, "land_installations"))).not.toContain(
        dropsKey,
      );
      // In a 48px tile the three fit with the icon 2px smaller.
      const crowded = "side-bar:[@container(height>=46px)]:[zoom:0.9]";
      expect(classes(icon(display, "ships"))).toContain(crowded);
      expect(classes(icon(display, "land_installations"))).not.toContain(
        crowded,
      );
      await bind(display, { buildCategory4: { value: "Null", key: "" } });
      expect(classes(icon(display, "ships"))).not.toContain(crowded);
    } finally {
      display.remove();
    }
  });

  test("without a keyboard the column has no keys and draws the icon at 24px", async () => {
    await withCoarsePointer(async () => {
      const { display } = makeDisplay(null, [], false, false, null);
      try {
        await own(display, 1000n);

        const tile = (category: string) =>
          part(display, category, '[role="button"]');
        for (const unit of ["land_installations", "ships"]) {
          expect(key(display, unit)).toBeNull();
          expect(classes(tile(unit))).toContain("side-bar:min-w-7.5");
        }
        expect(classes(icon(display, "land_installations"))).toContain(
          "side-bar:[zoom:1.2]",
        );
        // Over a lock the 24px icon needs a 40.5px tile; a shorter one draws
        // it at 19px.
        expect(classes(icon(display, "ships"))).toEqual(
          expect.arrayContaining([
            "side-bar:[@container(height>=38.5px)]:[zoom:1.2]",
            "side-bar:[@container(height<38.5px)]:[zoom:0.95]",
          ]),
        );
        // The sizes made for a key over the icon don't apply.
        expect(classes(icon(display, "land_installations"))).not.toContain(
          "side-bar:[@container(height<36.5px)]:[zoom:0.85]",
        );
      } finally {
        display.remove();
      }
    });
  });

  // Nothing beside the icon: one column, so the icon stays in the middle.
  test("a tile with nothing beside its icon has one column", async () => {
    await withCoarsePointer(async () => {
      const { display } = makeDisplay(null, [], false, false, null);
      try {
        await own(display, 1000n);
        const player = display.game.myPlayer() as any;
        player.units = (type?: UnitType) =>
          type === UnitType.MissileSilo ? [{}] : [];
        display.requestUpdate();
        await settle(display);

        const content = (unit: string) =>
          classes(part(display, unit, '[role="button"] > div'));
        // A bomb has no count at any width.
        expect(content("offensive_weapons")).toContain("grid-cols-1");
        expect(content("offensive_weapons")).not.toContain(
          "grid-cols-[auto_minmax(0.75rem,auto)]",
        );
        // A city's count shows from lg, so it keeps the second column there.
        expect(content("land_installations")).toEqual(
          expect.arrayContaining([
            "grid-cols-[auto_minmax(0.75rem,auto)]",
            "max-lg:grid-cols-1",
          ]),
        );
        // A locked tile keeps the column for its lock.
        expect(content("ships")).toContain(
          "grid-cols-[auto_minmax(0.75rem,auto)]",
        );
        expect(content("ships")).not.toContain("max-lg:grid-cols-1");
      } finally {
        display.remove();
      }
    });
  });

  // A tablet with a Bluetooth keyboard and no mouse: once it types, the keys
  // work, so the column shows them as it does with a mouse.
  test("shows the keys in the column once a touch screen's keyboard is detected", async () => {
    await withCoarsePointer(async () => {
      const { display } = makeDisplay(null, [], false, false, null);
      try {
        await own(display, 1000n);
        expect(key(display, "land_installations")).toBeNull();

        (window as unknown as { __hasKeyboard?: boolean }).__hasKeyboard = true;
        window.dispatchEvent(new Event(KEYBOARD_DETECTED_EVENT));
        await settle(display);

        expect(key(display, "land_installations")?.textContent).toBe("1");
        expect(
          classes(key(display, "land_installations")).filter((c) =>
            c.endsWith(":hidden"),
          ),
        ).toEqual([]);
        const tile = part(display, "land_installations", '[role="button"]');
        expect(classes(tile)).not.toContain("side-bar:min-w-7.5");
        expect(classes(icon(display, "land_installations"))).toContain(
          "side-bar:[@container(height<36.5px)]:[zoom:0.85]",
        );
        expect(classes(icon(display, "land_installations"))).not.toContain(
          "side-bar:[zoom:1.2]",
        );
      } finally {
        delete (window as unknown as { __hasKeyboard?: boolean }).__hasKeyboard;
        display.remove();
      }
    });
  });
});
