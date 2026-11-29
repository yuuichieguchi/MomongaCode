import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { GroupContainmentError, ruleEnforcementOf } from '@momonga/foundation';
import { MxcFailureError, SandboxPolicyError, mxcFailureOf } from '@momonga/sandbox';
import type { Sandbox, SandboxExit, SandboxedProcess } from '@momonga/sandbox';
import type { PermissionMode } from '@momonga/protocol';
import type { AnyTool, AutoClassifier, CallOutcome, ToolHooks } from '@momonga/tools';
import { SOURCE_SCAN_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { call, makeHarness, toolSetOf } from '../packages/tools/test/harness.ts';
import { ruleFor } from '../packages/tools/test/helpers.ts';
import { COMMAND, commandSubject, execRecord, execTool, fakeShell, labelledSandbox, powershellTool, repoSubject, slotOf } from '../packages/tools/test/powershell-slot-support.ts';
import type { ExecRecord } from '../packages/tools/test/powershell-slot-support.ts';
import { installRealPowerShellGrammar, placeFor, powerShellTool, rulesOf } from '../packages/tools/test/powershell-call-support.ts';
import { ABSENT_ANSWER, FAKE_EXECUTOR, NO_FEATURE, USABLE_ANSWER, failureOf, mxcProbeOnceOf, mxcRefusalText, recordingRunner, windowsHost } from '../packages/runtime/test/process/windows-sandbox-host.ts';

vi.setConfig({ testTimeout: SOURCE_SCAN_TEST_TIMEOUT_MS });

const root = path.resolve(import.meta.dirname, '..');
const spec = fs.readFileSync(path.join(root, 'specs', 'tla', 'WindowsSandbox.tla'), 'utf8');

const definitionOf = (name: string): string => {
  const start = spec.search(new RegExp(`^${name}(\\([^)]*\\))? ==`, 'm'));
  if (start === -1) throw new Error(`${name} is not defined in WindowsSandbox.tla`);
  const end = spec.indexOf('\n\n', start);
  return spec.slice(start, end === -1 ? undefined : end);
};

type ModelTool = 'bash' | 'pwsh';
type Backend = 'mxc' | 'none';
type ModelKind = 'deny' | 'hosts' | 'ask' | 'allow';

const backendFor = (tool: ModelTool, runtimeSandbox: Backend): Backend => (tool === 'pwsh' && runtimeSandbox === 'mxc' ? 'mxc' : 'none');
const needsAnswer = (backend: Backend, kind: ModelKind): boolean => backend === 'none' || kind === 'ask';
const policyMayAnswer = (backend: Backend): boolean => backend === 'mxc';
const refusedAtAdmission = (kind: ModelKind): boolean => kind === 'deny' || kind === 'hosts';

type CaseTool = { readonly label: string; readonly model: ModelTool; readonly repo: boolean };
const TOOLS: readonly CaseTool[] = [
  { label: 'the bound-slot Bash tool', model: 'bash', repo: false },
  { label: 'a bound-slot repo-kind git tool', model: 'bash', repo: true },
  { label: 'the powershell-slot tool', model: 'pwsh', repo: false },
];

type Decision = 'deny rule' | 'named hosts' | 'ask rule' | 'unruled ask of the mode' | 'allow rule';
const DECISIONS: readonly Decision[] = ['deny rule', 'named hosts', 'ask rule', 'unruled ask of the mode', 'allow rule'];
const modelKindOf = (decision: Decision): ModelKind => (decision === 'deny rule' ? 'deny' : decision === 'named hosts' ? 'hosts' : decision === 'allow rule' ? 'allow' : 'ask');

const MODES: readonly PermissionMode[] = ['manual', 'auto', 'bypassPermissions'];
const HOOKS = ['no hook', 'a PreToolUse hook that allows'] as const;
type Hook = (typeof HOOKS)[number];

type Expected = 'refused' | 'asks a person only' | 'asks, a policy may answer' | 'runs unasked';

const policyAnswers = (decision: Decision, mode: PermissionMode, hook: Hook): boolean => {
  if (mode === 'bypassPermissions') return true;
  if (decision === 'ask rule') return false;
  return mode === 'auto' || hook === 'a PreToolUse hook that allows';
};

const expectedOf = (backend: Backend, decision: Decision, mode: PermissionMode, hook: Hook): Expected => {
  const kind = modelKindOf(decision);
  if (refusedAtAdmission(kind)) return 'refused';
  if (!needsAnswer(backend, kind)) return 'runs unasked';
  if (!policyMayAnswer(backend)) return 'asks a person only';
  return policyAnswers(decision, mode, hook) ? 'runs unasked' : 'asks, a policy may answer';
};

const observedOf = (outcome: CallOutcome | undefined, record: ExecRecord): Expected | string => {
  if (outcome?.kind === 'result' && outcome.result.denial !== undefined && record.ran.length === 0) return 'refused';
  if (outcome?.kind === 'needs_approval' && record.ran.length === 0) return outcome.decision.humanOnly === true ? 'asks a person only' : 'asks, a policy may answer';
  if (outcome?.kind === 'result' && outcome.result.status === 'completed' && record.ran.length === 1) return 'runs unasked';
  return `unexpected ${JSON.stringify(outcome)} with ${record.ran.length} runs`;
};

const allowingClassifier: AutoClassifier = { classify: async () => 'allow' };

const allowingHooks = (): ToolHooks => ({
  matchesPreToolUse: () => true,
  preToolUse: async () => ({ decision: 'allow', reason: 'the hook allows it' }),
  postToolUse: async () => undefined,
  postToolUseFailure: async () => undefined,
});

const rulesFor = (decision: Decision, harness: ReturnType<typeof makeHarness>, repo: boolean) => {
  const rule = ruleFor(harness.layout);
  const text = repo ? 'GitCommit' : `Bash(${COMMAND})`;
  if (decision === 'deny rule') return [rule('deny', text)];
  if (decision === 'ask rule') return [rule('ask', text)];
  if (decision === 'allow rule') return [rule('allow', text)];
  return [];
};

const toolFor = (tool: CaseTool, decision: Decision, record: ExecRecord): AnyTool => {
  const subject = tool.repo ? repoSubject() : commandSubject(decision === 'named hosts' ? { hosts: ['registry.example.org'] } : undefined);
  if (tool.model === 'pwsh') return powershellTool(subject, record);
  return execTool(tool.repo ? 'GitCommit' : 'Bash', subject, record);
};

const streamOf = (chunks: readonly string[]): AsyncIterable<Uint8Array> => ({
  async *[Symbol.asyncIterator]() {
    for (const chunk of chunks) yield Buffer.from(chunk);
  },
});

const MXC_ENVELOPE = JSON.stringify({ error: { code: 'policy_validation', message: 'the request names a path that is not absolute' } });

const failedLaunchChild = (): SandboxedProcess =>
  ({
    pid: 999_983,
    pgid: 999_983,
    stdout: streamOf([]),
    stderr: streamOf([`${MXC_ENVELOPE}\n`]),
    exited: Promise.resolve({ code: 1, signal: null, stop: 'confirmed' }),
    rebind: () => undefined,
    launchFailureOf: (exit: SandboxExit, stderrTail: string) => {
      const failure = mxcFailureOf(exit, stderrTail);
      return failure === undefined ? undefined : new MxcFailureError(failure);
    },
  }) as SandboxedProcess;

const NOT_RUN_CASES: readonly (readonly [string, () => SandboxedProcess, string])[] = [
  [
    'spawn throws a GroupContainmentError for pin-unavailable (mxc without pins)',
    () => {
      throw new GroupContainmentError({ reason: 'pin-unavailable', systemError: 5, pin: 'C:\\repo\\.git' });
    },
    'the command was not started: C:\\repo\\.git could not be opened to keep it in place while the command runs (Windows error 5: access was refused)',
  ],
  [
    'spawn throws a SandboxPolicyError',
    () => {
      throw new SandboxPolicyError('mxc_paths_conflict', 'the Windows sandbox cannot both grant and deny C:\\repo\\out, so the command was not started');
    },
    'the Windows sandbox cannot both grant and deny C:\\repo\\out, so the command was not started',
  ],
];

describe('WindowsSandbox.tla and the executor agree', () => {
  it('the model defines BackendFor, NeedsAnswer, the PolicyAnswer guard and the Admit refusals this test encodes (BackendFor, NeedsAnswer, PolicyAnswer, Admit)', () => {
    expect(definitionOf('BackendFor')).toBe('BackendFor(c, s) == IF tool[c] = "pwsh" /\\ s = "mxc" THEN "mxc" ELSE "none"');
    expect(definitionOf('NeedsAnswer')).toBe('NeedsAnswer(c, b) == b = "none" \\/ kind[c] = "ask"');
    expect(definitionOf('PolicyAnswer')).toContain('/\\ backend[c] = "mxc"');
    expect(definitionOf('Admit')).toContain('IF kind[c] \\in {"deny", "hosts"}');
    expect(definitionOf('Admit')).toContain('ELSE IF NeedsAnswer(c, b)');
  });

  for (const tool of TOOLS) {
    for (const place of ['mxc', 'none'] as const) {
      for (const decision of DECISIONS) {
        if (tool.repo && decision === 'named hosts') continue;
        it(`${tool.label}, powershell place ${place}, ${decision}: the outcome is the model's and a person's approval runs it in the sandbox BackendFor names (BackendFor, UnconfinedRequiresHuman, FreeConfinedRunsUnasked, PolicyAnswer, NamedHostsNeverRun, BashNeverConfined; plan §1)`, async () => {
          const mismatches: string[] = [];
          const backend = backendFor(tool.model, place);
          const expectedLabel = tool.model === 'pwsh' ? 'powershell' : 'bound';
          for (const mode of MODES) {
            for (const hook of HOOKS) {
              const harness = makeHarness();
              const record = execRecord();
              const bound = labelledSandbox('none', 'bound');
              const powershellShell = fakeShell('powershell-shell');
              const { slot } = slotOf(labelledSandbox(place, 'powershell'), powershellShell);
              const tools = await toolSetOf(toolFor(tool, decision, record));
              const name = tool.model === 'pwsh' ? 'PowerShell' : tool.repo ? 'GitCommit' : 'Bash';
              const extra = {
                mode,
                rules: rulesFor(decision, harness, tool.repo),
                sandbox: bound,
                shell: async () => fakeShell('bound-shell'),
                powershell: slot,
                ...(mode === 'auto' ? { classifier: allowingClassifier } : {}),
                ...(hook === 'no hook' ? {} : { hooks: allowingHooks() }),
              };
              const cell = `${mode}, ${hook}`;
              const [first] = await harness.executor.runBatch(await harness.input(tools, [call('c1', name)], extra));
              const expected = expectedOf(backend, decision, mode, hook);
              const observed = observedOf(first, record);
              if (observed !== expected) mismatches.push(`${cell}: expected ${expected}, observed ${observed}`);
              if (expected === 'asks a person only' || expected === 'asks, a policy may answer') {
                if (first?.kind !== 'needs_approval') continue;
                const [approved] = await harness.executor.runBatch(await harness.input(tools, [call('c1', name, {}, { kind: 'allow_once', subjectDigest: first.subjectDigest })], extra));
                if (approved?.kind !== 'result' || approved.result.status !== 'completed') mismatches.push(`${cell}: the approved call did not complete: ${JSON.stringify(approved)}`);
              }
              if (expected === 'refused') continue;
              const ran = record.ran.at(-1);
              if (ran === undefined) {
                mismatches.push(`${cell}: the call never ran`);
                continue;
              }
              if (ran.label !== expectedLabel || ran.kind !== backend) mismatches.push(`${cell}: ran in the ${ran.label} sandbox of kind ${ran.kind}, expected the ${expectedLabel} sandbox of kind ${backend}`);
              if ((ran.shell === powershellShell) !== (tool.model === 'pwsh')) mismatches.push(`${cell}: ran with the wrong shell (${ran.shell.description})`);
            }
          }
          expect(mismatches).toEqual([]);
        });
      }
    }
  }

  it('executor.ts reads batch.sandbox, batch.shell and batch.powershell only inside placeOf, and never compares a tool name to PowerShell (plan §1, H1, H2)', () => {
    const source = fs.readFileSync(path.join(root, 'packages', 'tools', 'src', 'executor.ts'), 'utf8');
    const lines = source.split('\n');
    const first = lines.findIndex((line) => /\b(const placeOf\s*=|function placeOf\s*\()/.test(line));
    expect(first).toBeGreaterThan(-1);
    const indent = /^\s*/.exec(lines[first] ?? '')?.[0] ?? '';
    const after = lines.findIndex((line, index) => index > first && line.trim() !== '' && /^\s*/.exec(line)?.[0] === indent && !/^\s*[)}\]]/.test(line));
    const last = after === -1 ? lines.length : after;
    const body = lines.slice(first, last).join('\n');
    const outside = [...lines.slice(0, first), ...lines.slice(last)].join('\n');
    expect(body).toContain('batch.powershell');
    expect(body).toContain('sandboxSlot');
    const reads = outside.split('\n').filter((line) => /\bbatch\.(sandbox|shell|powershell)\b/.test(line));
    expect(reads).toEqual([]);
    expect(source).not.toMatch(/['"]PowerShell['"]/);
  });

  it('tool.policyName is read only inside policyNameOf, which falls back to the tool name (㉔B, H3)', () => {
    const visibleTools = fs.readFileSync(path.join(root, 'packages', 'policy', 'src', 'visible-tools.ts'), 'utf8');
    const definition = /export const policyNameOf = \([^)]*\)[^=]*=>\s*([^;\n]+)/.exec(visibleTools);
    const types = fs.readFileSync(path.join(root, 'packages', 'tools', 'src', 'types.ts'), 'utf8');
    expect(types).toContain("export { policyNameOf } from '@momonga/policy';");
    expect(types).not.toMatch(/export const policyNameOf\b/);
    expect(definition?.[1]?.trim()).toBe('tool.policyName ?? tool.name');
    const readers: string[] = [];
    const walk = (directory: string): void => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== 'node_modules') walk(full);
        } else if (entry.name.endsWith('.ts')) {
          fs.readFileSync(full, 'utf8')
            .split('\n')
            .forEach((line, index) => {
              if (/\.policyName\b/.test(line) && !/export const policyNameOf/.test(line)) readers.push(`${path.relative(root, full)}:${index + 1}`);
            });
        }
      }
    };
    for (const pkg of fs.readdirSync(path.join(root, 'packages'))) {
      const src = path.join(root, 'packages', pkg, 'src');
      if (fs.existsSync(src)) walk(src);
    }
    expect(readers).toEqual([]);
  });

  it('Launch has the two notRun branches and TerminalFailuresNeverRun keeps notRun calls unstarted (WindowsSandbox.tla notRun)', () => {
    const launch = definitionOf('Launch');
    expect(launch).toContain('\\/ /\\ backend[c] = "mxc" /\\ ~pinsHeld[c]\n          /\\ phase\' = Set(phase, c, "notRun")\n          /\\ UNCHANGED <<started, groupAlive, pinsHeld>>');
    expect(launch).toContain('\\/ /\\ CanStart(c)\n          /\\ phase\' = Set(phase, c, "notRun")\n          /\\ pinsHeld\' = Set(pinsHeld, c, FALSE)\n          /\\ UNCHANGED <<started, groupAlive>>');
    expect(definitionOf('TerminalFailuresNeverRun')).toContain('/\\ phase[c] \\in {"refused", "rejected", "notRun"} => ~started[c]');
  });

  for (const [label, spawn, message] of NOT_RUN_CASES) {
    it(`the powershell-slot tool in the mxc place, allowed, whose ${label}: failed with exactly the message, the workspace unchanged, and no run reported (WindowsSandbox.tla notRun)`, async () => {
      await installRealPowerShellGrammar();
      const harness = makeHarness();
      const place = await placeFor(harness, rulesOf(harness, [['allow', 'Bash']]));
      let spawned = 0;
      const sandbox: Sandbox = {
        kind: 'mxc',
        spawn: async () => {
          spawned += 1;
          return spawn();
        },
      };
      const tools = await toolSetOf(await powerShellTool());
      const extra = { ...place.extra, powershell: slotOf(sandbox, place.powershellShell).slot };
      const [outcome] = await harness.executor.runBatch(await harness.input(tools, [call(`not-run-${NOT_RUN_CASES.findIndex(([name]) => name === label)}`, 'PowerShell', { command: 'Get-ChildItem' })], extra as never));
      expect(spawned).toBe(1);
      expect(outcome?.kind).toBe('result');
      const result = outcome?.kind === 'result' ? outcome.result : undefined;
      expect({ status: result?.status, output: result?.output, workspaceUnchanged: result?.workspaceUnchanged, exitCode: result?.exitCode }).toEqual({ status: 'failed', output: message, workspaceUnchanged: true, exitCode: undefined });
    });
  }

  it('the powershell-slot tool in the mxc place, allowed, whose child exits 1 with a policy_validation envelope and launchFailureOf: the executor cannot observe that the command did not start, so it ends as a failed run with the sentence as the last line (WindowsSandbox.tla notRun; security amendment)', async () => {
    await installRealPowerShellGrammar();
    const harness = makeHarness();
    const place = await placeFor(harness, rulesOf(harness, [['allow', 'Bash']]));
    let spawned = 0;
    const sandbox: Sandbox = {
      kind: 'mxc',
      spawn: async () => {
        spawned += 1;
        return failedLaunchChild();
      },
    };
    const tools = await toolSetOf(await powerShellTool());
    const extra = { ...place.extra, powershell: slotOf(sandbox, place.powershellShell).slot };
    const [outcome] = await harness.executor.runBatch(await harness.input(tools, [call('failed-run-envelope', 'PowerShell', { command: 'Get-ChildItem' })], extra as never));
    expect(spawned).toBe(1);
    expect(outcome?.kind).toBe('result');
    const result = outcome?.kind === 'result' ? outcome.result : undefined;
    expect({ status: result?.status, output: result?.output, workspaceUnchanged: result?.workspaceUnchanged, exitCode: result?.exitCode }).toEqual({
      status: 'failed',
      output: `${MXC_ENVELOPE}\n[exit code 1]\nthe Windows sandbox (MXC) failed with policy_validation: the request names a path that is not absolute, so the command was not started`,
      workspaceUnchanged: undefined,
      exitCode: 1,
    });
  });

  it('one ruleEnforcement per binding serves the powershell slot: mxc and none enforce file rules alike (P8)', () => {
    expect(ruleEnforcementOf('mxc')).toBe(ruleEnforcementOf('none'));
  });
});

