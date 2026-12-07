import {
  BIRD_COLORS,
  ERRAND_COLORS as C,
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
export const PHONE_SPRITE = inTile(grid(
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
));

/** The phone with its receiver lifted. */
export const PHONE_OFF_HOOK_SPRITE = inTile(grid(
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
));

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
 *  and the row of the tray's near lip (letters stand behind it). */
const TRAY_VIEWS: Record<TrayView, { letter: SpriteData; x0: number; y0: number; lip: number }> = {
  front: { letter: LETTER, x0: 3, y0: 7, lip: 10 },
  back: { letter: LETTER, x0: 3, y0: 9, lip: 12 },
  side: { letter: LETTER_SIDE, x0: 6, y0: 7, lip: 13 },
};
const trays = new WeakMap<SpriteData, Map<number, SpriteData>>();

/** The letter tray with the agents' calls in it, one letter each (stacked, at most OUTBOX_MAX_LETTERS). */
export function outboxSprite(base: SpriteData, letters: number, view: TrayView = 'front'): SpriteData {
  const n = Math.max(0, Math.min(letters, OUTBOX_MAX_LETTERS));
  if (n === 0) return base;
  let cache = trays.get(base);
  if (!cache) trays.set(base, (cache = new Map()));
  const hit = cache.get(n);
  if (hit) return hit;
  const { letter, x0: left, y0: top, lip } = TRAY_VIEWS[view];
  const out = base.map((row) => [...row]);
  for (let i = 0; i < n; i++) {
    const x0 = left + (i % 2);
    const y0 = top - 2 * i;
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
