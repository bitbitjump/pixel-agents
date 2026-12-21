import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import type { AgentStateStore } from '../../server/src/agentStateStore.js';
import { conclusionAuthor } from './conclusionAuthors.js';
import {
  CONCLUSIONS_ARCHIVE_DIR,
  CONCLUSIONS_DIR,
  CONCLUSIONS_POLL_MS,
  CONCLUSIONS_READ_KEPT_MS,
  CONCLUSIONS_REPLY_SUFFIX,
  CONCLUSIONS_SEEN_FILE,
  DONE_RECORDS_KEPT,
} from './constants.js';
import { agentThatWrote } from './fileAuthor.js';
import { keepNewest } from './keepNewest.js';
import type { Notebook } from './notebook.js';
import { isRecordFile } from './recordFile.js';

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
  /** Conclusions the sweep could not archive: not tried again (nor complained about) every poll. */
  private stuck = new Set<string>();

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
    this.seen = readSeen(); // other windows mark conclusions read too
    const files = list();
    for (const f of files) {
      if (this.known.get(f.name) === f.mtime) continue;
      if (Date.now() - f.mtime < CONCLUSIONS_POLL_MS) continue; // still being written
      this.known.set(f.name, f.mtime);
      // touched by a window that recorded it read (a reply, put back): not a new conclusion
      if ((this.seen[f.name] ?? 0) >= f.mtime) continue;
      this.reached(f.name);
    }
    this.sweepRead();
    this.refresh();
  }

  /** Read conclusions with no answer pending leave the table on their own after a day. */
  private sweepRead(): void {
    for (const name of this.readOnes(CONCLUSIONS_READ_KEPT_MS)) {
      if (this.stuck.has(name)) continue;
      if (!this.putAway(name, true)) this.stuck.add(name); // said once, not every poll
    }
  }

  /** Conclusions the user has read (and not answered, or answered and the answer was taken), older than `age`. */
  private readOnes(age = 0): string[] {
    const now = Date.now();
    return list()
      .filter((f) => (this.seen[f.name] ?? 0) >= f.mtime && now - f.mtime >= age)
      .filter(
        (f) => !fs.existsSync(path.join(dir(), `${topicOf(f.name)}${CONCLUSIONS_REPLY_SUFFIX}`)),
      )
      .map((f) => f.name);
  }

  /** Off the table into the archive, forgetting it was read; false when it could not move. */
  private putAway(name: string, quiet = false): boolean {
    if (!archive(name, quiet)) return false;
    this.markSeen(name, undefined);
    return true;
  }

  /** Record (or forget) that the user read a conclusion, over what other windows wrote. */
  private markSeen(name: string, mtime: number | undefined): void {
    this.seen = readSeen();
    if (mtime === undefined) delete this.seen[name];
    else this.seen[name] = mtime;
    writeSeen(this.seen);
  }

  /** Gone for good, from the table or the archive. */
  private remove(name: string, where = dir()): void {
    try {
      fs.rmSync(path.join(where, name), { force: true });
      if (where === dir())
        fs.rmSync(path.join(dir(), `${topicOf(name)}${CONCLUSIONS_REPLY_SUFFIX}`), { force: true });
    } catch (e) {
      void vscode.window.showErrorMessage(`刪不掉：${String(e)}`);
      return;
    }
    if (where === dir()) {
      this.markSeen(name, undefined);
      this.known.delete(name);
    }
  }

  /** A discussion reached (or revised) its conclusion: the talk is over. */
  private reached(name: string): void {
    const everyone = [...this.store.keys()].filter((id) => id > 0);
    this.store.broadcast({ type: 'meetingEnded', ids: everyone });
    const topic = topicOf(name);
    const todo = needsUser(readFile(path.join(dir(), name)));
    const ask = todo.length
      ? `　要你處理 ${todo.length} 件：${todo[0]}${todo.length > 1 ? '…' : ''}`
      : '';
    void vscode.window
      .showInformationMessage(`討論有結論了：${topic}${ask}`, '查看')
      .then((pick) => {
        if (pick) void this.review(name);
      });
  }

  /** The meeting table's notebook was clicked: the conclusions, unread first,
   *  each with what it asks of the user; done ones can be put away (archived). */
  async open(): Promise<void> {
    const files = list().sort((a, b) => b.mtime - a.mtime);
    const archived = list(archiveDir());
    if (files.length === 0 && archived.length === 0) {
      void vscode.window.showInformationMessage('還沒有討論出結論。');
      return;
    }
    const unread = new Set(this.unread());
    const ordered = [
      ...files.filter((f) => unread.has(f.name)),
      ...files.filter((f) => !unread.has(f.name)),
    ];
    type Item = vscode.QuickPickItem & { name?: string; action?: 'clearRead' | 'archive' };
    const archiveButton: vscode.QuickInputButton = {
      iconPath: new vscode.ThemeIcon('archive'),
      tooltip: `歸檔（只留最新 ${DONE_RECORDS_KEPT} 份）`,
    };
    const deleteButton: vscode.QuickInputButton = {
      iconPath: new vscode.ThemeIcon('trash'),
      tooltip: '刪掉',
    };
    const read = this.readOnes();
    const items: Item[] = [];
    if (read.length)
      items.push({
        label: `$(clear-all) 清掉看過的（${read.length}）`,
        description: '收進歸檔',
        alwaysShow: true,
        action: 'clearRead',
      });
    for (const f of ordered) {
      const todo = needsUser(readFile(path.join(dir(), f.name)));
      items.push({
        label: `${unread.has(f.name) ? '● ' : ''}${topicOf(f.name)}`,
        description: new Date(f.mtime).toLocaleString(),
        detail: todo.length ? `要你處理：${todo.join('；')}` : undefined,
        buttons: [archiveButton, deleteButton],
        name: f.name,
      });
    }
    if (archived.length)
      items.push({
        label: `$(archive) 已歸檔的結論（${archived.length}）`,
        alwaysShow: true,
        action: 'archive',
      });
    const qp = vscode.window.createQuickPick<Item>();
    qp.items = items;
    qp.placeholder =
      '要看哪一份結論？（● 還沒看過；右邊的按鈕＝歸檔／刪掉；看過的放一天會自己歸檔）';
    qp.matchOnDetail = true;
    const picked = await new Promise<Item | undefined>((resolve) => {
      qp.onDidTriggerItemButton((e) => {
        if (!e.item.name) return;
        if (e.button === deleteButton) this.remove(e.item.name);
        else if (!this.putAway(e.item.name)) return;
        const left = this.readOnes().length;
        qp.items = qp.items
          .filter((i) => i !== e.item && (i.action !== 'clearRead' || left > 0))
          .map((i) =>
            i.action === 'clearRead' ? { ...i, label: `$(clear-all) 清掉看過的（${left}）` } : i,
          );
        this.refresh();
      });
      qp.onDidAccept(() => {
        resolve(qp.selectedItems[0]);
        qp.hide();
      });
      qp.onDidHide(() => resolve(undefined));
      qp.show();
    });
    qp.dispose();
    if (!picked) return;
    if (picked.name) await this.review(picked.name);
    else if (picked.action === 'clearRead') {
      for (const name of this.readOnes()) this.putAway(name);
      this.refresh();
    } else await this.openArchive();
  }

  /** Archived conclusions: read one, put it back on the table, or delete them. */
  private async openArchive(): Promise<void> {
    const files = list(archiveDir()).sort((a, b) => b.mtime - a.mtime);
    if (files.length === 0) return;
    type Item = vscode.QuickPickItem & { name?: string };
    const deleteButton: vscode.QuickInputButton = {
      iconPath: new vscode.ThemeIcon('trash'),
      tooltip: '刪掉',
    };
    const qp = vscode.window.createQuickPick<Item>();
    qp.items = [
      { label: `$(trash) 全部刪掉（${files.length}）`, alwaysShow: true },
      ...files.map((f) => ({
        label: topicOf(f.name),
        description: new Date(f.mtime).toLocaleString(),
        buttons: [deleteButton],
        name: f.name,
      })),
    ];
    qp.placeholder = '已歸檔的結論（右邊的按鈕＝刪掉）';
    const pick = await new Promise<Item | undefined>((resolve) => {
      qp.onDidTriggerItemButton((e) => {
        if (!e.item.name) return;
        this.remove(e.item.name, archiveDir());
        const left = list(archiveDir()).length;
        qp.items = qp.items
          .filter((i) => i !== e.item && (i.name || left > 0))
          .map((i) => (i.name ? i : { ...i, label: `$(trash) 全部刪掉（${left}）` }));
      });
      qp.onDidAccept(() => {
        resolve(qp.selectedItems[0]);
        qp.hide();
      });
      qp.onDidHide(() => resolve(undefined));
      qp.show();
    });
    qp.dispose();
    if (!pick) return;
    if (!pick.name) {
      const left = list(archiveDir());
      if (left.length === 0) return;
      const DELETE = '全部刪掉';
      const ok = await vscode.window.showWarningMessage(
        `刪掉 ${left.length} 份已歸檔的結論？刪了就找不回來。`,
        { modal: true },
        DELETE,
      );
      if (ok === DELETE) for (const f of left) this.remove(f.name, archiveDir());
      return;
    }
    const file = path.join(archiveDir(), pick.name);
    await this.notebook.show(`結論（已歸檔）：${pick.label}`, readFile(file));
    const BACK = '放回桌上';
    if ((await vscode.window.showInformationMessage(`「${pick.label}」已歸檔。`, BACK)) !== BACK)
      return;
    try {
      const back = freeName(dir(), pick.name);
      const name = path.basename(back);
      fs.renameSync(file, back);
      const now = new Date();
      fs.utimesSync(back, now, now); // another day on the table before the sweep takes it again
      const mtime = fs.statSync(back).mtimeMs;
      this.markSeen(name, mtime);
      this.known.set(name, mtime); // back, not new: no notice
      this.stuck.delete(name);
    } catch (e) {
      void vscode.window.showErrorMessage(`放不回去：${String(e)}`);
    }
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
      prompt: `寫下你的意見，他們會再討論一次、更新結論（留空按 Enter＝看過了不回，收進歸檔、只留最新 ${DONE_RECORDS_KEPT} 份；Esc＝晚點再說，便利貼留著）`,
      ignoreFocusOut: true,
    });
    // The note comes off once the user has answered (or said "read, no answer"
    // with an empty box); closing the box with Esc leaves it for later
    if (answer === undefined) return;
    const reply = answer.trim();
    // Read, nothing to add: the discussion is over, its record put away
    if (!reply) {
      this.putAway(name);
      this.refresh();
      return;
    }
    // The discussion starts again: a day on the table from now, so the sweep
    // doesn't take the file the starter is about to rewrite
    try {
      const now = new Date();
      fs.utimesSync(file, now, now);
      mtime = fs.statSync(file).mtimeMs;
      this.known.set(name, mtime); // touched by us, not a new conclusion: no notice
    } catch {
      // gone meanwhile: the answer still goes out
    }
    this.markSeen(name, mtime);
    this.refresh();
    const replyFile = path.join(dir(), `${topic}${CONCLUSIONS_REPLY_SUFFIX}`);
    try {
      fs.writeFileSync(replyFile, `${reply}\n`);
    } catch (e) {
      void vscode.window.showErrorMessage(`回覆存不進去：${String(e)}`);
      return;
    }
    if (someoneWaitsFor(replyFile)) {
      void vscode.window.showInformationMessage(
        `已回覆「${topic}」：發起討論的聊天室正在等，會自己醒來接著討論。`,
      );
      return;
    }
    // Nobody waits any more (the chat was restarted): hand it to the one that wrote it
    // Written on another machine: the remote office remembered by whom
    const remote = conclusionAuthor(name);
    const author =
      (remote
        ? [...this.store.entries()].find(([, a]) => a.sessionId === remote)?.[0]
        : undefined) ?? agentThatWrote(this.store, path.join(dir(), name));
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
function list(where = dir()): Array<{ name: string; mtime: number }> {
  try {
    return fs
      .readdirSync(where)
      .filter((f) => isRecordFile(f) && !f.endsWith(CONCLUSIONS_REPLY_SUFFIX))
      .map((name) => {
        try {
          const st = fs.statSync(path.join(where, name));
          return st.isFile() ? { name, mtime: st.mtimeMs } : null;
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
    const seen: unknown = JSON.parse(
      fs.readFileSync(path.join(dir(), CONCLUSIONS_SEEN_FILE), 'utf8'),
    );
    return seen && typeof seen === 'object' && !Array.isArray(seen)
      ? (seen as Record<string, number>)
      : {};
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

/** A path in `where` for `name` that holds nothing yet ("x.md", else "x-2.md", …):
 *  moving a conclusion never overwrites another of the same topic. */
function freeName(where: string, name: string): string {
  let file = path.join(where, name);
  for (let n = 2; fs.existsSync(file); n++)
    file = path.join(where, name.replace(/\.md$/, `-${n}.md`));
  return file;
}

function archiveDir(): string {
  return path.join(dir(), CONCLUSIONS_ARCHIVE_DIR);
}

/** Done with a conclusion: off the notebook into conclusions/archive/, which keeps only the newest few. */
function archive(name: string, quiet = false): boolean {
  try {
    fs.mkdirSync(archiveDir(), { recursive: true });
    fs.renameSync(path.join(dir(), name), freeName(archiveDir(), name));
    fs.rmSync(path.join(dir(), `${topicOf(name)}${CONCLUSIONS_REPLY_SUFFIX}`), { force: true });
    keepNewest(archiveDir(), DONE_RECORDS_KEPT);
    return true;
  } catch (e) {
    // the sweep (quiet) may lose a race with another window's sweep: nothing to say
    if (!quiet) void vscode.window.showErrorMessage(`歸檔失敗：${String(e)}`);
    return false;
  }
}

function readFile(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/** What a conclusion asks of the user: the bullets under its "需要使用者…" heading. */
export function needsUser(text: string): string[] {
  const out: string[] = [];
  let inside = false;
  for (const line of text.split('\n')) {
    if (/^#{1,6}\s/.test(line)) {
      inside = /需要使用者/.test(line);
      continue;
    }
    const item = inside ? /^\s*[-*]\s+(.+)$/.exec(line)?.[1]?.trim() : undefined;
    if (item && !/^(沒有|無|none)[。.]?$/i.test(item)) out.push(item);
  }
  return out;
}
