/**
 * Errands: agents waiting for the user go to the red phone (the first answers,
 * the rest queue behind); compacting agents go for a coffee; an agent whose
 * turn touches production wears a hard hat.
 */

import assert from 'node:assert/strict';

import { beforeAll, test } from 'vitest';

import {
  CALENDAR_BADGE_COLORS,
  COFFEE_MIN_SEC,
  COPILOT_LIGHT_COLORS,
  ERRAND_COLORS,
  GUESTBOOK_INK,
  GUESTBOOK_MAX_SIGNATURES,
  SAYING_SEC,
  SEND_MESSAGE_SAID,
} from '../src/constants.js';
import { getCharacterSprite, isSitting } from '../src/office/engine/characters.js';
import { OfficeState } from '../src/office/engine/officeState.js';
import type { LoadedAssetData } from '../src/office/layout/furnitureCatalog.js';
import { buildDynamicCatalog } from '../src/office/layout/furnitureCatalog.js';
import {
  calendarSprite,
  copilotSprite,
  guestbookSprite,
  PHONE_OFF_HOOK_SPRITE,
  PHONE_SPRITE,
} from '../src/office/sprites/errandSprites.js';
import type { CharacterSprites } from '../src/office/sprites/spriteData.js';
import type { OfficeLayout } from '../src/office/types.js';
import { Direction, TileType } from '../src/office/types.js';

type Entry = LoadedAssetData['catalog'][number];
const fill = (w: number, h: number) =>
  Array.from({ length: h * 16 }, () => Array<string>(w * 16).fill(ERRAND_COLORS.outline));

beforeAll(() => {
  const entry = (id: string, category: Entry['category'], w: number, h: number, extra = {}) =>
    ({
      id,
      label: id,
      category,
      width: w * 16,
      height: h * 16,
      footprintW: w,
      footprintH: h,
      isDesk: false,
      ...extra,
    }) as Entry;
  assert.ok(
    buildDynamicCatalog({
      catalog: [
        entry('TEST_CHAIR', 'chairs', 1, 1),
        entry('TEST_SOFA', 'chairs', 2, 1),
        entry('TEST_TABLE', 'desks', 2, 2, { isDesk: true, backgroundTiles: 1 }),
        entry('COFFEE', 'misc', 1, 1),
        entry('PHONE', 'electronics', 1, 1, { canPlaceOnSurfaces: true }),
        entry('WHITEBOARD', 'storage', 2, 2),
        entry('NOTEBOOK', 'electronics', 1, 1, { canPlaceOnSurfaces: true }),
        entry('OUTBOX', 'misc', 1, 1, { canPlaceOnSurfaces: true }),
        entry('OUTBOX_SIDE', 'misc', 1, 1, {
          canPlaceOnSurfaces: true,
          orientation: 'side',
          mirrorSide: true,
        }),
        entry('WINDOW', 'wall', 2, 2, { canPlaceOnWalls: true }),
      ],
      sprites: {
        TEST_CHAIR: [['c']],
        TEST_SOFA: fill(2, 1),
        TEST_TABLE: fill(2, 2),
        COFFEE: fill(1, 1),
        PHONE: PHONE_SPRITE,
        WHITEBOARD: fill(2, 2),
        NOTEBOOK: fill(1, 1),
        OUTBOX: Array.from({ length: 16 }, () => Array<string>(16).fill('')),
        OUTBOX_SIDE: Array.from({ length: 16 }, () => Array<string>(16).fill('')),
        WINDOW: fill(2, 2),
      },
    }),
  );
});

function layout(): OfficeLayout {
  const cols = 10;
  const rows = 10;
  return {
    version: 1,
    cols,
    rows,
    tiles: new Array<TileType>(cols * rows).fill(TileType.FLOOR_1),
    furniture: [
      { uid: 'c1', type: 'TEST_CHAIR', col: 0, row: 0 },
      { uid: 'c2', type: 'TEST_CHAIR', col: 2, row: 0 },
      { uid: 'table', type: 'TEST_TABLE', col: 7, row: 7 },
      { uid: 'coffee', type: 'COFFEE', col: 1, row: 8 },
      { uid: 'phone', type: 'PHONE', col: 7, row: 8 },
    ],
  };
}

