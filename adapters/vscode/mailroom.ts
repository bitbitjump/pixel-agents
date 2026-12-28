import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import type { AgentStateStore } from '../../server/src/agentStateStore.js';
import { AGENTS_LIST_FILE, MAILROOM_POLL_MS, SEND_DIR, SEND_FAILED_DIR } from './constants.js';
import { agentThatWrote } from './fileAuthor.js';
import type { Delivery } from './outbox.js';
import { isRecordFile } from './recordFile.js';
import { sessionRunning } from './sessionRelay.js';

/** The line naming who a message is for: "給：A、B" (or "To: A, B"). */
const TO_LINE = /^\s*(?:給|to)\s*[:：]\s*(.+)$/i;
const NAME_SEPARATORS = /[、,，;；]+/;
/** The line the remote office adds: who wrote it, "從：<session id>". */
const FROM_LINE = /^\s*(?:從|from)\s*[:：]\s*(.+)$/i;
/** A file still being written is left for the next round. */
const SETTLE_MS = 1000;

export function sendDir(): string {
  return path.join(os.homedir(), '.pixel-agents', SEND_DIR);
}

/**
 * The mailroom: messages between chats that SendMessage cannot carry (one of
 * them is on another machine). An agent writes ~/.pixel-agents/send/<topic>.md,
 * first line "給：<name>", and the rest is the message; a remote agent's file
 * comes in through the remote office. Unlike the outbox (the user reads and
 * gathers), these go out by themselves: the user started the discussion.
 * Each one named gets it with who sent it and how to answer the same way.
 * It also keeps ~/.pixel-agents/agents.md: who is in the office, and where.
 */
export class Mailroom {
  private timer: ReturnType<typeof setInterval> | null = null;
  private listed = '';
  /** What the user said an agent is for (agent-notes.json), listed beside its name. */
  noteOf?: (id: number) => string | undefined;
  /** A remote session's name when its character isn't in the office (RemoteOffice). */
  remoteName?: (sessionId: string) => string | undefined;

  constructor(
    private readonly store: AgentStateStore,
    private readonly deliver: (id: number, text: string) => Promise<Delivery>,
    private readonly named: (name: string) => number | undefined,
    private readonly session: (id: number) => string,
  ) {}

