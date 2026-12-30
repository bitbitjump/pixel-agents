import { chooseLook } from '../../../../core/src/paletteUtils.js';
import {
  AGENT_MEET_DROP_RADIUS_TILES,
  AGENT_MEET_LINGER_SEC,
  CHARACTER_AWAY_FROM_DESK_TILES,
  CHARACTER_HELD_FRAME_SEC,
  CHARACTER_HELD_GRIP_PX,
  CHARACTER_HIT_HALF_WIDTH,
  CHARACTER_HIT_HEIGHT,
  CHARACTER_SITTING_OFFSET_PX,
  COFFEE_MAX_SEC,
  COFFEE_MIN_SEC,
  COFFEE_REACH_TILES,
  COPILOT_BLINK_SEC,
  COPILOT_LIGHT_COLORS,
  DISMISS_BUBBLE_FAST_FADE_SEC,
  FURNITURE_ANIM_INTERVAL_SEC,
  GREETER_ID,
  GREETER_TILE_MARGIN,
  INACTIVE_SEAT_TIMER_MIN_SEC,
  INACTIVE_SEAT_TIMER_RANGE_SEC,
  MAX_PET_ID_LENGTH,
  MEMORY_SHELF_MIN_SEC,
  PET_HIT_HALF_WIDTH,
  PET_HIT_HEIGHT,
  PHONE_RING_FRAME_SEC,
  SAYING_SEC,
  TALK_MAX_SEC,
  TALK_TOOLS,
  WAITING_BUBBLE_DURATION_SEC,
} from '../../constants.js';
import { contextUsedShare } from '../contextGauge.js';
import { getAnimationFrames, getCatalogEntry, getOnStateType } from '../layout/furnitureCatalog.js';
import {
  createDefaultLayout,
  getBlockedTiles,
  layoutToFurnitureInstances,
  layoutToSeats,
  layoutToTileMap,
} from '../layout/layoutSerializer.js';
import { findPath, getWalkableTiles, isWalkable } from '../layout/tileMap.js';
import { isNotAComputer, pairWorkstations, seatsAtDesks } from '../layout/workstations.js';
import {
  calendarSprite,
  closedNotebookSprite,
  copilotSprite,
  guestbookSprite,
  notedNotebookSprite,
  outboxSprite,
  PHONE_OFF_HOOK_SPRITE,
  type TrayView,
  whiteboardSprite,
} from '../sprites/errandSprites.js';
import { bookAt, memoryShelfSprite } from '../sprites/memoryShelf.js';
import { getPetCount, getPetName } from '../sprites/petSpriteData.js';
import { getLoadedCharacterCount } from '../sprites/spriteData.js';
import type { WindowLook } from '../sprites/windowBirds.js';
import { windowLook, windowSprite } from '../sprites/windowBirds.js';
import type {
  Character,
  Errand,
  ErrandKind,
  FurnitureInstance,
  OfficeLayout,
  Pet,
  PlacedFurniture,
  PlacedPet,
  Seat,
  SpriteData,
  TileType as TileTypeVal,
} from '../types.js';
import { CharacterState, Direction, PetState, TILE_SIZE } from '../types.js';
import { tickBlink } from './blink.js';
import {
  createCharacter,
  isSitting,
  onErrand,
  restInChair,
  updateCharacter,
  updateHelper,
} from './characters.js';
import { advanceMatrixEffect, startMatrixEffect } from './matrixEffectState.js';
import { createPet, updatePet } from './petEntity.js';
import { anchorTile, closestFreeSeat } from './seatPlacement.js';

/** Whether a character sits in a chair: helpers stand by their lead, and a
 *  departing character is leaving. */
function takesSeat(ch: Character): boolean {
  return !ch.isSubagent && ch.matrixEffect !== 'despawn';
}

type Tile = { col: number; row: number };

function sameSet<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  return a.size === b.size && [...a].every((x) => b.has(x));
}

/** Score by steps from `from` (Manhattan distance). */
function manhattanFrom(from: Tile): (tile: Tile) => number {
  return (tile) => Math.abs(tile.col - from.col) + Math.abs(tile.row - from.row);
}

/** Score by rings around `home`: the 8 tiles around it before any 2 away, so
 *  helpers surround their lead instead of lining up beside it (a diagonal
 *  neighbour and a tile 2 straight away are equally far in steps). */
function ringsAround(home: Tile): (tile: Tile) => number {
  return (tile) => {
    const dc = Math.abs(tile.col - home.col);
    const dr = Math.abs(tile.row - home.row);
    return Math.max(dc, dr) * 1000 + dc + dr;
  };
}

export class OfficeState {
  layout: OfficeLayout;
  tileMap: TileTypeVal[][];
  seats: Map<string, Seat>;
  /** Seat uid → the uid of the PC that seat works at (workstations.ts). */
  seatWorkstations: Map<string, string> = new Map();
  /** Seats facing a desk (workstations.ts seatsAtDesks): never a sofa for idle agents. */
  deskSeats: Set<string> = new Set();
  /** The PCs lit in the current furniture instances. */
  private litPcs: ReadonlySet<string> = new Set();
  /** Memory files the office's agents have: one book each on the memory bookshelves. */
  private memoryCount = 0;
  /** The bookshelves lit in the current furniture instances (an agent at its memory). */
  private litShelves: ReadonlySet<string> = new Set();
  /** The phone's look in the current furniture instances (phoneLook). */
  private shownPhone = 'still';
  private shownWindow = '';
  /** Copilot has a reply the user hasn't read: its pigeon waits at the window. */
  private copilotMail = false;
  blockedTiles: Set<string>;
  furniture: FurnitureInstance[];
  walkableTiles: Array<{ col: number; row: number }>;
  characters: Map<number, Character> = new Map();
  pets: Pet[] = [];
  /** Accumulated time for furniture animation frame cycling */
  furnitureAnimTimer = 0;
  private _selectedAgentId: number | null = null;
  /** The agent the user is holding (dragging with the mouse), or null. Its
   *  FSM is paused: it dangles at the pointer, legs kicking. */
  heldAgentId: number | null = null;
  private readonly selectionListeners = new Set<(id: number | null) => void>();
  get selectedAgentId(): number | null {
    return this._selectedAgentId;
  }
  set selectedAgentId(id: number | null) {
    if (this._selectedAgentId === id) return;
    this._selectedAgentId = id;
    for (const listener of this.selectionListeners) listener(id);
  }
  /** Observe selectedAgentId changes. React (the card bars) subscribes so
   *  imperative canvas selection can drive card highlights — everything else
   *  about selection stays out of React state. Returns the unsubscribe. */
  subscribeSelection(listener: (id: number | null) => void): () => void {
    this.selectionListeners.add(listener);
    return () => this.selectionListeners.delete(listener);
  }
  cameraFollowId: number | null = null;
  hoveredAgentId: number | null = null;
  hoveredTile: { col: number; row: number } | null = null;
  /** Maps "parentId:toolId" → sub-agent character ID (negative) */
  subagentIdMap: Map<string, number> = new Map();
  /** Reverse lookup: sub-agent character ID → parent info */
  subagentMeta: Map<number, { parentAgentId: number; parentToolId: string }> = new Map();
  private nextSubagentId = -1;
  /** Where each sub-agent stood when a resync detached it ("parentId:toolId" →
   *  spot). A sub the resync replay re-creates returns there without a spawn
   *  effect; one it doesn't was stale and stays gone. */
  private resyncSubagentSpots = new Map<
    string,
    { x: number; y: number; tileCol: number; tileRow: number; dir: Character['dir'] }
  >();

  /**
   * directoryName → list of Area labels that Directory belongs to.
   * Populated by useExtensionMessages on `areaMappingsLoaded`. Consulted by
   * `findFreeSeat()` to bias new agents toward seats inside their Directory's Area.
   */
  areaMappings: Record<string, string[]> = {};

  /**
   * The first-run consent greeter, deliberately NOT in `characters`.
   *
   * `characters` means "agents": everything that iterates it — seat
   * assignment, palette diversity, the wander FSM, hit-testing, the seat
   * payload the webview persists — is asking an agent question the greeter has
   * no answer to. Holding it here instead of tagging it with a flag makes
   * every one of those loops correct by default, rather than correct as long
   * as each remembers an `isGreeter` guard. It is drawn because
   * `getCharacters()` appends it, and that is the only place it joins the
   * others.
   */
  greeter: Character | null = null;

  /** World-space point the camera drifts to while the greeter is up
   *  (the bubble overlay recomputes it every frame: the combined center of the
   *  character and its speech bubble). An explicit cameraFollowId outranks it. */
  greeterCameraTarget: { x: number; y: number } | null = null;
  /** Latched by a manual pan during the ask: the user took the camera, so the
   *  overlay's per-frame updates stop re-centering. Reset on spawn/despawn. */
  private greeterCameraCancelled = false;

  setAreaMappings(mappings: Record<string, string[]>): void {
    this.areaMappings = mappings;
  }

  constructor(layout?: OfficeLayout) {
    this.layout = layout || createDefaultLayout();
    this.tileMap = layoutToTileMap(this.layout);
    this.seats = layoutToSeats(this.layout.furniture);
    this.seatWorkstations = pairWorkstations(this.seats, this.layout.furniture, getCatalogEntry);
    this.deskSeats = seatsAtDesks(this.seats, this.layout.furniture, getCatalogEntry);
    this.blockedTiles = getBlockedTiles(this.layout.furniture);
    this.furniture = this.withMemoryShelves(layoutToFurnitureInstances(this.layout.furniture));
    this.walkableTiles = getWalkableTiles(this.tileMap, this.blockedTiles);
    // Pets are built last because they need walkableTiles populated for spawn.
    this.rebuildPetsFromLayout(this.layout);
  }

  /** Rebuild all derived state from a new layout. Reassigns existing characters.
   *  @param shift Optional pixel shift to apply when grid expands left/up */
  rebuildFromLayout(layout: OfficeLayout, shift?: { col: number; row: number }): void {
    this.layout = layout;
    this.tileMap = layoutToTileMap(layout);
    this.seats = layoutToSeats(layout.furniture);
    this.seatWorkstations = pairWorkstations(this.seats, layout.furniture, getCatalogEntry);
    this.deskSeats = seatsAtDesks(this.seats, layout.furniture, getCatalogEntry);
    this.blockedTiles = getBlockedTiles(layout.furniture);
    this.rebuildFurnitureInstances();
    this.walkableTiles = getWalkableTiles(this.tileMap, this.blockedTiles);

    // Shift character positions when grid expands left/up
    if (shift && (shift.col !== 0 || shift.row !== 0)) {
      for (const ch of this.characters.values()) {
        ch.tileCol += shift.col;
        ch.tileRow += shift.row;
        ch.x += shift.col * TILE_SIZE;
        ch.y += shift.row * TILE_SIZE;
        // Clear path since tile coords changed
        ch.path = [];
        ch.moveProgress = 0;
      }
    }

    // Shift pet positions when grid expands left/up
    if (shift && (shift.col !== 0 || shift.row !== 0)) {
      for (const pet of this.pets) {
        pet.tileCol += shift.col;
        pet.tileRow += shift.row;
        pet.x += shift.col * TILE_SIZE;
        pet.y += shift.row * TILE_SIZE;
        pet.path = [];
        pet.moveProgress = 0;
      }
    }

    // Reassign characters to new seats, preserving existing assignments when possible
    for (const seat of this.seats.values()) {
      seat.assigned = false;
    }

    // First pass: try to keep characters at their existing seats
    for (const ch of this.characters.values()) {
      if (ch.seatId && this.seats.has(ch.seatId)) {
        const seat = this.seats.get(ch.seatId)!;
        if (!seat.assigned) {
          seat.assigned = true;
          // Snap character to seat position
          ch.tileCol = seat.seatCol;
          ch.tileRow = seat.seatRow;
          const cx = seat.seatCol * TILE_SIZE + TILE_SIZE / 2;
          const cy = seat.seatRow * TILE_SIZE + TILE_SIZE / 2;
          ch.x = cx;
          ch.y = cy;
          ch.dir = seat.facingDir;
          continue;
        }
      }
      ch.seatId = null; // will be reassigned below
    }

    // Second pass: assign remaining characters to free seats
    for (const ch of this.characters.values()) {
      if (ch.seatId || !takesSeat(ch)) continue;
      const seatId = this.findFreeSeat(ch.directoryName);
      if (seatId) {
        this.seats.get(seatId)!.assigned = true;
        ch.seatId = seatId;
        const seat = this.seats.get(seatId)!;
        ch.tileCol = seat.seatCol;
        ch.tileRow = seat.seatRow;
        ch.x = seat.seatCol * TILE_SIZE + TILE_SIZE / 2;
        ch.y = seat.seatRow * TILE_SIZE + TILE_SIZE / 2;
        ch.dir = seat.facingDir;
      }
    }

    // Relocate any characters that ended up outside bounds or on non-walkable tiles
    for (const ch of this.characters.values()) {
      if (ch.seatId) continue; // seated characters are fine
      if (
        ch.tileCol < 0 ||
        ch.tileCol >= layout.cols ||
        ch.tileRow < 0 ||
        ch.tileRow >= layout.rows
      ) {
        this.relocateCharacterToWalkable(ch);
      }
    }

    // Relocate any pets that ended up outside bounds or on non-walkable tiles
    for (const pet of this.pets) {
      if (
        pet.tileCol < 0 ||
        pet.tileCol >= layout.cols ||
        pet.tileRow < 0 ||
        pet.tileRow >= layout.rows ||
        !isWalkable(pet.tileCol, pet.tileRow, this.tileMap, this.blockedTiles)
      ) {
        if (this.walkableTiles.length > 0) {
          const spawn = this.walkableTiles[Math.floor(Math.random() * this.walkableTiles.length)];
          pet.tileCol = spawn.col;
          pet.tileRow = spawn.row;
          pet.x = spawn.col * TILE_SIZE + TILE_SIZE / 2;
          pet.y = spawn.row * TILE_SIZE + TILE_SIZE / 2;
          pet.path = [];
          pet.moveProgress = 0;
          pet.state = PetState.IDLE;
          pet.frame = 0;
          pet.frameTimer = 0;
          pet.followTargetId = null;
        }
      }
    }

    // Reconcile pets against the layout roster (handles editor add/remove)
    this.rebuildPetsFromLayout(layout);
  }