function run(os: OfficeState, seconds: number): void {
  for (let t = 0; t < seconds; t += 1 / 30) os.update(1 / 30);
}

function office(): OfficeState {
  const os = new OfficeState(layout());
  os.addAgent(1, undefined, undefined, 'c1', true);
  os.addAgent(2, undefined, undefined, 'c2', true);
  os.setAgentActive(1, true);
  os.setAgentActive(2, true);
  run(os, 0.5);
  return os;
}

const phoneSprite = (os: OfficeState) =>
  os.furniture.find((f) => f.x === 7 * 16 && f.y === 8 * 16)?.sprite;

test('the first agent waiting for you answers the phone, the next queues behind', () => {
  const os = office();
  os.setAsking(1, true);
  run(os, 0.2);
  os.showPermissionBubble(2);
  run(os, 8);
  const a = os.characters.get(1)!;
  const b = os.characters.get(2)!;
  assert.deepEqual([a.tileCol, a.tileRow], [7, 7], 'behind the table');
  assert.equal(a.dir, Direction.DOWN, 'facing you');
  assert.equal(a.onPhone, true);
  assert.equal(isSitting(a), false);
  assert.equal(phoneSprite(os), PHONE_OFF_HOOK_SPRITE);
  assert.deepEqual([b.tileCol, b.tileRow], [7, 6], 'queued behind');
  assert.equal(b.onPhone, false);

  // Answered: the first goes back to work, the next steps up
  os.setAsking(1, false);
  run(os, 8);
  assert.deepEqual([a.tileCol, a.tileRow], [0, 0]);
  assert.deepEqual([b.tileCol, b.tileRow], [7, 7]);
  assert.equal(b.onPhone, true);

  os.clearPermissionBubble(2);
  run(os, 8);
  assert.deepEqual([b.tileCol, b.tileRow], [2, 0]);
  assert.equal(phoneSprite(os), PHONE_SPRITE);
});

test('a compacting agent has a coffee, then goes back', () => {
  const os = office();
  os.setCompacting(1, true);
  run(os, 8);
  const a = os.characters.get(1)!;
  assert.equal(a.errand?.kind, 'coffee');
  assert.ok(Math.abs(a.tileCol - 1) + Math.abs(a.tileRow - 8) === 1, 'beside the coffee');
  os.setCompacting(1, false);
  run(os, COFFEE_MIN_SEC + 8);
  assert.deepEqual([a.tileCol, a.tileRow], [0, 0]);
  assert.equal(a.errand ?? null, null);
});

test('the hard hat is worn while set', () => {
  const os = office();
  os.setHardHat(1, true);
  assert.equal(os.characters.get(1)!.hardHat, true);
  os.setHardHat(1, false);
  assert.equal(os.characters.get(1)!.hardHat, false);
});

test('pinning a note walks the agent to the whiteboard, which shows the notes', () => {
  const os = new OfficeState({
    ...layout(),
    furniture: [...layout().furniture, { uid: 'board', type: 'WHITEBOARD', col: 4, row: 0 }],
  });
  os.addAgent(1, undefined, undefined, 'c1', true);
  os.setAgentActive(1, true);
  run(os, 0.5);
  os.startWhiteboard(1);
  run(os, 6);
  const a = os.characters.get(1)!;
  assert.equal(a.errand?.kind, 'whiteboard');
  assert.equal(a.tileRow, 2, 'in front of the board');
  os.endMemory(1);
  run(os, 8);
  assert.deepEqual([a.tileCol, a.tileRow], [0, 0]);

  const board = () => os.furniture.find((f) => f.x === 64 && f.y === 0)?.sprite;
  const bare = board();
  os.setWhiteboardNotes(2);
  assert.notEqual(board(), bare, 'notes pinned');
  assert.equal(os.whiteboardAt(70, 10), 'board');
});

