/**
 * GPURenderer v2 — normalized render pipeline.
 *
 * Draw order:
 *   DATA SYNC: tile flush → heat update → border compute
 *   BASE PASS (darkened by night): terrain → territory fill + stale-nuke ground
 *   NIGHT COMPOSITE (optional): lightmap → scene × (ambient + lightmap)
 *   FULL BRIGHTNESS (always): borders → railroads → ground units → structures →
 *     structure levels → bars → bloom → trails → missiles → fx → conquest → names
 */

import type { MapLayer } from "@openfront/engine-api/game/MapFiles";
import type { Config } from "@openfront/engine-lib/configuration/Config";
import { defensePostRange } from "@openfront/engine-lib/game/DefensePost";
import { CubeProjection, GlobeCamera } from "../../globe/CubeGlobe";
import { translateText } from "../../Utils";
import type { SpiralRibbon } from "../frame/SpiralTrails";
import type {
  AttackRingInput,
  BonusEvent,
  ConquestFx,
  DeadUnitFx,
  GhostPreviewData,
  NameEntry,
  NukeTelegraphData,
  NukeTrajectoryData,
  OrbitPreviewData,
  PlayerState,
  PlayerStatic,
  PlayerStatusData,
  RendererConfig,
  SamCoverShape,
  TerrainRect,
  UnitState,
} from "../types";
import { UT_HYDROPHONE, UT_RADAR, UT_SAM_LAUNCHER } from "../types";
import { Camera } from "./Camera";
import { GLUnavailableError, initGL } from "./initGL";
import { BarPass } from "./passes/BarPass";
import { BorderComputePass } from "./passes/BorderComputePass";
import { BorderStampPass } from "./passes/BorderStampPass";
import { ContrailPass } from "./passes/ContrailPass";
import { CoordinateGridPass } from "./passes/CoordinateGridPass";
import { CrosshairPass } from "./passes/CrosshairPass";
import {
  DefenseCoveragePass,
  type DefensePostStamp,
} from "./passes/DefenseCoveragePass";
import { FalloutBloomPass } from "./passes/FalloutBloomPass";
import { FalloutLightPass } from "./passes/FalloutLightPass";
import { FogPass } from "./passes/FogPass";
import { FxPass } from "./passes/fx-pass";
import { type FaceRender, GlobePass } from "./passes/GlobePass";
import { LightmapPass } from "./passes/LightmapPass";
import { MapLayerPass } from "./passes/MapLayerPass";
import { MoveIndicatorPass } from "./passes/MoveIndicatorPass";
import { NamePass } from "./passes/name-pass";
import { NightCompositePass } from "./passes/NightCompositePass";
import { NukeTelegraphPass } from "./passes/NukeTelegraphPass";
import { NUM_SEGMENTS, NukeTrajectoryPass } from "./passes/NukeTrajectoryPass";
import { OrbitPass } from "./passes/OrbitPass";
import { PointLightPass } from "./passes/PointLightPass";
import { RailroadPass } from "./passes/RailroadPass";
import { RangeCirclePass } from "./passes/RangeCirclePass";
import { SAMRadiusPass } from "./passes/SamRadiusPass";
import { SelectionBoxPass } from "./passes/SelectionBoxPass";
import { SkinAtlasArray } from "./passes/SkinAtlasArray";
import { SmallPlayerGlowPass } from "./passes/SmallPlayerGlowPass";
import type { SpawnCenter } from "./passes/SpawnOverlayPass";
import { SpawnOverlayPass } from "./passes/SpawnOverlayPass";
import { SpiralRibbonPass } from "./passes/SpiralRibbonPass";
import { StructureLevelPass } from "./passes/StructureLevelPass";
import { StructurePass } from "./passes/StructurePass";
import { TerrainPass } from "./passes/TerrainPass";
import { TerritoryPass } from "./passes/TerritoryPass";
import { TrailPass } from "./passes/TrailPass";
import { UnitPass } from "./passes/UnitPass";
import { WorldTextPass } from "./passes/WorldTextPass";
import type { RenderSettings } from "./RenderSettings";
import { AffiliationPalette } from "./utils/Affiliation";
import {
  EFFECT_PALETTE_BLOCKS,
  getPaletteSize,
  hexToRgb,
  MAX_TRAIL_COLORS,
} from "./utils/ColorUtils";
import { CubeFolds } from "./utils/CubeFolds";
import { renderDpr } from "./utils/Dpr";
import { FlightTracker, GlobeTrack } from "./utils/GlobeFlights";
import { OrbitTracker } from "./utils/GlobeOrbits";
import { setGlobeUniforms } from "./utils/GlobeUniforms";
import {
  createTexture2D,
  toScreen,
  toTarget,
  type RenderTarget,
} from "./utils/GlUtils";
import {
  createGPUResources,
  disposeGPUResources,
  type GPUResources,
} from "./utils/GpuResources";
import { HeatManager } from "./utils/HeatManager";
import { radarRange, type SAMInfo } from "./utils/NukeTrajectory";

/** Ghost types that trigger SAM radius overlay (matches upstream SAMRadiusLayer). */
const SAM_RADIUS_GHOST_TYPES = new Set([
  "Missile Silo",
  "SAM Launcher",
  "Radar",
  "City",
  "Atom Bomb",
  "Hydrogen Bomb",
  // SAMs reach it while it climbs: the ranges its path is shown against.
  // (A rod from god can't be shot down, so it shows none.)
  "Satellite",
]);

/** Subset for build-button hover — excludes City/Silo (SAM radii irrelevant). */
const SAM_RADIUS_HIGHLIGHT_TYPES = new Set([
  "SAM Launcher",
  "Radar",
  "Atom Bomb",
  "Hydrogen Bomb",
]);

const GRID_VIEW_KEY = "renderer:grid_view_enabled";

export class GPURenderer {
  private gl: WebGL2RenderingContext;
  private camera: Camera;
  private res: GPUResources;

  /**
   * Set when the context is hardware-accelerated but its MAX_TEXTURE_SIZE is
   * below what the game needs (fingerprinting protection, #4357). The game
   * runs, but the map may render with black areas — the owner should warn.
   */
  readonly glLimited: { renderer: string; maxTextureSize: number } | null;

  // Passes
  private terrainPass: TerrainPass;
  private territoryPass: TerritoryPass;
  private trailPass: TrailPass;
  private spiralRibbonPass: SpiralRibbonPass;
  private borderStampPass: BorderStampPass;
  private borderPass: BorderComputePass;
  private defenseCoveragePass: DefenseCoveragePass;
  private bloomPass: FalloutBloomPass;
  private pointLightPass: PointLightPass;
  private falloutLightPass: FalloutLightPass;
  private lightmapPass: LightmapPass;
  private nightCompositePass: NightCompositePass;
  private structurePass: StructurePass;
  private structureLevelPass: StructureLevelPass;
  private unitPass: UnitPass;
  private namePass: NamePass;
  private fxPass: FxPass;
  private rangeCirclePass: RangeCirclePass;
  private samRadiusPass: SAMRadiusPass;
  /** Hydrophones' hearing (OrbitPass) shows while one is held or highlighted. */
  private hydrophoneGhostVisible = false;
  private hydrophoneHighlightVisible = false;
  private crosshairPass: CrosshairPass;
  private railroadPass: RailroadPass;
  private barPass: BarPass;
  private worldTextPass: WorldTextPass;
  private selectionBoxPass: SelectionBoxPass;
  private moveIndicatorPass: MoveIndicatorPass;
  private nukeTrajectoryPass: NukeTrajectoryPass;
  /** A satellite or rod ghost's flight path, drawn as a nuke's (globe maps). */
  private orbitPathPass: NukeTrajectoryPass | null = null;
  /** The same for a selected satellite or rod, while it stays selected. */
  private selectedPathPass: NukeTrajectoryPass | null = null;
  private selectedPathKey: string | null = null;
  private nukeTelegraphPass: NukeTelegraphPass;
  private heatManager: HeatManager;
  private affiliationPalette: AffiliationPalette;
  private coordinateGridPass: CoordinateGridPass;
  private spawnOverlayPass: SpawnOverlayPass;
  private smallPlayerGlowPass: SmallPlayerGlowPass;
  private fogPass: FogPass;
  private inSpawnPhase = false;

  // Globe view (null = flat map). The flat pipeline draws each visible cube
  // face into that face's target — binding the default framebuffer is
  // redirected there while it runs — and GlobePass wraps them onto the sphere.
  private globe: GlobeCamera | null = null;
  private globePass: GlobePass | null = null;
  private faceTargets: (RenderTarget | null)[] = [];
  private readonly faceRenders: (FaceRender | null)[] = [];
  private screenRedirect: WebGLFramebuffer | null = null;
  private globeState = { x: 0, y: 0, z: 1 };

  // Map-layer passes keyed by layer id, drawn between terrain and territory.
  private mapLayerPasses: Map<string, MapLayerPass> = new Map();
  /** R8UI terrain-bytes texture shared by all layer passes. */
  private terrainBytesTex: WebGLTexture | null = null;
  /** Stored layer definitions for context-restore re-creation. */
  private storedLayers: MapLayer[] = [];
  /** Stored layer images for context-restore re-creation. */
  private storedLayerImages: Map<string, ImageBitmap> = new Map();

