import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import type { AgentStateStore } from '../../server/src/agentStateStore.js';
import {
  CONCLUSIONS_DIR,
  CONCLUSIONS_POLL_MS,
  CONCLUSIONS_REPLY_SUFFIX,
  CONCLUSIONS_SEEN_FILE,
} from './constants.js';
import type { Notebook } from './notebook.js';

/**
 * Conclusions: agents discuss among themselves (Claude Code's own SendMessage,
 * no user in the middle) and stop once they agree; the one that started it
 * writes the result to ~/.pixel-agents/conclusions/<topic>.md. Here that file
 * ends the talk at the meeting table and lies on the table's notebook (open,
 * a note on it) until the user reads it. The user may answer: the answer goes
 * to <topic>.reply.md, which the starter waits for in the background (a
 * background command's end wakes an idle Claude Code session), so it takes
 * the discussion up again by itself and rewrites the conclusion.
 */
export class Conclusions {
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Conclusion files the user has read, at the mtime they read them. */
  private seen: Record<string, number> = readSeen();
  /** mtimes the last poll saw: a change is a new (or revised) conclusion. */
  private known = new Map<string, number>();
  private shown = -1;

  constructor(
    private readonly store: AgentStateStore,
    private readonly notebook: Notebook,
  ) {}

  start(): void {
    fs.mkdirSync(dir(), { recursive: true });
    for (const f of list()) this.known.set(f.name, f.mtime); // there at start: no notice
    this.timer = setInterval(() => this.poll(), CONCLUSIONS_POLL_MS);
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** How many wait unread (the notebook's note); `force` re-sends. */
  refresh(force = false): void {
    const unread = this.unread().length;
    if (unread === this.shown && !force) return;
    this.shown = unread;
    this.store.broadcast({ type: 'conclusions', unread });
  }

  /** Whether there is anything to show (the meeting table's notebook shows these first). */
  any(): boolean {
    return list().length > 0;
  }

  private poll(): void {
    const files = list();
    for (const f of files) {
      if (this.known.get(f.name) === f.mtime) continue;
      if (Date.now() - f.mtime < CONCLUSIONS_POLL_MS) continue; // still being written
      this.known.set(f.name, f.mtime);
      this.reached(f.name);
    }
    this.refresh();
  }

  /** A discussion reached (or revised) its conclusion: the talk is over. */
  private reached(name: string): void {
    const everyone = [...this.store.keys()].filter((id) => id > 0);
    this.store.broadcast({ type: 'meetingEnded', ids: everyone });
    const topic = topicOf(name);
    void vscode.window.showInformationMessage(`討論有結論了：${topic}`, '查看').then((pick) => {
      if (pick) void this.review(name);
    });
  }

  /** The meeting table's notebook was clicked: the conclusions, unread first. */
  async open(): Promise<void> {
    const files = list().sort((a, b) => b.mtime - a.mtime);
    if (files.length === 0) {
      void vscode.window.showInformationMessage('還沒有討論出結論。');
      return;
    }
    const unread = new Set(this.unread());
    const ordered = [...files.filter((f) => unread.has(f.name)), ...files.filter((f) => !unread.has(f.name))];
    const pick =
      ordered.length === 1
        ? ordered[0]
        : (
            await vscode.window.showQuickPick(
              ordered.map((f) => ({
                label: `${unread.has(f.name) ? '● ' : ''}${topicOf(f.name)}`,
                description: new Date(f.mtime).toLocaleString(),
                f,
              })),
              { placeHolder: '要看哪一份結論？（● 還沒看過）' },
            )
          )?.f;
    if (pick) await this.review(pick.name);
  }

  /** Show one conclusion; the user may answer it, which sends them back to it. */
  private async review(name: string): Promise<void> {
    const file = path.join(dir(), name);
    let text: string;
    let mtime: number;
    try {
      text = fs.readFileSync(file, 'utf8');
      mtime = fs.statSync(file).mtimeMs;
    } catch {
      return;
    }
    const topic = topicOf(name);
    await this.notebook.show(`結論：${topic}`, text);
    this.seen[name] = mtime;
    writeSeen(this.seen);
    this.refresh();
    const answer = await vscode.window.showInputBox({
      title: `回覆「${topic}」`,
      prompt: '寫下你的意見，他們會再討論一次、更新結論（留空＝看過了，不回）',
      ignoreFocusOut: true,
    });
    const reply = answer?.trim();
    if (!reply) return;
    try {
      fs.writeFileSync(path.join(dir(), `${topic}${CONCLUSIONS_REPLY_SUFFIX}`), `${reply}\n`);
      void vscode.window.showInformationMessage(
        `已回覆「${topic}」。發起討論的那個聊天室若還在等，會自己醒來接著討論；等太久已經結束的話，到那個聊天室說一句「看回覆」。`,
      );
    } catch (e) {
      void vscode.window.showErrorMessage(`回覆存不進去：${String(e)}`);
    }
  }

  private unread(): string[] {
    return list()
      .filter((f) => (this.seen[f.name] ?? 0) < f.mtime)
      .map((f) => f.name);
  }
}

function dir(): string {
  return path.join(os.homedir(), '.pixel-agents', CONCLUSIONS_DIR);
}

function topicOf(name: string): string {
  return name.replace(/\.md$/, '');
}

/** The conclusions (not the user's replies, not hidden files), with their mtimes. */
function list(): Array<{ name: string; mtime: number }> {
  try {
    return fs
      .readdirSync(dir())
      .filter((f) => f.endsWith('.md') && !f.endsWith(CONCLUSIONS_REPLY_SUFFIX) && !f.startsWith('.'))
      .map((name) => {
        try {
          return { name, mtime: fs.statSync(path.join(dir(), name)).mtimeMs };
        } catch {
          return null;
        }
      })
      .filter((f): f is { name: string; mtime: number } => f !== null);
  } catch {
    return [];
  }
}

function readSeen(): Record<string, number> {
  try {
    const seen: unknown = JSON.parse(fs.readFileSync(path.join(dir(), CONCLUSIONS_SEEN_FILE), 'utf8'));
    return seen && typeof seen === 'object' && !Array.isArray(seen) ? (seen as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function writeSeen(seen: Record<string, number>): void {
  try {
    fs.mkdirSync(dir(), { recursive: true });
    fs.writeFileSync(path.join(dir(), CONCLUSIONS_SEEN_FILE), JSON.stringify(seen));
  } catch {
    // only the notebook's note: it shows again next time
  }
}
