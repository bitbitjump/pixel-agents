import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

import type { AgentStateStore } from '../../server/src/agentStateStore.js';
import {
  CHAT_OPEN_COMMAND,
  COPILOT_CHAT_DIR,
  COPILOT_POLL_MS,
  COPILOT_TAIL_BYTES,
  COPILOT_TRANSCRIPTS_DIR,
} from './constants.js';
import { type CopilotLight, copilotLight, copilotNeeds } from './copilotState.js';

/**
 * Keeps an eye on Copilot (the user's other agent) so it isn't forgotten: the
 * Copilot bot in the office shows it (copilotState): red while a tool waits
 * (most likely for the user's OK; that one also says so once, since Copilot
 * sits stuck until answered), yellow once it stopped, green while it works.
 * Clicking the bot opens Copilot and counts as having looked. The newest
 * transcript of any workspace counts; one more than a day old is left alone.
 */
export class CopilotWatch {
  private timer: ReturnType<typeof setInterval> | null = null;
  private shown: CopilotLight | null = null;
  /** Waits already told, and stops the user has looked at (by record). */
  private told = new Set<string>();
  private seen = new Set<string>();
  private lastKey: string | undefined;

  constructor(
    private readonly store: AgentStateStore,
    private readonly workspaceStorage: string,
  ) {}

  start(): void {
    this.check();
    this.timer = setInterval(() => this.check(), COPILOT_POLL_MS);
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Re-send the light (a webview that just loaded). */
  refresh(): void {
    this.shown = null;
    this.check();
  }

  /** The bot was clicked: open Copilot; a stop is now seen. */
  open(): void {
    if (this.lastKey) this.seen.add(this.lastKey);
    void vscode.commands.executeCommand(CHAT_OPEN_COMMAND);
    this.check();
  }

  private check(): void {
    const file = newestTranscript(this.workspaceStorage);
    const lines = file ? tail(file) : [];
    const now = Date.now();
    const needs = copilotNeeds(lines, now);
    this.lastKey = needs?.key;
    const light = file ? copilotLight(lines, now, this.seen) : 'idle';
    if (light !== this.shown) {
      this.shown = light;
      this.store.broadcast({ type: 'copilotState', state: light });
    }
    if (light !== 'waiting' || !needs || this.told.has(needs.key)) return;
    this.told.add(needs.key);
    const OPEN = '打開 Copilot';
    void vscode.window
      .showWarningMessage(
        `Copilot 卡在「${needs.tool ?? '工具'}」：可能在等你同意（或指令跑很久）。`,
        OPEN,
      )
      .then((pick) => {
        if (pick === OPEN) void vscode.commands.executeCommand(CHAT_OPEN_COMMAND);
      });
  }
}

function newestTranscript(workspaceStorage: string): string | undefined {
  let best: { file: string; mtime: number } | undefined;
  let spaces: string[] = [];
  try {
    spaces = fs.readdirSync(workspaceStorage);
  } catch {
    return undefined;
  }
  for (const space of spaces) {
    let chatDirs: string[] = [];
    try {
      chatDirs = fs
        .readdirSync(path.join(workspaceStorage, space))
        .filter((d) => d.toLowerCase() === COPILOT_CHAT_DIR);
    } catch {
      continue;
    }
    for (const chat of chatDirs) {
      const dir = path.join(workspaceStorage, space, chat, COPILOT_TRANSCRIPTS_DIR);
      let files: string[] = [];
      try {
        files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'));
      } catch {
        continue;
      }
      for (const f of files) {
        try {
          const mtime = fs.statSync(path.join(dir, f)).mtimeMs;
          if (!best || mtime > best.mtime) best = { file: path.join(dir, f), mtime };
        } catch {
          // gone
        }
      }
    }
  }
  if (!best || Date.now() - best.mtime > 24 * 60 * 60 * 1000) return undefined;
  return best.file;
}

function tail(file: string): string[] {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, COPILOT_TAIL_BYTES);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      return buf.toString('utf8').split('\n').filter(Boolean);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
}
