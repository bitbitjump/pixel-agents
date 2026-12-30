import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import type { StateAdapter } from '../../core/src/adapter.js';
import { repeatFor, rosterPick } from '../../core/src/paletteUtils.js';
import type { HookProvider } from '../../core/src/provider.js';
import { buildAgentDiagnostics } from '../../server/src/agentDiagnostics.js';
import { agentCreatedMessage } from '../../server/src/agentMessages.js';
import { AgentRuntime } from '../../server/src/agentRuntime.js';
import { AgentStateStore } from '../../server/src/agentStateStore.js';
import type {
  LoadedAssets,
  LoadedCharacterSprites,
  LoadedPetSprites,
} from '../../server/src/assetLoader.js';
import {
  loadCarpetTiles,
  loadDefaultLayout,
  loadFloorTiles,
  loadWallTiles,
  sendAssetsToWebview,
  sendCarpetTilesToWebview,
  sendCharacterSpritesToWebview,
  sendFloorTilesToWebview,
  sendPetSpritesToWebview,
  sendWallTilesToWebview,
} from '../../server/src/assetLoader.js';
import {
  loadAllFurniture,
  loadAllPets,
  loadExternalCharacters,
} from '../../server/src/assetReload.js';
import { cardOrderMessage, saveCardOrder } from '../../server/src/cardOrder.js';
import {
  characterProfilesLoadedMessage,
  handleCharacterProfilesClientMessage,
  watchCharacterProfiles,
} from '../../server/src/characterProfilesPersistence.js';
import { getCharacterProfiles } from '../../server/src/characterProfilesStore.js';
import {
  getHooksConsent,
  getHooksEnabled,
  grantHooksConsent,
  readConfig,
  setHooksEnabled as persistHooksEnabled,
  writeConfig,
} from '../../server/src/configPersistence.js';
import {
  handleDirectoryClientMessage,
  type HostDirectoryEntry,
  listDirectories,
} from '../../server/src/directories.js';
import { collectDirectorySuggestions } from '../../server/src/directorySuggestions.js';
import { setDirectoryNameResolver, setTerminalAdapter } from '../../server/src/fileWatcher.js';
import type { JsonFileWatcher } from '../../server/src/jsonFileWatcher.js';
import {
  readLayoutFromFile,
  watchLayoutFile,
  writeLayoutToFile,
} from '../../server/src/layoutPersistence.js';
import { getPaletteCount } from '../../server/src/paletteAssigner.js';
import { PathSet } from '../../server/src/pathKey.js';
import type { ConsentEffects } from '../../server/src/providers/hook/consentExecutor.js';
import { applyConsentChoice } from '../../server/src/providers/hook/consentExecutor.js';
import { hooksConsentRequest } from '../../server/src/providers/hook/consentGate.js';
import {
  claudeProvider,
  copyHookScript,
  hookProviderById,
  hookProviders,
} from '../../server/src/providers/index.js';
import { recentCharactersMessage, recordCharacterUse } from '../../server/src/recentCharacters.js';
import { PixelAgentsServer } from '../../server/src/server.js';
import { applyUsageBridgeChoice, usageSnapshotMessages } from '../../server/src/usageLimits.js';
import {
  getProjectDirPath,
  launchNewTerminal,
  restoreAgents,
  sendCurrentAgentStatuses,
  sendExistingAgents,
  sendLayout,
} from './agentManager.js';
import { AgentNotes } from './agentNotes.js';
import { closeClaudeChatTab, deliverToChatTab, revealClaudeChatTab } from './claudeChatTab.js';
import { Conclusions } from './conclusions.js';
import {
  AGENT_STALE_AFTER_MS,
  AGENT_STALE_CHECK_MS,
  AGENT_STALE_FIRST_CHECK_MS,
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START,
  CHAT_TAB_START_POLL_MS,
  CHAT_TAB_START_WAIT_MS,
  CONFIG_KEY_AUTO_SHOW_PANEL,
  CONFIG_KEY_AUTO_SPAWN_AGENT,
  GLOBAL_KEY_ALWAYS_SHOW_LABELS,
  GLOBAL_KEY_BYPASS_PERMISSIONS,
  GLOBAL_KEY_GHOST_HEADLESS_AGENTS,
  GLOBAL_KEY_HOOKS_INFO_SHOWN,
  GLOBAL_KEY_LAST_SEEN_VERSION,
  GLOBAL_KEY_SHOW_AREAS,
  GLOBAL_KEY_SHOW_HOST_DIRECTORIES,
  GLOBAL_KEY_SOUND_ENABLED,
  GLOBAL_KEY_WATCH_ALL_SESSIONS,
  IDLE_RECONCILE_MS,
  LAYOUT_REVISION_KEY,
  SEND_MESSAGE_STATUS,
} from './constants.js';
import { installCopilotHooks } from './copilotHooks.js';
import { copilotChatIsLong, CopilotWatch } from './copilotWatch.js';
import { CopilotWindow } from './copilotWindow.js';
import { workspaceDirectories } from './hostDirectories.js';
import { LeftChats } from './leftChats.js';
import { Mailroom } from './mailroom.js';
import { MemoryShelf } from './memoryShelf.js';
import { Notebook } from './notebook.js';
import { type Delivery, Outbox, replyHow } from './outbox.js';
import { RemoteOffice } from './remoteOffice.js';
import { ScheduleCalendar } from './scheduleCalendar.js';
import { liveSessionName, relayToSession, runningSessions, sessionNamed } from './sessionRelay.js';
import { VscodeTerminalAdapter } from './vscodeTerminalAdapter.js';
import { Whiteboard } from './whiteboard.js';

/** Cap on the pending-broadcast queue. If we exceed this, something has gone
 *  wrong (webviewReady never arriving) — log and drop the oldest. */
const MAX_PENDING_BROADCASTS = 1_000;

export class PixelAgentsViewProvider implements vscode.WebviewViewProvider {
  store = new AgentStateStore();
  webviewView: vscode.WebviewView | undefined;

  // Webview iframe takes ~hundreds of ms to load the React app and attach
  // message handlers. Broadcasts that fire in this window are otherwise lost
  // (webview.postMessage delivers to a window without an active listener).
  // Buffer them here and flush on `webviewReady`. Without this, on slow CI
  // runners hook events that arrive during iframe init (mock-claude scenarios
  // start writing within ~3 s of agent spawn) silently never reach the UI.
  private isWebviewReady = false;
  private pendingBroadcasts: Array<Record<string, unknown>> = [];

  // Shared agent lifecycle core (timer Maps, scanners, hook handler, dismissal tracker)
  private runtime: AgentRuntime;
  /** Agents from the user's other machines (remoteOffice.ts). */
  private remoteOffice: RemoteOffice | null = null;
  /** The memory bookshelves' book count, and opening the memory (memoryShelf.ts). */
  private memoryShelf: MemoryShelf | null = null;
  private scheduleCalendar: ScheduleCalendar | null = null;
  /** Notes for the user's other agent (whiteboard.ts). */
  private whiteboard: Whiteboard | null = null;
  /** The desks' notebooks: what agents last said (notebook.ts). */
  private notebook: Notebook | null = null;
  /** Copilot's finished replies, by pigeon at the window (copilotWindow.ts). */
  private copilotWindow: CopilotWindow | null = null;
  /** Agents talking to other chats (outbox.ts). */
  private outbox: Outbox | null = null;
  /** Tells the user when Copilot waits for permission or has stopped. */
  private copilotWatch: CopilotWatch | null = null;
  /** Messages between chats on different machines (send/), handed over by themselves. */
  private mailroom: Mailroom | null = null;
  private readonly agentNotes = new AgentNotes();
  private readonly leftChats = new LeftChats();

  // Global session scanning dismissal tracking
  private globalDismissedFiles = new Set<string>();

  // Bundled default layout (loaded from assets/default-layout.json)
  defaultLayout: Record<string, unknown> | null = null;

  // Root path of bundled assets (set once on first load)
  private assetsRoot: string | null = null;

  // Cross-window layout sync
  layoutWatcher: JsonFileWatcher | null = null;
  private characterProfilesWatcher: { dispose(): void }; // characters.json, shared cross-process

  // Pixel Agents Server (hook event reception)
  private pixelAgentsServer: PixelAgentsServer | null = null;
  private adapter: StateAdapter;

  // Auto-spawn guard: ensures the startup spawn fires at most once per VS Code
  // session, even though webviewReady fires on every panel focus.
  private autoSpawnAttempted = false;

