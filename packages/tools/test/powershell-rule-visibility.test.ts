import { beforeAll, describe, expect, it, vi } from 'vitest';
import { parseRule } from '@momonga/policy';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { createToolRegistry, policyNameOf as toolsPolicyNameOf } from '@momonga/tools';
import type { AnyTool, ToolSet } from '@momonga/tools';
import { bashToolFor } from '../src/builtins/bash.ts';
import { call, makeHarness, makeTool, toolSetOf } from './harness.ts';
import type { Harness } from './harness.ts';
import { installRealPowerShellGrammar, placeFor, powerShellTool, rulesOf, runOne, verdictOf } from './powershell-call-support.ts';
import type { Verdict } from './powershell-call-support.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

beforeAll(async () => {
  await installRealPowerShellGrammar();
});

type ToolName = 'Bash' | 'PowerShell';

type RuleRow = { readonly label: string; readonly specs: readonly (readonly ['deny' | 'ask' | 'allow', string])[] };

const RULES: readonly RuleRow[] = [
  { label: 'none', specs: [] },
  { label: 'deny Bash', specs: [['deny', 'Bash']] },
  { label: 'deny PowerShell', specs: [['deny', 'PowerShell']] },
  { label: 'ask Bash', specs: [['ask', 'Bash']] },
  { label: 'allow Bash(x:*)', specs: [['allow', 'Bash(x:*)']] },
  { label: 'ask PowerShell', specs: [['ask', 'PowerShell']] },
  { label: 'allow PowerShell', specs: [['allow', 'PowerShell']] },
];

const LISTS: readonly { readonly label: string; readonly only?: readonly string[] }[] = [{ label: 'none' }, { label: '[Bash]', only: ['Bash'] }, { label: '[PowerShell]', only: ['PowerShell'] }, { label: '[Read]', only: ['Read'] }];

const KEPT: Readonly<Record<string, readonly ToolName[]>> = { none: ['Bash', 'PowerShell'], '[Bash]': ['Bash', 'PowerShell'], '[PowerShell]': ['PowerShell'], '[Read]': [] };

const HIDDEN: Readonly<Record<string, readonly ToolName[]>> = { 'deny Bash': ['Bash', 'PowerShell'], 'deny PowerShell': ['PowerShell'] };

const DECISIONS: Readonly<Record<ToolName, Readonly<Record<string, readonly [Verdict, Verdict]>>>> = {
  Bash: {
    none: ['ask', 'ask'],
    'deny Bash': ['deny', 'deny'],
    'deny PowerShell': ['ask', 'ask'],
    'ask Bash': ['ask', 'ask'],
    'allow Bash(x:*)': ['ask', 'allow'],
    'ask PowerShell': ['ask', 'ask'],
    'allow PowerShell': ['ask', 'ask'],
  },
  PowerShell: {
    none: ['allow', 'allow'],
    'deny Bash': ['deny', 'deny'],
    'deny PowerShell': ['deny', 'deny'],
    'ask Bash': ['ask', 'ask'],
    'allow Bash(x:*)': ['allow', 'allow'],
    'ask PowerShell': ['ask', 'ask'],
    'allow PowerShell': ['allow', 'allow'],
  },
};

const UNRULED: Readonly<Record<ToolName, string>> = { Bash: 'true', PowerShell: 'Get-ChildItem' };

const MATCHING = 'x y';

const BASH_OFFER = { sandbox: 'seatbelt', sandboxNetwork: 'ask', shell: { description: '/fake/bound' } } as const;

const toolsFor = async (tool: ToolName): Promise<AnyTool[]> => [bashToolFor(BASH_OFFER), ...(tool === 'PowerShell' ? [await powerShellTool()] : []), makeTool('Read')];

const snapshotOf = async (tools: readonly AnyTool[], only: readonly string[] | undefined): Promise<ToolSet> => {
  const registry = createToolRegistry();
  for (const tool of tools) registry.register(tool);
  return registry.snapshot(only === undefined ? {} : { only: [...only] });
};

