import type { TileRef } from "@openfront/engine-api/game/GameMap";

/** TrainType enum — numeric values matching UnitState.trainType. */
export enum TrainType {
  Engine = 0,
  TailEngine = 1,
  Carriage = 2,
}

/** Numeric player type — matching PlayerStatic.playerType. */
export enum PlayerTypeEnum {
  Human = 0,
  Bot = 1,
  Nation = 2,
}

/** Static player data from the header dictionary */
export interface PlayerStatic {
  smallID: number;
  id: string;
  name: string;
  displayName: string;
  clanTag: string | null;
  clientID: string | null;
  playerType: PlayerTypeEnum;
  team: string | null;
  isLobbyCreator: boolean;
  /** Resolved flag image URL, or undefined for no flag. */
  flag?: string;
  /** Resolved crown-cosmetic image URL, or undefined for no crown. */
  crown?: string;
  /** Plays under the verified account username — blue check next to the name. */
  verified?: boolean;
  /** Hex color (e.g. "#ff0000"). Populated from territoryColor (live) or palette (replay). */
  color?: string;
}

export interface AttackData {
  attackerID: number;
  targetID: number;
  troops: number;
  id: string;
  retreating: boolean;
}

export interface AllianceData {
  id: number;
  other: string;
  createdAt: number;
  expiresAt: number;
  hasExtensionRequest: boolean;
}

export interface EmojiData {
  message: string;
  senderID: number;
  recipientID: number | "AllPlayers";
  createdAt: number;
}

export interface PlayerState {
  smallID: number;
  isAlive: boolean;
  isDisconnected: boolean;
  killedBy: string | null;
  deathPosition: number | null;
  tilesOwned: number;
  gold: number;
  /** Cumulative ship-trade revenue (live, from PlayerUpdate). */
  tradeGold: number;
  /** Cumulative train revenue: own trains + external stops (live). */
  trainGold: number;
  /** Cumulative piracy revenue: captured-ship payouts (live). */
  piracyGold: number;
  /** Cumulative gold received from all sources (live). */
  goldEarned: number;
  troops: number;
  isTraitor: boolean;
  traitorRemainingTicks: number;
  inDoomsdayClock: boolean;
  isDecaying: boolean;
  markedDoomsdayClockTick: number;
  betrayals: number;
  hasSpawned: boolean;
  /** TileRef the player picked as their spawn (undefined if not yet spawned). */
  spawnTile?: number;
  lastDeleteUnitTick: number;
  allies: number[];
  embargoes: number[];
  /** Small ids at war with this player (sorted). */
  wars: number[];
  /** Small ids this player has offered peace to. */
  peaceRequests: number[];
  /** Small ids of allies sharing intelligence with this player. */
  intelPartners: number[];
  /** Small ids of allies this player has offered shared intelligence to. */
  intelRequests: number[];
  targets: number[];
  outgoingAttacks: AttackData[];
  incomingAttacks: AttackData[];
  outgoingAllianceRequests: string[];
  alliances: AllianceData[];
  outgoingEmojis: EmojiData[];
}

export interface UnitState {
  id: number;
  unitType: string;
  ownerID: number;
  lastOwnerID: number | null;
  pos: number;
  lastPos: number;
  isActive: boolean;
  reachedTarget: boolean;
  retreating: boolean;
  targetable: boolean;
  waitTicks: number;
  markedForDeletion: number | false; // -1 -> false, else tick
  health: number | null;
  underConstruction: boolean;
  targetUnitId: number | null;
  targetTile: number | null;
  troops: number;
  missileTimerQueue: number[];
  level: number;
  veterancy: number;
  hasTrainStation: boolean;
  trainType: number | null; // 0=Engine, 1=TailEngine, 2=Carriage
  loaded: boolean | null;
  constructionStartTick: number | null;
  samUpgradeStartTick: number | null;
  samUpgradeStartRange: number | null;
  samUpgradeTargetLevel: number | null;
  samUpgradeDuration: number | null;
  /** Height above the surface (nukes, planes, satellites, rods). */
  altitude: number;
  /** Radars: the tile they face; null until aimed. */
  radarAim: number | null;
  /** Radars: blind while turning, until this tick. */
  radarTurnUntil: number;
  /** Hidden units (submarines) given away by firing, seen by everyone. */
  revealed: boolean;
  /** Rods from god coming down out of orbit onto their target. */
  descending: boolean;
  /**
   * Satellites and rods: their orbit is the great circle from orbitFrom
   * (the launch complex) heading toward orbitToward; null for the rest.
   */
  orbitFrom: number | null;
  orbitToward: number | null;
}

