/**
 * Each agent's conversation title (a /rename, else the title Claude Code
 * generated), as the server last reported it. Read by the character label
 * every frame, so it lives outside React like the rest of the office state.
 */
const titles = new Map<number, string>();

export function setAgentTitle(id: number, title: string | undefined): void {
  if (title) titles.set(id, title);
}

export function agentTitle(id: number): string | undefined {
  return titles.get(id);
}

export function clearAgentTitle(id: number): void {
  titles.delete(id);
}
