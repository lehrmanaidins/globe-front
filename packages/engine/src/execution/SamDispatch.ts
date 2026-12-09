import {
  GameType,
  SamTargetAircraft,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import {
  DetectionRanges,
  detectionRanges,
  radarSees,
} from "@openfront/engine-lib/game/Detection";
import { Game, Player, Unit } from "../game/Game";

/** Bombs a SAM shoots at. The MIRV carrier itself can't be hit, only its warheads. */
export const SAM_NUKE_TARGETS = [
  UnitType.AtomBomb,
  UnitType.HydrogenBomb,
  UnitType.MIRVWarhead,
] as const;

const NUKE_TARGETS: ReadonlySet<UnitType> = new Set(SAM_NUKE_TARGETS);

interface Plan {
  tick: number;
  shots: Map<number, Unit[]>;
}

// One plan per game per tick, made by the first SAM to ask. It depends only
// on the game state at that point of the tick, so it is the same on every
// client and after a restore, and needs no snapshot.
const plans = new WeakMap<Game, Plan>();

/**
 * What `sam` fires at this tick. SAMs have no range of their own: when a
 * radar sees a nuke or an aircraft, the nearest SAM with a missile loaded,
 * of the radar's owner or a friend of theirs, fires at it, however far away
 * it is. Each target draws one missile; a SAM with several loaded can be the
 * nearest for several targets.
 */
export function samShots(mg: Game, sam: Unit): readonly Unit[] {
  let plan = plans.get(mg);
  if (plan === undefined || plan.tick !== mg.ticks()) {
    plan = { tick: mg.ticks(), shots: planShots(mg) };
    plans.set(mg, plan);
  }
  return plan.shots.get(sam.id()) ?? [];
}

/**
 * Whether a SAM of `samOwner` may shoot at `target`: anything of an enemy's,
 * and a neutral player's strike headed for an ally's (or teammate's) land,
 * which SAMs defend like their own. Other neutral players' craft are left
 * alone.
 */
export function samMayShoot(mg: Game, samOwner: Player, target: Unit): boolean {
  const owner = target.owner();
  if (owner === samOwner) return false;
  if (samOwner.isHostileTo(owner)) return true;
  if (!samOwner.isFriendly(owner)) {
    const aim = target.targetTile();
    if (aim === undefined) return false;
    const victim = mg.owner(aim);
    return (
      victim.isPlayer() &&
      victim !== owner &&
      samOwner.isFriendly(victim) &&
      owner.isHostileTo(victim)
    );
  }
  // Aircraft of friends are left alone; their nukes too, except teammates'
  // once the game is over (aftergame fun, not in singleplayer).
  if (!NUKE_TARGETS.has(target.type())) return false;
  const gameOver =
    mg.getWinner() !== null &&
    mg.config().gameConfig().gameType !== GameType.Singleplayer;
  return gameOver && samOwner.isOnSameTeam(owner);
}

/** Missiles `sam` has loaded once reloads due by now are counted. */
function loadedMissiles(mg: Game, sam: Unit): number {
  const reload = mg.config().SAMCooldown();
  let reloading = 0;
  for (const fired of sam.missileTimerQueue()) {
    if (mg.ticks() - fired < reload) reloading++;
  }
  return sam.level() - reloading;
}

/** The players whose working radars see `target` where it is now. */
function spotters(
  mg: Game,
  target: Unit,
  ranges: DetectionRanges,
): Set<Player> {
  const owners = new Set<Player>();
  const tile = target.tile();
  const alt = target.altitude();
  for (const { unit } of mg.nearbyUnits(
    tile,
    ranges.maxRadar,
    UnitType.Radar,
  )) {
    if (radarSees(mg, unit, tile, alt, ranges)) owners.add(unit.owner());
  }
  return owners;
}

function planShots(mg: Game): Map<number, Unit[]> {
  const shots = new Map<number, Unit[]>();
  const targets = mg
    .units([...SAM_NUKE_TARGETS, ...SamTargetAircraft.types])
    .filter(
      (u) =>
        u.isActive() &&
        !u.targetedBySAM() &&
        // A satellite or rod that reached orbit is out of reach.
        (NUKE_TARGETS.has(u.type()) || u.isTargetable()),
    )
    .sort((a, b) => a.id() - b.id());
  if (targets.length === 0) return shots;
  const sams = mg
    .units(UnitType.SAMLauncher)
    .filter((s) => s.isActive() && !s.isUnderConstruction())
    .sort((a, b) => a.id() - b.id());
  if (sams.length === 0) return shots;

  const loaded = new Map<number, number>();
  for (const sam of sams) loaded.set(sam.id(), loadedMissiles(mg, sam));
  const ranges = detectionRanges(mg.config());

  for (const target of targets) {
    const seenBy = spotters(mg, target, ranges);
    if (seenBy.size === 0) continue;
    let best: Unit | undefined;
    let bestDist = Infinity;
    for (const sam of sams) {
      if (loaded.get(sam.id())! <= 0) continue;
      const owner = sam.owner();
      if (!samMayShoot(mg, owner, target)) continue;
      let cued = false;
      for (const radarOwner of seenBy) {
        if (radarOwner === owner || owner.isFriendly(radarOwner)) {
          cued = true;
          break;
        }
      }
      if (!cued) continue;
      // Sorted by id: on a tie the first (lowest id) stays.
      const d = mg.euclideanDistSquared(sam.tile(), target.tile());
      if (d < bestDist) {
        best = sam;
        bestDist = d;
      }
    }
    if (best === undefined) continue;
    loaded.set(best.id(), loaded.get(best.id())! - 1);
    const list = shots.get(best.id());
    if (list === undefined) shots.set(best.id(), [target]);
    else list.push(target);
  }
  return shots;
}