test('agents put down at the meeting table take a place there until the message goes out', () => {
  const chair = (uid: string, col: number, row: number) => ({ uid, type: 'TEST_CHAIR', col, row });
  const os = new OfficeState({
    ...layout(),
    furniture: [
      ...layout().furniture,
      { uid: 'meet', type: 'TEST_TABLE', col: 3, row: 4 },
      chair('m1', 2, 5),
      chair('m2', 5, 5),
      chair('m3', 3, 6),
    ],
  });
  os.addAgent(1, undefined, undefined, 'c1', true);
  run(os, 0.5);
  os.setAgentActive(1, false);
  const a = os.characters.get(1)!;
  os.pickUp(1, 0, 0);
  os.moveHeld(3 * 16 + 8, 6 * 16);
  const dropped = os.drop();
  assert.equal(dropped?.meeting, true);
  assert.equal(dropped?.nextToId, null);
  run(os, 6);
  assert.equal(a.errand?.kind, 'meeting');
  assert.ok(['2,5', '5,5', '3,6'].includes(`${a.tileCol},${a.tileRow}`), 'in a meeting chair');
  assert.deepEqual(os.meetingAt(3 * 16 + 4, 5 * 16 + 4), [1]);
  os.endMeeting([1]);
  run(os, 8);
  assert.equal(a.errand ?? null, null);
});

test('an agent working with no progress breaks into a sweat; a tool resets it', () => {
  const os = office();
  const a = os.characters.get(1)!;
  run(os, 5);
  assert.ok((a.workSec ?? 0) >= 5);
  assert.ok((a.stuckSec ?? 0) >= 5);
  os.noteProgress(1);
  assert.equal(a.stuckSec, 0);
  os.setAgentActive(1, false);
  run(os, 0.1);
  assert.equal(a.workSec, 0);
});

test('a notebook shows the agent in the nearest occupied seat, or the meeting', () => {
  const chair = (uid: string, col: number, row: number) => ({ uid, type: 'TEST_CHAIR', col, row });
  const os = new OfficeState({
    ...layout(),
    furniture: [
      ...layout().furniture,
      { uid: 'nb', type: 'NOTEBOOK', col: 1, row: 1 },
      { uid: 'far', type: 'NOTEBOOK', col: 8, row: 0 },
      { uid: 'meet', type: 'TEST_TABLE', col: 3, row: 4 },
      { uid: 'nb-meet', type: 'NOTEBOOK', col: 4, row: 5 },
      chair('m1', 2, 5),
      chair('m2', 5, 5),
      chair('m3', 3, 6),
    ],
  });
  os.addAgent(1, undefined, undefined, 'c1', true);
  run(os, 0.5);
  const at = (col: number, row: number) => os.notebookAt(col * 16 + 8, row * 16 + 8);
  assert.deepEqual(at(1, 1), { ids: [1], meeting: false });
  assert.deepEqual(at(8, 0), { ids: [], meeting: false }, 'nobody within reach');
  assert.deepEqual(at(4, 5), { ids: [], meeting: true }, 'on the meeting table: the meeting');
  assert.equal(at(6, 2), null, 'no notebook there');
});

test('a notebook lies open while its agent works, shut otherwise', () => {
  const os = new OfficeState({
    ...layout(),
    furniture: [...layout().furniture, { uid: 'nb', type: 'NOTEBOOK', col: 1, row: 1 }],
  });
  os.addAgent(1, undefined, undefined, 'c1', true);
  const book = () => os.furniture.find((f) => f.x === 16 && f.y === 16)!.sprite;
  const lit = (sprite: string[][]) => sprite.flat().filter(Boolean).length;
  os.setAgentActive(1, true);
  run(os, 3);
  const open = lit(book());
  os.setAgentActive(1, false);
  run(os, 0.5);
  assert.ok(lit(book()) < open, 'shut: half the size');
  os.setAgentActive(1, true);
  run(os, 3);
  assert.equal(lit(book()), open, 'open again at work');
});