  /** Move a character to a random walkable tile */
  private relocateCharacterToWalkable(ch: Character): void {
    if (this.walkableTiles.length === 0) return;
    const spawn = this.walkableTiles[Math.floor(Math.random() * this.walkableTiles.length)];
    ch.tileCol = spawn.col;
    ch.tileRow = spawn.row;
    ch.x = spawn.col * TILE_SIZE + TILE_SIZE / 2;
    ch.y = spawn.row * TILE_SIZE + TILE_SIZE / 2;
    ch.path = [];
    ch.moveProgress = 0;
  }

  getLayout(): OfficeLayout {
    return this.layout;
  }

  /** Get the blocked-tile key for a character's own seat, or null */
  private ownSeatKey(ch: Character): string | null {
    if (!ch.seatId) return null;
    const seat = this.seats.get(ch.seatId);
    if (!seat) return null;
    return `${seat.seatCol},${seat.seatRow}`;
  }

  /** Temporarily unblock a character's own seat, run fn, then re-block */
  private withOwnSeatUnblocked<T>(ch: Character, fn: () => T): T {
    // Its own seat, and the chair its errand sits it in (a sofa, a meeting chair)
    const keys = [this.ownSeatKey(ch)];
    if (ch.errand?.sit) keys.push(`${ch.errand.col},${ch.errand.row}`);
    const opened = keys.filter((k): k is string => k !== null && this.blockedTiles.delete(k));
    const result = fn();
    for (const k of opened) this.blockedTiles.add(k);
    return result;
  }

  /** Find the area label assigned to a seat's tile, or null. Public for e2e
   *  observability (getAgentSeats hook reads a seated agent's area). */
  seatZone(uid: string): string | null {
    const seat = this.seats.get(uid);
    if (!seat) return null;
    const tiles = this.layout.areaTiles;
    if (!tiles || tiles.length === 0) return null;
    const idx = seat.seatRow * this.layout.cols + seat.seatCol;
    if (idx < 0 || idx >= tiles.length) return null;
    return tiles[idx] ?? null;
  }

  /**
   * Random-pick a seat from a candidate list, biased toward seats that have a
   * PC of their own (see workstations.ts). Returns null when the list is empty.
   */
  private pickFromSeats(seatUids: string[]): string | null {
    if (seatUids.length === 0) return null;
    const pcSeats: string[] = [];
    const otherSeats: string[] = [];
    for (const uid of seatUids) {
      const seat = this.seats.get(uid);
      if (!seat) continue;
      if (this.seatWorkstations.has(uid)) {
        pcSeats.push(uid);
      } else {
        otherSeats.push(uid);
      }
    }
    if (pcSeats.length > 0) return pcSeats[Math.floor(Math.random() * pcSeats.length)];
    if (otherSeats.length > 0) return otherSeats[Math.floor(Math.random() * otherSeats.length)];
    return null;
  }

  /**
   * 3-stage seat picker for top-level agents.
   *
   *   Stage 1: If `directoryName` is given and `areaMappings[directoryName]` lists
   *            Area labels, prefer free seats whose tile is labeled with one
   *            of those areas.
   *   Stage 2: Prefer free seats whose tile has NO area label (unzoned).
   *   Stage 3: Any free seat.
   *
   * Each stage routes through `pickFromSeats` for the PC-bias rule. Returns
   * null only when every seat is already occupied. Passing `undefined`
   * preserves pre-Areas single-stage behavior (skips Stage 1; Stage 2 picks
   * unzoned seats from a layout without `areaTiles`, which is every seat).
   */
  private findFreeSeat(directoryName?: string): string | null {
    const freeSeats: string[] = [];
    for (const [uid, seat] of this.seats) {
      if (!seat.assigned) freeSeats.push(uid);
    }
    if (freeSeats.length === 0) return null;

    const areaLabels = directoryName ? this.areaMappings[directoryName] : undefined;

    // Stage 1 — in-area seats for the Directory's mapped Area labels.
    if (areaLabels && areaLabels.length > 0) {
      const wanted = new Set(areaLabels);
      const inArea = freeSeats.filter((uid) => {
        const label = this.seatZone(uid);
        return label !== null && wanted.has(label);
      });
      const pick = this.pickFromSeats(inArea);
      if (pick) return pick;
    }

    // Stage 2 — unzoned seats (no area label, or layout has no areas at all).
    const unzoned = freeSeats.filter((uid) => this.seatZone(uid) === null);
    const pick2 = this.pickFromSeats(unzoned);
    if (pick2) return pick2;

    // Stage 3 — any free seat.
    return this.pickFromSeats(freeSeats);
  }

  /** The way a lead's sub-agents face: its seat's way (how it sits to work),
   *  or, seatless, its own. Not its walking direction while it wanders, or
   *  its helpers would spin with every step. */
  private helperFacing(lead: Character | undefined): Direction | null {
    if (!lead) return null;
    const seat = lead.seatId ? this.seats.get(lead.seatId) : undefined;
    return seat ? seat.facingDir : lead.dir;
  }

  /** Tiles taken, as `col,row` keys: every character's tile, except
   *  character `except`'s; with `destinations`, the tile each is walking to
   *  too; and `plus`, when given. */
  private takenTiles(opts: { except?: number; destinations?: boolean; plus?: Tile }): Set<string> {
    const taken = new Set<string>();
    if (opts.plus) taken.add(`${opts.plus.col},${opts.plus.row}`);
    for (const ch of this.characters.values()) {
      if (ch.id === opts.except) continue;
      taken.add(`${ch.tileCol},${ch.tileRow}`);
      if (!opts.destinations) continue;
      const end = ch.path[ch.path.length - 1];
      if (end) taken.add(`${end.col},${end.row}`);
    }
    return taken;
  }

  /** The walkable tile not in `taken` with the lowest `score`, or null. The
   *  first one found wins a tie. */
  private closestTile(taken: Set<string>, score: (tile: Tile) => number): Tile | null {
    let best: Tile | null = null;
    let bestScore = Infinity;
    for (const tile of this.walkableTiles) {
      if (taken.has(`${tile.col},${tile.row}`)) continue;
      const d = score(tile);
      if (d < bestScore) {
        best = tile;
        bestScore = d;
      }
    }
    return best;
  }

  /** Closest walkable tile to (col,row) not occupied by another character, or null. */
  private closestFreeWalkableTile(col: number, row: number): Tile | null {
    return this.closestTile(this.takenTiles({}), manhattanFrom({ col, row }));
  }

  /** The free walkable tile closest to `home` (the lead's seat) for helper
   *  `ch`: not `home` itself, and not one another character stands on or is
   *  walking to. */
  private helperSpot(ch: Character, home: Tile): Tile | null {
    return this.closestTile(
      this.takenTiles({ except: ch.id, destinations: true, plus: home }),
      ringsAround(home),
    );
  }

  addAgent(
    id: number,
    preferredPalette?: number,
    preferredRepeat?: number,
    preferredSeatId?: string,
    skipSpawnEffect?: boolean,
    directoryName?: string,
    nearAgentId?: number,
  ): void {
    if (this.characters.has(id)) return;

    let palette: number;
    let repeat: number;
    if (preferredPalette !== undefined) {
      palette = preferredPalette;
      repeat = preferredRepeat ?? 0;
    } else {
      // The server gave no look (core chooseLook: a random character, a repeat
      // only once the whole cast is in).
      const worn = [...this.characters.values()].filter((ch) => !ch.isSubagent);
      ({ palette, repeat } = chooseLook({ paletteCount: getLoadedCharacterCount(), worn }));
    }

    // Try preferred seat first, then (for teammates) the seat closest to the
    // anchor agent, then any free seat. anchorTile resolves to the anchor's SEAT
    // (stable from creation) rather than its live tile, so a teammate placed while
    // the lead is still walking to its seat still clusters around the final seat.
    const anchor = nearAgentId !== undefined ? this.characters.get(nearAgentId) : undefined;
    const anchorAt = anchorTile(anchor, this.seats);
    let seatId: string | null = null;
    if (preferredSeatId && this.seats.has(preferredSeatId)) {
      const seat = this.seats.get(preferredSeatId)!;
      if (!seat.assigned) {
        seatId = preferredSeatId;
      }
    }
    if (!seatId && anchorAt) {
      seatId = closestFreeSeat(this.seats, anchorAt.col, anchorAt.row);
    }
    if (!seatId) {
      seatId = this.findFreeSeat(directoryName);
    }

    let ch: Character;
    if (seatId) {
      const seat = this.seats.get(seatId)!;
      seat.assigned = true;
      ch = createCharacter(id, palette, seatId, seat, repeat);
    } else {
      // No seats — teammates spawn beside their anchor, others at a random walkable tile
      let spawn = anchorAt ? this.closestFreeWalkableTile(anchorAt.col, anchorAt.row) : null;
      if (!spawn) {
        spawn =
          this.walkableTiles.length > 0
            ? this.walkableTiles[Math.floor(Math.random() * this.walkableTiles.length)]
            : { col: 1, row: 1 };
      }
      ch = createCharacter(id, palette, null, null, repeat);
      ch.x = spawn.col * TILE_SIZE + TILE_SIZE / 2;
      ch.y = spawn.row * TILE_SIZE + TILE_SIZE / 2;
      ch.tileCol = spawn.col;
      ch.tileRow = spawn.row;
    }

    if (directoryName) {
      ch.directoryName = directoryName;
    }
    if (!skipSpawnEffect) {
      startMatrixEffect(ch, 'spawn');
    }
    this.characters.set(id, ch);
  }

  // ── Greeter ───────────────────────────────────────────────────
  // The Intro is diegetic: a character (Suit, by id: see greeterPalette) stands near the office's
  // bottom-left corner and "speaks" the tour through a DOM bubble
  // (IntroBubble). It is not an agent — see the `greeter` field.

  /** Spawn the greeter near the office's bottom-left corner: target tile
   *  GREETER_TILE_MARGIN in from the left and bottom edges, falling
   *  back to the closest walkable tile when the target is a seat, furniture,
   *  a wall, or VOID (seat tiles are in blockedTiles, so closestFreeWalkableTile
   *  covers every one of those). Idempotent; a remount mid-despawn (StrictMode)
   *  revives it. */
  spawnGreeter(): void {
    this.greeterCameraCancelled = false;
    if (this.greeter) {
      if (this.greeter.matrixEffect === 'despawn') startMatrixEffect(this.greeter, 'spawn');
      return;
    }
    const spawn = this.closestFreeWalkableTile(
      GREETER_TILE_MARGIN,
      this.layout.rows - 1 - GREETER_TILE_MARGIN,
    );
    if (!spawn) return; // no walkable tile — IntroBubble falls back to a fixed panel
    const ch = createCharacter(GREETER_ID, 0, null, null, 0);
    ch.isGreeter = true;
    ch.state = CharacterState.IDLE;
    ch.isActive = false;
    ch.dir = Direction.DOWN;
    ch.x = spawn.col * TILE_SIZE + TILE_SIZE / 2;
    ch.y = spawn.row * TILE_SIZE + TILE_SIZE / 2;
    ch.tileCol = spawn.col;
    ch.tileRow = spawn.row;
    startMatrixEffect(ch, 'spawn');
    this.greeter = ch;
  }

  /** Dress the greeter as a cast character (IntroBubble picks which). */
  setGreeterPalette(palette: number): void {
    if (this.greeter) this.greeter.palette = palette;
  }

  /** Start the greeter's despawn effect and release the greeter camera. The
   *  character is dropped once the effect finishes (see update()).
   *  Idempotent — every close path (answer, Escape, hooksStatus) funnels here. */
  despawnGreeter(): void {
    this.greeterCameraTarget = null;
    this.greeterCameraCancelled = false;
    if (!this.greeter || this.greeter.matrixEffect === 'despawn') return;
    startMatrixEffect(this.greeter, 'despawn');
  }

  /** Per-frame update from the bubble overlay; ignored once the user panned. */
  setGreeterCameraTarget(p: { x: number; y: number }): void {
    if (!this.greeterCameraCancelled) this.greeterCameraTarget = p;
  }

  /** Manual pan during the ask: stop re-centering until the next spawn. */
  cancelGreeterCamera(): void {
    this.greeterCameraTarget = null;
    this.greeterCameraCancelled = true;
  }

  /** Every manual pan (mouse, wheel, touch) takes the camera back from both
   *  automatic drivers: character follow and the greeter's ask. */
  breakCameraFollow(): void {
    this.cameraFollowId = null;
    this.cancelGreeterCamera();
  }

  /** Select an agent's character and have the camera follow it — what a card
   *  tap does to the office. No-op for an agent with no character. */
  selectAndFollow(id: number): void {
    if (!this.characters.has(id)) return;
    this.selectedAgentId = id;
    this.cameraFollowId = id;
  }

