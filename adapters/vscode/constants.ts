// ── User-Level Layout Persistence (re-exports from server/) ──
// The user-level persistence contract, surfaced as one adapter-facing barrel so
// VS Code code never reaches into server/src/constants.js directly. Only
// LAYOUT_REVISION_KEY has an adapter consumer today (PixelAgentsViewProvider);
// the rest travel with it because they describe the same ~/.pixel-agents
// file layout, and splitting the set would leave the next caller guessing which
// half to import from where.
/** @public */
export {
  CONFIG_FILE_NAME,
  JSON_FILE_POLL_INTERVAL_MS,
  LAYOUT_FILE_NAME,
  LAYOUT_REVISION_KEY,
  PIXEL_AGENTS_DIR,
} from '../../server/src/constants.js';

// ── Settings Persistence (VS Code globalState keys) ─────────
export const GLOBAL_KEY_SOUND_ENABLED = 'pixel-agents.soundEnabled';
export const GLOBAL_KEY_LAST_SEEN_VERSION = 'pixel-agents.lastSeenVersion';
export const GLOBAL_KEY_ALWAYS_SHOW_LABELS = 'pixel-agents.alwaysShowLabels';
export const GLOBAL_KEY_GHOST_HEADLESS_AGENTS = 'pixel-agents.ghostHeadlessAgents';
export const GLOBAL_KEY_WATCH_ALL_SESSIONS = 'pixel-agents.watchAllSessions';
export const GLOBAL_KEY_HOOKS_INFO_SHOWN = 'pixel-agents.hooksInfoShown';
export const GLOBAL_KEY_SHOW_AREAS = 'pixel-agents.showAreas';
export const GLOBAL_KEY_BYPASS_PERMISSIONS = 'pixel-agents.bypassPermissions';
export const GLOBAL_KEY_SHOW_HOST_DIRECTORIES = 'pixel-agents.showHostDirectories';

/**
 * Folder→Area mappings live inside the shared ~/.pixel-agents/config.json
 * (vscode.areaMappings), not in VS Code globalState. Kept here as a key
 * constant for callers that need to reference it symbolically.
 *
 * @public
 */
export const SETTING_KEY_AREA_MAPPINGS = 'pixel-agents.areaMappings';

// ── VS Code Settings (contributes.configuration keys) ───────
export const CONFIG_KEY_AUTO_SHOW_PANEL = 'pixel-agents.autoShowPanel';
export const CONFIG_KEY_AUTO_SPAWN_AGENT = 'pixel-agents.autoSpawnAgent';

// ── VS Code Identifiers ─────────────────────────────────────
export const VIEW_ID = 'pixel-agents.panelView';
export const COMMAND_SHOW_PANEL = 'pixel-agents.showPanel';
export const COMMAND_EXPORT_DEFAULT_LAYOUT = 'pixel-agents.exportDefaultLayout';
export const COMMAND_REMOTE_SESSIONS = 'pixel-agents.remoteSessions';
/** A new build seen on disk is loaded this long after its last change (the install is done). */
export const SELF_UPDATE_SETTLE_MS = 3000;

// ── Claude Code chat tabs ───────────────────────────────────
/** Claude Code's command that opens (or brings forward) a session's chat tab. */
export const CLAUDE_OPEN_CHAT_TAB_COMMAND = 'claude-vscode.editor.open';
/** The webview type of a Claude Code chat opened as an editor tab (VS Code prefixes it). */
export const CLAUDE_CHAT_PANEL_VIEW_TYPE = 'claudeVSCodePanel';
/** Its option to open where the user keeps Claude (side bar or editor tab). */
export const CLAUDE_OPEN_AT_PREFERRED_LOCATION = 'honor-preferred-location';
/** The `entrypoint` Claude Code writes on transcript records sent from its chat tab. */
export const CLAUDE_CHAT_TAB_ENTRYPOINT = 'claude-vscode';
/** How much of a transcript's end is read to find who wrote its newest record. */
export const CHAT_TAB_ENTRYPOINT_SCAN_BYTES = 256 * 1024;

