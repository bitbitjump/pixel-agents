import { execFile } from 'child_process';
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import {
  CLAUDE_CODE_EXTENSION_ID,
  CLAUDE_SESSIONS_DIR,
  PIXEL_AGENTS_DIR,
  RELAY_ATTEMPTS,
  RELAY_DIR,
  RELAY_LOG_FILE,
  RELAY_LOG_MAX_BYTES,
  RELAY_MODEL,
  RELAY_TIMEOUT_MS,
} from './constants.js';

/**
 * Claude Code's sessions on this machine (~/.claude/sessions/<pid>.json) and a
 * way to message one the way sessions message each other (SendMessage). An
 * idle chat tab wakes up and reads it, no Enter needed: the extension itself
 * cannot send into a chat tab, but a short headless Claude Code session can,
 * so one is started for each message (a small model; it only relays).
 */

interface SessionEntry {
  pid?: unknown;
  sessionId?: unknown;
  name?: unknown;
  cwd?: unknown;
  status?: unknown;
}

function sessions(): Array<{ pid: number; sessionId: string; name: string }> {
  return registry().filter((s): s is { pid: number; sessionId: string; name: string } => !!s.name);
}

/** Every entry of the registry; a session only gets its `name` some time after it starts. */
function registry(): Array<{ pid: number; sessionId: string; name?: string }> {
  const dir = path.join(os.homedir(), '.claude', CLAUDE_SESSIONS_DIR);
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  const out: Array<{ pid: number; sessionId: string; name?: string }> = [];
  for (const f of files) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as SessionEntry;
      if (typeof s.sessionId !== 'string') continue;
      out.push({
        pid: typeof s.pid === 'number' ? s.pid : Number.parseInt(f, 10),
        sessionId: s.sessionId,
        name: typeof s.name === 'string' && s.name ? s.name : undefined,
      });
    } catch {
      // a registry file mid-write
    }
  }
  return out;
}

function alive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Whether a session's Claude Code process runs here (a chat tab VS Code
 *  restored but nobody opened yet has none: ListAgents and SendMessage miss it). */
export function sessionRunning(sessionId: string): boolean {
  return registry().some((s) => s.sessionId === sessionId && alive(s.pid));
}

/** The session that goes by a name (ListAgents' names), case ignored. */
export function sessionNamed(wanted: string): string | undefined {
  const w = wanted.trim().toLowerCase();
  const named = sessions().filter((s) => s.name.trim().toLowerCase() === w);
  // A crashed session leaves its registry file behind: one still running wins
  return (named.find((s) => alive(s.pid)) ?? named[0])?.sessionId;
}

/** The name a running session goes by (what SendMessage takes), if it runs here. */
export function liveSessionName(sessionId: string): string | undefined {
  const named = sessions().filter((s) => s.sessionId === sessionId && alive(s.pid));
  return named[named.length - 1]?.name;
}

function claudeBinary(): string {
  const ext = vscode.extensions.getExtension(CLAUDE_CODE_EXTENSION_ID);
  if (ext) {
    const bin = path.join(
      ext.extensionPath,
      'resources',
      'native-binary',
      process.platform === 'win32' ? 'claude.exe' : 'claude',
    );
    if (fs.existsSync(bin)) return bin;
  }
  return 'claude';
}

/**
 * Message a running session by its name. Resolves whether it went out. A relay
 * that fails to run (a timeout, a crash) is tried once more; every failure is
 * noted in ~/.pixel-agents/relay.log (who and why, never the message).
 */
export async function relayToSession(name: string, text: string): Promise<boolean> {
  for (let attempt = 1; attempt <= RELAY_ATTEMPTS; attempt++) {
    const result = await relayOnce(name, text);
    if (result === 'ok') return true;
    noteRelayFailure(name, attempt, result);
    // It ran and answered: SendMessage itself failed, or it went out and the
    // answer was odd. Running it again could send it twice.
    if (!result.startsWith('error:')) return false;
  }
  return false;
}

function noteRelayFailure(name: string, attempt: number, why: string): void {
  const file = path.join(os.homedir(), PIXEL_AGENTS_DIR, RELAY_LOG_FILE);
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > RELAY_LOG_MAX_BYTES) fs.rmSync(file);
    fs.appendFileSync(
      file,
      `${new Date().toISOString()} to "${name}" (try ${attempt}): ${why.replace(/\s+/g, ' ').slice(0, 300)}\n`,
    );
  } catch {
    // no log then
  }
}

/** One relay run: 'ok', 'error: …' when it didn't run through, else what it answered. */
function relayOnce(name: string, text: string): Promise<string> {
  const cwd = path.join(os.homedir(), PIXEL_AGENTS_DIR, RELAY_DIR);
  try {
    fs.mkdirSync(cwd, { recursive: true });
  } catch {
    return Promise.resolve('error: no relay folder');
  }
  // A tag the message can't contain: a "</message>" in it would end it early
  let tag = 'message';
  while (text.includes(`</${tag}>`) || name.includes(`</${tag}>`))
    tag = `message-${randomBytes(4).toString('hex')}`;
  const prompt =
    `You are a relay. Call the SendMessage tool exactly once, with \`to\` set to the name between <to> and </to> ` +
    `and \`message\` set to the text between <${tag}> and </${tag}>, copied exactly, character for character. ` +
    'Do nothing else. Then answer with the single word ok, or with the error if the tool failed.\n' +
    `<to>${name}</to>\n<${tag}>${text}</${tag}>`;
  return new Promise((resolve) => {
    execFile(
      claudeBinary(),
      [
        '-p',
        prompt,
        '--model',
        RELAY_MODEL,
        // A relay is plumbing, not an agent: no transcript and no hooks, or the office adopts it.
        '--no-session-persistence',
        '--settings',
        '{"disableAllHooks":true}',
        '--allowedTools',
        'SendMessage',
      ],
      { cwd, timeout: RELAY_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          console.log(`[Pixel Agents] Relay to "${name}" failed: ${err.message}`);
          resolve(`error: ${err.message}`);
          return;
        }
        resolve(/^\s*ok\b/i.test(stdout) ? 'ok' : `answered: ${stdout}`);
      },
    );
  });
}

/** Every Claude session running on this machine, with its transcript. */
export function runningSessions(): Array<{
  sessionId: string;
  cwd: string;
  transcript: string;
  idle: boolean;
}> {
  const dir = path.join(os.homedir(), '.claude', CLAUDE_SESSIONS_DIR);
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  const out: Array<{ sessionId: string; cwd: string; transcript: string; idle: boolean }> = [];
  for (const f of files) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as SessionEntry;
      const pid = typeof s.pid === 'number' ? s.pid : Number.parseInt(f, 10);
      if (typeof s.sessionId !== 'string' || typeof s.cwd !== 'string' || !alive(pid)) continue;
      const transcript = path.join(
        os.homedir(),
        '.claude',
        'projects',
        s.cwd.replace(/[^a-zA-Z0-9]/g, '-'),
        `${s.sessionId}.jsonl`,
      );
      if (fs.existsSync(transcript))
        out.push({ sessionId: s.sessionId, cwd: s.cwd, transcript, idle: s.status === 'idle' });
    } catch {
      // a registry file mid-write
    }
  }
  return out;
}
