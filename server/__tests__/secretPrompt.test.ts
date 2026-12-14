import { describe, expect, it } from 'vitest';

import { copilotSaid } from '../../adapters/vscode/copilotState.js';
import { asksForSecret } from '../../adapters/vscode/secretPrompt.js';

describe('asksForSecret', () => {
  it.each([
    'dc00user@host password: ',
    '[sudo] password for jerica: ',
    "Enter passphrase for key '/home/u/.ssh/id_ed25519': ",
    '\x1b[1mPassword:\x1b[0m ',
    'Verification code: ',
    '請輸入密碼：',
  ])('spots %j', (out) => {
    expect(asksForSecret(`running...\n${out}`)).toBe(true);
  });

  it.each([
    'Password changed successfully.\n$ ',
    'password: ok\nnext line',
    'checking password policy: done\n',
    'building...\n',
    'hotplug: ',
  ])('leaves %j alone', (out) => {
    expect(asksForSecret(out)).toBe(false);
  });
});

describe('copilotSaid', () => {
  const at = (min: number) => new Date(Date.UTC(2026, 11, 14, 1, min)).toISOString();
  const now = Date.parse(at(30));
  const line = (o: object) => JSON.stringify(o);

  it('gives its last words, then what it did since', () => {
    const text = copilotSaid(
      [
        line({ type: 'assistant.message', timestamp: at(10), data: { content: '第一段' } }),
        line({
          type: 'assistant.message',
          timestamp: at(20),
          data: { content: '第 5 步：網址狀態' },
        }),
        line({ type: 'assistant.message', timestamp: at(21), data: { content: '' } }),
        line({
          type: 'tool.execution_start',
          timestamp: at(25),
          data: {
            toolName: 'run_in_terminal',
            arguments: { command: 'ssh x', explanation: '關閉 SSH 連線' },
          },
        }),
      ],
      now,
    );
    expect(text).toBe(
      'Copilot 最後說（10 分鐘前）：\n第 5 步：網址狀態\n\n之後在做（5 分鐘前）：關閉 SSH 連線',
    );
  });

  it('says nothing for an empty transcript', () => {
    expect(copilotSaid([], now)).toBe('');
  });
});

describe('Copilot hook records', () => {
  it('a hook agentStop means stopped at once, a permission ask means waiting at once', async () => {
    const { copilotNeeds } = await import('../../adapters/vscode/copilotState.js');
    const now = Date.parse('2026-12-14T02:00:05Z');
    const rec = (type: string) =>
      JSON.stringify({ type, id: `hook-${type}`, timestamp: '2026-12-14T02:00:00Z', data: {} });
    expect(copilotNeeds([rec('agent.stop')], now)?.kind).toBe('stopped');
    expect(copilotNeeds([rec('permission.request')], now)?.kind).toBe('tool');
    expect(copilotNeeds([rec('session.end')], now)).toBeUndefined();
  });

  it('todo progress names the one in progress', async () => {
    const { todoProgress } = await import('../../adapters/vscode/copilotState.js');
    expect(
      todoProgress([
        { status: 'completed', title: 'A' },
        { status: 'in-progress', title: 'B' },
        { status: 'not-started', title: 'C' },
      ]),
    ).toBe('待辦 1/3：正在「B」');
    expect(todoProgress([])).toBe('');
  });
});