test("the window: a sparrow on the sill, Copilot's pigeon while a reply waits", async () => {
  const { windowLook, windowSprite } = await import('../src/office/sprites/windowBirds.js');
  const base = Array.from({ length: 32 }, () => Array<string>(32).fill(''));
  const calm = windowLook(1, false);
  assert.ok(calm.sparrow, 'the sparrow sits at first');
  assert.equal(calm.pigeon, null);
  const mail = windowLook(1, true);
  assert.ok(mail.pigeon, 'the pigeon waits with the letter');
  assert.notEqual(calm.key, mail.key);
  const drawn = (look: typeof calm) => windowSprite(base, look).flat().filter(Boolean).length;
  assert.ok(drawn(mail) > drawn(calm));
  const looks = new Set(Array.from({ length: 24 * 8 }, (_, i) => windowLook(i / 8, false).key));
  assert.ok(looks.size > 10, 'it moves through the cycle');
  assert.ok(
    [...Array(24).keys()].some((s) => windowLook(s + 0.5, false).sparrow === null),
    'it flies off',
  );
});

test("an agent waiting for Copilot's reply goes to the window to meet the pigeon", () => {
  const os = new OfficeState({
    ...layout(),
    furniture: [...layout().furniture, { uid: 'win', type: 'WINDOW', col: 4, row: 3 }],
  });
  os.addAgent(1, undefined, undefined, 'c1', true);
  os.addAgent(2, undefined, undefined, 'c2', true);
  run(os, 0.5);
  const a = os.characters.get(1)!;
  os.setCopilotMail(true, [1]);
  run(os, 6);
  assert.equal(a.errand?.kind, 'window');
  assert.ok(
    ['4,6', '5,6'].includes(`${a.tileCol},${a.tileRow}`),
    'a tile back from the window, not hiding the pigeon',
  );
  assert.equal(a.dir, Direction.UP);
  assert.equal(os.characters.get(2)!.errand ?? null, null, 'only the one waiting');
  assert.equal(os.windowAt(4 * 16 + 8, 3 * 16 + 8), 'win');
  os.setCopilotMail(false);
  run(os, 8);
  assert.equal(a.errand ?? null, null, 'read: back to its seat');
});

test('two agents passing a message go to the meeting table until the one told has answered', () => {
  const chair = (uid: string, col: number, row: number) => ({ uid, type: 'TEST_CHAIR', col, row });
  const os = new OfficeState({
    ...layout(),
    furniture: [
      ...layout().furniture,
      { uid: 'meet', type: 'TEST_TABLE', col: 3, row: 4 },
      chair('m1', 2, 5),
      chair('m2', 5, 5),
      chair('m3', 3, 6),
    ],
  });
  os.addAgent(1, undefined, undefined, 'c1', true);
  os.addAgent(2, undefined, undefined, 'c2', true);
  run(os, 0.5);
  const [a, b] = [os.characters.get(1)!, os.characters.get(2)!];
  os.setAgentActive(1, false);
  os.setAgentActive(2, false);
  os.startTalk([1, 2], [2]);
  run(os, 6);
  assert.equal(a.errand?.kind, 'meeting');
  assert.equal(b.errand?.kind, 'meeting');
  assert.ok(a.errand?.sit && b.errand?.sit, 'both take a chair at the table');
  assert.ok(isSitting(a) && isSitting(b), 'and sit down');
  os.setAgentActive(2, true); // the one told starts answering
  run(os, 1);
  assert.equal(b.errand?.kind, 'meeting', 'still talking while it answers');
  os.setAgentActive(2, false); // answered
  run(os, 8);
  assert.equal(a.errand ?? null, null);
  assert.equal(b.errand ?? null, null);
});

