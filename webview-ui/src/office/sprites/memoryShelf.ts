import {
  MEMORY_SHELF_COLORS as C,
  MEMORY_SHELF_LYING_BOOKS,
  MEMORY_SHELF_STANDING_BOOKS,
} from '../../constants.js';
import type { SpriteData } from '../types.js';

/**
 * The memory bookshelf, drawn here instead of from a PNG: one book per memory
 * file, filling the two shelves left to right (top shelf first), then lying in
 * piles on top. While an agent stands at it reading or writing its memory, the
 * back of the shelf lights up. Same size and footprint as the double bookshelf
 * (32×32, the bottom 8 rows empty: that row of the footprint is the wall).
 */

const W = 32;
const H = 32;
const TOP = 6; // first drawn row
const BOTTOM = 23; // last drawn row
/** Each shelf's inside rows (top, bottom) */
const SHELVES: Array<[number, number]> = [
  [8, 13],
  [16, 21],
];
const SLOT_X0 = 2;
const SLOT_STEP = 3; // 2 px book + 1 px gap
const SLOTS_PER_SHELF = MEMORY_SHELF_STANDING_BOOKS / SHELVES.length;
/** Book heights, a repeating pattern so the row looks hand-placed */
const BOOK_HEIGHTS = [5, 6, 4, 6, 5, 4, 6, 5, 6];

const cache = new Map<string, SpriteData>();

export function memoryShelfSprite(books: number, lit: boolean): SpriteData {
  const n = Math.max(0, Math.min(books, MEMORY_SHELF_STANDING_BOOKS + MEMORY_SHELF_LYING_BOOKS));
  const key = `${n}:${lit ? 1 : 0}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const px: string[][] = Array.from({ length: H }, () => Array<string>(W).fill(''));
  const set = (x: number, y: number, c: string) => {
    if (x >= 0 && x < W && y >= 0 && y < H) px[y][x] = c;
  };

  // Case: outline, wood sides and top, back panel behind the books
  for (let y = TOP; y <= BOTTOM; y++) {
    for (let x = 0; x < W; x++) {
      const edge = x === 0 || x === W - 1 || y === TOP || y === BOTTOM;
      set(x, y, edge ? C.outline : x === 1 || y === TOP + 1 ? C.woodLight : C.wood);
    }
  }
  for (const [y0, y1] of SHELVES) {
    for (let y = y0; y <= y1; y++) {
      for (let x = 2; x < W - 2; x++) set(x, y, lit ? C.backLit : C.back);
    }
    // The board under the shelf: light front edge, dark shadow under it
    for (let x = 1; x < W - 1; x++) {
      set(x, y1 + 1, C.woodLight);
      if (y1 + 2 < BOTTOM) set(x, y1 + 2, C.woodDark);
    }
  }

  // Standing books
  const standing = Math.min(n, MEMORY_SHELF_STANDING_BOOKS);
  for (let i = 0; i < standing; i++) {
    const [y0, y1] = SHELVES[Math.floor(i / SLOTS_PER_SHELF)];
    const slot = i % SLOTS_PER_SHELF;
    const x = SLOT_X0 + slot * SLOT_STEP;
    const h = Math.min(BOOK_HEIGHTS[(i * 7) % BOOK_HEIGHTS.length], y1 - y0 + 1);
    const [cover, band] = C.books[(i * 5 + 1) % C.books.length];
    for (let y = y1 - h + 1; y <= y1; y++) {
      set(x, y, cover);
      set(x + 1, y, cover);
    }
    set(x, y1 - h + 2, band);
    set(x + 1, y1 - h + 2, band);
    if (lit) set(x, y1 - h + 1, C.glow);
  }

  // Lying books: two piles on top of the case
  const lying = n - standing;
  for (let i = 0; i < lying; i++) {
    const pile = i % 2;
    const level = Math.floor(i / 2);
    const x0 = pile === 0 ? 4 : 21;
    const y = TOP - 1 - level * 2;
    const [cover, band] = C.books[(i + Math.floor(i / 2) * 3 + 2) % C.books.length];
    for (let x = x0; x < x0 + 7; x++) {
      set(x, y, cover);
      set(x, y - 1, x === x0 ? C.outline : band);
    }
  }

  if (lit) {
    // A little sparkle over the shelf
    set(15, 2, C.glow);
    set(14, 3, C.glow);
    set(16, 3, C.glow);
    set(15, 4, C.glow);
  }

  cache.set(key, px);
  return px;
}

/** Which book (its index, as filled above) is at a pixel of the shelf's art, if any. */
export function bookAt(localX: number, localY: number, books: number): number | null {
  const n = Math.max(0, Math.min(books, MEMORY_SHELF_STANDING_BOOKS + MEMORY_SHELF_LYING_BOOKS));
  const standing = Math.min(n, MEMORY_SHELF_STANDING_BOOKS);
  for (let i = 0; i < standing; i++) {
    const [y0, y1] = SHELVES[Math.floor(i / SLOTS_PER_SHELF)];
    const x = SLOT_X0 + (i % SLOTS_PER_SHELF) * SLOT_STEP;
    const h = Math.min(BOOK_HEIGHTS[(i * 7) % BOOK_HEIGHTS.length], y1 - y0 + 1);
    // The gap beside a book counts as the book: easier to point at
    if (localX >= x && localX < x + SLOT_STEP && localY >= y1 - h + 1 && localY <= y1) return i;
  }
  for (let i = 0; i < n - standing; i++) {
    const x0 = i % 2 === 0 ? 4 : 21;
    const y = TOP - 1 - Math.floor(i / 2) * 2;
    if (localX >= x0 && localX < x0 + 7 && (localY === y || localY === y - 1)) return standing + i;
  }
  return null;
}