type ModelSetting = 'unset' | 'none' | 'mxc';

const runtimeStarted = (setting: ModelSetting, usable: boolean): boolean => !(setting === 'mxc' && !usable);
const runtimeSandbox = (setting: ModelSetting, usable: boolean): Backend => (setting !== 'none' && usable ? 'mxc' : 'none');

describe('WindowsSandbox.tla and the runtime start agree (H3)', () => {
  it('(unchanged) the model defines RuntimeStarted and RuntimeSandbox as this test encodes them (RuntimeStarted, RuntimeSandbox)', () => {
    expect(definitionOf('RuntimeStarted')).toBe('RuntimeStarted == ~(setting = "mxc" /\\ ~usable)');
    expect(definitionOf('RuntimeSandbox')).toBe('RuntimeSandbox ==\n    IF setting # "none" /\\ usable THEN "mxc" ELSE "none"');
  });

  for (const setting of ['unset', 'none', 'mxc'] as const) {
    for (const usable of [true, false]) {
      it(`setting ${setting}, probe ${usable ? 'usable' : 'not usable'}: the start is refused exactly when RuntimeStarted is false; otherwise the bound kind is none and the powershell slot kind is RuntimeSandbox (RuntimeStarted, RuntimeSandbox, BashNeverConfined, ExplicitMxcNeverInUnusableRuntime, DefaultUnconfinedOnlyWhenUnusable, ExplicitNoneNeverConfined)`, async () => {
        const { run } = recordingRunner(() => (usable ? USABLE_ANSWER : ABSENT_ANSWER));
        const host = await windowsHost({ mxcProbe: await mxcProbeOnceOf({ executable: async () => () => FAKE_EXECUTOR, signal: new AbortController().signal, run }) });
        const deriving = host.sandboxOf(setting === 'mxc' ? 'mxc' : 'none', new AbortController().signal, setting !== 'unset');
        if (!runtimeStarted(setting, usable)) {
          expect(((await failureOf(deriving)) as Error).message).toBe(mxcRefusalText(NO_FEATURE, host.paths.settingsFile));
          return;
        }
        const parts = await deriving;
        expect({ bound: parts.sandbox.kind, powershell: parts.powershell?.sandbox.kind }).toEqual({ bound: 'none', powershell: runtimeSandbox(setting, usable) });
      });
    }
  }
});
