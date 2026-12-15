import { describe, expect, it } from 'vitest';

import { copilotBubbleText } from '../src/office/copilotBubble.js';

describe('copilotBubbleText', () => {
  it('todo progress first', () => {
    const said =
      'Copilot 最後說（1 分鐘前）：\n好\n\n之後在做（剛剛）：ls\n\n待辦 2/5：正在「scp 傳到 .20」';
    expect(copilotBubbleText(said)).toBe('待辦 2/5：正在「scp 傳到 .20」');
  });

  it('then what it went on doing', () => {
    expect(
      copilotBubbleText('Copilot 最後說（3 分鐘前）：\n好\n\n之後在做（剛剛）：ssh host'),
    ).toBe('正在：ssh host');
  });

  it('else the last line it said, clipped to one short line', () => {
    expect(copilotBubbleText('Copilot 最後說（剛剛）：\n第一行\n全部完成')).toBe('全部完成');
    const long = 'x'.repeat(100);
    const text = copilotBubbleText(`Copilot 最後說（剛剛）：\n${long}`);
    expect(text.length).toBeLessThanOrEqual(40);
    expect(text.endsWith('…')).toBe(true);
  });

  it('nothing said yet: no bubble', () => {
    expect(copilotBubbleText('')).toBe('');
  });
});
