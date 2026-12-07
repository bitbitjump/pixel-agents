import * as fs from 'fs';

/** How much of a Copilot transcript's end to read for its last reply. */
const COPILOT_TAIL_BYTES = 2 * 1024 * 1024;
/** Copilot's own notices handed back as a user message (a terminal finished, …). */
const NOTICE_PREFIX = '[';
/** A request sent through the chat command leaves no `user.message` record:
 *  a pause this long before Copilot speaks again starts a new request too. */
const REQUEST_GAP_MS = 5 * 60 * 1000;
/** The prompt when the transcript didn't record it. */
const UNRECORDED_PROMPT = '（Copilot 沒記下這次的指示）';

interface CopilotRecord {
  type?: string;
  timestamp?: string;
  data?: { content?: unknown; messageId?: string; toolRequests?: unknown[] };
}

export interface CopilotReply {
  /** The user's request this answers (its first line). */
  prompt: string;
  /** Everything Copilot wrote since that request. */
  text: string;
  /** The reply is finished: its last message asked for no tool and the turn ended. */
  done: boolean;
  /** The last message's id (a finished reply's identity, for read / unread). */
  id: string | null;
}

/**
 * Copilot's latest reply from its chat transcript's JSONL lines
 * (workspaceStorage/<id>/GitHub.copilot-chat/transcripts/<session>.jsonl):
 * `user.message` starts a request, `assistant.message` carries text and tool
 * requests, `assistant.turn_end` closes each model call.
 */
export function copilotReplyFromLines(lines: string[]): CopilotReply | null {
  const records: CopilotRecord[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line) as CopilotRecord);
    } catch {
      // the cut-off first line of the tail, or a half-written last one
    }
  }
  let start = -1;
  let typed = false;
  const time = (r: CopilotRecord | undefined) => (r?.timestamp ? Date.parse(r.timestamp) : NaN);
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i];
    const content = r.data?.content;
    if (r.type === 'user.message' && typeof content === 'string' && !content.startsWith(NOTICE_PREFIX)) {
      start = i;
      typed = true;
      break;
    }
    if (i > 0 && time(r) - time(records[i - 1]) >= REQUEST_GAP_MS) {
      start = i - 1; // the new request begins after the pause
      break;
    }
  }
  if (start < 0) {
    if (!records.some((r) => r.type === 'assistant.message')) return null;
    start = -1; // the whole tail is one request
  }
  const promptText = typed ? String(records[start].data?.content ?? '') : '';
  const prompt = typed
    ? (promptText.split('\n').find((l) => l.trim()) ?? '').replace(/^#+\s*/, '').trim()
    : UNRECORDED_PROMPT;
  const texts: string[] = [];
  let last: CopilotRecord | null = null;
  let lastIndex = -1;
  for (let i = start + 1; i < records.length; i++) {
    const r = records[i];
    if (r.type !== 'assistant.message') continue;
    last = r;
    lastIndex = i;
    const content = r.data?.content;
    if (typeof content === 'string' && content.trim()) texts.push(content.trim());
  }
  const after = records.slice(lastIndex + 1).map((r) => r.type);
  const done =
    !!last &&
    (last.data?.toolRequests?.length ?? 0) === 0 &&
    after.includes('assistant.turn_end') &&
    !after.includes('assistant.turn_start') &&
    !after.includes('user.message');
  return { prompt, text: texts.join('\n\n'), done, id: last?.data?.messageId ?? null };
}

/** Copilot's latest reply, read from the end of its transcript file. */
export function copilotReply(file: string): CopilotReply | null {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - COPILOT_TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    return copilotReplyFromLines(buf.toString('utf8').split('\n'));
  } finally {
    fs.closeSync(fd);
  }
}
