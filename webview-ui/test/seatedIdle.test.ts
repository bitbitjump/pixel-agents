/**
 * An agent resting in its chair (its turn over, or back from wandering) shows the seated
 * frame, not the typing animation. Helpers have no chair and keep typing through the gaps
 * between their tools.
 *
 * Run with: npm test
 */

import assert from 'node:assert/strict';

import { beforeAll, test } from 'vitest';

import { createCharacter, getCharacterSprite } from '../src/office/engine/characters.js';
import { restoreAgent } from '../src/office/engine/existingAgents.js';
import { OfficeState } from '../src/office/engine/officeState.js';
import type { LoadedAssetData } from '../src/office/layout/furnitureCatalog.js';
import { buildDynamicCatalog } from '../src/office/layout/furnitureCatalog.js';
import type { CharacterSprites } from '../src/office/sprites/spriteData.js';
import type { OfficeLayout, SpriteData } from '../src/office/types.js';
import { CharacterState, Direction, TileType } from '../src/office/types.js';

beforeAll(() => {
  const chair: LoadedAssetData['catalog'][number] = {
    id: 'TEST_CHAIR',
    label: 'chair',
    category: 'chairs',
    width: 16,
    height: 16,
    footprintW: 1,
    footprintH: 1,
    isDesk: false,
  };
  assert.ok(buildDynamicCatalog({ catalog: [chair], sprites: { TEST_CHAIR: [['c']] } }));
});

function layoutWithChair(): OfficeLayout {
  const cols = 8;
  const rows = 6;
  return {
    version: 1,
    cols,
    rows,
    tiles: new Array<TileType>(cols * rows).fill(TileType.FLOOR_1),
    furniture: [{ uid: 'a', type: 'TEST_CHAIR', col: 1, row: 1 }],
  };
}

/** Run the office for `seconds` in 1/30 s frames. */
function run(os: OfficeState, seconds: number): void {
  for (let t = 0; t < seconds; t += 1 / 30) os.update(1 / 30);
}

const named = (name: string): SpriteData => [[name]];
const pair = (name: string): [SpriteData, SpriteData] => [named(`${name}1`), named(`${name}2`)];
const each = <T>(make: (dir: string) => T) =>
  Object.fromEntries(Object.values(Direction).map((d) => [d, make(String(d))])) as Record<
    Direction,
    T
  >;
const sprites: CharacterSprites = {
  walk: each((d) => [named(`walk${d}`), named(`walk${d}`), named(`walk${d}`), named(`walk${d}`)]),
  typing: each((d) => pair(`type${d}`)),
  reading: each((d) => pair(`read${d}`)),
  seated: each((d) => named(`seated${d}`)),
};

test('a seated agent types while active and rests in the seated frame when not', () => {
  const ch = createCharacter(1, 0, null, null);
  ch.state = CharacterState.TYPE;
  ch.dir = Direction.UP;
  assert.equal(getCharacterSprite(ch, sprites), sprites.typing[Direction.UP][0]);
  ch.currentTool = null;
  ch.isActive = false;
  assert.equal(getCharacterSprite(ch, sprites), sprites.seated[Direction.UP]);
  ch.dir = Direction.LEFT;
  assert.equal(getCharacterSprite(ch, sprites), sprites.seated[Direction.LEFT]);
});

test('an idle helper between tools keeps typing', () => {
  const ch = createCharacter(-1, 0, null, null);
  ch.isSubagent = true;
  ch.state = CharacterState.TYPE;
  ch.isActive = false;
  assert.equal(getCharacterSprite(ch, sprites), sprites.typing[Direction.DOWN][0]);
});

test('a restored idle agent gets up from its computer; work sits it back down', () => {
  // Only work keeps an agent at its computer: a restored agent the replay
  // doesn't call busy stands up and wanders off.
  const os = new OfficeState(layoutWithChair());
  restoreAgent(os, { id: 1, seatId: 'a' });
  const ch = os.characters.get(1)!;
  run(os, 1);
  assert.equal(ch.isActive, false);
  assert.notEqual(ch.state, CharacterState.TYPE, 'not at its computer');

  os.setAgentActive(1, true);
  run(os, 5);
  assert.equal(ch.state, CharacterState.TYPE, 'back at its computer to work');
  assert.equal(getCharacterSprite(ch, sprites), sprites.typing[ch.dir][ch.frame % 2]);
});

test('an idle agent rests on a free seat with no computer, never its own', () => {
  const layout = layoutWithChair();
  layout.furniture.push({ uid: 'sofa', type: 'TEST_CHAIR', col: 5, row: 3 });
  const os = new OfficeState(layout);
  os.addAgent(1, undefined, undefined, 'a', true);
  const ch = os.characters.get(1)!;
  ch.isActive = false;
  ch.state = CharacterState.IDLE;
  ch.wanderCount = ch.wanderLimit;
  ch.wanderTimer = 0;
  let sat = false;
  for (let t = 0; t < 10 && !sat; t += 1 / 30) {
    os.update(1 / 30);
    sat = (ch.state as string) === CharacterState.TYPE && ch.loungeSeatId === 'sofa';
  }
  assert.ok(sat, 'sat down on the sofa');
  assert.equal(ch.tileCol, 5);
  assert.equal(ch.tileRow, 3);
  assert.equal(getCharacterSprite(ch, sprites), sprites.seated[ch.dir]);

  // work calls it back to its own seat
  os.setAgentActive(1, true);
  run(os, 5);
  assert.equal(ch.loungeSeatId ?? null, null);
  assert.equal(ch.state, CharacterState.TYPE);
  assert.equal(ch.tileCol, 1);
  assert.equal(ch.tileRow, 1);
});

