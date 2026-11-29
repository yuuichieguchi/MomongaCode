import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import type { PermissionSubject } from '@momonga/policy';
import type { PreToolHookVerdict, ToolContext, ToolHooks } from '@momonga/tools';
import { bashToolFor } from '../src/builtins/bash.ts';
import { call, expectedDigestOf, makeHarness, makeTool, toolSetOf } from './harness.ts';
import { expectedDigestAt, installRealPowerShellGrammar, placeFor, powerShellTool, projectFolder, rulesOf, runOne, verdictOf } from './powershell-call-support.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

beforeAll(async () => {
  await installRealPowerShellGrammar();
});

const READ_ENV = 'Get-Content .env';

const hooksAnswering = (verdict: PreToolHookVerdict): ToolHooks => ({
  matchesPreToolUse: () => true,
  preToolUse: async () => verdict,
  postToolUse: async () => undefined,
  postToolUseFailure: async () => undefined,
});

describe('the PowerShell call is decided, bound and spawned in one folder (㉙A ㉚B ⑮B ㉗A)', () => {
  for (const shape of ['absent', 'relative', 'absolute'] as const) {
    it(`workdir ${shape}: the folder decide reads from, the folder the digest binds and the spawn folder are the same (㉙A ⑮B ㉗A)`, async () => {
      const harness = makeHarness();
      const folder = shape === 'absent' ? harness.layout.project : projectFolder(harness, 'sub');
      const workdir = shape === 'absent' ? {} : { workdir: shape === 'relative' ? 'sub' : folder };
      const input = { command: READ_ENV, ...workdir };
      const ruleFolder = shape === 'absent' ? '' : '/sub';
      const tool = await powerShellTool();
      const tools = await toolSetOf(tool);

      const denying = await placeFor(harness, rulesOf(harness, [['deny', `Read(${ruleFolder}/.env)`]]));
      const denied = await runOne(harness, tools, 'PowerShell', input, denying.extra);
      expect(verdictOf(denied, denying.spawned.length)).toBe('deny');

      const asking = await placeFor(harness, rulesOf(harness, [['ask', 'Bash']]));
      const asked = await runOne(harness, tools, 'PowerShell', input, asking.extra);
      expect(asked?.kind).toBe('needs_approval');
      const digest = asked?.kind === 'needs_approval' ? asked.subjectDigest : '';
      expect(digest).toBe(await expectedDigestAt(tool, input, harness, asking.powershellShell, folder));

      const running = await placeFor(harness, []);
      const ran = await runOne(harness, tools, 'PowerShell', input, running.extra);
      expect(verdictOf(ran, running.spawned.length)).toBe('allow');
      expect(running.spawned).toEqual([{ by: 'powershell', cwd: folder }]);
    });
  }

  it('workdir sub with Get-Content .env is denied by a deny Read(sub/.env) (⑮B ㉗A ㉙A)', async () => {
    const harness = makeHarness();
    projectFolder(harness, 'sub');
    const tools = await toolSetOf(await powerShellTool());
    const place = await placeFor(harness, rulesOf(harness, [['deny', 'Read(sub/.env)']]));
    const outcome = await runOne(harness, tools, 'PowerShell', { command: READ_ENV, workdir: 'sub' }, place.extra);
    expect(outcome).toMatchObject({ kind: 'result', result: { status: 'failed', denial: { source: 'rule' } } });
    expect(place.spawned).toEqual([]);
  });

  it('workdir sub with Get-Content .env is not hit by a deny for the session folder .env only (⑮B ㉗A ㉙A)', async () => {
    const harness = makeHarness();
    const folder = projectFolder(harness, 'sub');
    const tools = await toolSetOf(await powerShellTool());
    const place = await placeFor(harness, rulesOf(harness, [['deny', 'Read(/.env)']]));
    const outcome = await runOne(harness, tools, 'PowerShell', { command: READ_ENV, workdir: 'sub' }, place.extra);
    expect(verdictOf(outcome, place.spawned.length)).toBe('allow');
    expect(place.spawned).toEqual([{ by: 'powershell', cwd: folder }]);
  });

  it('an approval given for workdir a does not apply to the same call with workdir b: the digest differs (㉙A)', async () => {
    const harness = makeHarness();
    projectFolder(harness, 'a');
    projectFolder(harness, 'b');
    const tools = await toolSetOf(await powerShellTool());
    const place = await placeFor(harness, rulesOf(harness, [['ask', 'Bash']]));
    const forA = { command: READ_ENV, workdir: 'a' };
    const forB = { command: READ_ENV, workdir: 'b' };
    const [first] = await harness.executor.runBatch(await harness.input(tools, [call('c1', 'PowerShell', forA)], place.extra as never));
    expect(first?.kind).toBe('needs_approval');
    const digestA = first?.kind === 'needs_approval' ? first.subjectDigest : '';
    const [other] = await harness.executor.runBatch(await harness.input(tools, [call('c2', 'PowerShell', forB)], place.extra as never));
    expect(other?.kind).toBe('needs_approval');
    expect(other?.kind === 'needs_approval' ? other.subjectDigest : digestA).not.toBe(digestA);
    const [reused] = await harness.executor.runBatch(await harness.input(tools, [call('c3', 'PowerShell', forB, { kind: 'allow_once', subjectDigest: digestA })], place.extra as never));
    expect(reused?.kind === 'result' && reused.result.status === 'completed').toBe(false);
    expect(place.spawned).toEqual([]);
  });

  it('a missing workdir folder: the call is spawned there and the spawn error is returned (㉚B)', async () => {
    const harness = makeHarness();
    const missing = projectFolder(harness, 'missing', false);
    const tools = await toolSetOf(await powerShellTool());
    const place = await placeFor(harness, []);
    const outcome = await runOne(harness, tools, 'PowerShell', { command: 'Get-ChildItem', workdir: 'missing' }, place.extra);
    expect(place.spawned).toEqual([{ by: 'powershell', cwd: missing }]);
    expect(outcome).toMatchObject({ kind: 'result', result: { status: 'failed' } });
    expect(outcome?.kind === 'result' ? outcome.result.denial : 'not a result').toBeUndefined();
  });
});

