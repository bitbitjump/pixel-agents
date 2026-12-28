import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it, vi } from 'vitest';

const showWarningMessage = vi.fn();
vi.mock('vscode', () => ({ window: { showWarningMessage } }));

const { Mailroom, sendDir } = await import('../../adapters/vscode/mailroom.js');
const { AgentStateStore } = await import('../src/agentStateStore.js');

/** The mailroom hands send/ letters to the chats named on their first line. */
describe('Mailroom', () => {
  function setup() {
    const store = new AgentStateStore();
    const delivered: Array<[number, string]> = [];
    const names: Record<string, number> = { 甲: 1, 乙: 2 };
    const room = new Mailroom(
      store,
      async (id, text) => {
        delivered.push([id, text]);
        return 'sent';
      },
      (name) => names[name],
      (id) => Object.keys(names).find((n) => names[n] === id) ?? `Agent ${id}`,
    );
    fs.mkdirSync(sendDir(), { recursive: true });
    const handOver = (topic: string, text: string) => {
      const file = path.join(sendDir(), `${topic}.md`);
      fs.writeFileSync(file, text);
      return (room as unknown as { handOver: (f: string, t: string) => Promise<void> }).handOver(
        file,
        topic,
      );
    };
    return { delivered, handOver };
  }

  it('reads the recipients off the first line (or the one after a heading), never further down', async () => {
    const { delivered, handOver } = setup();
    await handOver('一', '給：甲\n內容');
    await handOver('二', '# 標題\n\n給：乙\n內容');
    expect(delivered.map(([id]) => id)).toEqual([1, 2]);

    showWarningMessage.mockClear();
    await handOver('三', '你好\n引用：\n給：甲\n結尾');
    expect(delivered).toHaveLength(2); // a "給：" inside the message is the message
    expect(showWarningMessage).toHaveBeenCalledOnce();
    expect(String(showWarningMessage.mock.calls[0][0])).toContain('沒寫要給誰');
  });

  it('keeps a letter that reached nobody, and says where', async () => {
    const { handOver } = setup();
    showWarningMessage.mockClear();
    await handOver('找不到', '給：丙\n很重要的內容');
    const kept = path.join(os.homedir(), '.pixel-agents', 'send-failed');
    const files = fs.readdirSync(kept).filter((f) => f.startsWith('找不到-'));
    expect(files).toHaveLength(1);
    expect(fs.readFileSync(path.join(kept, files[0]), 'utf8')).toContain('很重要的內容');
    expect(String(showWarningMessage.mock.calls[0][0])).toContain('send-failed');
  });

  it('does not tell the receiver to answer "不知道是誰" when the writer is unknown', async () => {
    const { delivered, handOver } = setup();
    await handOver('匿名', '給：甲\n內容');
    const text = delivered[0][1];
    expect(text).not.toContain('給：不知道是誰');
    expect(text).toContain('先問使用者');
  });
});