  /** The agent that owns `id`'s terminal: a sub-agent's parent, else itself. */
  terminalOwnerOf(id: number): number {
    return this.subagentMeta.get(id)?.parentAgentId ?? id;
  }

  removeAgent(id: number): void {
    if (this.heldAgentId === id) this.heldAgentId = null;
    const ch = this.characters.get(id);
    if (!ch) return;
    if (ch.matrixEffect === 'despawn') return; // already despawning
    // Give the seat up at once: a departing character holds none, so nothing
    // (a layout rebuild included) can mark it taken again during the effect.
    if (ch.seatId) {
      const seat = this.seats.get(ch.seatId);
      if (seat) seat.assigned = false;
      ch.seatId = null;
    }
    this.forgetSelection(id);
    // Start despawn animation instead of immediate delete
    startMatrixEffect(ch, 'despawn');
    ch.bubbleType = null;
  }

  /** Stop selecting and following a character that is leaving. */
  private forgetSelection(id: number): void {
    if (this.selectedAgentId === id) this.selectedAgentId = null;
    if (this.cameraFollowId === id) this.cameraFollowId = null;
  }

  /** Find seat uid at a given tile position, or null */
  getSeatAtTile(col: number, row: number): string | null {
    for (const [uid, seat] of this.seats) {
      if (seat.seatCol === col && seat.seatRow === row) return uid;
    }
    return null;
  }

  /** Give an agent the server's look and seat (a reconnect's snapshot). The
   *  seat is taken only when it exists and no one else sits there. */
  syncAgent(agentId: number, palette?: number, repeat?: number, seatId?: string): void {
    const ch = this.characters.get(agentId);
    if (!ch) return;
    if (palette !== undefined) {
      ch.palette = palette;
      ch.repeat = repeat ?? 0;
    }
    if (seatId !== undefined && seatId !== ch.seatId) {
      const seat = this.seats.get(seatId);
      if (seat && !seat.assigned) this.reassignSeat(agentId, seatId);
    }
  }

  /** Give an agent a new look (its character moved in the list); its sub-agents wear it too. */
  setAgentLook(agentId: number, palette: number, repeat: number): void {
    for (const ch of this.characters.values()) {
      if (ch.id === agentId || (ch.isSubagent && ch.parentAgentId === agentId)) {
        ch.palette = palette;
        ch.repeat = repeat;
      }
    }
  }

  /** Reassign an agent from their current seat to a new seat */
  reassignSeat(agentId: number, seatId: string): void {
    const ch = this.characters.get(agentId);
    if (!ch) return;
    // Unassign old seat
    if (ch.seatId) {
      const old = this.seats.get(ch.seatId);
      if (old) old.assigned = false;
    }
    // Assign new seat
    const seat = this.seats.get(seatId);
    if (!seat || seat.assigned) return;
    seat.assigned = true;
    ch.seatId = seatId;
    // Pathfind to new seat (unblock own seat tile for this query)
    const path = this.withOwnSeatUnblocked(ch, () =>
      findPath(ch.tileCol, ch.tileRow, seat.seatCol, seat.seatRow, this.tileMap, this.blockedTiles),
    );
    if (path.length > 0) {
      ch.path = path;
      ch.moveProgress = 0;
      ch.state = CharacterState.WALK;
      ch.frame = 0;
      ch.frameTimer = 0;
    } else {
      // Already at seat or no path — sit down
      ch.state = CharacterState.TYPE;
      ch.dir = seat.facingDir;
      ch.frame = 0;
      ch.frameTimer = 0;
      if (!ch.isActive) {
        ch.seatTimer = INACTIVE_SEAT_TIMER_MIN_SEC + Math.random() * INACTIVE_SEAT_TIMER_RANGE_SEC;
      }
    }
  }

  /**
   * Move a just-linked teammate to the free seat closest to its lead, so teams
   * cluster. Only moves when that seat is strictly closer than the teammate's
   * current one — a teammate created as a plain external agent (seated by an
   * arbitrary findFreeSeat) and tagged as a teammate only after tag discovery
   * would otherwise keep its arbitrary seat, unlike an inline teammate seated
   * next to the lead at creation.
   */
  private reseatNextToLead(teammateId: number, leadId: number): void {
    const teammate = this.characters.get(teammateId);
    const lead = this.characters.get(leadId);
    if (!teammate || !lead) return;
    const anchorAt = anchorTile(lead, this.seats);
    if (!anchorAt) return;
    const target = closestFreeSeat(this.seats, anchorAt.col, anchorAt.row);
    if (!target || target === teammate.seatId) return;
    const targetSeat = this.seats.get(target)!;
    const targetDist =
      Math.abs(targetSeat.seatCol - anchorAt.col) + Math.abs(targetSeat.seatRow - anchorAt.row);
    const currentSeat = teammate.seatId ? this.seats.get(teammate.seatId) : undefined;
    const currentDist = currentSeat
      ? Math.abs(currentSeat.seatCol - anchorAt.col) + Math.abs(currentSeat.seatRow - anchorAt.row)
      : Infinity;
    if (targetDist < currentDist) {
      this.reassignSeat(teammateId, target);
    }
  }

  /** Send an agent back to their currently assigned seat */
  sendToSeat(agentId: number): void {
    const ch = this.characters.get(agentId);
    if (!ch || !ch.seatId) return;
    const seat = this.seats.get(ch.seatId);
    if (!seat) return;
    const path = this.withOwnSeatUnblocked(ch, () =>
      findPath(ch.tileCol, ch.tileRow, seat.seatCol, seat.seatRow, this.tileMap, this.blockedTiles),
    );
    if (path.length > 0) {
      ch.path = path;
      ch.moveProgress = 0;
      ch.state = CharacterState.WALK;
      ch.frame = 0;
      ch.frameTimer = 0;
    } else {
      // Already at seat — sit down
      ch.state = CharacterState.TYPE;
      ch.dir = seat.facingDir;
      ch.frame = 0;
      ch.frameTimer = 0;
      if (!ch.isActive) {
        ch.seatTimer = INACTIVE_SEAT_TIMER_MIN_SEC + Math.random() * INACTIVE_SEAT_TIMER_RANGE_SEC;
      }
    }
  }

  /**
   * A free seat away from any desk (a sofa, a lone chair: not facing a desk,
   * so no computer) for an idle agent to rest on, and the path there. Skips every
   * agent's work seat and seats another agent is resting on or heading to.
   */
  loungeSpot(ch: Character): { seat: Seat; path: Array<{ col: number; row: number }> } | null {
    const taken = new Set<string>();
    for (const c of this.characters.values()) {
      if (c.seatId) taken.add(c.seatId);
      if (c.loungeSeatId) taken.add(c.loungeSeatId);
    }
    const free = [...this.seats.values()].filter(
      (s) =>
        !s.assigned &&
        !taken.has(s.uid) &&
        !this.seatWorkstations.has(s.uid) &&
        !this.deskSeats.has(s.uid),
    );
    for (let i = free.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [free[i], free[j]] = [free[j], free[i]];
    }
    for (const seat of free) {
      const key = `${seat.seatCol},${seat.seatRow}`;
      const wasBlocked = this.blockedTiles.delete(key);
      const path = findPath(
        ch.tileCol,
        ch.tileRow,
        seat.seatCol,
        seat.seatRow,
        this.tileMap,
        this.blockedTiles,
      );
      if (wasBlocked) this.blockedTiles.add(key);
      if (path.length > 0) return { seat, path };
    }
    return null;
  }

  /** Pick an agent up: it leaves its tile and follows the pointer. */
  pickUp(agentId: number, worldX: number, worldY: number): boolean {
    const ch = this.characters.get(agentId);
    if (!ch || ch.isSubagent || ch.matrixEffect) return false;
    this.heldAgentId = agentId;
    this.breakCameraFollow();
    ch.loungeSeatId = null;
    // Picked up: whatever errand it was on is off (a coffee ends; the phone calls it back)
    ch.compactingSec = 0;
    ch.errand = null;
    ch.path = [];
    ch.moveProgress = 0;
    ch.state = CharacterState.WALK;
    ch.dir = Direction.DOWN;
    ch.frame = 0;
    ch.frameTimer = 0;
    this.moveHeld(worldX, worldY);
    return true;
  }

  /** Move the held agent with the pointer, facing the way it is swung. */
  moveHeld(worldX: number, worldY: number): void {
    const ch = this.heldAgentId !== null ? this.characters.get(this.heldAgentId) : undefined;
    if (!ch) return;
    const x = worldX;
    const y = worldY + CHARACTER_HELD_GRIP_PX;
    if (x < ch.x - 1) ch.dir = Direction.LEFT;
    else if (x > ch.x + 1) ch.dir = Direction.RIGHT;
    ch.x = x;
    ch.y = y;
  }

  /**
   * Put the held agent down on the walkable tile nearest the drop point. A
   * working agent walks back to its seat. Returns whether a working agent was
   * put down away from its computer (CHARACTER_AWAY_FROM_DESK_TILES or more
   * from its seat), so the caller can offer to interrupt it.
   */
  drop(): {
    agentId: number;
    awayFromDesk: boolean;
    nextToId: number | null;
    meeting: boolean;
  } | null {
    const id = this.heldAgentId;
    this.heldAgentId = null;
    const ch = id !== null ? this.characters.get(id) : undefined;
    if (id === null || !ch) return null;
    // Where it was let go: the pointer (its head) and its feet below it
    const col = Math.floor(ch.x / TILE_SIZE);
    const droppedAt = [
      { col, row: Math.floor((ch.y - CHARACTER_HELD_GRIP_PX) / TILE_SIZE) },
      { col, row: Math.floor(ch.y / TILE_SIZE) },
    ];
    const letGo = { x: ch.x, y: ch.y };
    const best = this.nearestWalkable(ch.x, ch.y);
    if (best) {
      ch.tileCol = best.col;
      ch.tileRow = best.row;
    }
    ch.x = ch.tileCol * TILE_SIZE + TILE_SIZE / 2;
    ch.y = ch.tileRow * TILE_SIZE + TILE_SIZE / 2;
    ch.state = CharacterState.IDLE;
    ch.dir = Direction.DOWN;
    ch.frame = 0;
    ch.frameTimer = 0;
    ch.wanderTimer = 1;
    const seat = ch.seatId ? this.seats.get(ch.seatId) : undefined;
    const awayFromDesk =
      ch.isActive &&
      seat !== undefined &&
      Math.max(Math.abs(seat.seatCol - ch.tileCol), Math.abs(seat.seatRow - ch.tileRow)) >=
        CHARACTER_AWAY_FROM_DESK_TILES;
    // Put down at the meeting table: it takes a place there and stays for the meeting
    const table = this.meetingTable();
    if (table && droppedAt.some((t) => nearTiles(t, table.tiles))) {
      const spot =
        this.nearestErrand(
          ch,
          table.spots.filter((t) => t.sit),
        ) ?? this.nearestErrand(ch, table.spots);
      if (spot) {
        this.sendOnErrand(ch, spot, 0);
        return { agentId: id, awayFromDesk: false, nextToId: null, meeting: true };
      }
    }
    // Put down right beside another agent: the two meet (the caller asks what
    // to pass on). It turns to face the other and lingers a while.
    // Beside it where it now stands, or where it was let go (the other may sit
    // in its chair behind a desk, with no free tile right next to it)
    const nextToId = this.meetingWith(id, { col: ch.tileCol, row: ch.tileRow }, letGo);
    const other = nextToId !== null ? this.characters.get(nextToId) : undefined;
    if (other) {
      const dc = other.tileCol - ch.tileCol;
      const dr = other.tileRow - ch.tileRow;
      if (Math.abs(dc) >= Math.abs(dr)) ch.dir = dc > 0 ? Direction.RIGHT : Direction.LEFT;
      else ch.dir = dr > 0 ? Direction.DOWN : Direction.UP;
      ch.wanderTimer = AGENT_MEET_LINGER_SEC;
    }
    if (ch.isActive) this.sendToSeat(id);
    return {
      agentId: id,
      awayFromDesk: awayFromDesk && nextToId === null,
      nextToId,
      meeting: false,
    };
  }

  /** The walkable tile whose centre is nearest a point (where a held agent lands). */
  private nearestWalkable(x: number, y: number): { col: number; row: number } | null {
    let best: { col: number; row: number } | null = null;
    let bestDist = Infinity;
    for (const t of this.walkableTiles) {
      const dx = t.col * TILE_SIZE + TILE_SIZE / 2 - x;
      const dy = t.row * TILE_SIZE + TILE_SIZE / 2 - y;
      const d = dx * dx + dy * dy;
      if (d < bestDist) {
        bestDist = d;
        best = t;
      }
    }
    return best;
  }

  /** Whom an agent put down on `tile` (let go at `letGo`) meets: another agent
   *  beside that tile, or near where it was let go (one sitting behind a desk
   *  has no free tile right next to it). The nearest wins. */
  private meetingWith(
    id: number,
    tile: { col: number; row: number },
    letGo: { x: number; y: number },
  ): number | null {
    let nextToId: number | null = null;
    let nearest = Infinity;
    const reach = AGENT_MEET_DROP_RADIUS_TILES * TILE_SIZE;
    for (const other of this.characters.values()) {
      if (other.id === id || other.isSubagent || other.matrixEffect) continue;
      const dc = other.tileCol - tile.col;
      const dr = other.tileRow - tile.row;
      const fromLetGo = Math.max(Math.abs(other.x - letGo.x), Math.abs(other.y - letGo.y));
      const adjacent = Math.max(Math.abs(dc), Math.abs(dr)) <= 1;
      if (!adjacent && fromLetGo > reach) continue;
      const d = adjacent ? Math.min(fromLetGo, TILE_SIZE) : fromLetGo;
      if (d >= nearest) continue;
      nearest = d;
      nextToId = other.id;
    }
    return nextToId;
  }