describe('an unresolvable workdir under an ask is asked and then returns the launch error (㉚B)', () => {
  const slots = [
    ['none', [] as const, { powershellKind: 'none' }],
    ['mxc', [['ask', 'Bash']] as const, {}],
  ] as const;
  for (const [slotName, specs, options] of slots) {
    for (const workdir of ['missing', 'notes.txt/sub']) {
      it(`${slotName} slot, workdir ${workdir}: needs approval, then the approved call is spawned there and fails (㉚B)`, async () => {
        const harness = makeHarness();
        fs.writeFileSync(path.join(harness.layout.project, 'notes.txt'), 'notes');
        const folder = path.join(harness.layout.project, workdir);
        const tools = await toolSetOf(await powerShellTool());
        const place = await placeFor(harness, rulesOf(harness, specs), options);
        const input = { command: 'Get-ChildItem', workdir };
        const [asked] = await harness.executor.runBatch(await harness.input(tools, [call(`u-${slotName}-${workdir}-1`, 'PowerShell', input)], place.extra as never));
        expect(asked?.kind).toBe('needs_approval');
        expect(place.spawned).toEqual([]);
        const subjectDigest = asked?.kind === 'needs_approval' ? asked.subjectDigest : '';
        const [ran] = await harness.executor.runBatch(await harness.input(tools, [call(`u-${slotName}-${workdir}-2`, 'PowerShell', input, { kind: 'allow_once', subjectDigest })], place.extra as never));
        expect(place.spawned).toEqual([{ by: 'powershell', cwd: folder }]);
        expect(ran).toMatchObject({ kind: 'result', result: { status: 'failed' } });
      });
    }
  }
});

describe('a PreToolUse hook that rewrites workdir moves the decision, the digest and the spawn together (B3, ㉙A)', () => {
  const original = { command: READ_ENV, workdir: 'a' };
  const rewritten = { command: READ_ENV, workdir: 'b' };

  it('a deny Read(b/.env) refuses the call rewritten to workdir b, and does not refuse workdir a without the hook (B3, ㉙A)', async () => {
    const harness = makeHarness();
    projectFolder(harness, 'a');
    projectFolder(harness, 'b');
    const tools = await toolSetOf(await powerShellTool());
    const rules = rulesOf(harness, [['deny', 'Read(b/.env)']]);
    const hooked = await placeFor(harness, rules);
    const [denied] = await harness.executor.runBatch(await harness.input(tools, [call('h-deny-1', 'PowerShell', original)], { ...hooked.extra, hooks: hooksAnswering({ updatedInput: rewritten }) } as never));
    expect(denied).toMatchObject({ kind: 'result', result: { status: 'failed', denial: { source: 'rule' } } });
    expect(hooked.spawned).toEqual([]);
    const plain = await placeFor(harness, rules);
    const [ran] = await harness.executor.runBatch(await harness.input(tools, [call('h-deny-2', 'PowerShell', original)], plain.extra as never));
    expect(verdictOf(ran, plain.spawned.length)).toBe('allow');
  });

  it('under ask Bash the digest binds the rewritten folder b, not a (B3, ㉙A)', async () => {
    const harness = makeHarness();
    const folderA = projectFolder(harness, 'a');
    const folderB = projectFolder(harness, 'b');
    const tool = await powerShellTool();
    const tools = await toolSetOf(tool);
    const place = await placeFor(harness, rulesOf(harness, [['ask', 'Bash']]));
    const [asked] = await harness.executor.runBatch(await harness.input(tools, [call('h-ask-1', 'PowerShell', original)], { ...place.extra, hooks: hooksAnswering({ updatedInput: rewritten }) } as never));
    expect(asked?.kind).toBe('needs_approval');
    const digest = asked?.kind === 'needs_approval' ? asked.subjectDigest : '';
    expect(digest).toBe(await expectedDigestAt(tool, rewritten, harness, place.powershellShell, folderB));
    expect(digest).not.toBe(await expectedDigestAt(tool, original, harness, place.powershellShell, folderA));
    expect(place.spawned).toEqual([]);
  });

  it('an allowed call rewritten to workdir b is spawned in b (B3, ㉙A)', async () => {
    const harness = makeHarness();
    projectFolder(harness, 'a');
    const folderB = projectFolder(harness, 'b');
    const tools = await toolSetOf(await powerShellTool());
    const place = await placeFor(harness, []);
    const [ran] = await harness.executor.runBatch(await harness.input(tools, [call('h-run-1', 'PowerShell', original)], { ...place.extra, hooks: hooksAnswering({ updatedInput: rewritten }) } as never));
    expect(verdictOf(ran, place.spawned.length)).toBe('allow');
    expect(place.spawned).toEqual([{ by: 'powershell', cwd: folderB }]);
  });
});

