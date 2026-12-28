import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { AGENT_NOTES_FILE } from './constants.js';

/** What the user said about a session: its name in the office and what it is for. */
export interface AgentNote {
  name?: string;
  note?: string;
}

function file(): string {
  return path.join(os.homedir(), '.pixel-agents', AGENT_NOTES_FILE);
}

/**
 * ~/.pixel-agents/agent-notes.json, kept by session id so a chat keeps its
 * name and description across reloads and hot swaps.
 */
export class AgentNotes {
  private notes: Record<string, AgentNote> = {};
  /** The file's mtime when last read: written elsewhere (another window, by hand), it is read again. */
  private readAt = -1;

  constructor() {
    this.reload();
  }

  /** The file as it is now: another window may have written it since. */
  private reload(): void {
    try {
      const mtime = fs.statSync(file()).mtimeMs;
      const read: unknown = JSON.parse(fs.readFileSync(file(), 'utf8'));
      if (read && typeof read === 'object' && !Array.isArray(read)) {
        this.notes = read as Record<string, AgentNote>;
      }
      this.readAt = mtime; // only once read whole: one caught mid-write is tried again
    } catch {
      // none yet (or mid-write: keep what we have)
    }
  }

  get(sessionId: string): AgentNote {
    try {
      if (fs.statSync(file()).mtimeMs !== this.readAt) this.reload();
    } catch {
      // none yet
    }
    return this.notes[sessionId] ?? {};
  }

  /** Change one field; an empty value removes it. */
  set(sessionId: string, field: keyof AgentNote, value: string): void {
    // Or this window's old copy would write back over another window's change
    this.reload();
    const entry = { ...this.get(sessionId) };
    const trimmed = value.trim();
    if (trimmed) entry[field] = trimmed;
    else delete entry[field];
    if (entry.name || entry.note) this.notes[sessionId] = entry;
    else delete this.notes[sessionId];
    try {
      fs.mkdirSync(path.dirname(file()), { recursive: true });
      fs.writeFileSync(file(), `${JSON.stringify(this.notes, null, 2)}\n`);
    } catch (e) {
      console.error('[Pixel Agents] could not save agent notes:', e);
    }
  }
}