// ── Conclusions (agents' discussions, ended) ──
export const CONCLUSIONS_DIR = 'conclusions';
export const CONCLUSIONS_POLL_MS = 2_000;
/** The user's answer to a conclusion: <topic>.reply.md beside it. */
export const CONCLUSIONS_REPLY_SUFFIX = '.reply.md';
export const CONCLUSIONS_SEEN_FILE = '.seen.json';
/** Conclusions the user put away, inside the conclusions folder. */
export const CONCLUSIONS_ARCHIVE_DIR = 'archive';
/** Claude Code's session registry under ~/.claude: <pid>.json with each session's name. */
export const CLAUDE_SESSIONS_DIR = 'sessions';
/** Claude Code's own extension (its CLI ships inside it). */
export const CLAUDE_CODE_EXTENSION_ID = 'anthropic.claude-code';
/** Messages to chat tabs go out through a short headless session run here, under ~/.pixel-agents/. */
export const RELAY_DIR = 'relay';
/** It only passes a message on: the smallest model does. */
export const RELAY_MODEL = 'haiku';
export const RELAY_TIMEOUT_MS = 90_000;
/** A chat tab VS Code restored but never started is opened before a relay: how long its session may take to start. */
export const CHAT_TAB_START_WAIT_MS = 30_000;
export const CHAT_TAB_START_POLL_MS = 1_000;
/** A chat no one has used for this long leaves the office (and its chat tab is closed). */
export const AGENT_STALE_AFTER_MS = 5 * 24 * 60 * 60 * 1000;
/** How often the office looks for such chats (the first look a minute after it loads). */
export const AGENT_STALE_CHECK_MS = 60 * 60 * 1000;
export const AGENT_STALE_FIRST_CHECK_MS = 60 * 1000;
/** A relay that didn't run through is tried this many times in all. */
export const RELAY_ATTEMPTS = 2;
/** Why relays failed (who and why, never the message), in ~/.pixel-agents. */
export const RELAY_LOG_FILE = 'relay.log';
export const RELAY_LOG_MAX_BYTES = 256 * 1024;
/** A SendMessage tool status: "-> <recipient>" or "-> <recipient>: <first line>" (claude.ts). */
export const SEND_MESSAGE_STATUS = /^-> (.+?)(?:: (.*))?$/;

// ── Remote office (agents from the user's other machines) ──
export const REMOTE_OFFICE_CONFIG_FILE = 'remote-office.json';
export const REMOTE_OFFICE_HOOK_PATH = '/hook';
/** Its port may still be held by the copy a new build replaces: tries this often, this far apart. */
export const REMOTE_OFFICE_LISTEN_RETRIES = 10;
export const REMOTE_OFFICE_LISTEN_RETRY_MS = 1000;
export const REMOTE_OFFICE_BODY_LIMIT_BYTES = 256 * 1024;
/** Remote agents are filed under this pseudo-path + the machine's name. */
export const REMOTE_OFFICE_CWD_PREFIX = '/remote/';
/** Wait before bringing back remembered remote sessions, so the office is up. */
export const REMOTE_OFFICE_RESTORE_DELAY_MS = 3_000;
/** A remote session's hook script fetches the messages waiting for it here. */
export const REMOTE_OFFICE_MAIL_PATH = '/mail';
/** Messages for remote sessions not fetched yet (they survive a reload). */
export const REMOTE_OFFICE_MAIL_FILE = 'remote-mail.json';
/** At most this many messages wait per remote session (the oldest go). */
export const REMOTE_OFFICE_MAX_MAIL = 20;
/** A remote agent's Write to its own outbox or send folder: forwarded to the same folder here. */
export const REMOTE_OUTBOX_FILE = /\/\.pixel-agents\/(outbox|send)\/([^/]+\.md)$/;
/** Letters a remote agent wrote some other way (a shell command), carried on its next hook event. */
export const REMOTE_LETTER_FOLDERS: readonly string[] = ['outbox', 'send'];
/** At most this many such letters per event (the rest come with the next one). */
export const REMOTE_MAX_LETTERS = 10;
/** A remote session's last-seen time is saved at most this often (not on every event). */
export const REMOTE_SEEN_AT_STEP_MS = 60 * 60 * 1000;
/** How often the guest book's signature count is checked. */
export const REMOTE_GUESTS_POLL_MS = 3000;
/** A session id another machine names (it goes back into that machine's allow list). */
export const REMOTE_SESSION_ID = /^[0-9a-f-]{8,64}$/i;
/** A remote chat's name is cut to this many characters. */
export const REMOTE_TITLE_MAX = 80;
/** Chats waiting to join, per machine, at most. */
export const REMOTE_WAITING_MAX = 20;
/** A machine's list of chats waiting to join counts while its watcher called this lately (it calls every 5 s). */
export const REMOTE_WAITING_FRESH_MS = 60_000;
/** A remote agent's conclusion: onto this office's meeting table. */
export const REMOTE_CONCLUSION_FILE = /\/\.pixel-agents\/conclusions\/([^/]+\.md)$/;
/** Who is in the office, for the remote machines' scripts (agents.md there). */
export const REMOTE_OFFICE_AGENTS_PATH = '/agents';
/** The remote hook script itself, so a machine can fetch the current one. */
export const REMOTE_OFFICE_SCRIPT_PATH = '/remote-hook.py';
/** Messages between chats SendMessage can't carry (another machine), under ~/.pixel-agents/. */
export const SEND_DIR = 'send';
/** Letters from send/ that reached nobody, kept for the user. */
export const SEND_FAILED_DIR = 'send-failed';
export const MAILROOM_POLL_MS = 2_000;
/** Who is in the office, under ~/.pixel-agents/ (for agents writing to send/). */
export const AGENTS_LIST_FILE = 'agents.md';
/** Who wrote each conclusion that came from another machine, in the conclusions folder. */
export const CONCLUSIONS_AUTHORS_FILE = '.authors.json';

