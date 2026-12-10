/**
 * Shared constants used across server, extension, and webview.
 * Only constants needed by core interfaces live here.
 * Server-specific timing constants stay in server/src/constants.ts.
 * Webview-specific rendering constants stay in webview-ui/src/constants.ts.
 * Provider-specific constants stay in their provider directory.
 */

// ── Hook API ─────────────────────────────────────────────────

export const HOOK_API_PREFIX = '/api/hooks';
/** Path prefix for a provider's account usage reports (`/api/usage/:providerId`),
 *  sent by the status line bridge. Bearer-authenticated like the hook route. */
export const USAGE_API_PREFIX = '/api/usage';
export const SERVER_JSON_DIR = '.pixel-agents';
export const SERVER_JSON_NAME = 'server.json';
export const HOOK_SCRIPTS_DIR = '.pixel-agents/hooks';

// ── Display ──────────────────────────────────────────────────

export const BASH_COMMAND_DISPLAY_MAX_LENGTH = 30;
export const TASK_DESCRIPTION_DISPLAY_MAX_LENGTH = 40;
/** How much of a SendMessage's first line its status carries (the office shows what was said). */
export const SEND_MESSAGE_PREVIEW_CHARS = 60;

// ── Terminal (standalone embedded terminal) ──────────────────
// The raw PTY byte stream deliberately lives OUTSIDE the AsyncAPI contract --
// it is a data plane (unstructured, high-frequency), not a control plane.
// Only the terminal's control-plane facts (availability, session open/close)
// are AsyncAPI ServerMessages. See docs/design/standalone-terminal.md.

/** Path prefix for the per-agent terminal WebSocket: `/terminal/:agentId`. The
 *  handshake carries the server token as `?token=`, exactly like `/ws` (see
 *  server/src/wsAuth.ts); the frame shapes are in terminalFrames.ts. */
export const TERMINAL_WS_PREFIX = '/terminal';

// ── Transport ────────────────────────────────────────────────
// Connection-state names for the MessageTransport state machine.

export const TRANSPORT_STATE_CONNECTING = 'connecting';
export const TRANSPORT_STATE_CONNECTED = 'connected';
export const TRANSPORT_STATE_RECONNECTING = 'reconnecting';
export const TRANSPORT_STATE_DISCONNECTED = 'disconnected';

/** The word a tool status puts before a memory file's name ("Reading memory x.md"):
 *  the office walks that agent to a bookshelf. */
export const MEMORY_STATUS_WORD = 'memory';

/** Ends a tool status whose input names a production host ("Running: ssh … ⚠正式機"):
 *  the office puts a hard hat on that agent. */
export const PROD_STATUS_MARK = '⚠正式機';

/** The word a tool status puts before a whiteboard note's name ("Writing whiteboard x.md"):
 *  the office walks that agent to the whiteboard. */
export const WHITEBOARD_STATUS_WORD = 'whiteboard';
/** The whiteboard's folder under ~/.pixel-agents: one .md file per note for the
 *  user to read and hand to their other agent. */
export const WHITEBOARD_DIR = 'whiteboard';
/** Tool statuses on an outbox file say so ("Writing outbox x.md"): the agent walks to the letter tray. */
export const OUTBOX_STATUS_WORD = 'outbox';
/** Where an agent leaves a call to talk to other chats: ~/.pixel-agents/outbox/<topic>.md. */
export const OUTBOX_DIR = 'outbox';
