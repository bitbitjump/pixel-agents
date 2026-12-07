import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';

import type { AgentRuntime } from '../../server/src/agentRuntime.js';
import type { AgentStateStore } from '../../server/src/agentStateStore.js';
import { addAdoptableProjectDir } from '../../server/src/fileWatcher.js';
import {
  REMOTE_OFFICE_BODY_LIMIT_BYTES,
  REMOTE_OFFICE_CONFIG_FILE,
  REMOTE_OFFICE_CWD_PREFIX,
  REMOTE_OFFICE_HOOK_PATH,
  REMOTE_OFFICE_RESTORE_DELAY_MS,
} from './constants.js';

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
 */

interface RemoteSession {
  host: string;
  title?: string;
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
  private config: RemoteOfficeConfig = {};

  constructor(
    private readonly runtime: AgentRuntime,
    private readonly store: AgentStateStore,
  ) {}

  start(): void {
    const config = readConfig();
    if (!config?.enabled || !config.host || !config.port || !config.token) return;
    this.config = config;
    this.config.sessions ??= {};
    const token = config.token;

    const server = http.createServer((req, res) => {
      if (req.method !== 'POST' || req.url !== REMOTE_OFFICE_HOOK_PATH) {
        res.writeHead(404).end();
        return;
      }
      if (!tokenMatches(req.headers.authorization, token)) {
        res.writeHead(401).end();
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
    server.on('error', (e: NodeJS.ErrnoException) => {
      // Another VS Code window already runs the remote office: it gets the events.
      console.warn(`[Pixel Agents] Remote office: not listening (${e.code ?? e.message})`);
      this.server = null;
    });
    server.listen(config.port, config.host, () => {
      console.log(`[Pixel Agents] Remote office on http://${config.host}:${config.port}`);
      this.server = server;
      setTimeout(() => this.restoreSessions(), REMOTE_OFFICE_RESTORE_DELAY_MS);
    });
  }

  dispose(): void {
    this.server?.close();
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
      this.ensureAgent(sessionId, host);
      this.runtime.handleHookEvent('claude', forwarded);
    }

    const known = this.config.sessions![sessionId];
    if (!known || known.host !== host || (title && known.title !== title)) {
      this.config.sessions![sessionId] = { host, title: title || known?.title };
      writeConfig(this.config);
    }
    this.label(sessionId, host, title || known?.title);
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
    for (const [sessionId, s] of Object.entries(this.config.sessions ?? {})) {
      this.ensureAgent(sessionId, s.host);
      this.label(sessionId, s.host, s.title);
    }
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
    if (title && agent.title !== title) {
      agent.title = title;
      this.store.broadcast({ type: 'agentTitle', id, title });
    }
  }
}
