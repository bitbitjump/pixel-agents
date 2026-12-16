import { describe, expect, it } from 'vitest';

import {
  copilotAsksSecret,
  copilotSaid,
  copilotStoppedAtPrompt,
} from '../../adapters/vscode/copilotState.js';

describe('copilotAsksSecret', () => {
  const start = (command: string, ts = '2026-12-14T02:00:00Z', toolName = 'run_in_terminal') =>
    JSON.stringify({
      type: 'tool.execution_start',
      id: 'rec-1',
      timestamp: ts,
      data: { toolName, arguments: { command } },
    });
  const at = (sec: number) => Date.parse('2026-12-14T02:00:00Z') + sec * 1000;

  it.each([
    'ssh dc00user@host',
    'scp a.tar user@host:/tmp/',
    'sudo systemctl restart x',
    'cd /srv && sudo -u app ls',
    'mysql -u root -p mydb',
  ])('a login command still running: %j', (command) => {
    expect(copilotAsksSecret([start(command)], at(5))).toBe('rec-1');
  });

  const rec = (type: string, toolName?: string) =>
    JSON.stringify({
      type,
      id: `r-${type}`,
      timestamp: '2026-12-14T02:00:01Z',
      data: { toolName },
    });

  it('a login command Copilot left at its password prompt when it stopped', () => {
    const lines = [
      start('ssh -o ControlMaster=yes user@host'),
      rec('tool.execution_complete', 'run_in_terminal'),
      rec('tool.execution_start', 'manage_todo_list'),
      rec('tool.execution_complete', 'manage_todo_list'),
      rec('agent.stop'),
    ];
    expect(copilotAsksSecret(lines, at(2))).toBe('rec-1');
  });

  it('the ! of a prompt Copilot stopped at goes after a while; the stop still is not passed on', () => {
    const lines = [
      start('ssh user@host'),
      rec('tool.execution_complete', 'run_in_terminal'),
      rec('agent.stop'),
    ];
    expect(copilotAsksSecret(lines, at(11 * 60))).toBeUndefined();
    expect(copilotStoppedAtPrompt(lines)).toBe(true);
    expect(copilotStoppedAtPrompt([start('ls'), rec('agent.stop')])).toBe(false);
  });

  it.each([
    'ssh -o ControlPath=~/.ssh/cm-200 user@host ls',
    'S="ssh -o ControlPath=$HOME/.ssh/cm-36 orin@host"; $S uptime',
    'ssh -o BatchMode=yes host ls',
    'sudo -n systemctl status x',
  ])('a command that cannot ask for a password: %j', (command) => {
    expect(copilotAsksSecret([start(command)], at(30))).toBeUndefined();
  });

  it('opening the shared connection still asks', () => {
    const command =
      'ssh -o ControlMaster=yes -o ControlPersist=1h -o ControlPath=~/.ssh/cm-200 u@h';
    expect(copilotAsksSecret([start(command)], at(5))).toBe('rec-1');
  });

  it('not when Copilot did more after the login command, then stopped', () => {
    const lines = [
      start('scp a user@host:/tmp/'),
      rec('tool.execution_complete', 'run_in_terminal'),
      rec('tool.execution_start', 'create_file'),
      rec('tool.execution_complete', 'create_file'),
      rec('agent.stop'),
    ];
    expect(copilotAsksSecret(lines, at(60))).toBeUndefined();
  });

  it('not while Copilot carries on after the login command', () => {
    const lines = [start('ssh host'), rec('tool.execution_complete', 'run_in_terminal')];
    expect(copilotAsksSecret(lines, at(60))).toBeUndefined();
  });

  it('not before a few seconds have passed', () => {
    expect(copilotAsksSecret([start('ssh host')], at(1))).toBeUndefined();
  });

  it.each(['ls -la', 'echo sshd is fine', 'npm run build'])('other commands: %j', (command) => {
    expect(copilotAsksSecret([start(command)], at(30))).toBeUndefined();
  });

  it('not once it finished, nor for other tools', () => {
    const done = JSON.stringify({
      type: 'tool.execution_complete',
      id: 'rec-2',
      timestamp: '2026-12-14T02:00:03Z',
    });
    expect(copilotAsksSecret([start('ssh host'), done], at(30))).toBeUndefined();
    expect(copilotAsksSecret([start('ssh host', undefined, 'read_file')], at(30))).toBeUndefined();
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

describe('lastWords', () => {
  it('is the newest reply with text', async () => {
    const { lastWords } = await import('../../adapters/vscode/copilotState.js');
    const msg = (content: string, ts: string) =>
      JSON.stringify({ type: 'assistant.message', timestamp: ts, data: { content } });
    expect(
      lastWords([
        msg('先向你確認', '2026-12-14T03:13:34Z'),
        msg('', '2026-12-14T03:13:40Z'),
        JSON.stringify({ type: 'assistant.turn_end', timestamp: '2026-12-14T03:13:41Z' }),
      ]),
    ).toEqual({ text: '先向你確認', at: Date.parse('2026-12-14T03:13:34Z') });
    expect(lastWords([])).toBeUndefined();
  });
});
