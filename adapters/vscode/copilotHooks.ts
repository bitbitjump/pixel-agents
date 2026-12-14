import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { COPILOT_HOOK_SCRIPT_FILE, COPILOT_HOOKS_FILE } from './constants.js';
import { COPILOT_HOOK_SCRIPT } from './copilotHookScript.js';

/** The events the bot listens to, camelCase (so payloads are camelCase too). */
const EVENTS = [
  'userPromptSubmitted',
  'preToolUse',
  'postToolUse',
  'postToolUseFailure',
  'agentStop',
  // VS Code's Copilot speaks the Claude-compatible names too; a turn's end may come as either
  'Stop',
  'sessionEnd',
  'notification',
];

function copilotHome(): string {
  return process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot');
}

/**
 * Keeps Copilot's hooks pointing at our script: ~/.copilot/hooks/pixel-agents.json
 * (a file of its own, so nothing the user wrote is touched) and the script in
 * ~/.pixel-agents/hooks/. Written only when different. Copilot without hooks
 * support simply never calls it; the bot then reads the transcript alone.
 */
export function installCopilotHooks(): void {
  try {
    const script = path.join(os.homedir(), '.pixel-agents', 'hooks', COPILOT_HOOK_SCRIPT_FILE);
    writeIfChanged(script, COPILOT_HOOK_SCRIPT, 0o755);
    const hooks: Record<string, unknown[]> = {};
    for (const event of EVENTS) {
      hooks[event] = [{ type: 'command', bash: `python3 '${script}' ${event}`, timeoutSec: 5 }];
    }
    writeIfChanged(
      path.join(copilotHome(), 'hooks', COPILOT_HOOKS_FILE),
      `${JSON.stringify({ version: 1, hooks }, null, 2)}\n`,
      0o644,
    );
  } catch (e) {
    console.error('[Pixel Agents] could not install the Copilot hooks:', e);
  }
}

function writeIfChanged(file: string, text: string, mode: number): void {
  try {
    if (fs.readFileSync(file, 'utf8') === text) return;
  } catch {
    // not there yet
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
}
