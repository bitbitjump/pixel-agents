/**
 * The memory bookshelf: an agent reading or writing a memory file walks to a
 * bookshelf, stands there (not sitting) while the shelf lights up, and goes
 * back to its seat once the tool is done. The shelf shows one book per memory.
 */

import assert from 'node:assert/strict';

import { beforeAll, test } from 'vitest';

import { MEMORY_SHELF_COLORS, MEMORY_SHELF_MIN_SEC } from '../src/constants.js';
import { isSitting } from '../src/office/engine/characters.js';
import { OfficeState } from '../src/office/engine/officeState.js';
import type { LoadedAssetData } from '../src/office/layout/furnitureCatalog.js';
import { buildDynamicCatalog } from '../src/office/layout/furnitureCatalog.js';
import { memoryShelfSprite } from '../src/office/sprites/memoryShelf.js';
import { isMemoryStatus } from '../src/office/toolUtils.js';
import type { OfficeLayout } from '../src/office/types.js';
import { CharacterState, Direction, TileType } from '../src/office/types.js';

const SHELF = 'DOUBLE_BOOKSHELF';

beforeAll(() => {
  const entry = (
    id: string,
    category: LoadedAssetData['catalog'][number]['category'],
    w: number,
    h: number,
  ): LoadedAssetData['catalog'][number] => ({
    id,
    label: id,
    category,
    width: w * 16,
    height: h * 16,
    footprintW: w,
    footprintH: h,
    isDesk: false,
  });
  const fill = (w: number, h: number, c: string) =>
    Array.from({ length: h * 16 }, () => Array<string>(w * 16).fill(c));
  assert.ok(
    buildDynamicCatalog({
      catalog: [entry('TEST_CHAIR', 'chairs', 1, 1), entry(SHELF, 'storage', 2, 2)],
      sprites: { TEST_CHAIR: [['c']], [SHELF]: fill(2, 2, MEMORY_SHELF_COLORS.outline) },
    }),
  );
});

function layout(): OfficeLayout {
  const cols = 8;
  const rows = 8;
  return {
    version: 1,
    cols,
    rows,
    tiles: new Array<TileType>(cols * rows).fill(TileType.FLOOR_1),
    furniture: [
      { uid: 'chair', type: 'TEST_CHAIR', col: 1, row: 6 },
      { uid: 'shelf', type: SHELF, col: 4, row: 0 },
    ],
  };
}

function run(os: OfficeState, seconds: number): void {
  for (let t = 0; t < seconds; t += 1 / 30) os.update(1 / 30);
}

const shelfSprite = (os: OfficeState) => os.furniture.find((f) => f.x === 64 && f.y === 0)?.sprite;

test('memory statuses are told apart from other file tools', () => {
  assert.ok(isMemoryStatus('Reading memory pixel-agents-fork.md'));
  assert.ok(isMemoryStatus('Writing memory MEMORY.md'));
  assert.ok(!isMemoryStatus('Reading memoryShelf.ts'));
  assert.ok(!isMemoryStatus('Running: cat memory/x.md'));
});

test('an agent at its memory walks to the shelf, stands there, then goes back', () => {
  const os = new OfficeState(layout());
  os.addAgent(1, undefined, undefined, 'chair', true);
  os.setAgentActive(1, true);
  run(os, 1);
  const ch = os.characters.get(1)!;
  assert.equal(ch.tileRow, 6);

  os.startMemory(1);
  run(os, 4);
  assert.equal(ch.tileRow, 2, 'in front of the shelf');
  assert.ok(ch.tileCol === 4 || ch.tileCol === 5);
  assert.equal(ch.state, CharacterState.TYPE);
  assert.equal(ch.dir, Direction.UP);
  assert.equal(isSitting(ch), false, 'standing at the shelf');
  assert.equal(shelfSprite(os), memoryShelfSprite(0, true), 'the shelf lights up');

  os.endMemory(1);
  run(os, MEMORY_SHELF_MIN_SEC + 4);
  assert.deepEqual([ch.tileCol, ch.tileRow], [1, 6], 'back at its seat');
  assert.equal(isSitting(ch), true);
  assert.equal(shelfSprite(os), memoryShelfSprite(0, false));
});

test('the shelf shows one book per memory file', () => {
  const os = new OfficeState(layout());
  os.setMemoryCount(7);
  assert.equal(shelfSprite(os), memoryShelfSprite(7, false));
  assert.notEqual(memoryShelfSprite(7, false), memoryShelfSprite(6, false));
  assert.equal(os.bookshelfAt(70, 10), 'shelf');
  assert.equal(os.bookshelfAt(10, 100), null);
});

test('a book on the shelf names its memory', () => {
  const os = new OfficeState(layout());
  const books = [
    { name: 'first', path: '/m/first.md' },
    { name: 'second', path: '/m/second.md' },
  ];
  os.setMemoryCount(2, books);
  // The shelf stands at (4,0): the first book is at x 2-3 of its art, on the top shelf
  assert.equal(os.bookAt(4 * 16 + 2, 12)?.name, 'first');
  assert.equal(os.bookAt(4 * 16 + 5, 12)?.name, 'second');
  assert.equal(os.bookAt(4 * 16 + 20, 12), null, 'no book there');
});
