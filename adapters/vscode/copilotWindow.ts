import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import { WHITEBOARD_DIR } from '../../core/src/constants.js';
import type { AgentStateStore } from '../../server/src/agentStateStore.js';
import { copilotReply } from '../../server/src/copilotReply.js';
import {
  COPILOT_CHAT_DIR,
  COPILOT_MAX_WAITERS,
  COPILOT_POLL_MS,
  COPILOT_REPLIES_DIR,
  COPILOT_REPLY_SETTLE_MS,
  COPILOT_TRANSCRIPTS_DIR,
  COPILOT_WAITERS_FILE,
} from './constants.js';
import type { Notebook } from './notebook.js';

/**
 * The window: Copilot (the user's other agent, which runs the whiteboard's
 * notes) has no character, so its replies come by pigeon. A note sent from the
 * whiteboard asks Copilot to put its final report in
 * ~/.pixel-agents/whiteboard/replies/<title>.md — a drop box, not an archive
 * (Copilot's own transcript only records a turn when the next one starts, so
 * a finished reply would show up there only after the user's next message).
 * While a reply sits there the pigeon waits at the window, and the agent that
 * pinned the note walks over and takes it itself once the file has settled
 * (it goes into its chat). A reply nobody waits for stays until the user
 * clicks the window and reads it; then the file is deleted and the pigeon
 * flies off.
 */
export class CopilotWindow {
  private timer: ReturnType<typeof setInterval> | null = null;
  private mailKey = '';
  /** Agents whose whiteboard note went to Copilot, by the note's title. */
  private waiters: Waiter[] = readWaiters();

  constructor(
    private readonly store: AgentStateStore,
    private readonly notebook: Notebook,
    private readonly workspaceStorage: string,
    private readonly deliver: (id: number, text: string) => Promise<string>,
  ) {}