const decisionOf = async (harness: Harness, tools: ToolSet, tool: ToolName, callId: string, command: string, specs: RuleRow['specs']): Promise<Verdict> => {
  const place = await placeFor(harness, rulesOf(harness, specs), { boundKind: 'seatbelt' });
  const [outcome] = await harness.executor.runBatch(await harness.input(tools, [call(callId, tool, { command })], place.extra as never));
  return verdictOf(outcome, place.spawned.length);
};

describe('rules and agent lists name the PowerShell tool by its name or its policy name (㉔B ㉜A ㉝A ㊱m)', () => {
  for (const rule of RULES) {
    for (const list of LISTS) {
      for (const tool of ['Bash', 'PowerShell'] as const) {
        const kept = KEPT[list.label]!.includes(tool);
        const visible = kept && !(HIDDEN[rule.label] ?? []).includes(tool);
        const [unruled, matching] = DECISIONS[tool][rule.label]!;
        const expected = kept ? { visible, unruled, matching } : { visible, unruled: 'absent', matching: 'absent' };
        it(`rule ${rule.label}, agent list ${list.label}, ${tool}: ${JSON.stringify(expected)} (㉔B ㉜A ㉝A)`, async () => {
          const harness = makeHarness();
          const rules = rulesOf(harness, rule.specs);
          const tools = await snapshotOf(await toolsFor(tool), list.only);
          const shown = tools.forModel({ mode: 'manual', rules }).map((definition) => definition.name);
          const present = tools.get(tool) !== undefined;
          expect({
            visible: shown.includes(tool),
            unruled: present ? await decisionOf(harness, tools, tool, 'c-unruled', UNRULED[tool], rule.specs) : 'absent',
            matching: present ? await decisionOf(harness, tools, tool, 'c-matching', MATCHING, rule.specs) : 'absent',
          }).toEqual(expected);
        });
      }
    }
  }
});

describe('deny PowerShell refuses a PowerShell call at decision time (㉝A, plan §2)', () => {
  it('in a late batch, where offered is absent (settleHeld) (㉝A)', async () => {
    const harness = makeHarness();
    const place = await placeFor(harness, rulesOf(harness, [['deny', 'PowerShell']]));
    const outcome = await runOne(harness, await toolSetOf(await powerShellTool()), 'PowerShell', { command: 'Get-ChildItem' }, place.extra);
    expect(outcome).toMatchObject({ kind: 'result', result: { status: 'failed', denial: { source: 'rule', reason: 'denied by rule PowerShell (user: user-settings)' } } });
    expect(place.spawned).toEqual([]);
  });

  it('in a normal batch whose offer was recorded before the rule, the call is refused by the rule (㉝A)', async () => {
    const harness = makeHarness();
    const place = await placeFor(harness, rulesOf(harness, [['deny', 'PowerShell']]));
    const extra = { ...place.extra, offered: { tools: ['PowerShell'], catalog: [] } };
    const outcome = await runOne(harness, await toolSetOf(await powerShellTool()), 'PowerShell', { command: 'Get-ChildItem' }, extra);
    expect(outcome).toMatchObject({ kind: 'result', result: { status: 'failed', denial: { source: 'rule' } } });
    expect(place.spawned).toEqual([]);
  });

  it('in a normal batch offered from the model view, the hidden PowerShell call is refused and never spawned (㉝A)', async () => {
    const harness = makeHarness();
    const rules = rulesOf(harness, [['deny', 'PowerShell']]);
    const place = await placeFor(harness, rules);
    const tools = await toolSetOf(bashToolFor(BASH_OFFER), await powerShellTool());
    const offered = { tools: tools.forModel({ mode: 'manual', rules }).map((definition) => definition.name), catalog: [] };
    expect(offered.tools).toEqual(['Bash']);
    const [outcome] = await harness.executor.runBatch(await harness.input(tools, [call('c1', 'PowerShell', { command: 'Get-ChildItem' })], { ...place.extra, offered } as never));
    expect(outcome).toMatchObject({ kind: 'result', result: { status: 'failed' } });
    expect(place.spawned).toEqual([]);
  });
});

