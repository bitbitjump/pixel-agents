import { describe, expect, it } from 'vitest';

import { isRecordFile } from '../../adapters/vscode/recordFile.js';

describe('isRecordFile', () => {
  it.each(['topic.md', '.36 傳話小幫手.md', 'a.b.md'])('a record: %j', (name) => {
    expect(isRecordFile(name)).toBe(true);
  });

  it.each(['.#topic.md', '.~topic.md', 'topic.md.taking', 'topic.reply.txt', '.seen.json'])(
    'not a record: %j',
    (name) => {
      expect(isRecordFile(name)).toBe(false);
    },
  );
});
