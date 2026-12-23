import * as fs from 'fs';
import * as path from 'path';

import { datedRecords } from './recordFile.js';

/** Delete all but the `keep` newest .md files in a folder (finished records: the user keeps only a few). */
export function keepNewest(dir: string, keep: number): void {
  const newestFirst = datedRecords(dir).reverse();
  for (const { f } of newestFirst.slice(keep)) {
    try {
      fs.rmSync(path.join(dir, f), { force: true });
    } catch {
      // next time
    }
  }
}
