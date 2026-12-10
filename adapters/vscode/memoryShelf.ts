import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

import type { AgentStateStore } from '../../server/src/agentStateStore.js';
import { MEMORY_DIR_NAME, MEMORY_INDEX_FILE, MEMORY_SHELF_POLL_MS } from './constants.js';

/**
 * The memory bookshelves: Claude Code keeps each project's auto memory in
 * ~/.claude/projects/<project>/memory/, one .md file per memory plus the
 * MEMORY.md index. The office's bookshelves show one book per memory file of
 * the projects its agents run in, and a click on one opens the index.
 */
export class MemoryShelf {
  private timer: ReturnType<typeof setInterval> | null = null;
  private sentKey: string | null = null;

  constructor(private readonly store: AgentStateStore) {}

  start(): void {
    this.timer = setInterval(() => this.refresh(), MEMORY_SHELF_POLL_MS);
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Count the books and tell the office when the count changed (`force`: tell it anyway). */
  refresh(force = false): void {
    const books = this.memoryDirs().flatMap((dir) =>
      memoryFiles(dir).map((f) => ({ name: f.replace(/\.md$/, ''), path: path.join(dir, f) })),
    );
    const key = books.map((b) => b.path).join('\n');
    if (!force && key === this.sentKey) return;
    this.sentKey = key;
    this.store.broadcast({ type: 'memoryShelf', count: books.length, books });
  }

  /** A bookshelf was clicked: open the memory index (asking which, when there are several). */
  async open(file?: string): Promise<void> {
    const dirs = this.memoryDirs();
    // One book: open it, if it really is one of the memory files
    if (file) {
      const ok = dirs.some(
        (d) => path.dirname(file) === d && memoryFiles(d).includes(path.basename(file)),
      );
      if (ok) {
        await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true });
        return;
      }
    }
    if (dirs.length === 0) {
      void vscode.window.showInformationMessage('書架是空的：辦公室裡的 agent 還沒有記憶。');
      return;
    }
    let dir = dirs[0];
    if (dirs.length > 1) {
      const pick = await vscode.window.showQuickPick(
        dirs.map((d) => ({
          label: path.basename(path.dirname(d)),
          description: `${memoryFiles(d).length} 本`,
          dir: d,
        })),
        { placeHolder: '要看哪個專案的記憶？' },
      );
      if (!pick) return;
      dir = pick.dir;
    }
    const index = path.join(dir, MEMORY_INDEX_FILE);
    const target = fs.existsSync(index) ? index : path.join(dir, memoryFiles(dir)[0] ?? '');
    try {
      await vscode.window.showTextDocument(vscode.Uri.file(target), { preview: false });
    } catch (e) {
      console.warn('[Pixel Agents] Memory shelf: could not open', target, e);
    }
  }

  /** The memory folders of the projects the office's agents run in. */
  private memoryDirs(): string[] {
    const dirs = new Set<string>();
    for (const [, agent] of this.store) {
      if (!agent.projectDir) continue;
      const dir = path.join(agent.projectDir, MEMORY_DIR_NAME);
      if (fs.existsSync(dir)) dirs.add(dir);
    }
    return [...dirs];
  }
}

/** The memory files in a memory folder (its index left out). */
function memoryFiles(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.md') && f !== MEMORY_INDEX_FILE)
      .sort();
  } catch {
    return [];
  }
}