// ── Memory bookshelf ──
/** How often the memory files are counted (one book each on the bookshelves). */
export const MEMORY_SHELF_POLL_MS = 10_000;
export const MEMORY_DIR_NAME = 'memory';
/** The memory's index file, opened when a bookshelf is clicked. */
export const MEMORY_INDEX_FILE = 'MEMORY.md';

// ── Whiteboard (notes for the user's other agent) ──
/** How often the whiteboard folder is checked for new notes. */
export const WHITEBOARD_POLL_MS = 3_000;
/** Sent notes are moved here, inside the whiteboard folder. */
export const WHITEBOARD_SENT_DIR = 'sent';
/** Who wrote each note on the board (note → session id), kept from the moment it is written. */
export const WHITEBOARD_AUTHORS_FILE = '.authors.json';
/** URI scheme of the notebooks' read-only pages (an agent's last reply). */
export const NOTEBOOK_SCHEME = 'pixel-agents-notebook';
/** Opens the chat (Copilot) with a prompt, in agent mode. */
export const CHAT_OPEN_COMMAND = 'workbench.action.chat.open';
/** Starts a new, empty chat (Copilot). */
export const CHAT_NEW_COMMAND = 'workbench.action.chat.newChat';
/**
 * A Copilot chat whose transcript is past this gets a whiteboard note in a new
 * chat instead: notes piled onto one chat (about 40 turns, 700 KB) until
 * drawing it ran the window out of memory, on every reopen.
 */
export const COPILOT_CHAT_MAX_BYTES = 300 * 1024;
export const CHAT_AGENT_MODE = 'agent';

/** How often the window checks Copilot's chat transcripts for a finished reply. */
export const COPILOT_POLL_MS = 3000;
/** Copilot started a tool this long ago and never finished it: it likely waits for the user's OK. */
export const COPILOT_STUCK_TOOL_SEC = 60;
/** Copilot's turn went quiet this long ago: done (its last reply isn't written yet) or waiting. */
export const COPILOT_IDLE_SEC = 90;
/** A stop older than this no longer shows in the status bar. */
export const COPILOT_STOPPED_SHOWN_SEC = 2 * 60 * 60;
/** How much of Copilot's newest transcript is read for its state. */
export const COPILOT_TAIL_BYTES = 64 * 1024;
/** Copilot Chat's folder in a workspace's storage (its case varies by version). */
export const COPILOT_CHAT_DIR = 'github.copilot-chat';
export const COPILOT_TRANSCRIPTS_DIR = 'transcripts';
/** Copilot's reply drop box under ~/.pixel-agents/whiteboard/ (temporary: emptied once read). */
export const COPILOT_REPLIES_DIR = 'replies';
/** A terminal's bracketed paste: the text between arrives as one paste, newlines and all. */
export const BRACKETED_PASTE_START = '\x1b[200~';
export const BRACKETED_PASTE_END = '\x1b[201~';
/** How much of each agent's transcript end is searched for who wrote a file (a note, a message). */
export const FILE_AUTHOR_TAIL_BYTES = 4 * 1024 * 1024;
/** Agents waiting for Copilot's reply to their whiteboard note, under ~/.pixel-agents/ (survives a reload). */
export const COPILOT_WAITERS_FILE = 'copilot-waiters.json';
/** At most this many waiters are remembered (the oldest go first). */
export const COPILOT_MAX_WAITERS = 20;
/** Claude Code's command that @-mentions a file into the chat in view. */
export const CLAUDE_ADD_TO_CHAT_COMMAND = 'claude-vscode.addToChat';
/** Messages for chat tabs, as files @-mentioned into their input box, under ~/.pixel-agents/. */
export const INBOX_DIR = 'inbox';
/** A message file nobody read and deleted is removed after this long. */
export const INBOX_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Time for a chat tab brought forward to be in view before a file is mentioned into it. */
export const INBOX_REVEAL_SETTLE_MS = 600;
/** How often the outbox is checked for calls. */
export const OUTBOX_POLL_MS = 2000;

