import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import {
  CHAT_TAB_ENTRYPOINT_SCAN_BYTES,
  CLAUDE_ADD_TO_CHAT_COMMAND,
  CLAUDE_CHAT_PANEL_VIEW_TYPE,
  CLAUDE_CHAT_TAB_ENTRYPOINT,
  CLAUDE_OPEN_AT_PREFERRED_LOCATION,
  CLAUDE_OPEN_CHAT_TAB_COMMAND,
  INBOX_DIR,
  INBOX_MAX_AGE_MS,
  INBOX_REVEAL_SETTLE_MS,
} from './constants.js';

/**
 * The `entrypoint` of the newest transcript record that carries one: which
 * Claude Code front end is running the session now. A session resumed in a
 * terminal writes `cli` after its chat-tab records, so the newest one wins.
 */
function newestEntrypoint(transcriptPath: string): string | undefined {
  let fd: number;
  try {
    fd = fs.openSync(transcriptPath, 'r');
  } catch {
    return undefined;
  }
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - CHAT_TAB_ENTRYPOINT_SCAN_BYTES);
    const buf = Buffer.alloc(size - start);
    const read = fs.readSync(fd, buf, 0, buf.length, start);
    const matches = buf.toString('utf8', 0, read).match(/"entrypoint":"([^"]+)"/g);
    const last = matches?.at(-1);
    return last ? last.slice('"entrypoint":"'.length, -1) : undefined;
  } catch {
    return undefined;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Bring a session's Claude Code chat tab forward, when the session is running
 * in one. Returns false (and opens nothing) for a session running anywhere
 * else: opening a chat tab on a terminal session would run it twice.
 */
export async function revealClaudeChatTab(
  sessionId: string,
  transcriptPath: string,
  initialPrompt?: string,
): Promise<boolean> {
  if (newestEntrypoint(transcriptPath) !== CLAUDE_CHAT_TAB_ENTRYPOINT) return false;
  try {
    // Opened where the user keeps Claude (the side bar or an editor tab, as
    // Claude Code remembers); a session already open in a tab is brought forward.
    await vscode.commands.executeCommand(
      CLAUDE_OPEN_CHAT_TAB_COMMAND,
      sessionId,
      initialPrompt,
      undefined,
      undefined,
      undefined,
      { programmatic: CLAUDE_OPEN_AT_PREFERRED_LOCATION },
    );
    return true;
  } catch (e) {
    console.warn(`[Pixel Agents] Could not open the chat tab of ${sessionId.slice(0, 8)}:`, e);
    return false;
  }
}

/**
 * Put a message in the input box of a session's chat tab, open or not.
 * Claude Code takes no text from outside into a tab that is already open (its
 * open command's prompt only fills a NEW tab), but it does @-mention a file
 * into the chat in view. So the message goes into a drop file under
 * ~/.pixel-agents/inbox/ that asks to be deleted once read; the tab is
 * brought forward and the file @-mentioned into its input box. The user sends
 * it with Enter (nothing outside Claude Code may send for them). Returns the
 * file, for the caller to remove once the agent has dealt with it (or null
 * when the tab couldn't be reached).
 */
export async function deliverToChatTab(
  sessionId: string,
  transcriptPath: string,
  text: string,
  title?: string,
): Promise<DeliveredToTab> {
  sweepInbox();
  if (!(await revealClaudeChatTab(sessionId, transcriptPath))) return null;
  // Claude Code @-mentions into EVERY chat in view: with another one showing,
  // the message would land there too, so it is not mentioned at all
  await new Promise((r) => setTimeout(r, INBOX_REVEAL_SETTLE_MS));
  const others = otherChatsInView(title);
  if (others.length > 0) return { others };
  const dir = inboxDir();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, `${stamp}-${sessionId.slice(0, 8)}.md`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, `${text}\n`);
  } catch (e) {
    console.warn('[Pixel Agents] Could not write the inbox file:', e);
    return null;
  }
  try {
    await vscode.commands.executeCommand(CLAUDE_ADD_TO_CHAT_COMMAND, vscode.Uri.file(file));
    return file;
  } catch (e) {
    console.warn('[Pixel Agents] Could not @-mention the message into the chat:', e);
    fs.rmSync(file, { force: true });
    return null;
  }
}

/** A chat tab reached: the message file mentioned into it; or the other chats
 *  in view that kept it from being mentioned; or null, no chat tab to reach. */
export type DeliveredToTab = string | { others: string[] } | null;

/**
 * The Claude Code chat tabs showing in an editor group, other than the one
 * titled `title` (the target, when it is a tab; when it is in the side bar,
 * every tab in view is another chat). The side bar's own chat can't be seen
 * from here: an extension can't ask whether another extension's view is shown.
 */
function otherChatsInView(title: string | undefined): string[] {
  const shown: string[] = [];
  for (const group of vscode.window.tabGroups.all) {
    const tab = group.activeTab;
    if (
      tab?.input instanceof vscode.TabInputWebview &&
      tab.input.viewType.endsWith(CLAUDE_CHAT_PANEL_VIEW_TYPE)
    ) {
      shown.push(tab.label);
    }
  }
  const self = title ? shown.indexOf(title) : -1;
  if (self >= 0) shown.splice(self, 1);
  return shown;
}

/** Close the Claude Code chat tab titled `title`, when exactly one is open
 *  (a chat in the side bar can't be closed from here). */
export function closeClaudeChatTab(title: string): void {
  const tabs = vscode.window.tabGroups.all
    .flatMap((g) => g.tabs)
    .filter(
      (t) =>
        t.input instanceof vscode.TabInputWebview &&
        t.input.viewType.endsWith(CLAUDE_CHAT_PANEL_VIEW_TYPE) &&
        t.label === title,
    );
  if (tabs.length !== 1) return;
  void Promise.resolve(vscode.window.tabGroups.close(tabs[0])).catch((e: unknown) =>
    console.warn(`[Pixel Agents] Could not close the chat tab "${title}":`, e),
  );
}

function inboxDir(): string {
  return path.join(os.homedir(), '.pixel-agents', INBOX_DIR);
}

/** Messages whose agent never took them up (never sent, or the window closed) go after a day. */
function sweepInbox(): void {
  const dir = inboxDir();
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const f of files) {
    try {
      const file = path.join(dir, f);
      if (Date.now() - fs.statSync(file).mtimeMs > INBOX_MAX_AGE_MS)
        fs.rmSync(file, { force: true });
    } catch {
      /* gone meanwhile */
    }
  }
}