  /** While an agent is carried: whom it would meet if let go now (outlined, so
   *  a wrong pick shows before the drop). None over the meeting table. */
  heldMeetTarget(): number | null {
    const id = this.heldAgentId;
    const ch = id !== null ? this.characters.get(id) : undefined;
    if (id === null || !ch) return null;
    const col = Math.floor(ch.x / TILE_SIZE);
    const table = this.meetingTable();
    const overTable =
      table &&
      [
        { col, row: Math.floor((ch.y - CHARACTER_HELD_GRIP_PX) / TILE_SIZE) },
        { col, row: Math.floor(ch.y / TILE_SIZE) },
      ].some((t) => nearTiles(t, table.tiles));
    if (overTable) return null;
    const tile = this.nearestWalkable(ch.x, ch.y) ?? { col: ch.tileCol, row: ch.tileRow };
    return this.meetingWith(id, tile, { x: ch.x, y: ch.y });
  }

  /** The meeting table: a table with no computer on it and at least
   *  MEETING_MIN_CHAIRS chairs around it (the one with the most). Its places
   *  are those chairs, then the free tiles beside it. Cached per layout. */
  private meetingCache: { layout: OfficeLayout; table: MeetingTable | null } | null = null;
  meetingTable(): MeetingTable | null {
    if (this.meetingCache?.layout === this.layout) return this.meetingCache.table;
    const tilesOf = (item: PlacedFurniture, w: number, h: number) => {
      const t: string[] = [];
      for (let dr = 0; dr < h; dr++)
        for (let dc = 0; dc < w; dc++) t.push(`${item.col + dc},${item.row + dr}`);
      return t;
    };
    const pcTiles = new Set<string>();
    for (const item of this.layout.furniture) {
      const entry = getCatalogEntry(item.type);
      if (entry?.category !== 'electronics' || isNotAComputer(item.type)) continue;
      for (const t of tilesOf(item, entry.footprintW, entry.footprintH)) pcTiles.add(t);
    }
    let best: MeetingTable | null = null;
    for (const item of this.layout.furniture) {
      const entry = getCatalogEntry(item.type);
      if (!entry?.isDesk) continue;
      const tiles = new Set(tilesOf(item, entry.footprintW, entry.footprintH));
      if ([...tiles].some((t) => pcTiles.has(t))) continue;
      const chairs = [...this.seats.values()].filter(
        (s) =>
          !tiles.has(`${s.seatCol},${s.seatRow}`) &&
          nearTiles({ col: s.seatCol, row: s.seatRow }, tiles),
      );
      // Counted as pieces of furniture, not seats: a sofa seats two but is one
      // piece, and the living room's sofas must not outnumber the meeting room's chairs
      const pieces = new Set(chairs.map((s) => s.uid.split(':')[0])).size;
      if (pieces < MEETING_MIN_CHAIRS || (best && pieces <= best.chairs)) continue;
      const spots: Errand[] = chairs.map((s) => ({
        kind: 'meeting',
        col: s.seatCol,
        row: s.seatRow,
        dir: s.facingDir,
        uid: item.uid,
        sit: true,
      }));
      for (const key of tiles) {
        const [c, r] = key.split(',').map(Number);
        const beside: Array<[number, number, Direction]> = [
          [0, -1, Direction.DOWN],
          [0, 1, Direction.UP],
          [-1, 0, Direction.RIGHT],
          [1, 0, Direction.LEFT],
        ];
        for (const [dc, dr, dir] of beside) {
          const col = c + dc;
          const row = r + dr;
          if (tiles.has(`${col},${row}`) || !isWalkable(col, row, this.tileMap, this.blockedTiles))
            continue;
          if (spots.some((s) => s.col === col && s.row === row)) continue;
          spots.push({ kind: 'meeting', col, row, dir, uid: item.uid, sit: false });
        }
      }
      best = { uid: item.uid, tiles, spots, chairs: pieces };
    }
    this.meetingCache = { layout: this.layout, table: best };
    return best;
  }

  /** The agents at the meeting table, if a world point is on it. */
  meetingAt(worldX: number, worldY: number): number[] | null {
    const table = this.meetingTable();
    if (!table || this.furnitureAt(worldX, worldY, () => true, table.uid) === null) return null;
    return [...this.characters.values()]
      .filter((c) => c.errand?.kind === 'meeting')
      .map((c) => c.id);
  }

  /** A notebook under a world point: whose replies it shows. On the meeting
   *  table it is the meeting's (the agents there now; none = the last meeting),
   *  elsewhere the agent in the nearest occupied seat within reach. */
  notebookAt(worldX: number, worldY: number): { ids: number[]; meeting: boolean } | null {
    const uid = this.furnitureAt(worldX, worldY, (t) => t.startsWith(NOTEBOOK_TYPE));
    if (uid === null) return null;
    const item = this.layout.furniture.find((f) => f.uid === uid);
    return item ? this.notebookOwners(item) : null;
  }

  /** Whose notebook it is: on the meeting table the meeting's (the agents
   *  there now), elsewhere the agent in the nearest occupied seat within reach. */
  private notebookOwners(item: PlacedFurniture): { ids: number[]; meeting: boolean } {
    const table = this.meetingTable();
    if (table?.tiles.has(`${item.col},${item.row}`)) {
      const ids = [...this.characters.values()]
        .filter((c) => c.errand?.kind === 'meeting')
        .map((c) => c.id);
      return { ids, meeting: true };
    }
    let best: { id: number; dist: number } | null = null;
    for (const ch of this.characters.values()) {
      if (ch.isSubagent || !ch.seatId) continue;
      const seat = this.seats.get(ch.seatId);
      if (!seat) continue;
      const dist = Math.max(Math.abs(seat.seatCol - item.col), Math.abs(seat.seatRow - item.row));
      if (dist <= NOTEBOOK_REACH_TILES && (!best || dist < best.dist)) best = { id: ch.id, dist };
    }
    return { ids: best ? [best.id] : [], meeting: false };
  }

  /** Notebooks in use lie open: a meeting at their table (someone sat down
   *  for it), or their agent working at its seat. The rest are shut. */
  private openNotebooks(): Set<string> {
    const open = new Set<string>();
    for (const item of this.layout.furniture) {
      if (!item.type.startsWith(NOTEBOOK_TYPE)) continue;
      const { ids, meeting } = this.notebookOwners(item);
      if (meeting && this.conclusionsUnread > 0) {
        open.add(item.uid);
        continue;
      }
      const inUse = ids.some((id) => {
        const ch = this.characters.get(id);
        if (!ch) return false;
        return meeting ? onErrand(ch) : ch.isActive && isSitting(ch) && !ch.errand;
      });
      if (inUse) open.add(item.uid);
    }
    return open;
  }

  private shownNotebooks: ReadonlySet<string> = new Set();

  /** Conclusions the user hasn't read: the meeting table's notebook lies open with a note. */
  private conclusionsUnread = 0;
  setConclusions(unread: number): void {
    if (unread === this.conclusionsUnread) return;
    this.conclusionsUnread = unread;
    this.rebuildFurnitureInstances();
  }

  /** Shut the notebooks nobody is using. */
  private withNotebooks(
    instances: FurnitureInstance[],
    open: ReadonlySet<string>,
  ): FurnitureInstance[] {
    // Shut, or (the meeting table's, with a conclusion unread) open with a note on it
    const looks = new Map<SpriteData, Array<{ at: string; look: (s: SpriteData) => SpriteData }>>();
    const table = this.conclusionsUnread > 0 ? this.meetingTable() : null;
    for (const item of this.layout.furniture) {
      if (!item.type.startsWith(NOTEBOOK_TYPE)) continue;
      const noted = !!table?.tiles.has(`${item.col},${item.row}`);
      if (open.has(item.uid) && !noted) continue;
      const sprite = getCatalogEntry(item.type)?.sprite;
      if (!sprite) continue;
      const look = noted ? notedNotebookSprite : closedNotebookSprite;
      looks.set(sprite, [...(looks.get(sprite) ?? []), { at: `${item.col},${item.row}`, look }]);
    }
    if (looks.size === 0) return instances;
    return instances.map((inst) => {
      const here = looks.get(inst.sprite);
      if (!here) return inst;
      // Same art for every notebook of a turn: told apart by where it stands
      const col = Math.round(inst.x / TILE_SIZE);
      const row = Math.round(inst.y / TILE_SIZE);
      const mine = here.find((h) => h.at === `${col},${row}` || h.at === `${col},${row + 1}`);
      return mine ? { ...inst, sprite: mine.look(inst.sprite) } : inst;
    });
  }

  /** The message went out: everyone at the meeting table goes back. */
  endMeeting(ids: number[]): void {
    for (const id of ids) {
      const ch = this.characters.get(id);
      if (ch?.errand?.kind === 'meeting') ch.errandDone = true;
    }
  }

  /** Talks at the meeting table: who sits there, and those it waits to hear
   *  from (each: has it started answering, has it finished). */
  private talks: Array<{
    ids: number[];
    waitFor: Map<number, 'told' | 'answering' | 'done'>;
    sec: number;
  }> = [];

  /** Agents talk at the meeting table (a message passed, or a call the user
   *  gathered): all go and sit there until everyone in `waitFor` has
   *  answered (its turn ran and ended), or TALK_MAX_SEC. */
  startTalk(ids: number[], waitFor: number[]): void {
    const table = this.meetingTable();
    if (!table) return;
    const present = ids.filter((id) => {
      const ch = this.characters.get(id);
      return ch && !ch.isSubagent && !ch.matrixEffect;
    });
    if (present.length === 0) return;
    // A talk this one replaces: its other members go back (nothing else would end it for them)
    this.talks = this.talks.filter((t) => {
      if (!t.ids.some((id) => present.includes(id))) return true;
      this.endMeeting(t.ids.filter((id) => !present.includes(id)));
      return false;
    });
    for (const id of present) {
      const ch = this.characters.get(id)!;
      if (ch.errand?.kind === 'phone') continue; // waiting for the user comes first
      // Busy: it stays at its computer — unless what it is doing is the talking (SendMessage)
      if (ch.isActive && !TALK_TOOLS.has(ch.currentTool ?? '')) continue;
      // A chair first, like an agent dragged to the table; standing only when they're taken
      const spot =
        this.nearestErrand(
          ch,
          table.spots.filter((t) => t.sit),
        ) ?? this.nearestErrand(ch, table.spots);
      if (spot) this.sendOnErrand(ch, spot, 0);
    }
    const waits = new Map<number, 'told' | 'answering' | 'done'>();
    for (const id of waitFor) {
      if (present.includes(id))
        waits.set(id, this.characters.get(id)!.isActive ? 'answering' : 'told');
    }
    this.talks.push({ ids: present, waitFor: waits, sec: 0 });
  }

  /** Work is done at a computer: an agent at the meeting table that starts
   *  working (anything but the talking itself) goes back to its desk. Idle, or
   *  messaging the others, it stays. */
  private leaveMeetingToWork(): void {
    for (const ch of this.characters.values()) {
      if (ch.errand?.kind === 'meeting' && !ch.errandDone && isWorking(ch)) ch.errandDone = true;
    }
  }

  private updateTalks(dt: number): void {
    if (this.talks.length === 0) return;
    this.talks = this.talks.filter((t) => {
      t.sec += dt;
      for (const [id, state] of t.waitFor) {
        const ch = this.characters.get(id);
        if (!ch) t.waitFor.set(id, 'done');
        else if (state === 'told' && ch.isActive) t.waitFor.set(id, 'answering');
        else if (state === 'answering' && !ch.isActive) t.waitFor.set(id, 'done');
      }
      const over = [...t.waitFor.values()].every((s) => s === 'done') || t.sec >= TALK_MAX_SEC;
      if (over) this.endMeeting(t.ids);
      return !over;
    });
  }

  /** Walk an agent to an arbitrary walkable tile (right-click command) */
  walkToTile(agentId: number, col: number, row: number): boolean {
    const ch = this.characters.get(agentId);
    if (!ch || ch.isSubagent) return false;
    if (!isWalkable(col, row, this.tileMap, this.blockedTiles)) {
      // Also allow walking to own seat tile (blocked for others but not self)
      const key = this.ownSeatKey(ch);
      if (!key || key !== `${col},${row}`) return false;
    }
    const path = this.withOwnSeatUnblocked(ch, () =>
      findPath(ch.tileCol, ch.tileRow, col, row, this.tileMap, this.blockedTiles),
    );
    if (path.length === 0) return false;
    ch.path = path;
    ch.moveProgress = 0;
    ch.state = CharacterState.WALK;
    ch.frame = 0;
    ch.frameTimer = 0;
    return true;
  }

