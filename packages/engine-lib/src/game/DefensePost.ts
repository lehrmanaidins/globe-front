/**
 * Defense posts stack in levels. Each level widens the area a post defends
 * and makes attacks into it costlier (bloodier for the attacker, slower).
 * Like a radar's reach, each level adds half what the one before it did, so
 * the effect levels off: the range goes 30, 50, 60, 65, … up to 70 tiles.
 *
 * Shared by the engine (AttackExecution, EngineConfig.attackLogic) and the
 * client (the coverage overlay, the build ghost's ring). Integer shifts keep
 * it deterministic.
 */

/** A level-1 post's range, and the most the levels above it add. */
const BASE_RANGE = 30;
const RANGE_GAIN = 40;
/** A level-1 post's attacker-loss and slow-down multipliers, and the most levels add. */
const BASE_DEFENSE = 5;
const DEFENSE_GAIN = 5;
const BASE_SLOW = 3;
const SLOW_GAIN = 3;

/** How much of the levels' full gain `level` has: 0 at level 1, ½, ¾, … towards 1. */
function gainShare(level: number): number {
  const k = Math.max(0, Math.min(16, Math.floor(level) - 1));
  return (100 - (100 >> k)) / 100;
}

/** Tiles a post of `level` defends around it (30 at level 1, up to 70). */
export function defensePostRange(level: number): number {
  return BASE_RANGE + Math.floor(RANGE_GAIN * gainShare(level));
}

/** The furthest any post defends: the search radius for posts near a tile. */
export const MAX_DEFENSE_POST_RANGE = BASE_RANGE + RANGE_GAIN;

/** How much bloodier an attack is inside a post of `level`'s area (5 at level 1, up to 10). */
export function defensePostDefenseBonus(level: number): number {
  return BASE_DEFENSE + DEFENSE_GAIN * gainShare(level);
}

/** How much slower an attack is inside a post of `level`'s area (3 at level 1, up to 6). */
export function defensePostSpeedBonus(level: number): number {
  return BASE_SLOW + SLOW_GAIN * gainShare(level);
}
