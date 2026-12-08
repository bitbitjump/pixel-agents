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
import { agentThatWrote } from './fileAuthor.js';
import type { Notebook } from './notebook.js';

/** Hands a message to an agent (terminal, chat tab or remote mailbox); says where it went. */
export type SendToAgent = (id: number, text: string) => Promise<string>;

/**
 * Conclusions: agents discuss among themselves (Claude Code's own SendMessage,
 * no user in the middle) and stop once they agree; the one that started it
 * writes the result to ~/.pixel-agents/conclusions/<topic>.md. Here that file
 * ends the talk at the meeting table and lies on the table's notebook (open,
 * a note on it) until the user reads it. The user may answer: the answer goes
 * to <topic>.reply.md, which the starter waits for in the background (a
 * background command's end wakes an idle Claude Code session), so it takes
 * the discussion up again by itself and rewrites the conclusion. A reload or a
 * restart ends that wait, so when no process is waiting any more the answer
 * goes straight to the agent that wrote the conclusion instead.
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
    private readonly send: SendToAgent,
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
    const answer = await vscode.window.showInputBox({
      title: `回覆「${topic}」`,
      prompt: '寫下你的意見，他們會再討論一次、更新結論（留空按 Enter＝看過了不回；Esc＝晚點再說，便利貼留著）',
      ignoreFocusOut: true,
    });
    // The note comes off once the user has answered (or said "read, no answer"
    // with an empty box); closing the box with Esc leaves it for later
    if (answer === undefined) return;
    this.seen[name] = mtime;
    writeSeen(this.seen);
    this.refresh();
    const reply = answer.trim();
    if (!reply) return;
    const replyFile = path.join(dir(), `${topic}${CONCLUSIONS_REPLY_SUFFIX}`);
    try {
      fs.writeFileSync(replyFile, `${reply}\n`);
    } catch (e) {
      void vscode.window.showErrorMessage(`回覆存不進去：${String(e)}`);
      return;
    }
    if (someoneWaitsFor(replyFile)) {
      void vscode.window.showInformationMessage(`已回覆「${topic}」：發起討論的聊天室正在等，會自己醒來接著討論。`);
      return;
    }
    // Nobody waits any more (the chat was restarted): hand it to the one that wrote it
    const author = agentThatWrote(this.store, path.join(dir(), name));
    if (author === undefined) {
      void vscode.window.showWarningMessage(
        `已存下回覆，但沒有聊天室在等，也找不到是誰寫了「${topic}」。到發起討論的聊天室說一句「看回覆：${topic}」。`,
      );
      return;
    }
    try {
      fs.rmSync(replyFile, { force: true });
    } catch {
      /* it is only read once anyway */
    }
    const note = await this.send(
      author,
      `[會議桌筆記本] 使用者回覆了結論「${topic}」（${path.join(dir(), name)}）：\n${reply}\n\n` +
        '照 ~/.claude/CLAUDE.md 的討論規則：帶著這個意見跟原本的對象再談，改寫同一份結論檔，再在背景等下一次回覆。',
    );
    void vscode.window.showInformationMessage(`發起的聊天室已經沒在等了，回覆直接交給它。${note}`);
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

/** Whether a process (the starter's background wait) has this reply file on its command line. */
function someoneWaitsFor(replyFile: string): boolean {
  const base = path.basename(replyFile);
  let pids: string[];
  try {
    pids = fs.readdirSync('/proc').filter((p) => /^\d+$/.test(p));
  } catch {
    return true; // no /proc (not Linux): leave it to the wait, as before
  }
  return pids.some((pid) => {
    try {
      return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(base);
    } catch {
      return false;
    }
  });
}