  private paletteTex: WebGLTexture;
  private paletteData: Float32Array;
  // Per-player trail-effect palette, keyed by smallID (RGBA32F,
  // 4096×(MAX_TRAIL_COLORS·TRAIL_EFFECT_BLOCKS)): one MAX_TRAIL_COLORS-row block
  // per trail effectType (block 0 = transportShipTrail, block 1 = nukeTrail).
  // Sampled by TrailPass; the shader picks the block from the trail tile's nuke
  // bit.
  private effectTex: WebGLTexture;
  private patternMetaTex: WebGLTexture;
  private patternDataTex: WebGLTexture;
  private skinAtlas: SkinAtlasArray;
  private skinLayerTex: WebGLTexture;
  /** CPU-side mirror of skinLayerTex (0 = no skin, otherwise layer + 1). */
  private skinLayerCpu: Uint8Array;
  /** Per-player anchor (x,y) for skin sampling. (0,0) = world-origin anchor. */
  private skinAnchorTex: WebGLTexture;
  private skinAnchorCpu: Uint16Array;
  private canvas: HTMLCanvasElement;
  private settings: RenderSettings;
  private sceneTarget: RenderTarget;
  private raf: typeof requestAnimationFrame;
  private caf: typeof cancelAnimationFrame;

  private animId: number | null = null;
  private frameTick = 0;
  private mapW = 0;
  private mapH = 0;

  // Last-uploaded unit/structure maps (selection box + bar pass inputs)
  private lastUnits: Map<number, UnitState> = new Map();
  private lastStructures: Map<number, UnitState> = new Map();

  // Local player relationship data (for SAM radius coloring)
  private localPlayerID = 0;
  private playerTeams = new Map<number, string>(); // smallID → team

  // Alt-view: affiliation recoloring (space hold)
  private altView = false;
  // Grid-view: coordinate grid overlay (M toggle)
  private gridView = false;

  // SAM radius visibility tracking (show if either source is true)
  private samGhostVisible = false;
  private samHighlightVisible = false;
  /** A selected satellite's or rod's trajectory is shown (with SAM ranges). */
  private samSelectedVisible = false;
  /** A radar of mine is being re-aimed: ranges stay shown meanwhile. */
  private radarAimVisible = false;
  /** The local player's allies and teammates. */
  private friendlyIDs: ReadonlySet<number> = new Set();

  // Warship selection — supports any number of selections.
  private selectedUnitIds: number[] = [];
  /** Reusable scratch buffer of {x,y,r,g,b} for the selection-box pass. */
  private readonly selectionBoxEntries: import("./passes/SelectionBoxPass").SelectionEntry[] =
    [];
  private readonly textBoundsScratch = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  private readonly mapBoundsScratch = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  /** Globe maps: missiles in flight, and their contrails. */
  private flights: FlightTracker | null = null;
  private contrailPass: ContrailPass | null = null;
  /** Globe maps: satellites and rods, their view cones and target bands. */
  private orbits: OrbitTracker | null = null;
  private orbitPass: OrbitPass | null = null;
  private readonly peScratch = {} as RenderSettings["passEnabled"];

