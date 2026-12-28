import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { lastPromptAt } from '../../server/src/lastReply.js';
import { LEFT_CHATS_FILE, LEFT_CHATS_KEPT_MS, PIXEL_AGENTS_DIR } from './constants.js';

/**
 * Chats sent out of the office (the card's ×, or the stale sweep) whose
 * Claude Code process still runs. A panel reload adopts every running
 * session, so without this each one came back minutes later. Kept in
 * ~/.pixel-agents/left-chats.json by session id, with when it left: one the
 * user has typed into since comes back, the rest stay out.
 */
export class LeftChats {
  /** Read fresh each time: another VS Code window shares the file. */
  private read(): Record<string, number> {
    const left: Record<string, number> = {};
    try {
      const read: unknown = JSON.parse(fs.readFileSync(file(), 'utf8'));
      if (read && typeof read === 'object' && !Array.isArray(read)) {
        for (const [id, at] of Object.entries(read as Record<string, unknown>))
          if (typeof at === 'number') left[id] = at;
      }
    } catch {
      // none yet
    }
    return left;
  }

  /** It left the office now. */
  record(sessionId: string): void {
    const now = Date.now();
    const left = this.read();
    left[sessionId] = now;
    for (const [id, at] of Object.entries(left)) if (now - at > LEFT_CHATS_KEPT_MS) delete left[id];
    try {
      fs.writeFileSync(file(), JSON.stringify(left));
    } catch {
      // then it may come back on the next reload
    }
  }

  /** It left, and the user hasn't typed into it since. */
  staysOut(sessionId: string, transcript: string): boolean {
    const at = this.read()[sessionId];
    if (at === undefined) return false;
    const prompted = lastPromptAt(transcript);
    return prompted === undefined || prompted <= at;
  }
}

function file(): string {
  return path.join(os.homedir(), PIXEL_AGENTS_DIR, LEFT_CHATS_FILE);
}
