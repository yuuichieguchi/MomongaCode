import { describe, expect, it, vi } from 'vitest';
import { createUnsandboxed } from '@momonga/sandbox';
import type { CommandShell, Sandbox } from '@momonga/sandbox';
import { REAL_PROCESS_TEST_TIMEOUT_MS, TEST_BUILTIN_TOOL_OFFER, TEST_CHILD_UNPROTECTED } from '@momonga/testkit';
import { ToolExecutionError } from '@momonga/tools';
import type { AnyTool, CallOutcome } from '@momonga/tools';
import { bashToolFor } from '../src/builtins/bash.ts';
import type { AutoClassifierRequest, PostToolHookResult, PreToolHookVerdict, ToolHookCall, ToolHooks } from '@momonga/tools';
import { call, makeHarness, toolSetOf } from './harness.ts';
import { policyFor, ruleFor, sessionTmpDirOf } from './helpers.ts';
import { COMMAND, commandSubject, execRecord, execTool, fakeShell, labelledSandbox, powershellTool, repoSubject, slotOf } from './powershell-slot-support.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const ALLOW_RULE = `Bash(${COMMAND})`;

const namedHooks = (matcher: string, verdict: PreToolHookVerdict | undefined, post?: PostToolHookResult) => {
  const pre: ToolHookCall[] = [];
  const postCalls: string[] = [];
  const hooks: ToolHooks = {
    matchesPreToolUse: (toolName) => toolName === matcher,
    preToolUse: async (hookCall) => {
      pre.push(hookCall);
      return verdict;
    },
    postToolUse: async ({ toolName }) => {
      postCalls.push(toolName);
      return post;
    },
    postToolUseFailure: async ({ toolName }) => {
      postCalls.push(toolName);
    },
  };
  return { hooks, pre, post: postCalls };
};

const confinedPlace = () => {
  const powershellShell = fakeShell('powershell-shell');
  const counting = slotOf(labelledSandbox('mxc', 'powershell'), powershellShell);
  return { ...counting, powershellShell, extra: { sandbox: labelledSandbox('none', 'bound'), shell: async () => fakeShell('bound-shell'), powershell: counting.slot } };
};

