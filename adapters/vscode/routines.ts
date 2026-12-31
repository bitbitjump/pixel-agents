import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  PIXEL_AGENTS_DIR,
  ROUTINE_GRACE_MS,
  ROUTINES_DIR,
  SCHEDULE_RUN_STALE_MS,
} from './constants.js';

/**
 * ~/.pixel-agents/routines/<id>.json: a job that should run at a set time
 * (a cron job, a chat's scheduled task). Whatever runs it writes this file;
 * the wall calendar only reads it, and turns red when one was missed or failed.
 */
export interface RoutineFile {
  name?: string;
  /** "HH:MM", local time. */
  at?: string;
  days?: 'daily' | 'weekdays';
  startedAt?: number;
  lastRun?: number;
  ok?: boolean;
  error?: string;
  report?: string;
}

export type RoutineState = 'ok' | 'running' | 'failed' | 'missed';

export interface Routine {
  id: string;
  name: string;
  at?: string;
  days: 'daily' | 'weekdays';
  state: RoutineState;
  lastRun?: number;
  error?: string;
  report?: string;
}

export function routinesDir(): string {
  return path.join(os.homedir(), PIXEL_AGENTS_DIR, ROUTINES_DIR);
}

/**
 * The newest time the routine should have run by now, its grace included:
 * today's (or the last run day's) `at` once `grace` has passed since it.
 */
export function lastDue(
  at: string,
  days: 'daily' | 'weekdays',
  now: number,
  grace: number,
): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(at);
  if (!m) return null;
  const d = new Date(now);
  d.setHours(Number(m[1]), Number(m[2]), 0, 0);
  for (let i = 0; i < 8; i++) {
    const wd = d.getDay();
    if ((days === 'daily' || (wd !== 0 && wd !== 6)) && d.getTime() + grace <= now)
      return d.getTime();
    d.setDate(d.getDate() - 1);
  }
  return null;
}

export function routineState(r: RoutineFile, now = Date.now()): RoutineState {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const started = num(r.startedAt);
  const last = num(r.lastRun);
  // Started after its last result and not long ago: still running, never red
  if (
    started !== undefined &&
    (last === undefined || started > last) &&
    now - started < SCHEDULE_RUN_STALE_MS
  )
    return 'running';
  const due =
    typeof r.at === 'string'
      ? lastDue(r.at, r.days === 'weekdays' ? 'weekdays' : 'daily', now, ROUTINE_GRACE_MS)
      : null;
  if (due !== null && (last === undefined || last < due)) return 'missed';
  if (r.ok === false) return 'failed';
  return 'ok';
}

export function readRoutines(dir = routinesDir(), now = Date.now()): Routine[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const out: Routine[] = [];
  for (const n of names.sort()) {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
    } catch {
      continue;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const r = raw as RoutineFile;
    const id = n.slice(0, -'.json'.length);
    out.push({
      id,
      name: typeof r.name === 'string' && r.name.trim() ? r.name.trim() : id,
      at: typeof r.at === 'string' ? r.at : undefined,
      days: r.days === 'weekdays' ? 'weekdays' : 'daily',
      state: routineState(r, now),
      lastRun: typeof r.lastRun === 'number' ? r.lastRun : undefined,
      error: typeof r.error === 'string' && r.error ? r.error : undefined,
      report: typeof r.report === 'string' && r.report ? r.report : undefined,
    });
  }
  return out;
}

/** Routines that need the user: missed or failed. */
export function lateRoutines(routines: Routine[]): Routine[] {
  return routines.filter((r) => r.state === 'missed' || r.state === 'failed');
}

export function routineText(r: Routine): string {
  const when = r.lastRun
    ? new Date(r.lastRun).toLocaleString('zh-TW', { hour12: false })
    : '還沒跑過';
  const plan = r.at ? `${r.days === 'weekdays' ? '平日' : '每天'} ${r.at}` : '';
  switch (r.state) {
    case 'running':
      return `正在跑${plan ? `（${plan}）` : ''}`;
    case 'missed':
      return `沒跑到！${plan}，上次 ${when}`;
    case 'failed':
      return `失敗：${r.error ?? '看報告'}（${when}）`;
    default:
      return `上次 ${when}${plan ? `，${plan}` : ''}`;
  }
}
