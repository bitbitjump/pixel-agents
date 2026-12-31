import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

import {
  lastDue,
  lateRoutines,
  readRoutines,
  routineState,
} from '../../adapters/vscode/routines.js';

const H = 60 * 60 * 1000;
/** A local time on a given day (2026-12-31 is a Thursday, 2027-01-02 a Saturday). */
const at = (y: number, m: number, d: number, hh: number, mm = 0) =>
  new Date(y, m - 1, d, hh, mm).getTime();

/** The wall calendar turns red when a set-time job was missed or failed, never while it runs. */
describe('routines', () => {
  it('a job is due once its time plus the grace has passed', () => {
    // 22:03 job, at 23:00 the same day: still within the grace, so yesterday's is the one due
    expect(lastDue('22:03', 'daily', at(2026, 12, 31, 23), 2 * H)).toBe(at(2026, 12, 30, 22, 3));
    expect(lastDue('22:03', 'daily', at(2027, 1, 1, 0, 30), 2 * H)).toBe(at(2026, 12, 31, 22, 3));
    // weekdays: on Sunday the one due is Friday's
    expect(lastDue('08:47', 'weekdays', at(2027, 1, 3, 12), 2 * H)).toBe(at(2027, 1, 1, 8, 47));
    expect(lastDue('nope', 'daily', at(2027, 1, 3, 12), 2 * H)).toBeNull();
  });

  it('missed, failed, running and ok', () => {
    const now = at(2026, 12, 31, 12);
    const due = at(2026, 12, 31, 8, 47);
    const job = { at: '08:47', days: 'daily' as const };
    expect(routineState({ ...job, lastRun: due + 30 * 60 * 1000, ok: true }, now)).toBe('ok');
    expect(routineState({ ...job, lastRun: due - 24 * H, ok: true }, now)).toBe('missed');
    expect(routineState({ ...job }, now)).toBe('missed');
    expect(routineState({ ...job, lastRun: due + 60_000, ok: false, error: 'x' }, now)).toBe(
      'failed',
    );
    // Started after its last result: still running, even past its time
    expect(
      routineState({ ...job, lastRun: due - 24 * H, startedAt: now - 20 * 60 * 1000 }, now),
    ).toBe('running');
    // A start that never finished, hours ago, is not running any more
    expect(routineState({ ...job, lastRun: due - 24 * H, startedAt: now - 7 * H }, now)).toBe(
      'missed',
    );
    // No set time: only its result counts
    expect(routineState({ ok: false }, now)).toBe('failed');
  });

  it('reads every routine file, skipping junk', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routines-'));
    const now = at(2026, 12, 31, 12);
    fs.writeFileSync(
      path.join(dir, 'nightly.json'),
      JSON.stringify({
        name: '夜間更新',
        at: '22:03',
        lastRun: at(2026, 12, 30, 22, 38),
        ok: true,
      }),
    );
    fs.writeFileSync(path.join(dir, 'morning.json'), JSON.stringify({ at: '08:47' }));
    fs.writeFileSync(path.join(dir, 'junk.json'), '[1');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
    const list = readRoutines(dir, now);
    expect(list.map((r) => [r.id, r.name, r.state])).toEqual([
      ['morning', 'morning', 'missed'],
      ['nightly', '夜間更新', 'ok'],
    ]);
    expect(lateRoutines(list).map((r) => r.id)).toEqual(['morning']);
    expect(readRoutines(path.join(dir, 'none'), now)).toEqual([]);
  });
});
