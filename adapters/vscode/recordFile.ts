/**
 * A record the office reads from its folders (a letter, a note, a reply, a
 * conclusion): any .md, its name may start with a dot (".36 …" names a
 * machine), but not an editor's lock or backup (".#x.md", ".~x.md").
 */
export function isRecordFile(name: string): boolean {
  return name.endsWith('.md') && !name.startsWith('.#') && !name.startsWith('.~');
}
