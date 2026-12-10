import {
  MEMORY_STATUS_WORD,
  OUTBOX_STATUS_WORD,
  WHITEBOARD_STATUS_WORD,
} from '../../../core/src/constants.js';

/** Map status prefixes back to tool names for animation selection */
const STATUS_TO_TOOL: Record<string, string> = {
  Reading: 'Read',
  Searching: 'Grep',
  Globbing: 'Glob',
  Fetching: 'WebFetch',
  'Searching web': 'WebSearch',
  Writing: 'Write',
  Editing: 'Edit',
  Running: 'Bash',
  Task: 'Task',
};

export function extractToolName(status: string): string | null {
  for (const [prefix, tool] of Object.entries(STATUS_TO_TOOL)) {
    if (status.startsWith(prefix)) return tool;
  }
  const first = status.split(/[\s:]/)[0];
  return first || null;
}

// ── Provider capabilities (tool taxonomy for rendering decisions) ────────────
// Populated once by the `providerCapabilities` postMessage after `webviewReady`.
// Modules classifying tools (character animation, subagent creation gate) read
// from here instead of hardcoding Claude-specific tool names.

const providerCaps: {
  readingTools: Set<string>;
  subagentToolNames: Set<string>;
} = {
  readingTools: new Set(),
  subagentToolNames: new Set(),
};

export function setProviderCapabilities(caps: {
  readingTools: string[];
  subagentToolNames: string[];
}): void {
  providerCaps.readingTools = new Set(caps.readingTools);
  providerCaps.subagentToolNames = new Set(caps.subagentToolNames);
}

export function isReadingToolName(name: string | null | undefined): boolean {
  return typeof name === 'string' && providerCaps.readingTools.has(name);
}

export function isSubagentToolName(name: string | null | undefined): boolean {
  return typeof name === 'string' && providerCaps.subagentToolNames.has(name);
}

/** A tool status about a memory file ("Reading memory x.md", see the provider's
 *  formatToolStatus): the agent walks to a bookshelf for it. */
export function isOutboxStatus(status: string): boolean {
  return new RegExp(`^(Editing|Writing) ${OUTBOX_STATUS_WORD} `).test(status);
}

export function isWhiteboardStatus(status: string): boolean {
  return new RegExp(`^(Editing|Writing) ${WHITEBOARD_STATUS_WORD} `).test(status);
}

export function isMemoryStatus(status: string): boolean {
  return new RegExp(`^(Reading|Editing|Writing) ${MEMORY_STATUS_WORD} `).test(status);
}