test('at the meeting table: replying stays, working (a tool other than messaging) goes to the computer', () => {
  const chair = (uid: string, col: number, row: number) => ({ uid, type: 'TEST_CHAIR', col, row });
  const os = new OfficeState({
    ...layout(),
    furniture: [
      ...layout().furniture,
      { uid: 'meet', type: 'TEST_TABLE', col: 3, row: 4 },
      chair('m1', 2, 5),
      chair('m2', 5, 5),
      chair('m3', 3, 6),
    ],
  });
  os.addAgent(1, undefined, undefined, 'c1', true);
  os.addAgent(2, undefined, undefined, 'c2', true);
  os.addAgent(3, undefined, undefined, undefined, true);
  run(os, 0.5);
  os.setAgentActive(1, false);
  os.setAgentActive(2, false);
  os.setAgentActive(3, true); // busy when they gather: it stays at its computer
  const [a, b, c] = [os.characters.get(1)!, os.characters.get(2)!, os.characters.get(3)!];
  os.startTalk([1, 2, 3], [2]);
  run(os, 6);
  assert.equal(c.errand?.kind === 'meeting', false, 'a working agent is not called away');
  os.setAgentActive(2, true); // answering the talk: that is the talk
  os.setAgentTool(2, 'SendMessage');
  run(os, 2);
  assert.equal(b.errand?.kind, 'meeting', 'answers at the table');
  os.setAgentActive(1, true); // the writer starts on something else
  os.setAgentTool(1, 'Read');
  run(os, 6);
  assert.notEqual(a.errand?.kind, 'meeting', 'goes to work at its computer');
  assert.equal(b.errand?.kind, 'meeting', 'the one messaging stays');
  os.setAgentTool(2, 'Edit'); // once it works too, so does it
  run(os, 6);
  assert.notEqual(b.errand?.kind, 'meeting');
});

test('agents messaging each other (SendMessage) both go to the table', () => {
  const chair = (uid: string, col: number, row: number) => ({ uid, type: 'TEST_CHAIR', col, row });
  const os = new OfficeState({
    ...layout(),
    furniture: [
      ...layout().furniture,
      { uid: 'meet', type: 'TEST_TABLE', col: 3, row: 4 },
      chair('m1', 2, 5),
      chair('m2', 5, 5),
      chair('m3', 3, 6),
    ],
  });
  os.addAgent(1, undefined, undefined, 'c1', true);
  os.addAgent(2, undefined, undefined, 'c2', true);
  run(os, 0.5);
  os.setAgentActive(1, true); // the sender is mid-turn, messaging
  os.setAgentTool(1, 'SendMessage');
  os.setAgentActive(2, false);
  os.startTalk([1, 2], [1, 2]);
  run(os, 6);
  assert.equal(os.characters.get(1)!.errand?.kind, 'meeting', 'the sender comes, busy as it is');
  assert.equal(os.characters.get(2)!.errand?.kind, 'meeting');
});

test("a conclusion to read: the meeting table's notebook lies open with a note", () => {
  const chair = (uid: string, col: number, row: number) => ({ uid, type: 'TEST_CHAIR', col, row });
  const os = new OfficeState({
    ...layout(),
    furniture: [
      ...layout().furniture,
      { uid: 'meet', type: 'TEST_TABLE', col: 3, row: 4 },
      { uid: 'nb', type: 'NOTEBOOK', col: 4, row: 5 },
      chair('m1', 2, 5),
      chair('m2', 5, 5),
      chair('m3', 3, 6),
    ],
  });
  run(os, 0.5);
  const book = () => os.furniture.find((f) => f.x === 4 * 16 && f.y === 5 * 16)!.sprite;
  const shut = book();
  os.setConclusions(1);
  const noted = book();
  assert.notEqual(noted, shut, 'open, with a note');
  os.setConclusions(0);
  assert.equal(book(), shut, 'read: shut again');
});

