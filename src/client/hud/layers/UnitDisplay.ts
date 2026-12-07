import {
  BuildableUnit,
  BuildMenus,
  Gold,
  PlayerBuildableUnitType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { renderNumber } from "@openfront/engine-lib/Format";
import { EventBus } from "@openfront/shared/EventBus";
import { html, LitElement, nothing } from "lit";
import { customElement } from "lit/decorators.js";
import "../../components/OfIcon";
import {
  BUILD_CATEGORIES,
  BUILD_SLOT_DIGITS,
  BuildCategory,
  buildCategoryAction,
  categoryUnits,
} from "../../BuildCategories";
import type { OfIconName } from "../../components/OfIcon";
import { Controller } from "../../Controller";
import {
  BuildCategoryEvent,
  ConfirmGhostStructureEvent,
  InputHandler,
  ToggleStructureEvent,
  TouchGhostPlacementMoveEvent,
  TouchGhostPlacementSelectEvent,
  highlightTypesForUnit,
  isForwardedTouchClick,
} from "../../InputHandler";
import { KeyboardLayoutController } from "../../KeyboardLayout";
import { KEYBOARD_DETECTED_EVENT, Platform } from "../../Platform";
import { UIState } from "../../UIState";
import { UserSettings } from "../../UserSettings";
import {
  compactKeyLabel,
  resolveKeybindLabel,
  translateText,
} from "../../Utils";
import { GameView } from "../../view";

/** Why a unit can or cannot be picked: no gold for it, or something it needs is missing. */
type BuildState = "ready" | "poor" | "locked";

/** What picking a unit depends on, read once per render. */
interface BuildNeeds {
  gold: Gold;
  /** The prerequisite structures the player has at least one of. */
  owned: ReadonlySet<UnitType>;
}

// Look. Sizes, colours, radii and spacing of each part live here, so a
// change of look is one edit. The templates below only hold structure.
// From lg a tile is at least 44px wide, so the row does not shift when a
// count goes from 9 to 10, and wider when its count needs it (1.19K), so the
// count never spills over the tiles beside it. The side padding keeps a wide
// count off the border.
// The column's scroller gets 100dvh - 5.5rem and ten tiles need ten heights
// plus nine 2px gaps (1.125rem), so on short screens the tiles shrink, down
// to 36px, instead of scrolling. From 586px tall they stay 48px. Without a
// mouse the column is 30px wide, for its 24px icons.
const TILE =
  "relative flex w-full items-center justify-center rounded-sm border px-0.5 text-white cursor-pointer transition-colors h-7.5 lg:min-w-11 side-bar:h-[clamp(2.25rem,calc((100dvh/var(--hud-zoom,1)-6.625rem)/10),3rem)] side-bar:min-w-6.5";
// The armed unit (picked, waiting for a spot on the map) is filled blue.
const TILE_SELECTION = {
  idle: "border-white/15 pointer-fine:hover:bg-white/10 active:bg-white/15",
  selected:
    "border-aquarius bg-malibu-blue/25 pointer-fine:hover:bg-malibu-blue/35",
} as const;
// A unit you cannot build dims its icon and count but keeps its tile's edge,
// so at the start of a game the bar does not look switched off.
// A locked one (no silo for a bomb, no port for a warship) dims further.
const ICON_STATE: Record<BuildState, string> = {
  ready: "",
  poor: "opacity-50",
  locked: "opacity-30",
};
// What a tile holds sits in a grid, so none of it runs into the rest, with
// at least 1.5px between any two parts and between a part and the border.
// In a row the icon is on the start side and beside it the hotkey sits over
// the count (or the lock), in rows of 12px and 10px: every tile's key is at
// the same height, and the 30px tile leaves 2px above and below them.
// The key's column keeps the keycap's 12px, and a key wider than its column
// (a Shift bind in a window under about 480px) is cut there, not drawn over
// the icon.
// The column has no count: the hotkey goes above the icon and the lock below
// it. Their bands share what the icon leaves, so the icon is in the same
// place in every 48px tile; a band never gets less than its part and a
// 1.5px margin on each side of it. The column is a size container, so a
// shorter tile can drop what no longer fits (see ICON_KEYED and
// HOTKEY_LOCKED).
// Without a keyboard (a touch screen nobody has typed on) there are no keys
// to show: the column's icons are then 24px (KEYLESS).
const CONTENT =
  "grid min-w-0 grid-rows-[0.75rem_0.625rem] items-center gap-x-0.5 gap-y-0.5 side-bar:size-full side-bar:[container-type:size] side-bar:grid-cols-1 side-bar:grid-rows-[1fr_auto_1fr] side-bar:gap-0 side-bar:justify-items-center";
const ICON = "col-start-1 row-span-2 side-bar:row-[2]";
// With a key over it, the column's icon is as big as in a row: in a 26px tile
// a larger one would touch the sides. On the shortest tiles (under 38.5px) it
// gives up 3px, so the key's band keeps its margin.
const ICON_KEYED = "side-bar:[@container(height<36.5px)]:[zoom:0.85]";
// A 48px column tile holds a key, an icon and a lock only with the icon 2px
// smaller. A shorter one drops the key instead (HOTKEY_LOCKED).
const ICON_CROWDED = "side-bar:[@container(height>=46px)]:[zoom:0.9]";
// The row's columns: the icon, then the key over the count or the lock. With
// nothing for the second (no key, no lock, and no count: a bomb never has
// one, and below lg no tile shows it), one column keeps the icon in the
// middle.
const COLUMNS = {
  two: "grid-cols-[auto_minmax(0.75rem,auto)]",
  countOnly: "grid-cols-[auto_minmax(0.75rem,auto)] max-lg:grid-cols-1",
  one: "grid-cols-1",
} as const;
// Without keys the column is 30px wide and its icon 24px. Over a lock the
// icon fits from 40.5px tall; on shorter tiles it is 19px.
const KEYLESS = {
  tile: "side-bar:min-w-7.5",
  open: "side-bar:[zoom:1.2]",
  locked:
    "side-bar:[@container(height>=38.5px)]:[zoom:1.2] side-bar:[@container(height<38.5px)]:[zoom:0.95]",
} as const;
// In place of the count from lg, under the hotkey.
const LOCK =
  "col-start-2 row-start-2 justify-self-end text-white/60 side-bar:col-[1] side-bar:row-[3] side-bar:justify-self-center side-bar:my-[1.5px]";
const REASON_STATE: Record<Exclude<BuildState, "ready">, string> = {
  poor: "text-red-400",
  locked: "text-white/55",
};
// The price in the details turns red with the reason when you cannot afford
// the unit.
const DETAILS_PRICE: Record<BuildState, string> = {
  ready: "text-cyber-yellow",
  poor: "text-red-400",
  locked: "text-cyber-yellow",
};
// Drawn as a small keycap, so it does not read as a second number over the
// count. It is 12px tall so an accented capital (Å, É) or a cedilla is not
// cut off, in pixels like the column's cutoffs, which a larger browser font
// would otherwise break. A long key name (CapsLock) is cut short rather than
// widen the tile past 32px, or past the room a phone's row leaves it; the
// tooltip has it in full. The 32px is a plain length from lg: there the
// column is sized by its content, and a percentage of it would not hold.
const HOTKEY =
  "col-start-2 row-start-1 justify-self-end h-[12px] min-w-[12px] max-w-8 max-lg:max-w-[min(2rem,100%)] truncate rounded-[3px] bg-white/10 px-0.5 text-center text-[10px] leading-[12px] text-white/60 side-bar:col-[1] side-bar:row-[1] side-bar:justify-self-center side-bar:my-[1.5px] side-bar:max-w-full";
// A column tile under 48px has no room for a key, an icon and a lock: a
// locked unit cannot be picked, so its key goes first.
const HOTKEY_LOCKED = "side-bar:[@container(height<46px)]:hidden";
const COUNT =
  "hidden lg:block col-start-2 row-start-2 justify-self-start text-xs leading-none tabular-nums hud-caps";
const COUNT_EMPTY = "text-white/45";

// A row of the open category's list: its number key, the unit's icon and
// name, then its count and price (or the lock).
const LIST =
  "unit-display-list absolute z-[90] flex w-max flex-col gap-0.5 rounded-md p-1 hud-modal";
const LIST_TITLE =
  "px-1 pb-0.5 text-[10px] leading-none text-white/60 hud-caps";
const ENTRY =
  "relative flex h-8 min-w-44 items-center gap-1.5 rounded-sm border px-1.5 text-white cursor-pointer transition-colors";
const ENTRY_KEY =
  "h-[14px] min-w-[14px] rounded-[3px] bg-white/10 px-0.5 text-center text-[10px] leading-[14px] text-white/70";
const ENTRY_NAME = "flex-1 text-xs leading-none";
const ENTRY_COUNT = "text-xs leading-none tabular-nums text-white/60";
const ENTRY_EMPTY = "px-1.5 py-1 text-xs text-white/55";

/** The icon and translation key of each unit the bar lists. */
const UNIT_LOOK: Record<string, { icon: OfIconName; key: string }> = {
  [UnitType.City]: { icon: "city", key: "city" },
  [UnitType.Factory]: { icon: "factory", key: "factory" },
  [UnitType.Port]: { icon: "port", key: "port" },
  [UnitType.DefensePost]: { icon: "shield", key: "defense_post" },
  [UnitType.MissileSilo]: { icon: "missile-silo", key: "missile_silo" },
  [UnitType.SAMLauncher]: { icon: "sam-launcher", key: "sam_launcher" },
  [UnitType.Radar]: { icon: "radar", key: "radar" },
  [UnitType.Hydrophone]: { icon: "hydrophone", key: "hydrophone" },
  [UnitType.OilRig]: { icon: "oil-rig", key: "oil_rig" },
  [UnitType.LaunchComplex]: { icon: "launch-complex", key: "launch_complex" },
  [UnitType.Airport]: { icon: "airport", key: "airport" },
  [UnitType.Warship]: { icon: "warship", key: "warship" },
  [UnitType.Submarine]: { icon: "submarine", key: "submarine" },
  [UnitType.Satellite]: { icon: "satellite", key: "satellite" },
  [UnitType.RodFromGod]: { icon: "rod-from-god", key: "rod_from_god" },
  [UnitType.Bomber]: { icon: "bomber", key: "bomber" },
  [UnitType.Paratrooper]: { icon: "paratrooper", key: "paratrooper" },
  [UnitType.AtomBomb]: { icon: "atom-bomb", key: "atom_bomb" },
  [UnitType.HydrogenBomb]: { icon: "hydrogen-bomb", key: "hydrogen_bomb" },
  [UnitType.MIRV]: { icon: "mirv", key: "mirv" },
};

/** Units counted on the bar beyond the original ones. */
const COUNTED_TYPES = [
  UnitType.Hydrophone,
  UnitType.OilRig,
  UnitType.Submarine,
  UnitType.LaunchComplex,
  UnitType.Satellite,
  UnitType.Airport,
] as const;

/** Structures some units need first: one of them, built, will do. */
const PREREQUISITE_TYPES = [
  UnitType.MissileSilo,
  UnitType.Port,
  UnitType.LaunchComplex,
  UnitType.Satellite,
  UnitType.Airport,
] as const;

/** What a unit needs first (any one of them), or nothing. */
function prerequisitesOf(type: UnitType): readonly UnitType[] {
  switch (type) {
    case UnitType.AtomBomb:
      // A submarine carries an atom bomb too, but it needs a port to build.
      return [UnitType.MissileSilo, UnitType.Port];
    case UnitType.HydrogenBomb:
    case UnitType.MIRV:
      return [UnitType.MissileSilo];
    case UnitType.Warship:
    case UnitType.Submarine:
      return [UnitType.Port];
    case UnitType.Satellite:
      return [UnitType.LaunchComplex];
    case UnitType.RodFromGod:
      // Dropped from a satellite in orbit.
      return [UnitType.Satellite];
    case UnitType.Bomber:
    case UnitType.Paratrooper:
      return [UnitType.Airport];
    default:
      return [];
  }
}

/** How long a build button has to be held before it shows its details (cost etc.) */
const PEEK_HOLD_MS = 450;
/** How long the details stay up after the browser cancels the touch itself. */
const PEEK_GRACE_MS = 1200;

// A unit dragged from the bar sits this far above the finger (about 7mm on a
// phone), so the finger doesn't hide where it will be built.
const DRAG_GHOST_LIFT_PX = 44;

@customElement("unit-display")
export class UnitDisplay extends LitElement implements Controller {
  public game: GameView;
  public eventBus: EventBus;
  public uiState: UIState;
  public inputHandler: InputHandler;
  private playerBuildables: BuildableUnit[] | null = null;
  private keybinds: Record<string, { value: string; key: string }> = {};
  private keyboardLayout = new KeyboardLayoutController(this);
  private _cities = 0;
  private _warships = 0;
  private _factories = 0;
  private _missileSilo = 0;
  private _port = 0;
  private _defensePost = 0;
  private _samLauncher = 0;
  private _radar = 0;
  /** Levels owned of the newer unit types the bar counts. */
  private _counts = new Map<UnitType, number>();
  private allDisabled = false;
  private enabledUnitCount = 0;
  private _hoveredUnitTooltip: {
    unitType: PlayerBuildableUnitType;
    structureKey: string;
    hotkey: string;
    element: HTMLElement;
  } | null = null;
  /** The category tile under the mouse: its name shows above it. */
  private _hoveredCategory: { slot: number; element: HTMLElement } | null =
    null;
  /**
   * The unit the player is holding down. A touch device has no hover, so a
   * press-and-hold is how the cost and description are read before the unit
   * is picked.
   */
  private _peekedUnitTooltip: {
    unitType: PlayerBuildableUnitType;
    structureKey: string;
    hotkey: string; //touch device may still have a keyboard
    element: HTMLElement;
  } | null = null;
  private peekTimer: ReturnType<typeof setTimeout> | null = null;
  private peekGraceTimer: ReturnType<typeof setTimeout> | null = null;
  private suppressNextClick = false;
  // Keep the hold's release click suppressed, but not a later physical click.
  private suppressReleaseClick = false;
  private lastTouchClickItem: HTMLElement | null = null;
  private peekPointerId: number | null = null;
  private peekTouchIdentifier: number | null = null;
  private activeTouchIdentifiers = new Set<number>();
  // Where the tooltip is centred along the bar, in the bar's own coordinates:
  // x for the bottom row, y for the side column. Kept for the clamp after the
  // render, since the tooltip cannot be measured before it exists.
  private _tooltipCenter: number | null = null;
  // Whether the build bar has actions hidden off either edge. The fade on that
  // edge tells the player there is more to scroll to.
  private moreActionsStart = false;
  private moreActionsEnd = false;
  private observedScroller: HTMLElement | null = null;
  private windowListenersAttached = false;
  /**
   * A touch on a build button that may become a drag onto the map. It
   * becomes active once the finger leaves the bar: the unit is picked and
   * its ghost follows the finger. Letting go on the map builds there; letting
   * go back over the bar cancels.
   */
  private placeDrag: {
    pointerId: number;
    unitType: PlayerBuildableUnitType;
    active: boolean;
  } | null = null;

  createRenderRoot() {
    return this;
  }

  init() {
    const userSettings = new UserSettings();

    this.keybinds = userSettings.parsedUserKeybinds();

    this.enabledUnitCount = BuildMenus.types.filter((unitType) =>
      this.isUnitDisplayed(unitType),
    ).length;
    this.allDisabled = this.enabledUnitCount === 0;
    this.eventBus?.on(BuildCategoryEvent, () => this.requestUpdate());
    this.requestUpdate();
  }

  connectedCallback() {
    super.connectedCallback();
    if (this.windowListenersAttached) return;
    window.addEventListener("resize", this.onLayoutChange);
    window.addEventListener(
      KEYBOARD_DETECTED_EVENT,
      this.handleKeyboardDetected,
    );
    document.addEventListener("pointerdown", this.handleDocumentPointerDown);
    document.addEventListener("pointermove", this.handleDocumentPointerMove);
    document.addEventListener("pointerup", this.handleDocumentPointerUp);
    document.addEventListener(
      "pointercancel",
      this.handleDocumentPointerCancel,
    );
    document.addEventListener("touchstart", this.handlePeekTouchEvent, true);
    document.addEventListener("touchend", this.handlePeekTouchEvent, true);
    document.addEventListener("touchcancel", this.handlePeekTouchEvent, true);
    this.windowListenersAttached = true;
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("resize", this.onLayoutChange);
    window.removeEventListener(
      KEYBOARD_DETECTED_EVENT,
      this.handleKeyboardDetected,
    );
    document.removeEventListener("pointerdown", this.handleDocumentPointerDown);
    document.removeEventListener("pointermove", this.handleDocumentPointerMove);
    document.removeEventListener("pointerup", this.handleDocumentPointerUp);
    document.removeEventListener(
      "pointercancel",
      this.handleDocumentPointerCancel,
    );
    document.removeEventListener("touchstart", this.handlePeekTouchEvent, true);
    document.removeEventListener("touchend", this.handlePeekTouchEvent, true);
    document.removeEventListener(
      "touchcancel",
      this.handlePeekTouchEvent,
      true,
    );
    this.dismissPeek();
    this.placeDrag = null;
    this.activeTouchIdentifiers.clear();
    this.suppressNextClick = false;
    this.suppressReleaseClick = false;
    this.clearTouchClickTarget();
    this.windowListenersAttached = false;
  }

  /** The bar moved or resized: the tooltip and the edge fades have to follow. */
  private onLayoutChange = () => {
    this.requestUpdate();
  };

  /**
   * A keyboard can show up after the page loaded (a tablet with a Bluetooth
   * keyboard, a desktop user who only now typed). Show the hotkeys from then on.
   */
  private handleKeyboardDetected = () => {
    this.requestUpdate();
  };

  /**
   * Holding a build button shows its cost and description. Touch devices have
   * no hover, and a tap selects the unit right away, so the details need a
   * press of their own.
   */
  private startPeek = (
    event: PointerEvent,
    unitType: PlayerBuildableUnitType,
    structureKey: string,
    hotkey: string,
  ) => {
    if (event.pointerType !== "touch") return;
    // A new press replaces the peek of the previous one.
    this.dismissPeek();
    this.peekPointerId = event.pointerId;
    // The press that follows is a new gesture: it may select the unit.
    this.suppressNextClick = false;
    const element = event.currentTarget as HTMLElement;
    this.peekTimer = setTimeout(() => {
      this.peekTimer = null;
      // The hold becomes a peek: releasing it must not select the unit.
      this.suppressNextClick = true;
      this._peekedUnitTooltip = { unitType, structureKey, hotkey, element };
      this.requestUpdate();
    }, PEEK_HOLD_MS);
  };

  private cancelPeekTimer() {
    if (this.peekTimer === null) return;
    clearTimeout(this.peekTimer);
    this.peekTimer = null;
  }

  private dismissPeek() {
    this.cancelPeekTimer();
    this.peekPointerId = null;
    this.peekTouchIdentifier = null;
    if (this.peekGraceTimer !== null) {
      clearTimeout(this.peekGraceTimer);
      this.peekGraceTimer = null;
    }
    if (this._peekedUnitTooltip === null) return;
    this._peekedUnitTooltip = null;
    this.requestUpdate();
  }

  /** A press outside the bar dismisses the peek it opened. */
  private handleDocumentPointerDown = (event: PointerEvent) => {
    this.suppressReleaseClick = false;
    if (event.pointerType !== "touch") this.clearTouchClickTarget();
    if (this._peekedUnitTooltip === null) return;
    const root = this.querySelector(".unit-display-root");
    if (root && event.target instanceof Node && root.contains(event.target)) {
      return;
    }
    this.dismissPeek();
  };

  private armPlaceDrag(event: PointerEvent, unitType: PlayerBuildableUnitType) {
    if (event.pointerType !== "touch") return;
    this.placeDrag = { pointerId: event.pointerId, unitType, active: false };
  }

  /** Over the bar, or over the open category's list beside it. */
  private isOverBar(x: number, y: number): boolean {
    return [".unit-display-root", ".unit-display-list"].some((selector) => {
      const bounds = this.querySelector(selector)?.getBoundingClientRect();
      return (
        bounds !== undefined &&
        x >= bounds.left &&
        x <= bounds.right &&
        y >= bounds.top &&
        y <= bounds.bottom
      );
    });
  }

  /**
   * The touch keeps its button as target (implicit pointer capture), so its
   * moves arrive here even over the map, and the map's input never sees it.
   */
  private handleDocumentPointerMove = (event: PointerEvent) => {
    const drag = this.placeDrag;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    if (!drag.active) {
      if (this.isOverBar(event.clientX, event.clientY)) return;
      if (!this.canBuild(drag.unitType)) {
        this.placeDrag = null;
        return;
      }
      drag.active = true;
      // A drag is not a hold: no details, and no selection on release.
      this.dismissPeek();
      // Picking the unit that's already held would raise its upgrade
      // multiplier, as a second click does.
      if (this.uiState.ghostStructure !== drag.unitType) {
        this.inputHandler.setGhostStructure(drag.unitType, "GUIclick");
      }
      this.eventBus?.emit(new TouchGhostPlacementSelectEvent());
      this.eventBus?.emit(
        new ToggleStructureEvent(highlightTypesForUnit(drag.unitType)),
      );
      this.requestUpdate();
    }
    this.eventBus?.emit(
      new TouchGhostPlacementMoveEvent(
        event.clientX,
        event.clientY - DRAG_GHOST_LIFT_PX,
      ),
    );
  };

  /**
   * Ends a drag from the bar: a release on the map builds where the ghost
   * is, just above the finger. Either way the unit is dropped afterwards.
   * Returns whether the pointer was dragging, so the hold logic skips it.
   */
  private finishPlaceDrag(event: PointerEvent): boolean {
    const drag = this.placeDrag;
    if (drag === null || drag.pointerId !== event.pointerId) return false;
    this.placeDrag = null;
    if (!drag.active) return false;
    this.suppressReleaseClick = true;
    if (
      event.type === "pointerup" &&
      !this.isOverBar(event.clientX, event.clientY)
    ) {
      this.eventBus?.emit(
        new TouchGhostPlacementMoveEvent(
          event.clientX,
          event.clientY - DRAG_GHOST_LIFT_PX,
        ),
      );
      // Letting go ends the placement: the unit is dropped whether it builds
      // there or not, nukes included.
      this.eventBus?.emit(new ConfirmGhostStructureEvent(true));
    } else {
      this.inputHandler.setGhostStructure(null, "GUIclick");
    }
    this.requestUpdate();
    return true;
  }

  /** Releasing anywhere ends the hold, wherever the finger ended up. */
  private handleDocumentPointerUp = (event: PointerEvent) => {
    if (this.finishPlaceDrag(event)) return;
    if (this.peekPointerId !== event.pointerId) return;
    this.suppressReleaseClick = this.suppressNextClick;
    this.suppressNextClick = false;
    this.cancelPeekTimer();
    this.peekPointerId = null;
    this.peekTouchIdentifier = null;
    // The details are only useful while the button is held down.
    if (this._peekedUnitTooltip !== null) this.dismissPeek();
  };

  /** Pointer cancellation can precede touchend; the touch event ends the peek. */
  private handleDocumentPointerCancel = (event: PointerEvent) => {
    if (this.finishPlaceDrag(event)) return;
    if (this.peekPointerId !== event.pointerId) return;
    this.cancelPeekTimer();
    if (
      this._peekedUnitTooltip !== null &&
      this.activeTouchIdentifiers.size > 1
    ) {
      this.startPeekGraceTimer();
    }
  };

  private handlePeekTouchEvent = (event: TouchEvent) => {
    const root = this.querySelector(".unit-display-root");
    const isInBuildBar =
      event.target instanceof Node && root?.contains(event.target);
    const changedTouches = Array.from(event.changedTouches);

    if (event.type === "touchstart") {
      this.clearTouchClickTarget();
      for (const touch of changedTouches) {
        this.activeTouchIdentifiers.add(touch.identifier);
      }
      if (isInBuildBar && this.peekTouchIdentifier === null) {
        this.peekTouchIdentifier = changedTouches[0]?.identifier ?? null;
      }
    } else {
      if (event.type === "touchend" && isInBuildBar) {
        this.lastTouchClickItem =
          event.target instanceof Element
            ? event.target.closest<HTMLElement>("[data-unit]")
            : null;
      }
      const trackedTouchEnded = changedTouches.some(
        (touch) => touch.identifier === this.peekTouchIdentifier,
      );
      for (const touch of changedTouches) {
        this.activeTouchIdentifiers.delete(touch.identifier);
      }

      if (!trackedTouchEnded) return;
      this.peekTouchIdentifier = null;
      this.peekPointerId = null;
      this.cancelPeekTimer();
      if (event.type === "touchend") {
        this.suppressReleaseClick ||= this.suppressNextClick;
        this.suppressNextClick = false;
        if (this._peekedUnitTooltip !== null) this.dismissPeek();
      } else {
        this.clearTouchClickTarget();
        this.suppressNextClick = false;
        this.suppressReleaseClick = false;
        if (this._peekedUnitTooltip !== null) {
          this.startPeekGraceTimer();
        }
      }
    }
  };

  private clearTouchClickTarget() {
    this.lastTouchClickItem = null;
  }

  private isTouchClick(event: Event, item: Element | null): boolean {
    const isTouch =
      (event instanceof PointerEvent && event.pointerType === "touch") ||
      isForwardedTouchClick(event) ||
      (event instanceof MouseEvent &&
        event.detail > 0 &&
        item === this.lastTouchClickItem);
    this.clearTouchClickTarget();
    return isTouch;
  }

  private startPeekGraceTimer() {
    if (this.peekGraceTimer !== null) clearTimeout(this.peekGraceTimer);
    this.peekGraceTimer = setTimeout(() => {
      this.peekGraceTimer = null;
      if (this._peekedUnitTooltip !== null) this.dismissPeek();
    }, PEEK_GRACE_MS);
  }

  private onScroll = () => {
    this.requestUpdate();
  };

  /**
   * Below lg in portrait the bar is a column on the right edge of the
   * screen, scrolling up and down; everywhere else it is a row in the bottom
   * panel. Matches the `side-bar:` variant (styles.css) used by the bar and
   * its host in index.html.
   */
  private isSideBar(): boolean {
    return (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(width < 64rem) and (orientation: portrait)").matches
    );
  }

  /**
   * Track which end of the build bar still hides actions, so the fade can
   * point at it. The bar only scrolls where it does not fit, so on a big
   * screen neither end is marked.
   */
  private measureScrollState() {
    const scroller = this.getScroller();
    if (!scroller) return;
    const [scrolled, visible, total] = this.isSideBar()
      ? [scroller.scrollTop, scroller.clientHeight, scroller.scrollHeight]
      : [scroller.scrollLeft, scroller.clientWidth, scroller.scrollWidth];
    this.moreActionsStart = scrolled > 1;
    this.moreActionsEnd = scrolled + visible < total - 1;
  }

  private getScroller(): HTMLElement | null {
    return this.querySelector<HTMLElement>(".unit-display-scroll");
  }

  willUpdate() {
    this.measureScrollState();
  }

  updated() {
    const scroller = this.getScroller();
    if (scroller !== this.observedScroller) {
      this.observedScroller?.removeEventListener("scroll", this.onScroll);
      this.observedScroller = scroller;
      scroller?.addEventListener("scroll", this.onScroll);
    }
    this.clampTooltipToViewport();
    // A list opened before its tile was drawn is placed once the tile is.
    const slot = this.openCategory();
    if (
      slot !== null &&
      this.querySelector(".unit-display-list") === null &&
      this.querySelector(`[data-category-slot="${slot}"]`) !== null
    ) {
      this.requestUpdate();
    }
  }

  /**
   * Keep the tooltip on the mobile screen: next to an edge it would
   * otherwise hang off. The bottom row clamps it sideways, the side column
   * up and down.
   */
  private clampTooltipToViewport() {
    const tooltip = this.querySelector<HTMLElement>(".unit-display-tooltip");
    const root = this.querySelector<HTMLElement>(".unit-display-root");
    if (!tooltip || !root || this._tooltipCenter === null) return;
    const rootBounds = root.getBoundingClientRect();
    const tooltipBounds = tooltip.getBoundingClientRect();
    // Measured on screen, placed in the HUD's zoomed pixels.
    const zoom = root.currentCSSZoom ?? 1;
    const center = this._tooltipCenter * zoom;
    const margin = 8;
    if (this.isSideBar()) {
      let top = rootBounds.top + center - tooltipBounds.height / 2;
      const maxTop = window.innerHeight - margin - tooltipBounds.height;
      if (top > maxTop) top = maxTop;
      if (top < margin) top = margin;
      tooltip.style.top = `${(top - rootBounds.top + tooltipBounds.height / 2) / zoom}px`;
      return;
    }
    // The tooltip is centred on the item, so its left edge sits half its
    // width to the left of that centre.
    let left = rootBounds.left + center - tooltipBounds.width / 2;
    const max = window.innerWidth - margin - tooltipBounds.width;
    if (left < margin) left = margin;
    else if (left > max) left = max;
    // The tooltip is pulled left by half its width with the transform, so the
    // style has to put that half back, or the box ends up twice shifted.
    tooltip.style.left = `${(left - rootBounds.left + tooltipBounds.width / 2) / zoom}px`;
  }

  private cost(item: UnitType): Gold {
    for (const bu of this.playerBuildables ?? []) {
      if (bu.type === item) {
        return bu.cost;
      }
    }
    return 0n;
  }

  // gold() makes a new BigInt and units() filters on every call, so a render
  // reads them once here instead of once per tile.
  private buildNeeds(): BuildNeeds {
    const player = this.game?.myPlayer();
    return {
      gold: player?.gold() ?? 0n,
      owned: new Set(
        PREREQUISITE_TYPES.filter((t) => (player?.units(t).length ?? 0) > 0),
      ),
    };
  }

  // A missing silo or port wins over missing gold: more gold would not help.
  private buildState(item: UnitType, needs = this.buildNeeds()): BuildState {
    if (this.game?.config().isUnitDisabled(item)) return "locked";
    const required = prerequisitesOf(item);
    if (required.length > 0 && !required.some((t) => needs.owned.has(t))) {
      return "locked";
    }
    return this.cost(item) <= needs.gold ? "ready" : "poor";
  }

  private canBuild(item: UnitType): boolean {
    return this.buildState(item) === "ready";
  }

  /** Why a drawn unit cannot be picked. A unit the game disables has no tile. */
  private unbuildableReason(
    item: UnitType,
    state: Exclude<BuildState, "ready">,
  ): string {
    if (state === "poor") return translateText("build_menu.not_enough_money");
    const required = prerequisitesOf(item)[0] ?? UnitType.MissileSilo;
    return translateText("build_menu.requires", {
      unit: translateText(`unit_type.${UNIT_LOOK[required].key}`),
    });
  }

  private isUnitDisplayed(unitType: PlayerBuildableUnitType): boolean {
    return !this.game.config().isUnitDisabled(unitType);
  }

  tick() {
    const player = this.game?.myPlayer();
    if (!player) return;
    player
      .buildables(undefined, BuildMenus.types)
      .then((buildables) => {
        this.playerBuildables = buildables;
      })
      .catch((error) => console.warn("Failed to refresh unit costs", error));
    this._cities = player.totalUnitLevels(UnitType.City);
    this._missileSilo = player.totalUnitLevels(UnitType.MissileSilo);
    this._port = player.totalUnitLevels(UnitType.Port);
    this._defensePost = player.totalUnitLevels(UnitType.DefensePost);
    this._samLauncher = player.totalUnitLevels(UnitType.SAMLauncher);
    this._radar = player.totalUnitLevels(UnitType.Radar);
    this._factories = player.totalUnitLevels(UnitType.Factory);
    this._warships = player.totalUnitLevels(UnitType.Warship);
    for (const t of COUNTED_TYPES) {
      this._counts.set(t, player.totalUnitLevels(t));
    }
    this.requestUpdate();
  }

  render() {
    const myPlayer = this.game?.myPlayer();
    if (
      !this.game ||
      !myPlayer ||
      this.game.inSpawnPhase() ||
      !myPlayer.isAlive()
    ) {
      return null;
    }
    if (this.allDisabled) {
      return null;
    }
    const needs = this.buildNeeds();
    // A row in the bottom panel: below the control panel from lg up, above
    // it on landscape phones (index.html orders it), spread over the panel's
    // width there. Below lg in portrait (side-bar) it is a column on the
    // right edge of the screen, where index.html fixes the host.
    // Each tile is a category; the open one's units are listed beside the
    // bar (outside the scroller, which would clip them).
    return html`
      <div
        class="unit-display-root relative p-1 w-full lg:px-2 lg:pb-2 lg:pt-0 side-bar:p-0.5 side-bar:w-auto side-bar:rounded-l-lg side-bar:hud-panel
          ${this.moreActionsStart ? "unit-display-more-start" : ""}
          ${this.moreActionsEnd ? "unit-display-more-end" : ""}"
        data-radial-click-through
        @contextmenu=${(event: Event) => event.preventDefault()}
      >
        <div
          class="unit-display-scroll overflow-x-auto overflow-y-hidden overscroll-x-contain touch-none lg:overflow-visible side-bar:overflow-x-hidden side-bar:overflow-y-auto side-bar:overscroll-y-contain side-bar:max-h-[calc(100dvh/var(--hud-zoom,1)-5.5rem)]"
          @scroll=${this.onScroll}
        >
          <div
            class="unit-display-grid grid gap-0.5 lg:gap-1 grid-rows-1 grid-flow-col auto-cols-fr lg:auto-cols-max lg:w-fit lg:mx-auto side-bar:grid-rows-none side-bar:grid-flow-row side-bar:grid-cols-1"
          >
            ${BUILD_CATEGORIES.map((category, slot) =>
              this.renderCategoryItem(category, slot, needs),
            )}
          </div>
        </div>
        ${this.renderCategoryList(needs)} ${this.renderUnitTooltip(needs)}
        ${this.renderCategoryTooltip()}
      </div>
    `;
  }

  /** The open category's slot, if its tile is drawn. */
  private openCategory(): number | null {
    return this.uiState?.buildCategory ?? null;
  }

  /** The units a category slot lists in this game. */
  private listedUnits(slot: number): PlayerBuildableUnitType[] {
    const category = BUILD_CATEGORIES[slot];
    if (category === undefined) return [];
    return categoryUnits(category, (type) =>
      this.game.config().isUnitDisabled(type),
    );
  }

  /** How many of a unit I have (levels), or null for one-shot weapons. */
  private unitCount(type: UnitType): number | null {
    switch (type) {
      case UnitType.City:
        return this._cities;
      case UnitType.Factory:
        return this._factories;
      case UnitType.Port:
        return this._port;
      case UnitType.DefensePost:
        return this._defensePost;
      case UnitType.MissileSilo:
        return this._missileSilo;
      case UnitType.SAMLauncher:
        return this._samLauncher;
      case UnitType.Radar:
        return this._radar;
      case UnitType.Warship:
        return this._warships;
      default:
        return this._counts.get(type) ?? null;
    }
  }

  /** Opens a category's list, or closes it when it is the open one. */
  private toggleCategory(slot: number) {
    const open = this.openCategory() === slot;
    this._hoveredCategory = null;
    this.inputHandler.setBuildCategory(open ? null : slot);
    this.requestUpdate();
  }

  private getHotkey(action: string, defaultCode: string): string {
    // Without a keyboard the hotkeys cannot be used, so don't resolve them
    // (or the keyboard layout behind them) and don't show them.
    if (!Platform.hasKeyboard) return "";
    return resolveKeybindLabel(
      this.keybinds[action],
      defaultCode,
      this.keyboardLayout.map,
    );
  }

  private renderCategoryItem(
    category: BuildCategory,
    slot: number,
    needs: BuildNeeds,
  ) {
    const units = this.listedUnits(slot);
    // A category whose units this game all disables has no tile. One with
    // nothing in it yet (sea installations) keeps its place, dimmed.
    if (category.units.length > 0 && units.length === 0) return html``;
    const ghost = this.uiState.ghostStructure;
    const open = this.openCategory() === slot;
    const selected = open || (ghost !== null && units.includes(ghost));
    const states = units.map((type) => this.buildState(type, needs));
    const state: BuildState = states.every((st) => st === "locked")
      ? "locked"
      : states.includes("ready")
        ? "ready"
        : "poor";
    const counts = units
      .map((type) => this.unitCount(type))
      .filter((n): n is number => n !== null);
    const number = counts.length > 0 ? counts.reduce((a, b) => a + b, 0) : null;
    const showLock = state === "locked" && units.length > 0;
    const hotkey = this.getHotkey(
      buildCategoryAction(slot),
      `Digit${BUILD_SLOT_DIGITS[slot]}`,
    );
    const name = translateText(`build_menu.category.${category.id}`);
    const label = [
      name,
      ...(number !== null && state !== "locked" ? [renderNumber(number)] : []),
    ].join(", ");

    return html`
      <div
        class="flex flex-col items-center relative"
        data-category=${category.id}
        data-category-slot=${slot}
        @mouseenter=${(event: MouseEvent) => {
          this._hoveredCategory = {
            slot,
            element: event.currentTarget as HTMLElement,
          };
          this.requestUpdate();
        }}
        @mouseleave=${() => {
          this._hoveredCategory = null;
          this.requestUpdate();
        }}
      >
        <div
          class="${TILE} ${TILE_SELECTION[selected ? "selected" : "idle"]} ${
            hotkey ? "" : KEYLESS.tile
          }"
          role="button"
          aria-label=${label}
          aria-expanded=${open}
          aria-pressed=${selected}
          data-build-state=${state}
          @click=${() => this.toggleCategory(slot)}
        >
          <div
            class="${CONTENT} ${
              hotkey || showLock
                ? COLUMNS.two
                : number === null
                  ? COLUMNS.one
                  : COLUMNS.countOnly
            }"
          >
            <of-icon
              name=${category.icon}
              size="20"
              class="${ICON} ${ICON_STATE[state]} ${
                hotkey
                  ? `${ICON_KEYED} ${showLock ? ICON_CROWDED : ""}`
                  : KEYLESS[showLock ? "locked" : "open"]
              }"
            ></of-icon>
            ${
              hotkey
                ? html`<span
                    class="unit-display-hotkey ${HOTKEY} ${
                      showLock ? HOTKEY_LOCKED : ""
                    }"
                    >${compactKeyLabel(hotkey)}</span
                  >`
                : nothing
            }
            ${
              number !== null && state !== "locked"
                ? html`<span
                    data-unit-count
                    class="${COUNT} ${ICON_STATE[state]} ${
                      number === 0 ? COUNT_EMPTY : ""
                    }"
                    >${renderNumber(number)}</span
                  >`
                : nothing
            }
            ${
              showLock
                ? html`<of-icon
                    name="lock"
                    size="10"
                    data-unit-lock
                    class=${LOCK}
                  ></of-icon>`
                : nothing
            }
          </div>
        </div>
      </div>
    `;
  }

  /**
   * The open category's units, in a column above its tile (left of it in
   * the side column). Each row's number picks it from the keyboard.
   */
  private renderCategoryList(needs: BuildNeeds) {
    const slot = this.openCategory();
    if (slot === null) return nothing;
    const category = BUILD_CATEGORIES[slot];
    const tile = this.querySelector<HTMLElement>(
      `[data-category-slot="${slot}"]`,
    );
    const root = this.querySelector<HTMLElement>(".unit-display-root");
    // Placed from its tile, so the first render after the tile appears
    // places it (see updated()).
    if (category === undefined || tile === null || root === null) {
      return nothing;
    }
    const tileBounds = tile.getBoundingClientRect();
    const rootBounds = root.getBoundingClientRect();
    const zoom = root.currentCSSZoom ?? 1;
    let style: string;
    let placement: string;
    if (this.isSideBar()) {
      const left = (tileBounds.left - rootBounds.left) / zoom - 6;
      const top =
        (tileBounds.top + tileBounds.height / 2 - rootBounds.top) / zoom;
      style = `left: ${left}px; top: ${top}px;`;
      placement = "-translate-x-full -translate-y-1/2";
    } else {
      const left =
        (tileBounds.left + tileBounds.width / 2 - rootBounds.left) / zoom;
      const top = (tileBounds.top - rootBounds.top) / zoom - 4;
      style = `left: ${left}px; top: ${top}px;`;
      placement = "-translate-x-1/2 -translate-y-full";
    }
    const units = this.listedUnits(slot);
    return html`
      <div
        class="${LIST} ${placement}"
        style=${style}
        role="menu"
        aria-label=${translateText(`build_menu.category.${category.id}`)}
      >
        <div class=${LIST_TITLE}>
          ${translateText(`build_menu.category.${category.id}`)}
        </div>
        ${
          units.length === 0
            ? html`<div class=${ENTRY_EMPTY}>
                ${translateText("build_menu.category_empty")}
              </div>`
            : units.map((type, index) =>
                this.renderListEntry(type, index, needs),
              )
        }
      </div>
    `;
  }

  private renderListEntry(
    unitType: PlayerBuildableUnitType,
    index: number,
    needs: BuildNeeds,
  ) {
    const look = UNIT_LOOK[unitType];
    const structureKey = look.key;
    const number = this.unitCount(unitType);
    const hotkey = Platform.hasKeyboard ? String(BUILD_SLOT_DIGITS[index]) : "";
    const selected = this.uiState.ghostStructure === unitType;
    const state = this.buildState(unitType, needs);
    const name = translateText("unit_type." + structureKey);
    // The label stands in for what the row holds, so the count goes in it.
    const label = [
      name,
      ...(number !== null && state !== "locked" ? [renderNumber(number)] : []),
      ...(state === "ready" ? [] : [this.unbuildableReason(unitType, state)]),
    ].join(", ");

    return html`
      <div
        class="relative"
        data-unit=${structureKey}
        @mouseenter=${(event: MouseEvent) => {
          this._hoveredUnitTooltip = {
            unitType,
            structureKey,
            hotkey,
            element: event.currentTarget as HTMLElement,
          };
          this.requestUpdate();
        }}
        @mouseleave=${() => {
          this._hoveredUnitTooltip = null;
          this.requestUpdate();
        }}
        @pointerdown=${(event: PointerEvent) => {
          this.startPeek(event, unitType, structureKey, hotkey);
          this.armPlaceDrag(event, unitType);
        }}
      >
        <div
          class="${ENTRY} ${TILE_SELECTION[selected ? "selected" : "idle"]}"
          role="menuitem"
          aria-label=${label}
          aria-pressed=${selected}
          aria-disabled=${!selected && state !== "ready"}
          data-build-state=${state}
          @click=${(event: Event) =>
            this.onUnitClick(event, unitType, selected)}
          @pointerenter=${(event: PointerEvent) =>
            this.onUnitPointerEnter(event, unitType)}
          @pointerleave=${(event: PointerEvent) =>
            this.onUnitPointerLeave(event)}
        >
          ${
            hotkey
              ? html`<span class="unit-display-hotkey ${ENTRY_KEY}"
                  >${hotkey}</span
                >`
              : nothing
          }
          <of-icon
            name=${look.icon}
            size="18"
            class=${ICON_STATE[state]}
          ></of-icon>
          <span class="${ENTRY_NAME} ${ICON_STATE[state]}">${name}</span>
          ${
            number !== null && state !== "locked"
              ? html`<span
                  data-unit-count
                  class="${ENTRY_COUNT} ${number === 0 ? COUNT_EMPTY : ""}"
                  >${renderNumber(number)}</span
                >`
              : nothing
          }
          ${
            state === "locked"
              ? html`<of-icon
                  name="lock"
                  size="10"
                  data-unit-lock
                  class="text-white/60"
                ></of-icon>`
              : html`<span
                  class="flex items-center gap-0.5 text-xs leading-none ${DETAILS_PRICE[state]}"
                  ><of-icon name="gold" size="11"></of-icon>${renderNumber(
                    this.cost(unitType),
                  )}</span
                >`
          }
        </div>
      </div>
    `;
  }

  /** A category tile's name, above it (left of it in the side column). */
  private renderCategoryTooltip() {
    const hovered = this._hoveredCategory;
    if (hovered === null || !hovered.element.isConnected) return nothing;
    // Its list says the same, and the tooltip would sit on it.
    if (this.openCategory() === hovered.slot) return nothing;
    if (this._hoveredUnitTooltip !== null || this._peekedUnitTooltip !== null)
      return nothing;
    const category = BUILD_CATEGORIES[hovered.slot];
    const root = this.querySelector<HTMLElement>(".unit-display-root");
    const itemBounds = hovered.element.getBoundingClientRect();
    const rootBounds = root?.getBoundingClientRect();
    const zoom = root?.currentCSSZoom ?? 1;
    let style: string;
    let placement: string;
    if (this.isSideBar()) {
      const left = (itemBounds.left - (rootBounds?.left ?? 0)) / zoom - 6;
      const top =
        (itemBounds.top + itemBounds.height / 2 - (rootBounds?.top ?? 0)) /
        zoom;
      style = `left: ${left}px; top: ${top}px;`;
      placement = "-translate-x-full -translate-y-1/2";
    } else {
      const left =
        (itemBounds.left + itemBounds.width / 2 - (rootBounds?.left ?? 0)) /
        zoom;
      const top = (itemBounds.top - (rootBounds?.top ?? 0)) / zoom - 4;
      style = `left: ${left}px; top: ${top}px;`;
      placement = "-translate-x-1/2 -translate-y-full";
    }
    return html`
      <div
        class="unit-display-category-tooltip hidden pointer-fine:block absolute ${placement} w-max text-xs font-bold text-white hud-modal rounded-md px-2 py-1 z-[100] pointer-events-none"
        style=${style}
      >
        ${translateText(`build_menu.category.${category.id}`)}
      </div>
    `;
  }

  private onUnitClick(
    event: Event,
    unitType: PlayerBuildableUnitType,
    selected: boolean,
  ) {
    const item = (event.currentTarget as HTMLElement).closest("[data-unit]");
    const fromTouch = this.isTouchClick(event, item);
    // A press that turned into a peek shows the details instead of
    // selecting the unit
    if (this.suppressNextClick || this.suppressReleaseClick) {
      this.suppressNextClick = false;
      this.suppressReleaseClick = false;
      return;
    }
    if (selected) {
      this.inputHandler.setGhostStructure(null, "GUIclick");
      this.inputHandler.setBuildCategory(null);
    } else if (this.canBuild(unitType)) {
      this.inputHandler.setGhostStructure(unitType, "GUIclick");
      // The pick stays armed until Escape; its list has done its job.
      this.inputHandler.setBuildCategory(null);
      if (fromTouch) {
        this.eventBus?.emit(new TouchGhostPlacementSelectEvent());
        this.eventBus?.emit(
          new ToggleStructureEvent(highlightTypesForUnit(unitType)),
        );
      }
    } else if (fromTouch) {
      // A tap has no hover to fall back to: show the selected unit's.
      const selectedGhost = this.uiState.ghostStructure;
      this.eventBus?.emit(
        new ToggleStructureEvent(
          selectedGhost === null ? null : highlightTypesForUnit(selectedGhost),
        ),
      );
    }
    this.requestUpdate();
  }

  private onUnitPointerEnter(
    event: PointerEvent,
    unitType: PlayerBuildableUnitType,
  ) {
    if (event.pointerType === "touch") return;
    this.eventBus?.emit(
      new ToggleStructureEvent(highlightTypesForUnit(unitType)),
    );
  }

  private onUnitPointerLeave(event: PointerEvent) {
    if (event.pointerType === "touch") return;
    this.eventBus?.emit(new ToggleStructureEvent(null));
  }

  private renderUnitTooltip(needs: BuildNeeds) {
    // A peek wins over a hover: it is the one the player asked for by
    // holding the button.
    const peek = this._peekedUnitTooltip;
    const tooltip = peek ?? this._hoveredUnitTooltip;
    if (!tooltip) return nothing;
    // The item can go away (a unit gets disabled) while it is hovered.
    if (!tooltip.element.isConnected) return nothing;
    const state = this.buildState(tooltip.unitType, needs);
    const displayHotkey = tooltip.hotkey
      .replace("Digit", "")
      .replace("Key", "")
      .toUpperCase();
    // Measured at render time so the tooltip follows the item when the bar
    // scrolls or the layout changes, instead of staying where it was hovered.
    const root = this.querySelector<HTMLElement>(".unit-display-root");
    const itemBounds = tooltip.element.getBoundingClientRect();
    const rootBounds = root?.getBoundingClientRect();
    // The bounds are on screen; left and top are in the HUD's zoomed pixels.
    const zoom = root?.currentCSSZoom ?? 1;
    const sideBar = this.isSideBar();
    let left: number;
    let top: number;
    let placement: string;
    if (sideBar) {
      // Left of the item, centred on it, so it doesn't cover the bar.
      left = (itemBounds.left - (rootBounds?.left ?? 0)) / zoom - 6;
      top =
        (itemBounds.top + itemBounds.height / 2 - (rootBounds?.top ?? 0)) /
        zoom;
      placement =
        "-translate-x-full -translate-y-1/2 max-w-[min(16rem,100vw/var(--hud-zoom,1)_-_5rem)]";
      this._tooltipCenter = top;
    } else if (tooltip.element.closest(".unit-display-list") !== null) {
      // A row of the open list: to its right, so it covers no other row.
      left = (itemBounds.right - (rootBounds?.left ?? 0)) / zoom + 6;
      top =
        (itemBounds.top + itemBounds.height / 2 - (rootBounds?.top ?? 0)) /
        zoom;
      placement =
        "-translate-y-1/2 max-w-[min(16rem,100vw/var(--hud-zoom,1)_-_1rem)]";
      this._tooltipCenter = null;
    } else {
      left =
        (itemBounds.left + itemBounds.width / 2 - (rootBounds?.left ?? 0)) /
        zoom;
      top = (itemBounds.top - (rootBounds?.top ?? 0)) / zoom - 4;
      placement =
        "-translate-x-1/2 -translate-y-full max-w-[min(100%_-_1rem,100vw/var(--hud-zoom,1)_-_1rem)]";
      this._tooltipCenter = left;
    }

    return html`
      <div
        class="unit-display-tooltip ${peek ? "block" : "hidden pointer-fine:block"} absolute ${placement} text-white/70 text-center w-max break-words text-xs hud-modal rounded-md p-2 z-[100] pointer-events-none"
        style=${`left: ${left}px; top: ${top}px;`}
      >
        <div class="font-bold text-sm text-white mb-1">
          ${translateText("unit_type." + tooltip.structureKey)}${
            tooltip.hotkey ? ` [${displayHotkey}]` : ""
          }
        </div>
        <div class="p-2">
          ${translateText("build_menu.desc." + tooltip.structureKey)}
        </div>
        ${
          tooltip.unitType === UnitType.Warship && Platform.hasKeyboard
            ? html`<div
                class="mt-1 px-2 py-1 text-[10px] text-cyan-300 border-t border-white/10"
              >
                ⇧ ${translateText("build_menu.warship_shift_hint")}
              </div>`
            : null
        }
        ${
          state === "ready"
            ? nothing
            : html`<div class="mb-0.5 ${REASON_STATE[state]}">
                ${this.unbuildableReason(tooltip.unitType, state)}
              </div>`
        }
        <div class="flex items-center justify-center gap-1">
          <of-icon name="gold" size="13"></of-icon>
          <span class=${DETAILS_PRICE[state]}
            >${renderNumber(this.cost(tooltip.unitType))}</span
          >
        </div>
      </div>
    `;
  }
}