  start(): void {
    fs.mkdirSync(sendDir(), { recursive: true });
    this.timer = setInterval(() => void this.poll(), MAILROOM_POLL_MS);
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Everyone in the office: their name (what "給：" takes), machine and state. */
  agents(): Array<{
    name: string;
    shownAs?: string;
    host?: string;
    status: string;
    note?: string;
  }> {
    return [...this.store.entries()]
      .filter(([id]) => id > 0)
      .map(([id, a]) => ({
        name: this.session(id),
        // The name the user sees on the character, when it isn't the one messages go by
        shownAs: a.title && a.title !== this.session(id) ? a.title : undefined,
        host: a.remoteHost,
        status:
          !a.remoteHost && !a.terminalRef && a.sessionId && !sessionRunning(a.sessionId)
            ? '未開啟，傳話時辦公室會幫它打開'
            : a.turnActive
              ? '忙'
              : '閒',
        note: this.noteOf?.(id),
      }));
  }

  private busy = false;
  private async poll(): Promise<void> {
    this.writeList();
    if (this.busy) return;
    this.busy = true;
    try {
      for (const name of fs.readdirSync(sendDir())) {
        if (!isRecordFile(name)) continue;
        const file = path.join(sendDir(), name);
        if (Date.now() - fs.statSync(file).mtimeMs < SETTLE_MS) continue;
        await this.handOver(file, name.replace(/\.md$/, ''));
      }
    } catch {
      // the folder went away: made again next start
    } finally {
      this.busy = false;
    }
  }

  private async handOver(file: string, topic: string): Promise<void> {
    let lines: string[];
    try {
      lines = fs.readFileSync(file, 'utf8').split('\n');
      fs.rmSync(file, { force: true }); // read once: a failed hand-over is told, not retried
    } catch {
      return;
    }
    // Only the remote office writes it, always as the first line: a "From:" in the body is the body
    const fromAt = FROM_LINE.test(lines[0] ?? '') ? 0 : -1;
    const fromSession = fromAt >= 0 ? FROM_LINE.exec(lines[fromAt])![1].trim() : undefined;
    if (fromAt >= 0) lines.splice(fromAt, 1);
    const fromId = fromSession
      ? [...this.store.entries()].find(([, a]) => a.sessionId === fromSession)?.[0]
      : agentThatWrote(this.store, file);
    const toAt = toLineAt(lines);
    const names =
      toAt >= 0
        ? TO_LINE.exec(lines[toAt])![1]
            .split(NAME_SEPARATORS)
            .map((n) => n.trim().replace(/^「|」$/g, ''))
        : [];
    if (toAt >= 0) lines.splice(toAt, 1);
    const body = lines.join('\n').trim();
    const from = fromId !== undefined ? this.store.get(fromId) : undefined;
    const knownName =
      fromId !== undefined
        ? this.session(fromId)
        : (fromSession && this.remoteName?.(fromSession)) || undefined;
    const fromName = knownName ?? '不知道是誰';
    const where = from?.remoteHost ? `（在 ${from.remoteHost} 上）` : '';
    const missing: string[] = [];
    const reached: number[] = [];
    const unsent: string[] = [];
    for (const n of names.filter(Boolean)) {
      const id = this.named(n);
      if (id === undefined || id === fromId) {
        missing.push(n);
        continue;
      }
      if (reached.includes(id)) continue; // named twice (or by two names): one message
      const text =
        `[傳話｜來自「${fromName}」${where}｜${topic}]\n${body}\n\n` +
        (knownName
          ? `要回話：寫 ~/.pixel-agents/send/<主題>.md，第一行「給：${knownName}」，下面寫內容，辦公室會自己送到。`
          : '辦公室認不出是哪個聊天室寫的，沒辦法直接回信；要回話就先問使用者是誰寄的。');
      let how: Delivery;
      try {
        how = await this.deliver(id, text);
      } catch {
        missing.push(n);
        continue;
      }
      // Only half delivered: the user has to finish it, so say so
      if (how === 'input' || how === 'clipboard') unsent.push(n);
      reached.push(id);
    }
    if (reached.length && fromId !== undefined) {
      this.store.broadcast({ type: 'agentsTalk', ids: [fromId, ...reached], waitFor: reached });
    }
    if (unsent.length) {
      void vscode.window.showWarningMessage(
        `「${fromName}」給 ${unsent.join('、')} 的傳話「${topic}」沒辦法自動送進去：` +
          '已放在那個聊天室的輸入框或剪貼簿，請到那裡送出。',
      );
    }
    if (missing.length || names.length === 0) {
      // Read and removed already: keep the letter where the user can find it
      const kept = keepFailed(topic, [names.length ? `給：${names.join('、')}` : '', body]);
      void vscode.window.showWarningMessage(
        `「${fromName}」的傳話「${topic}」` +
          (names.length === 0
            ? '沒寫要給誰（第一行「給：名字」）。'
            : `找不到：${missing.join('、')}。`) +
          `名字要跟 ~/.pixel-agents/${AGENTS_LIST_FILE} 裡的一樣。` +
          (kept ? `信存在 ${kept}。` : ''),
      );
    }
  }

  /** ~/.pixel-agents/agents.md, rewritten when someone comes, goes or changes state. */
  private writeList(): void {
    const lines = [
      '# 辦公室裡的聊天室',
      '',
      '跟 ListAgents 列不到的（在別台電腦，或這台「未開啟」的）傳話：寫 ~/.pixel-agents/send/<主題>.md，第一行「給：名字」，辦公室會自己送到。',
      '',
      ...this.agents().map(
        (a) =>
          `- ${a.name}${a.shownAs ? `（辦公室裡叫「${a.shownAs}」，兩個名字都可以）` : ''}` +
          `（${a.host ?? '這台'}，${a.status}）${a.note ? `：${a.note}` : ''}`,
      ),
    ];
    const text = `${lines.join('\n')}\n`;
    if (text === this.listed) return;
    this.listed = text;
    try {
      fs.writeFileSync(path.join(os.homedir(), '.pixel-agents', AGENTS_LIST_FILE), text);
    } catch {
      // next round
    }
  }
}

/** The line naming who a letter is for: the first line with text (after a heading, if the
 *  letter starts with one). Further down, a "給：" line is part of the message. */
function toLineAt(lines: string[]): number {
  let first = lines.findIndex((l) => l.trim() !== '');
  if (first >= 0 && /^\s*#/.test(lines[first]) && !TO_LINE.test(lines[first])) {
    const next = lines.findIndex((l, i) => i > first && l.trim() !== '');
    first = next;
  }
  return first >= 0 && TO_LINE.test(lines[first]) ? first : -1;
}

/** A letter that reached nobody, kept in ~/.pixel-agents/send-failed/ (its path, if written). */
function keepFailed(topic: string, parts: string[]): string | undefined {
  const dir = path.join(os.homedir(), '.pixel-agents', SEND_FAILED_DIR);
  const file = path.join(dir, `${topic}-${Date.now()}.md`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, `${parts.filter(Boolean).join('\n')}\n`);
    return `~/.pixel-agents/${SEND_FAILED_DIR}/${path.basename(file)}`;
  } catch {
    return undefined;
  }
}
