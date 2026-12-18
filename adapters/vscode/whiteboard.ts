import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import { WHITEBOARD_DIR, WHITEBOARD_STATUS_WORD } from '../../core/src/constants.js';
import type { AgentStateStore } from '../../server/src/agentStateStore.js';
import {
  CHAT_AGENT_MODE,
  CHAT_NEW_COMMAND,
  CHAT_OPEN_COMMAND,
  DONE_RECORDS_KEPT,
  WHITEBOARD_AUTHORS_FILE,
  WHITEBOARD_POLL_MS,
  WHITEBOARD_SENT_DIR,
} from './constants.js';
import { replyInstruction } from './copilotWindow.js';
import { agentThatWrote } from './fileAuthor.js';
import { keepNewest } from './keepNewest.js';
import { isRecordFile } from './recordFile.js';

/**
 * The whiteboard: a Claude agent pins an operation text for the user's other
 * agent (Copilot) as ~/.pixel-agents/whiteboard/<title>.md. The office shows
 * one sticky note per file and VS Code says a note came in. The user reads it
 * and, only on their click, it goes to Copilot's chat in agent mode; the sent
 * note moves to whiteboard/sent/.
 */
export class Whiteboard {
  private timer: ReturnType<typeof setInterval> | null = null;
  private known = new Set<string>();
  private sent = -1;
  private first = true;
  /** Who wrote each note (the agent whose Write/Edit of it the office saw last). */
  private authors = new Map<string, number>();
  private readonly onBroadcast = (msg: Record<string, unknown>): void => {
    if (msg.type !== 'agentToolStart' || typeof msg.status !== 'string') return;
    const note = noteInStatus(msg.status);
    if (!note || typeof msg.id !== 'number' || msg.id <= 0) return;
    this.authors.set(note, msg.id);
    // On disk too: a reload, an update or another window must not lose who wrote it
    const sessionId = this.store.get(msg.id)?.sessionId;
    if (sessionId) rememberAuthor(note, sessionId);
  };

  /** `onSent` hears of each note sent to Copilot, with the agent that wrote it. */
  constructor(
    private readonly store: AgentStateStore,
    private readonly onSent?: (title: string, authorId: number | undefined) => void,
    /** Copilot's current chat is too long to take one more note (copilotChatIsLong). */
    private readonly chatIsLong: () => boolean = () => false,
  ) {
    store.on('broadcast', this.onBroadcast);
  }

  start(): void {
    fs.mkdirSync(whiteboardDir(), { recursive: true });
    this.refresh();
    this.timer = setInterval(() => this.refresh(), WHITEBOARD_POLL_MS);
  }