  constructor(
    private readonly context: vscode.ExtensionContext,
    adapter: StateAdapter,
  ) {
    this.adapter = adapter;
    this.store.setAdapter(this.adapter);
    this.store.on('broadcast', this.onInboxStatus);
    // Through the store: the panel hears it there, and so do the embedded
    // server's /ws clients.
    this.characterProfilesWatcher = watchCharacterProfiles(
      (m) => this.store.broadcast(m),
      this.store,
    );
    // Workspace folders are this host's Directory contribution, so a folder
    // added to or removed from the workspace changes the union the drawer
    // shows. Registered once here (not per resolveWebviewView) and buffered
    // when no webview is attached, so the next open sees the current list.
    this.context.subscriptions.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.sendDirectories()),
    );
    this.store.on('agentAdded', (id, agent) => {
      this.sendOrBuffer(agentCreatedMessage(id, agent));
      // What it is for (its card's hover): sent at load for those already in,
      // so one that comes in later needs it too
      const note = agent.sessionId ? this.agentNotes.get(agent.sessionId).note : undefined;
      if (note) this.sendOrBuffer({ type: 'agentNote', id, note });
    });
    this.store.on('agentRemoved', (id) => {
      this.sendOrBuffer({ type: 'agentClosed', id });
    });
    this.store.on('broadcast', (message) => {
      this.sendOrBuffer(message);
    });

    setTerminalAdapter(new VscodeTerminalAdapter());

    // Map an external agent's cwd/projectDir to its Directory name (here, the
    // owning workspace folder's name) — the identity areaMappings is keyed on — so
    // in-area seat placement works. Multi-root only.
    setDirectoryNameResolver(({ cwd, projectDir }) => {
      const folders = vscode.workspace.workspaceFolders;
      if (!folders || folders.length <= 1) return undefined;
      // Prefer a real cwd: most specific containing folder wins (nested folders).
      if (cwd) {
        const owning = folders
          .filter((f) => cwd === f.uri.fsPath || cwd.startsWith(f.uri.fsPath + path.sep))
          .sort((a, b) => b.uri.fsPath.length - a.uri.fsPath.length)[0];
        if (owning) return owning.name;
      }
      // External sessions expose only the hashed projectDir. Match a folder's own hash,
      // allowing a `<hash>-<subpath>` prefix so subdirectory sessions still resolve.
      if (projectDir) {
        const target = path.basename(projectDir);
        const hashOf = (fsPath: string): string => {
          try {
            return path.basename(getProjectDirPath(fsPath));
          } catch {
            return '';
          }
        };
        const owning = folders
          .map((f) => ({ f, hash: hashOf(f.uri.fsPath) }))
          .filter(
            ({ hash }) => hash.length > 0 && (target === hash || target.startsWith(`${hash}-`)),
          )
          .sort((a, b) => b.hash.length - a.hash.length)[0];
        if (owning) return owning.f.name;
      }
      return undefined;
    });

    // Create shared runtime (owns timer Maps, scanners, hook handler, dismissal tracker)
    this.runtime = new AgentRuntime(this.store, claudeProvider);
    this.runtime.titleOverride = (sessionId) => this.agentNotes.get(sessionId).name;
    this.restoreOffice();
    // Claude's own record of who is idle settles turn ends the office missed
    this.idleCheck = setInterval(() => {
      for (const r of runningSessions()) if (r.idle) this.runtime.settleIdleSession(r.sessionId);
    }, IDLE_RECONCILE_MS);
    // Chats nobody has used for days leave the office
    this.staleCheck = setTimeout(() => {
      this.leaveStaleChats();
      this.staleCheck = setInterval(() => this.leaveStaleChats(), AGENT_STALE_CHECK_MS);
    }, AGENT_STALE_FIRST_CHECK_MS);
    this.remoteOffice = new RemoteOffice(this.runtime, this.store);
    this.remoteOffice.start();
    this.memoryShelf = new MemoryShelf(this.store);
    this.memoryShelf.start();
    // User/globalStorage/<our id> → User/workspaceStorage (every workspace's Copilot chats)
    const userDir = path.dirname(path.dirname(context.globalStorageUri.fsPath));
    this.whiteboard = new Whiteboard(
      this.store,
      (title, authorId) => this.copilotWindow?.awaitReply(title, authorId),
      () => copilotChatIsLong(path.join(userDir, 'workspaceStorage')),
    );
    this.whiteboard.start();
    this.notebook = new Notebook(this.store);
    this.copilotWindow = new CopilotWindow(
      this.store,
      this.notebook,
      path.join(userDir, 'workspaceStorage'),
      (id, text) => this.deliver(id, text),
      () => this.copilotWatch?.isWorking() ?? false,
    );
    this.copilotWindow.start();
    this.scheduleCalendar = new ScheduleCalendar(this.store, this.notebook);
    this.scheduleCalendar.start();
    this.copilotWatch = new CopilotWatch(this.store, path.join(userDir, 'workspaceStorage'));
    installCopilotHooks();
    this.copilotWatch.onStopped = (key, words) => this.copilotWindow?.copilotStopped(key, words);
    this.copilotWatch.start();
    this.outbox = new Outbox(this.store, this.notebook, (id, text) => this.deliver(id, text));
    this.outbox.start();
    this.mailroom = new Mailroom(
      this.store,
      (id, text) => this.deliver(id, text),
      (name) => this.agentNamed(name),
      (id) => this.addressOf(id),
    );
    this.mailroom.remoteName = (sid) => this.remoteOffice?.nameOf(sid);
    this.mailroom.noteOf = (id) => {
      const sessionId = this.store.get(id)?.sessionId;
      return sessionId ? this.agentNotes.get(sessionId).note : undefined;
    };
    this.mailroom.start();
    if (this.remoteOffice) this.remoteOffice.agentList = () => this.mailroom?.agents() ?? [];
    this.conclusions = new Conclusions(this.store, this.notebook, async (id, text) => {
      const how = await this.deliver(id, text);
      const agent = this.store.get(id);
      return this.deliveryNote(agent?.title ?? `Agent ${id}`, how, agent?.remoteHost);
    });
    this.conclusions.start();
    this.store.on('broadcast', this.onSendMessage);

    this.initServer();
  }

  private get extensionUri(): vscode.Uri {
    return this.context.extensionUri;
  }

  private get webview(): vscode.Webview | undefined {
    return this.webviewView?.webview;
  }

  /** Post a message to the webview, or buffer it if the iframe isn't ready
   *  yet. Drops silently when no view exists at all (matches prior behavior).
   *  Flushed by the `webviewReady` handler in resolveWebviewView. */
  /**
   * One agent was put down beside another: ask what the first should pass on,
   * then hand it to the second with where to read the first's conversation.
   * A terminal agent gets it typed and sent; a chat-tab session gets it in its
   * input box (Claude Code cannot be told to send it), and on the clipboard
   * for when the tab was already open and Claude Code would not fill it.
   */
  /** What an agent is for, to tell chats apart when picking one: what the user
   *  wrote on its card, else the project it runs in; and its machine. */
  private purposeOf(id: number): string | undefined {
    const agent = this.store.get(id);
    if (!agent) return undefined;
    const note = agent.sessionId ? this.agentNotes.get(agent.sessionId).note : undefined;
    const project = agent.directoryName ?? path.basename(agent.projectDir ?? '').replace(/^-+/, '');
    const what = note || (project ? `專案 ${project}` : undefined);
    const where = agent.remoteHost ? `在 ${agent.remoteHost}` : undefined;
    return [what, where].filter(Boolean).join('，') || undefined;
  }

  /** A name with what it is for: 「名字」（用途）. */
  private labelOf(id: number): string {
    const name = this.store.get(id)?.title ?? `Agent ${id}`;
    const purpose = this.purposeOf(id);
    return purpose ? `「${name}」（${purpose}）` : `「${name}」`;
  }

  /** Added to what the user sends from the office: they pick by pointing at a
   *  character, and a wrong pick would have one chat do another's work. */
  private pickedNote(id: number): string {
    const name = this.store.get(id)?.title ?? `Agent ${id}`;
    const purpose = this.purposeOf(id);
    return (
      `\n\n（這則是使用者在辦公室點選「${name}」${purpose ? `（${purpose}）` : ''}送來的，可能點錯人。` +
      '如果這件事明顯不屬於你的專案或用途，照 ~/.claude/CLAUDE.md「接到跟前面不一樣的工作」轉交給負責的聊天室，再告訴使用者轉給了誰。）'
    );
  }

  /** Pick another agent to pass it to (the first pick was wrong). */
  private async pickOther(exclude: number[], title: string): Promise<number | undefined> {
    const items = [...this.store.entries()]
      .filter(([id]) => id > 0 && !exclude.includes(id))
      .map(([id, a]) => ({
        label: a.title ?? `Agent ${id}`,
        description: this.purposeOf(id),
        id,
      }));
    if (items.length === 0) {
      void vscode.window.showInformationMessage('辦公室裡沒有其他聊天室了。');
      return undefined;
    }
    return (
      await vscode.window.showQuickPick(items, {
        title,
        placeHolder: '要給誰？（可以打名字或用途篩選）',
        matchOnDescription: true,
        ignoreFocusOut: true,
      })
    )?.id;
  }

  private async pairAgents(fromId: number, toId: number): Promise<void> {
    const from = this.store.get(fromId);
    const to = this.store.get(toId);
    if (!from || !to || fromId === toId) return;
    const fromName = from.title ?? `Agent ${fromId}`;
    const toName = to.title ?? `Agent ${toId}`;
    const DISCUSS = '討論到有結論';
    const PASS_ON = '只傳一句話';
    // What's typed here is the message itself (typing used to just filter the
    // two choices away, and Enter did nothing)
    type Choice = vscode.QuickPickItem & {
      mode: 'discuss' | 'passOn' | 'typed' | 'swap' | 'retarget';
    };
    const choices: Choice[] = [
      {
        label: DISCUSS,
        description: `「${fromName}」去找「${toName}」自己談，談完把結論放在會議桌的筆記本`,
        alwaysShow: true,
        mode: 'discuss',
      },
      {
        label: PASS_ON,
        description: `「${toName}」收到一句交代，附上「${fromName}」的對話紀錄`,
        alwaysShow: true,
        mode: 'passOn',
      },
      // Picked by pointing at characters: a wrong pick is put right here
      {
        label: '$(arrow-swap) 對調方向',
        description: `改成「${toName}」→「${fromName}」`,
        alwaysShow: true,
        mode: 'swap',
      },
      {
        label: '$(person) 換一個對象',
        description: `「${fromName}」改傳給別的聊天室`,
        alwaysShow: true,
        mode: 'retarget',
      },
    ];
    const qp = vscode.window.createQuickPick<Choice>();
    qp.title = `${this.labelOf(fromId)} →${this.labelOf(toId)}`;
    qp.placeholder = '選一種，或直接打要傳的話按 Enter';
    qp.ignoreFocusOut = true;
    qp.items = choices;
    qp.onDidChangeValue((value) => {
      const text = value.trim();
      const typed: Choice[] = text
        ? [
            {
              label: `$(send) 傳這句給「${toName}」`,
              description: text,
              alwaysShow: true,
              mode: 'typed',
            },
          ]
        : [];
      qp.items = [...typed, ...choices];
      if (typed.length) qp.activeItems = [qp.items[0]];
    });
    const picked = await new Promise<{ mode: Choice['mode']; text: string } | undefined>(
      (resolve) => {
        qp.onDidAccept(() => {
          const item = qp.selectedItems[0] ?? qp.activeItems[0];
          const text = qp.value.trim();
          if (item) resolve({ mode: item.mode, text });
          else if (text) resolve({ mode: 'typed', text });
          else return;
          qp.hide();
        });
        qp.onDidHide(() => resolve(undefined));
        qp.show();
      },
    );
    qp.dispose();
    if (!picked) return;
    if (picked.mode === 'swap') return this.pairAgents(toId, fromId);
    if (picked.mode === 'retarget') {
      const other = await this.pickOther([fromId, toId], `「${fromName}」要傳給誰？`);
      if (other !== undefined) await this.pairAgents(fromId, other);
      return;
    }
    if (picked.mode === 'discuss') {
      await this.startDiscussion(fromId, [toId]);
      return;
    }
    const ask =
      picked.mode === 'typed'
        ? picked.text
        : await vscode.window.showInputBox({
            title: `${this.labelOf(fromId)} →${this.labelOf(toId)}`,
            prompt: `要「${fromName}」跟「${toName}」說什麼？`,
            placeHolder: '例如：把你剛剛的改動同步給他',
            ignoreFocusOut: true,
          });
    const request = ask?.replace(/\s+/g, ' ').trim();
    if (!request) return;
    const where = from.remoteHost
      ? `對方在另一台電腦 ${from.remoteHost} 上，對話紀錄不在這台。`
      : `對方的完整對話紀錄在 ${from.jsonlFile}（JSONL，從最後往前讀就知道它做了什麼）。`;
    const handoff =
      `[來自另一個聊天室「${fromName}」的交接] 使用者請你：${request}。${where}` +
      // Across machines neither can read the other: answers go by letter
      (from.remoteHost || to.remoteHost ? `\n\n${replyHow(`給${fromName}`, fromName)}` : '') +
      this.pickedNote(toId);
    const how = await this.deliver(toId, handoff);
    this.store.broadcast({ type: 'agentsTalk', ids: [fromId, toId], waitFor: [toId] });
    void vscode.window.showInformationMessage(this.deliveryNote(toName, how, to.remoteHost));
  }

  /**
   * The user starts a discussion from the office: the first agent is asked to
   * talk it over with the others itself (SendMessage, by the rules in
   * ~/.claude/CLAUDE.md) and leave the conclusion on the meeting table.
   */
  private async startDiscussion(hostId: number, otherIds: number[]): Promise<boolean> {
    const host = this.store.get(hostId);
    const others = otherIds
      .filter((id) => id !== hostId)
      .map((id) => ({ id, agent: this.store.get(id) }))
      .filter((o): o is { id: number; agent: NonNullable<typeof o.agent> } => !!o.agent);
    if (!host || others.length === 0) return false;
    const hostName = host.title ?? `Agent ${hostId}`;
    // The name SendMessage takes: the session's name, which may not be its title
    const names = others.map((o) => this.addressOf(o.id));
    const topic = (
      await vscode.window.showInputBox({
        title: `討論：${this.labelOf(hostId)} 和 ${others.map((o) => this.labelOf(o.id)).join('、')}`,
        prompt: '要他們討論什麼？（他們會自己談到有結論，結論放在會議桌的筆記本）',
        placeHolder: '例如：新 UI 的欄位要不要跟舊版一樣',
        ignoreFocusOut: true,
      })
    )
      ?.replace(/\s+/g, ' ')
      .trim();
    if (!topic) return false;
    const remote = host.remoteHost || others.some((o) => o.agent.remoteHost);
    const text =
      `[辦公室] 使用者請你跟${names.map((n) => `「${n}」`).join('、')}討論：${topic}\n` +
      '照 ~/.claude/CLAUDE.md「跟其他聊天室討論」的做法：用 ListAgents 確認對方、用 SendMessage 直接來回，' +
      '談出結論就寫 ~/.pixel-agents/conclusions/<主題>.md，告訴對方「已結案」，再在背景等使用者回覆。' +
      (remote
        ? '有人在別台電腦上，ListAgents 列不到：跟他傳話就寫 ~/.pixel-agents/send/<主題>.md，第一行「給：名字」，' +
          '下面寫內容，辦公室會自己送到、對方也用同樣方法回你（名單在 ~/.pixel-agents/agents.md）。結論檔照樣寫。'
        : '') +
      this.pickedNote(hostId);
    const how = await this.deliver(hostId, text);
    this.store.broadcast({
      type: 'agentsTalk',
      ids: [hostId, ...others.map((o) => o.id)],
      waitFor: [hostId, ...others.map((o) => o.id)],
    });
    void vscode.window.showInformationMessage(this.deliveryNote(hostName, how, host.remoteHost));
    return true;
  }

  /** Get a message to an agent: typed into its terminal and sent; into its chat
   *  tab's input box (and the clipboard); or, failing both, the clipboard only. */
  /** Messages @-mentioned into chat tabs, removed once their agent has dealt
   *  with them: the turn it was sent in has ended. An agent idle when it got
   *  one ends that turn next; a busy one ends its current turn first. (A
   *  text-only turn reports no start with hooks on, only its end: so ends are
   *  counted.) Never sent, the inbox's day-old sweep takes it. */
  /** Discussions' conclusions, on the meeting table's notebook (conclusions.ts). */
  private conclusions: Conclusions | null = null;

  /** An agent messaging another session in the office (Claude Code's own
   *  SendMessage): they talk at the meeting table, both of them part of it. */
  private readonly onSendMessage = (msg: Record<string, unknown>): void => {
    if (
      msg.type !== 'agentToolStart' ||
      typeof msg.status !== 'string' ||
      typeof msg.id !== 'number'
    )
      return;
    const to = SEND_MESSAGE_STATUS.exec(msg.status)?.[1];
    if (!to) return;
    const toId = this.agentNamed(to);
    if (toId === undefined || toId === msg.id) return;
    this.store.broadcast({ type: 'agentsTalk', ids: [msg.id, toId], waitFor: [msg.id, toId] });
  };

  /** What an agent goes by when others message it: its session's name (what
   *  SendMessage takes, which may not be its title), else its title. */
  private addressOf(id: number): string {
    const agent = this.store.get(id);
    return (
      (agent?.sessionId && !agent.remoteHost && liveSessionName(agent.sessionId)) ||
      agent?.title ||
      `Agent ${id}`
    );
  }

  /** The agent a session name means: its chat's title (ListAgents' names are
   *  the titles, maybe with " [id]" after), else the start of its session id. */
  private agentNamed(name: string): number | undefined {
    const wanted = name
      .replace(/\s*\[[0-9a-f]+\]\s*$/i, '')
      .trim()
      .toLowerCase();
    if (!wanted) return undefined;
    // The name ListAgents gives may not be the chat's title ("data-54"): Claude
    // Code's own session registry says which session goes by it
    const session = sessionNamed(wanted);
    if (session) {
      for (const [id, agent] of this.store.entries())
        if (id > 0 && agent.sessionId === session) return id;
    }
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

  private inboxFiles: Array<{ file: string; id: number; endsLeft: number }> = [];
  private readonly onInboxStatus = (msg: Record<string, unknown>): void => {
    if (msg.type !== 'agentStatus' || msg.status !== 'waiting' || this.inboxFiles.length === 0)
      return;
    this.inboxFiles = this.inboxFiles.filter((m) => {
      if (m.id !== msg.id || --m.endsLeft > 0) return true;
      fs.rmSync(m.file, { force: true });
      return false;
    });
  };

  private async deliver(id: number, text: string): Promise<Delivery> {
    const agent = this.store.get(id);
    if (!agent) return 'clipboard';
    // An agent on another machine: its hook script fetches it from the remote office
    if (agent.remoteHost && agent.sessionId && this.remoteOffice?.mail(agent.sessionId, text)) {
      return 'mailed';
    }
    if (agent.terminalRef) {
      agent.terminalRef.show();
      // Several lines go in as one paste (bracketed paste), or each newline
      // would send what came before it as a message of its own
      const body = text.includes('\n')
        ? `${BRACKETED_PASTE_START}${text}${BRACKETED_PASTE_END}`
        : text;
      agent.terminalRef.sendText(body, false);
      agent.terminalRef.sendText('\r', false);
      return 'sent';
    }
    // A chat tab: messaged like one session messages another, so it wakes and reads it
    let session = agent.sessionId ? liveSessionName(agent.sessionId) : undefined;
    // VS Code restores last time's chat tabs without starting them: open it, let it start
    if (!session && agent.sessionId && agent.jsonlFile)
      session = await this.startChatTab(agent.sessionId, agent.jsonlFile, agent.title);
    if (session) {
      const relayed = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: `傳話給「${agent.title ?? session}」…` },
        () => relayToSession(session, text),
      );
      if (relayed) return 'relayed';
    }
    await vscode.env.clipboard.writeText(text);
    // Its tab goes by the conversation's title: agent.title may be a name given
    // in the office, and the tab would then count as "another chat in view"
    const tabTitle =
      (agent.jsonlFile && claudeProvider.conversationTitle?.(agent.jsonlFile)) || agent.title;
    const file = agent.sessionId
      ? await deliverToChatTab(agent.sessionId, agent.jsonlFile, text, tabTitle)
      : null;
    if (file && typeof file !== 'string') {
      // Claude Code would mention it into every chat in view: only on the clipboard
      const name = agent.title ?? `Agent ${id}`;
      void vscode.window.showWarningMessage(
        `畫面上還開著其他聊天室（${file.others.map((o) => `「${o}」`).join('、')}），` +
          `Claude Code 會把 @ 訊息一起塞進去，所以給「${name}」的這則沒放進輸入框，只複製到剪貼簿。` +
          '把其他聊天室切走或關掉再試，或直接到「' +
          name +
          '」貼上送出。',
      );
      return 'clipboard';
    }
    if (!file) return 'clipboard';
    this.inboxFiles.push({ file, id, endsLeft: agent.turnActive ? 2 : 1 });
    return 'input';
  }

  /** Open a chat tab whose session isn't running and wait for it to start; its name once it runs. */
  private async startChatTab(
    sessionId: string,
    transcript: string,
    title: string | undefined,
  ): Promise<string | undefined> {
    if (!(await revealClaudeChatTab(sessionId, transcript))) return undefined;
    return vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Window,
        title: `打開「${title ?? sessionId.slice(0, 8)}」…`,
      },
      async () => {
        for (let waited = 0; waited < CHAT_TAB_START_WAIT_MS; waited += CHAT_TAB_START_POLL_MS) {
          const name = liveSessionName(sessionId);
          if (name) return name;
          await new Promise((r) => setTimeout(r, CHAT_TAB_START_POLL_MS));
        }
        return liveSessionName(sessionId);
      },
    );
  }

  private deliveryNote(name: string, how: Delivery, host?: string): string {
    if (how === 'sent') return `已傳給「${name}」。`;
    if (how === 'relayed') return `已傳給「${name}」（像聊天室之間傳話一樣，它會自己讀到）。`;
    if (how === 'mailed') {
      return `已放進「${name}」（在 ${host ?? '另一台電腦'} 上）的信箱：它做完手上這輪會自動讀到；閒著的話到那台的聊天室隨便說一句（例如「看信」）。`;
    }
    if (how === 'input')
      return `已放進「${name}」聊天室的輸入框（一個 @ 訊息檔），到那裡按 Enter 送出。`;
    return `訊息已複製到剪貼簿，請到「${name}」的聊天室${host ? `（在 ${host} 上）` : ''}貼上送出。`;
  }

  /** Agents gathered at the meeting table: one message, to every one of them,
   *  each told who else is at the table and where their transcripts are. */
  /** The agents of the saved list, plus every session already running here.
   *  Idempotent: at load (before anything else saves the list) and on each
   *  webviewReady. */
  private restoreOffice(): void {
    // Read here too: at load this runs before the panel's settings handshake
    this.runtime.watchAllSessions.current = this.adapter.getSetting<boolean>(
      GLOBAL_KEY_WATCH_ALL_SESSIONS,
      false,
    );
    restoreAgents(
      this.adapter,
      this.store.nextAgentId,
      this.store.nextTerminalIndex,
      this.store,
      this.runtime.knownJsonlFiles,
      this.runtime.fileWatchers,
      this.runtime.pollingTimers,
      this.runtime.waitingTimers,
      this.runtime.permissionTimers,
      this.runtime.jsonlPollTimers,
      this.runtime.projectScanTimer,
      this.runtime.activeAgentId,
    );
    // Register all restored agents with hook handler
    for (const agent of this.store.values()) {
      this.runtime.registerAgent(agent.sessionId, agent.id);
    }
    // Sessions already running when this copy loaded (a hot swap, or a list
    // an earlier copy failed to save): their SessionStart went elsewhere,
    // and with hooks flowing no scanner would ever find them.
    for (const r of runningSessions()) {
      // A chat left alone for days (its process kept alive by VS Code restoring
      // it) stays out: the stale sweep let it go, and a dismissal lasts only
      // minutes, so every panel reload brought it back. Used again, its
      // transcript grows and its hooks bring it in.
      if (untouchedFor(r.transcript, AGENT_STALE_AFTER_MS)) continue;
      // Sent out with × (or by the sweep), not typed into since: stays out
      if (this.leftChats.staysOut(r.sessionId, r.transcript)) continue;
      this.runtime.adoptRunningSession(r.sessionId, r.transcript, r.cwd, r.idle);
    }
  }

  private async startMeeting(ids: number[]): Promise<void> {
    // Whatever happens (a cancelled question included), nobody stays at the
    // table for a meeting that isn't held; a discussion's talk takes over.
    if (!(await this.holdMeeting(ids))) this.store.broadcast({ type: 'meetingEnded', ids });
  }

  /** True when a discussion now runs at the table (its talk ends the meeting). */
  private async holdMeeting(ids: number[]): Promise<boolean> {
    const agents = ids
      .map((id) => ({ id, agent: this.store.get(id) }))
      .filter((a): a is { id: number; agent: NonNullable<typeof a.agent> } => !!a.agent);
    if (agents.length === 0) return false;
    const nameOf = (a: { id: number; agent: { title?: string } }) =>
      a.agent.title ?? `Agent ${a.id}`;
    if (agents.length >= 2) {
      // Talk it over to a conclusion (one of them leads), or just say something to all
      const SAY = '對大家說一句話';
      const picks = [
        ...agents.map((a) => ({
          label: `由「${nameOf(a)}」主持討論`,
          description: '自己談到有結論，結論放在筆記本',
          id: a.id,
        })),
        { label: SAY, description: '每位都收到同一則交代', id: -1 },
      ];
      const pick = await vscode.window.showQuickPick(picks, {
        title: `會議桌：${agents.map((a) => this.labelOf(a.id)).join('、')}`,
        ignoreFocusOut: true,
      });
      if (!pick) return false;
      if (pick.id !== -1) {
        return this.startDiscussion(
          pick.id,
          agents.map((a) => a.id),
        );
      }
    }
    const ask = await vscode.window.showInputBox({
      title: `會議桌：${agents.map((a) => this.labelOf(a.id)).join('、')}`,
      prompt: `要跟會議桌上的 ${agents.length} 位說什麼？`,
      placeHolder: '例如：大家把各自的進度整理一下，互相確認有沒有衝突',
      ignoreFocusOut: true,
    });
    const request = ask?.replace(/\s+/g, ' ').trim();
    if (!request) return false;
    const notes: string[] = [];
    for (const a of agents) {
      const others = agents
        .filter((o) => o.id !== a.id)
        .map((o) =>
          o.agent.remoteHost
            ? `「${nameOf(o)}」（在 ${o.agent.remoteHost} 上，紀錄不在這台）`
            : `「${nameOf(o)}」（對話紀錄：${o.agent.jsonlFile}）`,
        );
      const text =
        `[會議桌] 使用者對大家說：${request}。` +
        (others.length
          ? `同桌的還有：${others.join('；')}。需要時可以讀他們的對話紀錄（JSONL，從最後往前讀）。`
          : '') +
        // Someone at the table is on another machine: they talk by letter
        (agents.some((o) => o.id !== a.id && (o.agent.remoteHost || a.agent.remoteHost))
          ? `\n\n${replyHow(
              '會議',
              agents
                .filter((o) => o.id !== a.id)
                .map(nameOf)
                .join('、'),
            )}`
          : '') +
        this.pickedNote(a.id);
      const how = await this.deliver(a.id, text);
      if (how !== 'sent') notes.push(this.deliveryNote(nameOf(a), how, a.agent.remoteHost));
    }
    this.notebook?.meetingHeld(agents.map((a) => a.id));
    void vscode.window.showInformationMessage(
      notes.length ? notes.join(' ') : `已傳給會議桌上的 ${agents.length} 位。`,
    );
    return false;
  }

  /**
   * A working agent was carried away from its computer. Ask first, then send
   * Esc to its terminal: the same as pressing Esc in Claude Code, which stops
   * the turn and keeps the conversation. A chat-tab session has no terminal
   * and Claude Code offers no command to interrupt it, so it is only told so.
   */
  /** An agent card was right-clicked: change its character, its name in the
   *  office, or what it is for (kept by session in agent-notes.json). */
  private async defineAgent(id: number): Promise<void> {
    const agent = this.store.get(id);
    if (!agent) return;
    const sessionId = agent.sessionId;
    const known = sessionId ? this.agentNotes.get(sessionId) : {};
    const shown = known.name || agent.title || `Agent ${id}`;
    const choice = await vscode.window.showQuickPick(
      [
        {
          label: '設計它的造型',
          description: '打開角色設計，選好它穿的角色',
          what: 'design' as const,
        },
        { label: '換成別的角色', description: '從角色名單挑一個', what: 'look' as const },
        {
          label: '改名字',
          description: known.name ? `現在：${known.name}` : '只改辦公室裡顯示的名字',
          what: 'name' as const,
        },
        { label: '寫角色說明', description: known.note ?? '它負責什麼', what: 'note' as const },
      ],
      { title: `定義「${shown}」` },
    );
    if (!choice) return;
    if (choice.what === 'design') {
      void this.webview?.postMessage({ type: 'editCharacter', palette: agent.palette ?? 0 });
      return;
    }
    if (choice.what === 'look') {
      const profiles = getCharacterProfiles();
      const count = getPaletteCount();
      const items = Array.from({ length: count }, (_, palette) => ({
        label: profiles[palette]?.name || `角色 ${palette + 1}`,
        description: palette === agent.palette ? '現在穿的' : undefined,
        palette,
      }));
      const pick = await vscode.window.showQuickPick(items, {
        title: `「${shown}」要換成哪個角色？`,
      });
      if (!pick || !this.store.get(id) || pick.palette === agent.palette) return;
      const worn = [...this.store.entries()]
        .filter(([other]) => other !== id)
        .map(([, a]) => ({ palette: a.palette ?? -1, repeat: a.repeat }));
      agent.palette = pick.palette;
      agent.repeat = repeatFor(pick.palette, worn);
      this.store.broadcast({
        type: 'agentLookChanged',
        id,
        palette: agent.palette,
        repeat: agent.repeat,
      });
      return;
    }
    if (!sessionId) {
      void vscode.window.showWarningMessage('這個小人沒有對應的聊天室，名字和說明存不起來。');
      return;
    }
    if (choice.what === 'name') {
      const name = await vscode.window.showInputBox({
        title: `「${shown}」在辦公室裡叫什麼？`,
        prompt:
          '只改辦公室裡的名牌，不動 Claude 的對話標題。留空＝用回對話標題。傳話時新舊名字都認得。',
        value: known.name ?? '',
      });
      if (name === undefined) return;
      this.agentNotes.set(sessionId, 'name', name);
      this.runtime.refreshAgentTitles();
      return;
    }
    const note = await vscode.window.showInputBox({
      title: `「${shown}」負責什麼？`,
      prompt:
        '滑到它的頭像上看得到，也會寫進 ~/.pixel-agents/agents.md 給別的聊天室看。留空＝刪掉。',
      value: known.note ?? '',
    });
    if (note === undefined) return;
    this.agentNotes.set(sessionId, 'note', note);
    this.store.broadcast({ type: 'agentNote', id, note: note.trim() });
  }

  /** Every agent's description, for an office that just (re)loaded. */
  private sendAgentNotes(): void {
    for (const [id, agent] of this.store.entries()) {
      const note = agent.sessionId ? this.agentNotes.get(agent.sessionId).note : undefined;
      if (note) void this.webview?.postMessage({ type: 'agentNote', id, note });
    }
  }

  private async confirmInterrupt(id: number): Promise<void> {
    const agent = this.store.get(id);
    if (!agent) return;
    const name = agent.title ?? `Agent ${id}`;
    if (!agent.terminalRef) {
      void vscode.window.showInformationMessage(
        agent.remoteHost
          ? `「${name}」在 ${agent.remoteHost} 上執行，無法從這裡中止；請到那台的聊天室按停止。`
          : `「${name}」在 Claude 聊天面板裡執行，無法從辦公室中止；請到它的聊天室按停止。`,
      );
      return;
    }
    const stop = '中止';
    const choice = await vscode.window.showWarningMessage(
      `要中止「${name}」目前的工作嗎？`,
      {
        modal: true,
        detail:
          '會對它的終端機送出 Esc，和在終端機按 Esc 一樣：停下手上的動作，對話保留，之後可以叫它繼續。',
      },
      stop,
    );
    if (choice === stop && this.store.get(id)?.terminalRef === agent.terminalRef) {
      agent.terminalRef.sendText('\x1b', false);
    }
  }

  private sendOrBuffer(message: Record<string, unknown>): void {
    const wv = this.webview;
    if (!wv) return;
    if (this.isWebviewReady) {
      wv.postMessage(message);
      return;
    }
    if (this.pendingBroadcasts.length >= MAX_PENDING_BROADCASTS) {
      console.warn(
        `[Pixel Agents] Webview buffer overflow (${MAX_PENDING_BROADCASTS}). webviewReady never arrived — dropping oldest message.`,
      );
      this.pendingBroadcasts.shift();
    }
    this.pendingBroadcasts.push(message);
  }

  /** This host's Directory contribution: every workspace folder, read-only in
   *  the office. Shared with the launch path, which needs the same union to
   *  name the agents it creates (adapters/vscode/hostDirectories.ts). */
  private hostDirectories(): HostDirectoryEntry[] {
    return workspaceDirectories();
  }

  /** The workspace folders the drawer lists: all of them while Show Workspace
   *  Folders is on, none while it is off (the default). Only the list is gated
   *  -- launches still name agents from every workspace folder, so their labels
   *  and Area mappings don't depend on the setting. */
  private shownHostDirectories(): HostDirectoryEntry[] {
    return this.adapter.getSetting<boolean>(GLOBAL_KEY_SHOW_HOST_DIRECTORIES, false)
      ? this.hostDirectories()
      : [];
  }

  /** Send the current union (user-defined + shown workspace folders) to the
   *  office. Also the success signal for a Directory mutation. */
  private sendDirectories(): void {
    this.sendOrBuffer({
      type: 'directoriesLoaded',
      directories: listDirectories(this.shownHostDirectories()),
    });
  }

  private initServer(): void {
    this.pixelAgentsServer = new PixelAgentsServer();
    this.pixelAgentsServer.onHookEvent((providerId, event) => {
      this.runtime.handleHookEvent(providerId, event);
    });

    this.pixelAgentsServer
      .start({ store: this.store, embedded: true })
      .then((config) => {
        // Server always starts regardless of hooks-enabled state.
        // It's the foundation for WebSocket transport and health monitoring.
        // Only hook installation/script-copy is gated by the toggle. The
        // runtime's single hooksEnabled ref follows the Claude provider until
        // the scanners grow per-provider awareness with the Settings UI.
        const hooksEnabled = getHooksEnabled(claudeProvider.id);
        this.runtime.hooksEnabled.current = hooksEnabled;
        if (hooksEnabled) {
          void this.installHooksIfConsented(config.port, config.token);
        }
        // An installed usage bridge runs the script from ~/.pixel-agents/hooks/:
        // bring it up to this version's copy.
        for (const provider of hookProviders) {
          provider.usageBridge?.refreshScript(this.context.extensionPath);
        }
        console.log(`[Pixel Agents] Server: ready on port ${config.port}`);
      })
      .catch((e) => {
        console.error(`[Pixel Agents] Failed to start server: ${e}`);
      });
  }

  /** Copy the hook script, THEN install the settings.json entries, surfacing
   *  every failure instead of swallowing it.
   *
   *  Script first, deliberately: an entry whose command points at a script that
   *  is not on disk makes Claude Code spawn a dead `node` for every event, so a
   *  failed copy must abort the install rather than run alongside it. And
   *  `hooksStatus: true` is sent ONLY after both steps succeeded — it reports
   *  actual install state, never intent (core/asyncapi.yaml). */
  private async installHooksAndScript(
    provider: HookProvider,
    port: number | undefined,
    token: string | undefined,
  ): Promise<void> {
    // The bundled claude-hook.js script belongs to the Claude provider alone;
    // another provider's install must neither copy it nor be blocked by it.
    if (provider.id === claudeProvider.id && !copyHookScript(this.context.extensionPath)) {
      vscode.window.showErrorMessage(
        'Pixel Agents: could not install the hook script — hooks not installed.',
      );
      await this.reportHooksStatus(provider);
      return;
    }
    try {
      await provider.installHooks(
        port !== undefined ? `http://127.0.0.1:${port}` : '',
        token ?? '',
      );
    } catch (err: unknown) {
      vscode.window.showErrorMessage(
        `Pixel Agents: ${err instanceof Error ? err.message : String(err)}`,
      );
      await this.reportHooksStatus(provider);
      return;
    }
    // No success report here: both callers already produce a truthful hooksStatus (setHooksEnabled re-derives, the
    // startup path rides the webviewReady handshake). A second optimistic send is a duplicate the Intro's seq-driven
    // verdict could misread.
  }

  /**
   * The ordinary Settings-toggle path (the consent gate is separate, below).
   *
   * The preference is persisted only AFTER the install/uninstall settled, and
   * only when the resulting on-disk state agrees with what was asked. Writing
   * it first is how a user gets stranded: a failed uninstall leaves the entries
   * on disk and still firing, while a persisted hooks-off makes the next
   * activation skip the consent/install path entirely — never asked again, and
   * the checkbox reads "off" so clicking it would install rather than remove.
   */
  private async setHooksEnabled(provider: HookProvider, enabled: boolean): Promise<void> {
    if (enabled) {
      // An explicit Settings toggle IS the consent to modify the provider's
      // settings file.
      grantHooksConsent(provider.id);
      const serverConfig = this.pixelAgentsServer?.getConfig();
      await this.installHooksAndScript(provider, serverConfig?.port, serverConfig?.token);
    } else {
      try {
        await provider.uninstallHooks();
      } catch (err: unknown) {
        vscode.window.showErrorMessage(
          `Pixel Agents: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    // Re-derive rather than trust the call: installHooksAndScript already
    // swallows its own failures into an error message, and either way the file
    // on disk is the only authority for what is actually firing.
    let installed: boolean;
    try {
      installed = await provider.areHooksInstalled();
    } catch {
      return; // the failure was already surfaced; do not also persist on a guess
    }
    if (installed === enabled) {
      persistHooksEnabled(provider.id, enabled);
      // The runtime's single hooksEnabled ref gates the CLAUDE scanners; it
      // follows only the Claude provider until the scanners grow per-provider
      // awareness alongside the Settings UI.
      if (provider.id === claudeProvider.id) this.runtime.hooksEnabled.current = enabled;
      console.log(`[Pixel Agents] Hooks ${enabled ? 'enabled' : 'disabled'} by user`);
    }
    // Report the truth either way: on failure the entries are still on disk and
    // still firing, and a checkbox stuck "off" over live hooks offers no retry.
    this.sendOrBuffer({ type: 'hooksStatus', providerId: provider.id, installed });
  }

  /** Broadcast the ACTUAL install state, re-derived from the provider's settings file. Every failure path calls it so
   *  the Settings checkbox — which renders install state, not the preference — self-corrects. Standalone gets it for
   *  free (it re-derives after every toggle); VS Code has no equivalent seam, so failure paths report explicitly. */
  private async reportHooksStatus(provider: HookProvider): Promise<void> {
    try {
      this.sendOrBuffer({
        type: 'hooksStatus',
        providerId: provider.id,
        installed: await provider.areHooksInstalled(),
      });
    } catch {
      // Never let a status broadcast mask the error already surfaced.
    }
  }

  /** First-run consent gate: never touch ~/.claude/settings.json until the
   *  user has approved it once (persisted in config.json, shared with the
   *  standalone CLI).
   *
   *  The dialog itself lives in the WEBVIEW, not in a native modal: the
   *  webviewReady handler sends a `hooksConsentRequest` and the app renders
   *  the same consent modal the standalone browser shows, so both surfaces
   *  ask on identical terms with one rendering. This method therefore only
   *  handles the two populations that are NOT asked:
   *
   *  - Consent already recorded → install straight away.
   *  - Our hooks ALREADY present but no recorded consent — a pre-consent
   *    version installed them silently — consent is granted here and the
   *    install runs with no prompt at all. That install is the 14 -> 12
   *    migration, and it only ever REDUCES scope: it drops UserPromptSubmit
   *    and TaskCreated, the two events that forwarded prompt text and were
   *    consumed by nothing. Nothing this user already had is expanded, so the
   *    friction of a prompt buys them nothing they do not already have.
   *    (This is deliberately NOT the general rule: consent for a fresh
   *    install is still asked for, in full, in the app.)
   *
   *  The fresh-install population gets nothing here — the ask happens when
   *  the office is opened, which also means hooks are not installed until the
   *  panel is first viewed. Fail-closed by construction: no answer, no write. */
  private async installHooksIfConsented(port: number, token: string): Promise<void> {
    if (getHooksConsent(claudeProvider.id) !== 'granted') {
      if (!(await claudeProvider.areHooksInstalled())) {
        return; // fresh install — the webview consent dialog owns this ask
      }
      // Already installed and already firing: grant and migrate silently.
      grantHooksConsent(claudeProvider.id);
    }
    await this.installHooksAndScript(claudeProvider, port, token);
    // Truthful success report for THIS path: a webviewReady handshake that
    // raced the install read the pre-install state, and installHooksAndScript
    // itself no longer sends an optimistic status (its other caller,
    // setHooksEnabled, re-derives on its own).
    await this.reportHooksStatus(claudeProvider);
  }

  /** This surface's half of carrying out a consent answer for one provider. The choice→action rule and the write
   *  order live in the shared consent modules, so the surfaces cannot drift on what counts as approval or on what a
   *  revised answer undoes; only these effects are VS Code-specific. */
  private consentEffects(provider: HookProvider): ConsentEffects {
    return {
      setHooksEnabled: (enabled) => this.setHooksEnabled(provider, enabled),
      uninstallHooks: async () => {
        try {
          await provider.uninstallHooks();
        } catch (err: unknown) {
          vscode.window.showErrorMessage(
            `Pixel Agents: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      },
      areHooksInstalled: () => provider.areHooksInstalled(),
      syncHooksPreferenceOff: () => {
        // Durable writes are the executor's own atomic recordHooksDecline;
        // this only mirrors the live runtime ref the CLAUDE scanners read.
        if (provider.id === claudeProvider.id) {
          this.runtime.hooksEnabled.current = false;
        }
      },
      reportHooksStatus: () => this.reportHooksStatus(provider),
    };
  }

  resolveWebviewView(webviewView: vscode.WebviewView) {
    this.webviewView = webviewView;
    // Fresh iframe; any prior buffer is for the destroyed iframe and obsolete
    // (the `webviewReady` handler resends current state via restoreAgents +
    // sendCurrentAgentStatuses + asset loaders).
    this.isWebviewReady = false;
    this.pendingBroadcasts = [];
    webviewView.webview.options = { enableScripts: true };
    webviewView.webview.html = getWebviewContent(webviewView.webview, this.extensionUri);

    this.viewListener?.dispose();
    this.viewListener = webviewView.webview.onDidReceiveMessage(async (message) => {
      if (message.type === 'launchAgent') {
        const prevAgentIds = new Set(this.store.keys());
        const picked = rosterPick(message.palette, getPaletteCount());
        await launchNewTerminal(
          this.store.nextAgentId,
          this.store.nextTerminalIndex,
          this.store,
          this.runtime.activeAgentId,
          this.runtime.knownJsonlFiles,
          this.runtime.fileWatchers,
          this.runtime.pollingTimers,
          this.runtime.waitingTimers,
          this.runtime.permissionTimers,
          this.runtime.jsonlPollTimers,
          this.runtime.projectScanTimer,
          () => this.store.persist(),
          {
            // Every launch comes from a drawer row and carries its Directory's
            // path; no directoryPath leaves launchNewTerminal's own fallback —
            // the first workspace folder — exactly as it was.
            directoryPath: message.directoryPath as string | undefined,
            // Permission posture is a persisted per-host setting, never a
            // per-launch field: the webview sends only where to launch (and,
            // picked from the roster, which character).
            bypassPermissions: this.adapter.getSetting<boolean>(
              GLOBAL_KEY_BYPASS_PERMISSIONS,
              false,
            ),
            palette: picked,
          },
        );
        // A roster pick moves to the front of the roster.
        const recent = recordCharacterUse(picked);
        if (recent) this.sendOrBuffer(recent);
        // Register newly created agent(s) with hook handler
        for (const [id, agent] of this.store) {
          if (!prevAgentIds.has(id)) {
            this.runtime.registerAgent(agent.sessionId, id);
          }
        }
      } else if (message.type === 'focusAgent') {
        const agent = this.store.get(message.id);
        if (agent) {
          if (agent.terminalRef) {
            agent.terminalRef.show();
          } else if (agent.leadAgentId !== undefined) {
            // Teammate (tmux): focus the lead's terminal instead
            const lead = this.store.get(agent.leadAgentId);
            if (lead?.terminalRef) {
              lead.terminalRef.show();
            }
          } else if (agent.sessionId && agent.jsonlFile) {
            // A session running in a Claude Code chat tab: bring that tab forward
            void revealClaudeChatTab(agent.sessionId, agent.jsonlFile).then((shown) => {
              if (!shown)
                void vscode.window.setStatusBarMessage(
                  `Pixel Agents：「${agent.title ?? `Agent ${message.id}`}」不是在聊天分頁裡跑的，沒有分頁可以跳`,
                  5000,
                );
            });
          }
        } else {
          // The office shows someone this copy doesn't know: reload the panel's list
          void vscode.window.setStatusBarMessage(
            'Pixel Agents：這個小人的資料過期了，正在重新整理辦公室',
            5000,
          );
          this.restoreOffice();
          if (this.webviewView)
            this.webviewView.webview.html = getWebviewContent(
              this.webviewView.webview,
              this.extensionUri,
            );
        }
      } else if (message.type === 'openCopilot') {
        this.copilotWatch?.open();
      } else if (message.type === 'openCalendar') {
        void this.scheduleCalendar?.open();
      } else if (message.type === 'openGuestbook') {
        void this.showRemoteSessions();
      } else if (message.type === 'openOutbox') {
        void this.outbox?.open();
      } else if (message.type === 'openCopilotReply') {
        void this.copilotWindow?.open();
      } else if (message.type === 'openNotebook') {
        // The meeting table's notebook holds the discussions' conclusions
        if (message.meeting && this.conclusions?.any()) void this.conclusions.open();
        else void this.notebook?.open(message.ids, message.meeting);
      } else if (message.type === 'openWhiteboard') {
        void this.whiteboard?.open();
      } else if (message.type === 'openMemory') {
        void this.memoryShelf?.open(message.path);
      } else if (message.type === 'startMeeting') {
        void this.startMeeting(message.ids);
      } else if (message.type === 'pairAgents') {
        void this.pairAgents(message.fromId, message.toId);
      } else if (message.type === 'defineAgent') {
        void this.defineAgent(message.id);
      } else if (message.type === 'interruptAgent') {
        void this.confirmInterrupt(message.id);
      } else if (message.type === 'closeAgent') {
        const agent = this.store.get(message.id);
        if (agent) {
          if (agent.terminalRef) {
            agent.terminalRef.dispose();
          } else if (agent.remoteHost && agent.sessionId) {
            // Its registration goes too, or the next start brings it back
            this.remoteOffice?.forget(agent.sessionId);
          } else {
            // External agent -- remove from tracking and dismiss the file
            // so the external scanner doesn't re-adopt it
            this.runtime.dismissalTracker.dismiss(agent.jsonlFile);
            // Its process runs on: a panel reload would adopt it again
            if (agent.sessionId) this.leftChats.record(agent.sessionId);
            this.runtime.removeAgent(message.id);
          }
        }
      } else if (message.type === 'saveAgentSeats') {
        // Store seat assignments in a separate key (never touched by persistAgents)
        console.log(`[Pixel Agents] State: saveAgentSeats:`, JSON.stringify(message.seats));
        this.adapter.saveSeats(message.seats);
      } else if (message.type === 'saveCardOrder') {
        const loaded = saveCardOrder(this.adapter, message.order, (id) => this.store.has(id));
        if (loaded) this.sendOrBuffer(loaded);
      } else if (message.type === 'saveCharacterProfiles') {
        // The broadcast goes through the store, so the embedded server's /ws
        // clients get it too (the panel hears it there); a refused save's
        // reply is for the panel alone.
        const send = (m: Record<string, unknown>) => this.sendOrBuffer(m);
        handleCharacterProfilesClientMessage(message, {
          broadcast: (m) => this.store.broadcast(m),
          reply: send,
          store: this.store,
          sharedRefsChanged: () => {
            this.sendDirectories();
            send(recentCharactersMessage());
          },
        });
      } else if (message.type === 'exportFile') {
        await this.exportFile(message.filename, message.dataBase64);
      } else if (message.type === 'saveLayout') {
        writeLayoutToFile(message.layout as Record<string, unknown>);
      } else if (message.type === 'setSoundEnabled') {
        this.adapter.setSetting(GLOBAL_KEY_SOUND_ENABLED, message.enabled);
      } else if (message.type === 'setLastSeenVersion') {
        this.adapter.setSetting(GLOBAL_KEY_LAST_SEEN_VERSION, message.version as string);
      } else if (message.type === 'setAlwaysShowLabels') {
        this.adapter.setSetting(GLOBAL_KEY_ALWAYS_SHOW_LABELS, message.enabled);
      } else if (message.type === 'setGhostHeadlessAgents') {
        this.adapter.setSetting(GLOBAL_KEY_GHOST_HEADLESS_AGENTS, message.enabled);
      } else if (message.type === 'setHooksEnabled') {
        // The provider id is echoed by the webview, never originated; an
        // unknown id names nothing to install into, so it is dropped like a
        // junk consent choice.
        const provider = hookProviderById(message.providerId);
        if (provider) void this.setHooksEnabled(provider, message.enabled as boolean);
      } else if (message.type === 'setUsageBridgeEnabled') {
        const provider = hookProviderById(message.providerId);
        if (provider?.usageBridge && typeof message.enabled === 'boolean') {
          void applyUsageBridgeChoice(provider, this.context.extensionPath, message.enabled).then(
            (status) => {
              if (status.error) {
                vscode.window.showErrorMessage(`Pixel Agents: ${status.error}`);
              }
              this.sendOrBuffer({ ...status });
            },
          );
        }
      } else if (message.type === 'hooksConsentResponse') {
        const provider = hookProviderById(message.providerId);
        if (provider) {
          void applyConsentChoice(provider.id, message.choice, this.consentEffects(provider));
        }
      } else if (message.type === 'setHooksInfoShown') {
        this.adapter.setSetting(GLOBAL_KEY_HOOKS_INFO_SHOWN, true);
      } else if (message.type === 'setShowAreas') {
        const enabled = message.enabled as boolean;
        this.adapter.setSetting(GLOBAL_KEY_SHOW_AREAS, enabled);
      } else if (
        message.type === 'saveDirectory' ||
        message.type === 'removeDirectory' ||
        message.type === 'requestDirectorySuggestions'
      ) {
        // Shared with the standalone host: same validation, same union, same
        // machine-wide config. This surface has a single office, so the
        // rebroadcast and the point-to-point reply are the same channel.
        handleDirectoryClientMessage(message as Record<string, unknown>, {
          hostDirectories: () => this.shownHostDirectories(),
          broadcast: (m) => this.sendOrBuffer(m),
          reply: (m) => this.sendOrBuffer(m),
          suggestions: () =>
            collectDirectorySuggestions(claudeProvider, this.shownHostDirectories()),
        });
      } else if (message.type === 'setShowHostDirectories') {
        if (typeof message.enabled === 'boolean') {
          this.adapter.setSetting(GLOBAL_KEY_SHOW_HOST_DIRECTORIES, message.enabled);
          this.sendDirectories();
        }
      } else if (message.type === 'setBypassPermissions') {
        if (typeof message.enabled === 'boolean') {
          this.adapter.setSetting(GLOBAL_KEY_BYPASS_PERMISSIONS, message.enabled);
          // Through the store, not straight to the webview: the store's
          // broadcast also reaches offices on the embedded server's /ws, which
          // launch under this same posture.
          this.store.broadcast({
            type: 'bypassPermissionsUpdated',
            enabled: this.adapter.getSetting<boolean>(GLOBAL_KEY_BYPASS_PERMISSIONS, false),
          });
        }
      } else if (message.type === 'saveAreaMappings') {
        const mappings = message.mappings as Record<string, string[]>;
        const cfg = readConfig();
        cfg.vscode.areaMappings = mappings;
        writeConfig(cfg);
      } else if (message.type === 'setWatchAllSessions') {
        const enabled = message.enabled as boolean;
        this.adapter.setSetting(GLOBAL_KEY_WATCH_ALL_SESSIONS, enabled);
        this.runtime.watchAllSessions.current = enabled;
        if (enabled) {
          // Clear only toggle-specific dismissals so global agents can be re-adopted
          for (const file of this.globalDismissedFiles) {
            this.runtime.dismissalTracker.clearDismissal(file);
          }
          this.globalDismissedFiles.clear();
        } else {
          // Remove all external agents not from the current workspace folders.
          // PathSet: an agent adopted via hooks carries Claude's spelling of the
          // project dir, which differs from VS Code's by drive-letter case on Windows.
          const workspaceDirs = new PathSet();
          for (const folder of vscode.workspace.workspaceFolders ?? []) {
            const dir = getProjectDirPath(folder.uri.fsPath);
            if (dir) workspaceDirs.add(dir);
          }
          const toRemove: number[] = [];
          for (const [id, agent] of this.store) {
            if (agent.isExternal && !workspaceDirs.has(agent.projectDir)) {
              toRemove.push(id);
            }
          }
          for (const id of toRemove) {
            const agent = this.store.get(id);
            if (agent) {
              this.runtime.dismissalTracker.dismiss(agent.jsonlFile);
              this.globalDismissedFiles.add(agent.jsonlFile);
              this.runtime.knownJsonlFiles.delete(agent.jsonlFile);
            }
            this.runtime.removeAgent(id);
          }
        }
      } else if (message.type === 'webviewReady') {
        // Flush any messages buffered while the iframe was loading. Mark
        // ready BEFORE flush so re-entrant broadcasts (triggered by handlers
        // below) go directly. Order is preserved: buffered first, new second.
        this.isWebviewReady = true;
        const buffered = this.pendingBroadcasts;
        this.pendingBroadcasts = [];
        for (const msg of buffered) {
          this.webview?.postMessage(msg);
        }
        // Provider capabilities: tool taxonomy for webview animation + subagent rendering.
        // Sent once before restoreAgents so characters render with correct animations
        // from the first frame.
        this.webview?.postMessage({
          type: 'providerCapabilities',
          readingTools: [...claudeProvider.readingTools],
          subagentToolNames: [...claudeProvider.subagentToolNames],
        });

        // Settings + Directory→Area mappings MUST be dispatched BEFORE restoreAgents
        // and the auto-spawn path. Both paths emit `agentCreated` postMessages via
        // AgentStateStore events; the webview's handler routes each agent through
        // OfficeState.findFreeSeat(directoryName), which depends on `areaMappings`.
        // If we restore agents first, Stage-1 (in-Area) is silently skipped for
        // restored / auto-spawned agents and their preferred Area placement is lost.
        const soundEnabled = this.adapter.getSetting<boolean>(GLOBAL_KEY_SOUND_ENABLED, true);
        const lastSeenVersion = this.adapter.getSetting<string>(GLOBAL_KEY_LAST_SEEN_VERSION, '');
        const extensionVersion =
          (this.context.extension.packageJSON as { version?: string }).version ?? '';
        const watchAllSessions = this.adapter.getSetting<boolean>(
          GLOBAL_KEY_WATCH_ALL_SESSIONS,
          false,
        );
        const alwaysShowLabels = this.adapter.getSetting<boolean>(
          GLOBAL_KEY_ALWAYS_SHOW_LABELS,
          false,
        );
        const ghostHeadlessAgents = this.adapter.getSetting<boolean>(
          GLOBAL_KEY_GHOST_HEADLESS_AGENTS,
          false,
        );
        this.runtime.watchAllSessions.current = watchAllSessions;
        // settingsLoaded.hooksEnabled stays a single boolean carrying the
        // CLAUDE provider's preference until the Settings UI grows a
        // per-provider list — its sole webview reader is the hooks tooltip.
        const hooksEnabled = getHooksEnabled(claudeProvider.id);
        const hooksInfoShown = this.adapter.getSetting<boolean>(GLOBAL_KEY_HOOKS_INFO_SHOWN, false);
        const showAreas = this.adapter.getSetting<boolean>(GLOBAL_KEY_SHOW_AREAS, false);
        const bypassPermissions = this.adapter.getSetting<boolean>(
          GLOBAL_KEY_BYPASS_PERMISSIONS,
          false,
        );
        const showHostDirectories = this.adapter.getSetting<boolean>(
          GLOBAL_KEY_SHOW_HOST_DIRECTORIES,
          false,
        );
        const config = readConfig();
        this.webview?.postMessage({
          type: 'settingsLoaded',
          soundEnabled,
          lastSeenVersion,
          extensionVersion,
          watchAllSessions,
          alwaysShowLabels,
          ghostHeadlessAgents,
          hooksEnabled,
          hooksInfoShown,
          externalAssetDirectories: config.externalAssetDirectories,
          showAreas,
          bypassPermissions,
          showHostDirectories,
        });

        // One status + at most one consent ask PER PROVIDER. Install state is distinct from the hooksEnabled
        // preference, which defaults true while consent is pending. Opening the office is the moment the user can be
        // asked, so the ask rides this handshake; consentGate owns every condition (standalone calls the same
        // function). Dismissing sends nothing and re-asks next handshake; either durable answer closes the gate for
        // good. An embedded webview is privileged by construction — our own iframe, reached through no socket.
        for (const provider of hookProviders) {
          // One provider's unreadable settings file degrades to installed=false (the executor's fail-closed read: no
          // choice uninstalls on a guess) rather than aborting the handshake before restored agents are sent, or
          // blocking the other providers' statuses.
          const installed = await provider.areHooksInstalled().catch((err: unknown) => {
            console.error(
              `[Pixel Agents] hooks status check failed for provider ${provider.id}:`,
              err,
            );
            return false;
          });
          this.webview?.postMessage({
            type: 'hooksStatus',
            providerId: provider.id,
            installed,
          });
          const consentRequest = hooksConsentRequest(
            {
              installed,
              hooksEnabled: getHooksEnabled(provider.id),
              consentAnswered: getHooksConsent(provider.id) !== 'unanswered',
              privileged: true,
            },
            provider,
          );
          if (consentRequest) this.webview?.postMessage(consentRequest);
        }

        // Usage bars: install state and the last known account usage.
        for (const message of usageSnapshotMessages()) this.webview?.postMessage(message);

        // Directory→Area mappings (must arrive before any agentCreated/existingAgents
        // so OfficeState.findFreeSeat has the dict when characters are placed).
        this.webview?.postMessage({
          type: 'areaMappingsLoaded',
          mappings: config.vscode.areaMappings ?? {},
        });
        // Before the agents, so their cards appear in order rather than reshuffle.
        this.webview?.postMessage(cardOrderMessage(this.adapter));

        this.restoreOffice();

        // Auto-spawn: launch one agent on first webviewReady if the setting is
        // enabled and no agents are currently running.
        if (
          !this.autoSpawnAttempted &&
          vscode.workspace.getConfiguration().get<boolean>(CONFIG_KEY_AUTO_SPAWN_AGENT, false) &&
          this.store.size === 0
        ) {
          this.autoSpawnAttempted = true;
          console.log('[Pixel Agents] Auto-spawning agent on startup');
          // When the user also opted into autoShowPanel, skip terminal.show()
          // so the panel view stays on Pixel Agents. The terminal still runs;
          // clicking the character focuses it via the focusAgent handler.
          const autoShowPanel = vscode.workspace
            .getConfiguration()
            .get<boolean>(CONFIG_KEY_AUTO_SHOW_PANEL, false);
          const prevAgentIds = new Set(this.store.keys());
          await launchNewTerminal(
            this.store.nextAgentId,
            this.store.nextTerminalIndex,
            this.store,
            this.runtime.activeAgentId,
            this.runtime.knownJsonlFiles,
            this.runtime.fileWatchers,
            this.runtime.pollingTimers,
            this.runtime.waitingTimers,
            this.runtime.permissionTimers,
            this.runtime.jsonlPollTimers,
            this.runtime.projectScanTimer,
            () => this.store.persist(),
            // No directoryPath: the workspace fallback. Auto-spawn is a launch
            // like any other, so it runs under the same persisted permission
            // posture.
            { bypassPermissions, suppressShow: autoShowPanel },
          );
          for (const [id, agent] of this.store) {
            if (!prevAgentIds.has(id)) {
              this.runtime.registerAgent(agent.sessionId, id);
            }
          }
        } else {
          // Mark as attempted even when skipping, so subsequent panel focuses
          // (which retrigger webviewReady) never auto-spawn unexpectedly.
          this.autoSpawnAttempted = true;
        }

        // Contribute the host's native context as read-only Directories — every
        // workspace folder, single-root included (the counterpart of standalone
        // contributing its start directory) — merged with the user-defined ones
        // from the machine-wide config. Sent unconditionally: user-defined
        // Directories exist even in a window with no folder open. What a plain
        // "+ Agent" tap does depends on the Default directory — see BottomToolbar.
        this.sendDirectories();

        // Ensure project scan runs even with no restored agents (to adopt external terminals)
        const wsFolders = vscode.workspace.workspaceFolders;
        const projectDir = getProjectDirPath();
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        console.log(`[Pixel Agents] Debug: Platform: ${process.platform}, arch: ${process.arch}`);
        console.log('[Extension] workspaceRoot:', workspaceRoot);
        console.log('[Extension] projectDir:', projectDir);
        this.runtime.startProjectScan(projectDir);

        // Start external session scanning (detects VS Code extension panel sessions)
        this.runtime.startExternalScanning(projectDir);

        // In multi-root workspaces, also scan project dirs for all other folders
        // so agents running in any workspace folder are discovered
        if (wsFolders && wsFolders.length > 1) {
          for (const folder of wsFolders) {
            const folderProjectDir = getProjectDirPath(folder.uri.fsPath);
            if (folderProjectDir && folderProjectDir !== projectDir) {
              console.log(`[Pixel Agents] Registering additional project dir: ${folderProjectDir}`);
              this.runtime.startProjectScan(folderProjectDir);
            }
          }
        }

        this.runtime.startStaleCheck();

        // Character profiles (the cast agents are drawn from), before any asset or layout
        this.webview?.postMessage(characterProfilesLoadedMessage());
        this.webview?.postMessage(recentCharactersMessage());

        // Load furniture assets BEFORE sending layout
        (async () => {
          try {
            console.log('[Extension] Loading furniture assets...');
            const extensionPath = this.extensionUri.fsPath;
            console.log('[Extension] extensionPath:', extensionPath);

            // Check bundled location first: extensionPath/dist/assets/
            const bundledAssetsDir = path.join(extensionPath, 'dist', 'assets');
            let assetsRoot: string | null = null;
            if (fs.existsSync(bundledAssetsDir)) {
              console.log('[Extension] Found bundled assets at dist/');
              assetsRoot = path.join(extensionPath, 'dist');
            } else if (workspaceRoot) {
              // Fall back to workspace root (development or external assets)
              console.log('[Extension] Trying workspace for assets...');
              assetsRoot = workspaceRoot;
            }

            if (!assetsRoot) {
              console.log('[Extension] ⚠️  No assets directory found');
              if (this.webview) {
                sendLayout(this.webview, this.defaultLayout);
                // Send agent statuses AFTER layoutLoaded so characters exist when messages arrive
                sendCurrentAgentStatuses(this.store, this.webview);
                this.sendAgentNotes();
                this.startLayoutWatcher();
              }
              return;
            }

            console.log('[Extension] Using assetsRoot:', assetsRoot);
            this.assetsRoot = assetsRoot;

            // Load bundled default layout
            this.defaultLayout = loadDefaultLayout(assetsRoot);

            // Character sprites from external directories (the built-in cast is the profiles)
            const charSprites = await this.loadExternalCharacterSprites();
            if (this.webview) sendCharacterSpritesToWebview(this.webview, charSprites);

            // Load pet sprites (bundled + external)
            const petSprites = await this.loadAllPetSprites();
            if (petSprites && this.webview) {
              console.log(
                `[Extension] ${petSprites.pets.length} pet sprites loaded, sending to webview`,
              );
              sendPetSpritesToWebview(this.webview, petSprites);
            }

            // Load floor tiles
            const floorTiles = await loadFloorTiles(assetsRoot);
            if (floorTiles && this.webview) {
              console.log('[Extension] Floor tiles loaded, sending to webview');
              sendFloorTilesToWebview(this.webview, floorTiles);
            }

            // Load wall tiles
            const wallTiles = await loadWallTiles(assetsRoot);
            if (wallTiles && this.webview) {
              console.log('[Extension] Wall tiles loaded, sending to webview');
              sendWallTilesToWebview(this.webview, wallTiles);
            }

            // Load carpet tiles (auto-tile sprite sets, 3 demo variants by default)
            const carpetTiles = await loadCarpetTiles(assetsRoot);
            if (carpetTiles && this.webview) {
              console.log('[Extension] Carpet tiles loaded, sending to webview');
              sendCarpetTilesToWebview(this.webview, carpetTiles);
            }

            const assets = await this.loadAllFurnitureAssets();
            if (assets && this.webview) {
              console.log('[Extension] ✅ Assets loaded, sending to webview');
              sendAssetsToWebview(this.webview, assets);
            }
          } catch (err) {
            console.error('[Extension] ❌ Error loading assets:', err);
          }
          // Always send saved layout (or null for default)
          if (this.webview) {
            console.log('[Extension] Sending saved layout');
            sendLayout(this.webview, this.defaultLayout);
            // Send agent statuses AFTER layoutLoaded so characters exist when messages arrive
            sendCurrentAgentStatuses(this.store, this.webview);
            this.sendAgentNotes();
            this.memoryShelf?.refresh(true);
            this.whiteboard?.refresh(true);
            this.copilotWindow?.refresh(true);
            this.outbox?.refresh(true);
            this.remoteOffice?.refresh(true);
            this.scheduleCalendar?.refresh(true);
            this.conclusions?.refresh(true);
            this.copilotWatch?.refresh();
            this.startLayoutWatcher();
          }
        })();
        sendExistingAgents(this.store, this.adapter, this.webview);
      } else if (message.type === 'requestDiagnostics') {
        // Send connection diagnostics for all agents to the Debug View
        this.webview?.postMessage({
          type: 'agentDiagnostics',
          agents: buildAgentDiagnostics(this.store),
        });
      } else if (message.type === 'openSessionsFolder') {
        const projectDir = getProjectDirPath();
        if (projectDir && fs.existsSync(projectDir)) {
          vscode.env.openExternal(vscode.Uri.file(projectDir));
        }
      } else if (message.type === 'exportLayout') {
        const layout = readLayoutFromFile();
        if (!layout) {
          vscode.window.showWarningMessage('Pixel Agents: No saved layout to export.');
          return;
        }
        const uri = await vscode.window.showSaveDialog({
          filters: { 'JSON Files': ['json'] },
          defaultUri: vscode.Uri.file(path.join(os.homedir(), 'pixel-agents-layout.json')),
        });
        if (uri) {
          fs.writeFileSync(uri.fsPath, JSON.stringify(layout, null, 2), 'utf-8');
          vscode.window.showInformationMessage('Pixel Agents: Layout exported successfully.');
        }
      } else if (message.type === 'addExternalAssetDirectory') {
        const uris = await vscode.window.showOpenDialog({
          canSelectFolders: true,
          canSelectFiles: false,
          canSelectMany: false,
          openLabel: 'Select Asset Directory',
        });
        if (!uris || uris.length === 0) return;
        const newPath = uris[0].fsPath;
        const cfg = readConfig();
        if (!cfg.externalAssetDirectories.includes(newPath)) {
          cfg.externalAssetDirectories.push(newPath);
          writeConfig(cfg);
        }
        await this.reloadAndSendCharacters();
        await this.reloadAndSendPets();
        await this.reloadAndSendFurniture();
        this.webview?.postMessage({
          type: 'externalAssetDirectoriesUpdated',
          dirs: cfg.externalAssetDirectories,
        });
      } else if (message.type === 'removeExternalAssetDirectory') {
        const cfg = readConfig();
        cfg.externalAssetDirectories = cfg.externalAssetDirectories.filter(
          (d) => d !== (message.path as string),
        );
        writeConfig(cfg);
        await this.reloadAndSendCharacters();
        await this.reloadAndSendPets();
        await this.reloadAndSendFurniture();
        this.webview?.postMessage({
          type: 'externalAssetDirectoriesUpdated',
          dirs: cfg.externalAssetDirectories,
        });
      } else if (message.type === 'importLayout') {
        const uris = await vscode.window.showOpenDialog({
          filters: { 'JSON Files': ['json'] },
          canSelectMany: false,
        });
        if (!uris || uris.length === 0) return;
        try {
          const raw = fs.readFileSync(uris[0].fsPath, 'utf-8');
          const imported = JSON.parse(raw) as Record<string, unknown>;
          if (imported.version !== 1 || !Array.isArray(imported.tiles)) {
            vscode.window.showErrorMessage('Pixel Agents: Invalid layout file.');
            return;
          }
          writeLayoutToFile(imported);
          this.webview?.postMessage({ type: 'layoutLoaded', layout: imported });
          vscode.window.showInformationMessage('Pixel Agents: Layout imported successfully.');
        } catch {
          vscode.window.showErrorMessage('Pixel Agents: Failed to read or parse layout file.');
        }
      }
    });

    this.listeners.push(
      vscode.window.onDidChangeActiveTerminal((terminal) => {
        if (!terminal) return;
        this.runtime.activeAgentId.current = null;
        for (const [id, agent] of this.store) {
          if (agent.terminalRef && agent.terminalRef === terminal) {
            this.runtime.activeAgentId.current = id;
            webviewView.webview.postMessage({ type: 'agentSelected', id });
            break;
          }
        }
      }),
    );

    this.listeners.push(
      vscode.window.onDidCloseTerminal((closed) => {
        for (const [id, agent] of this.store) {
          if (agent.terminalRef && agent.terminalRef === closed) {
            if (this.runtime.activeAgentId.current === id) {
              this.runtime.activeAgentId.current = null;
            }
            // If this is a team lead, remove its teammates
            if (agent.isTeamLead) {
              this.runtime.removeTeammates(id);
            }
            // Dismiss JSONL so external scanner doesn't re-adopt it
            this.runtime.dismissalTracker.dismiss(agent.jsonlFile);
            this.runtime.unregisterAgent(agent.sessionId);
            this.runtime.removeAgent(id);
          }
        }
      }),
    );
  }

  /** Export current saved layout as a versioned default-layout-{N}.json (dev utility) */
  exportDefaultLayout(): void {
    const layout = readLayoutFromFile();
    if (!layout) {
      vscode.window.showWarningMessage('Pixel Agents: No saved layout found.');
      return;
    }
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!workspaceRoot) {
      vscode.window.showErrorMessage('Pixel Agents: No workspace folder found.');
      return;
    }
    const assetsDir = path.join(workspaceRoot, 'webview-ui', 'public', 'assets');

    // Find the next revision number
    let maxRevision = 0;
    if (fs.existsSync(assetsDir)) {
      for (const file of fs.readdirSync(assetsDir)) {
        const match = /^default-layout-(\d+)\.json$/.exec(file);
        if (match) {
          maxRevision = Math.max(maxRevision, parseInt(match[1], 10));
        }
      }
    }
    const nextRevision = maxRevision + 1;
    layout[LAYOUT_REVISION_KEY] = nextRevision;

    const targetPath = path.join(assetsDir, `default-layout-${nextRevision}.json`);
    const json = JSON.stringify(layout, null, 2);
    fs.writeFileSync(targetPath, json, 'utf-8');
    vscode.window.showInformationMessage(
      `Pixel Agents: Default layout exported as revision ${nextRevision} to ${targetPath}`,
    );
  }

  private async loadAllFurnitureAssets(): Promise<LoadedAssets | null> {
    if (!this.assetsRoot) return null;
    return loadAllFurniture(this.assetsRoot, readConfig().externalAssetDirectories);
  }

  private loadExternalCharacterSprites(): Promise<LoadedCharacterSprites> {
    return loadExternalCharacters(readConfig().externalAssetDirectories);
  }

  /** Save a file the webview generated (character sheet, roster zip, profile JSON) via the save dialog. */
  private async exportFile(filename: unknown, dataBase64: unknown): Promise<void> {
    if (typeof filename !== 'string' || typeof dataBase64 !== 'string') return;
    const safeName = path.basename(filename) || 'export';
    const ext = path.extname(safeName).slice(1);
    const uri = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(os.homedir(), safeName)),
      filters: ext ? { [ext.toUpperCase()]: [ext] } : undefined,
    });
    if (!uri) return;
    try {
      fs.writeFileSync(uri.fsPath, Buffer.from(dataBase64, 'base64'));
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(`Pixel Agents: Failed to save ${uri.fsPath}: ${reason}`);
      return;
    }
    vscode.window.showInformationMessage(`Pixel Agents: Saved ${path.basename(uri.fsPath)}.`);
  }

  private async loadAllPetSprites(): Promise<LoadedPetSprites | null> {
    if (!this.assetsRoot) return null;
    return loadAllPets(this.assetsRoot, readConfig().externalAssetDirectories);
  }

  private async reloadAndSendFurniture(): Promise<void> {
    if (!this.assetsRoot || !this.webview) return;
    try {
      const assets = await this.loadAllFurnitureAssets();
      if (assets) {
        sendAssetsToWebview(this.webview, assets);
      }
    } catch (err) {
      console.error('[Extension] Error reloading furniture assets:', err);
    }
  }

  private async reloadAndSendCharacters(): Promise<void> {
    if (!this.assetsRoot || !this.webview) return;
    try {
      sendCharacterSpritesToWebview(this.webview, await this.loadExternalCharacterSprites());
    } catch (err) {
      console.error('[Extension] Error reloading character sprites:', err);
    }
  }

  private async reloadAndSendPets(): Promise<void> {
    if (!this.assetsRoot || !this.webview) return;
    try {
      const pets = await this.loadAllPetSprites();
      if (pets) {
        sendPetSpritesToWebview(this.webview, pets);
      }
    } catch (err) {
      console.error('[Extension] Error reloading pet sprites:', err);
    }
  }

  private startLayoutWatcher(): void {
    if (this.layoutWatcher) return;
    this.layoutWatcher = watchLayoutFile((layout) => {
      console.log('[Pixel Agents] External layout change — pushing to webview');
      this.webview?.postMessage({ type: 'layoutLoaded', layout });
    });
  }

  /** The panel's message listener (a newer copy of the extension may take the panel over). */
  private viewListener: vscode.Disposable | undefined;
  private readonly listeners: vscode.Disposable[] = [];

  private idleCheck: ReturnType<typeof setInterval> | null = null;
  private staleCheck: ReturnType<typeof setTimeout> | null = null;

  /** The guest book: the other machines' chats the office remembers (see them, send one
   *  out) and the ones running there that could sign in. */
  async showRemoteSessions(): Promise<void> {
    const office = this.remoteOffice;
    const address = office?.address;
    if (!office || !address) {
      void vscode.window.showInformationMessage(
        '遠端辦公室沒有開（設定在 ~/.pixel-agents/remote-office.json）。',
      );
      return;
    }
    const list = office.registrations();
    const waiting = office.candidates();
    if (list.length === 0 && waiting.length === 0) {
      void vscode.window.showInformationMessage(
        `遠端辦公室在 ${address}，還沒有別台的聊天室登記，別台也沒有等著登記的（別台要先裝好 remote-hook.py，且聊天室有名字）。`,
      );
      return;
    }
    const now = Date.now();
    const days = Math.round(AGENT_STALE_AFTER_MS / 86_400_000);
    type Item = vscode.QuickPickItem & {
      out?: (typeof list)[number];
      join?: (typeof waiting)[number];
    };
    const items: Item[] = [];
    if (list.length > 0) items.push({ label: '已登記', kind: vscode.QuickPickItemKind.Separator });
    for (const r of list)
      items.push({
        // The name the user gave it in the office (on its name tag) first
        label:
          this.agentNotes.get(r.sessionId).name ??
          r.title ??
          `（沒有標題）${r.sessionId.slice(0, 8)}`,
        description:
          this.agentNotes.get(r.sessionId).name && r.title ? `${r.host} · 原名 ${r.title}` : r.host,
        detail: [
          r.inOffice ? '在辦公室' : '不在辦公室',
          `上次動靜 ${timeAgo(now - r.seenAt)}前`,
          `${days} 天沒動會自己離開，還剩 ${timeAgo(Math.max(0, r.seenAt + AGENT_STALE_AFTER_MS - now))}`,
          '選它可以移出',
        ].join(' · '),
        out: r,
      });
    if (waiting.length > 0)
      items.push({ label: '別台開著、還沒登記', kind: vscode.QuickPickItemKind.Separator });
    for (const c of waiting)
      items.push({
        label: `$(add) ${c.name || c.sessionId.slice(0, 8)}`,
        description: c.host,
        detail: '選它可以登記：它會出現在辦公室，動靜轉送到這台',
        join: c,
      });
    const pick = await vscode.window.showQuickPick(items, {
      title: `訪客登記簿（${address}）`,
      placeHolder: '選已登記的可以移出，選還沒登記的可以登記',
    });
    if (pick?.join) {
      const c = pick.join;
      const ok = await vscode.window.showInformationMessage(
        `登記「${c.name || c.sessionId.slice(0, 8)}」（${c.host}）？它會出現在辦公室，之後的動靜都會轉送到這台。`,
        { modal: true },
        '登記',
      );
      if (ok === '登記') office.register(c.sessionId, c.host, c.name);
      return;
    }
    if (!pick?.out) return;
    const r = pick.out;
    const out = await vscode.window.showWarningMessage(
      `把「${pick.label}」（${r.host}）移出辦公室並刪掉登記？它之後有動靜會自己再登記回來。`,
      { modal: true },
      '移出',
    );
    if (out === '移出') office.forget(r.sessionId);
  }

  /** Chats on this machine untouched for AGENT_STALE_AFTER_MS (their transcript
   *  unwritten) leave the office, as if closed with the card's ×, and their
   *  Claude Code chat tab is closed (the conversation stays: it can be resumed).
   *  Ones in the middle of a turn stay. Agents on other machines leave after as
   *  long without an event (their tabs are out of reach). */
  private leaveStaleChats(): void {
    const now = Date.now();
    for (const agent of [...this.store.values()]) {
      if (agent.remoteHost || agent.turnActive || !agent.jsonlFile) continue;
      let mtime: number;
      try {
        mtime = fs.statSync(agent.jsonlFile).mtimeMs;
      } catch {
        continue;
      }
      if (now - mtime < AGENT_STALE_AFTER_MS) continue;
      const name = agent.title ?? `Agent ${agent.id}`;
      console.log(`[Pixel Agents] "${name}" unused for days: leaving the office`);
      if (agent.terminalRef) {
        agent.terminalRef.dispose();
        continue;
      }
      // By the conversation's own title, which the tab shows: agent.title may be a
      // name given in the office, and another chat's tab may go by that
      const tabTitle = claudeProvider.conversationTitle?.(agent.jsonlFile);
      if (tabTitle) closeClaudeChatTab(tabTitle);
      this.runtime.dismissalTracker.dismiss(agent.jsonlFile);
      if (agent.sessionId) this.leftChats.record(agent.sessionId);
      this.runtime.removeAgent(agent.id);
    }
    this.remoteOffice?.leaveStale(AGENT_STALE_AFTER_MS);
  }

  dispose() {
    if (this.idleCheck) clearInterval(this.idleCheck);
    if (this.staleCheck) clearTimeout(this.staleCheck); // clears an interval as well
    // Let go of the panel: a newer copy of the extension may be taking it over
    this.viewListener?.dispose();
    this.viewListener = undefined;
    for (const l of this.listeners) l.dispose();
    this.webviewView = undefined;
    this.pixelAgentsServer?.stop();
    this.remoteOffice?.dispose();
    this.memoryShelf?.dispose();
    this.scheduleCalendar?.dispose();
    this.whiteboard?.dispose();
    this.copilotWindow?.dispose();
    this.outbox?.dispose();
    this.copilotWatch?.dispose();
    this.mailroom?.dispose();
    this.conclusions?.dispose();
    this.store.off('broadcast', this.onSendMessage);
    this.store.off('broadcast', this.onInboxStatus);
    this.notebook?.dispose();
    this.pixelAgentsServer = null;
    // stop, not dispose: dispose removes every agent and saves the empty list,
    // and the next copy (a hot swap) would restore nobody
    this.runtime.stop();
    this.layoutWatcher?.dispose();
    this.layoutWatcher = null;
    this.characterProfilesWatcher.dispose();
    this.store.dispose();
  }
}

function getWebviewContent(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const distPath = vscode.Uri.joinPath(extensionUri, 'dist', 'webview');
  const indexPath = vscode.Uri.joinPath(distPath, 'index.html').fsPath;

  let html = fs.readFileSync(indexPath, 'utf-8');

  html = html.replace(/(href|src)="\.\/([^"]+)"/g, (_match, attr, filePath) => {
    const fileUri = vscode.Uri.joinPath(distPath, filePath);
    const webviewUri = webview.asWebviewUri(fileUri);
    return `${attr}="${webviewUri}"`;
  });

  // Always new: VS Code ignores html identical to what the view shows, and a
  // hot-swapped copy must make the panel reload to hear from it (webviewReady)
  return html.replace('</body>', `<!-- ${Date.now()} --></body>`);
}

/** A transcript not written for `ms` (or gone). */
function untouchedFor(transcript: string, ms: number): boolean {
  try {
    return Date.now() - fs.statSync(transcript).mtimeMs >= ms;
  } catch {
    return true;
  }
}

/** A span as people say it: "3 小時", "2 天". */
function timeAgo(ms: number): string {
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 1) return '不到 1 小時';
  if (hours < 48) return `${hours} 小時`;
  return `${Math.floor(hours / 24)} 天`;
}