describe('the executor takes the decision folder from the command subject (㉙A, plan §2)', () => {
  const folderTool = (subject: PermissionSubject, seen: (string | undefined)[]) =>
    makeTool('Folder', {
      kind: 'execute',
      sideEffect: 'exec',
      subjectKind: 'command',
      subject: () => subject,
      execute: async (_input: unknown, ctx: ToolContext) => {
        seen.push(ctx.decidedCwd);
        return { status: 'completed', output: 'ran' };
      },
    } as never);

  it('a command subject with cwd sub: decide resolves .env in sub, and ToolContext.decidedCwd is sub (㉙A)', async () => {
    const harness = makeHarness();
    const folder = projectFolder(harness, 'sub');
    const seen: (string | undefined)[] = [];
    const tools = await toolSetOf(folderTool({ kind: 'command', tool: 'Bash', command: 'cat .env', cwd: folder }, seen));
    const [denied] = await harness.executor.runBatch(await harness.input(tools, [call('c1', 'Folder')], { rules: rulesOf(harness, [['deny', 'Read(/sub/.env)']]) }));
    expect(denied).toMatchObject({ kind: 'result', result: { status: 'failed', denial: { source: 'rule' } } });
    const [ran] = await harness.executor.runBatch(await harness.input(tools, [call('c2', 'Folder')], { rules: rulesOf(harness, [['deny', 'Read(/.env)'], ['allow', 'Bash(cat .env)']]) }));
    expect(ran).toMatchObject({ kind: 'result', result: { status: 'completed' } });
    expect(seen).toEqual([folder]);
  });

  it('a command subject without cwd: ToolContext.decidedCwd is the session cwd (㉙A)', async () => {
    const harness = makeHarness();
    const seen: (string | undefined)[] = [];
    const tools = await toolSetOf(folderTool({ kind: 'command', tool: 'Bash', command: 'cat .env' }, seen));
    const [ran] = await harness.executor.runBatch(await harness.input(tools, [call('c1', 'Folder')], { rules: rulesOf(harness, [['allow', 'Bash(cat .env)']]) }));
    expect(ran).toMatchObject({ kind: 'result', result: { status: 'completed' } });
    expect(seen).toEqual([harness.session.cwd]);
  });
});

describe('Bash calls keep the session cwd (㉙A, unchanged)', () => {
  it('Bash reads a relative path from the session cwd, binds the session cwd in its digest and spawns there (unchanged)', async () => {
    const harness = makeHarness();
    projectFolder(harness, 'sub');
    const bash = bashToolFor({ sandbox: 'none', sandboxNetwork: 'ask', shell: { description: '/fake/bound' } });
    const tools = await toolSetOf(bash);
    const denying = await placeFor(harness, rulesOf(harness, [['deny', 'Read(/.env)']]));
    expect(verdictOf(await runOne(harness, tools, 'Bash', { command: 'cat .env' }, denying.extra), denying.spawned.length)).toBe('deny');
    expect(verdictOf(await runOne(harness, tools, 'Bash', { command: 'cat sub/.env' }, denying.extra), denying.spawned.length)).toBe('ask');
    const subRule = await placeFor(harness, rulesOf(harness, [['deny', 'Read(sub/.env)']]));
    expect(verdictOf(await runOne(harness, tools, 'Bash', { command: 'cat sub/.env' }, subRule.extra), subRule.spawned.length)).toBe('deny');
    const subDeny = await placeFor(harness, rulesOf(harness, [['deny', 'Read(/sub/.env)']]));
    const asked = await runOne(harness, tools, 'Bash', { command: 'cat .env' }, subDeny.extra);
    expect(asked?.kind).toBe('needs_approval');
    expect(asked?.kind === 'needs_approval' ? asked.subjectDigest : '').toBe(await expectedDigestOf(bash, { command: 'cat .env' }, harness));
    const running = await placeFor(harness, rulesOf(harness, [['allow', 'Bash(cat .env)']]));
    const first = await runOne(harness, tools, 'Bash', { command: 'cat .env' }, running.extra);
    if (first?.kind === 'needs_approval') await harness.executor.runBatch(await harness.input(tools, [call('c2', 'Bash', { command: 'cat .env' }, { kind: 'allow_once', subjectDigest: first.subjectDigest })], running.extra as never));
    expect(running.spawned).toEqual([{ by: 'bound', cwd: harness.session.cwd }]);
    expect(path.isAbsolute(harness.session.cwd)).toBe(true);
  });
});
