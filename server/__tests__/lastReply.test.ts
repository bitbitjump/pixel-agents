import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

import { lastPromptAtFromLines, lastReplyFromLines, promptedSince } from '../src/lastReply.js';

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

describe('promptedSince', () => {
  const rec = (type: string, ts: string, content: unknown) =>
    JSON.stringify({ type, timestamp: ts, message: { content } });
  function transcript(lines: string[]): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prompted-'));
    const file = path.join(dir, 't.jsonl');
    fs.writeFileSync(file, lines.join('\n') + '\n');
    return file;
  }
  const left = Date.parse('2026-12-02T00:00:00Z');

  it('finds a prompt typed after leaving even under megabytes of output', () => {
    const big = rec('assistant', '2026-12-02T00:02:00Z', [
      { type: 'text', text: '長'.repeat(400_000) },
    ]);
    const file = transcript([
      rec('user', '2026-12-01T00:00:00Z', 'before'),
      rec('user', '2026-12-02T00:01:00Z', 'back again'),
      ...Array.from({ length: 6 }, () => big),
    ]);
    expect(fs.statSync(file).size).toBeGreaterThan(5 * 1024 * 1024);
    expect(promptedSince(file, left)).toBe(true);
  });

  it('is false when the last prompt came before leaving, or there is no file', () => {
    const file = transcript([
      rec('user', '2026-12-01T00:00:00Z', 'before'),
      rec('user', '2026-12-02T00:01:00Z', [{ type: 'tool_result', content: 'x' }]),
      rec('assistant', '2026-12-02T00:02:00Z', [{ type: 'text', text: 'work' }]),
    ]);
    expect(promptedSince(file, left)).toBe(false);
    expect(promptedSince(file + '.missing', left)).toBe(false);
  });
});
