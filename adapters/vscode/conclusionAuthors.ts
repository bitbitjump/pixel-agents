import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { CONCLUSIONS_AUTHORS_FILE, CONCLUSIONS_DIR } from './constants.js';

/** Who wrote the conclusions that came from another machine (no vscode here:
 *  the remote office writes it, the conclusions read it). */

export function conclusionsDir(): string {
  return path.join(os.homedir(), '.pixel-agents', CONCLUSIONS_DIR);
}

function readAuthors(): Record<string, string> {
  try {
    const a: unknown = JSON.parse(
      fs.readFileSync(path.join(conclusionsDir(), CONCLUSIONS_AUTHORS_FILE), 'utf8'),
    );
    return a && typeof a === 'object' && !Array.isArray(a) ? (a as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** The session (on another machine) that wrote a conclusion, if one did. */
export function conclusionAuthor(name: string): string | undefined {
  return readAuthors()[name];
}

/** A conclusion came from another machine: remember who wrote it. */
export function setConclusionAuthor(name: string, sessionId: string): void {
  const authors = readAuthors();
  if (authors[name] === sessionId) return;
  authors[name] = sessionId;
  try {
    fs.writeFileSync(
      path.join(conclusionsDir(), CONCLUSIONS_AUTHORS_FILE),
      JSON.stringify(authors),
    );
  } catch {
    // the answer then goes by the transcripts here (not found: the user is told)
  }
}
