import { describe, expect, it } from 'vitest';

import { lastPromptAtFromLines, lastReplyFromLines } from '../src/lastReply.js';

const user = (content: unknown) => JSON.stringify({ type: 'user', message: { content } });
const said = (...texts: string[]) =>
  JSON.stringify({
    type: 'assistant',
    message: { content: texts.map((text) => ({ type: 'text', text })) },
  });
const tool = JSON.stringify({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] },
});
const result = user([{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }]);

describe('lastReplyFromLines', () => {
  it('collects every text of the last turn, across tool calls', () => {
    const lines = [
      user('first'),
      said('old answer'),
      user('second'),
      said('looking'),
      tool,
      result,
      said('done'),
    ];
    expect(lastReplyFromLines(lines)).toBe('looking\n\ndone');
  });

  it('stops at a typed prompt given as text blocks', () => {
    const lines = [said('old'), user([{ type: 'text', text: 'hi' }]), said('new')];
    expect(lastReplyFromLines(lines)).toBe('new');
  });

  it('skips broken lines and is empty when nothing was said yet', () => {
    expect(lastReplyFromLines(['{"type":"assi', said('a'), user('q'), '{broken'])).toBe('');
  });
});

describe('lastPromptAtFromLines', () => {
  const rec = (o: object) => JSON.stringify(o);
  it('is the newest typed prompt, not a tool result or a meta record', () => {
    const lines = [
      rec({ type: 'user', timestamp: '2026-12-01T00:00:00Z', message: { content: 'first' } }),
      rec({
        type: 'user',
        timestamp: '2026-12-02T00:00:00Z',
        message: { content: [{ type: 'text', text: 'second' }] },
      }),
      rec({
        type: 'user',
        timestamp: '2026-12-03T00:00:00Z',
        message: { content: [{ type: 'tool_result', content: 'x' }] },
      }),
      rec({
        type: 'user',
        isMeta: true,
        timestamp: '2026-12-04T00:00:00Z',
        message: { content: 'meta' },
      }),
      rec({ type: 'assistant', timestamp: '2026-12-05T00:00:00Z', message: { content: [] } }),
      '{"cut off',
    ];
    expect(lastPromptAtFromLines(lines)).toBe(Date.parse('2026-12-02T00:00:00Z'));
  });
  it('is undefined with no prompt', () => {
    expect(lastPromptAtFromLines([rec({ type: 'assistant', message: { content: [] } })])).toBe(
      undefined,
    );
  });
});