  /** Create a sub-agent character with the parent's palette. Returns the sub-agent ID. */
  addSubagent(parentAgentId: number, parentToolId: string): number {
    const key = `${parentAgentId}:${parentToolId}`;
    if (this.subagentIdMap.has(key)) return this.subagentIdMap.get(key)!;

    const id = this.nextSubagentId--;
    const parentCh = this.characters.get(parentAgentId);
    const palette = parentCh ? parentCh.palette : 0;
    const repeat = parentCh ? parentCh.repeat : 0;

    // Spawn on the free walkable tile closest to the parent's seat (or to the
    // parent, when it has none) — where the helper will stay.
    const home = anchorTile(parentCh, this.seats) ?? { col: 0, row: 0 };
    let spawn = home;
    if (this.walkableTiles.length > 0) {
      spawn =
        this.closestTile(this.takenTiles({ plus: home }), ringsAround(home)) ??
        this.walkableTiles[0];
    }

    const ch = createCharacter(id, palette, null, null, repeat);
    ch.x = spawn.col * TILE_SIZE + TILE_SIZE / 2;
    ch.y = spawn.row * TILE_SIZE + TILE_SIZE / 2;
    ch.tileCol = spawn.col;
    ch.tileRow = spawn.row;
    // Face the same direction as the parent agent
    ch.dir = this.helperFacing(parentCh) ?? ch.dir;
    ch.isSubagent = true;
    ch.parentAgentId = parentAgentId;
    const spot = this.resyncSubagentSpots.get(key);
    if (spot) {
      // Re-created by a resync replay: it never left, so no spawn effect.
      this.resyncSubagentSpots.delete(key);
      Object.assign(ch, spot);
    } else {
      startMatrixEffect(ch, 'spawn');
    }
    this.characters.set(id, ch);

    this.subagentIdMap.set(key, id);
    this.subagentMeta.set(id, { parentAgentId, parentToolId });
    return id;
  }

  /** Remove a specific sub-agent character and free its seat */
  removeSubagent(parentAgentId: number, parentToolId: string): void {
    const key = `${parentAgentId}:${parentToolId}`;
    const id = this.subagentIdMap.get(key);
    if (id === undefined) return;

    const ch = this.characters.get(id);
    if (ch) {
      if (ch.matrixEffect === 'despawn') {
        // Already despawning — just clean up maps
        this.subagentIdMap.delete(key);
        this.subagentMeta.delete(id);
        return;
      }
      if (ch.seatId) {
        const seat = this.seats.get(ch.seatId);
        if (seat) seat.assigned = false;
      }
      // Start despawn animation — keep character in map for rendering
      startMatrixEffect(ch, 'despawn');
      ch.bubbleType = null;
    }
    // Clean up tracking maps immediately so keys don't collide
    this.subagentIdMap.delete(key);
    this.subagentMeta.delete(id);
    this.forgetSelection(id);
  }

  /**
   * Drop every sub-agent at once, without despawn effects, ahead of a resync
   * snapshot. The snapshot replays the spawns that are still live, and each
   * comes back on the spot it left (see addSubagent); the rest were missed
   * clears and don't return.
   */
  detachSubagentsForResync(): void {
    this.resyncSubagentSpots.clear();
    for (const [key, id] of this.subagentIdMap) {
      const ch = this.characters.get(id);
      if (ch && ch.matrixEffect !== 'despawn') {
        const { x, y, tileCol, tileRow, dir } = ch;
        this.resyncSubagentSpots.set(key, { x, y, tileCol, tileRow, dir });
      }
      if (ch?.seatId) {
        const seat = this.seats.get(ch.seatId);
        if (seat) seat.assigned = false;
      }
      this.characters.delete(id);
      this.forgetSelection(id);
    }
    this.subagentIdMap.clear();
    this.subagentMeta.clear();
  }

  /** Remove all sub-agents belonging to a parent agent */
  removeAllSubagents(parentAgentId: number): void {
    const toRemove: string[] = [];
    for (const [key, id] of this.subagentIdMap) {
      const meta = this.subagentMeta.get(id);
      if (meta && meta.parentAgentId === parentAgentId) {
        const ch = this.characters.get(id);
        if (ch) {
          if (ch.matrixEffect === 'despawn') {
            // Already despawning — just clean up maps
            this.subagentMeta.delete(id);
            toRemove.push(key);
            continue;
          }
          if (ch.seatId) {
            const seat = this.seats.get(ch.seatId);
            if (seat) seat.assigned = false;
          }
          // Start despawn animation
          startMatrixEffect(ch, 'despawn');
          ch.bubbleType = null;
        }
        this.subagentMeta.delete(id);
        this.forgetSelection(id);
        toRemove.push(key);
      }
    }
    for (const key of toRemove) {
      this.subagentIdMap.delete(key);
    }
  }

  /** Look up the sub-agent character ID for a given parent+toolId, or null */
  getSubagentId(parentAgentId: number, parentToolId: string): number | null {
    return this.subagentIdMap.get(`${parentAgentId}:${parentToolId}`) ?? null;
  }

  /**
   * Work happens at a computer: an agent starting work whose seat has no PC
   * (a sofa, a bench, a lone chair) moves to the nearest free seat that has
   * one and keeps it. Returns whether the seat changed (the caller saves seats).
   */
  private moveToWorkstation(ch: Character): boolean {
    if (ch.isSubagent || (ch.seatId && this.seatWorkstations.has(ch.seatId))) return false;
    let best: Seat | null = null;
    let bestDist = Infinity;
    for (const seat of this.seats.values()) {
      if (seat.assigned || !this.seatWorkstations.has(seat.uid)) continue;
      const d = Math.abs(seat.seatCol - ch.tileCol) + Math.abs(seat.seatRow - ch.tileRow);
      if (d < bestDist) {
        bestDist = d;
        best = seat;
      }
    }
    // Every computer taken: trade seats with an agent resting at one, so the
    // ones working sit at the computers and the resting one gets the chair
    // without (a meeting table, a sofa) or stands.
    if (!best) {
      let holder: Character | null = null;
      for (const other of this.characters.values()) {
        if (other === ch || other.isSubagent || other.isActive || other.errand) continue;
        const seat = other.seatId ? this.seats.get(other.seatId) : undefined;
        if (!seat || !this.seatWorkstations.has(seat.uid)) continue;
        const d = Math.abs(seat.seatCol - ch.tileCol) + Math.abs(seat.seatRow - ch.tileRow);
        if (d < bestDist) {
          bestDist = d;
          best = seat;
          holder = other;
        }
      }
      if (!best || !holder) return false;
      holder.seatId = ch.seatId;
      holder.loungeSeatId = null;
      if (holder.state === CharacterState.TYPE) {
        holder.state = CharacterState.IDLE;
        holder.frame = 0;
        holder.frameTimer = 0;
      }
      holder.path = [];
      holder.moveProgress = 0;
      ch.seatId = null; // its old seat now belongs to the holder
    }
    if (ch.seatId) {
      const old = this.seats.get(ch.seatId);
      if (old) old.assigned = false;
    }
    best.assigned = true;
    ch.seatId = best.uid;
    ch.loungeSeatId = null;
    // Sitting at the old seat: stand up, so the FSM walks it to the new one
    if (ch.state === CharacterState.TYPE) {
      ch.state = CharacterState.IDLE;
      ch.frame = 0;
      ch.frameTimer = 0;
    }
    return true;
  }

  /** Returns whether the agent moved to a seat with a computer (save seats). */
  setAgentActive(id: number, active: boolean): boolean {
    const ch = this.characters.get(id);
    let moved = false;
    if (ch) {
      if (active) moved = this.moveToWorkstation(ch);
      const turnEnded = !active && ch.isActive;
      ch.isActive = active;
      // Only a turn that just ended stands the agent up: one already at rest
      // (restored, or told again on a reconnect) keeps resting.
      if (turnEnded) {
        // Sentinel -1: signals turn just ended, skip next seat rest timer.
        // Prevents the WALK handler from setting a 2-4 min rest on arrival.
        ch.seatTimer = -1;
        ch.path = [];
        ch.moveProgress = 0;
      }
      this.rebuildFurnitureInstances();
    }
    return moved;
  }

  /** Start an agent at rest: not working, and seated for a usual rest when it has a chair
   *  (then it gets up and wanders); without one it stands at once. */
  restAgent(id: number): void {
    const ch = this.characters.get(id);
    if (!ch) return;
    ch.isActive = false;
    if (ch.seatId && ch.state === CharacterState.TYPE) restInChair(ch);
    else ch.seatTimer = 0;
    this.rebuildFurnitureInstances();
  }

  /**
   * The PCs whose seat has an agent working at it: active, sitting in that
   * seat and typing. Walking to the seat, resting there between turns, or
   * standing beside it does not count.
   */
  private litWorkstations(): Set<string> {
    const lit = new Set<string>();
    for (const ch of this.characters.values()) {
      if (!ch.isActive || !ch.seatId || ch.state !== CharacterState.TYPE || ch.matrixEffect) {
        continue;
      }
      const seat = this.seats.get(ch.seatId);
      if (!seat || ch.tileCol !== seat.seatCol || ch.tileRow !== seat.seatRow) continue;
      const pc = this.seatWorkstations.get(ch.seatId);
      if (pc) lit.add(pc);
    }
    return lit;
  }

  /** The furniture agents are at on errands of a kind (a bookshelf lights up while read). */
  private errandFurniture(kind: ErrandKind): Set<string> {
    const at = new Set<string>();
    for (const ch of this.characters.values()) {
      if (ch.errand?.kind === kind && onErrand(ch)) at.add(ch.errand.uid);
    }
    return at;
  }

  private readingShelves(): Set<string> {
    return this.errandFurniture('memory');
  }

  /** The memory files the agents have (one book each on the memory bookshelves). */
  setMemoryCount(count: number, books: MemoryBook[] = []): void {
    this.memoryBooks = books;
    if (count === this.memoryCount) return;
    this.memoryCount = count;
    this.rebuildFurnitureInstances();
  }

  /** The memory files, in the order their books stand on the shelf. */
  private memoryBooks: MemoryBook[] = [];

  /** The memory book under a world point, on any memory bookshelf. */
  bookAt(worldX: number, worldY: number): MemoryBook | null {
    for (const item of this.layout.furniture) {
      if (item.type !== MEMORY_SHELF_TYPE) continue;
      const i = bookAt(
        Math.floor(worldX - item.col * TILE_SIZE),
        Math.floor(worldY - item.row * TILE_SIZE),
        this.memoryCount,
      );
      if (i !== null) return this.memoryBooks[i] ?? null;
    }
    return null;
  }

  /** The bookshelf under a world point, if any: a click there opens the memory. */
  bookshelfAt(worldX: number, worldY: number): string | null {
    for (const item of this.layout.furniture) {
      if (!isBookshelf(item.type)) continue;
      const entry = getCatalogEntry(item.type);
      if (!entry) continue;
      const x = item.col * TILE_SIZE;
      const y = item.row * TILE_SIZE;
      const w = entry.sprite[0]?.length ?? 0;
      if (worldX >= x && worldX < x + w && worldY >= y && worldY < y + entry.sprite.length) {
        return item.uid;
      }
    }
    return null;
  }

  /** The nearest of `spots` that no one else's errand holds and that `ch` can walk to. */
  private nearestErrand(ch: Character, spots: Errand[]): Errand | null {
    const taken = new Set<string>();
    for (const c of this.characters.values()) {
      if (c !== ch && c.errand) taken.add(`${c.errand.col},${c.errand.row}`);
      if (c !== ch && c.loungeSeatId) {
        const seat = this.seats.get(c.loungeSeatId);
        if (seat) taken.add(`${seat.seatCol},${seat.seatRow}`);
      }
    }
    let best: { spot: Errand; len: number } | null = null;
    for (const spot of spots) {
      const key = `${spot.col},${spot.row}`;
      if (taken.has(key)) continue;
      const here = ch.tileCol === spot.col && ch.tileRow === spot.row;
      let len = 0;
      if (!here) {
        // A seat's tile is blocked to everyone but its sitter: open it for the walk
        const wasBlocked = spot.sit && this.blockedTiles.delete(key);
        len = findPath(
          ch.tileCol,
          ch.tileRow,
          spot.col,
          spot.row,
          this.tileMap,
          this.blockedTiles,
        ).length;
        if (wasBlocked) this.blockedTiles.add(key);
        if (len === 0) continue;
      }
      if (!best || len < best.len) best = { spot, len };
    }
    return best?.spot ?? null;
  }

  /** In front of each bookshelf (or whiteboard), facing it. */
  private shelfErrands(kind: 'memory' | 'whiteboard' | 'window' = 'memory'): Errand[] {
    const spots: Errand[] = [];
    const isTarget =
      kind === 'memory'
        ? isBookshelf
        : (t: string) => t === (kind === 'window' ? WINDOW_TYPE : WHITEBOARD_TYPE);
    for (const item of this.layout.furniture) {
      if (!isTarget(item.type)) continue;
      const entry = getCatalogEntry(item.type);
      if (!entry) continue;
      const below = item.row + entry.footprintH;
      for (let col = item.col; col < item.col + entry.footprintW; col++) {
        // At the window an agent stands a tile back: right under it, its head
        // would hide the sill and the pigeon on it
        const rows = kind === 'window' ? [below + 1, below] : [below];
        const row = rows.find((r) => isWalkable(col, r, this.tileMap, this.blockedTiles));
        if (row === undefined) continue;
        spots.push({ kind, col, row, dir: Direction.UP, uid: item.uid, sit: false });
      }
    }
    return spots;
  }