  start(): void {
    this.refresh();
    this.timer = setInterval(() => this.refresh(), COPILOT_POLL_MS);
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Tell the office whether a reply waits, and who waits for it; `force` re-sends. */
  refresh(force = false): void {
    const titles = replyTitles();
    this.handOverSettled(titles);
    const ids = this.waitingFor(titles).map((w) => w.id);
    const waiting = titles.length > 0;
    const key = `${waiting}:${ids.join(',')}`;
    if (key === this.mailKey && !force) return;
    this.mailKey = key;
    this.store.broadcast({ type: 'copilotMail', waiting, ids });
  }

  /** A whiteboard note went to Copilot: the agent that wrote it waits for the answer. */
  awaitReply(title: string, agentId: number | undefined): void {
    const session = agentId === undefined ? undefined : this.store.get(agentId)?.sessionId;
    if (!session) return;
    this.waiters = this.waiters.filter((w) => w.title !== title);
    this.waiters.push({ session, title });
    this.saveWaiters();
  }

  /** The waiters whose reply has come, as the agents they are now (ids change across reloads). */
  private waitingFor(titles: string[]): Array<Waiter & { id: number }> {
    const out: Array<Waiter & { id: number }> = [];
    for (const w of this.waiters) {
      if (!titles.includes(w.title)) continue;
      for (const [id, agent] of this.store.entries()) {
        if (agent.sessionId === w.session) out.push({ ...w, id });
      }
    }
    return out;
  }

  /** The window was clicked: a reply in the drop box, else what Copilot's transcript has. */
  async open(): Promise<void> {
    const titles = replyTitles();
    if (titles.length === 0) {
      await this.showTranscript();
      return;
    }
    const title =
      titles.length === 1
        ? titles[0]
        : await vscode.window.showQuickPick(titles, { placeHolder: '要看哪一封 Copilot 的回覆？' });
    if (!title) return;
    const file = replyPath(title);
    let body: string;
    try {
      body = fs.readFileSync(file, 'utf8').trim();
    } catch {
      this.refresh();
      return;
    }
    await this.notebook.show(`Copilot：${title}`, `# Copilot 的回覆：${title}\n\n${body}\n`);
    const waiter = this.waitingFor([title])[0];
    if (!waiter) {
      this.discard(title); // nobody waits for it: read is done
      return;
    }
    const name = this.store.get(waiter.id)?.title ?? `Agent ${waiter.id}`;
    const pick = await vscode.window.showInformationMessage(
      `「${name}」在等 Copilot 對「${title}」的回覆，要交給它嗎？`,
      '交給它',
      '丟掉',
    );
    if (pick === '丟掉') {
      this.discard(title);
      return;
    }
    if (pick !== '交給它') return; // closed: the pigeon stays, ask again next click
    const how = await this.deliver(
      waiter.id,
      `[窗戶] Copilot 回覆了你貼在白板的「${title}」，讀完再接著做：\n\n${body}`,
    );
    this.discard(title); // the agent's message carries the reply now
    if (how === 'sent' || how === 'relayed')
      void vscode.window.showInformationMessage(`已交給「${name}」。`);
    else if (how === 'mailed') {
      void vscode.window.showInformationMessage(
        `已放進「${name}」的遠端信箱，它做完這輪或你在那邊說一句話時會讀到。`,
      );
    } else if (how === 'input') {
      void vscode.window.showInformationMessage(
        `已放進「${name}」聊天室的輸入框，到那裡按 Enter 送出。`,
      );
    } else {
      void vscode.window.showInformationMessage(
        `回覆已複製到剪貼簿，請到「${name}」的聊天室貼上送出。`,
      );
    }
  }

  /** Replies being handed over (so a slow delivery isn't started twice). */
  private handing = new Set<string>();

  /**
   * The agent that waits for a reply takes it itself: once the reply file has
   * stopped changing (Copilot often writes a draft, then the full report),
   * it goes into that agent's chat and leaves the drop box. Only a delivery
   * that needs the user (left in an input box or the clipboard) is told.
   */
  private handOverSettled(titles: string[]): void {
    for (const waiter of this.waitingFor(titles)) {
      if (this.handing.has(waiter.title)) continue;
      let body: string;
      try {
        const file = replyPath(waiter.title);
        if (Date.now() - fs.statSync(file).mtimeMs < COPILOT_REPLY_SETTLE_MS) continue;
        body = fs.readFileSync(file, 'utf8').trim();
      } catch {
        continue;
      }
      this.handing.add(waiter.title);
      void this.handOver(waiter, body).finally(() => this.handing.delete(waiter.title));
    }
  }

  private async handOver(waiter: Waiter & { id: number }, body: string): Promise<void> {
    const name = this.store.get(waiter.id)?.title ?? `Agent ${waiter.id}`;
    let how: string;
    try {
      how = await this.deliver(
        waiter.id,
        `[窗戶] Copilot 回覆了你貼在白板的「${waiter.title}」，讀完再接著做：\n\n${body}`,
      );
    } catch {
      return; // stays in the drop box: tried again next round
    }
    this.discard(waiter.title);
    if (how === 'input') {
      void vscode.window.showInformationMessage(
        `Copilot 對「${waiter.title}」的回覆已放進「${name}」的輸入框，到那裡按 Enter 送出。`,
      );
    } else if (how !== 'sent' && how !== 'relayed' && how !== 'mailed') {
      void vscode.window.showInformationMessage(
        `Copilot 對「${waiter.title}」的回覆已複製到剪貼簿，請到「${name}」的聊天室貼上送出。`,
      );
    }
  }

  /** The reply is taken (or not wanted): out of the drop box, nobody waits for it. */
  private discard(title: string): void {
    try {
      fs.rmSync(replyPath(title), { force: true });
    } catch (e) {
      console.warn('[Pixel Agents] Window: could not remove the reply', e);
    }
    this.waiters = this.waiters.filter((w) => w.title !== title);
    this.saveWaiters();
    this.refresh();
  }

  /** No reply in the drop box: show what Copilot's newest transcript has (it may lag a turn). */
  private async showTranscript(): Promise<void> {
    const file = this.newestTranscript();
    let reply = null;
    try {
      reply = file ? copilotReply(file) : null;
    } catch {
      reply = null;
    }
    if (!reply) {
      void vscode.window.showInformationMessage('Copilot 還沒有回覆過。');
      return;
    }
    const note = reply.done
      ? ''
      : '\n\n> Copilot 的對話紀錄只寫到上一輪，最新的回報可能還沒出現；它把回報寫進回信箱時鴿子會來。\n';
    await this.notebook.show(
      'Copilot 的回覆',
      `# Copilot 最近的回覆\n\n**交代的事：** ${reply.prompt}${note}\n\n---\n\n${reply.text || '_（還沒寫任何文字）_'}\n`,
    );
  }

  private saveWaiters(): void {
    try {
      this.waiters = this.waiters.slice(-COPILOT_MAX_WAITERS);
      fs.mkdirSync(path.dirname(waitersPath()), { recursive: true });
      fs.writeFileSync(waitersPath(), JSON.stringify(this.waiters, null, 2));
    } catch {
      /* then only this window remembers them */
    }
  }

  /** The most recently written Copilot chat transcript of any workspace. */
  private newestTranscript(): string | null {
    let best: { file: string; mtime: number } | null = null;
    let workspaces: string[] = [];
    try {
      workspaces = fs.readdirSync(this.workspaceStorage);
    } catch {
      return null;
    }
    for (const ws of workspaces) {
      let chats: string[] = [];
      try {
        chats = fs.readdirSync(path.join(this.workspaceStorage, ws));
      } catch {
        continue;
      }
      for (const chat of chats) {
        if (chat.toLowerCase() !== COPILOT_CHAT_DIR) continue;
        const dir = path.join(this.workspaceStorage, ws, chat, COPILOT_TRANSCRIPTS_DIR);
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
            /* gone meanwhile */
          }
        }
      }
    }
    return best?.file ?? null;
  }
}