describe('hooks see the powershell-slot tool by its policy name (㉔B)', () => {
  it('a PreToolUse hook whose matcher is Bash runs with tool name Bash and the input, and its allow answers the ask of the mode (㉔B, PolicyAnswer)', async () => {
    const harness = makeHarness();
    const record = execRecord();
    const { hooks, pre } = namedHooks('Bash', { decision: 'allow' });
    const [outcome] = await harness.executor.runBatch(await harness.input(await toolSetOf(powershellTool(commandSubject(), record)), [call('c1', 'PowerShell', { value: 'v' })], { ...confinedPlace().extra, hooks }));
    expect(pre).toEqual([{ callId: 'c1', toolName: 'Bash', input: { value: 'v' } }]);
    expect(outcome).toMatchObject({ callId: 'c1', kind: 'result', result: { status: 'completed', output: 'PowerShell ran' } });
    expect(record.ran.map((entry) => entry.label)).toEqual(['powershell']);
  });

  it('a Bash-matched hook deny refuses the powershell-slot tool, naming PowerShell when the hook gives no reason (㉔B)', async () => {
    const harness = makeHarness();
    const record = execRecord();
    const { hooks } = namedHooks('Bash', { decision: 'deny' });
    const [outcome] = await harness.executor.runBatch(await harness.input(await toolSetOf(powershellTool(commandSubject(), record)), [call('c1', 'PowerShell')], { ...confinedPlace().extra, hooks, mode: 'bypassPermissions' }));
    expect(outcome).toMatchObject({ kind: 'result', result: { status: 'failed', denial: { source: 'hook', reason: 'a PreToolUse hook denied PowerShell' } } });
    expect(record.ran).toEqual([]);
  });

  it('a Bash-matched hook ask turns an allow rule into a question that is not a person-only one (㉔B, PolicyAnswer)', async () => {
    const harness = makeHarness();
    const record = execRecord();
    const { hooks } = namedHooks('Bash', { decision: 'ask', reason: 'confirm it' });
    const rules = [ruleFor(harness.layout)('allow', ALLOW_RULE)];
    const [outcome] = await harness.executor.runBatch(await harness.input(await toolSetOf(powershellTool(commandSubject(), record)), [call('c1', 'PowerShell')], { ...confinedPlace().extra, hooks, rules }));
    expect(outcome).toMatchObject({ kind: 'needs_approval', decision: { kind: 'ask', source: 'hook', reason: 'confirm it' } });
    expect(outcome?.kind === 'needs_approval' ? outcome.decision.humanOnly : 'not asked').toBeUndefined();
    expect(record.ran).toEqual([]);
  });

  it('a PreToolUse hook whose matcher is PowerShell does not run for the powershell-slot tool (㉔B, ㊱n)', async () => {
    const harness = makeHarness();
    const record = execRecord();
    const { hooks, pre } = namedHooks('PowerShell', { decision: 'allow' });
    const rules = [ruleFor(harness.layout)('allow', ALLOW_RULE)];
    const [outcome] = await harness.executor.runBatch(await harness.input(await toolSetOf(powershellTool(commandSubject(), record)), [call('c1', 'PowerShell')], { ...confinedPlace().extra, hooks, rules }));
    expect(pre).toEqual([]);
    expect(outcome).toMatchObject({ kind: 'result', result: { status: 'completed' } });
  });

  it('PostToolUse gets the tool name Bash for the powershell-slot tool (㉔B)', async () => {
    const harness = makeHarness();
    const record = execRecord();
    const { hooks, post } = namedHooks('Bash', undefined);
    const rules = [ruleFor(harness.layout)('allow', ALLOW_RULE)];
    const [outcome] = await harness.executor.runBatch(await harness.input(await toolSetOf(powershellTool(commandSubject(), record)), [call('c1', 'PowerShell')], { ...confinedPlace().extra, hooks, rules }));
    expect(outcome).toMatchObject({ kind: 'result', result: { status: 'completed' } });
    expect(post).toEqual(['Bash']);
  });

  it('a Bash-matched hook that halts names PowerShell in the message (㉔B)', async () => {
    const harness = makeHarness();
    const record = execRecord();
    const { hooks } = namedHooks('Bash', { halt: { reason: 'stop here' } });
    const [outcome] = await harness.executor.runBatch(await harness.input(await toolSetOf(powershellTool(commandSubject(), record)), [call('c1', 'PowerShell')], { ...confinedPlace().extra, hooks }));
    expect(outcome).toMatchObject({ kind: 'result', result: { status: 'failed', output: 'PowerShell was not run: a PreToolUse hook stopped the run: stop here' } });
    expect(record.ran).toEqual([]);
  });

  it('the auto classifier is asked about the tool actually called, PowerShell (㉔B, ㊱o, PolicyAnswer)', async () => {
    const harness = makeHarness();
    const record = execRecord();
    const requests: AutoClassifierRequest[] = [];
    const classifier = { classify: async (request: AutoClassifierRequest) => (requests.push(request), 'allow' as const) };
    const [outcome] = await harness.executor.runBatch(await harness.input(await toolSetOf(powershellTool(commandSubject(), record)), [call('c1', 'PowerShell')], { ...confinedPlace().extra, mode: 'auto', classifier }));
    expect(requests.map((request) => request.toolName)).toEqual(['PowerShell']);
    expect(outcome).toMatchObject({ kind: 'result', result: { status: 'completed' } });
  });

  it('the Bash tool keeps its own name for hooks (㉔B, unchanged)', async () => {
    const harness = makeHarness();
    const record = execRecord();
    const { hooks, pre, post } = namedHooks('Bash', { decision: 'allow' });
    const [outcome] = await harness.executor.runBatch(await harness.input(await toolSetOf(execTool('Bash', commandSubject(), record)), [call('c1', 'Bash', { value: 'v' })], { sandbox: labelledSandbox('seatbelt', 'bound'), hooks }));
    expect(outcome).toMatchObject({ kind: 'result', result: { status: 'completed' } });
    expect(pre).toEqual([{ callId: 'c1', toolName: 'Bash', input: { value: 'v' } }]);
    expect(post).toEqual(['Bash']);
  });
});

