import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { PowerShellNotFoundError } from '../src/builtins/powershell-shell.ts';
import { call, makeHarness, toolSetOf } from './harness.ts';
import { keyFor, ruleFor } from './helpers.ts';
import { COMMAND, commandSubject, execRecord, labelledSandbox, powershellTool, slotOf } from './powershell-slot-support.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const runFailingPlace = async (failure: Error, recoveredFrom?: 'PENDING' | 'UNKNOWN') => {
  const harness = makeHarness();
  if (recoveredFrom !== undefined) harness.idempotency.seed(keyFor('run-1', 1, 'c1'), recoveredFrom, { tool: 'PowerShell' });
  const record = execRecord();
  const failing = slotOf(labelledSandbox('mxc', 'powershell'), async () => {
    throw failure;
  });
  const rules = [ruleFor(harness.layout)('allow', `Bash(${COMMAND})`)];
  const tools = await toolSetOf(powershellTool(commandSubject(), record));
  const [outcome] = await harness.executor.runBatch(await harness.input(tools, [call('c1', 'PowerShell')], { sandbox: labelledSandbox('seatbelt', 'bound'), powershell: failing.slot, rules }));
  return { outcome, record };
};

describe('(R-L5) a PowerShell call that started nothing leaves the workspace unchanged', () => {
  it('(R-L5) PowerShell not found fails the call with workspaceUnchanged', async () => {
    const { outcome, record } = await runFailingPlace(new PowerShellNotFoundError());
    expect(outcome).toMatchObject({ callId: 'c1', kind: 'result', result: { status: 'failed', output: new PowerShellNotFoundError().message, workspaceUnchanged: true } });
    expect(record.ran).toEqual([]);
  });

  it('(R-L5) a place that cannot be built fails the call with workspaceUnchanged', async () => {
    const { outcome, record } = await runFailingPlace(new Error('the place could not be built'));
    expect(outcome).toMatchObject({ callId: 'c1', kind: 'result', result: { status: 'failed', workspaceUnchanged: true } });
    expect(record.ran).toEqual([]);
  });

  it.each(['PENDING', 'UNKNOWN'] as const)('(R-L5) a recovered call from %s whose place cannot be built fails without workspaceUnchanged', async (state) => {
    const { outcome, record } = await runFailingPlace(new Error('the place could not be built'), state);
    expect(outcome).toMatchObject({ callId: 'c1', kind: 'result', result: { status: 'failed' } });
    expect(outcome?.kind === 'result' ? outcome.result.workspaceUnchanged : 'not a result').toBeUndefined();
    expect(record.ran).toEqual([]);
  });
});
