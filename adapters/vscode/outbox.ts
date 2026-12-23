import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import { OUTBOX_DIR } from '../../core/src/constants.js';
import type { AgentStateStore } from '../../server/src/agentStateStore.js';
import { OUTBOX_POLL_MS } from './constants.js';
import { agentThatWrote } from './fileAuthor.js';
import type { Notebook } from './notebook.js';
import { isRecordFile } from './recordFile.js';

/** A file still being written is left for the next round. */
const SETTLE_MS = 1000;
/** The line naming who an agent wants to talk to: "給：A、B" (or "To: A, B"). */
const TO_LINE = /^\s*(?:給|to)\s*[:：]\s*(.+)$/i;
const NAME_SEPARATORS = /[、,，;；]+/;
/** The line naming who wrote a letter: the remote office adds "從：<session id>". */
const FROM_LINE = /^\s*(?:從|from)\s*[:：]\s*(.+)$/i;

/** sent: typed into its terminal; input: @-mentioned into its chat tab;
 *  clipboard: only copied; mailed: waiting for a remote agent to fetch it. */
export type Delivery = 'sent' | 'relayed' | 'input' | 'clipboard' | 'mailed';

/** How an agent at the table answers: a letter of its own (the user passes it on). */
export function replyHow(topic: string, to: string): string {
  return (
    `要回話就寫一封信：~/.pixel-agents/outbox/${topic}-回覆.md，第一行「給：${to}」（要給好幾位就用、分開），` +
    '下面寫你要說的話。對方可能在別台電腦、看不到你的對話紀錄，重點要寫進信裡。使用者看過按「集合」才會轉交。'
  );
}

interface Call {
  file: string;
  topic: string;
  fromId: number | undefined;
  toIds: number[];
  /** Names that match no chat in the office. */
  unknown: string[];
  message: string;
}

/**
 * The outbox: an agent that wants to talk to others leaves
 * ~/.pixel-agents/outbox/<topic>.md, its first line naming them
 * ("給：A、B", by chat title) and the rest what it wants to say. Nothing goes
 * out by itself: the user is told, reads it (from the notice, or by clicking
 * the empty meeting table) and gathers them — the writer and everyone named
 * walk to the meeting table, each one named gets the message with who else is
 * there and where their transcripts are, and they stay until all have
 * answered. Or the user throws it away. Either way the file is removed.
 * Each waiting call is a letter in the office's letter tray (click: read).
 */
export class Outbox {
  private timer: ReturnType<typeof setInterval> | null = null;
  private known = new Set<string>();
  private shown = -1;

  constructor(
    private readonly store: AgentStateStore,
    private readonly notebook: Notebook,
    private readonly deliver: (id: number, text: string) => Promise<Delivery>,
  ) {}