  /** Around each coffee: a free sofa or chair not at a desk (sit), or a tile beside it (stand). */
  private coffeeErrands(): Errand[] {
    const spots: Errand[] = [];
    for (const item of this.layout.furniture) {
      if (!item.type.startsWith(COFFEE_TYPE)) continue;
      for (const seat of this.seats.values()) {
        if (seat.assigned || this.deskSeats.has(seat.uid) || this.seatWorkstations.has(seat.uid)) {
          continue;
        }
        const d = Math.max(Math.abs(seat.seatCol - item.col), Math.abs(seat.seatRow - item.row));
        if (d > COFFEE_REACH_TILES) continue;
        spots.push({
          kind: 'coffee',
          col: seat.seatCol,
          row: seat.seatRow,
          dir: seat.facingDir,
          uid: item.uid,
          sit: true,
        });
      }
      const beside: Array<[number, number, Direction]> = [
        [0, 1, Direction.UP],
        [0, -1, Direction.DOWN],
        [1, 0, Direction.LEFT],
        [-1, 0, Direction.RIGHT],
      ];
      for (const [dc, dr, dir] of beside) {
        const col = item.col + dc;
        const row = item.row + dr;
        if (!isWalkable(col, row, this.tileMap, this.blockedTiles)) continue;
        spots.push({ kind: 'coffee', col, row, dir, uid: item.uid, sit: false });
      }
    }
    return spots;
  }

  /** The phone: the PHONE furniture (the first one, when there are several).
   *  Whoever answers stands behind it, facing you (the nearest free tile up
   *  its column, past the table it stands on); the rest queue behind them.
   *  Cached per layout. */
  private phoneCache: { layout: OfficeLayout; phone: Phone | null } | null = null;
  private phone(): Phone | null {
    if (this.phoneCache?.layout === this.layout) return this.phoneCache.phone;
    let phone: Phone | null = null;
    const item = this.layout.furniture.find((f) => f.type === PHONE_TYPE);
    if (item) {
      let caller: { col: number; row: number } | null = null;
      for (let row = item.row - 1; row >= item.row - PHONE_CALLER_REACH_TILES && !caller; row--) {
        if (isWalkable(item.col, row, this.tileMap, this.blockedTiles))
          caller = { col: item.col, row };
      }
      for (const [dc, dr] of [
        [-1, 0],
        [1, 0],
        [0, 1],
      ]) {
        if (caller) break;
        const col = item.col + dc;
        const row = item.row + dr;
        if (isWalkable(col, row, this.tileMap, this.blockedTiles)) caller = { col, row };
      }
      if (caller)
        phone = { uid: item.uid, caller, x: item.col * TILE_SIZE, y: item.row * TILE_SIZE };
    }
    this.phoneCache = { layout: this.layout, phone };
    return phone;
  }

  /** The spots of a line of `n` at the phone: the caller's, then straight back, then nearest free. */
  private phoneSpots(phone: Phone, n: number): Errand[] {
    const tiles: Array<{ col: number; row: number }> = [phone.caller];
    const seen = new Set([`${phone.caller.col},${phone.caller.row}`]);
    const add = (col: number, row: number) => {
      const key = `${col},${row}`;
      if (seen.has(key) || !isWalkable(col, row, this.tileMap, this.blockedTiles)) return false;
      seen.add(key);
      tiles.push({ col, row });
      return true;
    };
    for (let row = phone.caller.row - 1; tiles.length < n && add(phone.caller.col, row); row--);
    for (let i = 0; tiles.length < n && i < tiles.length; i++) {
      const t = tiles[i];
      add(t.col, t.row - 1);
      add(t.col - 1, t.row);
      add(t.col + 1, t.row);
      add(t.col, t.row + 1);
    }
    return tiles.slice(0, n).map((t) => ({
      kind: 'phone' as const,
      col: t.col,
      row: t.row,
      dir: Direction.DOWN,
      uid: phone.uid,
      sit: false,
    }));
  }

  /** Agents waiting for the user, in the order they started waiting: the first
   *  is on the phone, the rest queue behind. */
  phoneLine: number[] = [];

  private updatePhoneLine(): void {
    const waiting = (ch: Character) =>
      !ch.isSubagent && !ch.matrixEffect && (ch.bubbleType === 'permission' || !!ch.asking);
    const line = this.phoneLine.filter((id) => {
      const ch = this.characters.get(id);
      return ch !== undefined && waiting(ch);
    });
    for (const ch of this.characters.values()) {
      if (waiting(ch) && !line.includes(ch.id)) line.push(ch.id);
    }
    this.phoneLine = line;
    for (const ch of this.characters.values()) {
      ch.onPhone = false;
      if (ch.errand?.kind === 'phone' && !line.includes(ch.id)) {
        ch.errand = null; // answered: back to work
      }
    }
    const phone = this.phone();
    if (!phone || line.length === 0) return;
    const spots = this.phoneSpots(phone, line.length);
    line.forEach((id, i) => {
      const ch = this.characters.get(id)!;
      const spot = spots[i];
      if (!spot || id === this.heldAgentId) return;
      const e = ch.errand;
      if (!e || e.kind !== 'phone' || e.col !== spot.col || e.row !== spot.row) {
        this.sendOnErrand(ch, spot, 0);
      }
      ch.onPhone = i === 0 && onErrand(ch);
    });
  }

  private sendOnErrand(ch: Character, errand: Errand, minSec: number): void {
    ch.errand = errand;
    ch.errandSec = minSec;
    ch.errandDone = false;
    ch.loungeSeatId = null;
  }

  /** Compacting agents go for a coffee, and come back when it's done. */
  private updateCoffee(dt: number): void {
    for (const ch of this.characters.values()) {
      if (!ch.compactingSec) {
        if (ch.errand?.kind === 'coffee') ch.errandDone = true;
        continue;
      }
      ch.compactingSec = Math.max(0, ch.compactingSec - dt);
      if (ch.errand?.kind === 'phone' || ch.errand?.kind === 'coffee') continue;
      // A sofa first (the lounge), standing by a coffee only when they're all taken
      const spots = this.coffeeErrands();
      const spot =
        this.nearestErrand(
          ch,
          spots.filter((s) => s.sit),
        ) ?? this.nearestErrand(ch, spots);
      if (spot) this.sendOnErrand(ch, spot, COFFEE_MIN_SEC);
    }
  }

  /** How long each agent has worked this turn, and how long since it last made progress. */
  private updateWorkClocks(dt: number): void {
    for (const ch of this.characters.values()) {
      if (!ch.isActive || ch.isSubagent) {
        ch.workSec = 0;
        ch.stuckSec = 0;
        continue;
      }
      ch.workSec = (ch.workSec ?? 0) + dt;
      // Waiting for you, or compacting, is not being stuck
      const waiting = ch.bubbleType === 'permission' || ch.asking || (ch.compactingSec ?? 0) > 0;
      ch.stuckSec = waiting ? 0 : (ch.stuckSec ?? 0) + dt;
    }
  }

  /** An agent messaged another session: what it said shows over its head a while. */
  say(id: number, text: string): void {
    const ch = this.characters.get(id);
    if (!ch) return;
    ch.saying = text;
    ch.sayingSec = SAYING_SEC;
  }

  /** A tool started or ended: the agent is getting somewhere. */
  noteProgress(id: number): void {
    const ch = this.characters.get(id);
    if (ch) ch.stuckSec = 0;
  }

  /** An agent starts reading or writing a memory file: it walks to a bookshelf. */
  startMemory(id: number): void {
    const ch = this.characters.get(id);
    if (!ch || ch.isSubagent) return;
    if (ch.errand) {
      if (ch.errand.kind === 'memory') ch.errandDone = false;
      return; // the phone and the coffee come first
    }
    const spot = this.nearestErrand(ch, this.shelfErrands());
    if (spot) this.sendOnErrand(ch, spot, MEMORY_SHELF_MIN_SEC);
  }

  /** Its memory tool is done: back to its seat once it has stood there a moment. */
  endMemory(id: number): void {
    const ch = this.characters.get(id);
    const kind = ch?.errand?.kind;
    if (kind === 'memory' || kind === 'whiteboard' || kind === 'outbox') ch!.errandDone = true;
  }

  /** An agent pins a note on the whiteboard: it walks there to write it. */
  startWhiteboard(id: number): void {
    const ch = this.characters.get(id);
    if (!ch || ch.isSubagent) return;
    if (ch.errand) {
      if (ch.errand.kind === 'whiteboard') ch.errandDone = false;
      return;
    }
    const spot = this.nearestErrand(ch, this.shelfErrands('whiteboard'));
    if (spot) this.sendOnErrand(ch, spot, MEMORY_SHELF_MIN_SEC);
  }

  /** An agent leaves a call in the outbox: it walks to the letter tray to drop it. */
  startOutbox(id: number): void {
    const ch = this.characters.get(id);
    if (!ch || ch.isSubagent) return;
    if (ch.errand) {
      if (ch.errand.kind === 'outbox') ch.errandDone = false;
      return;
    }
    const spot = this.nearestErrand(ch, this.trayErrands());
    if (spot) this.sendOnErrand(ch, spot, MEMORY_SHELF_MIN_SEC);
  }

  /** Beside each letter tray (it stands on a desk): the free tiles around it, facing it. */
  private trayErrands(): Errand[] {
    const spots: Errand[] = [];
    const around: Array<[number, number, Direction]> = [
      [0, 1, Direction.UP],
      [0, -1, Direction.DOWN],
      [-1, 0, Direction.RIGHT],
      [1, 0, Direction.LEFT],
    ];
    for (const item of this.layout.furniture) {
      if (!isOutboxType(item.type)) continue;
      for (const [dc, dr, dir] of around) {
        const col = item.col + dc;
        const row = item.row + dr;
        if (!isWalkable(col, row, this.tileMap, this.blockedTiles)) continue;
        spots.push({ kind: 'outbox', col, row, dir, uid: item.uid, sit: false });
      }
    }
    return spots;
  }

  /** Calls waiting in the outbox: one letter each in the tray. */
  private outboxLetters = 0;
  setOutboxLetters(count: number): void {
    if (count === this.outboxLetters) return;
    this.outboxLetters = count;
    this.rebuildFurnitureInstances();
  }

  /** A letter tray under a world point, if any: a click there opens the outbox. */
  outboxAt(worldX: number, worldY: number): string | null {
    return this.furnitureAt(worldX, worldY, isOutboxType);
  }

  /** What Copilot is up to: the Copilot bot's light. */
  private copilotLight: CopilotLight = 'idle';
  /** A terminal not an agent's waits for the user to type a password: a red "!" over the bot. */
  copilotSecret = false;
  /** What Copilot last said, and what it is doing since (the bot's hover text). */
  copilotSaid = '';
  setCopilotState(state: CopilotLight, secret = false, said = ''): void {
    this.copilotSecret = secret;
    this.copilotSaid = said;
    if (state === this.copilotLight) return;
    this.copilotLight = state;
    this.rebuildFurnitureInstances();
  }

  /** Where the "!" goes: over every Copilot bot while a password is asked for. */
  copilotAlerts(): Array<{ x: number; y: number }> {
    if (!this.copilotSecret) return [];
    const out: Array<{ x: number; y: number }> = [];
    for (const item of this.layout.furniture) {
      const top = this.copilotTop(item.uid);
      if (top) out.push(top);
    }
    return out;
  }

  /** A Copilot bot's top centre, in world px (where its bubbles go). */
  copilotTop(uid: string): { x: number; y: number } | null {
    const item = this.layout.furniture.find((f) => f.uid === uid);
    if (!item || !item.type.startsWith(COPILOT_TYPE)) return null;
    const entry = getCatalogEntry(item.type);
    if (!entry) return null;
    return {
      x: item.col * TILE_SIZE + (entry.sprite[0]?.length ?? TILE_SIZE) / 2,
      y: (item.row + entry.footprintH) * TILE_SIZE - entry.sprite.length,
    };
  }

  /** A Copilot bot under a world point, if any: a click there opens Copilot. */
  copilotAt(worldX: number, worldY: number): string | null {
    return this.furnitureAt(worldX, worldY, (type) => type.startsWith(COPILOT_TYPE));
  }

  /** The Copilot bots' lights (red blinks). */
  private withCopilot(instances: FurnitureInstance[]): FurnitureInstance[] {
    if (this.copilotLight === 'idle') return instances;
    const blinkOff =
      this.copilotLight === 'waiting' &&
      Math.floor(this.furnitureAnimTimer / COPILOT_BLINK_SEC) % 2 === 1;
    const color = blinkOff ? null : COPILOT_LIGHT_COLORS[this.copilotLight];
    const swaps = new Map<SpriteData, SpriteData>();
    for (const [type, view] of COPILOT_VIEWS) {
      const entry = getCatalogEntry(type);
      if (entry) swaps.set(entry.sprite, copilotSprite(entry.sprite, color, view));
    }
    return instances.map((inst) => {
      const bot = swaps.get(inst.sprite);
      return bot ? { ...inst, sprite: bot } : inst;
    });
  }

  /** The letters in the trays. */
  private withOutbox(instances: FurnitureInstance[]): FurnitureInstance[] {
    if (this.outboxLetters === 0) return instances;
    const swaps = new Map<SpriteData, SpriteData>();
    for (const [type, view] of OUTBOX_VIEWS) {
      const entry = getCatalogEntry(type);
      if (entry) swaps.set(entry.sprite, outboxSprite(entry.sprite, this.outboxLetters, view));
    }
    return instances.map((inst) => {
      const tray = swaps.get(inst.sprite);
      return tray ? { ...inst, sprite: tray } : inst;
    });
  }

  /** Other machines' chats the office remembers: one signature each in the guest book. */
  private remoteGuests = 0;
  setRemoteGuests(count: number): void {
    if (count === this.remoteGuests) return;
    this.remoteGuests = count;
    this.rebuildFurnitureInstances();
  }

  /** The guest book under a world point, if any: a click there lists the other machines' chats. */
  guestbookAt(worldX: number, worldY: number): string | null {
    return this.furnitureAt(worldX, worldY, (t) => t === GUESTBOOK_TYPE);
  }