  dispose(): void {
    this.store.off('broadcast', this.onBroadcast);
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Tell the office how many notes there are, and the user about new ones. */
  refresh(force = false): void {
    const notes = listNotes();
    if (force || notes.length !== this.sent) {
      this.sent = notes.length;
      this.store.broadcast({ type: 'whiteboardNotes', count: notes.length });
    }
    const fresh = notes.filter((n) => !this.known.has(n));
    this.known = new Set(notes);
    // Notes already up when the window opened were announced before
    if (this.first) {
      this.first = false;
      return;
    }
    for (const note of fresh) void this.announce(note);
  }

  private async announce(note: string): Promise<void> {
    const pick = await vscode.window.showInformationMessage(
      `白板上有新便利貼「${titleOf(note)}」`,
      '查看並送出',
    );
    if (pick) await this.review(note);
  }

  /** The whiteboard was clicked: pick a note (when there are several), read it, send it. */
  async open(): Promise<void> {
    const notes = listNotes();
    if (notes.length === 0) {
      void vscode.window.showInformationMessage('白板上沒有便利貼。');
      return;
    }
    let note = notes[0];
    if (notes.length > 1) {
      const pick = await vscode.window.showQuickPick(
        notes.map((n) => ({ label: titleOf(n), note: n })),
        { placeHolder: '要看哪張便利貼？' },
      );
      if (!pick) return;
      note = pick.note;
    }
    await this.review(note);
  }

  /** Show the note, then send it to Copilot only if the user says so. */
  private async review(note: string): Promise<void> {
    const file = path.join(whiteboardDir(), note);
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      void vscode.window.showWarningMessage(`便利貼「${titleOf(note)}」已經不在白板上了。`);
      return;
    }
    await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true });
    const fresh = this.chatIsLong();
    const choice = await vscode.window.showWarningMessage(
      `把「${titleOf(note)}」送給 Copilot 執行嗎？`,
      {
        modal: true,
        detail: fresh
          ? 'Copilot 目前的對話已經很長，會開一個新對話（agent 模式），把這張便利貼的內容當成指示送出。'
          : '會送進 Copilot 目前的對話（agent 模式），把這張便利貼的內容當成指示。',
      },
      '送出',
    );
    if (choice !== '送出') return;
    try {
      // A long chat goes on growing in the window until it can't be drawn
      if (fresh) await vscode.commands.executeCommand(CHAT_NEW_COMMAND);
      await vscode.commands.executeCommand(CHAT_OPEN_COMMAND, {
        query: text + replyInstruction(titleOf(note)),
        mode: CHAT_AGENT_MODE,
      });
    } catch (e) {
      await vscode.env.clipboard.writeText(text);
      void vscode.window.showWarningMessage(
        `打不開 Copilot 聊天（${String(e)}）。內容已複製到剪貼簿，請自己貼上。`,
      );
      return;
    }
    this.markSent(note);
    this.onSent?.(titleOf(note), this.authorOf(note));
    this.authors.delete(note);
    rememberAuthor(note, undefined);
  }

  /** Who wrote a note: seen in this window, else recorded on disk when it was
   *  written (any window, before a reload), else found in the agents'
   *  transcripts (newest wins; a long output can push the Write out of reach). */
  private authorOf(note: string): number | undefined {
    const seen = this.authors.get(note);
    if (seen !== undefined && this.store.get(seen)) return seen;
    const sessionId = readAuthors()[note];
    if (sessionId) {
      for (const [id, agent] of this.store.entries())
        if (id > 0 && agent.sessionId === sessionId) return id;
    }
    return agentThatWrote(this.store, path.join(whiteboardDir(), note));
  }

  private markSent(note: string): void {
    const dir = whiteboardDir();
    const sentDir = path.join(dir, WHITEBOARD_SENT_DIR);
    try {
      fs.mkdirSync(sentDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      fs.renameSync(path.join(dir, note), path.join(sentDir, `${stamp}-${note}`));
      keepNewest(sentDir, DONE_RECORDS_KEPT);
    } catch (e) {
      console.warn('[Pixel Agents] Whiteboard: could not file the sent note', e);
    }
    this.refresh();
  }
}

function readAuthors(): Record<string, string> {
  try {
    const a: unknown = JSON.parse(
      fs.readFileSync(path.join(whiteboardDir(), WHITEBOARD_AUTHORS_FILE), 'utf8'),
    );
    return a && typeof a === 'object' && !Array.isArray(a) ? (a as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** Record (or, with no session, forget) who wrote a note; notes no longer on the board are dropped. */
function rememberAuthor(note: string, sessionId: string | undefined): void {
  const authors = readAuthors();
  if (authors[note] === sessionId) return;
  if (sessionId) authors[note] = sessionId;
  else delete authors[note];
  const onBoard = new Set(listNotes());
  for (const n of Object.keys(authors)) if (n !== note && !onBoard.has(n)) delete authors[n];
  try {
    fs.mkdirSync(whiteboardDir(), { recursive: true });
    fs.writeFileSync(path.join(whiteboardDir(), WHITEBOARD_AUTHORS_FILE), JSON.stringify(authors));
  } catch {
    // the transcripts are still searched when it is sent
  }
}

function whiteboardDir(): string {
  return path.join(os.homedir(), '.pixel-agents', WHITEBOARD_DIR);
}

/** The notes on the board, oldest first. */
function listNotes(): string[] {
  const dir = whiteboardDir();
  try {
    return fs
      .readdirSync(dir)
      .filter(isRecordFile)
      .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => a.t - b.t)
      .map((x) => x.f);
  } catch {
    return [];
  }
}

const titleOf = (note: string) => note.replace(/\.md$/, '');

/** The note a tool status writes ("Writing whiteboard 標題.md ⚠正式機" → "標題.md"). */
function noteInStatus(status: string): string | null {
  const m = new RegExp(`^(?:Writing|Editing) ${WHITEBOARD_STATUS_WORD} (.+?\\.md)`).exec(status);
  return m ? m[1] : null;
}
