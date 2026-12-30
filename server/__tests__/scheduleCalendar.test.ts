import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({ window: {}, workspace: {}, Uri: {}, ViewColumn: {} }));

const { newestReport, readScheduleConfig, readScheduleState, scheduleConfigPath } =
  await import('../../adapters/vscode/scheduleCalendar.js');

/** The wall calendar reads what the schedule tool writes, and nothing else. */
describe('ScheduleCalendar files', () => {
  const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'schedule-'));

  it('reads the setup, with ~ expanded; none or junk is no setup', () => {
    fs.mkdirSync(path.dirname(scheduleConfigPath()), { recursive: true });
    fs.rmSync(scheduleConfigPath(), { force: true });
    expect(readScheduleConfig()).toBeNull();
    fs.writeFileSync(scheduleConfigPath(), '[1]');
    expect(readScheduleConfig()).toBeNull();
    fs.writeFileSync(scheduleConfigPath(), JSON.stringify({ command: '~/bot/daily.sh', xlsx: 3 }));
    expect(readScheduleConfig()).toEqual({
      command: path.join(os.homedir(), 'bot/daily.sh'),
      dataDir: undefined,
      xlsx: undefined,
    });
  });

  it('counts questions, and takes a run that never finished for one that died', () => {
    const d = dir();
    expect(readScheduleState(d)).toMatchObject({ pending: [], running: false });
    fs.writeFileSync(
      path.join(d, 'pending.json'),
      JSON.stringify([{ id: '1', question: '延期嗎？', item: 'A' }, { nope: 1 }, 'x']),
    );
    const now = Date.now();
    fs.writeFileSync(
      path.join(d, 'status.json'),
      JSON.stringify({ running: true, startedAt: now - 60_000 }),
    );
    expect(readScheduleState(d, now)).toMatchObject({
      pending: [{ question: '延期嗎？' }],
      running: true,
    });
    expect(readScheduleState(d, now + 7 * 60 * 60 * 1000).running).toBe(false);
    fs.writeFileSync(
      path.join(d, 'status.json'),
      JSON.stringify({ running: false, lastRun: now, ok: false, error: 'x' }),
    );
    expect(readScheduleState(d, now)).toMatchObject({
      running: false,
      lastRun: now,
      ok: false,
      error: 'x',
    });
  });

  it('opens the newest dated report', () => {
    const d = dir();
    expect(newestReport(d)).toBeNull();
    fs.mkdirSync(path.join(d, 'reports'));
    for (const n of ['2026-12-28.md', '2026-12-30.md', 'notes.md', '2026-12-29.md'])
      fs.writeFileSync(path.join(d, 'reports', n), n);
    expect(newestReport(d)).toBe(path.join(d, 'reports', '2026-12-30.md'));
  });
});