test('the letter tray: one letter per call, an agent writing a call walks to it', () => {
  const os = new OfficeState({
    ...layout(),
    furniture: [...layout().furniture, { uid: 'tray', type: 'OUTBOX', col: 5, row: 5 }],
  });
  os.addAgent(1, undefined, undefined, 'c1', true);
  run(os, 0.5);
  const tray = () => os.furniture.find((f) => f.x === 5 * 16 && f.y === 5 * 16)!.sprite;
  const empty = tray();
  os.setOutboxLetters(2);
  assert.notEqual(tray(), empty, 'letters in the tray');
  assert.equal(os.outboxAt(5 * 16 + 8, 5 * 16 + 8), 'tray');
  const a = os.characters.get(1)!;
  os.startOutbox(1);
  run(os, 6);
  assert.equal(a.errand?.kind, 'outbox');
  assert.equal(Math.abs(a.tileCol - 5) + Math.abs(a.tileRow - 5), 1, 'beside the tray');
});

test('a turned letter tray still holds the letters and opens the outbox', () => {
  const os = new OfficeState({
    ...layout(),
    furniture: [...layout().furniture, { uid: 'tray', type: 'OUTBOX_SIDE:left', col: 5, row: 5 }],
  });
  const tray = () => os.furniture.find((f) => f.x === 5 * 16 && f.y === 5 * 16)!.sprite;
  const empty = tray();
  os.setOutboxLetters(1);
  assert.notEqual(tray(), empty, 'a letter in the turned tray');
  assert.equal(os.outboxAt(5 * 16 + 8, 5 * 16 + 8), 'tray');
});

test('the meeting table is the one with the most chairs, a sofa counting once', () => {
  const chair = (uid: string, col: number, row: number) => ({ uid, type: 'TEST_CHAIR', col, row });
  const sofa = (uid: string, col: number, row: number) => ({ uid, type: 'TEST_SOFA', col, row });
  const os = new OfficeState({
    ...layout(),
    furniture: [
      ...layout().furniture.filter((f) => f.uid !== 'table'),
      { uid: 'meet', type: 'TEST_TABLE', col: 3, row: 4 },
      chair('m1', 2, 4),
      chair('m2', 5, 4),
      chair('m3', 3, 3),
      chair('m4', 3, 6),
      { uid: 'lounge', type: 'TEST_TABLE', col: 7, row: 6 },
      sofa('s1', 7, 5),
      sofa('s2', 7, 8),
      sofa('s3', 5, 6),
    ],
  });
  assert.equal(os.meetingTable()?.uid, 'meet', 'four chairs beat three sofas (six seats)');
});

test('at the letter tray and the window an agent reads its letter, it does not sit', () => {
  const os = new OfficeState({
    ...layout(),
    furniture: [...layout().furniture, { uid: 'tray', type: 'OUTBOX', col: 5, row: 5 }],
  });
  os.addAgent(1, undefined, undefined, 'c1', true);
  run(os, 0.5);
  const a = os.characters.get(1)!;
  os.startOutbox(1);
  run(os, 6);
  assert.equal(a.errand?.kind, 'outbox');
  const frame = (name: string) => [[name]];
  const pair = (name: string) => [frame(`${name}0`), frame(`${name}1`)];
  const byDir = <T>(make: () => T) =>
    ({
      [Direction.DOWN]: make(),
      [Direction.UP]: make(),
      [Direction.LEFT]: make(),
      [Direction.RIGHT]: make(),
    }) as Record<Direction, T>;
  const sprites = {
    walk: byDir(() => [frame('w0'), frame('w1'), frame('w2'), frame('w3')]),
    typing: byDir(() => pair('type')),
    reading: byDir(() => pair('read')),
    seated: byDir(() => frame('seated')),
  } as unknown as CharacterSprites;
  assert.match(getCharacterSprite(a, sprites)[0][0], /^read/);
  a.errand = { ...a.errand!, kind: 'window' };
  assert.match(getCharacterSprite(a, sprites)[0][0], /^read/);
});

