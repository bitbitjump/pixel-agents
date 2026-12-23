import * as fs from 'fs';
import * as path from 'path';

/**
 * A record the office reads from its folders (a letter, a note, a reply, a
 * conclusion): any .md, its name may start with a dot (".36 …" names a
 * machine), but not an editor's lock or backup (".#x.md", ".~x.md").
 */
export function isRecordFile(name: string): boolean {
  return name.endsWith('.md') && !name.startsWith('.#') && !name.startsWith('.~');
}

/** A folder's records with their mtimes, oldest first. A record taken away
 *  mid-listing is left out (not the whole list); no folder = none. */
export function datedRecords(dir: string): Array<{ f: string; t: number }> {
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter(isRecordFile);
  } catch {
    return [];
  }
  const dated: Array<{ f: string; t: number }> = [];
  for (const f of files) {
    try {
      dated.push({ f, t: fs.statSync(path.join(dir, f)).mtimeMs });
    } catch {
      // gone already
    }
  }
  return dated.sort((a, b) => a.t - b.t);
}
