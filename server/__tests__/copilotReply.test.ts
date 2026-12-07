import { describe, expect, it } from 'vitest';

import { copilotReplyFromLines } from '../src/copilotReply.js';

const rec = (type: string, data: Record<string, unknown> = {}) => JSON.stringify({ type, data });
const said = (id: string, content: string, tools = 0) =>
  rec('assistant.message', {
    messageId: id,
    content,
    toolRequests: Array.from({ length: tools }, (_, i) => ({ toolCallId: `t${i}`, name: 'run_in_terminal' })),
  });

describe('copilotReplyFromLines', () => {
  const turn = [
    rec('user.message', { content: '# 任務：部署\n細節…' }),
    rec('assistant.turn_start'),
    said('m1', '先檢查狀態。', 1),
    rec('assistant.turn_end'),
    rec('tool.execution_complete'),
    rec('user.message', { content: '[Terminal x notification: command completed]' }),
    rec('assistant.turn_start'),
    said('m2', '完成了，全部通過。'),
    rec('assistant.turn_end'),
  ];

  it('a finished reply: every text since the request, done, the last message id', () => {
    expect(copilotReplyFromLines(turn)).toEqual({
      prompt: '任務：部署',
      text: '先檢查狀態。\n\n完成了，全部通過。',
      done: true,
      id: 'm2',
    });
  });

  it('still working while the last message asks for a tool, or a new turn started', () => {
    expect(copilotReplyFromLines(turn.slice(0, 4))?.done).toBe(false);
    expect(copilotReplyFromLines([...turn, rec('assistant.turn_start')])?.done).toBe(false);
  });

  it('a new request starts a new reply', () => {
    const next = [...turn, rec('user.message', { content: '再一件事' })];
    expect(copilotReplyFromLines(next)).toMatchObject({ prompt: '再一件事', text: '', done: false });
  });

  it('a request sent by the chat command (no user.message) starts after a long pause', () => {
    const at = (line: string, t: string) => ({ ...JSON.parse(line), timestamp: t });
    const lines = [
      at(rec('user.message', { content: '舊任務' }), '2026-12-04T07:00:00Z'),
      at(said('m1', '舊的回覆'), '2026-12-04T07:00:05Z'),
      at(rec('assistant.turn_end'), '2026-12-04T07:00:06Z'),
      at(said('m2', '新的回覆'), '2026-12-04T08:16:00Z'),
      at(rec('assistant.turn_end'), '2026-12-04T08:16:01Z'),
    ].map((r) => JSON.stringify(r));
    expect(copilotReplyFromLines(lines)).toMatchObject({ text: '新的回覆', done: true, id: 'm2' });
    expect(copilotReplyFromLines(lines)?.prompt).not.toBe('舊任務');
  });

  it('nothing asked yet', () => {
    expect(copilotReplyFromLines([rec('session.start'), '{broken'])).toBeNull();
  });
});
