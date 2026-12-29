import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';

import remoteHookScript from '../../scripts/remote-hook.py';
import type { AgentRuntime } from '../../server/src/agentRuntime.js';
import type { AgentStateStore } from '../../server/src/agentStateStore.js';
import { addAdoptableProjectDir } from '../../server/src/fileWatcher.js';
import { conclusionsDir, setConclusionAuthor } from './conclusionAuthors.js';
import {
  CONCLUSIONS_REPLY_SUFFIX,
  REMOTE_CONCLUSION_FILE,
  REMOTE_GUESTS_POLL_MS,
  REMOTE_LETTER_FOLDERS,
  REMOTE_MAX_LETTERS,
  REMOTE_OFFICE_AGENTS_PATH,
  REMOTE_OFFICE_BODY_LIMIT_BYTES,
  REMOTE_OFFICE_CONFIG_FILE,
  REMOTE_OFFICE_CWD_PREFIX,
  REMOTE_OFFICE_HOOK_PATH,
  REMOTE_OFFICE_LISTEN_RETRIES,
  REMOTE_OFFICE_LISTEN_RETRY_MS,
  REMOTE_OFFICE_MAIL_FILE,
  REMOTE_OFFICE_MAIL_PATH,
  REMOTE_OFFICE_MAX_MAIL,
  REMOTE_OFFICE_RESTORE_DELAY_MS,
  REMOTE_OFFICE_SCRIPT_PATH,
  REMOTE_OUTBOX_FILE,
  REMOTE_SEEN_AT_STEP_MS,
  REMOTE_SESSION_ID,
  REMOTE_TITLE_MAX,
  REMOTE_WAITING_FRESH_MS,
  REMOTE_WAITING_MAX,
} from './constants.js';
import { isRecordFile } from './recordFile.js';

/**
 * The remote office: agents running on the user's OTHER machines join this
 * office. A small hook script on each machine (python3, see the setup notes)
 * forwards the hook events of allow-listed sessions here, over the LAN, with
 * a bearer token. Their transcripts stay on that machine, so they join as
 * hooks-only agents, labelled with the machine's name and the conversation's
 * title the script reads there.
 *
 * Off unless ~/.pixel-agents/remote-office.json says `enabled: true`. The
 * sessions it has seen are remembered there, so they stay in the office: a
 * SessionEnd is not forwarded, and after a reload they are brought back idle.
 *
 * Talking across machines goes both ways through the same door:
 * - A remote agent's Write to its own ~/.pixel-agents/outbox/<topic>.md comes
 *   in with its PostToolUse event; the letter is put in THIS office's outbox,
 *   marked "從：<session>" so the outbox knows who wrote it.
 * - A message for a remote agent waits here (remote-mail.json) until that
 *   session's script fetches it (GET /mail?session=…), at its turn's end (the
 *   agent goes on with it) or when the user next types there. Fetched = gone.
 *   An idle session gets it from the script's watcher there, which relays it
 *   (a headless Claude Code session's SendMessage wakes the chat up).
 * - Its ~/.pixel-agents/send/<topic>.md (a message to a chat here) and
 *   conclusions/<topic>.md (on the meeting table here) come in the same way.
 * - GET /agents: who is in the office (the watcher keeps agents.md there);
 *   GET /remote-hook.py: the script itself, so a machine can update it.
 */

interface RemoteSession {
  host: string;
  title?: string;
  /** When its last event came (ms), to the hour: a chat unused for days leaves. */
  seenAt?: number;
}

interface RemoteOfficeConfig {
  enabled?: boolean;
  host?: string;
  port?: number;
  token?: string;
  sessions?: Record<string, RemoteSession>;
}

function configPath(): string {
  return path.join(os.homedir(), '.pixel-agents', REMOTE_OFFICE_CONFIG_FILE);
}

function readConfig(): RemoteOfficeConfig | null {
  try {
    return JSON.parse(fs.readFileSync(configPath(), 'utf8')) as RemoteOfficeConfig;
  } catch {
    return null;
  }
}

function writeConfig(config: RemoteOfficeConfig): void {
  const file = configPath();
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    console.warn('[Pixel Agents] Remote office: could not save', e);
  }
}

function mailPath(): string {
  return path.join(os.homedir(), '.pixel-agents', REMOTE_OFFICE_MAIL_FILE);
}

function readMail(): Record<string, string[]> {
  try {
    const box: unknown = JSON.parse(fs.readFileSync(mailPath(), 'utf8'));
    return box && typeof box === 'object' && !Array.isArray(box)
      ? (box as Record<string, string[]>)
      : {};
  } catch {
    return {};
  }
}