  /** The signatures in the guest book. */
  private withGuestbook(instances: FurnitureInstance[]): FurnitureInstance[] {
    if (this.remoteGuests === 0) return instances;
    const entry = getCatalogEntry(GUESTBOOK_TYPE);
    if (!entry) return instances;
    const signed = guestbookSprite(entry.sprite, this.remoteGuests);
    return instances.map((inst) =>
      inst.sprite === entry.sprite ? { ...inst, sprite: signed } : inst,
    );
  }

  /** The schedule behind the wall calendar: questions waiting, an update running. */
  private schedule = { pending: 0, running: false };
  setSchedule(pending: number, running: boolean): void {
    if (pending === this.schedule.pending && running === this.schedule.running) return;
    this.schedule = { pending, running };
    this.rebuildFurnitureInstances();
  }

  /** The wall calendar under a world point, if any: a click there opens the schedule. */
  calendarAt(worldX: number, worldY: number): string | null {
    return this.furnitureAt(worldX, worldY, (t) => t === CALENDAR_TYPE);
  }

  /** The calendar's badges. */
  private withCalendar(instances: FurnitureInstance[]): FurnitureInstance[] {
    const { pending, running } = this.schedule;
    if (pending === 0 && !running) return instances;
    const entry = getCatalogEntry(CALENDAR_TYPE);
    if (!entry) return instances;
    const marked = calendarSprite(entry.sprite, pending > 0, running);
    return instances.map((inst) =>
      inst.sprite === entry.sprite ? { ...inst, sprite: marked } : inst,
    );
  }

  /** Notes waiting on the whiteboard: one sticky note each. */
  private whiteboardNotes = 0;
  setWhiteboardNotes(count: number): void {
    if (count === this.whiteboardNotes) return;
    this.whiteboardNotes = count;
    this.rebuildFurnitureInstances();
  }

  /** The whiteboard under a world point, if any: a click there shows its notes. */
  whiteboardAt(worldX: number, worldY: number): string | null {
    return this.furnitureAt(worldX, worldY, (t) => t === WHITEBOARD_TYPE);
  }

  private furnitureAt(
    worldX: number,
    worldY: number,
    match: (type: string) => boolean,
    uid?: string,
  ): string | null {
    for (const item of this.layout.furniture) {
      if (!match(item.type) || (uid !== undefined && item.uid !== uid)) continue;
      const entry = getCatalogEntry(item.type);
      if (!entry) continue;
      const x = item.col * TILE_SIZE;
      const y = item.row * TILE_SIZE;
      const w = entry.sprite[0]?.length ?? 0;
      if (worldX >= x && worldX < x + w && worldY >= y && worldY < y + entry.sprite.length) {
        return item.uid;
      }
    }
    return null;
  }

  /** It asked the user a question (AskUserQuestion) and waits: to the phone. */
  setAsking(id: number, asking: boolean): void {
    const ch = this.characters.get(id);
    if (ch) ch.asking = asking;
  }

  /** Its conversation is being compacted: a coffee break until it's done. */
  setCompacting(id: number, compacting: boolean): void {
    const ch = this.characters.get(id);
    if (ch) ch.compactingSec = compacting ? COFFEE_MAX_SEC : 0;
  }

  /** Its turn touched a production host: a hard hat until the turn ends. */
  setHardHat(id: number, on: boolean): void {
    const ch = this.characters.get(id);
    if (ch) ch.hardHat = on;
  }

  /** The phone's look: still, ringing (two shake frames), or its receiver lifted. */
  private phoneLook(): string {
    if (this.phoneLine.length === 0) return 'still';
    const first = this.characters.get(this.phoneLine[0]);
    if (first?.onPhone) return 'off';
    return Math.floor(this.furnitureAnimTimer / PHONE_RING_FRAME_SEC) % 2 ? 'ring1' : 'ring0';
  }

  /** Rebuild furniture instances with auto-state applied (a working agent's PC turns ON,
   *  the memory bookshelves show their books and light up while read) */
  private rebuildFurnitureInstances(
    lit = this.litWorkstations(),
    shelves = this.readingShelves(),
    notebooks = this.openNotebooks(),
  ): void {
    this.litPcs = lit;
    this.shownNotebooks = notebooks;
    this.litShelves = shelves;
    this.shownPhone = this.phoneLook();
    const birds = windowLook(this.furnitureAnimTimer, this.copilotMail);
    this.shownWindow = birds.key;
    this.furniture = this.withCalendar(
      this.withGuestbook(
        this.withCopilot(
          this.withOutbox(
            this.withWindow(
              this.withWhiteboard(
                this.withPhone(
                  this.withMemoryShelves(this.withNotebooks(this.pcInstances(lit), notebooks)),
                ),
              ),
              birds,
            ),
          ),
        ),
      ),
    );
  }

  /** The phone rings (shakes) while someone waits for you, and its receiver is
   *  lifted while someone is on it. */
  private withPhone(instances: FurnitureInstance[]): FurnitureInstance[] {
    const phone = this.phone();
    const entry = getCatalogEntry(PHONE_TYPE);
    const look = this.shownPhone;
    if (!phone || !entry || look === 'still') return instances;
    return instances.map((inst) => {
      if (inst.sprite !== entry.sprite || inst.x !== phone.x || inst.y !== phone.y) return inst;
      if (look === 'off') return { ...inst, sprite: PHONE_OFF_HOOK_SPRITE };
      return look === 'ring1' ? { ...inst, x: inst.x + 1, y: inst.y - 1 } : inst;
    });
  }

  /** The birds at the windows (and Copilot's pigeon, while a reply waits). */
  private withWindow(instances: FurnitureInstance[], look: WindowLook): FurnitureInstance[] {
    const entry = getCatalogEntry(WINDOW_TYPE);
    if (!entry) return instances;
    const art = windowSprite(entry.sprite, look);
    return instances.map((inst) =>
      inst.sprite === entry.sprite ? { ...inst, sprite: art } : inst,
    );
  }

  private windowCache: { layout: OfficeLayout; has: boolean } | null = null;
  private hasWindow(): boolean {
    if (this.windowCache?.layout !== this.layout) {
      this.windowCache = {
        layout: this.layout,
        has: this.layout.furniture.some((f) => f.type === WINDOW_TYPE),
      };
    }
    return this.windowCache.has;
  }

  /** Copilot finished a reply the user hasn't read (or it was read). `ids`:
   *  the agents waiting for it, who come to the window to meet the pigeon. */
  setCopilotMail(waiting: boolean, ids: number[] = []): void {
    this.windowWaiters = new Set(waiting ? ids : []);
    if (waiting === this.copilotMail) return;
    this.copilotMail = waiting;
    this.rebuildFurnitureInstances();
  }

  private windowWaiters = new Set<number>();

  /** Waiters walk to the window (once free of other errands); the rest go back. */
  private updateWindowWaiters(): void {
    for (const ch of this.characters.values()) {
      if (ch.errand?.kind === 'window' && !this.windowWaiters.has(ch.id)) ch.errandDone = true;
    }
    if (this.windowWaiters.size === 0) return;
    let spots: Errand[] | null = null;
    for (const id of this.windowWaiters) {
      const ch = this.characters.get(id);
      if (!ch || ch.isSubagent || ch.errand || ch.matrixEffect || id === this.heldAgentId) continue;
      spots ??= this.shelfErrands('window');
      const spot = this.nearestErrand(ch, spots);
      if (spot) this.sendOnErrand(ch, spot, 0);
    }
  }

  /** A window under a world point, if any: a click there shows Copilot's reply. */
  windowAt(worldX: number, worldY: number): string | null {
    return this.furnitureAt(worldX, worldY, (t) => t === WINDOW_TYPE);
  }

  /** Pin the waiting notes on the whiteboards. */
  private withWhiteboard(instances: FurnitureInstance[]): FurnitureInstance[] {
    const entry = getCatalogEntry(WHITEBOARD_TYPE);
    if (!entry || this.whiteboardNotes === 0) return instances;
    const board = whiteboardSprite(entry.sprite, this.whiteboardNotes);
    return instances.map((inst) =>
      inst.sprite === entry.sprite ? { ...inst, sprite: board } : inst,
    );
  }

  /** Swap each double bookshelf's art for the memory bookshelf. */
  private withMemoryShelves(instances: FurnitureInstance[]): FurnitureInstance[] {
    const entry = getCatalogEntry(MEMORY_SHELF_TYPE);
    if (!entry) return instances;
    const spots = new Map<string, string>();
    for (const item of this.layout.furniture) {
      if (item.type === MEMORY_SHELF_TYPE) {
        spots.set(`${item.col * TILE_SIZE},${item.row * TILE_SIZE}`, item.uid);
      }
    }
    if (spots.size === 0) return instances;
    return instances.map((inst) => {
      if (inst.sprite !== entry.sprite) return inst;
      const uid = spots.get(`${inst.x},${inst.y}`);
      if (uid === undefined) return inst;
      return { ...inst, sprite: memoryShelfSprite(this.memoryCount, this.litShelves.has(uid)) };
    });
  }

  private pcInstances(lit: ReadonlySet<string>): FurnitureInstance[] {
    if (lit.size === 0) return layoutToFurnitureInstances(this.layout.furniture);

    // Build modified furniture list with auto-state and animation applied
    const animFrame = Math.floor(this.furnitureAnimTimer / FURNITURE_ANIM_INTERVAL_SEC);
    const modifiedFurniture: PlacedFurniture[] = this.layout.furniture.map((item) => {
      if (!lit.has(item.uid)) return item;
      let onType = getOnStateType(item.type);
      if (onType === item.type) return item;
      // Check if the on-state type has animation frames
      const frames = getAnimationFrames(onType);
      if (frames && frames.length > 1) onType = frames[animFrame % frames.length];
      return { ...item, type: onType };
    });

    return layoutToFurnitureInstances(modifiedFurniture);
  }

  setAgentTool(id: number, tool: string | null): void {
    const ch = this.characters.get(id);
    if (ch) {
      ch.currentTool = tool;
    }
  }

  showPermissionBubble(id: number): void {
    const ch = this.characters.get(id);
    if (ch) {
      ch.bubbleType = 'permission';
      ch.bubbleTimer = 0;
    }
  }

  clearPermissionBubble(id: number): void {
    const ch = this.characters.get(id);
    if (ch && ch.bubbleType === 'permission') {
      ch.bubbleType = null;
      ch.bubbleTimer = 0;
    }
  }

  showWaitingBubble(id: number, awaitingInput = false): void {
    const ch = this.characters.get(id);
    if (ch) {
      ch.bubbleType = 'waiting';
      ch.waitingAwaitingInput = awaitingInput;
      ch.bubbleTimer = WAITING_BUBBLE_DURATION_SEC;
    }
  }

  /** Dismiss bubble on click — permission: instant, waiting: quick fade */
  dismissBubble(id: number): void {
    const ch = this.characters.get(id);
    if (!ch || !ch.bubbleType) return;
    if (ch.bubbleType === 'permission') {
      ch.bubbleType = null;
      ch.bubbleTimer = 0;
    } else if (ch.bubbleType === 'waiting') {
      // Trigger immediate fade (0.3s remaining)
      ch.bubbleTimer = Math.min(ch.bubbleTimer, DISMISS_BUBBLE_FAST_FADE_SEC);
    }
  }

  // ── Pets ──────────────────────────────────────────────────────

  /**
   * Add a pet to the live runtime. Spawns at a uniformly-random walkable tile.
   * Mirror in `this.layout.pets` so debounced saveLayout serialises the roster.
   * Bounds-checks petType against the loaded sprite count to defend against stale layouts.
   */
  addPet(placedPet: PlacedPet): void {
    // Defensive guards (upstream 5e6c0a0)
    if (
      typeof placedPet.id !== 'string' ||
      placedPet.id.length === 0 ||
      placedPet.id.length > MAX_PET_ID_LENGTH
    ) {
      return;
    }
    if (
      !Number.isInteger(placedPet.petType) ||
      placedPet.petType < 0 ||
      placedPet.petType >= getPetCount()
    ) {
      return;
    }
    if (this.pets.some((p) => p.id === placedPet.id)) return; // de-dupe
    if (this.walkableTiles.length === 0) return; // no spawn space — silently drop

    const spawn = this.walkableTiles[Math.floor(Math.random() * this.walkableTiles.length)];
    const pet = createPet(placedPet.id, placedPet.petType, spawn.col, spawn.row);
    pet.name = getPetName(placedPet.petType);
    this.pets.push(pet);
    this.syncLayoutPets();
  }

  /** Remove a pet by id. Idempotent. */
  removePet(id: string): void {
    const before = this.pets.length;
    this.pets = this.pets.filter((p) => p.id !== id);
    if (this.pets.length !== before) {
      this.syncLayoutPets();
    }
  }

  /** Shallow snapshot for external consumers (renderer, hooks). */
  getPets(): Pet[] {
    return this.pets.slice();
  }

  /** Unique petType values currently placed. Used by the Pets toolbar to mark active rows. */
  getActivePetTypes(): number[] {
    const seen = new Set<number>();
    for (const p of this.pets) seen.add(p.petType);
    return Array.from(seen);
  }

  /**
   * Hit-test pets at a pixel world position. Sorts back-to-front (largest y wins on tie)
   * so the visually-frontmost pet receives the click.
   * Returns the pet id or null.
   */
  getPetAt(worldX: number, worldY: number): string | null {
    const ordered = this.pets.slice().sort((a, b) => b.y - a.y);
    for (const pet of ordered) {
      const left = pet.x - PET_HIT_HALF_WIDTH;
      const right = pet.x + PET_HIT_HALF_WIDTH;
      const top = pet.y - PET_HIT_HEIGHT;
      const bottom = pet.y;
      if (worldX >= left && worldX <= right && worldY >= top && worldY <= bottom) {
        return pet.id;
      }
    }
    return null;
  }