  start(): void {
    fs.mkdirSync(outboxDir(), { recursive: true });
    this.known = new Set(pending()); // there at start: the user hears of it on the table
    this.timer = setInterval(() => this.poll(), OUTBOX_POLL_MS);
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Tell the office how many calls wait (letters in the tray); `force` re-sends. */
  refresh(force = false): void {
    const count = pending().length;
    if (count === this.shown && !force) return;
    this.shown = count;
    this.store.broadcast({ type: 'outboxCalls', count });
  }

  private poll(): void {
    this.refresh();
    const files = pending();
    for (const f of files) {
      if (this.known.has(f)) continue;
      try {
        if (Date.now() - fs.statSync(path.join(outboxDir(), f)).mtimeMs < SETTLE_MS) continue;
      } catch {
        continue;
      }
      this.known.add(f);
      void this.announce(f);
    }
    this.known = new Set([...this.known].filter((f) => files.includes(f)));
  }

  private async announce(f: string): Promise<void> {
    const call = this.read(f);
    if (!call) return;
    const pick = await vscode.window.showInformationMessage(
      `${this.fromName(call)}想找${this.names(call.toIds) || '大家'}講話：${call.topic}`,
      '查看',
    );
    if (pick) await this.review(call);
  }

  /** The empty meeting table was clicked: the calls waiting, oldest first. */
  async open(): Promise<void> {
    const calls = pending()
      .map((f) => this.read(f))
      .filter((c): c is Call => c !== null);
    if (calls.length === 0) {
      void vscode.window.showInformationMessage(
        '會議桌沒有人，外送箱也是空的。把小人拖到會議桌就能開會。',
      );
      return;
    }
    const call =
      calls.length === 1
        ? calls[0]
        : (
            await vscode.window.showQuickPick(
              calls.map((c) => ({
                label: c.topic,
                description: `${this.fromName(c)} → ${this.names(c.toIds)}`,
                c,
              })),
              { placeHolder: '要看哪一則？' },
            )
          )?.c;
    if (call) await this.review(call);
  }

  private async review(call: Call): Promise<void> {
    const to = this.names(call.toIds);
    const missing = call.unknown.length ? `\n\n> 找不到的聊天室：${call.unknown.join('、')}\n` : '';
    await this.notebook.show(
      `外送箱：${call.topic}`,
      `# ${call.topic}\n\n**${this.fromName(call)} → ${to || '（沒有找到要找的人）'}**${missing}\n\n---\n\n${call.message}\n`,
    );
    if (call.toIds.length === 0) {
      const drop = await vscode.window.showWarningMessage(
        `「${call.topic}」要找的人都不在辦公室裡。`,
        '丟掉',
      );
      if (drop) fs.rmSync(call.file, { force: true });
      this.refresh();
      return;
    }
    const pick = await vscode.window.showInformationMessage(
      `要集合 ${[this.fromName(call), to].filter(Boolean).join('、')} 到會議桌嗎？`,
      { modal: true, detail: `被提到的每一位會收到這段話，以及同桌還有誰、對話紀錄在哪。` },
      '集合',
      '丟掉',
    );
    if (pick === '丟掉') fs.rmSync(call.file, { force: true });
    if (pick === '集合') await this.gather(call);
    this.refresh();
  }

  private async gather(call: Call): Promise<void> {
    fs.rmSync(call.file, { force: true }); // taken: the messages carry it now
    const ids = [...new Set([...(call.fromId === undefined ? [] : [call.fromId]), ...call.toIds])];
    this.store.broadcast({ type: 'agentsTalk', ids, waitFor: call.toIds });
    const notes: string[] = [];
    for (const id of call.toIds) {
      const others = ids
        .filter((o) => o !== id)
        .map((o) => {
          const a = this.store.get(o);
          const name = `「${this.nameOf(o)}」`;
          return a?.remoteHost
            ? `${name}（在 ${a.remoteHost} 上，紀錄不在這台）`
            : `${name}（對話紀錄：${a?.jsonlFile}）`;
        });
      const text =
        `[會議桌] ${this.fromName(call)}想跟大家說（主題：${call.topic}）：\n\n${call.message}\n\n` +
        `同桌的還有：${others.join('；')}。需要時讀他們的對話紀錄（JSONL，從最後往前讀；在別台電腦上的讀不到）。\n\n` +
        replyHow(
          call.topic,
          ids
            .filter((o) => o !== id)
            .map((o) => this.nameOf(o))
            .join('、'),
        );
      const how = await this.deliver(id, text);
      if (how === 'input') notes.push(`「${this.nameOf(id)}」的輸入框`);
      if (how === 'clipboard') notes.push(`「${this.nameOf(id)}」（剪貼簿，請貼上）`);
      if (how === 'mailed') notes.push(`「${this.nameOf(id)}」的遠端信箱`);
    }
    void vscode.window.showInformationMessage(
      notes.length
        ? `已放進：${notes.join('、')}。輸入框的到聊天室按 Enter 送出；` +
            '遠端信箱的，對方做完手上這輪就會讀到，閒著的話到那台的聊天室隨便說一句（例如「看信」）。'
        : '已傳給會議桌上的每一位。',
    );
  }

  private read(f: string): Call | null {
    const file = path.join(outboxDir(), f);
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      return null;
    }
    const topic = f.replace(/\.md$/, '');
    const lines = text.split('\n');
    const toAt = lines.findIndex((l) => TO_LINE.test(l));
    const names =
      toAt >= 0
        ? TO_LINE.exec(lines[toAt])![1]
            .split(NAME_SEPARATORS)
            .map((n) => n.trim().replace(/^「|」$/g, ''))
        : [topic]; // no "給：" line: the file is named after the one chat it's for
    // Only the remote office writes it, always as the first line: a "From:" in the body is the body
    const fromAt = FROM_LINE.test(lines[0] ?? '') ? 0 : -1;
    const message = lines
      .filter((_, i) => i !== toAt && i !== fromAt)
      .join('\n')
      .trim();
    // A letter from another machine says who wrote it; a local one is looked up
    const fromId =
      fromAt >= 0 ? this.find(FROM_LINE.exec(lines[fromAt])![1]) : agentThatWrote(this.store, file);
    const toIds: number[] = [];
    const unknown: string[] = [];
    for (const n of names.filter(Boolean)) {
      const id = this.find(n);
      if (id === undefined) unknown.push(n);
      else if (id !== fromId && !toIds.includes(id)) toIds.push(id);
    }
    return { file, topic, fromId, toIds, unknown, message };
  }

  /** The agent a name means: its chat's title, else the start of its session id. */
  private find(name: string): number | undefined {
    const wanted = name.trim().toLowerCase();
    for (const [id, agent] of this.store.entries()) {
      if (id > 0 && agent.title?.trim().toLowerCase() === wanted) return id;
    }
    if (wanted.length >= 6) {
      for (const [id, agent] of this.store.entries()) {
        if (id > 0 && agent.sessionId?.toLowerCase().startsWith(wanted)) return id;
      }
    }
    return undefined;
  }

  private nameOf(id: number): string {
    return this.store.get(id)?.title ?? `Agent ${id}`;
  }

  private names(ids: number[]): string {
    return ids.map((id) => `「${this.nameOf(id)}」`).join('、');
  }

  private fromName(call: Call): string {
    return call.fromId === undefined ? '某個聊天室' : `「${this.nameOf(call.fromId)}」`;
  }
}

function outboxDir(): string {
  return path.join(os.homedir(), '.pixel-agents', OUTBOX_DIR);
}

function pending(): string[] {
  try {
    return fs.readdirSync(outboxDir()).filter(isRecordFile);
  } catch {
    return [];
  }
}
