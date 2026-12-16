import {
  COPILOT_DOING_MAX_CHARS,
  COPILOT_IDLE_SEC,
  COPILOT_SAID_MAX_CHARS,
  COPILOT_SECRET_SHOWN_SEC,
  COPILOT_SECRET_WAIT_SEC,
  COPILOT_STOPPED_SHOWN_SEC,
  COPILOT_STUCK_TOOL_SEC,
} from './constants.js';

/** What Copilot's newest transcript says it is doing. */
export interface CopilotState {
  /** The record this state is about: a new one is a new state. */
  key: string;
  kind: 'tool' | 'stopped';
  /** The tool it started and never finished (kind 'tool'). */
  tool?: string;
  /** Seconds since that record. */
  ageSec: number;
}

/**
 * Read Copilot Chat's transcript records (one JSON object a line) and tell
 * whether it needs the user: a tool started and never finished (it asks to be
 * allowed: the transcript records the start, then nothing until the user
 * answers), or its turn stopped (done, or waiting: Copilot writes a turn's
 * final reply only when the next one starts, so a finished task looks like a
 * turn that began and went quiet). Undefined: it is working, or nothing to say.
 */
export function copilotNeeds(lines: string[], now: number): CopilotState | undefined {
  const records: Array<{
    type?: string;
    id?: string;
    timestamp?: string;
    data?: Record<string, unknown>;
  }> = [];
  for (const line of lines) {
    try {
      records.push(JSON.parse(line) as (typeof records)[number]);
    } catch {
      // the cut first line of a tail, or a line mid-write
    }
  }
  const last = records[records.length - 1];
  if (!last?.timestamp || !last.id) return undefined;
  const ageSec = (now - Date.parse(last.timestamp)) / 1000;
  if (!Number.isFinite(ageSec)) return undefined;
  // From our hooks (copilotHookScript): told outright, no waiting to be sure
  if (last.type === 'permission.request') {
    return { key: last.id, kind: 'tool', tool: '要你同意', ageSec };
  }
  if (last.type === 'agent.stop') return { key: last.id, kind: 'stopped', ageSec };
  if (last.type === 'session.end') return undefined;
  if (last.type === 'tool.execution_start') {
    if (ageSec < COPILOT_STUCK_TOOL_SEC) return undefined;
    const tool = typeof last.data?.toolName === 'string' ? last.data.toolName : undefined;
    return { key: last.id, kind: 'tool', tool, ageSec };
  }
  if (
    last.type === 'assistant.turn_start' ||
    last.type === 'assistant.message' ||
    last.type === 'tool.execution_complete'
  ) {
    if (ageSec < COPILOT_IDLE_SEC) return undefined;
    return { key: last.id, kind: 'stopped', ageSec };
  }
  return undefined;
}

export type CopilotLight = 'idle' | 'working' | 'waiting' | 'stopped';

/** The Copilot bot's light: red while a tool waits (permission), yellow once it
 *  stopped (until the user has looked, `seen`), green while records keep coming. */
export function copilotLight(
  lines: string[],
  now: number,
  seen: ReadonlySet<string>,
): CopilotLight {
  const needs = copilotNeeds(lines, now);
  if (needs?.kind === 'tool') return 'waiting';
  if (needs?.kind === 'stopped') {
    return needs.ageSec <= COPILOT_STOPPED_SHOWN_SEC && !seen.has(needs.key) ? 'stopped' : 'idle';
  }
  const last = lines[lines.length - 1];
  try {
    const at = Date.parse((JSON.parse(last ?? '') as { timestamp?: string }).timestamp ?? '');
    return now - at < COPILOT_IDLE_SEC * 1000 ? 'working' : 'idle';
  } catch {
    return 'idle';
  }
}

/**
 * The Copilot bot's hover text: the last thing Copilot wrote (its reply text
 * lands late — Copilot writes a turn's words when the next turn starts), and
 * what it has been doing since (the newest tool it started, by its own
 * explanation when it gave one). Empty when the transcript says neither.
 */
export function copilotSaid(lines: string[], now: number): string {
  let said: { text: string; at: number } | undefined;
  let doing: { text: string; at: number } | undefined;
  let todos: Array<{ status?: string; title?: string }> | undefined;
  for (const line of lines) {
    let r: { type?: string; timestamp?: string; data?: Record<string, unknown> };
    try {
      r = JSON.parse(line) as typeof r;
    } catch {
      continue;
    }
    const at = Date.parse(r.timestamp ?? '');
    if (r.type === 'assistant.message') {
      const text = typeof r.data?.content === 'string' ? r.data.content.trim() : '';
      if (text) said = { text, at };
    } else if (r.type === 'tool.execution_start') {
      const args = (r.data?.arguments ?? {}) as Record<string, unknown>;
      if (Array.isArray(args.todoList)) todos = args.todoList as typeof todos;
      const what =
        (typeof args.explanation === 'string' && args.explanation) ||
        (typeof args.command === 'string' && args.command) ||
        (typeof r.data?.toolName === 'string' && r.data.toolName) ||
        '';
      if (what) doing = { text: what.trim(), at };
    }
  }
  const ago = (at: number) => {
    const min = Math.round((now - at) / 60_000);
    return !Number.isFinite(min)
      ? ''
      : min < 1
        ? '剛剛'
        : min < 60
          ? `${min} 分鐘前`
          : `${Math.round(min / 60)} 小時前`;
  };
  const cut = (text: string, max: number) => (text.length > max ? `…${text.slice(-max)}` : text);
  const parts: string[] = [];
  if (said)
    parts.push(`Copilot 最後說（${ago(said.at)}）：\n${cut(said.text, COPILOT_SAID_MAX_CHARS)}`);
  if (doing && (!said || doing.at > said.at)) {
    parts.push(`之後在做（${ago(doing.at)}）：${cut(doing.text, COPILOT_DOING_MAX_CHARS)}`);
  }
  const progress = todoProgress(todos);
  if (progress) parts.push(progress);
  return parts.join('\n\n');
}