describe('one place per call, resolved once (plan §1, P1)', () => {
  it('resolves the powershell shell once per powershell-slot call and never for a batch without one (P1)', async () => {
    const harness = makeHarness();
    const record = execRecord();
    const place = confinedPlace();
    const rules = [ruleFor(harness.layout)('allow', ALLOW_RULE)];
    const tools = await toolSetOf(powershellTool(commandSubject(), record), execTool('Bash', commandSubject(), record));
    const outcomes = await harness.executor.runBatch(await harness.input(tools, [call('c1', 'PowerShell'), call('c2', 'PowerShell'), call('c3', 'Bash')], { ...place.extra, sandbox: labelledSandbox('seatbelt', 'bound'), rules }));
    expect(outcomes.map((outcome) => (outcome.kind === 'result' ? outcome.result.status : outcome.kind))).toEqual(['completed', 'completed', 'completed']);
    expect(place.asked()).toBe(2);
    expect(record.ran.filter((entry) => entry.label === 'powershell').map((entry) => entry.shell === place.powershellShell)).toEqual([true, true]);
    const bashOnly = confinedPlace();
    await harness.executor.runBatch(await harness.input(tools, [call('c4', 'Bash')], { ...bashOnly.extra, sandbox: labelledSandbox('seatbelt', 'bound'), rules }));
    expect(bashOnly.asked()).toBe(0);
  });

  it('a powershell shell that fails with a ToolExecutionError fails only that call, with exactly its message, and a Bash call of the batch runs (P1)', async () => {
    const harness = makeHarness();
    const record = execRecord();
    const message = 'PowerShell was not found on this computer';
    const failing = slotOf(labelledSandbox('mxc', 'powershell'), async () => {
      throw new ToolExecutionError(message);
    });
    const rules = [ruleFor(harness.layout)('allow', ALLOW_RULE)];
    const tools = await toolSetOf(powershellTool(commandSubject(), record), execTool('Bash', commandSubject(), record));
    const outcomes = await harness.executor.runBatch(await harness.input(tools, [call('c1', 'PowerShell'), call('c2', 'Bash')], { sandbox: labelledSandbox('seatbelt', 'bound'), powershell: failing.slot, rules }));
    expect(outcomes).toMatchObject([
      { callId: 'c1', kind: 'result', result: { status: 'failed', output: message } },
      { callId: 'c2', kind: 'result', result: { status: 'completed', output: 'Bash ran' } },
    ]);
    expect(record.ran.map((entry) => entry.label)).toEqual(['bound']);
  });

  it('the gate probe, the network check and the run of one call use the same place (P1, P4)', async () => {
    const harness = makeHarness();
    const record = execRecord();
    const place = confinedPlace();
    const bound = labelledSandbox('seatbelt', 'bound');
    const rules = [ruleFor(harness.layout)('allow', ALLOW_RULE)];
    const tools = await toolSetOf(powershellTool(commandSubject(), record, { probesGate: true }));
    const [ran] = await harness.executor.runBatch(await harness.input(tools, [call('c1', 'PowerShell')], { ...place.extra, sandbox: bound, rules }));
    expect(ran).toMatchObject({ kind: 'result', result: { status: 'completed' } });
    expect(record.gate).toEqual(['powershell']);
    expect(record.ran.map((entry) => [entry.label, entry.kind, entry.shell === place.powershellShell])).toEqual([['powershell', 'mxc', true]]);
    const hostsRecord = execRecord();
    const hostsTools = await toolSetOf(powershellTool(commandSubject({ hosts: ['registry.example.org'] }), hostsRecord));
    const [refused] = await harness.executor.runBatch(await harness.input(hostsTools, [call('c2', 'PowerShell')], { ...place.extra, sandbox: bound, rules, mode: 'bypassPermissions' }));
    expect(refused).toMatchObject({ kind: 'result', result: { status: 'failed', denial: { source: 'sandbox' } } });
    expect(refused?.kind === 'result' ? refused.result.denial?.reason : '').toContain('the sandbox in use (mxc)');
    expect(hostsRecord.ran).toEqual([]);
  });

  it('a powershell-slot tool in a batch without the powershell slot fails as an internal error and the other calls run (plan §1, P1)', async () => {
    const harness = makeHarness();
    const record = execRecord();
    const rules = [ruleFor(harness.layout)('allow', ALLOW_RULE)];
    const tools = await toolSetOf(powershellTool(commandSubject(), record), execTool('Bash', commandSubject(), record));
    const outcomes = await harness.executor.runBatch(await harness.input(tools, [call('c1', 'PowerShell'), call('c2', 'Bash')], { sandbox: labelledSandbox('seatbelt', 'bound'), rules }));
    expect(outcomes).toMatchObject([
      { callId: 'c1', kind: 'result', result: { status: 'failed', output: 'Internal error in PowerShell: PowerShell runs in the powershell sandbox slot, which this batch does not have' } },
      { callId: 'c2', kind: 'result', result: { status: 'completed', output: 'Bash ran' } },
    ]);
    expect(record.ran.map((entry) => entry.label)).toEqual(['bound']);
  });

  it('a Bash call on the bound slot runs in the bound sandbox with the bound shell (plan §1, BashNeverConfined, unchanged)', async () => {
    const harness = makeHarness();
    const record = execRecord();
    const place = confinedPlace();
    const boundShell = fakeShell('bound-shell');
    const rules = [ruleFor(harness.layout)('allow', ALLOW_RULE)];
    const [outcome] = await harness.executor.runBatch(await harness.input(await toolSetOf(execTool('Bash', commandSubject(), record)), [call('c1', 'Bash')], { ...place.extra, sandbox: labelledSandbox('seatbelt', 'bound'), shell: async () => boundShell, rules }));
    expect(outcome).toMatchObject({ kind: 'result', result: { status: 'completed' } });
    expect(record.ran.map((entry) => [entry.label, entry.kind, entry.shell === boundShell])).toEqual([['bound', 'seatbelt', true]]);
  });
});