test('a notebook (tech) on the meeting table leaves it the meeting table', () => {
  const chair = (uid: string, col: number, row: number) => ({ uid, type: 'TEST_CHAIR', col, row });
  const os = new OfficeState({
    ...layout(),
    furniture: [
      ...layout().furniture,
      { uid: 'meet', type: 'TEST_TABLE', col: 3, row: 4 },
      { uid: 'nb', type: 'NOTEBOOK', col: 4, row: 5 },
      chair('m1', 2, 5),
      chair('m2', 5, 5),
      chair('m3', 3, 6),
    ],
  });
  assert.equal(os.meetingTable()?.uid, 'meet');
});

test('what an agent says to another session shows over its head a while', () => {
  const said = SEND_MESSAGE_SAID.exec('-> dataMaster UI 介面: 欄位要一樣嗎');
  assert.deepEqual(said?.slice(1), ['dataMaster UI 介面', '欄位要一樣嗎']);
  assert.equal(SEND_MESSAGE_SAID.exec('-> data-54'), null);
  const os = office();
  os.say(1, '→ data-54：欄位要一樣嗎');
  run(os, SAYING_SEC / 2);
  assert.equal(os.characters.get(1)?.saying, '→ data-54：欄位要一樣嗎');
  run(os, SAYING_SEC);
  assert.equal(os.characters.get(1)?.saying, null);
});

const GRAY = COPILOT_LIGHT_COLORS.stopped;
const RED = COPILOT_LIGHT_COLORS.waiting;

test("the Copilot bot's light: antenna and eyes in the state's colour, off = as drawn", () => {
  const base = Array.from({ length: 16 }, () => Array.from({ length: 16 }, () => GRAY));
  assert.equal(copilotSprite(base, null), base);
  const red = copilotSprite(base, RED, 'front');
  assert.equal(red[0][7], RED);
  assert.equal(red[5][6], RED);
  assert.equal(red[3][3], GRAY);
  assert.equal(copilotSprite(base, RED, 'back')[5][6], GRAY); // no eyes from behind
  assert.equal(copilotSprite(base, RED, 'front'), red); // cached
});

test('the guest book: one signature per remembered remote chat, left page first, at most six', () => {
  const page = ERRAND_COLORS.note;
  const base = Array.from({ length: 16 }, () => Array.from({ length: 16 }, () => page));
  assert.equal(guestbookSprite(base, 0), base);
  const inked = (sprite: string[][]) => sprite.flat().filter((c) => c === GUESTBOOK_INK).length;
  const one = guestbookSprite(base, 1);
  assert.ok(inked(one) > 0);
  assert.ok(one[7].slice(3, 7).includes(GUESTBOOK_INK)); // the left page's first line
  assert.ok(!one[7].slice(10, 13).includes(GUESTBOOK_INK));
  const four = guestbookSprite(base, 4);
  assert.ok(four[7].slice(10, 13).includes(GUESTBOOK_INK)); // the right page's first line
  assert.equal(
    inked(guestbookSprite(base, 99)),
    inked(guestbookSprite(base, GUESTBOOK_MAX_SIGNATURES)),
  );
  assert.equal(guestbookSprite(base, 1), one); // cached
});

test('the wall calendar: a red dot while questions wait, an amber one while it updates', () => {
  const page = ERRAND_COLORS.note;
  const base = Array.from({ length: 32 }, () => Array.from({ length: 16 }, () => page));
  assert.equal(calendarSprite(base, false, false), base);
  const has = (sprite: string[][], c: string) => sprite.flat().includes(c);
  const asks = calendarSprite(base, true, false);
  assert.ok(has(asks, CALENDAR_BADGE_COLORS.pending));
  assert.ok(!has(asks, CALENDAR_BADGE_COLORS.running));
  const both = calendarSprite(base, true, true);
  assert.ok(has(both, CALENDAR_BADGE_COLORS.pending) && has(both, CALENDAR_BADGE_COLORS.running));
  assert.equal(base[11][12], page); // the base is never drawn on
  assert.equal(calendarSprite(base, true, false), asks); // cached
});
