import { describe, expect, it } from 'vitest';

import { copilotNeeds } from '../../adapters/vscode/copilotState.js';

const rec = (type: string, at: string, data: object = {}) =>
  JSON.stringify({ type, id: `${type}-${at}`, timestamp: at, data });
const NOW = Date.parse('2026-12-10T02:00:00.000Z');

/** Copilot's transcript tells when it needs the user: a tool started and never
 *  finished (asking to be allowed), or a turn gone quiet (done, or waiting). */
describe('copilotNeeds', () => {
  it('a tool started a while ago and not finished: waiting for permission', () => {
    const s = copilotNeeds(
      [
        rec('assistant.message', '2026-12-10T01:58:00.000Z'),
        rec('tool.execution_start', '2026-12-10T01:58:01.000Z', { toolName: 'read_file' }),
      ],
      NOW,
    );
    expect(s).toMatchObject({ kind: 'tool', tool: 'read_file' });
  });

  it('a tool just started: still working', () => {
    expect(
      copilotNeeds([rec('tool.execution_start', '2026-12-10T01:59:50.000Z')], NOW),
    ).toBeUndefined();
  });

  it('a turn gone quiet: stopped; a fresh one: working', () => {
    expect(copilotNeeds([rec('assistant.turn_start', '2026-12-10T01:54:07.553Z')], NOW)?.kind).toBe(
      'stopped',
    );
    expect(
      copilotNeeds([rec('assistant.turn_start', '2026-12-10T01:59:30.000Z')], NOW),
    ).toBeUndefined();
  });

  it('skips a cut first line', () => {
    expect(
      copilotNeeds(['{"type":"assis', rec('assistant.turn_end', '2026-12-10T01:00:00.000Z')], NOW),
    ).toBeUndefined();
  });
});

describe('copilotLight', () => {
  it('red while a tool waits, yellow once stopped (until seen), green while records come', async () => {
    const { copilotLight } = await import('../../adapters/vscode/copilotState.js');
    const tool = [
      rec('tool.execution_start', '2026-12-10T01:58:00.000Z', { toolName: 'run_in_terminal' }),
    ];
    expect(copilotLight(tool, NOW, new Set())).toBe('waiting');
    const quiet = [rec('assistant.turn_start', '2026-12-10T01:54:07.553Z')];
    expect(copilotLight(quiet, NOW, new Set())).toBe('stopped');
    expect(
      copilotLight(quiet, NOW, new Set(['assistant.turn_start-2026-12-10T01:54:07.553Z'])),
    ).toBe('idle');
    expect(
      copilotLight([rec('assistant.message', '2026-12-10T01:59:50.000Z')], NOW, new Set()),
    ).toBe('working');
    expect(
      copilotLight([rec('assistant.turn_end', '2026-12-09T01:00:00.000Z')], NOW, new Set()),
    ).toBe('idle');
  });
});
