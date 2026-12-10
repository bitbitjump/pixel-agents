import {
  BIRD_COLORS as B,
  WINDOW_BIRD_CYCLE_SEC,
  WINDOW_BIRD_STEPS_PER_SEC,
} from '../../constants.js';
import type { SpriteData } from '../types.js';

/**
 * The window's birds, drawn into the WINDOW art (32×32: glass 6..25 × 5..23,
 * sill top at row 24). A sparrow lives on the sill's left half: sits, pecks,
 * hops, flies off across the sky and lands again. Copilot's pigeon sits on the
 * right half with a letter in its beak while a reply is waiting for the user.
 */

function grid(rows: string[], palette: Record<string, string>): SpriteData {
  return rows.map((r) => [...r].map((k) => (k === '.' ? '' : palette[k])));
}
const flip = (s: SpriteData): SpriteData => s.map((row) => [...row].reverse());

const SPARROW = { b: B.body, h: B.head, w: B.belly, o: B.beak, f: B.feet, e: B.eye };
const SPARROW_SIT = grid(['...hh.', '..hheo', 'bbbbb.', '.bwwb.', '..f.f.'], SPARROW);
const SPARROW_PECK = grid(['......', '...hh.', 'bbbhho', '.bwwbe', '..f.f.'], SPARROW);
const FLY_UP = grid(['k...k', '.k.k.', '..k..'], { k: B.sky });
const FLY_DOWN = grid(['.....', '.kkk.', 'k.k.k'], { k: B.sky });

const PIGEON = {
  b: B.pigeon,
  h: B.pigeonHead,
  g: B.pigeonWing,
  o: B.beak,
  f: B.feet,
  e: B.eye,
  l: B.letter,
  m: B.letterEdge,
  s: B.seal,
};
// Facing left, a letter in its beak
const PIGEON_SIT = grid(
  ['..hh....', 'mlhe....', 'lslbbbb.', 'mm.bggbb', '...bbbb.', '....f.f.'],
  PIGEON,
);
const PIGEON_BOB = grid(
  ['........', 'mlhh....', 'lslebbb.', 'mm.bggbb', '...bbbb.', '....f.f.'],
  PIGEON,
);

/** Where the glass is: a bird in flight is seen only through it. */
const GLASS = { x0: 6, x1: 25, y0: 5, y1: 23 };
/** Row a sitting bird's feet stand on (just above the sill). */
const FEET_ROW = 23;
const SPARROW_SPOTS = [6, 10];
const PIGEON_X = 18;

interface Bird {
  x: number;
  y: number;
  sprite: SpriteData;
  pose: string;
}

export interface WindowLook {
  key: string;
  sparrow: Bird | null;
  sky: Bird | null;
  pigeon: SpriteData | null;
}

const SPARROW_SIT_LEFT = flip(SPARROW_SIT);
const SPARROW_PECK_LEFT = flip(SPARROW_PECK);

const lerp = (a: number, b: number, t: number) =>
  Math.round(a + (b - a) * Math.max(0, Math.min(1, t)));

/** The window's look at a moment: `sec` is any running clock, `mail` = a reply waits. */
export function windowLook(sec: number, mail: boolean): WindowLook {
  const step = Math.floor(sec * WINDOW_BIRD_STEPS_PER_SEC) / WINDOW_BIRD_STEPS_PER_SEC;
  const t = step % WINDOW_BIRD_CYCLE_SEC;
  const down = Math.floor(step * 4) % 2 === 1;
  const flap = down ? FLY_DOWN : FLY_UP;
  const flapPose = down ? 'down' : 'up';
  const sitY = FEET_ROW - SPARROW_SIT.length + 1;
  let sparrow: WindowLook['sparrow'] = null;
  let sky: WindowLook['sky'] = null;
  const [a, b] = SPARROW_SPOTS;
  if (t < 9) {
    const peck = (t >= 5 && t < 6.5 && Math.floor(t * 3) % 2 === 0) || (t >= 2 && t < 2.4);
    sparrow = {
      x: a,
      y: sitY,
      sprite: peck ? SPARROW_PECK : SPARROW_SIT,
      pose: peck ? 'peck' : 'sit',
    };
  } else if (t < 9.5) {
    sparrow = { x: lerp(a, b, (t - 9) / 0.5), y: sitY - 2, sprite: SPARROW_SIT, pose: 'sit' };
  } else if (t < 14) {
    const peck = t >= 12 && t < 13 && Math.floor(t * 3) % 2 === 0;
    sparrow = {
      x: b,
      y: sitY,
      sprite: peck ? SPARROW_PECK_LEFT : SPARROW_SIT_LEFT,
      pose: peck ? 'peckL' : 'sitL',
    };
  } else if (t < 16) {
    const k = (t - 14) / 2;
    sky = { x: lerp(b, GLASS.x1, k), y: lerp(sitY, GLASS.y0 - 2, k), sprite: flap, pose: flapPose };
  } else if (t < 17) {
    // nobody
  } else if (t < 20) {
    sky = {
      x: lerp(GLASS.x0 - 4, GLASS.x1, (t - 17) / 3),
      y: 8 + (Math.floor(t * 2) % 2),
      sprite: flap,
      pose: flapPose,
    };
  } else if (t < 22) {
    const k = (t - 20) / 2;
    sky = { x: lerp(GLASS.x1, a, k), y: lerp(GLASS.y0, sitY, k), sprite: flap, pose: flapPose };
  } else {
    sparrow = { x: a, y: sitY, sprite: SPARROW_SIT, pose: 'sit' };
  }
  const pigeon = mail ? (Math.floor(step) % 2 ? PIGEON_BOB : PIGEON_SIT) : null;
  const part = (p: Bird | null) => (p ? `${p.pose}@${p.x},${p.y}` : '-');
  const key = `${part(sparrow)}|${part(sky)}|${pigeon === PIGEON_BOB ? 'bob' : pigeon ? 'mail' : '-'}`;
  return { key, sparrow, sky, pigeon };
}

const drawn = new WeakMap<SpriteData, Map<string, SpriteData>>();

/** The window's art with its birds in. Cached per art and look. */
export function windowSprite(base: SpriteData, look: WindowLook): SpriteData {
  let cache = drawn.get(base);
  if (!cache) drawn.set(base, (cache = new Map()));
  const hit = cache.get(look.key);
  if (hit) return hit;
  const out = base.map((row) => [...row]);
  const put = (sprite: SpriteData, x0: number, y0: number, clip: boolean): void => {
    sprite.forEach((row, y) =>
      row.forEach((c, x) => {
        const px = x0 + x;
        const py = y0 + y;
        if (!c || out[py]?.[px] === undefined) return;
        if (clip && (px < GLASS.x0 || px > GLASS.x1 || py < GLASS.y0 || py > GLASS.y1)) return;
        out[py][px] = c;
      }),
    );
  };
  if (look.sky) put(look.sky.sprite, look.sky.x, look.sky.y, true);
  if (look.sparrow) put(look.sparrow.sprite, look.sparrow.x, look.sparrow.y, false);
  if (look.pigeon) put(look.pigeon, PIGEON_X, FEET_ROW - look.pigeon.length + 1, false);
  cache.set(look.key, out);
  return out;
}