function writeMail(box: Record<string, string[]>): boolean {
  const file = mailPath();
  try {
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(box, null, 2), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
    return true;
  } catch (e) {
    console.warn('[Pixel Agents] Remote office: could not save the mail', e);
    return false;
  }
}

function tokenMatches(header: string | undefined, token: string): boolean {
  const given = Buffer.from(header?.startsWith('Bearer ') ? header.slice(7) : '');
  const want = Buffer.from(token);
  return given.length === want.length && crypto.timingSafeEqual(given, want);
}

const cwdFor = (host: string): string => {
  const dir = `${REMOTE_OFFICE_CWD_PREFIX}${host}`;
  // Adopted whether or not Watch All Sessions is on: the user asked for them.
  addAdoptableProjectDir(dir);
  return dir;
};

export class RemoteOffice {
  private server: http.Server | null = null;
  /** The server, listening or still trying to. */
  private listening: http.Server | null = null;
  /** Who is in the office, for GET /agents (the mailroom knows). */
  agentList: (() => unknown[]) | null = null;
  private config: RemoteOfficeConfig = {};

  /**
   * The registrations, read fresh from disk: another VS Code window keeps its
   * own RemoteOffice, and writing back a copy read hours ago dropped every chat
   * the listening window had signed in since.
   */
  private get sessions(): Record<string, RemoteSession> {
    const disk = readConfig();
    if (disk) this.config.sessions = disk.sessions ?? {};
    return (this.config.sessions ??= {});
  }

  constructor(
    private readonly runtime: AgentRuntime,
    private readonly store: AgentStateStore,
  ) {}

