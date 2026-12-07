import { PlayerBuildableUnitType } from "@openfront/engine-api/game/GameTypes";

export interface UIState {
  preventStacking?: boolean;
  attackRatio: number;
  ghostStructure: PlayerBuildableUnitType | null;
  rocketDirectionUp: boolean;
  upgradeMultiplier: number;
  /**
   * The build bar category whose list is open (a slot of BUILD_CATEGORIES),
   * or null. Its number keys then pick from the list.
   */
  buildCategory?: number | null;
}
