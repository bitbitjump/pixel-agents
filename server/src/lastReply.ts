import * as fs from 'fs';

/** How much of a transcript's end to read for its last reply. */
const LAST_REPLY_TAIL_BYTES = 2 * 1024 * 1024;

interface TranscriptRecord {
  type?: string;
  isMeta?: boolean;
  timestamp?: string;
  message?: { content?: unknown };
}

type Block = { type?: string; text?: string };

/** A prompt the user typed (not a tool result handed back to the model). */
function isUserPrompt(rec: TranscriptRecord): boolean {
  if (rec.type !== 'user' || rec.isMeta) return false;
  const content = rec.message?.content;
  if (typeof content === 'string') return content.trim().length > 0;
  if (!Array.isArray(content)) return false;
  const blocks = content as Block[];
  return !blocks.some((b) => b?.type === 'tool_result') && blocks.some((b) => b?.type === 'text');
}

/**
 * The text an agent wrote since the user's last prompt, from the transcript's
 * JSONL lines: every assistant text block of that turn, in order. Empty when
 * it hasn't written anything since.
 */
export function lastReplyFromLines(lines: string[]): string {
  const parts: string[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    let rec: TranscriptRecord;
    try {
      rec = JSON.parse(line) as TranscriptRecord;
    } catch {
      continue; // the cut-off first line of the tail, or a half-written last one
    }
    if (isUserPrompt(rec)) break;
    if (rec.type !== 'assistant' || !Array.isArray(rec.message?.content)) continue;
    const texts = (rec.message.content as Block[])
      .filter((b) => b?.type === 'text' && typeof b.text === 'string' && b.text.trim())
      .map((b) => b.text!.trim());
    if (texts.length) parts.unshift(texts.join('\n\n'));
  }
  return parts.join('\n\n');
}

/** The agent's last reply, read from the end of its transcript file. */
export function lastReply(file: string): string {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - LAST_REPLY_TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    return lastReplyFromLines(buf.toString('utf8').split('\n'));
  } finally {
    fs.closeSync(fd);
  }
}

/** When the user last typed a prompt into this transcript (ms), read from its end. */
export function lastPromptAt(file: string): number | undefined {
  let fd: number;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return undefined;
  }
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - LAST_REPLY_TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    return lastPromptAtFromLines(buf.toString('utf8').split('\n'));
  } catch {
    return undefined;
  } finally {
    fs.closeSync(fd);
  }
}

export function lastPromptAtFromLines(lines: string[]): number | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    let rec: TranscriptRecord;
    try {
      rec = JSON.parse(line) as TranscriptRecord;
    } catch {
      continue;
    }
    if (!isUserPrompt(rec)) continue;
    const at = Date.parse(rec.timestamp ?? '');
    if (Number.isFinite(at)) return at;
  }
  return undefined;
}
