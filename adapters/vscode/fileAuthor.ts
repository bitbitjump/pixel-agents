import * as fs from 'fs';
import * as path from 'path';

import type { AgentStateStore } from '../../server/src/agentStateStore.js';
import { FILE_AUTHOR_TAIL_BYTES, PIXEL_AGENTS_DIR } from './constants.js';

/** Where the office's own folders start in a path. */
const OFFICE_DIR_MARK = `/${PIXEL_AGENTS_DIR}/`;

/**
 * Which agent wrote a file: the one whose transcript's end names its path
 * (the Write / Edit call). When several do, the most recently active wins.
 * Agents on other machines have no transcript here and are never found.
 */
export function agentThatWrote(store: AgentStateStore, file: string): number | undefined {
  // A command may name it "~/.pixel-agents/…" (cat > ~/…): matched from the
  // office folder on, a full path and a ~ path both count. Failing that, a
  // command run inside the office folder named only "<folder>/<name>".
  const at = file.lastIndexOf(OFFICE_DIR_MARK);
  const fromOffice = at >= 0 ? file.slice(at) : file;
  const short = path.join(path.basename(path.dirname(file)), path.basename(file));
  return newestNaming(store, fromOffice) ?? newestNaming(store, short);
}

/** The most recently active local agent whose transcript's end contains `needle`. */
function newestNaming(store: AgentStateStore, needle: string): number | undefined {
  let best: { id: number; mtime: number } | undefined;
  for (const [id, agent] of store.entries()) {
    if (id <= 0 || agent.remoteHost || !agent.jsonlFile) continue;
    try {
      const mtime = fs.statSync(agent.jsonlFile).mtimeMs;
      if (best && mtime <= best.mtime) continue;
      if (unquoted(tailOf(agent.jsonlFile)).includes(needle)) best = { id, mtime };
    } catch {
      /* no transcript */
    }
  }
  return best?.id;
}

/**
 * A transcript with the shell's quoting taken out: a command names a file as
 * ~/.pixel-agents/whiteboard/"My note.md" or My\ note.md, and the transcript
 * escapes those quotes again (\"). Office file paths hold none of these.
 */
export function unquoted(text: string): string {
  return text.replace(/["'\\]/g, '');
}

function tailOf(file: string): string {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - FILE_AUTHOR_TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    return buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}
