import {
  BIRD_COLORS,
  CALENDAR_BADGE_COLORS,
  ERRAND_COLORS as C,
  GUESTBOOK_INK,
  GUESTBOOK_MAX_SIGNATURES,
  NOTEBOOK_COVER,
  OUTBOX_MAX_LETTERS,
  SWEAT_COLOR,
  SWEAT_COLOR_LIGHT,
  WHITEBOARD_MAX_NOTES,
} from '../../constants.js';
import type { SpriteData } from '../types.js';

/** Pixel art for the errands, drawn from character grids (`.` = clear). */
function grid(rows: string[], palette: Record<string, string>): SpriteData {
  return rows.map((r) => [...r].map((k) => (k === '.' ? '' : palette[k])));
}

const P = {
  o: C.outline,
  r: C.phone,
  d: C.phoneDark,
  l: C.phoneLight,
  w: C.dial,
  h: C.hat,
  k: C.hatDark,
  s: C.hatLight,
};

/** The phone's art sits in a 16×16 tile like the furniture PNGs: this far in. */
const PHONE_PAD_X = 3;
const PHONE_PAD_TOP = 7;
const TILE = 16;

function inTile(sprite: SpriteData): SpriteData {
  const out: SpriteData = Array.from({ length: TILE }, () => Array<string>(TILE).fill(''));
  sprite.forEach((row, y) => row.forEach((p, x) => (out[y + PHONE_PAD_TOP][x + PHONE_PAD_X] = p)));
  return out;
}

/** The red phone (the PHONE furniture's art), receiver on its cradle. */
export const PHONE_SPRITE = inTile(
  grid(
    [
      '.oooooooo.',
      'orllrrlllo',
      'oddooooddo',
      '.orrwwrro.',
      'orrwrrwrro',
      'oddddddddo',
      '.oooooooo.',
    ],
    P,
  ),
);

/** The phone with its receiver lifted. */
export const PHONE_OFF_HOOK_SPRITE = inTile(
  grid(
    [
      '..........',
      '..........',
      '.oo....oo.',
      '.orrwwrro.',
      'orrwrrwrro',
      'oddddddddo',
      '.oooooooo.',
    ],
    P,
  ),
);

/** The receiver held to the ear (3×8). */
export const RECEIVER_SPRITE = grid(['ooo', 'olr', 'ord', '.o.', '.o.', 'ooo', 'olr', 'ooo'], P);

/** A red hard hat (12×5). */
export const HARD_HAT_SPRITE = grid(
  ['...oooooo...', '..oshhhhko..', '.oshhhhhhko.', 'oooooooooooo', 'okkkkkkkkkko'],
  P,
);

const tops = new WeakMap<SpriteData, number>();

/** The first row of a sprite with a pixel in it (the top of a character's head). */
export function spriteTop(sprite: SpriteData): number {
  let top = tops.get(sprite);
  if (top === undefined) {
    top = sprite.findIndex((row) => row.some((p) => p !== ''));
    if (top < 0) top = 0;
    tops.set(sprite, top);
  }
  return top;
}

/** Where the sticky notes go on the whiteboard's art: two rows of four, 5 px apart. */
const NOTE_X0 = 6;
const NOTE_ROWS = [13, 17];
const NOTE_STEP = 5;
const NOTE_SIZE = 4;
const boards = new Map<string, SpriteData>();

/** The whiteboard with `notes` sticky notes pinned on it (one per waiting note). */
export function whiteboardSprite(base: SpriteData, notes: number): SpriteData {
  const n = Math.max(0, Math.min(notes, WHITEBOARD_MAX_NOTES));
  if (n === 0) return base;
  const key = `${n}`;
  const hit = boards.get(key);
  if (hit && hit.length === base.length) return hit;
  const out = base.map((row) => [...row]);
  const perRow = WHITEBOARD_MAX_NOTES / NOTE_ROWS.length;
  for (let i = 0; i < n; i++) {
    const x0 = NOTE_X0 + (i % perRow) * NOTE_STEP;
    const y0 = NOTE_ROWS[Math.floor(i / perRow)];
    for (let y = 0; y < NOTE_SIZE; y++) {
      for (let x = 0; x < NOTE_SIZE; x++) {
        if (out[y0 + y]?.[x0 + x] === undefined) continue;
        out[y0 + y][x0 + x] = y === NOTE_SIZE - 1 ? C.noteDark : C.note;
      }
    }
    if (out[y0]?.[x0 + 1] !== undefined) out[y0][x0 + 1] = C.pin;
  }
  boards.set(key, out);
  return out;
}

/** A sweat drop (2×3). */
export const SWEAT_SPRITE: SpriteData = [
  ['', SWEAT_COLOR_LIGHT],
  [SWEAT_COLOR, SWEAT_COLOR_LIGHT],
  [SWEAT_COLOR, SWEAT_COLOR],
];