/** Minimal dead-unit data needed by the FX pass. */
export interface DeadUnitFx {
  unitType: string;
  pos: number;
  reachedTarget: boolean;
  /** Firing player's smallID — resolves their nuke-explosion cosmetic. */
  ownerSmallID: number;
  /**
   * Resolved nuke-explosion render params (the firing player's cosmetic).
   * Attached by WebGLFrameBuilder before the FX pass consumes the event;
   * undefined when the owner has no nuke-explosion cosmetic (default FX).
   */
  explosion?: NukeExplosionRenderParams;
  /** Ticks since the event occurred (0 = this frame, >0 = seeked past it). */
  tickAge?: number;
}

/**
 * Max palette colors a shockwave instance can carry (vertex-attribute budget);
 * a longer cosmetic palette is truncated.
 */
export const MAX_NUKE_EXPLOSION_COLORS = 4;

/**
 * A firing player's nuke-explosion cosmetic, resolved from catalog attributes
 * into renderer-ready values. `type` picks the visual — an expanding
 * "shockwave" ring, or a firework burst of twinkling "sparkles" that ride
 * outward from the center with the expanding front.
 * `colors` is the palette the effect cycles through
 * (1..MAX_NUKE_EXPLOSION_COLORS rgb in 0..1, never empty);
 * maxRadius is the effect's final radius in world tiles when it fades out
 * (absolute — it does NOT scale with the bomb's blast radius); speed is the
 * rate the effect's width grows in world tiles/s (the effect lasts
 * 2·maxRadius / speed seconds); thickness is the ring band's thickness — or
 * the average sparkle size, glints hash-vary ±50% around it — in world tiles
 * (constant while the effect expands);
 * transitionSpeed is the palette step rate in colors/s (0 = static, negative
 * = reverse cycle) — same semantics as the trail shader's transition
 * frequency (sparkles hash a per-sparkle palette offset on top).
 * Sparkles additionally carry density — roughly the total number of glints
 * in the burst (the renderer derives its grid pitch from it, clamped sane).
 */
interface NukeExplosionRenderParamsBase {
  colors: readonly (readonly [number, number, number])[];
  maxRadius: number;
  speed: number;
  thickness?: number;
  transitionSpeed: number;
}

export type NukeExplosionRenderParams =
  | (NukeExplosionRenderParamsBase & { type: "shockwave" })
  | (NukeExplosionRenderParamsBase & { type: "sparkles"; density?: number })
  | (NukeExplosionRenderParamsBase & { type: "embers"; density?: number });

/** Default nuke-explosion color (purple) when a cosmetic has no usable color. */
export const DEFAULT_NUKE_EXPLOSION_COLOR: readonly [number, number, number] = [
  0.6, 0.1, 1,
];

/** Conquest event data for the gold popup + sword sprite FX. */
export interface ConquestFx {
  x: number; // world tile X (conquered player's name location)
  y: number; // world tile Y
  gold: number; // gold amount awarded
  /** Ticks since the event occurred (0 = this frame, >0 = seeked past it). */
  tickAge?: number;
}

export interface NameEntry {
  playerID: string;
  x: number;
  y: number;
  size: number;
}

/** Per-player status data for the GPU name/status-icon passes. */
export interface PlayerStatusData {
  crown: boolean;
  traitor: boolean;
  disconnected: boolean;
  alliance: boolean;
  allianceReq: boolean;
  target: boolean;
  embargo: boolean;
  nukeActive: boolean;
  nukeTargetsMe: boolean;
  inDoomsdayClock: boolean;
  doomsdayClockDraining: boolean;
  doomsdayClockDecaying: boolean;
  doomsdayClockWarnProgress: number;
  traitorRemainingTicks: number;
  allianceFraction: number;
  allianceRemainingTicks: number;
}

/** Ghost structure preview data for build-mode visualization. */
export interface GhostPreviewData {
  snapToPlacement?: boolean; // Keep displaced structure previews at the resolved build tile.
  ghostType: string; // UnitType string ("City", "Port", etc.)
  tileX: number; // Hover tile X
  tileY: number; // Hover tile Y
  radiusTileX: number;
  radiusTileY: number;
  canBuild: boolean; // Valid placement?
  canUpgrade: boolean; // Upgrading existing structure?
  cost: number; // Gold cost
  multiplier?: number; // Upgrade multiplier (e.g., 5 for x5)
  /** Whether to render the cost label under the ghost (user setting). */
  showCost: boolean;
  /** True if the player has enough gold to afford this build (drives label color). */
  canAfford: boolean;
  ghostRailPaths: TileRef[][]; // TileRef paths for City/Port/Factory previews
  overlappingRailroads: TileRef[]; // TileRefs containing rails in snap zone
  ownerID: number; // Player's smallID (for color)
  /** Tile position of existing structure being upgraded (null if fresh build). */
  upgradeTargetTile: number | null;
  /** Range radius in tiles for the placement circle (0 = no circle). */
  rangeRadius: number;
  /** What nuking here would do to your alliances (colors the range circle). */
  rangeWarning: RangeWarning;
  /**
   * Radars: the tile it would face (outward from your land), drawn as the
   * cone it covers (SamNetworkController) in place of the range circle;
   * null otherwise.
   */
  radarAim?: number | null;
}