  constructor(
    canvas: HTMLCanvasElement,
    header: RendererConfig,
    terrainSource: () => Uint8Array,
    paletteData: Float32Array,
    config: Config,
    settings: RenderSettings,
    raf: typeof requestAnimationFrame = requestAnimationFrame.bind(window),
    caf: typeof cancelAnimationFrame = cancelAnimationFrame.bind(window),
  ) {
    this.canvas = canvas;
    // Settings are resolved (defaults + user overrides) by the caller and
    // passed in, so every pass — including texture-baking ones like terrain —
    // is built with the final values. Live changes mutate this object in place.
    this.settings = settings;
    this.raf = raf;
    this.caf = caf;

    // Demand a GPU-accelerated context. A software (SwiftShader) or missing
    // WebGL2 context throws GLUnavailableError, which the game-start path
    // turns into an actionable gate instead of letting the game crawl at
    // ~1fps. A fingerprint-capped context ("limited" — MAX_TEXTURE_SIZE below
    // the palette width, #4357) proceeds anyway; glLimited lets the owner
    // warn the player that the map may render with black areas.
    const res = initGL(canvas, {
      alpha: false,
      antialias: false,
      // OrbitPass draws overlapping satellite views once per pixel with it.
      stencil: true,
      powerPreference: "high-performance",
    });
    if (res.gl === null) {
      throw new GLUnavailableError(res.status, res.renderer);
    }
    this.glLimited =
      res.status === "limited"
        ? { renderer: res.renderer, maxTextureSize: res.maxTextureSize }
        : null;
    const gl = res.gl;
    this.gl = gl;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    const floatExt = gl.getExtension("EXT_color_buffer_float");
    if (!floatExt)
      console.warn("EXT_color_buffer_float not available — palette may fail");

    const mapW = header.mapWidth;
    const mapH = header.mapHeight;
    this.mapW = mapW;
    this.mapH = mapH;

    this.camera = new Camera(mapW, mapH);
    if (header.cubeFace) {
      this.initGlobe(new CubeProjection(header.cubeFace));
    }

    // --- Terrain (static) ---
    // Bake once and let the array go — nothing below retains map-sized
    // terrain bytes; re-bakes call terrainSource again.
    const terrainBytes = terrainSource();
    this.terrainPass = new TerrainPass(
      gl,
      terrainSource,
      terrainBytes,
      mapW,
      mapH,
      {
        backgroundColor:
          hexToRgb(this.settings.terrain.backgroundColor) ?? undefined,
        oceanColor: hexToRgb(this.settings.terrain.oceanColor) ?? undefined,
        sandColor: hexToRgb(this.settings.terrain.sandColor) ?? undefined,
        plainsColor: hexToRgb(this.settings.terrain.plainsColor) ?? undefined,
        highlandColor:
          hexToRgb(this.settings.terrain.highlandColor) ?? undefined,
        mountainColor:
          hexToRgb(this.settings.terrain.mountainColor) ?? undefined,
      },
    );

    // --- Terrain bytes R8UI texture (shared by map-layer passes) ---
    this.terrainBytesTex = createTexture2D(gl, {
      width: mapW,
      height: mapH,
      internalFormat: gl.R8UI,
      format: gl.RED_INTEGER,
      type: gl.UNSIGNED_BYTE,
      data: terrainBytes,
      filter: gl.NEAREST,
    });

    // --- Shared palette texture (RGBA32F, 4096×2) ---
    this.paletteData = paletteData;
    const palW = getPaletteSize();
    this.paletteTex = createTexture2D(gl, {
      width: palW,
      height: 2,
      internalFormat: gl.RGBA32F,
      format: gl.RGBA,
      type: gl.FLOAT,
      data: paletteData,
      filter: gl.NEAREST,
    });

    // Per-player effect texture: EFFECT_PALETTE_BLOCKS stacked blocks of
    // MAX_TRAIL_COLORS rows (block 0 = transportShipTrail, block 1 = nukeTrail,
    // block 2 = structures, block 3 = warship, block 4 = train, block 5 =
    // railroad). Starts zeroed (color count 0 everywhere = no effect →
    // territory/player color).
    const effectRows = MAX_TRAIL_COLORS * EFFECT_PALETTE_BLOCKS;
    this.effectTex = createTexture2D(gl, {
      width: palW,
      height: effectRows,
      internalFormat: gl.RGBA32F,
      format: gl.RGBA,
      type: gl.FLOAT,
      data: new Float32Array(palW * effectRows * 4),
      filter: gl.NEAREST,
    });

    this.patternMetaTex = createTexture2D(gl, {
      width: palW,
      height: 1,
      internalFormat: gl.RGBA32F,
      format: gl.RGBA,
      type: gl.FLOAT,
      data: new Float32Array(palW * 4),
      filter: gl.NEAREST,
    });

    this.patternDataTex = createTexture2D(gl, {
      width: 1024,
      height: palW,
      internalFormat: gl.R8UI,
      format: gl.RED_INTEGER,
      type: gl.UNSIGNED_BYTE,
      data: new Uint8Array(palW * 1024),
      filter: gl.NEAREST,
    });

    // --- Skin atlas (TEXTURE_2D_ARRAY of PNG layers) + per-player layer map ---
    this.skinLayerCpu = new Uint8Array(palW);
    this.skinLayerTex = createTexture2D(gl, {
      width: palW,
      height: 1,
      internalFormat: gl.R8UI,
      format: gl.RED_INTEGER,
      type: gl.UNSIGNED_BYTE,
      data: this.skinLayerCpu,
      filter: gl.NEAREST,
    });
    // Per-player skin anchor: RG16UI, 2× uint16 per player → 4 bytes each.
    // (0,0) sentinel means "no anchor" — shader uses world origin.
    this.skinAnchorCpu = new Uint16Array(palW * 2);
    this.skinAnchorTex = createTexture2D(gl, {
      width: palW,
      height: 1,
      internalFormat: gl.RG16UI,
      format: gl.RG_INTEGER,
      type: gl.UNSIGNED_SHORT,
      data: this.skinAnchorCpu,
      filter: gl.NEAREST,
    });
    // Construct with no URLs — the real atlas is built once initSkinAtlas() is
    // called with the locked-in player skin URLs at game start.
    this.skinAtlas = new SkinAtlasArray(gl, [], () => {});

    // --- Border compute (creates its own borderTex) ---
    // Need a temporary tileTex reference for border compute — we'll create
    // GPUResources first, then wire everything.
    // But borderPass creates its own borderTex internally, so we need to
    // create GPUResources with it. Let's sequence carefully:

    // 1. Create GPUResources (creates tileTex, trailTex, heatTexA/B)
    //    borderTex placeholder — we'll get it from borderPass
    //    First create a dummy, then replace after borderPass is created.

    // Actually: borderPass creates its own internal borderTex (RGBA8).
    // We need tileTex to exist before borderPass. So:
    //   a) Create shared resources (tileTex, trailTex, heatA/B)
    //   b) Create borderPass with tileTex → gives us borderTex
    //   c) Store borderTex in res

    // Create shared textures except borderTex
    this.res = createGPUResources(gl, mapW, mapH, this.paletteTex, null!);

    // --- Border compute (needs tileTex) ---
    this.borderPass = new BorderComputePass(
      gl,
      mapW,
      mapH,
      this.res.tileTex,
      this.settings,
    );
    if (this.globe) {
      this.borderPass.setCubeFolds(new CubeFolds(this.globe.proj.n));
    }
    this.res.borderTex = this.borderPass.getBorderTex();

    // --- Defense coverage (needs tileTex) — per-tile "defended by same-owner
    // post" flag, stamped one instanced circle per post. Replaces the old
    // 64-cap uniform loop; consumed by BorderStampPass. ---
    this.defenseCoveragePass = new DefenseCoveragePass(
      gl,
      mapW,
      mapH,
      this.res.tileTex,
      this.settings,
    );
    if (this.globe) this.defenseCoveragePass.setGlobe(this.globe.proj);

    // --- Heat manager (needs tileTex, heatTexA/B) ---
    this.heatManager = new HeatManager(
      gl,
      mapW,
      mapH,
      this.res.tileTex,
      this.res.heatTexA,
      this.res.heatTexB,
      this.settings,
    );

    // --- Territory (needs tileTex, paletteTex, patternTexs, skinTexs) ---
    this.territoryPass = new TerritoryPass(
      gl,
      mapW,
      mapH,
      this.res.tileTex,
      this.paletteTex,
      this.patternMetaTex,
      this.patternDataTex,
      this.skinAtlas.texture,
      this.skinLayerTex,
      this.skinAnchorTex,
      this.settings,
    );
    // Route per-tile changes to the border pass so it can scatter-recompute
    // just the affected tiles instead of rebuilding the whole map. A tile
    // changing owner can also flip its defense-coverage flag (same-owner test),
    // so mark the coverage stale too — one coalesced re-stamp happens per frame.
    this.territoryPass.setBorderPatchConsumer((x, y, prevOwner, newOwner) => {
      this.borderPass.patchTile(x, y, prevOwner, newOwner);
      this.defenseCoveragePass.markTileDirty(x, y);
    });
    // Territory fill darkens on interior tiles defended by a same-owner post;
    // borderTex lets the fill skip border tiles (those get the checkerboard).
    this.territoryPass.setDefenseCoverageTex(
      this.defenseCoveragePass.getCoverageTex(),
    );
    this.territoryPass.setBorderTex(this.res.borderTex);

    // --- Spawn overlay (needs tileTex) ---
    this.spawnOverlayPass = new SpawnOverlayPass(
      gl,
      mapW,
      mapH,
      this.res.tileTex,
      this.settings.spawnOverlay,
    );

    this.smallPlayerGlowPass = new SmallPlayerGlowPass(
      gl,
      mapW,
      mapH,
      this.res.tileTex,
      this.settings.smallPlayerGlow,
    );

    this.fogPass = new FogPass(gl, mapW, mapH, this.settings.fog);

    // --- Trail (needs trailTex, paletteTex, effectTex) ---
    this.trailPass = new TrailPass(
      gl,
      mapW,
      mapH,
      this.res.trailTex,
      this.paletteTex,
      this.effectTex,
      this.settings,
    );

    // --- Spiral nukeTrail ribbons (drawn above trails, below missiles) ---
    this.spiralRibbonPass = new SpiralRibbonPass(gl, this.settings);

    // --- Border stamp (needs tileTex, paletteTex, borderTex) ---
    this.borderStampPass = new BorderStampPass(
      gl,
      mapW,
      mapH,
      this.res.tileTex,
      this.paletteTex,
      this.res.borderTex,
      this.settings,
    );
    this.borderStampPass.setDefenseCoverageTex(
      this.defenseCoveragePass.getCoverageTex(),
    );

    // --- Fallout bloom (needs tileTex, heatManager) ---
    this.bloomPass = new FalloutBloomPass(
      gl,
      mapW,
      mapH,
      this.res.tileTex,
      this.heatManager,
      this.settings,
    );

    // --- Point lights ---
    this.pointLightPass = new PointLightPass(
      gl,
      header,
      paletteData,
      this.settings,
      config,
    );

    // --- Fallout light (needs tileTex + heatManager; particle flicker is
    //     computed inline using the falloutBloom particle settings) ---
    this.falloutLightPass = new FalloutLightPass(
      gl,
      mapW,
      mapH,
      this.res.tileTex,
      this.heatManager,
      this.settings,
    );

    // --- Lightmap orchestrator ---
    this.lightmapPass = new LightmapPass(
      gl,
      mapW,
      mapH,
      this.pointLightPass,
      this.falloutLightPass,
      this.settings,
    );

    // --- Night composite ---
    this.nightCompositePass = new NightCompositePass(gl, this.settings);

    // --- Railroad (needs tileTex, paletteTex, effectTex) ---
    this.railroadPass = new RailroadPass(
      gl,
      mapW,
      mapH,
      this.res.tileTex,
      this.paletteTex,
      this.effectTex,
      this.terrainBytesTex,
      this.settings,
    );

    // --- Range circle (ghost preview radius) ---
    this.rangeCirclePass = new RangeCirclePass(gl, this.settings);

    // --- SAM radius overlay (dashed green circles during build mode) ---
    this.samRadiusPass = new SAMRadiusPass(gl, mapW, this.settings);
    this.samRadiusPass.setPaletteData(paletteData);
    this.samRadiusPass.setGlobe(this.globe !== null);

    // --- Crosshair (warship placement) ---
    this.crosshairPass = new CrosshairPass(gl);

    // --- Remaining passes (unchanged from v1) ---
    this.structurePass = new StructurePass(
      gl,
      header,
      this.paletteTex,
      this.effectTex,
      this.settings,
    );
    this.structureLevelPass = new StructureLevelPass(gl, header, this.settings);
    this.unitPass = new UnitPass(
      gl,
      header,
      this.paletteTex,
      this.effectTex,
      this.settings,
      config,
    );
    this.namePass = new NamePass(
      gl,
      header,
      paletteData,
      this.settings,
      config,
    );
    this.fxPass = new FxPass(gl, header, this.settings, config);
    this.barPass = new BarPass(gl, header, this.settings, config);
    this.worldTextPass = new WorldTextPass(gl, this.settings, config);
    this.worldTextPass.setMapWidth(this.mapW);
    this.selectionBoxPass = new SelectionBoxPass(gl);
    this.moveIndicatorPass = new MoveIndicatorPass(gl, this.settings);
    this.nukeTrajectoryPass = new NukeTrajectoryPass(gl, this.settings);
    this.nukeTelegraphPass = new NukeTelegraphPass(gl, this.settings);
    if (this.globe) {
      // Missiles fly above the globe: altitudes, contrails, 3D aim arc.
      const track = new GlobeTrack(this.globe.proj);
      this.flights = new FlightTracker(track);
      this.unitPass.setFlights(this.flights);
      this.nukeTrajectoryPass.setGlobe(track);
      this.orbitPathPass = new NukeTrajectoryPass(gl, this.settings);
      this.orbitPathPass.setGlobe(track);
      this.selectedPathPass = new NukeTrajectoryPass(gl, this.settings);
      this.selectedPathPass.setGlobe(track);
      this.contrailPass = new ContrailPass(gl, this.flights);
      this.trailPass.setHideNukeTrails(true);
      this.orbits = new OrbitTracker(track, {
        launchTicks: config.orbitalLaunchTicks(),
        altitude:
          this.settings.orbit.altitudeRadii * this.globe.proj.tilesPerRadian,
        speed: config.orbitalSpeed(),
      });
      this.unitPass.setOrbits(this.orbits);
      this.barPass.setOrbits(this.orbits);
      this.orbitPass = new OrbitPass(gl, this.orbits, this.settings, {
        satelliteView: config.satelliteConeRange(),
        rodReach: config.rodDropTolerance(),
        hearing: config.hydrophoneRange(),
      });
    }

    // --- Scene capture target (for night composite) ---
    const sceneTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, sceneTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const sceneFbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, sceneFbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      sceneTex,
      0,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.sceneTarget = { fbo: sceneFbo, tex: sceneTex, w: 1, h: 1 };

    // --- Alt-view passes ---
    this.affiliationPalette = new AffiliationPalette(gl, this.settings);
    const affTex = this.affiliationPalette.getTexture();
    this.borderStampPass.setAffiliationTex(affTex);
    this.territoryPass.setAffiliationTex(affTex);
    this.unitPass.setAffiliationTex(affTex);
    this.structurePass.setAffiliationTex(affTex);
    this.trailPass.setAffiliationTex(affTex);
    this.coordinateGridPass = new CoordinateGridPass(
      gl,
      mapW,
      mapH,
      this.settings,
    );
    try {
      this.gridView = window.localStorage.getItem(GRID_VIEW_KEY) === "true";
    } catch {
      this.setGridView(false);
    }

    for (const p of header.players) {
      if (p.team !== null) this.playerTeams.set(p.smallID, p.team);
    }
    // Team mode = any player has a team. Drives skin tint behavior:
    // FFA shows raw skin colors; teams multiply skin by team primary color.
    this.territoryPass.setTeamMode(this.playerTeams.size > 0);

    this.startLoop();
  }