/** A letter in the tray (10×4): the envelope, its flap and a red seal. */
const LETTER = grid(['eeeeeeeeee', 'efwwwwwwfe', 'ewffssffwe', 'eeeeeeeeee'], {
  e: BIRD_COLORS.letterEdge,
  w: BIRD_COLORS.letter,
  f: BIRD_COLORS.letterEdge,
  s: BIRD_COLORS.seal,
});
/** A letter seen in a sideways tray (4×6): the envelope stood on end. */
const LETTER_SIDE = grid(['eeee', 'ewfe', 'ewse', 'ewse', 'efwe', 'eeee'], {
  e: BIRD_COLORS.letterEdge,
  w: BIRD_COLORS.letter,
  f: BIRD_COLORS.letterEdge,
  s: BIRD_COLORS.seal,
});
/** Which way a letter tray is turned. */
export type TrayView = 'front' | 'back' | 'side';
/** Where the letters go per view: the letter art, its first column and row,
 *  the row of the tray's near lip (letters stand behind it), and how far
 *  every other letter leans sideways. Each letter stands one row above the last. */
const TRAY_VIEWS: Record<
  TrayView,
  { letter: SpriteData; x0: number; y0: number; lip: number; dx: number }
> = {
  front: { letter: LETTER, x0: 3, y0: 2, lip: 6, dx: 1 },
  back: { letter: LETTER, x0: 3, y0: 1, lip: 4, dx: 1 },
  side: { letter: LETTER_SIDE, x0: 6, y0: 2, lip: 7, dx: 0 },
};
const trays = new WeakMap<SpriteData, Map<number, SpriteData>>();

/** The letter tray with the agents' calls in it, one letter each (stacked, at most OUTBOX_MAX_LETTERS). */
export function outboxSprite(
  base: SpriteData,
  letters: number,
  view: TrayView = 'front',
): SpriteData {
  const n = Math.max(0, Math.min(letters, OUTBOX_MAX_LETTERS));
  if (n === 0) return base;
  let cache = trays.get(base);
  if (!cache) trays.set(base, (cache = new Map()));
  const hit = cache.get(n);
  if (hit) return hit;
  const { letter, x0: left, y0: top, lip, dx } = TRAY_VIEWS[view];
  const out = base.map((row) => [...row]);
  for (let i = 0; i < n; i++) {
    const x0 = left + dx * (i % 2);
    const y0 = top - i;
    letter.forEach((row, y) =>
      row.forEach((c, x) => {
        const py = y0 + y;
        if (c && py >= 0 && py < lip && out[py]?.[x0 + x] !== undefined) out[py][x0 + x] = c;
      }),
    );
  }
  cache.set(n, out);
  return out;
}

const books = new WeakMap<SpriteData, SpriteData>();

/** A notebook shut: half its open size (the pages folded onto each other, along
 *  the longer side), the cover up, a bookmark ribbon, the spine on the fold. */
export function closedNotebookSprite(open: SpriteData): SpriteData {
  const hit = books.get(open);
  if (hit) return hit;
  let top = Infinity;
  let bottom = -1;
  let left = Infinity;
  let right = -1;
  open.forEach((row, y) =>
    row.forEach((c, x) => {
      if (!c) return;
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      left = Math.min(left, x);
      right = Math.max(right, x);
    }),
  );
  const out = open.map((row) => row.map(() => ''));
  if (bottom < 0) return open;
  const wide = right - left >= bottom - top;
  // Folded across the long side; it stays where it lay, on the same bottom row
  const w = wide ? Math.ceil((right - left + 1) / 2) : right - left + 1;
  const h = wide ? bottom - top + 1 : Math.ceil((bottom - top + 1) / 2);
  const x0 = wide ? left + Math.floor((right - left + 1 - w) / 2) : left;
  const y0 = bottom - h + 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const edge = x === 0 || y === 0 || x === w - 1 || y === h - 1;
      const spine = wide ? x === 1 : y === h - 2;
      out[y0 + y][x0 + x] = edge
        ? NOTEBOOK_COVER.outline
        : spine
          ? NOTEBOOK_COVER.spine
          : NOTEBOOK_COVER.cover;
    }
  }
  // The ribbon: down the cover near its far edge
  const rx = x0 + w - 3;
  for (let y = 1; y < Math.min(3, h - 1); y++) out[y0 + y][rx] = NOTEBOOK_COVER.ribbon;
  books.set(open, out);
  return out;
}

const noted = new WeakMap<SpriteData, SpriteData>();

