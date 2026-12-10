import {
  COPILOT_IDLE_SEC,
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
