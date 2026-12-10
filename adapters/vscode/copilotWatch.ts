import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

import {
  CHAT_OPEN_COMMAND,
  COPILOT_CHAT_DIR,
  COPILOT_POLL_MS,
  COPILOT_STOPPED_SHOWN_SEC,
  COPILOT_TAIL_BYTES,
  COPILOT_TRANSCRIPTS_DIR,
} from './constants.js';
import { copilotNeeds } from './copilotState.js';

/**
 * Keeps an eye on Copilot (the user's other agent) so it isn't forgotten:
 * when it waits for permission, or has stopped, the status bar says so and a
 * notice comes once (Open Copilot / Got it). The newest transcript of any
 * workspace counts; one more than a day old is left alone.
 */
export class CopilotWatch {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  /** States already told (and those the user said "got it" to). */
  private told = new Set<string>();
  private dismissed = new Set<string>();

  constructor(private readonly workspaceStorage: string) {
    this.item.command = CHAT_OPEN_COMMAND;
  }

  start(): void {
    this.timer = setInterval(() => this.check(), COPILOT_POLL_MS);
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.item.dispose();
  }

  private check(): void {
    const file = newestTranscript(this.workspaceStorage);
    const state = file ? copilotNeeds(tail(file), Date.now()) : undefined;
    // A stop long ago was seen to (or forgotten for good): the bar stays clear
    const stale = state?.kind === 'stopped' && state.ageSec > COPILOT_STOPPED_SHOWN_SEC;
    if (!state || stale || this.dismissed.has(state.key)) {
      this.item.hide();
      return;
    }
    const text =
      state.kind === 'tool'
        ? `Copilot 卡在「${state.tool ?? '工具'}」：可能在等你同意（或指令跑很久）`
        : 'Copilot 停下來了：做完了，或在等你';
    this.item.text = state.kind === 'tool' ? `$(warning) ${text}` : `$(bell) ${text}`;
    this.item.tooltip = '點一下打開 Copilot';
    this.item.show();
    if (this.told.has(state.key)) return;
    this.told.add(state.key);
    const OPEN = '打開 Copilot';
    const OK = '知道了';
    const show =
      state.kind === 'tool'
        ? vscode.window.showWarningMessage
        : vscode.window.showInformationMessage;
    void show(`${text}。`, OPEN, OK).then((pick) => {
      if (pick === OPEN) void vscode.commands.executeCommand(CHAT_OPEN_COMMAND);
      if (pick === OK) {
        this.dismissed.add(state.key);
        this.item.hide();
      }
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
