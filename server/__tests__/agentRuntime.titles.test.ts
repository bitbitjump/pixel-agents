import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StateAdapter } from '../../core/src/adapter.js';
import { AgentRuntime } from '../src/agentRuntime.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { claudeProvider } from '../src/providers/hook/claude/claude.js';

function mockAdapter(jsonlFile: string, projectDir: string): StateAdapter {
  return {
    loadAgents: () => [
      { id: 3, sessionId: 'sess-title', terminalName: '', isExternal: true, jsonlFile, projectDir },
    ],
    saveAgents: () => {},
    loadSeats: () => ({}),
    saveSeats: () => {},
    loadCardOrder: () => [],
    saveCardOrder: () => {},
    getSetting: <T>(_key: string, defaultValue: T): T => defaultValue,
    setSetting: vi.fn<(key: string, value: unknown) => void>(),
  };
}

/** A /rename shows on the agent's label: the runtime re-reads each agent's
 *  conversation title and broadcasts `agentTitle` only when it changed. */
describe('AgentRuntime -- conversation titles on labels', () => {
  let tmpDir: string;
  let jsonlPath: string;
  let runtime: AgentRuntime | undefined;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-title-'));
    jsonlPath = path.join(tmpDir, 'session.jsonl');
    fs.writeFileSync(jsonlPath, '');
  });

  afterEach(() => {
    runtime?.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function start(): { store: AgentStateStore; sent: Record<string, unknown>[] } {
    const store = new AgentStateStore();
    store.setAdapter(mockAdapter(jsonlPath, tmpDir));
    runtime = new AgentRuntime(store, claudeProvider);
    runtime.restoreExternalAgents();
    const sent: Record<string, unknown>[] = [];
    store.on('broadcast', (m: Record<string, unknown>) => {
      if (m.type === 'agentTitle') sent.push(m);
    });
    return { store, sent };
  }

  const append = (record: object) => fs.appendFileSync(jsonlPath, JSON.stringify(record) + '\n');

  it('broadcasts the generated title, then a /rename over it, once each', () => {
    const { store, sent } = start();
    append({ type: 'ai-title', aiTitle: 'Fix the parser', sessionId: 'sess-title' });
    runtime!.refreshAgentTitles();
    runtime!.refreshAgentTitles();
    expect(sent).toEqual([{ type: 'agentTitle', id: 3, title: 'Fix the parser' }]);

    append({ type: 'custom-title', customTitle: '多 agent 監控', sessionId: 'sess-title' });
    runtime!.refreshAgentTitles();
    expect(sent.at(-1)).toEqual({ type: 'agentTitle', id: 3, title: '多 agent 監控' });
    expect(sent).toHaveLength(2);
    expect(store.get(3)?.title).toBe('多 agent 監控');
  });

  it('a name given in the office wins over the title, and the title comes back when it is cleared', () => {
    const { store, sent } = start();
    append({ type: 'ai-title', aiTitle: 'Fix the parser', sessionId: 'sess-title' });
    let named: string | undefined = '前端小幫手';
    runtime!.titleOverride = () => named;
    runtime!.refreshAgentTitles();
    runtime!.refreshAgentTitles();
    expect(sent).toEqual([{ type: 'agentTitle', id: 3, title: '前端小幫手' }]);
    expect(store.get(3)?.title).toBe('前端小幫手');

    named = undefined;
    runtime!.refreshAgentTitles();
    expect(sent.at(-1)).toEqual({ type: 'agentTitle', id: 3, title: 'Fix the parser' });
  });

  it('sends nothing for an untitled conversation', () => {
    const { sent } = start();
    runtime!.refreshAgentTitles();
    expect(sent).toEqual([]);
  });
});
