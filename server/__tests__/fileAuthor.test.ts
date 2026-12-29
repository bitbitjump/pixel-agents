import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

import { agentThatWrote } from '../../adapters/vscode/fileAuthor.js';
import { createAgentState } from '../src/agentState.js';
import { AgentStateStore } from '../src/agentStateStore.js';

/** Who wrote an office file: the agent whose transcript names it. */
describe('agentThatWrote', () => {
  function withTranscript(line: string) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'author-'));
    const jsonlFile = path.join(dir, 's1.jsonl');
    fs.writeFileSync(jsonlFile, line + '\n');
    const store = new AgentStateStore();
    store.set(
      1,
      createAgentState({
        id: 1,
        sessionId: 's1',
        projectDir: dir,
        jsonlFile,
        isExternal: false,
        palette: 0,
        repeat: 0,
      }),
    );
    return store;
  }
  const note = path.join(os.homedir(), '.pixel-agents', 'whiteboard', 'DataMaster dev 更新.md');

  it('finds a note written by a command that quoted its name', () => {
    const cmd = 'cat > ~/.pixel-agents/whiteboard/"DataMaster dev 更新.md" <<EOF';
    expect(agentThatWrote(withTranscript(JSON.stringify({ command: cmd })), note)).toBe(1);
  });

  it('finds one whose spaces were escaped, or the whole path single-quoted', () => {
    const esc = 'cat > ~/.pixel-agents/whiteboard/DataMaster\\ dev\\ 更新.md';
    expect(agentThatWrote(withTranscript(JSON.stringify({ command: esc })), note)).toBe(1);
    const single = "cat > '/x/.pixel-agents/whiteboard/DataMaster dev 更新.md'";
    expect(agentThatWrote(withTranscript(JSON.stringify({ command: single })), note)).toBe(1);
  });

  it('does not take another note for it', () => {
    const cmd = 'cat > ~/.pixel-agents/whiteboard/"Other.md"';
    expect(agentThatWrote(withTranscript(JSON.stringify({ command: cmd })), note)).toBeUndefined();
  });
});
