import { beforeAll, describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS, testPaths } from '@momonga/testkit';
import type { CommandSyntax } from '@momonga/policy';
import type { CommandShell } from '@momonga/sandbox';
import { call, makeHarness, makeTool, toolSetOf } from './harness.ts';
import { BUILTIN_ENV, fakeShellOf, installRealPowerShellGrammar, placeFor, powerShellTool, rulesOf, runOne, verdictOf } from './powershell-call-support.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

beforeAll(async () => {
  await installRealPowerShellGrammar();
});

const subjectContext = (cwd: string) => ({ cwd, workingDirectory: cwd, home: cwd, roots: [cwd], paths: testPaths() });

describe('the PowerShell subject carries the edition of the place shell (plan §2, B4)', () => {
  for (const syntax of ['powershell-core', 'powershell-desktop'] as const satisfies readonly CommandSyntax[]) {
    it(`the subject syntax equals the place shell syntax ${syntax} (plan §2)`, async () => {
      const tool = await powerShellTool();
      const input = { command: 'Get-ChildItem' };
      const context = subjectContext('/work');
      const facts = await tool.gateFacts!(input, context, { signal: new AbortController().signal, env: BUILTIN_ENV, context: { shell: async () => fakeShellOf('/fake/powershell', syntax) } as never });
      expect(tool.subject(input, context, facts)).toMatchObject({ kind: 'command', tool: 'Bash', command: 'Get-ChildItem', syntax });
    });
  }

  it('the gate probe of a powershell-slot call is given the place shell (plan §2)', async () => {
    const harness = makeHarness();
    const place = await placeFor(harness, rulesOf(harness, [['allow', 'Bash(make build)']]));
    const seen: CommandShell[] = [];
    const probe = makeTool('PowerShell', {
      kind: 'execute',
      sideEffect: 'exec',
      subjectKind: 'command',
      policyName: 'Bash',
      sandboxSlot: 'powershell',
      subject: () => ({ kind: 'command', tool: 'Bash', command: 'make build' }),
      gateFacts: async (_input: unknown, _ctx: unknown, gateCall: { context: { shell?: () => Promise<CommandShell> } }) => {
        if (gateCall.context.shell !== undefined) seen.push(await gateCall.context.shell());
        return {};
      },
      execute: async () => ({ status: 'completed', output: 'ran' }),
    } as never);
    const outcome = await runOne(harness, await toolSetOf(probe), 'PowerShell', {}, place.extra);
    expect(outcome).toMatchObject({ kind: 'result', result: { status: 'completed' } });
    expect(seen).toEqual([place.powershellShell]);
  });
});

describe('PowerShell decisions through the real grammar (plan §2, B4)', () => {
  it('an unruled command in the mxc slot runs without asking (plan §2)', async () => {
    const harness = makeHarness();
    const place = await placeFor(harness, []);
    const outcome = await runOne(harness, await toolSetOf(await powerShellTool()), 'PowerShell', { command: 'Get-ChildItem' }, place.extra);
    expect(verdictOf(outcome, place.spawned.length)).toBe('allow');
    expect(place.spawned).toEqual([{ by: 'powershell', cwd: harness.session.cwd }]);
  });

  it('a Bash(Remove-Item:*) deny refuses Remove-Item x (plan §2, ㉔B)', async () => {
    const harness = makeHarness();
    const place = await placeFor(harness, rulesOf(harness, [['deny', 'Bash(Remove-Item:*)']]));
    const outcome = await runOne(harness, await toolSetOf(await powerShellTool()), 'PowerShell', { command: 'Remove-Item x' }, place.extra);
    expect(outcome).toMatchObject({ kind: 'result', result: { status: 'failed', denial: { source: 'rule', reason: 'denied by rule Bash(Remove-Item:*) (user: user-settings)' } } });
    expect(place.spawned).toEqual([]);
  });

  it('an unreadable command, & $x, asks (plan §2)', async () => {
    const harness = makeHarness();
    const place = await placeFor(harness, []);
    const outcome = await runOne(harness, await toolSetOf(await powerShellTool()), 'PowerShell', { command: '& $x' }, place.extra);
    expect(outcome?.kind).toBe('needs_approval');
    expect(place.spawned).toEqual([]);
  });

  it('a powershell-slot call whose place shell has no syntax fails as an internal error that names the missing edition (plan §2)', async () => {
    const harness = makeHarness();
    const place = await placeFor(harness, [], { syntax: 'absent' });
    const outcome = await runOne(harness, await toolSetOf(await powerShellTool()), 'PowerShell', { command: 'Get-ChildItem' }, place.extra);
    expect(outcome).toMatchObject({ kind: 'result', result: { status: 'failed', output: 'Internal error in PowerShell: PowerShell needs a shell that names its PowerShell edition' } });
    expect(outcome?.kind === 'result' ? outcome.result.denial : 'not a result').toBeUndefined();
    expect(place.spawned).toEqual([]);
  });

  for (const [second, reused] of [['powershell-desktop', false], ['powershell-core', true]] as const) {
    it(`an approval under powershell-core ${reused ? 'is used' : 'is not reused'} under ${second} (B4)`, async () => {
      const harness = makeHarness();
      const rules = rulesOf(harness, [['ask', 'Bash']]);
      const tools = await toolSetOf(await powerShellTool());
      const input = { command: 'Get-ChildItem' };
      const core = await placeFor(harness, rules, { syntax: 'powershell-core' });
      const [asked] = await harness.executor.runBatch(await harness.input(tools, [call(`e-${second}-1`, 'PowerShell', input)], core.extra as never));
      expect(asked?.kind).toBe('needs_approval');
      const subjectDigest = asked?.kind === 'needs_approval' ? asked.subjectDigest : '';
      const later = await placeFor(harness, rules, { syntax: second });
      const [outcome] = await harness.executor.runBatch(await harness.input(tools, [call(`e-${second}-2`, 'PowerShell', input, { kind: 'allow_once', subjectDigest })], later.extra as never));
      if (reused) {
        expect(verdictOf(outcome, later.spawned.length)).toBe('allow');
        expect(later.spawned).toEqual([{ by: 'powershell', cwd: harness.session.cwd }]);
      } else {
        expect(outcome?.kind).toBe('needs_approval');
        expect(outcome?.kind === 'needs_approval' ? outcome.subjectDigest : subjectDigest).not.toBe(subjectDigest);
        expect(later.spawned).toEqual([]);
      }
    });
  }
});
