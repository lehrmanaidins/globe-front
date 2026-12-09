/**
 * Pure (no WebGL) helpers that turn the `settings.fx` slice into per-spawn
 * FX parameters. Kept out of the passes so they can be unit-tested.
 */

import {
  UT_ATOM_BOMB,
  UT_HYDROGEN_BOMB,
  UT_MIRV_WARHEAD,
  UT_ROD_FROM_GOD,
} from "../../../types";
import type { RenderSettings } from "../../RenderSettings";

/** Which sprites a draw call covers (the shader's uLayer). */
export const FxSpriteLayer = {
  /** Every sprite, flat: a flat map. */
  All: 0,
  /** Only those painted on the ground: a globe's face renders. */
  Ground: 1,
  /** Only the billboards, placed through the globe camera. */
  Billboard: 2,
} as const;
export type FxSpriteLayer = (typeof FxSpriteLayer)[keyof typeof FxSpriteLayer];

/**
 * Visual explosion radius (shockwave / debris scatter — not the gameplay
 * damage radius) for a detonating unit type, or undefined for non-nukes.
 */
export function nukeExplosionRadius(
  fx: RenderSettings["fx"],
  unitType: string,
): number | undefined {
  switch (unitType) {
    case UT_ATOM_BOMB:
      return fx.nukeRadiusAtom;
    case UT_HYDROGEN_BOMB:
      return fx.nukeRadiusHydro;
    case UT_MIRV_WARHEAD:
      return fx.nukeRadiusMirv;
    case UT_ROD_FROM_GOD:
      return fx.nukeRadiusRod;
    default:
      return undefined;
  }
}