  start(): void {
    const config = readConfig();
    if (!config?.enabled || !config.host || !config.port || !config.token) return;
    this.config = config;
    this.config.sessions ??= {};
    // Sessions from before seenAt was kept: counted from now
    const now = Date.now();
    for (const s of Object.values(this.config.sessions)) s.seenAt ??= now;
    const token = config.token;

    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://remote-office');
      const isHook = req.method === 'POST' && url.pathname === REMOTE_OFFICE_HOOK_PATH;
      const isMail = req.method === 'GET' && url.pathname === REMOTE_OFFICE_MAIL_PATH;
      const isAgents = req.method === 'GET' && url.pathname === REMOTE_OFFICE_AGENTS_PATH;
      const isScript = req.method === 'GET' && url.pathname === REMOTE_OFFICE_SCRIPT_PATH;
      if (!isHook && !isMail && !isAgents && !isScript) {
        res.writeHead(404).end();
        return;
      }
      if (!tokenMatches(req.headers.authorization, token)) {
        res.writeHead(401).end();
        return;
      }
      if (isAgents) {
        // The machine's watcher says which of its sessions still run
        const host = url.searchParams.get('host');
        const alive = url.searchParams.get('alive');
        if (host && alive !== null) this.prune(host, new Set(alive.split(',').filter(Boolean)));
        // ...and which of them aren't allowed to join yet: the guest book offers them
        const waiting = host ? this.noteWaiting(host, url.searchParams.get('waiting')) : [];
        // Those the user signed in here: the machine adds them to its own list
        const register = waiting.filter((sid) => this.sessions[sid]?.host === host);
        res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ agents: this.agentList?.() ?? [], register }));
        return;
      }
      if (isScript) {
        res
          .writeHead(200, { 'Content-Type': 'text/x-python; charset=utf-8' })
          .end(remoteHookScript);
        return;
      }
      if (isMail) {
        const messages = this.takeMail(url.searchParams.get('session') ?? '');
        res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ messages }));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > REMOTE_OFFICE_BODY_LIMIT_BYTES) {
          res.writeHead(413).end();
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        if (res.writableEnded) return;
        let event: Record<string, unknown>;
        try {
          event = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        } catch {
          res.writeHead(400).end();
          return;
        }
        res.writeHead(204).end();
        this.receive(event);
      });
    });
    // The port may still be held a moment by the copy this one replaces (a new
    // build swapped in): try again a few times
    let tries = 0;
    server.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'EADDRINUSE' && tries++ < REMOTE_OFFICE_LISTEN_RETRIES) {
        setTimeout(() => server.listen(config.port, config.host), REMOTE_OFFICE_LISTEN_RETRY_MS);
        return;
      }
      console.warn(`[Pixel Agents] Remote office: not listening (${e.code ?? e.message})`);
      this.server = null;
    });
    server.once('listening', () => {
      console.log(`[Pixel Agents] Remote office on http://${config.host}:${config.port}`);
      this.server = server;
      setTimeout(() => this.restoreSessions(), REMOTE_OFFICE_RESTORE_DELAY_MS);
      this.guestTimer = setInterval(() => this.refresh(), REMOTE_GUESTS_POLL_MS);
    });
    this.listening = server;
    server.listen(config.port, config.host);
  }

  dispose(): void {
    if (this.guestTimer) clearInterval(this.guestTimer);
    this.guestTimer = null;
    this.listening?.close();
    this.listening?.closeAllConnections();
    this.listening = null;
    this.server = null;
  }

  /** One forwarded hook event from another machine. */
  private receive(event: Record<string, unknown>): void {
    const sessionId = typeof event.session_id === 'string' ? event.session_id : '';
    const host = typeof event.pixel_host === 'string' ? event.pixel_host.slice(0, 64) : '';
    if (!sessionId || !host) return;
    const title = typeof event.pixel_title === 'string' ? event.pixel_title.slice(0, 120) : '';

    // Kept in the office for good: the session ending there doesn't remove it here.
    if (event.hook_event_name !== 'SessionEnd') {
      // Its transcript is on the other machine: hooks-only, filed under the machine's name.
      const forwarded: Record<string, unknown> = { ...event, cwd: cwdFor(host) };
      delete forwarded.transcript_path;
      delete forwarded.pixel_host;
      delete forwarded.pixel_title;
      delete forwarded.pixel_letters;
      this.ensureAgent(sessionId, host);
      this.runtime.handleHookEvent('claude', forwarded);
      this.takeLetter(sessionId, event);
    }

    const sessions = this.sessions;
    const known = sessions[sessionId];
    const now = Date.now();
    if (
      !known ||
      known.host !== host ||
      (title && known.title !== title) ||
      now - (known.seenAt ?? 0) >= REMOTE_SEEN_AT_STEP_MS
    ) {
      sessions[sessionId] = { host, title: title || known?.title, seenAt: now };
      writeConfig(this.config);
    }
    this.label(sessionId, host, title || known?.title);
  }

  /** A remote agent wrote to its outbox, its send folder or a conclusion:
   *  the same file here (a letter marked with who wrote it). */
  private takeLetter(sessionId: string, event: Record<string, unknown>): void {
    this.takeCarriedLetters(sessionId, event.pixel_letters);
    if (event.hook_event_name !== 'PostToolUse') return;
    const input = event.tool_input as
      | {
          file_path?: unknown;
          content?: unknown;
          old_string?: unknown;
          new_string?: unknown;
          replace_all?: unknown;
        }
      | undefined;
    if (typeof input?.file_path !== 'string') return;
    const where = input.file_path.replace(/\\/g, '/');
    const conclusion = REMOTE_CONCLUSION_FILE.exec(where)?.[1];
    if (conclusion) {
      this.takeConclusion(sessionId, conclusion, event.tool_name, input);
      return;
    }
    if (event.tool_name !== 'Write' || typeof input.content !== 'string') return;
    const m = REMOTE_OUTBOX_FILE.exec(where);
    if (!m) return;
    this.saveLetter(sessionId, m[1], m[2], input.content);
  }

  /** Letters the remote script found in its outbox/send folders that no Write
   *  reported (written by a shell command): `[{ folder, name, content }]`. */
  private takeCarriedLetters(sessionId: string, letters: unknown): void {
    if (!Array.isArray(letters)) return;
    for (const l of letters.slice(0, REMOTE_MAX_LETTERS)) {
      if (typeof l !== 'object' || l === null) continue;
      const { folder, name, content } = l as Record<string, unknown>;
      if (typeof folder !== 'string' || !REMOTE_LETTER_FOLDERS.includes(folder)) continue;
      if (typeof name !== 'string' || /[/\\]/.test(name) || name.startsWith('..')) continue;
      if (typeof content !== 'string') continue;
      this.saveLetter(sessionId, folder, name, content);
    }
  }

  /** One letter into the same folder here, marked with who wrote it. */
  private saveLetter(sessionId: string, folder: string, name: string, content: string): void {
    if (!isRecordFile(name)) return;
    const dir = path.join(os.homedir(), '.pixel-agents', folder);
    try {
      fs.mkdirSync(dir, { recursive: true });
      let file = path.join(dir, name);
      for (let n = 2; fs.existsSync(file); n++)
        file = path.join(dir, name.replace(/\.md$/, `-${n}.md`));
      fs.writeFileSync(file, `從：${sessionId}\n${content}`);
    } catch (e) {
      console.warn('[Pixel Agents] Remote office: could not take a letter', e);
    }
  }

  /** A remote agent wrote (or edited) a conclusion: the copy here follows, and
   *  remembers who wrote it, so the user's answer goes back to it. */
  private takeConclusion(
    sessionId: string,
    name: string,
    tool: unknown,
    input: { content?: unknown; old_string?: unknown; new_string?: unknown; replace_all?: unknown },
  ): void {
    if (!isRecordFile(name) || name.endsWith(CONCLUSIONS_REPLY_SUFFIX)) return;
    const file = path.join(conclusionsDir(), name);
    try {
      fs.mkdirSync(conclusionsDir(), { recursive: true });
      if (tool === 'Write' && typeof input.content === 'string') {
        fs.writeFileSync(file, input.content);
      } else if (
        tool === 'Edit' &&
        typeof input.old_string === 'string' &&
        typeof input.new_string === 'string'
      ) {
        const before = fs.readFileSync(file, 'utf8');
        const after = input.replace_all
          ? before.split(input.old_string).join(input.new_string)
          : before.replace(input.old_string, () => input.new_string as string);
        fs.writeFileSync(file, after);
      } else {
        return;
      }
      setConclusionAuthor(name, sessionId);
    } catch (e) {
      console.warn('[Pixel Agents] Remote office: could not take a conclusion', e);
    }
  }

  /** Whether a session is one of the remote office's. */
  isRemote(sessionId: string | undefined): boolean {
    return !!sessionId && !!this.server && !!this.sessions[sessionId];
  }

  /** Leave a message for a remote session; its script picks it up. */
  mail(sessionId: string, text: string): boolean {
    if (!this.isRemote(sessionId)) return false;
    const box = readMail();
    box[sessionId] = [...(box[sessionId] ?? []), text].slice(-REMOTE_OFFICE_MAX_MAIL);
    return writeMail(box);
  }

  /** The messages waiting for a session, handed over once (then gone). */
  private takeMail(sessionId: string): string[] {
    if (!this.sessions[sessionId]) return [];
    const box = readMail();
    const list = box[sessionId] ?? [];
    if (list.length === 0) return [];
    delete box[sessionId];
    return writeMail(box) ? list : [];
  }

  private guestTimer: ReturnType<typeof setInterval> | null = null;
  private shownGuests = -1;

  /** Tell the office how many are registered (signatures in the guest book); `force` re-sends. */
  refresh(force = false): void {
    const count = Object.keys(this.sessions).length;
    if (count === this.shownGuests && !force) return;
    this.shownGuests = count;
    this.store.broadcast({ type: 'remoteGuests', count });
  }

  /** Each machine's running chats that don't take part yet, as its watcher last said. */
  private waiting = new Map<
    string,
    { at: number; chats: Array<{ sessionId: string; name: string }> }
  >();

  /** A watcher's list of chats not yet allowed: kept for the guest book; their ids back. */
  private noteWaiting(host: string, raw: string | null): string[] {
    if (raw === null) return [];
    let chats: Array<{ sessionId: string; name: string }> = [];
    try {
      const list: unknown = JSON.parse(raw);
      if (Array.isArray(list)) {
        chats = list
          .filter(
            (e): e is [string, string] =>
              Array.isArray(e) &&
              typeof e[0] === 'string' &&
              REMOTE_SESSION_ID.test(e[0]) &&
              typeof e[1] === 'string',
          )
          .slice(0, REMOTE_WAITING_MAX)
          .map(([sessionId, name]) => ({ sessionId, name: name.slice(0, REMOTE_TITLE_MAX) }));
      }
    } catch {
      // an older watcher, or garbled: nothing offered
    }
    this.waiting.set(host, { at: Date.now(), chats });
    return chats.map((c) => c.sessionId);
  }

  /** Chats running on other machines that could join (their watcher reported them lately). */
  candidates(): Array<{ sessionId: string; host: string; name: string }> {
    const now = Date.now();
    const out: Array<{ sessionId: string; host: string; name: string }> = [];
    const sessions = this.sessions;
    for (const [host, w] of this.waiting) {
      if (now - w.at > REMOTE_WAITING_FRESH_MS) continue;
      for (const c of w.chats) if (!sessions[c.sessionId]) out.push({ ...c, host });
    }
    return out;
  }

  /** Sign a chat in: in the office now; its machine allows it on its watcher's next call. */
  register(sessionId: string, host: string, name: string): void {
    if (!this.server) return;
    this.sessions[sessionId] = { host, title: name || undefined, seenAt: Date.now() };
    writeConfig(this.config);
    this.ensureAgent(sessionId, host);
    this.label(sessionId, host, name || undefined);
    this.refresh();
  }

  /** Where the office listens for other machines, if it does. */
  get address(): string | undefined {
    return this.server ? `${this.config.host}:${this.config.port}` : undefined;
  }

  /** The remembered remote sessions, most recently heard from first. */
  registrations(): {
    sessionId: string;
    host: string;
    title?: string;
    seenAt: number;
    inOffice: boolean;
  }[] {
    const now = Date.now();
    return Object.entries(this.sessions)
      .map(([sessionId, s]) => ({
        sessionId,
        host: s.host,
        title: s.title,
        seenAt: s.seenAt ?? now,
        inOffice: this.agentFor(sessionId) !== undefined,
      }))
      .sort((a, b) => b.seenAt - a.seenAt);
  }

  /** Out of the office and forgotten (its waiting mail too): its next event registers it again. */
  forget(sessionId: string): void {
    const sessions = this.sessions;
    const id = this.agentFor(sessionId);
    if (id !== undefined) this.runtime.removeAgent(id);
    if (!sessions?.[sessionId]) return;
    delete sessions[sessionId];
    writeConfig(this.config);
    const box = readMail();
    if (box[sessionId]) {
      delete box[sessionId];
      writeMail(box);
    }
  }

  /** Sessions with no event for `maxAgeMs` leave the office (a new event brings them back). */
  leaveStale(maxAgeMs: number): void {
    if (!this.server) return; // the window that listens keeps the list
    const sessions = this.sessions;
    const now = Date.now();
    const stale = Object.keys(sessions).filter(
      (sid) => now - (sessions[sid].seenAt ?? now) >= maxAgeMs,
    );
    if (stale.length === 0) return;
    const box = readMail();
    for (const sid of stale) {
      console.log(
        `[Pixel Agents] Remote "${sessions[sid].title ?? sid.slice(0, 8)}" unused for days: leaving`,
      );
      const id = this.agentFor(sid);
      if (id !== undefined) this.runtime.removeAgent(id);
      delete sessions[sid];
      delete box[sid];
    }
    writeConfig(this.config!);
    writeMail(box);
  }

  /** Sessions of a machine that no longer run there leave the office. */
  private prune(host: string, alive: ReadonlySet<string>): void {
    const sessions = this.sessions;
    const gone = Object.keys(sessions).filter(
      (sid) => sessions[sid].host === host && !alive.has(sid),
    );
    if (gone.length === 0) return;
    const box = readMail();
    for (const sid of gone) {
      const id = this.agentFor(sid);
      if (id !== undefined) this.runtime.removeAgent(id);
      delete sessions[sid];
      delete box[sid];
    }
    writeConfig(this.config);
    writeMail(box);
  }

  /** Make sure a remote session has its character: an unknown session goes
   *  through SessionStart + Stop, the runtime's own path for a hooks-only agent. */
  private ensureAgent(sessionId: string, host: string): void {
    if (this.agentFor(sessionId) !== undefined) return;
    this.runtime.handleHookEvent('claude', {
      hook_event_name: 'SessionStart',
      session_id: sessionId,
      cwd: cwdFor(host),
      source: 'startup',
    });
    this.runtime.handleHookEvent('claude', {
      hook_event_name: 'Stop',
      session_id: sessionId,
      cwd: cwdFor(host),
    });
  }

  /** Bring back the remembered remote sessions (idle) after a reload. */
  private restoreSessions(): void {
    for (const [sessionId, s] of Object.entries(this.sessions)) {
      this.ensureAgent(sessionId, s.host);
      this.label(sessionId, s.host, s.title);
    }
  }

  /** A remembered remote session's name (its title, as the office lists it), for one not in the office. */
  nameOf(sessionId: string): string | undefined {
    return this.sessions[sessionId]?.title;
  }

  private agentFor(sessionId: string): number | undefined {
    for (const [id, agent] of this.store) if (agent.sessionId === sessionId) return id;
    return undefined;
  }

  private label(sessionId: string, host: string, title: string | undefined): void {
    const id = this.agentFor(sessionId);
    const agent = id !== undefined ? this.store.get(id) : undefined;
    if (id === undefined || !agent) return;
    agent.remoteHost = host;
    // A name the user gave it in the office wins (the runtime keeps it shown)
    if (this.runtime.titleOverride?.(sessionId)) return;
    if (title && agent.title !== title) {
      agent.title = title;
      this.store.broadcast({ type: 'agentTitle', id, title });
    }
  }
}
