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
  COPILOT_REPLY_MAX_WAIT_MS,
  COPILOT_REPLY_SETTLE_MS,
  COPILOT_STOP_NOTE_WINDOW_MS,
  COPILOT_TAKING_STALE_MS,
  COPILOT_TRANSCRIPTS_DIR,
  COPILOT_WAITERS_FILE,
  WHITEBOARD_SENT_DIR,
} from './constants.js';
import type { Notebook } from './notebook.js';
import { datedRecords } from './recordFile.js';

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
    /** Copilot is still writing (CopilotWatch's green light). */
    private readonly copilotWorking: () => boolean = () => false,
  ) {}

  start(): void {
    restoreUnfinished();
    this.refresh();
    this.timer = setInterval(() => this.refresh(), COPILOT_POLL_MS);
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Tell the office whether a reply waits, and who waits for it; `force` re-sends. */
  refresh(force = false): void {
    this.waiters = readWaiters(); // another copy of the extension may have changed them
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
    this.waiters = readWaiters().filter((w) => w.title !== title);
    this.waiters.push({ session, title, at: Date.now() });
    this.saveWaiters();
  }

  /**
   * Copilot stopped (done, or asking something) without writing the drop box:
   * the pigeon carries its last words to the agent waiting for the newest
   * note anyway, once per stop. That agent keeps waiting for the final report.
   */
  copilotStopped(key: string, words: { text: string; at: number } | undefined): void {
    this.waiters = readWaiters();
    const waiter = this.waiters[this.waiters.length - 1];
    if (!waiter || waiter.done || !words || waiter.stop === key) return;
    // Long after the note, Copilot is likely on something else
    if (waiter.at !== undefined && words.at - waiter.at > COPILOT_STOP_NOTE_WINDOW_MS) return;
    // Said before the note went (or a note from before notes were timed: the
    // user may have handed that over already)
    if (waiter.at === undefined || words.at < waiter.at) return;
    const file = replyPath(waiter.title);
    // Copilot wrote its report: that goes (or is going: taken out to be handed over)
    if (
      fs.existsSync(file) ||
      fs.existsSync(file + TAKING_SUFFIX) ||
      this.handing.has(waiter.title)
    )
      return;
    waiter.stop = key;
    this.saveWaiters();
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(
        file,
        `${STOPPED_MARK}\nCopilot 停下來了，但沒寫回信箱。它最後說：\n\n${words.text}\n`,
      );
    } catch (e) {
      console.warn('[Pixel Agents] Window: could not write the stop note', e);
    }
    this.refresh();
  }

  /** The waiters whose reply has come, as the agents they are now (ids change across reloads). */
  private waitingFor(titles: string[]): Array<Waiter & { id: number }> {
    const out: Array<Waiter & { id: number }> = [];
    for (const w of this.waiters) {
      // Done ones too: a later reply to the same note (a correction) goes to its author as well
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
    // Its agent is taking it already (handOverSettled): only shown
    if (this.handing.has(title)) return;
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
    // Handed over on its own while the question was open
    if (this.handing.has(title) || !fs.existsSync(file)) return;
    const how = await this.deliver(waiter.id, pigeonReport(title, body));
    // The agent's message carries the reply now (unless Copilot wrote more meanwhile)
    if (replyHolds(title, body)) this.discard(title);
    else this.refresh();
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
      const file = replyPath(waiter.title);
      const taking = file + TAKING_SUFFIX;
      let body: string;
      try {
        const age = Date.now() - fs.statSync(file).mtimeMs;
        if (age < COPILOT_REPLY_SETTLE_MS) continue;
        // Copilot still at it: the reply may be a draft of the full report
        if (this.copilotWorking() && age < COPILOT_REPLY_MAX_WAIT_MS) continue;
        // Taken out of the drop box first: only one taker gets it (another
        // window, or the old copy of this extension while a new one takes over)
        fs.renameSync(file, taking);
        body = fs.readFileSync(taking, 'utf8').trim();
      } catch {
        continue;
      }
      this.handing.add(waiter.title);
      void this.handOver(waiter, body, taking).finally(() => this.handing.delete(waiter.title));
    }
  }

  private async handOver(
    waiter: Waiter & { id: number },
    body: string,
    taking: string,
  ): Promise<void> {
    const name = this.store.get(waiter.id)?.title ?? `Agent ${waiter.id}`;
    const stopped = body.startsWith(STOPPED_MARK);
    let how: string;
    try {
      how = await this.deliver(
        waiter.id,
        stopped
          ? pigeonStopped(waiter.title, body.slice(STOPPED_MARK.length).trim())
          : pigeonReport(waiter.title, body),
      );
    } catch {
      putBack(taking, replyPath(waiter.title)); // tried again next round
      this.refresh();
      return;
    }
    fs.rmSync(taking, { force: true });
    // Words from a stop, not the final report: the agent keeps waiting for that.
    // A report Copilot wrote meanwhile is a new reply in the drop box: it goes next.
    if (stopped) this.refresh();
    else this.markDone(waiter.title);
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
    this.markDone(title);
  }

  /** Nobody waits for this note any more. Kept, marked done: the newest note
   *  stays known (a stop must not go to an older one). */
  private markDone(title: string): void {
    this.waiters = readWaiters();
    for (const w of this.waiters) if (w.title === title) w.done = true;
    removeSentNote(title);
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
/** The note itself, filed in whiteboard/sent/ when it went: answered, it goes too. */
function removeSentNote(title: string): void {
  const sent = path.join(os.homedir(), '.pixel-agents', WHITEBOARD_DIR, WHITEBOARD_SENT_DIR);
  try {
    for (const f of fs.readdirSync(sent)) {
      // <ISO stamp>-<title>.md, the stamp's ':' and '.' made '-'
      if (
        /^\d{4}-\d{2}-\d{2}T[\d-]+Z-/.test(f) &&
        f.replace(/^\d{4}-\d{2}-\d{2}T[\d-]+Z-/, '') === `${title}.md`
      ) {
        fs.rmSync(path.join(sent, f), { force: true });
      }
    }
  } catch {
    // no sent folder
  }
}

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
  return datedRecords(repliesDir()).map((x) => x.f.replace(/\.md$/, ''));
}

