import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import type { AgentStateStore } from '../../server/src/agentStateStore.js';
import {
  CHAT_OPEN_COMMAND,
  COPILOT_CHAT_DIR,
  COPILOT_CHAT_MAX_BYTES,
  COPILOT_EVENTS_FILE,
  COPILOT_EVENTS_TAIL_BYTES,
  COPILOT_POLL_MS,
  COPILOT_SEEN_FILE,
  COPILOT_SEEN_KEEP,
  COPILOT_TAIL_BYTES,
  COPILOT_TRANSCRIPTS_DIR,
} from './constants.js';
import {
  copilotAsksSecret,
  copilotLight,
  copilotNeeds,
  copilotSaid,
  copilotStoppedAtPrompt,
  lastWords,
} from './copilotState.js';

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
  private shown: string | null = null;
  /** Copilot stopped (CopilotWindow.copilotStopped sends its words on by pigeon). */
  onStopped?: (key: string, words: { text: string; at: number } | undefined) => void;
  /** Waits already told, and stops the user has looked at (by record). */
  private told = new Set<string>(remembered().told);
  private seen = new Set<string>(remembered().seen);
  private lastKey: string | undefined;
  private light = 'idle';

  /** Copilot is writing records right now (green light). */
  isWorking(): boolean {
    return this.light === 'working';
  }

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
    remember(this.told, this.seen);
    void vscode.commands.executeCommand(CHAT_OPEN_COMMAND);
    this.check();
  }

  private check(): void {
    const file = newestTranscript(this.workspaceStorage);
    const lines = withHookEvents(file ? tail(file) : []);
    const now = Date.now();
    const needs = copilotNeeds(lines, now);
    this.lastKey = needs?.key;
    const light = lines.length ? copilotLight(lines, now, this.seen) : 'idle';
    this.light = light;
    const secretKey = copilotAsksSecret(lines, now);
    const secret = secretKey !== undefined;
    if (secretKey && !this.told.has(secretKey)) {
      this.told.add(secretKey);
      remember(this.told, this.seen);
      const SHOW = '到終端機輸入';
      void vscode.window
        .showWarningMessage('Copilot 跑的指令在等你輸入密碼。', { modal: true }, SHOW)
        .then((pick) => {
          if (pick !== SHOW) return;
          // Copilot's own terminal when it can be told apart, else the active one
          const copilot = vscode.window.terminals.find((t) => /copilot/i.test(t.name));
          (copilot ?? vscode.window.activeTerminal)?.show(false);
        });
    }
    const said = copilotSaid(lines, now);
    const shown = JSON.stringify([light, secret, said]);
    if (shown !== this.shown) {
      this.shown = shown;
      this.store.broadcast({ type: 'copilotState', state: light, secret, said });
    }
    // Stopped at a password prompt: it waits for the user, nothing to pass on
    if (needs?.kind === 'stopped' && !copilotStoppedAtPrompt(lines))
      this.onStopped?.(needs.key, lastWords(lines));
    if (light !== 'waiting' || !needs || this.told.has(needs.key)) return;
    this.told.add(needs.key);
    remember(this.told, this.seen);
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

/** What was told and seen, kept on disk: a hot swap must not ask again. */
function seenFile(): string {
  return path.join(os.homedir(), '.pixel-agents', COPILOT_SEEN_FILE);
}

function remembered(): { told: string[]; seen: string[] } {
  try {
    const d = JSON.parse(fs.readFileSync(seenFile(), 'utf8')) as { told?: unknown; seen?: unknown };
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
    return { told: list(d.told), seen: list(d.seen) };
  } catch {
    return { told: [], seen: [] };
  }
}

function remember(told: Set<string>, seen: Set<string>): void {
  const last = (s: Set<string>) => [...s].slice(-COPILOT_SEEN_KEEP);
  try {
    fs.writeFileSync(seenFile(), JSON.stringify({ told: last(told), seen: last(seen) }));
  } catch {
    // next time
  }
}

/**
 * The transcript's records with our Copilot hooks' (copilot-events.jsonl,
 * transcript-shaped) merged in by time: the hooks say at once what the
 * transcript only writes later (a turn's end, a permission ask).
 */
function withHookEvents(lines: string[]): string[] {
  const events = tail(
    path.join(os.homedir(), '.pixel-agents', COPILOT_EVENTS_FILE),
    COPILOT_EVENTS_TAIL_BYTES,
  );
  if (events.length === 0) return lines;
  const at = (line: string) => {
    try {
      return Date.parse((JSON.parse(line) as { timestamp?: string }).timestamp ?? '') || 0;
    } catch {
      return 0;
    }
  };
  return [...lines, ...events]
    .map((line, i) => ({ line, i, t: at(line) }))
    .sort((a, b) => a.t - b.t || a.i - b.i)
    .map((x) => x.line);
}

/** Copilot's current chat has grown long enough that the next note should start a new one. */
export function copilotChatIsLong(workspaceStorage: string): boolean {
  const file = newestTranscript(workspaceStorage);
  try {
    return !!file && fs.statSync(file).size >= COPILOT_CHAT_MAX_BYTES;
  } catch {
    return false;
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

function tail(file: string, bytes = COPILOT_TAIL_BYTES): string[] {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, bytes);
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