/** The drop box Copilot writes its final report to, one file per note. */
export function repliesDir(): string {
  return path.join(os.homedir(), '.pixel-agents', WHITEBOARD_DIR, COPILOT_REPLIES_DIR);
}

function replyPath(title: string): string {
  return path.join(repliesDir(), `${title}.md`);
}

/** The line added to a note sent to Copilot: where its final report goes. */
export function replyInstruction(title: string): string {
  return (
    `\n\n---\n最後一步：做完後（不論完成，或停下來等指示），把你給我的最終回報原文寫進 ` +
    `\`${replyPath(title)}\`（覆蓋即可，只寫這個檔）。那是暫存的回信箱，讀完就會被刪掉。` +
    '若你在別台電腦上、沒有這個路徑，就跳過這一步，在對話裡回報即可，不要自己建資料夾。'
  );
}

/** Replies waiting in the drop box, oldest first. */
function replyTitles(): string[] {
  const dir = repliesDir();
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.md') && !f.startsWith('.'))
      .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => a.t - b.t)
      .map((x) => x.f.replace(/\.md$/, ''));
  } catch {
    return [];
  }
}

interface Waiter {
  /** The waiting agent's session (its agent id changes across reloads). */
  session: string;
  /** The note's title: its reply comes as replies/<title>.md. */
  title: string;
}

function waitersPath(): string {
  return path.join(os.homedir(), '.pixel-agents', COPILOT_WAITERS_FILE);
}

function readWaiters(): Waiter[] {
  try {
    const list = JSON.parse(fs.readFileSync(waitersPath(), 'utf8')) as unknown;
    if (!Array.isArray(list)) return [];
    return list.filter(
      (w): w is Waiter => !!w && typeof w.session === 'string' && typeof w.title === 'string',
    );
  } catch {
    return [];
  }
}