const MANDATED: readonly { readonly rule: RuleRow; readonly unruled: Verdict; readonly matching: Verdict }[] = [
  { rule: { label: 'none', specs: [] }, unruled: 'deny', matching: 'deny' },
  { rule: { label: 'allow PowerShell', specs: [['allow', 'PowerShell']] }, unruled: 'allow', matching: 'allow' },
  { rule: { label: 'allow Bash(x:*)', specs: [['allow', 'Bash(x:*)']] }, unruled: 'deny', matching: 'allow' },
  { rule: { label: 'allow Bash', specs: [['allow', 'Bash']] }, unruled: 'allow', matching: 'allow' },
  { rule: { label: 'deny PowerShell', specs: [['deny', 'PowerShell']] }, unruled: 'deny', matching: 'deny' },
  { rule: { label: 'ask PowerShell', specs: [['ask', 'PowerShell']] }, unruled: 'ask', matching: 'ask' },
];

const mandatedDecisionOf = async (harness: Harness, tools: ToolSet, callId: string, command: string, specs: RuleRow['specs']): Promise<Verdict> => {
  const place = await placeFor(harness, rulesOf(harness, specs), { boundKind: 'seatbelt' });
  const extra = { ...place.extra, mandate: { supersededForms: [], coveredPrograms: [] } };
  const [outcome] = await harness.executor.runBatch(await harness.input(tools, [call(callId, 'PowerShell', { command })], extra as never));
  return verdictOf(outcome, place.spawned.length);
};

describe('allow rules change a PowerShell decision that no rule decides under a mandate (B7 ⑥ ㊱m)', () => {
  for (const { rule, unruled, matching } of MANDATED) {
    it(`rule ${rule.label}: unruled ${unruled}, matching ${matching} (B7 ⑥ ㊱m)`, async () => {
      const harness = makeHarness();
      const tools = await snapshotOf(await toolsFor('PowerShell'), undefined);
      expect({
        unruled: await mandatedDecisionOf(harness, tools, 'c-mandated-unruled', UNRULED.PowerShell, rule.specs),
        matching: await mandatedDecisionOf(harness, tools, 'c-mandated-matching', MATCHING, rule.specs),
      }).toEqual({ unruled, matching });
    });
  }
});

describe('rule text and the policy name reader (㊱m, plan §2)', () => {
  const parse = (text: string) => parseRule(text, { effect: 'deny', origin: 'user', source: 'user-settings', settingsRoot: '/work', home: '/home', cwd: '/work' });

  it('PowerShell(x) is refused at parse with "does not take a specifier" (㊱m)', () => {
    let message = '';
    try {
      parse('PowerShell(x)');
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe('invalid permission rule "PowerShell(x)": PowerShell does not take a specifier');
  });

  it('the bare rule PowerShell parses (㊱m)', () => {
    expect(parse('PowerShell')).toMatchObject({ tool: 'PowerShell', effect: 'deny' });
  });

  it('policyNameOf comes from @momonga/policy and tools re-exports the same function (plan §2)', async () => {
    const { policyNameOf } = await import('@momonga/policy');
    expect(policyNameOf).toBe(toolsPolicyNameOf);
    expect(policyNameOf({ name: 'PowerShell', policyName: 'Bash', kind: 'execute', sideEffect: 'exec', subjectKind: 'command' })).toBe('Bash');
    expect(policyNameOf({ name: 'Read', kind: 'read', sideEffect: 'read_only' })).toBe('Read');
  });

  it('TOOL_NAMES includes PowerShell (㊱m)', async () => {
    const { TOOL_NAMES } = await import('@momonga/protocol');
    expect(TOOL_NAMES.includes('PowerShell')).toBe(true);
  });
});