/** An open notebook with a sticky note on its corner: a conclusion to read. */
export function notedNotebookSprite(open: SpriteData): SpriteData {
  const hit = noted.get(open);
  if (hit) return hit;
  const out = open.map((row) => [...row]);
  // The note sits at the top right of the art, overhanging it a little
  let top = -1;
  let right = -1;
  open.forEach((row, y) =>
    row.forEach((c, x) => {
      if (!c) return;
      if (top < 0) top = y;
      right = Math.max(right, x);
    }),
  );
  if (top < 0) return open;
  const x0 = Math.min(right - 2, (out[0]?.length ?? TILE) - NOTE_SIZE);
  const y0 = Math.max(0, top - 2);
  for (let y = 0; y < NOTE_SIZE; y++) {
    for (let x = 0; x < NOTE_SIZE; x++) {
      if (out[y0 + y]?.[x0 + x] === undefined) continue;
      out[y0 + y][x0 + x] = y === NOTE_SIZE - 1 ? C.noteDark : C.note;
    }
  }
  if (out[y0]?.[x0 + 1] !== undefined) out[y0][x0 + 1] = C.pin;
  noted.set(open, out);
  return out;
}

/** Where the Copilot bot's lights are, per view: the antenna tip, and the eyes
 *  where the view shows them. */
const BOT_LIGHTS: Record<TrayView, Array<[number, number]>> = {
  front: [
    [7, 0],
    [8, 0],
    [6, 5],
    [6, 6],
    [9, 5],
    [9, 6],
  ],
  back: [
    [7, 0],
    [8, 0],
  ],
  side: [
    [7, 0],
    [8, 0],
    [9, 5],
    [9, 6],
  ],
};
const bots = new WeakMap<SpriteData, Map<string, SpriteData>>();

/** The Copilot bot with its lights in a colour (off: the art as drawn). */
export function copilotSprite(
  base: SpriteData,
  color: string | null,
  view: TrayView = 'front',
): SpriteData {
  if (!color) return base;
  let cache = bots.get(base);
  if (!cache) bots.set(base, (cache = new Map()));
  const hit = cache.get(`${view}:${color}`);
  if (hit) return hit;
  const out = base.map((row) => [...row]);
  for (const [x, y] of BOT_LIGHTS[view]) if (out[y]?.[x]) out[y][x] = color;
  cache.set(`${view}:${color}`, out);
  return out;
}

/** The guest book's ruled lines: [row, first column, last column], left page then right. */
const GUESTBOOK_LINES: Array<[number, number, number]> = [
  [7, 3, 6],
  [9, 3, 6],
  [11, 3, 6],
  [7, 10, 12],
  [9, 10, 12],
  [11, 10, 12],
];
const guestbooks = new WeakMap<SpriteData, Map<number, SpriteData>>();

/** The guest book signed once for each machine's chat the office remembers. */
export function guestbookSprite(base: SpriteData, guests: number): SpriteData {
  const n = Math.max(0, Math.min(guests, GUESTBOOK_MAX_SIGNATURES, GUESTBOOK_LINES.length));
  if (n === 0) return base;
  let cache = guestbooks.get(base);
  if (!cache) guestbooks.set(base, (cache = new Map()));
  const hit = cache.get(n);
  if (hit) return hit;
  const out = base.map((row) => [...row]);
  for (const [row, from, to] of GUESTBOOK_LINES.slice(0, n)) {
    // A scrawl: up and down along the line (the line itself gives way where it goes up)
    for (let x = from; x <= to; x++) {
      if ((x - from) % 2 === 0) {
        if (out[row]?.[x] !== undefined) out[row][x] = GUESTBOOK_INK;
      } else if (out[row - 1]?.[x] !== undefined) {
        out[row - 1][x] = GUESTBOOK_INK;
        out[row][x] = out[row + 1]?.[x] ?? out[row][x];
      }
    }
  }
  cache.set(n, out);
  return out;
}

/** A 3×3 badge on the calendar's corner: [top-left column, top row]. */
const CALENDAR_PENDING_AT: [number, number] = [11, 11];
const CALENDAR_RUNNING_AT: [number, number] = [2, 11];
const calendars = new WeakMap<SpriteData, Map<string, SpriteData>>();

/** The wall calendar with a red dot while questions wait for the user, and an
 *  amber one while the schedule is being updated. */
export function calendarSprite(base: SpriteData, pending: boolean, running: boolean): SpriteData {
  if (!pending && !running) return base;
  const key = `${pending}:${running}`;
  let cache = calendars.get(base);
  if (!cache) calendars.set(base, (cache = new Map()));
  const hit = cache.get(key);
  if (hit) return hit;
  const out = base.map((row) => [...row]);
  const badge = ([x0, y0]: [number, number], color: string, light: string) => {
    for (let y = y0; y < y0 + 3; y++)
      for (let x = x0; x < x0 + 3; x++) if (out[y]?.[x] !== undefined) out[y][x] = color;
    if (out[y0]?.[x0] !== undefined) out[y0][x0] = light;
  };
  if (running)
    badge(CALENDAR_RUNNING_AT, CALENDAR_BADGE_COLORS.running, CALENDAR_BADGE_COLORS.runningLight);
  if (pending)
    badge(CALENDAR_PENDING_AT, CALENDAR_BADGE_COLORS.pending, CALENDAR_BADGE_COLORS.pendingLight);
  cache.set(key, out);
  return out;
}