describe('beside a powershell slot of mxc, the other tools stay in the bound none sandbox (⑯A ㉕B ㉖B)', () => {
  it('(⑯A) Bash asks the person at every call and runs in the bound none sandbox, never the mxc slot', async () => {
    const harness = makeHarness();
    const record = execRecord();
    const place = confinedPlace();
    const tools = await toolSetOf(execTool('Bash', commandSubject(), record), powershellTool(commandSubject(), record));
    const [first] = await harness.executor.runBatch(await harness.input(tools, [call('c1', 'Bash')], place.extra));
    expect(first).toMatchObject({ kind: 'needs_approval' });
    const subjectDigest = first?.kind === 'needs_approval' ? first.subjectDigest : '';
    const [ran] = await harness.executor.runBatch(await harness.input(tools, [call('c1', 'Bash', {}, { kind: 'allow_once', subjectDigest })], place.extra));
    expect(ran).toMatchObject({ kind: 'result', result: { status: 'completed', output: 'Bash ran' } });
    const [again] = await harness.executor.runBatch(await harness.input(tools, [call('c2', 'Bash')], place.extra));
    expect(again).toMatchObject({ kind: 'needs_approval' });
    expect(record.ran.map((entry) => [entry.label, entry.kind])).toEqual([['bound', 'none']]);
    expect(place.asked()).toBe(0);
  });

  it('(㉕B) a Git operation tool asks the person and runs in the bound none sandbox, never the mxc slot', async () => {
    const harness = makeHarness();
    const record = execRecord();
    const place = confinedPlace();
    const tools = await toolSetOf(execTool('GitCommit', repoSubject(), record));
    const [first] = await harness.executor.runBatch(await harness.input(tools, [call('c1', 'GitCommit')], place.extra));
    expect(first).toMatchObject({ kind: 'needs_approval' });
    const subjectDigest = first?.kind === 'needs_approval' ? first.subjectDigest : '';
    const [ran] = await harness.executor.runBatch(await harness.input(tools, [call('c1', 'GitCommit', {}, { kind: 'allow_once', subjectDigest })], place.extra));
    expect(ran).toMatchObject({ kind: 'result', result: { status: 'completed', output: 'GitCommit ran' } });
    expect(record.ran.map((entry) => [entry.label, entry.kind])).toEqual([['bound', 'none']]);
    expect(place.asked()).toBe(0);
  });

  it('(㉖B) Edit, Write and Grep get the bound none sandbox for their helper programs, never the mxc slot', async () => {
    const harness = makeHarness();
    const record = execRecord();
    const place = confinedPlace();
    const names = ['Edit', 'Write', 'Grep'];
    const tools = await toolSetOf(...names.map((name) => execTool(name, commandSubject(), record)));
    const statuses: string[] = [];
    for (const name of names) {
      const [first] = await harness.executor.runBatch(await harness.input(tools, [call(name, name)], place.extra));
      const approval = first?.kind === 'needs_approval' ? { kind: 'allow_once' as const, subjectDigest: first.subjectDigest } : undefined;
      const [last] = approval === undefined ? [first] : await harness.executor.runBatch(await harness.input(tools, [call(name, name, {}, approval)], place.extra));
      statuses.push(last?.kind === 'result' ? last.result.status : String(last?.kind));
    }
    expect(statuses).toEqual(['completed', 'completed', 'completed']);
    expect(record.ran.map((entry) => [entry.label, entry.kind])).toEqual([['bound', 'none'], ['bound', 'none'], ['bound', 'none']]);
    expect(place.asked()).toBe(0);
  });
});

