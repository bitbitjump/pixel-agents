/**
 * Each agent's conversation title (a /rename, else the title Claude Code
 * generated), as the server last reported it. Read by the character label
 * every frame, so it lives outside React like the rest of the office state.
 */
const titles = new Map<number, string>();
const titleListeners = new Set<() => void>();

export function setAgentTitle(id: number, title: string | undefined): void {
  if (!title || titles.get(id) === title) return;
  titles.set(id, title);
  for (const l of titleListeners) l();
}

/** The card bar's name labels re-render on a change. */
export function subscribeAgentTitles(listener: () => void): () => void {
  titleListeners.add(listener);
  return () => titleListeners.delete(listener);
}

export function agentTitle(id: number): string | undefined {
  return titles.get(id);
}

export function clearAgentTitle(id: number): void {
  if (titles.delete(id)) for (const l of titleListeners) l();
  if (notes.delete(id)) for (const l of noteListeners) l();
}

/**
 * What the user said each agent is for (its card shows it on hover). Cards
 * re-render on a change through useAgentNote.
 */
const notes = new Map<number, string>();
const noteListeners = new Set<() => void>();

export function setAgentNote(id: number, note: string): void {
  if (note) notes.set(id, note);
  else notes.delete(id);
  for (const l of noteListeners) l();
}

export function agentNote(id: number): string | undefined {
  return notes.get(id);
}

export function subscribeAgentNotes(listener: () => void): () => void {
  noteListeners.add(listener);
  return () => noteListeners.delete(listener);
}