/** Copilot's todo list (manage_todo_list) as "待辦 4/6", with the one it is on. */
export function todoProgress(
  todos: Array<{ status?: string; title?: string }> | undefined,
): string {
  if (!todos || todos.length === 0) return '';
  const done = todos.filter((t) => t.status === 'completed').length;
  const now = todos.find((t) => t.status === 'in-progress' || t.status === 'in_progress');
  return `待辦 ${done}/${todos.length}${now?.title ? `：正在「${now.title}」` : ''}`;
}

/** Copilot's last words: its newest reply text, and when. */
export function lastWords(lines: string[]): { text: string; at: number } | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const r = JSON.parse(lines[i]) as {
        type?: string;
        timestamp?: string;
        data?: { content?: unknown };
      };
      if (r.type !== 'assistant.message' || typeof r.data?.content !== 'string') continue;
      const text = r.data.content.trim();
      if (text) return { text, at: Date.parse(r.timestamp ?? '') || 0 };
    } catch {
      // a cut line
    }
  }
  return undefined;
}

/** Commands that ask for a password or passphrase in the terminal. */
const LOGIN_COMMAND =
  /(^|[\s;&|(])(ssh|scp|sftp|sudo|su|passwd|rsync|ssh-add|ssh-copy-id|kinit|docker login|mysql\s[^|;&]*-p)(\s|$)/;
/** …but not over a shared ssh connection already open (ControlPath without
 *  ControlMaster=yes reuses it), nor in batch mode: those never ask. */
const NO_PROMPT = /BatchMode=yes|sudo\s+-n\b/;

function asksPassword(command: string): boolean {
  if (!LOGIN_COMMAND.test(command) || NO_PROMPT.test(command)) return false;
  // Over a shared ssh connection already open: never asks (opening one does)
  const reuses = /ControlPath=/.test(command) && !/ControlMaster=(yes|auto)/.test(command);
  return !reuses;
}

/**
 * Copilot most likely waits for the user to type a password: the last thing
 * it did is a terminal command that logs in somewhere (ssh, scp, sudo...),
 * started a few seconds ago and not finished. Told by its own records (our
 * hooks write them at once), never by reading terminal output: watching every
 * command's output made the VS Code window run out of memory. Undefined when
 * not; else that record's key.
 */
export function copilotAsksSecret(lines: string[], now: number): string | undefined {
  const prompt = passwordPrompt(lines);
  if (!prompt) return undefined;
  const ageSec = (now - prompt.at) / 1000;
  // Left at the prompt when it stopped: shown until the user has likely typed it
  if (prompt.stopped) return ageSec < COPILOT_SECRET_SHOWN_SEC ? prompt.id : undefined;
  return ageSec >= COPILOT_SECRET_WAIT_SEC ? prompt.id : undefined;
}

/** Copilot ended its turn at a password prompt: that stop waits for the user,
 *  however long ago, and is nothing to pass on. */
export function copilotStoppedAtPrompt(lines: string[]): boolean {
  return passwordPrompt(lines)?.stopped === true;
}

/**
 * The login command Copilot is at, from the end of its records: todo updates
 * and the turn's end don't count. One that is the last thing it ran before
 * stopping is still at its password prompt (Copilot hands the terminal over
 * and ends its turn); otherwise it must still be running.
 */
function passwordPrompt(lines: string[]): { id: string; at: number; stopped: boolean } | undefined {
  let stopped = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    let r: {
      type?: string;
      id?: string;
      timestamp?: string;
      data?: { toolName?: string; arguments?: { command?: unknown } };
    };
    try {
      r = JSON.parse(lines[i]) as typeof r;
    } catch {
      continue;
    }
    if (r.type === 'agent.stop' || r.type === 'assistant.turn_end') {
      stopped = true;
      continue;
    }
    if (r.type === 'assistant.message') continue;
    const tool = r.data?.toolName ?? '';
    if (r.type === 'tool.execution_complete') {
      if (!stopped) return undefined; // it went on after this tool
      continue; // its start says what it was
    }
    if (r.type !== 'tool.execution_start') return undefined;
    if (/todo/i.test(tool)) continue;
    if (!r.id || !/terminal/i.test(tool)) return undefined;
    const command = r.data?.arguments?.command;
    if (typeof command !== 'string' || !asksPassword(command)) return undefined;
    return { id: r.id, at: Date.parse(r.timestamp ?? '') || 0, stopped };
  }
  return undefined;
}
