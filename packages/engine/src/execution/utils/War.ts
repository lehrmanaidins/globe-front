import {
  MessageType,
  PlayerType,
  TerraNullius,
} from "@openfront/engine-api/game/GameTypes";
import { Game, Player } from "../../game/Game";

/**
 * Called as `attacker` moves against `target` (an attack, a landing, a
 * strike). Nations, whose AI picks targets on its own, declare war on a
 * neutral target first. A human must declare war from the diplomacy menu;
 * one who tries to fight a neutral player instead is told so.
 *
 * Returns whether `attacker` may fight `target` now (always, for free land
 * and its own).
 */
export function readyForWar(
  mg: Game,
  attacker: Player,
  target: Player | TerraNullius,
): boolean {
  if (!target.isPlayer() || target === attacker) return true;
  if (attacker.isHostileTo(target)) return true;
  // A disconnected teammate's or ally's land is free to take.
  if (target.isDisconnected() && attacker.isFriendly(target, true)) return true;
  if (attacker.type() === PlayerType.Nation && attacker.canDeclareWar(target)) {
    attacker.declareWar(target);
    return attacker.isHostileTo(target);
  }
  if (attacker.type() === PlayerType.Human && attacker.canDeclareWar(target)) {
    mg.displayMessage(
      "events_display.declare_war_first",
      MessageType.ATTACK_FAILED,
      attacker.id(),
      undefined,
      { name: target.displayName() },
      undefined,
      target.id(),
    );
  }
  return false;
}

/**
 * Rejects any alliance request pending between `launcher` and `target`, in
 * either direction, as a strike is launched: an alliance accepted while the
 * missile flies would otherwise shield the target from it, or spare the
 * launcher a fight it started.
 */
export function cancelAllianceRequests(
  launcher: Player,
  target: Player | TerraNullius,
): void {
  if (!target.isPlayer() || target === launcher) return;
  for (const req of launcher.outgoingAllianceRequests()) {
    if (req.recipient() === target) req.reject();
  }
  for (const req of launcher.incomingAllianceRequests()) {
    if (req.requestor() === target) req.reject();
  }
}