test('a turn that ends stands the agent up', () => {
  const os = new OfficeState(layoutWithChair());
  os.addAgent(1, undefined, undefined, 'a', true);
  const ch = os.characters.get(1)!;
  os.setAgentActive(1, false);
  run(os, 0.1);
  assert.equal(ch.state, CharacterState.IDLE);
});

test('an agent put down beside another meets it; put down alone, it does not', () => {
  const layout = layoutWithChair();
  layout.furniture.push({ uid: 'b', type: 'TEST_CHAIR', col: 6, row: 4 });
  const os = new OfficeState(layout);
  os.addAgent(1, undefined, undefined, 'a', true);
  os.addAgent(2, undefined, undefined, 'b', true);
  const two = os.characters.get(2)!;
  two.isActive = false;

  // Put agent 2 right beside agent 1 (sitting at col 1, row 1)
  assert.ok(os.pickUp(2, 0, 0));
  os.moveHeld(2 * 16 + 8, 1 * 16 + 8 - 18);
  const met = os.drop();
  assert.equal(met?.nextToId, 1);
  assert.equal(two.dir, Direction.LEFT, 'turns to face the other');

  // Put it down far away: no meeting
  assert.ok(os.pickUp(2, 0, 0));
  os.moveHeld(6 * 16 + 8, 4 * 16 + 8 - 18);
  assert.equal(os.drop()?.nextToId, null);
});

test('an agent put down on one working at a walled-in desk still meets it', () => {
  // Agent 1 sits at col 1, row 1 walled in all round: the nearest free tile
  // to its chair is two tiles away
  const layout = layoutWithChair();
  for (const [c, r] of [
    [1, 0],
    [2, 0],
    [2, 1],
    [2, 2],
    [1, 2],
    [0, 0],
    [0, 1],
    [0, 2],
  ])
    layout.tiles[r * layout.cols + c] = TileType.WALL;
  layout.furniture.push({ uid: 'b', type: 'TEST_CHAIR', col: 6, row: 4 });
  const os = new OfficeState(layout);
  os.addAgent(1, undefined, undefined, 'a', true);
  os.addAgent(2, undefined, undefined, 'b', true);
  os.characters.get(2)!.isActive = false;

  assert.ok(os.pickUp(2, 0, 0));
  os.moveHeld(1 * 16 + 8, 1 * 16 + 8 - 18); // let go right on top of agent 1
  assert.equal(os.drop()?.nextToId, 1);
});

test('while carried, the agent it would meet is the one the drop meets', () => {
  const layout = layoutWithChair();
  layout.furniture.push({ uid: 'b', type: 'TEST_CHAIR', col: 6, row: 4 });
  const os = new OfficeState(layout);
  os.addAgent(1, undefined, undefined, 'a', true);
  os.addAgent(2, undefined, undefined, 'b', true);
  os.characters.get(2)!.isActive = false;

  assert.ok(os.pickUp(2, 0, 0));
  os.moveHeld(9 * 16 + 8, 8 * 16 + 8 - 18); // far from agent 1
  assert.equal(os.heldMeetTarget(), null);
  os.moveHeld(1 * 16 + 8, 1 * 16 + 8 - 18); // on top of agent 1
  assert.equal(os.heldMeetTarget(), 1);
  assert.equal(os.drop()?.nextToId, 1);
  assert.equal(os.heldMeetTarget(), null); // nothing carried any more
});

test('an agent seated on a sofa moves to a free computer seat when it starts work', () => {
  const pc: LoadedAssetData['catalog'][number] = {
    id: 'TEST_DESK',
    label: 'desk',
    category: 'desks',
    width: 16,
    height: 16,
    footprintW: 1,
    footprintH: 1,
    isDesk: true,
  };
  const monitor: LoadedAssetData['catalog'][number] = {
    id: 'TEST_PC',
    label: 'pc',
    category: 'electronics',
    width: 16,
    height: 16,
    footprintW: 1,
    footprintH: 1,
    isDesk: false,
    canPlaceOnSurfaces: true,
  };
  const chair: LoadedAssetData['catalog'][number] = {
    id: 'TEST_CHAIR',
    label: 'chair',
    category: 'chairs',
    width: 16,
    height: 16,
    footprintW: 1,
    footprintH: 1,
    isDesk: false,
  };
  assert.ok(
    buildDynamicCatalog({
      catalog: [chair, pc, monitor],
      sprites: { TEST_CHAIR: [['c']], TEST_DESK: [['d']], TEST_PC: [['p']] },
    }),
  );
  const layout = layoutWithChair(); // 'a' at (1,1): no desk, a sofa of sorts
  layout.furniture.push(
    { uid: 'work', type: 'TEST_CHAIR', col: 5, row: 4 },
    { uid: 'desk', type: 'TEST_DESK', col: 5, row: 3 },
    { uid: 'pc', type: 'TEST_PC', col: 5, row: 3 },
  );
  const os = new OfficeState(layout);
  assert.ok(os.seatWorkstations.has('work'), 'the chair at the desk works at the PC');
  os.addAgent(1, undefined, undefined, 'a', true);
  const ch = os.characters.get(1)!;
  os.setAgentActive(1, false);
  assert.equal(os.setAgentActive(1, true), true);
  assert.equal(ch.seatId, 'work');
  run(os, 5);
  assert.equal(ch.state, CharacterState.TYPE);
  assert.equal(ch.tileCol, 5);
  assert.equal(ch.tileRow, 4);
  assert.equal(os.setAgentActive(1, true), false, 'already at a computer');
});