  /** Show the heart bubble on a pet for WAITING_BUBBLE_DURATION_SEC. */
  showPetBubble(petId: string): void {
    const pet = this.pets.find((p) => p.id === petId);
    if (!pet) return;
    pet.bubbleType = 'heart';
    pet.bubbleTimer = WAITING_BUBBLE_DURATION_SEC;
  }

  /** Dismiss the heart bubble on click; collapses timer to a fast fade. */
  dismissPetBubble(petId: string): void {
    const pet = this.pets.find((p) => p.id === petId);
    if (!pet || !pet.bubbleType) return;
    pet.bubbleTimer = Math.min(pet.bubbleTimer, DISMISS_BUBBLE_FAST_FADE_SEC);
  }

  /**
   * Reconcile `this.pets` to match the layout's placed-pet roster.
   * - Pets in layout but not in runtime → spawn via addPet().
   * - Pets in runtime but not in layout → remove.
   * - Pets in both → keep existing runtime state (position, FSM).
   *
   * Called from constructor and rebuildFromLayout. Always runs AFTER walkableTiles
   * is populated.
   */
  private rebuildPetsFromLayout(layout: OfficeLayout): void {
    const placed = layout.pets ?? [];
    const placedIds = new Set(placed.map((p) => p.id));

    // 1. Remove pets no longer in layout
    this.pets = this.pets.filter((p) => placedIds.has(p.id));

    // 2. Add pets that exist in layout but not in runtime
    const existingIds = new Set(this.pets.map((p) => p.id));
    for (const p of placed) {
      if (existingIds.has(p.id)) continue;
      this.addPet(p); // pushes onto this.pets, calls syncLayoutPets()
    }
    // syncLayoutPets() inside addPet keeps this.layout.pets coherent; one final
    // sync handles the removal-only branch where addPet was never called.
    this.syncLayoutPets();
  }

  /**
   * Re-export the current pet roster into `this.layout.pets`. Called only from
   * mutating methods (addPet / removePet / rebuildPetsFromLayout) — NEVER from
   * getLayout(), which runs on every render frame.
   */
  private syncLayoutPets(): void {
    this.layout.pets = this.pets.map((p) => ({ id: p.id, petType: p.petType }));
  }

  setTeamInfo(
    id: number,
    teamName?: string,
    agentName?: string,
    isTeamLead?: boolean,
    leadAgentId?: number,
    teamUsesTmux?: boolean,
  ): void {
    const ch = this.characters.get(id);
    if (!ch) return;
    const wasUnlinked = ch.leadAgentId === undefined;
    ch.teamName = teamName;
    ch.agentName = agentName;
    ch.isTeamLead = isTeamLead;
    ch.leadAgentId = leadAgentId;
    if (teamUsesTmux !== undefined) {
      ch.teamUsesTmux = teamUsesTmux;
    }
    // A teammate is not a headless agent: clicking it focuses its lead's terminal.
    // Adopted sessions are marked headless at creation and only later discovered
    // to be teammates, so drop the mark once the link lands.
    if (leadAgentId !== undefined) {
      ch.isHeadless = false;
    }
    // A teammate discovered only after its plain external session was adopted is
    // linked here, not at creation, so it never went through the seat-next-to-lead
    // path addAgent runs for inline teammates. Cluster it now, once, on first link.
    if (wasUnlinked && leadAgentId !== undefined && !isTeamLead) {
      this.reseatNextToLead(id, leadAgentId);
    }
  }

  /** Mark an agent as headless (adopted, no terminal to focus). */
  setHeadless(id: number, headless: boolean): void {
    const ch = this.characters.get(id);
    if (!ch) return;
    ch.isHeadless = headless;
  }

  setAgentContext(id: number, contextTokens: number, maxContextTokens: number): void {
    const ch = this.characters.get(id);
    if (!ch || contextUsedShare(contextTokens, maxContextTokens) === null) return;
    ch.contextTokens = contextTokens;
    ch.maxContextTokens = maxContextTokens;
    ch.contextReported = true;
  }

  update(dt: number): void {
    // Furniture animation cycling
    const prevFrame = Math.floor(this.furnitureAnimTimer / FURNITURE_ANIM_INTERVAL_SEC);
    this.furnitureAnimTimer += dt;
    const newFrame = Math.floor(this.furnitureAnimTimer / FURNITURE_ANIM_INTERVAL_SEC);
    if (newFrame !== prevFrame) {
      this.rebuildFurnitureInstances();
    }

    // The greeter materializes and dematerializes like anyone else, but runs
    // no FSM — it stands where it spawned for as long as the ask is up.
    if (this.greeter) tickBlink(this.greeter, dt, false);
    if (this.greeter && advanceMatrixEffect(this.greeter, dt) === 'despawned') {
      this.greeter = null;
    }

    const toDelete: number[] = [];
    for (const ch of this.characters.values()) {
      tickBlink(ch, dt, ch.state === CharacterState.TYPE);
      if (ch.saying && (ch.sayingSec = (ch.sayingSec ?? 0) - dt) <= 0) ch.saying = null;
      const effect = advanceMatrixEffect(ch, dt);
      if (effect !== 'none') {
        if (effect === 'despawned') toDelete.push(ch.id);
        continue; // skip normal FSM while the effect is (or just was) active
      }

      if (ch.id === this.heldAgentId) {
        // Held: dangle at the pointer, legs kicking
        ch.frameTimer += dt;
        if (ch.frameTimer >= CHARACTER_HELD_FRAME_SEC) {
          ch.frameTimer -= CHARACTER_HELD_FRAME_SEC;
          ch.frame = (ch.frame + 1) % 4;
        }
        continue;
      }

      if (ch.isSubagent) {
        const lead = ch.parentAgentId !== null ? this.characters.get(ch.parentAgentId) : undefined;
        // Helpers gather around the lead's seat, not the lead: an idle lead
        // wanders, and its helpers should not trail it around the office.
        const home = anchorTile(lead, this.seats) ?? null;
        updateHelper(
          ch,
          dt,
          home,
          this.helperFacing(lead),
          () => (home ? this.helperSpot(ch, home) : null),
          this.tileMap,
          this.blockedTiles,
        );
      } else {
        // Temporarily unblock own seat so character can pathfind to it
        this.withOwnSeatUnblocked(ch, () =>
          updateCharacter(
            ch,
            dt,
            this.walkableTiles,
            this.seats,
            this.tileMap,
            this.blockedTiles,
            (c) => this.loungeSpot(c),
          ),
        );
      }

      // Tick bubble timer for waiting bubbles
      if (ch.bubbleType === 'waiting') {
        ch.bubbleTimer -= dt;
        if (ch.bubbleTimer <= 0) {
          ch.bubbleType = null;
          ch.bubbleTimer = 0;
        }
      }
    }
    // Remove characters that finished despawn
    for (const id of toDelete) {
      this.characters.delete(id);
    }

    // A PC turns on when its agent sits down to work, not when the turn starts.
    this.updatePhoneLine();
    this.updateWindowWaiters();
    this.updateTalks(dt);
    this.leaveMeetingToWork();
    this.updateCoffee(dt);
    this.updateWorkClocks(dt);
    const lit = this.litWorkstations();
    const shelves = this.readingShelves();
    const notebooks = this.openNotebooks();
    if (
      !sameSet(lit, this.litPcs) ||
      !sameSet(shelves, this.litShelves) ||
      !sameSet(notebooks, this.shownNotebooks) ||
      this.phoneLook() !== this.shownPhone ||
      (this.hasWindow() &&
        windowLook(this.furnitureAnimTimer, this.copilotMail).key !== this.shownWindow)
    ) {
      this.rebuildFurnitureInstances(lit, shelves, notebooks);
    }

    // ── Pet FSM ────────────────────────────────────────────────
    for (const pet of this.pets) {
      updatePet(pet, dt, this.walkableTiles, this.characters, this.tileMap, this.blockedTiles);

      // Tick heart bubble timer (mirrors character waiting-bubble pattern)
      if (pet.bubbleType) {
        pet.bubbleTimer -= dt;
        if (pet.bubbleTimer <= 0) {
          pet.bubbleType = null;
          pet.bubbleTimer = 0;
        }
      }
    }
  }

  /** The `saveAgentSeats` payload: palette, hue and seat for every agent worth
   *  restoring. Sub-agents are excluded because they are derived state the
   *  runtime re-materializes, and the greeter never reaches here at all —
   *  it is not in `characters`. */
  getPersistableSeats(): Record<
    number,
    { palette: number; repeat: number; seatId: string | null }
  > {
    const seats: Record<number, { palette: number; repeat: number; seatId: string | null }> = {};
    for (const ch of this.characters.values()) {
      if (ch.isSubagent) continue;
      seats[ch.id] = { palette: ch.palette, repeat: ch.repeat, seatId: ch.seatId };
    }
    return seats;
  }

  /** Everything the renderer draws: the agents plus, while the first-run ask
   *  is up, the consent greeter. This is the ONE place the greeter joins the
   *  agents — every other consumer reads `characters` and gets agents only. */
  getCharacters(): Character[] {
    const chars = Array.from(this.characters.values());
    if (this.greeter) chars.push(this.greeter);
    return chars;
  }

  /** Get character at pixel position (for hit testing). Returns id or null.
   *  Agents only: clicks pass straight through the consent greeter, which is
   *  a prop, not something to select or follow. */
  getCharacterAt(worldX: number, worldY: number): number | null {
    const chars = Array.from(this.characters.values()).sort((a, b) => b.y - a.y);
    for (const ch of chars) {
      // Skip characters that are despawning
      if (ch.matrixEffect === 'despawn') continue;
      // Character sprite is 16x24, anchored bottom-center
      // Apply sitting offset to match visual position
      const sittingOffset = isSitting(ch) ? CHARACTER_SITTING_OFFSET_PX : 0;
      const anchorY = ch.y + sittingOffset;
      const left = ch.x - CHARACTER_HIT_HALF_WIDTH;
      const right = ch.x + CHARACTER_HIT_HALF_WIDTH;
      const top = anchorY - CHARACTER_HIT_HEIGHT;
      const bottom = anchorY;
      if (worldX >= left && worldX <= right && worldY >= top && worldY <= bottom) {
        return ch.id;
      }
    }
    return null;
  }
}

/** The memory bookshelf's furniture type: every one in the office shows the agents' memory. */
const MEMORY_SHELF_TYPE = 'DOUBLE_BOOKSHELF';

/** Bookshelves agents walk to for their memory (any size). */
function isBookshelf(type: string): boolean {
  return type.includes('BOOKSHELF');
}

/** Coffees agents go to while compacting (any item whose type starts with it). */
const COFFEE_TYPE = 'COFFEE';
/** The whiteboard agents pin notes on for the user's other agent. */
const WHITEBOARD_TYPE = 'WHITEBOARD';
const GUESTBOOK_TYPE = 'GUESTBOOK';
const CALENDAR_TYPE = 'CALENDAR';
/** The phone furniture agents wait at for you. */
const PHONE_TYPE = 'PHONE';
/** How far up its column the phone looks for a free tile to answer it from. */
const PHONE_CALLER_REACH_TILES = 3;

interface Phone {
  uid: string;
  /** Where whoever answers stands */
  caller: { col: number; row: number };
  /** Top-left of the phone's art, in world pixels */
  x: number;
  y: number;
}

/** One memory file, as a book on the shelf. */
export interface MemoryBook {
  name: string;
  path: string;
}

const NOTEBOOK_TYPE = 'NOTEBOOK';
const WINDOW_TYPE = 'WINDOW';
/** Using a tool other than the talking ones (TALK_TOOLS): work, done at a
 *  computer. Thinking or writing a reply (no tool yet this turn) is not. */
function isWorking(ch: Character): boolean {
  return ch.isActive && !!ch.currentTool && !TALK_TOOLS.has(ch.currentTool);
}
const COPILOT_TYPE = 'COPILOT';
/** Each rotation of the Copilot bot and which way it faces. */
const COPILOT_VIEWS: Array<[string, TrayView]> = [
  [COPILOT_TYPE, 'front'],
  [`${COPILOT_TYPE}_BACK`, 'back'],
  [`${COPILOT_TYPE}_SIDE`, 'side'],
];
export type CopilotLight = 'idle' | 'working' | 'waiting' | 'stopped';
const OUTBOX_TYPE = 'OUTBOX';
/** The letter tray's rotations (the ":left" side shares the side art, mirrored when drawn). */
const OUTBOX_VIEWS: Array<[string, TrayView]> = [
  [OUTBOX_TYPE, 'front'],
  [`${OUTBOX_TYPE}_BACK`, 'back'],
  [`${OUTBOX_TYPE}_SIDE`, 'side'],
];
/** Any rotation of the letter tray. */
function isOutboxType(type: string): boolean {
  return type.startsWith(OUTBOX_TYPE);
}
/** A notebook belongs to an occupied seat at most this many tiles away. */
const NOTEBOOK_REACH_TILES = 2;
/** A table is a meeting table with at least this many chairs around it. */
const MEETING_MIN_CHAIRS = 3;

interface MeetingTable {
  uid: string;
  tiles: Set<string>;
  spots: Errand[];
  chairs: number;
}

/** On one of `tiles`, or right next to one (diagonals too). */
function nearTiles(t: { col: number; row: number }, tiles: Set<string>): boolean {
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) if (tiles.has(`${t.col + dc},${t.row + dr}`)) return true;
  }
  return false;
}
