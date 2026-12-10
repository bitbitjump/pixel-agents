import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it, vi } from 'vitest';

/** A home of our own, with a prod-hosts.json naming the production host. */
const home = vi.hoisted(() => ({ dir: '' }));
vi.mock('os', async () => {
  const actual = await vi.importActual<typeof import('os')>('os');
  return { ...actual, homedir: () => home.dir };
});
home.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-prod-'));
fs.mkdirSync(path.join(home.dir, '.pixel-agents'));
fs.writeFileSync(path.join(home.dir, '.pixel-agents', 'prod-hosts.json'), JSON.stringify(['10.0.0.200']));

import { PROD_STATUS_MARK } from '../../core/src/constants.js';
import {
  claudeProvider,
  formatToolStatus,
  isMemoryFile,
  touchesProduction,
} from '../src/providers/hook/claude/claude.js';

/** A memory file's tool status says "memory": the office walks that agent to a bookshelf. */
describe('memory file statuses', () => {
  const mem = '/home/u/.claude/projects/-mnt-data/memory/pixel-agents-fork.md';

  it('recognizes auto-memory files only', () => {
    expect(isMemoryFile(mem)).toBe(true);
    expect(isMemoryFile('/home/u/.claude/projects/-mnt-data/memory/MEMORY.md')).toBe(true);
    expect(isMemoryFile('/repo/memory/notes.md')).toBe(false);
    expect(isMemoryFile('/home/u/.claude/projects/-mnt-data/abc.jsonl')).toBe(false);
  });

  it('marks reads, edits and writes of a memory file', () => {
    expect(formatToolStatus('Read', { file_path: mem })).toBe('Reading memory pixel-agents-fork.md');
    expect(formatToolStatus('Edit', { file_path: mem })).toBe('Editing memory pixel-agents-fork.md');
    expect(formatToolStatus('Write', { file_path: mem })).toBe('Writing memory pixel-agents-fork.md');
    expect(formatToolStatus('Read', { file_path: '/repo/a.ts' })).toBe('Reading a.ts');
    expect(formatToolStatus('Write', { file_path: '/home/u/.pixel-agents/whiteboard/部署.md' })).toBe(
      'Writing whiteboard 部署.md',
    );
    expect(formatToolStatus('Write', { file_path: '/home/u/.pixel-agents/outbox/對一下進度.md' })).toBe(
      'Writing outbox 對一下進度.md',
    );
  });
});

/** A tool whose input names a production host is marked; PreCompact starts a coffee break. */
describe('production marks and compaction', () => {
  it('marks a command touching the production host', () => {
    const status = formatToolStatus('Bash', { command: 'ssh deploy@10.0.0.200 docker ps' });
    expect(status.endsWith(PROD_STATUS_MARK)).toBe(true);
    expect(touchesProduction({ command: 'ssh edge@10.0.0.36 ls' })).toBe(false);
  });

  it('names the session a SendMessage goes to (the office walks them to the table)', () => {
    expect(formatToolStatus('SendMessage', { to: 'data-fc', message: 'hi\nmore' })).toBe('-> data-fc: hi');
    expect(formatToolStatus('SendMessage', { to: 'x', message: 'a'.repeat(80) })).toBe(`-> x: ${'a'.repeat(60)}…`);
    expect(formatToolStatus('SendMessage', { to: 'data-fc' })).toBe('-> data-fc');
    expect(formatToolStatus('SendMessage', { recipient: 'old' })).toBe('-> old');
  });

  it('normalizes PreCompact to compactStart', () => {
    expect(
      claudeProvider.normalizeHookEvent({ hook_event_name: 'PreCompact', session_id: 's1' }),
    ).toEqual({ sessionId: 's1', event: { kind: 'compactStart' } });
  });
});