/** How often Claude's session registry is checked for idle sessions the office still shows working. */
export const IDLE_RECONCILE_MS = 10_000;

/** Copilot states already told / looked at (survives a hot swap), and how many are kept. */
export const COPILOT_SEEN_FILE = 'copilot-seen.json';
export const COPILOT_SEEN_KEEP = 50;

/** What the user said about each session in the office (name, description), by session id. */
export const AGENT_NOTES_FILE = 'agent-notes.json';

/** The Copilot bot's hover text: its last words (the end of them) and what it did since, this long at most. */
export const COPILOT_SAID_MAX_CHARS = 500;
export const COPILOT_DOING_MAX_CHARS = 160;

/** Copilot's user-level hook file we keep (in ~/.copilot/hooks/), our script, and the events it writes. */
export const COPILOT_HOOKS_FILE = 'pixel-agents.json';
export const COPILOT_HOOK_SCRIPT_FILE = 'copilot-hook.py';
export const COPILOT_EVENTS_FILE = 'copilot-events.jsonl';
/** Hook events newer than this beside the transcript's are read with it. */
export const COPILOT_EVENTS_TAIL_BYTES = 64 * 1024;

/** A Copilot reply in the drop box is handed to the agent waiting for it once unchanged this long. */
export const COPILOT_REPLY_SETTLE_MS = 10_000;
/** …and Copilot has stopped working, but no longer than this (it may have moved on to something else). */
export const COPILOT_REPLY_MAX_WAIT_MS = 2 * 60_000;
/** A hand-over still unfinished after this was cut off (window closed): the reply goes back in the drop box. */
export const COPILOT_TAKING_STALE_MS = 10 * 60_000;

/** Copilot stopping this long after a note went is taken as other work: no pigeon for it. */
export const COPILOT_STOP_NOTE_WINDOW_MS = 3 * 60 * 60 * 1000;

/** Finished records kept (archived conclusions, sent whiteboard notes): only the newest this many. */
export const DONE_RECORDS_KEPT = 3;
/** A conclusion the user has read, with no answer of theirs pending, leaves the meeting table this long after it was written. */
export const CONCLUSIONS_READ_KEPT_MS = 24 * 60 * 60 * 1000;

/** A Copilot terminal command that logs in somewhere (ssh, sudo...) still running after this long most likely waits for a password. */
export const COPILOT_SECRET_WAIT_SEC = 4;
/** A password prompt Copilot stopped at shows its "!" this long at most (the user may have typed it without telling Copilot). */
export const COPILOT_SECRET_SHOWN_SEC = 10 * 60;

/** Chats sent out of the office whose process still runs (leftChats.ts), and how long they are remembered. */
export const LEFT_CHATS_FILE = 'left-chats.json';
export const LEFT_CHATS_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

/** The wall calendar (scheduleCalendar.ts): the user's own setup, never in the repo. */
export const SCHEDULE_CONFIG_FILE = 'schedule.json';
/** The schedule tool's data folder when the setup names none (under ~/.pixel-agents). */
export const SCHEDULE_DEFAULT_DIR = 'schedule';
export const SCHEDULE_STATUS_FILE = 'status.json';
export const SCHEDULE_PENDING_FILE = 'pending.json';
export const SCHEDULE_REPORTS_DIR = 'reports';
export const SCHEDULE_HTML_FILE = 'schedule.html';
export const SCHEDULE_POLL_MS = 5000;
/** "Running" this long after it started is a run that died without saying so. */
export const SCHEDULE_RUN_STALE_MS = 6 * 60 * 60 * 1000;
export const SCHEDULE_TERMINAL_NAME = '排程更新';
/** ~/.pixel-agents/routines/<id>.json: jobs that should run at a set time (the calendar turns red when one was missed or failed). */
export const ROUTINES_DIR = 'routines';
/** How long after its time a routine may still be running late before the calendar calls it missed. */
export const ROUTINE_GRACE_MS = 2 * 60 * 60 * 1000;
