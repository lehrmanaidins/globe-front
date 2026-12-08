/**
 * Defense posts stack in levels: each level defends a wider area and makes
 * attacks into it bloodier and slower (engine-lib/game/DefensePost.ts).
 */
import {
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import {
  defensePostDefenseBonus,
  defensePostRange,
  defensePostSpeedBonus,
  MAX_DEFENSE_POST_RANGE,
} from "@openfront/engine-lib/game/DefensePost";
import type { AttackLogicInput } from "@openfront/engine/configuration/EngineConfig";
import { AttackExecution } from "@openfront/engine/execution/AttackExecution";
import { describe, expect, it, vi } from "vitest";
import { setup } from "../../util/Setup";
import { UseRealAttackLogic } from "../../util/TestConfig";

describe("defense post levels", () => {
  it("each level reaches further, levelling off at the most any post defends", () => {
    expect([1, 2, 3, 4, 5].map(defensePostRange)).toEqual([30, 50, 60, 65, 67]);
    expect(defensePostRange(100)).toBe(MAX_DEFENSE_POST_RANGE);
    for (let l = 1; l < 40; l++) {
      expect(defensePostRange(l)).toBeLessThanOrEqual(MAX_DEFENSE_POST_RANGE);
    }
  });

  it("each level defends harder, from the old level-1 values", () => {
    expect(defensePostDefenseBonus(1)).toBe(5);
    expect(defensePostSpeedBonus(1)).toBe(3);
    expect(defensePostDefenseBonus(2)).toBe(7.5);
    expect(defensePostSpeedBonus(2)).toBe(4.5);
    expect(defensePostDefenseBonus(3)).toBeGreaterThan(7.5);
    expect(defensePostDefenseBonus(100)).toBeLessThanOrEqual(10);
    expect(defensePostSpeedBonus(100)).toBeLessThanOrEqual(6);
  });

  it("can be upgraded", async () => {
    const game = await setup("big_plains", { instantBuild: true });
    expect(game.config().unitInfo(UnitType.DefensePost).upgradable).toBe(true);
  });

  /**
   * On big_plains (200×200), the attacker holds x < 100 and the defender
   * the rest, with a post 40 tiles behind the front. The post's level the
   * attack meets on the front tiles, as AttackExecution hands attackLogic.
   */
  async function levelAtFront(postLevel: number): Promise<number> {
    const a = new PlayerInfo("a", PlayerType.Human, null, "a");
    const d = new PlayerInfo("d", PlayerType.Human, null, "d");
    const game = await setup(
      "big_plains",
      { instantBuild: true },
      [a, d],
      undefined,
      UseRealAttackLogic,
    );
    const attacker = game.player("a");
    const defender = game.player("d");
    for (let y = 0; y < 200; y++) {
      for (let x = 0; x < 200; x++) {
        (x < 100 ? attacker : defender).conquer(game.ref(x, y));
      }
    }
    attacker.setTroops(1_000_000);
    defender.setTroops(1_000_000);
    const post = defender.buildUnit(
      UnitType.DefensePost,
      game.ref(140, 100),
      {},
    );
    for (let l = 1; l < postLevel; l++) post.increaseLevel();
    const seen: number[] = [];
    const logic = game.config().attackLogic.bind(game.config());
    vi.spyOn(game.config(), "attackLogic").mockImplementation(
      (input: AttackLogicInput) => {
        seen.push(input.defensePostLevel);
        return logic(input);
      },
    );
    game.addExecution(new AttackExecution(100_000, attacker, defender.id()));
    for (let i = 0; i < 5; i++) game.executeNextTick();
    expect(seen.length).toBeGreaterThan(0);
    return Math.max(...seen);
  }

  it("a level-1 post doesn't reach a front 40 tiles off; a level-2 one does", async () => {
    expect(await levelAtFront(1)).toBe(0);
    expect(await levelAtFront(2)).toBe(2);
    expect(await levelAtFront(3)).toBe(3);
  });
});
