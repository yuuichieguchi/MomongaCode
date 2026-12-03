import { describe, expect, it } from 'vitest';
import { render } from 'ink-testing-library';
import { createInspectorAccumulator } from '@momonga/protocol';
import type { PublicRunEvent } from '@momonga/protocol';
import { DEFAULT_KEY_TABLE } from '../../src/tui/keys/table.ts';
import { INITIAL_INSPECTOR_UI_STATE } from '../../src/tui/inspector/state.ts';
import { InspectorView } from '../../src/tui/inspector/view.tsx';

const envelope = (seq: number, createdAt: number) => ({ id: seq, runId: 'run-1', sessionId: 'sess-1', seq, step: 1, createdAt });

const toolLinesOf = (payloads: readonly Record<string, unknown>[]): string[] => {
  const accumulator = createInspectorAccumulator({ now: () => 1000, redact: (text) => text });
  accumulator.resetForSession({ id: 'sess-1', cwd: '/repo', model: 'openai/mock-model' });
  payloads.forEach((payload, index) => accumulator.ingestEvent({ ...envelope(index + 1, 1000 + index * 1500), ...payload } as unknown as PublicRunEvent));
  const ui = { ...INITIAL_INSPECTOR_UI_STATE, open: true, tab: 'execution' as const, focus: 'section' as const };
  const { lastFrame, unmount } = render(<InspectorView snapshot={accumulator.snapshot()} ui={ui} keys={DEFAULT_KEY_TABLE} columns={100} rows={30} fullscreen={false} />);
  const frame = lastFrame() ?? '';
  unmount();
  return frame.split('\n').filter((line) => line.includes('npm test'));
};

describe('the tools list of the inspector', () => {
  it('shows an own call as the line it showed before agent calls were read', () => {
    const lines = toolLinesOf([
      { type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash npm test', rawInput: { command: 'npm test' } },
      { type: 'tool.started', callId: 'c1', idemKey: 'k1' },
      { type: 'tool.completed', callId: 'c1', status: 'completed', output: 'ok' },
    ]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`  [OK  ] ${'Bash'.padEnd(14)} ${'1.5s'.padStart(7)} {"command":"npm test"}`);
  });
});