type Spawned = { readonly by: 'bound' | 'powershell'; readonly argv0: string };

const recordingSandbox = (kind: Sandbox['kind'], by: Spawned['by'], spawned: Spawned[]): Sandbox => {
  const inner = createUnsandboxed({ protection: TEST_CHILD_UNPROTECTED, platform: process.platform, killGraceMs: 200 });
  return {
    kind,
    spawn: (command, policy, signal, descriptors) => {
      const argv0 = command.argv[0] ?? '';
      if (argv0.startsWith('/fake/')) spawned.push({ by, argv0 });
      const argv = argv0.startsWith('/fake/') ? ['/bin/sh', ...command.argv.slice(1)] : command.argv;
      return inner.spawn({ ...command, argv }, policy, signal, descriptors);
    },
  };
};

const markedShell = (argv0: string): CommandShell => ({
  description: argv0,
  argvOf: async (script, _env, positional) => [argv0, '-c', script, ...(positional ?? [])],
  envOf: (env) => ({ ...env }),
  builtins: new Set<string>(),
});

const BUILTIN_ENV = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'C' };

describe('the Bash builtin and its powershell-slot copy spawn in the sandbox BackendFor names (plan §1, BackendFor, BashNeverConfined)', () => {
  const bash = bashToolFor(TEST_BUILTIN_TOOL_OFFER);
  const copy = { ...bash, name: 'PowerShell', policyName: 'Bash', sandboxSlot: 'powershell' } as unknown as AnyTool;
  for (const place of ['mxc', 'none'] as const) {
    for (const [name, expected] of [['Bash', { by: 'bound', argv0: '/fake/bound' }], ['PowerShell', { by: 'powershell', argv0: '/fake/powershell' }]] as const) {
      it(`${name} with powershell place ${place} spawns through the ${expected.by} sandbox with its shell, after a person's approval where one is needed (plan §1, BackendFor)`, async () => {
        const harness = makeHarness();
        const tmpDir = sessionTmpDirOf(harness.layout);
        const spawned: Spawned[] = [];
        const slot = slotOf(recordingSandbox(place, 'powershell', spawned), markedShell('/fake/powershell'));
        const tools = await toolSetOf(bash, copy);
        const extra = {
          env: BUILTIN_ENV,
          tmpDir,
          sandboxPolicy: await policyFor({ layout: harness.layout, tmpDir }),
          sandbox: recordingSandbox('none', 'bound', spawned),
          shell: async () => markedShell('/fake/bound'),
          powershell: slot.slot,
          rules: [ruleFor(harness.layout)('allow', 'Bash(true)')],
        };
        const args = { command: 'true' };
        const [first] = await harness.executor.runBatch(await harness.input(tools, [call('c1', name, args)], extra));
        let last: CallOutcome | undefined = first;
        if (first?.kind === 'needs_approval') [last] = await harness.executor.runBatch(await harness.input(tools, [call('c1', name, args, { kind: 'allow_once', subjectDigest: first.subjectDigest })], extra));
        expect(last).toMatchObject({ kind: 'result', result: { status: 'completed' } });
        expect(spawned).toEqual([expected]);
      });
    }
  }
});