/**
 * One piece of a SAM network's reach, drawn on a globe: a SAM's dome lifted
 * off the horizon (aim null) or a radar's 60° cone. Shapes of one group are
 * drawn unioned, as one volume.
 */
export interface SamCoverShape {
  group: number;
  /** Colours the group (self / ally / enemy, or the owner's colour). */
  ownerID: number;
  pos: number;
  range: number;
  /** A radar's aim tile; null for a SAM. */
  aim: number | null;
  alpha: number;
}

/**
 * Range circle warning for a nuke preview: "breaksAlliance" (yellow)
 * breaks an alliance with a traitor or disconnected ally, which carries no
 * traitor mark; "traitor" (flashing red) betrays an ally and marks you a
 * traitor.
 */
export type RangeWarning = "none" | "breaksAlliance" | "traitor";

/**
 * Orbit preview for a satellite or rod ghost (globe maps): the orbit it
 * would fly, tile by tile, starting at the launch complex it would lift off
 * from and heading toward the cursor.
 */
export interface OrbitPreviewData {
  /** The orbit's tiles in order; ring[0] is the launch complex's tile. */
  ring: readonly number[];
  /** UT_SATELLITE or UT_ROD_FROM_GOD. */
  unitType: string;
  /** Hostile SAMs that could shoot it down while it climbs (atlas x, y; range in tiles). */
  sams: readonly { x: number; y: number; r: number }[];
  /**
   * A rod from god's drop, for a rod ghost: the ring is its satellite's
   * orbit, the satellite is at ring[at], flies `ahead` tiles to the drop
   * point (engine-lib rodDropPlan) and the rod deorbits over the last
   * `lead` of them (Config.rodDeorbitLead) onto `target`.
   */
  strike?: { at: number; ahead: number; target: number; lead: number };
  /**
   * For a rod ghost: the orbits of all my satellites with a rod loaded,
   * whose bands together are everywhere a rod can be fired at now. The ring
   * is empty when none of them reaches the cursor.
   */
  reach?: readonly (readonly number[])[];
}

/** Nuke trajectory preview data — Bezier control points + color thresholds. */
export interface NukeTrajectoryData {
  /** Bezier control points (world-space tile coordinates). */
  p0x: number;
  p0y: number;
  p1x: number;
  p1y: number;
  p2x: number;
  p2y: number;
  p3x: number;
  p3y: number;
  /** t-value (0..1) where bomb leaves source's targetable range. -1 if ranges overlap. */
  tUntargetableStart: number;
  /** t-value (0..1) where bomb enters target's targetable range. -1 if ranges overlap. */
  tUntargetableEnd: number;
  /** t-value (0..1) of first SAM intercept point. 1.0 = no intercept. */
  tSamIntercept: number;
  /**
   * Globe maps: the flight's launch and target tiles and bomb type. The arc
   * is then drawn in 3D over its straight ground track (see GlobeFlights)
   * and the Bezier points are unused.
   */
  globe?: {
    src: number;
    dst: number;
    type: string;
    /**
     * A path of its own instead of a missile's arc (a satellite's or rod's
     * climb and orbit): world points, xyz each, NukeTrajectoryPass's sample
     * count + 1 of them; t runs 0..1 by point.
     */
    points?: Float32Array;
  };
}

/**
 * A rectangular region of terrain texels to re-upload, with its bytes stored
 * row-major in a shared buffer (rects are concatenated in array order).
 * Water-nuke deltas use one-row rects (h = 1); a full re-upload (context
 * restore) is a single map-sized rect.
 */
export interface TerrainRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Input data for attack ring visualization. */
export interface AttackRingInput {
  x: number;
  y: number;
  unitId: number;
}

/** In-flight nuke target circle data. */
export interface NukeTelegraphData {
  x: number;
  y: number;
  innerRadius: number;
  outerRadius: number;
  /** Launcher vs local player: 0 = self, 1 = ally/teammate, 2 = enemy. */
  relation: number;
}

/** Lean config for constructing the GPU renderer — no replay-specific fields. */
export interface RendererConfig {
  mapWidth: number;
  mapHeight: number;
  unitTypes: string[];
  players: PlayerStatic[];
  /**
   * Pre-allocated player capacity for GPU textures.
   * Defaults to `players.length` when omitted. Set higher when players
   * arrive after construction (e.g. bots are created on tick 1).
   */
  maxPlayers?: number;
  /**
   * Face size of a globe map's cube atlas (CubeTopology): the map is drawn on
   * a cube-sphere globe. Omitted or 0 = flat map.
   */
  cubeFace?: number;
}