  private renderLoop = (): void => {
    this.draw();
    this.animId = this.raf(this.renderLoop);
  };

  private startLoop(): void {
    this.animId ??= this.raf(this.renderLoop);
  }

  private stopLoop(): void {
    if (this.animId !== null) {
      this.caf(this.animId);
      this.animId = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Canvas / Camera
  // ---------------------------------------------------------------------------

  resize(cssWidth: number, cssHeight: number): void {
    const dpr = renderDpr();
    this.canvas.width = Math.round(cssWidth * dpr);
    this.canvas.height = Math.round(cssHeight * dpr);
    this.camera.resize(cssWidth, cssHeight);
  }

  setCameraState(x: number, y: number, z: number): void {
    if (this.globe) {
      this.globeState.x = x;
      this.globeState.y = y;
      this.globeState.z = z;
      return;
    }
    this.camera.setCameraState(x, y, z);
  }

  private initGlobe(proj: CubeProjection): void {
    const gl = this.gl;
    this.globe = new GlobeCamera(proj);
    this.globePass = new GlobePass(gl);
    this.globeState = { x: proj.mapW / 2, y: proj.mapH / 2, z: 1 };
    this.faceTargets = [null, null, null, null, null, null];
    this.faceRenders.length = 6;
    this.faceRenders.fill(null);

    // Every pass "draws to the screen" by binding framebuffer null. While the
    // flat pipeline runs for a face, send those binds to its target instead,
    // so no pass needs to know about the globe.
    const proto = Object.getPrototypeOf(gl) as WebGL2RenderingContext;
    const bind = proto.bindFramebuffer;
    gl.bindFramebuffer = (target: GLenum, fb: WebGLFramebuffer | null) => {
      bind.call(
        gl,
        target,
        fb === null && target !== gl.READ_FRAMEBUFFER
          ? this.screenRedirect
          : fb,
      );
    };
  }

  /** A face's screen-sized colour target, created on first use. */
  private faceTarget(face: number, w: number, h: number): RenderTarget {
    const gl = this.gl;
    let t = this.faceTargets[face];
    if (t === null || t === undefined) {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA8,
        1,
        1,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null,
      );
      const fbo = gl.createFramebuffer()!;
      // Not redirected: the override only swaps binds of null.
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        tex,
        0,
      );
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      t = { fbo, tex, w: 1, h: 1 };
      this.faceTargets[face] = t;
    }
    if (t.w !== w || t.h !== h) {
      t.w = w;
      t.h = h;
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA8,
        w,
        h,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null,
      );
    }
    return t;
  }

  // ---------------------------------------------------------------------------
  // Data upload
  // ---------------------------------------------------------------------------

  uploadTileAndTrailState(
    tileState: Uint16Array,
    trailState: Uint16Array,
  ): void {
    this.territoryPass.setLiveRef(tileState);
    this.trailPass.setLiveRef(trailState);
  }

  uploadLiveDelta(
    tileState: Uint16Array,
    changedTiles: readonly number[],
  ): void {
    this.territoryPass.applyLiveDelta(tileState, changedTiles);
  }

  /** Drain all territory drip buckets to the GPU immediately. */
  flushTileDrip(): void {
    this.territoryPass.flushAllDripBuckets();
  }

  /** Forward live trail delta (dirty rows or changed tiles) to TrailPass. */
  uploadLiveTrailDelta(
    trailState: Uint16Array,
    dirtyRowMin: number,
    dirtyRowMax: number,
    changedTiles?: readonly number[],
  ): void {
    this.trailPass.applyLiveDelta(
      trailState,
      dirtyRowMin,
      dirtyRowMax,
      changedTiles,
    );
  }

  /** Adopt this tick's spiral nukeTrail ribbons (live refs from SpiralTrails). */
  updateSpiralRibbons(ribbons: readonly SpiralRibbon[]): void {
    this.spiralRibbonPass.updateRibbons(ribbons);
  }

  /** Re-upload palette data to the GPU texture (e.g. when players appear after initial startup). */
  updatePalette(paletteData: Float32Array): void {
    const gl = this.gl;
    // Mutate the stored array in-place so all passes sharing the reference see the update.
    this.paletteData.set(paletteData);
    // Re-upload to the GPU texture
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      getPaletteSize(),
      2,
      gl.RGBA,
      gl.FLOAT,
      this.paletteData,
    );
    // SAM radius pass stores its own copy
    this.samRadiusPass.setPaletteData(this.paletteData);
    // Name pass caches per-player colors and bakes them into slot rows
    this.namePass.refreshPlayerColors(this.paletteData);
  }

  /** Re-upload the per-player effect texture (style + colors by smallID). */
  updateEffectPalette(effectData: Float32Array): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.effectTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      getPaletteSize(),
      MAX_TRAIL_COLORS * EFFECT_PALETTE_BLOCKS,
      gl.RGBA,
      gl.FLOAT,
      effectData,
    );
  }

  /** Register late-arriving players (updates palette + NamePass lookup maps). */
  addPlayers(
    players: PlayerStatic[],
    paletteData: Float32Array,
    patternMeta: Float32Array,
    patternData: Uint8Array,
  ): void {
    this.updatePalette(paletteData);
    this.uploadPatterns(patternMeta, patternData);

    this.namePass.addPlayers(players, this.paletteData);
    for (const p of players) {
      if (p.team !== null) this.playerTeams.set(p.smallID, p.team);
    }
    // Renderer was constructed with players: [] (real list arrives via this
    // method), so team mode must be re-evaluated whenever new players arrive
    // — otherwise team games never enable the skin-tint branch.
    this.territoryPass.setTeamMode(this.playerTeams.size > 0);
  }

  /**
   * Re-upload already-registered players' palette, patterns, flags and crowns
   * after the cosmetics visibility settings change.
   */
  updatePlayerCosmetics(
    players: PlayerStatic[],
    paletteData: Float32Array,
    patternMeta: Float32Array,
    patternData: Uint8Array,
  ): void {
    this.updatePalette(paletteData);
    this.uploadPatterns(patternMeta, patternData);
    this.namePass.updatePlayerCosmetics(players);
  }

  private uploadPatterns(
    patternMeta: Float32Array,
    patternData: Uint8Array,
  ): void {
    const gl = this.gl;
    const palW = getPaletteSize();

    gl.bindTexture(gl.TEXTURE_2D, this.patternMetaTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      palW,
      1,
      gl.RGBA,
      gl.FLOAT,
      patternMeta,
    );

    gl.bindTexture(gl.TEXTURE_2D, this.patternDataTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      1024,
      palW,
      gl.RED_INTEGER,
      gl.UNSIGNED_BYTE,
      patternData,
    );
  }

  /**
   * Anchor a player's skin sampling at world coords (x, y). The center of the
   * skin image lines up with this tile. Default (0,0) anchors at world origin.
   */
  setPlayerSpawn(smallID: number, x: number, y: number): void {
    const off = smallID * 2;
    this.skinAnchorCpu[off] = x;
    this.skinAnchorCpu[off + 1] = y;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.skinAnchorTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      getPaletteSize(),
      1,
      gl.RG_INTEGER,
      gl.UNSIGNED_SHORT,
      this.skinAnchorCpu,
    );
  }

  /**
   * Allocate the skin atlas to exactly `urls.length` layers. The player set is
   * locked at game start so this is called once with the complete URL list;
   * URLs not in this set will be ignored by `setPlayerSkin`.
   *
   * Layers are zero-initialized (browsers do this for security regardless of
   * the GL spec's "undefined" wording), so players whose images haven't
   * decoded yet render with alpha=0 → falls through to base player color.
   */
  initSkinAtlas(urls: readonly string[]): void {
    this.skinAtlas.dispose();
    this.skinAtlas = new SkinAtlasArray(this.gl, urls, () => {});
    this.territoryPass.setSkinAtlas(this.skinAtlas.texture);
  }

  /**
   * Map a player to a pre-registered skin layer, or clear it with null. URLs
   * not registered via `initSkinAtlas` are silently dropped. If the image is
   * still decoding the layer renders transparent (zero-init) until decode
   * completes.
   */
  setPlayerSkin(smallID: number, url: string | null): void {
    let layer = -1;
    if (url !== null) {
      layer = this.skinAtlas.getLayer(url);
      if (layer < 0) return;
    }
    this.skinLayerCpu[smallID] = layer + 1;
    this.uploadSkinLayerTex();
  }

  private uploadSkinLayerTex(): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.skinLayerTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      getPaletteSize(),
      1,
      gl.RED_INTEGER,
      gl.UNSIGNED_BYTE,
      this.skinLayerCpu,
    );
  }

  uploadRailroadState(data: Uint8Array): void {
    this.railroadPass.uploadRailroadState(data);
  }

  updateUnits(
    units: Map<number, UnitState>,
    gameTick: number,
    flightOrigins?: ReadonlyMap<number, number>,
  ): void {
    this.lastUnits = units;
    this.frameTick++;
    this.flights?.update(units, flightOrigins);
    this.orbits?.update(units, gameTick);
    this.refreshSelectedPath();
    this.unitPass.setFrameTick(this.frameTick);
    this.unitPass.updateUnits(units, gameTick);
    this.samRadiusPass.setTick(gameTick);
    this.barPass.updateBars(units, this.lastStructures, gameTick);
    this.pointLightPass.updateLights(units);
    this.heatManager.decayHeat();
  }

  updateNames(
    names: Map<string, NameEntry>,
    players: Map<number, PlayerState>,
    snap: boolean,
    statusData?: Map<number, PlayerStatusData>,
  ): void {
    this.namePass.updateNames(names, players, snap, statusData);

    // Extract local player's allies + teammates for SAM radius coloring
    if (this.localPlayerID > 0) {
      const localPS = players.get(this.localPlayerID);
      const friendly = new Set(localPS?.allies ?? []);
      const myTeam = this.playerTeams.get(this.localPlayerID);
      if (myTeam !== undefined) {
        for (const [sid, team] of this.playerTeams) {
          if (team === myTeam && sid !== this.localPlayerID) friendly.add(sid);
        }
      }
      this.samRadiusPass.setAllies(friendly);
      this.unitPass.setAllies(friendly);
      this.friendlyIDs = friendly;
    }
  }

  /** Re-resolve player name strings live (e.g. anonymous-names toggle). */
  refreshNames(displayNames: Map<string, string>): void {
    this.namePass.refreshNames(displayNames);
  }

  updateRelations(data: Uint8Array, size: number): void {
    this.borderPass.updateRelations(data, size);
    this.affiliationPalette.updateRelations(data, size);
  }

  updateStructures(units: Map<number, UnitState>): void {
    this.lastStructures = units;
    this.structurePass.updateStructures(units);
    this.structureLevelPass.updateStructures(units);
    this.samRadiusPass.updateStructures(units);
    this.pushHearing();
    this.refreshSelectedPath();
    this.unitPass.setStructures(units);
    const posts: DefensePostStamp[] = [];
    const w = this.mapW;
    for (const u of units.values()) {
      if (u.unitType === "Defense Post" && !u.underConstruction && u.isActive) {
        posts.push({
          x: u.pos % w,
          y: (u.pos - (u.pos % w)) / w,
          ownerID: u.ownerID,
          range: defensePostRange(u.level),
        });
      }
    }
    this.defenseCoveragePass.updateDefensePosts(posts);
  }

  applyDeadUnits(deadUnits: DeadUnitFx[]): void {
    if (deadUnits.length > 0) this.fxPass.applyDeadUnits(deadUnits);
  }

  applyRailroadDust(tileRefs: number[]): void {
    if (tileRefs.length > 0) this.fxPass.applyRailroadDust(tileRefs);
  }

  /**
   * Update terrain texels for regions whose terrain bytes changed (e.g. water
   * nukes converting land → water). Each rect's bytes are stored row-major,
   * concatenated in `bytes` in rect order. Forwards to both TerrainPass (RGBA
   * color) and RailroadPass (R8UI water-detection for bridges). One
   * texSubImage2D per rect — per-tile uploads cost hundreds of ms for a
   * massive bomb.
   */
  applyTerrainRects(rects: readonly TerrainRect[], bytes: Uint8Array): void {
    if (rects.length === 0) return;
    this.terrainPass.applyTerrainRects(rects, bytes);
    this.railroadPass.applyTerrainRects(rects, bytes);
  }

  /**
   * Rebuild the terrain texture from the current `settings.terrain` colors.
   * Terrain is baked into a GPU texture rather than read per-frame, so a
   * settings change needs this explicit rebuild.
   */
  rebuildTerrain(): void {
    this.terrainPass.setTerrainColors({
      backgroundColor:
        hexToRgb(this.settings.terrain.backgroundColor) ?? undefined,
      oceanColor: hexToRgb(this.settings.terrain.oceanColor) ?? undefined,
      sandColor: hexToRgb(this.settings.terrain.sandColor) ?? undefined,
      plainsColor: hexToRgb(this.settings.terrain.plainsColor) ?? undefined,
      highlandColor: hexToRgb(this.settings.terrain.highlandColor) ?? undefined,
      mountainColor: hexToRgb(this.settings.terrain.mountainColor) ?? undefined,
    });
  }

  applyConquestEvents(events: ConquestFx[]): void {
    if (events.length > 0) {
      this.fxPass.applyConquestEvents(events);
      this.worldTextPass.applyConquestEvents(events);
    }
  }

  setAttackTroopLabels(
    labels: import("./passes/WorldTextPass").AttackTroopLabel[],
  ): void {
    this.worldTextPass.setAttackTroopLabels(labels);
  }

  applyBonusEvents(events: BonusEvent[]): void {
    if (events.length === 0) return;
    // In live game, filter to local player only. In replay (localPlayerID=0), show all.
    const filtered =
      this.localPlayerID > 0
        ? events.filter((e) => e.smallID === this.localPlayerID)
        : events;
    if (filtered.length > 0) this.worldTextPass.applyBonusEvents(filtered);
  }

  triggerBlockedFlash(tileX: number, tileY: number): void {
    this.crosshairPass.triggerBlockedFlash(tileX, tileY);
  }

  updateAttackRings(rings: AttackRingInput[]): void {
    this.fxPass.updateAttackRings(rings);
  }

  /** Tint the sea tiles a held sea structure may go on (null: none). */
  setPlacementMask(mask: Uint8Array | null): void {
    this.territoryPass.setPlacementMask(mask);
  }

  updateGhostPreview(data: GhostPreviewData | null): void {
    this.structurePass.updateGhostPreview(data);
    this.railroadPass.updateGhostPreview(data);
    // On a globe a SAM's or radar's reach shows in its network's volume
    // (SAMRadiusPass), not as a circle on the ground.
    const inNetwork =
      this.globe !== null &&
      (data?.ghostType === UT_RADAR || data?.ghostType === UT_SAM_LAUNCHER);
    this.rangeCirclePass.updateGhostPreview(
      data !== null && inNetwork ? { ...data, rangeRadius: 0 } : data,
    );
    this.crosshairPass.updateGhostPreview(data);
    // The multiplier badge (x5) rides on the cost label but must show even
    // when there is no cost line — e.g. infinite gold (cost 0) or the
    // cursor-cost-label setting turned off.
    const topText =
      data?.multiplier && data.multiplier > 1
        ? translateText("build_menu.upgrade_amount", {
            amount: data.multiplier.toString(),
          })
        : undefined;
    const showCost = data !== null && data.showCost && data.cost > 0;
    this.worldTextPass.setGhostCostLabel(
      data && (showCost || topText !== undefined)
        ? {
            tileX: data.tileX,
            tileY: data.tileY,
            cost: showCost ? data.cost : 0,
            canAfford: data.canAfford,
            canPlace: data.canBuild || data.canUpgrade,
            topText,
          }
        : null,
    );
    this.samGhostVisible =
      data !== null && SAM_RADIUS_GHOST_TYPES.has(data.ghostType);
    this.samRadiusPass.setVisible(
      this.samGhostVisible ||
        this.samHighlightVisible ||
        this.samSelectedVisible ||
        this.radarAimVisible,
    );
    this.hydrophoneGhostVisible =
      data !== null && data.ghostType === UT_HYDROPHONE;
    this.pushHearing();
  }

  /** Every hydrophone's hearing to OrbitPass while it's to be shown. */
  private pushHearing(): void {
    if (this.orbitPass === null) return;
    if (!this.hydrophoneGhostVisible && !this.hydrophoneHighlightVisible) {
      this.orbitPass.setHearing([]);
      return;
    }
    const sites: { pos: number; ownerID: number }[] = [];
    for (const u of this.lastStructures.values()) {
      if (u.unitType === UT_HYDROPHONE && u.isActive) {
        sites.push({ pos: u.pos, ownerID: u.ownerID });
      }
    }
    this.orbitPass.setHearing(sites);
  }

  updateNukeTrajectory(data: NukeTrajectoryData | null): void {
    this.nukeTrajectoryPass.update(data);
  }

  updateOrbitPreview(data: OrbitPreviewData | null): void {
    // The ground it would cover (OrbitPass), and its flight path drawn as a
    // nuke's trajectory: its climb, where SAMs can shoot it down, then orbit.
    this.orbitPass?.setPreview(data);
    this.orbitPathPass?.update(
      data === null || this.orbits === null
        ? null
        : data.strike !== undefined
          ? this.orbits.strikeTrajectory(data.ring, data.strike, NUM_SEGMENTS)
          : data.reach !== undefined
            ? null // a rod ghost no satellite can fire at the cursor
            : this.orbits.previewTrajectory(
                data.ring,
                data.unitType,
                data.sams,
                NUM_SEGMENTS,
              ),
    );
  }

  updateNukeTelegraphs(data: NukeTelegraphData[]): void {
    this.nukeTelegraphPass.update(data);
  }

  updateSpawnOverlay(inSpawnPhase: boolean, centers: SpawnCenter[]): void {
    this.inSpawnPhase = inSpawnPhase;
    this.spawnOverlayPass.update(centers);
  }

  updateSmallPlayerGlow(set: Uint8Array | null): void {
    this.smallPlayerGlowPass.update(set);
  }

  updateFogOfWar(
    mask: Uint8Array | null,
    cellsW: number,
    cellsH: number,
    cell: number,
  ): void {
    this.fogPass.update(mask, cellsW, cellsH, cell);
  }

  // ---------------------------------------------------------------------------
  // Queries
  // ---------------------------------------------------------------------------

  setHighlightOwner(ownerID: number): void {
    this.borderPass.setHighlightOwner(ownerID);
    this.borderStampPass.setHighlightOwner(ownerID);
    this.territoryPass.setHighlightOwner(ownerID);
    this.namePass.setHighlightOwner(ownerID);
    this.structurePass.setHighlightOwner(ownerID);
    this.railroadPass.setHighlightOwner(ownerID);
  }
  setMouseWorldPos(x: number, y: number): void {
    this.namePass.setMouseWorldPos(x, y);
  }
  setHighlightStructureTypes(unitTypes: string[] | null): void {
    this.structurePass.setHighlightTypes(unitTypes);
    this.structureLevelPass.setHighlightTypes(unitTypes);
    this.samHighlightVisible =
      unitTypes !== null &&
      unitTypes.some((t) => SAM_RADIUS_HIGHLIGHT_TYPES.has(t));
    this.samRadiusPass.setVisible(
      this.samGhostVisible ||
        this.samHighlightVisible ||
        this.samSelectedVisible ||
        this.radarAimVisible,
    );
    this.hydrophoneHighlightVisible =
      unitTypes !== null && unitTypes.includes(UT_HYDROPHONE);
    this.pushHearing();
  }

  setLocalPlayerID(id: number): void {
    if (id === this.localPlayerID) return;
    this.localPlayerID = id;
    this.samRadiusPass.setLocalPlayer(id);
    this.structurePass.setLocalPlayer(id);
    this.affiliationPalette.setLocalPlayer(id);
    this.unitPass.setLocalPlayer(id);
    this.orbitPass?.setLocalPlayer(id);
    this.railroadPass.setLocalPlayer(id);
  }

  setLocalRailColor(r: number, g: number, b: number): void {
    this.railroadPass.setLocalRailColor(r, g, b);
  }

  setSAMAllianceClusters(clusters: Map<number, number>): void {
    this.samRadiusPass.setAllianceClusters(clusters);
  }

  setAltView(active: boolean): void {
    this.altView = active;
    this.territoryPass.setAltView(active);
    this.borderStampPass.setAltView(active);
    this.unitPass.setAltView(active);
    this.structurePass.setAltView(active);
    this.trailPass.setAltView(active);
  }

  setGridView(active: boolean): void {
    this.gridView = active;
    try {
      window.localStorage.setItem(GRID_VIEW_KEY, active ? "true" : "false");
    } catch {
      // Ignore if we are unable to use localstorage.
    }
  }

  getSettings(): RenderSettings {
    return this.settings;
  }

  // ---------------------------------------------------------------------------
  // Selection box (warship selection)
  // ---------------------------------------------------------------------------

  /** A radar of mine is being re-aimed (keeps SAM ranges shown); null ends it. */
  setRadarAimPreview(preview: { unitId: number; aim: number } | null): void {
    this.radarAimVisible = preview !== null;
    this.setSamSelectedVisible(this.samSelectedVisible);
  }

  /** Every SAM network's reach, to draw unioned on a globe. */
  setSamNetworks(shapes: readonly SamCoverShape[]): void {
    this.samRadiusPass.setNetworks(shapes);
  }

  setSelectedUnits(unitIds: readonly number[]): void {
    // Copy in (callers may mutate their array).
    this.selectedUnitIds.length = 0;
    for (let i = 0; i < unitIds.length; i++) {
      this.selectedUnitIds.push(unitIds[i]);
    }
    if (this.selectedUnitIds.length === 0) {
      this.selectionBoxPass.hide();
    }
    this.refreshSelectedPath();
    // Position + color are rebuilt each frame in updateSelectionBox() from
    // lastUnits — dead units get dropped automatically.
  }

  /**
   * A selected satellite shows its flight path as it did while being
   * placed (OrbitTracker.previewTrajectory: its climb from its complex,
   * where a radar cueing hostile SAMs first sees it, then its orbit) with
   * the radar cover, until it's let go. Rebuilt only when it, its orbit or
   * that cover change.
   */
  private refreshSelectedPath(): void {
    const pass = this.selectedPathPass;
    const orbits = this.orbits;
    if (pass === null || orbits === null) return;
    let craft = null;
    for (const id of this.selectedUnitIds) {
      const o = orbits.orbits.get(id);
      if (o !== undefined && o.ring !== null && !o.descending) {
        craft = o;
        break;
      }
    }
    if (craft === null || craft.ring === null) {
      if (this.selectedPathKey !== null) {
        this.selectedPathKey = null;
        pass.update(null);
        this.setSamSelectedVisible(false);
      }
      return;
    }
    // Radar cover hostile SAMs fire into while it climbs: radars of a
    // player with a SAM that isn't its owner's or friendly to them (it's the
    // local player's: only theirs are picked), or of that player's friends,
    // which the renderer knows only for the local player: their own radars.
    const shooters = new Set<number>();
    for (const u of this.lastStructures.values()) {
      if (u.unitType !== UT_SAM_LAUNCHER || !u.isActive) continue;
      if (u.ownerID === craft.ownerID || this.friendlyIDs.has(u.ownerID)) {
        continue;
      }
      shooters.add(u.ownerID);
    }
    const sams: SAMInfo[] = [];
    const w = this.mapW;
    for (const u of this.lastStructures.values()) {
      if (u.unitType !== UT_RADAR || !u.isActive || u.radarAim === null) {
        continue;
      }
      if (!shooters.has(u.ownerID)) continue;
      sams.push({
        x: u.pos % w,
        y: Math.floor(u.pos / w),
        r: radarRange(u.level),
        aim: { x: u.radarAim % w, y: Math.floor(u.radarAim / w) },
      });
    }
    const key = `${craft.id}:${craft.ring[0]}:${craft.ring.length}:${sams
      .map((m) => `${m.x},${m.y},${m.r},${m.aim?.x},${m.aim?.y}`)
      .join(";")}`;
    if (key === this.selectedPathKey) return;
    this.selectedPathKey = key;
    pass.update(
      orbits.previewTrajectory(craft.ring, craft.type, sams, NUM_SEGMENTS),
    );
    this.setSamSelectedVisible(true);
  }

  private setSamSelectedVisible(visible: boolean): void {
    this.samSelectedVisible = visible;
    this.samRadiusPass.setVisible(
      this.samGhostVisible ||
        this.samHighlightVisible ||
        this.samSelectedVisible ||
        this.radarAimVisible,
    );
  }

  private updateSelectionBox(): void {
    if (this.selectedUnitIds.length === 0) return;

    // Build the entries for this frame and prune dead unit IDs in place.
    const entries = this.selectionBoxEntries;
    entries.length = 0;
    let writeIdx = 0;
    for (let i = 0; i < this.selectedUnitIds.length; i++) {
      const id = this.selectedUnitIds[i];
      const unit = this.lastUnits.get(id);
      if (!unit || !unit.isActive) continue; // dead — drop
      this.selectedUnitIds[writeIdx++] = id;
      // Up in orbit: OrbitPass marks it with its band; a box on the ground
      // under it would sit far from where it's drawn.
      if (this.orbits?.has(id)) continue;

      const centerX = unit.pos % this.mapW;
      const centerY = Math.floor(unit.pos / this.mapW);
      // Lighten the owner's territory color by ~20% (mix toward white).
      const off = unit.ownerID * 4;
      const r = Math.min(
        1,
        this.paletteData[off] + (1 - this.paletteData[off]) * 0.3,
      );
      const g = Math.min(
        1,
        this.paletteData[off + 1] + (1 - this.paletteData[off + 1]) * 0.3,
      );
      const b = Math.min(
        1,
        this.paletteData[off + 2] + (1 - this.paletteData[off + 2]) * 0.3,
      );
      entries.push({ centerX, centerY, r, g, b });
    }
    this.selectedUnitIds.length = writeIdx;

    this.selectionBoxPass.setSelections(entries);
  }

  // ---------------------------------------------------------------------------
  // Move indicator (warship move-target chevrons)
  // ---------------------------------------------------------------------------

  showMoveIndicator(tileX: number, tileY: number, ownerID: number): void {
    const off = ownerID * 4;
    const r = Math.min(
      1,
      this.paletteData[off] + (1 - this.paletteData[off]) * 0.3,
    );
    const g = Math.min(
      1,
      this.paletteData[off + 1] + (1 - this.paletteData[off + 1]) * 0.3,
    );
    const b = Math.min(
      1,
      this.paletteData[off + 2] + (1 - this.paletteData[off + 2]) * 0.3,
    );
    this.moveIndicatorPass.show(tileX, tileY, r, g, b);
  }

  // ---------------------------------------------------------------------------
  // Render — normalized draw order
  // ---------------------------------------------------------------------------

  draw(): void {
    this.uploadTextures();
    this.computeTextures();
    this.renderFrame();
  }

  private uploadTextures(): void {
    if (this.altView) this.affiliationPalette.flush();
    if (this.inSpawnPhase) {
      this.territoryPass.flushAllDripBuckets();
    } else {
      this.territoryPass.drainDripBucket();
    }
    // Full uploads need a full border recompute; scatter uploads already
    // pushed per-tile border patches via the wired `borderPatchConsumer`.
    if (this.territoryPass.flushTileTexture() === "full") {
      this.borderPass.markGlobalDirty();
      this.defenseCoveragePass.markDirty();
    }
    // Heat decay only runs while fallout is in play — (re)activate whenever a
    // fallout bit flipped in the tile state that just reached the GPU.
    if (this.territoryPass.consumeFalloutTouched()) {
      this.heatManager.activate();
    }
    this.trailPass.flushTexture();
    this.heatManager.updateHeat();
  }

  private computeTextures(): void {
    if (this.settings.passEnabled.borderCompute) this.borderPass.draw();
    // Re-stamp defense coverage if posts/territory changed (dirty-gated).
    // Leaves the default framebuffer bound; renderFrame resets the viewport.
    this.defenseCoveragePass.draw();
  }

  private renderFrame(): void {
    if (this.globe) {
      this.renderGlobeFrame(this.globe);
      return;
    }
    this.renderFlatFrame();
  }

  /**
   * For each visible cube face, frame its visible part with the flat camera
   * and render the flat pipeline offscreen with it, then wrap the faces onto
   * the globe.
   */
  private renderGlobeFrame(globe: GlobeCamera): void {
    const gl = this.gl;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const { x, y, z } = this.globeState;
    globe.set(x, y, z, cw, ch);
    const bounds = globe.visibleFaceBounds();
    for (let f = 0; f < bounds.length; f++) {
      const b = bounds[f];
      const prev = this.faceRenders[f];
      if (b === null) {
        this.faceRenders[f] = null;
        continue;
      }
      const bw = b.maxX - b.minX;
      const bh = b.maxY - b.minY;
      // Never finer than the globe shows at its centre; coarser only when the
      // visible part would not otherwise fit in a screen-sized target.
      const zoom = Math.min(z, cw / bw, ch / bh);
      this.camera.setCameraState(
        (b.minX + b.maxX) / 2,
        (b.minY + b.maxY) / 2,
        zoom,
      );
      const target = this.faceTarget(f, cw, ch);
      this.screenRedirect = target.fbo;
      try {
        // Only the surface goes onto the faces; billboards are drawn once
        // over the globe below, standing upright on it.
        this.renderFlatFrame(OverlayPhase.Surface);
      } finally {
        this.screenRedirect = null;
      }
      const cam = prev?.cam ?? new Float32Array(9);
      cam.set(this.camera.getMatrix());
      this.faceRenders[f] = { tex: target.tex, cam, zoom };
    }
    toScreen(gl, cw, ch, () => {
      const ocean = hexToRgb(this.settings.terrain.oceanColor) ?? [
        70, 110, 160,
      ];
      this.globePass!.draw(globe, this.faceRenders, [
        ocean[0] / 255,
        ocean[1] / 255,
        ocean[2] / 255,
      ]);
    });

    // Labels, icons, units and bars: placed through the globe camera by
    // mapPlace (shaders/shared/globe-place.glsl). The flat camera gets the
    // globe's centre and zoom so zoom-dependent sizing matches.
    this.camera.setCameraState(x, y, z);
    setGlobeUniforms(gl, globe);
    try {
      this.renderOverlays(
        this.camera.getMatrix(),
        this.camera.zoom,
        OverlayPhase.Billboard,
      );
    } finally {
      setGlobeUniforms(gl, null);
    }
  }

  private renderFlatFrame(phase = OverlayPhase.All): void {
    const cam = this.camera.getMatrix();
    const zoom = this.camera.zoom;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const compositingActive = this.isLightCompositingActive();

    if (compositingActive) {
      this.resizeSceneTargetIfNeeded(cw, ch);
      const sceneTex = toTarget(this.gl, this.sceneTarget, () =>
        this.drawBaseLayer(cam),
      );
      const lightTex = this.lightmapPass.draw(cam, cw, ch, this.frameTick);
      toScreen(this.gl, cw, ch, () =>
        this.nightCompositePass.draw(sceneTex, lightTex),
      );
    } else {
      toScreen(this.gl, cw, ch, () => this.drawBaseLayer(cam));
    }

    this.renderOverlays(cam, zoom, phase);
  }

  /** Pass toggles for the face renders: everything but the billboards. */
  private surfaceOnly(
    pe: RenderSettings["passEnabled"],
  ): RenderSettings["passEnabled"] {
    const out = Object.assign(this.peScratch, pe);
    out.structure = false;
    out.unit = false;
    out.bar = false;
    out.name = false;
    return out;
  }

  /** Pass toggles for the globe's billboards: labels, icons, units, bars. */
  private billboardOnly(
    pe: RenderSettings["passEnabled"],
  ): RenderSettings["passEnabled"] {
    const out = Object.assign(this.peScratch, pe);
    out.borderStamp = false;
    out.railroad = false;
    out.falloutBloom = false;
    out.trail = false;
    out.fx = false;
    return out;
  }

  private wholeMapBounds(): {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  } {
    const b = this.mapBoundsScratch;
    b.maxX = this.globe?.proj.mapW ?? 0;
    b.maxY = this.globe?.proj.mapH ?? 0;
    return b;
  }

  private isLightCompositingActive(): boolean {
    return this.settings.lighting.enabled;
  }

  private resizeSceneTargetIfNeeded(cw: number, ch: number): void {
    if (this.sceneTarget.w === cw && this.sceneTarget.h === ch) return;
    this.sceneTarget.w = cw;
    this.sceneTarget.h = ch;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTarget.tex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      cw,
      ch,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null,
    );
  }

  private drawBaseLayer(cam: Float32Array): void {
    const gl = this.gl;
    const pe = this.settings.passEnabled;
    const [bgR, bgG, bgB] = hexToRgb(this.settings.terrain.backgroundColor) ?? [
      60, 60, 60,
    ];
    gl.clearColor(bgR / 255, bgG / 255, bgB / 255, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.BLEND);
    if (pe.terrain) {
      this.terrainPass.draw(cam);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    // Map layers sit between terrain and territory. Alt view hides the land
    // ones so the terrain underneath shows.
    for (const layerPass of this.mapLayerPasses.values()) {
      if (this.altView && layerPass.placement === 0) continue;
      layerPass.draw(cam);
    }
    if (pe.territory) this.territoryPass.draw(cam);
  }

  private renderOverlays(
    cam: Float32Array,
    zoom: number,
    phase: OverlayPhase,
  ): void {
    const gl = this.gl;
    const settingsPe = this.settings.passEnabled;
    // On a globe the face renders get the surface passes and the screen gets
    // the billboards; on a flat map one call draws both.
    const surface = phase !== OverlayPhase.Billboard;
    const billboard = phase !== OverlayPhase.Surface;
    const pe = billboard
      ? surface
        ? settingsPe
        : this.billboardOnly(settingsPe)
      : this.surfaceOnly(settingsPe);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    if (surface) this.spawnOverlayPass.draw(cam);
    if (pe.borderStamp) this.borderStampPass.draw(cam);
    if (pe.railroad) this.railroadPass.draw(cam, zoom);
    if (pe.unit) this.unitPass.drawGround(cam);
    if (pe.falloutBloom) this.bloomPass.draw(cam, this.frameTick);
    // Fog of war: over the land and borders, under everything on them.
    if (surface && !this.altView) this.fogPass.draw(cam);
    // Drawn over the globe, so face edges never clip them.
    if (billboard) this.samRadiusPass.draw(cam);
    if (billboard) this.rangeCirclePass.draw(cam);
    if (billboard) this.nukeTrajectoryPass.draw(cam);
    if (billboard) this.orbitPathPass?.draw(cam);
    if (billboard) this.selectedPathPass?.draw(cam);
    if (billboard) this.crosshairPass.draw(cam);
    if (pe.structure) this.structurePass.draw(cam, zoom);
    if (pe.structure) this.structureLevelPass.draw(cam, zoom);
    // Small-player glow draws after structures so buildings can't hide it.
    if (surface) this.smallPlayerGlowPass.draw(cam);
    if (pe.bar) this.barPass.draw(cam, this.unitPass.tickAlpha());
    if (surface) this.updateSelectionBox();
    if (surface) this.selectionBoxPass.draw(cam, this.frameTick);
    if (surface) this.moveIndicatorPass.draw(cam, zoom);
    if (billboard) this.nukeTelegraphPass.draw(cam);
    // Boat trails go onto the globe's faces with the rest of the surface.
    // Over a globe, nukes leave contrails in the air (ContrailPass) instead
    // of trails along their tiles, which bend where cube faces fold.
    if (pe.trail && surface) this.trailPass.draw(cam);
    // Spiral vortexes sit above the plain trails, below the missiles that
    // trail them. Skipped in alt view — the strategic overlay stays effects-free.
    if (surface && !this.altView && !this.globe) {
      this.spiralRibbonPass.draw(cam);
    }
    if (billboard && this.contrailPass) {
      this.contrailPass.draw(this.unitPass.tickAlpha());
    }
    if (billboard && this.orbitPass) {
      this.orbitPass.draw(this.unitPass.tickAlpha(), this.selectedUnitIds);
    }
    if (pe.unit) this.unitPass.drawMissiles(cam);

    if (pe.fx && surface) {
      this.fxPass.tick();
      // A globe's transport target rings and upright sprites go over the
      // sphere (below), not onto the faces, where a face edge would cut them
      // and each face would turn them its own way.
      this.fxPass.draw(cam, zoom, this.globe !== null);
    }
    if (billboard && this.globe && settingsPe.fx) {
      this.fxPass.drawOverGlobe(cam, zoom);
    }

    // Grid shows on either trigger; names hide only under alt-view (space
    // hold), not under the persistent M-key gridView toggle.
    if (surface && (this.gridView || this.altView))
      this.coordinateGridPass.draw(cam, zoom);
    if (pe.name && !this.altView)
      this.namePass.draw(cam, this.nightCompositePass.getAmbient());

    // World text (attack-troop labels, popups, ghost cost) draws on top of
    // player names so attack callouts aren't hidden behind a centered name.
    if (billboard) {
      // The flat camera's bounds mean nothing on a globe: keep every text and
      // let mapPlace drop the far side.
      const textBounds = this.globe
        ? this.wholeMapBounds()
        : this.camera.getWorldBounds(100, this.textBoundsScratch);
      this.worldTextPass.tick(zoom, textBounds);
      this.worldTextPass.draw(cam, zoom);
    }

    gl.disable(gl.BLEND);
  }

  // ---------------------------------------------------------------------------
  // Map-layer management
  // ---------------------------------------------------------------------------

  /**
   * Create map-layer passes from the loaded layer data.  Called once at game
   * start (and again after context restore).  Layers are drawn in array order
   * between the terrain and territory passes.
   */
  setMapLayers(layers: MapLayer[], images: Map<string, ImageBitmap>): void {
    // Dispose any previous layer passes.
    for (const p of this.mapLayerPasses.values()) p.dispose();
    this.mapLayerPasses.clear();
    this.storedLayers = layers;
    this.storedLayerImages = images;

    if (!this.terrainBytesTex) return;
    const gl = this.gl;

    for (const layer of layers) {
      const image = images.get(layer.id);
      if (!image) {
        console.warn(`[Renderer] Layer image "${layer.id}" not found`);
        continue;
      }
      const placement: 0 | 1 = layer.placement === "water" ? 1 : 0;
      const pass = new MapLayerPass(
        gl,
        this.terrainBytesTex,
        image,
        this.mapW,
        this.mapH,
        placement,
        layer.nukeable ?? false,
      );
      this.mapLayerPasses.set(layer.id, pass);
    }
  }

  /** Toggle visibility of a single layer (driven by graphics settings). */
  setLayerVisible(layerId: string, visible: boolean): void {
    this.mapLayerPasses.get(layerId)?.setVisible(visible);
  }

  /** Set the alpha multiplier for a single layer (0–1). */
  setLayerAlpha(layerId: string, alpha: number): void {
    this.mapLayerPasses.get(layerId)?.setAlpha(alpha);
  }

  /**
   * Mark tiles as destroyed for a nukeable layer.  Called when a nuke
   * detonates; batches all tile updates into a single GPU upload.
   */
  markLayerTilesDestroyed(layerId: string, tileIndices: number[]): void {
    this.mapLayerPasses.get(layerId)?.markTilesDestroyed(tileIndices);
  }

  /**
   * Bulk-destroy tiles for a nukeable layer (used when replaying or restoring
   * state).
   */
  setLayerDestroyedMask(layerId: string, mask: Uint8Array): void {
    this.mapLayerPasses.get(layerId)?.updateDestroyedMask(mask);
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  /**
   * @param releaseContext Also drop the WebGL context itself. Must be false
   *   when disposing *because* the context was lost — see the call in
   *   MapRenderer.handleContextLost.
   */
  dispose({ releaseContext = true }: { releaseContext?: boolean } = {}): void {
    this.stopLoop();
    if (this.globe) {
      // Drop the instance override so the prototype's bindFramebuffer is back.
      delete (this.gl as Partial<WebGL2RenderingContext>).bindFramebuffer;
      this.globePass?.dispose();
      for (const t of this.faceTargets) {
        if (!t) continue;
        this.gl.deleteFramebuffer(t.fbo);
        this.gl.deleteTexture(t.tex);
      }
      this.faceTargets = [];
      this.globe = null;
    }
    for (const p of this.mapLayerPasses.values()) p.dispose();
    this.mapLayerPasses.clear();
    if (this.terrainBytesTex) {
      this.gl.deleteTexture(this.terrainBytesTex);
      this.terrainBytesTex = null;
    }
    this.terrainPass.dispose();
    this.territoryPass.dispose();
    this.trailPass.dispose();
    this.spiralRibbonPass.dispose();
    this.borderStampPass.dispose();
    this.borderPass.dispose();
    this.defenseCoveragePass.dispose();
    this.bloomPass.dispose();
    this.pointLightPass.dispose();
    this.falloutLightPass.dispose();
    this.lightmapPass.dispose();
    this.nightCompositePass.dispose();
    this.heatManager.dispose();
    this.affiliationPalette.dispose();
    this.coordinateGridPass.dispose();
    this.spawnOverlayPass.dispose();
    this.smallPlayerGlowPass.dispose();
    this.fogPass.dispose();
    this.railroadPass.dispose();
    this.rangeCirclePass.dispose();
    this.samRadiusPass.dispose();
    this.crosshairPass.dispose();
    this.structurePass.dispose();
    this.structureLevelPass.dispose();
    this.unitPass.dispose();
    this.namePass.dispose();
    this.fxPass.dispose();
    this.worldTextPass.dispose();
    this.selectionBoxPass.dispose();
    this.moveIndicatorPass.dispose();
    this.nukeTrajectoryPass.dispose();
    this.orbitPathPass?.dispose();
    this.selectedPathPass?.dispose();
    this.contrailPass?.dispose();
    this.orbitPass?.dispose();
    this.nukeTelegraphPass.dispose();
    this.barPass.dispose();
    disposeGPUResources(this.gl, this.res);
    this.gl.deleteTexture(this.paletteTex);
    this.gl.deleteTexture(this.effectTex);
    this.gl.deleteTexture(this.patternMetaTex);
    this.gl.deleteTexture(this.patternDataTex);
    this.gl.deleteTexture(this.skinLayerTex);
    this.gl.deleteTexture(this.skinAnchorTex);
    this.skinAtlas.dispose();
    this.gl.deleteFramebuffer(this.sceneTarget.fbo);
    this.gl.deleteTexture(this.sceneTarget.tex);
    this.lastUnits = new Map();
    this.lastStructures = new Map();
    // Deleting GL resources isn't enough — the context itself counts against
    // the browser's WebGL context limit until it's GC'd, which is unreliable
    // on mobile. Explicitly drop it so repeated game starts don't overflow.
    if (releaseContext) {
      this.gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  }
}

/** Which overlay passes a renderOverlays call draws. */
const enum OverlayPhase {
  All,
  /** Painted onto the map: borders, rails, trails, effects, range rings. */
  Surface,
  /** Standing on the map: names, icons, structures, units, bars, text. */
  Billboard,
}
