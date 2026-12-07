import {
  PlayerBuildableUnitType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import type { OfIconName } from "./components/OfIcon";

/**
 * The build bar's categories. The number keys pick a category first (1 to 9,
 * then 0), which opens its list; a second number key picks a unit from that
 * list, counting from 1. Slots past the last category are reserved: their
 * keys do nothing yet.
 */
export interface BuildCategory {
  /** Key under build_menu.category in the translations. */
  readonly id: string;
  readonly icon: OfIconName;
  readonly units: readonly PlayerBuildableUnitType[];
}

export const BUILD_CATEGORIES: readonly BuildCategory[] = [
  {
    id: "land_installations",
    icon: "land-installations",
    units: [UnitType.City, UnitType.Factory],
  },
  {
    id: "coast_installations",
    icon: "coast-installations",
    units: [UnitType.Port],
  },
  {
    id: "sea_installations",
    icon: "sea-installations",
    units: [UnitType.OilRig, UnitType.Hydrophone],
  },
  {
    id: "ships",
    icon: "ships",
    units: [UnitType.Warship, UnitType.Submarine],
  },
  {
    id: "offensive_installations",
    icon: "target",
    units: [UnitType.MissileSilo],
  },
  {
    id: "defensive_weapon_systems",
    icon: "shield",
    units: [UnitType.DefensePost, UnitType.SAMLauncher, UnitType.Radar],
  },
  {
    id: "offensive_weapons",
    icon: "explosion",
    // The nuke (the atom bomb; hydrogen bombs and MIRVs are gone), and the
    // rod from god, dropped from a satellite.
    units: [UnitType.AtomBomb, UnitType.RodFromGod],
  },
  {
    id: "space",
    icon: "satellite",
    units: [UnitType.LaunchComplex, UnitType.Satellite],
  },
  {
    id: "air",
    icon: "airport",
    units: [UnitType.Airport, UnitType.Bomber, UnitType.Paratrooper],
  },
];

/** The number keys in slot order: 1 to 9, then 0. */
export const BUILD_SLOT_DIGITS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0] as const;

/** The keybind action of a category slot (0-based): buildCategory1 … buildCategory0. */
export function buildCategoryAction(slot: number): string {
  return `buildCategory${BUILD_SLOT_DIGITS[slot]}`;
}

/** The slot (0-based) a number key stands for: 1 is the first, 0 the tenth. */
export function slotOfDigit(digit: number): number {
  return digit === 0 ? 9 : digit - 1;
}

/** The units a category lists, without the ones this game disables. */
export function categoryUnits(
  category: BuildCategory,
  isDisabled: (type: UnitType) => boolean,
): PlayerBuildableUnitType[] {
  return category.units.filter((type) => !isDisabled(type));
}

/** The slot of the category a unit is listed in, or -1. */
export function categoryOfUnit(type: UnitType): number {
  return BUILD_CATEGORIES.findIndex((c) =>
    (c.units as readonly UnitType[]).includes(type),
  );
}