interface Waiter {
  /** The waiting agent's session (its agent id changes across reloads). */
  session: string;
  /** The note's title: its reply comes as replies/<title>.md. */
  title: string;
  /** When the note went to Copilot (ms). */
  at?: number;
  /** The Copilot stop already sent on for this note (copilotStopped), so it goes once. */
  stop?: string;
  /** Its final report was taken or thrown away: nobody waits any more. */
  done?: boolean;
}

/** First line of a reply the office wrote for Copilot (it stopped without one): not its final report. */
const STOPPED_MARK = '<!-- pixel-agents: copilot stopped -->';
/** A reply being handed over (out of the drop box until delivered). */
const TAKING_SUFFIX = '.taking';

/** Back into the drop box, unless Copilot has written a newer reply there. */
function putBack(taking: string, file: string): void {
  try {
    if (fs.existsSync(file)) fs.rmSync(taking, { force: true });
    else fs.renameSync(taking, file);
  } catch {
    // gone
  }
}

/** Hand-overs a closed window never finished go back into the drop box. */
function restoreUnfinished(): void {
  const dir = repliesDir();
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith(TAKING_SUFFIX)) continue;
      const taking = path.join(dir, f);
      // Recent ones may still be on their way (the old copy during an update);
      // ctime: the rename's time (mtime stays the reply's)
      if (Date.now() - fs.statSync(taking).ctimeMs < COPILOT_TAKING_STALE_MS) continue;
      putBack(taking, taking.slice(0, -TAKING_SUFFIX.length));
    }
  } catch {
    // no drop box yet
  }
}

/** The drop box still holds exactly what was read (Copilot hasn't written since). */
function replyHolds(title: string, body: string): boolean {
  try {
    return fs.readFileSync(replyPath(title), 'utf8').trim() === body;
  } catch {
    return false;
  }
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

/** What an agent gets with a pigeon: Copilot's report, and that the user hears the outcome
 *  (an agent that read it and ended its turn without a word left the user guessing). */
function pigeonReport(title: string, body: string): string {
  return (
    `[窗戶] Copilot 回覆了你貼在白板的「${title}」。讀完再接著做；這一輪結束前一定要用幾句話跟使用者說結論：` +
    'Copilot 做了什麼、結果成功還是哪裡不對（照它的回報，不要猜）、接下來你要做什麼或要使用者決定什麼。' +
    `不要讀完就安靜結束。\n\n${body}`
  );
}

/** A pigeon with Copilot's words from a stop (it may be asking the user something). */
function pigeonStopped(title: string, words: string): string {
  return (
    `[窗戶] Copilot 做你貼在白板的「${title}」做到一半停下來了（可能在問使用者）。` +
    '讀完一定要跟使用者說：它停在哪一步、為什麼停、要使用者去 Copilot 那邊做什麼（例如輸入密碼、按允許），或不用管。' +
    `不要讀完就安靜結束。\n\n${words}`
  );
}
