import * as fs from 'fs';
import * as path from 'path';

import { isRecordFile } from './recordFile.js';

/** Delete all but the `keep` newest .md files in a folder (finished records: the user keeps only a few). */
export function keepNewest(dir: string, keep: number): void {
  try {
    const files = fs
      .readdirSync(dir)
      .filter(isRecordFile)
      .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    for (const { f } of files.slice(keep)) fs.rmSync(path.join(dir, f), { force: true });
  } catch {
    // no folder yet
  }
}
