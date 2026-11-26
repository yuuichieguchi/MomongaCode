import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EMPTY_PROTECTED_SET, ruleEnforcementOf } from '@momonga/foundation';
import type { ProtectedSet } from '@momonga/foundation';
import { computeFileRules, decide, parseRule } from '@momonga/policy';
import type { CommandSyntax, Decision, PermissionRule, PolicyTool, RuleEffect } from '@momonga/policy';
import type { PermissionMode } from '@momonga/protocol';
import { TEST_SEARCH_PATH, createTempDir, fakePolicyFilesystem, isWritableFor, protectedSetWith, testProbes, testSecretLocations } from '@momonga/testkit';
import { installedPowerShellGrammarBytes } from '../../../../scripts/powershell-grammar-assets.ts';
import { loadPowerShellGrammar } from '../../src/powershell/grammar.ts';
import { installPowerShellAnalysis } from '../../src/powershell/install.ts';

const BASH_TOOL: PolicyTool = { name: 'Bash', kind: 'execute', sideEffect: 'exec', subjectKind: 'command' };

const BOTH: readonly CommandSyntax[] = ['powershell-core', 'powershell-desktop'];

const MODES: readonly PermissionMode[] = ['manual', 'auto', 'bypassPermissions'];

const BY_USER = '(user: user-settings)';

const SANDBOXED = 'PowerShell commands that no rule matches run inside the sandbox';

type Picked = { kind: Decision['kind']; source: Decision['source']; reason: string; humanOnly?: true; denial?: string; rule?: string };

type RuleSpec = readonly [RuleEffect, string];

let root: string;
let project: string;
let realProject: string;
let home: string;
let guarded: ProtectedSet;

beforeAll(async () => {
  installPowerShellAnalysis(await loadPowerShellGrammar(installedPowerShellGrammarBytes()));
  root = createTempDir();
  project = path.join(root, 'project');
  home = path.join(root, 'home');
  for (const directory of [project, home, path.join(home, '.ssh')]) fs.mkdirSync(directory, { mode: 0o700 });
  realProject = fs.realpathSync(project);
  guarded = protectedSetWith([project], [path.join(project, 'protected.txt')]);
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const ruleOf = ([effect, text]: RuleSpec): PermissionRule => parseRule(text, { effect, origin: 'user', source: 'user-settings', settingsRoot: project, home, cwd: project });

const decideWith = async (command: string, syntax: CommandSyntax, mode: PermissionMode, specs: readonly RuleSpec[], protectedSet: ProtectedSet = EMPTY_PROTECTED_SET): Promise<Decision> => {
  const rules = specs.map(ruleOf);
  return decide({
    secretLocations: testSecretLocations(home),
    tool: BASH_TOOL,
    subject: { kind: 'command', tool: 'Bash', command, syntax },
    mode,
    rules,
    roots: [project],
    home,
    cwd: project,
    fs: fakePolicyFilesystem(),
    searchPath: TEST_SEARCH_PATH,
    isWritable: isWritableFor([project]),
    protectedSet,
    fileRules: await computeFileRules(rules, [project], null, ruleEnforcementOf('none'), testProbes()),
  });
};

const pick = (decision: Decision): Picked => ({
  kind: decision.kind,
  source: decision.source,
  reason: decision.reason,
  ...(decision.humanOnly === undefined ? {} : { humanOnly: decision.humanOnly }),
  ...(decision.kind === 'deny' ? { denial: decision.denial } : {}),
  ...(decision.rule === undefined ? {} : { rule: decision.rule.text }),
});

const decidedAs = async (command: string, syntax: CommandSyntax, mode: PermissionMode, specs: readonly RuleSpec[], protectedSet?: ProtectedSet): Promise<Picked> => pick(await decideWith(command, syntax, mode, specs, protectedSet));

const crossed = (commands: readonly string[]): Array<[CommandSyntax, string]> => BOTH.flatMap((syntax) => commands.map((command): [CommandSyntax, string] => [syntax, command]));

const PROTECTED_ASK = (): Picked => ({ kind: 'ask', source: 'protected', humanOnly: true, reason: `writing to protected path ${path.join(realProject, 'protected.txt')} requires approval` });

const SECRET_READ_DENY = (): Picked => ({
  kind: 'deny',
  source: 'protected',
  denial: 'mode',
  reason: `reading ${path.join(home, '.ssh', 'id_rsa')} is denied in every permission mode: it is inside ~/.ssh, a secret location`,
});

const GIT_PUSH_ASK: readonly RuleSpec[] = [['ask', 'Bash(git push:*)']];

describe('(R3a ⑫B) a command written with backticks or quoted parts is decided as the command PowerShell runs', () => {
  it.each(BOTH)('(R3a ⑫B) under %s "git push" is asked by ask Bash(git push:*) in manual and auto, and overridden in bypassPermissions', async (syntax) => {
    const asked: Picked = { kind: 'ask', source: 'rule', reason: `approval required by rule Bash(git push:*) ${BY_USER}`, rule: 'Bash(git push:*)' };
    expect(await decidedAs('git push', syntax, 'manual', GIT_PUSH_ASK)).toEqual(asked);
    expect(await decidedAs('git push', syntax, 'auto', GIT_PUSH_ASK)).toEqual(asked);
    expect(await decidedAs('git push', syntax, 'bypassPermissions', GIT_PUSH_ASK)).toEqual({ kind: 'allow', source: 'mode', reason: `bypassPermissions mode overrides ask rule Bash(git push:*) ${BY_USER}` });
  });

  it.each(crossed(['git pu`sh', 'git p"u"sh', "git p'u'sh", 'g`it push', 'g"i"t push']))('(R3a ⑫B) under %s %j is decided by ask Bash(git push:*) as "git push" is, in manual, auto and bypassPermissions', async (syntax, command) => {
    for (const mode of MODES) {
      expect({ mode, decision: await decidedAs(command, syntax, mode, GIT_PUSH_ASK) }).toEqual({ mode, decision: await decidedAs('git push', syntax, mode, GIT_PUSH_ASK) });
    }
  });

  it.each(BOTH)('(R3a ⑫B ⑮B) under %s "Set-Content protected.txt x" is the protected ask in manual, auto and bypassPermissions', async (syntax) => {
    for (const mode of MODES) {
      expect({ mode, decision: await decidedAs('Set-Content protected.txt x', syntax, mode, [], guarded) }).toEqual({ mode, decision: PROTECTED_ASK() });
    }
  });

  it.each(crossed(['Set-Content -`Path protected.txt x', 'Set-Content ./"protected.txt" x', "Set-Content ./'protected.txt' x", 'Set-Content protected.t`xt x']))('(R3a ⑫B ⑮B) under %s %j is decided as "Set-Content protected.txt x" is, in manual, auto and bypassPermissions', async (syntax, command) => {
    for (const mode of MODES) {
      expect({ mode, decision: await decidedAs(command, syntax, mode, [], guarded) }).toEqual({ mode, decision: await decidedAs('Set-Content protected.txt x', syntax, mode, [], guarded) });
    }
  });
});

describe('(R3b ⑮B) an argument left after named binding binds to the next positional parameter', () => {
  it.each(BOTH)('(R3b ⑮B) under %s "Select-String foo ~/.ssh/id_rsa" is the secret-location deny in manual, auto and bypassPermissions', async (syntax) => {
    for (const mode of MODES) {
      expect({ mode, decision: await decidedAs('Select-String foo ~/.ssh/id_rsa', syntax, mode, []) }).toEqual({ mode, decision: SECRET_READ_DENY() });
    }
  });

  it.each(crossed(['Select-String -Pattern foo ~/.ssh/id_rsa', 'Select-String ~/.ssh/id_rsa -Pattern foo', 'Select-String -Pattern:foo ~/.ssh/id_rsa']))('(R3b ⑮B) under %s %j is decided as "Select-String foo ~/.ssh/id_rsa" is, in manual, auto and bypassPermissions', async (syntax, command) => {
    for (const mode of MODES) {
      expect({ mode, decision: await decidedAs(command, syntax, mode, []) }).toEqual({ mode, decision: await decidedAs('Select-String foo ~/.ssh/id_rsa', syntax, mode, []) });
    }
  });
});

const NAME_DENY: readonly RuleSpec[] = [['deny', 'Bash(rm*)'], ['deny', 'Bash(iex*)']];

describe('(R10a ⑭B) the text a rule matches starts at the command name as written', () => {
  it.each(crossed(['rm foo', 'iex foo']))('(R10a ⑭B) under %s %j is denied by its glob rule in manual, auto and bypassPermissions', async (syntax, command) => {
    const rule = command.startsWith('rm') ? 'Bash(rm*)' : 'Bash(iex*)';
    for (const mode of MODES) {
      expect({ mode, decision: await decidedAs(command, syntax, mode, NAME_DENY) }).toEqual({ mode, decision: { kind: 'deny', source: 'rule', denial: 'rule', reason: `denied by rule ${rule} ${BY_USER}`, rule } });
    }
  });

  it.each(
    BOTH.flatMap((syntax) =>
      [
        ['& rm foo', 'rm foo'],
        ["& 'rm' foo", 'rm foo'],
        ['& "rm" foo', 'rm foo'],
        ['&rm foo', 'rm foo'],
        ['. rm foo', 'rm foo'],
        ['& iex foo', 'iex foo'],
      ].map(([command, plain]): [CommandSyntax, string, string] => [syntax, command as string, plain as string]),
    ),
  )('(R10a ⑭B) under %s %j is denied as %j is, in manual, auto and bypassPermissions', async (syntax, command, plain) => {
    for (const mode of MODES) {
      expect({ mode, decision: await decidedAs(command, syntax, mode, NAME_DENY) }).toEqual({ mode, decision: await decidedAs(plain, syntax, mode, NAME_DENY) });
    }
  });

  it.each(crossed(['Remove-Item foo', 'ri foo', 'del foo']))('(R10a ⑭B) under %s %j is not matched by the glob rule Bash(rm*), so it runs inside the sandbox', async (syntax, command) => {
    expect(await decidedAs(command, syntax, 'manual', [['deny', 'Bash(rm*)']])).toEqual({ kind: 'allow', source: 'mode', reason: SANDBOXED });
  });
});

describe('(⑫B unsupported) a group that starts with a quoted string and continues without whitespace is unreadable', () => {
  it.each(crossed(["Copy-Item '.env'C:\\tmp\\out", 'git "a"b']))('(⑫B unsupported) under %s %j is the ordinary unreadable ask in manual', async (syntax, command) => {
    expect(await decidedAs(command, syntax, 'manual', [])).toEqual({ kind: 'ask', source: 'mode', reason: 'shell commands require approval' });
  });

  it.each(BOTH)("(⑫B ㉗A) a member access on a quoted string is a run-time value: under %s \"Set-Content 'x'.txt y\" is decided as \"Set-Content $p y\" is, in manual", async (syntax) => {
    const sandboxed: Picked = { kind: 'allow', source: 'mode', reason: SANDBOXED };
    expect(await decidedAs("Set-Content 'x'.txt y", syntax, 'manual', [])).toEqual(sandboxed);
    expect(await decidedAs('Set-Content $p y', syntax, 'manual', [])).toEqual(sandboxed);
  });
});

describe('(R3e ⑮B ㊱a) the redirect target of an unreadable PowerShell command is read with PowerShell quoting', () => {
  it.each(BOTH)('(R3e ⑮B ㊱a) under %s "echo hi --% > ~/.ssh/authorized_keys" is the secret-location deny in bypassPermissions', async (syntax) => {
    expect(await decidedAs('echo hi --% > ~/.ssh/authorized_keys', syntax, 'bypassPermissions', [])).toEqual({
      kind: 'deny',
      source: 'protected',
      denial: 'mode',
      reason: `writing to ${path.join(home, '.ssh', 'authorized_keys')} is denied in every permission mode: it is inside ~/.ssh, a secret location`,
    });
  });

  it.each(crossed(['echo hi --% > "~/.ssh/authorized_keys"', "echo hi --% > '~/.ssh/authorized_keys'"]))('(R3e ⑮B ㊱a) under %s %j is decided as the unquoted target is, in bypassPermissions', async (syntax, command) => {
    expect(await decidedAs(command, syntax, 'bypassPermissions', [])).toEqual(await decidedAs('echo hi --% > ~/.ssh/authorized_keys', syntax, 'bypassPermissions', []));
  });

  const SECRET_WRITE_DENY = (): Picked => ({
    kind: 'deny',
    source: 'protected',
    denial: 'mode',
    reason: `writing to ${path.join(home, '.ssh', 'authorized_keys')} is denied in every permission mode: it is inside ~/.ssh, a secret location`,
  });

  const QUOTED_ABSOLUTE_FORMS: ReadonlyArray<readonly [tag: string, form: string]> = [
    ['(S1)', "echo hi --% > '<path>'y"],
    ['(S2)', 'echo x > “<path>”'],
    ['(S2)', 'echo x > ‘<path>’'],
  ];

  it.each(BOTH.flatMap((syntax) => QUOTED_ABSOLUTE_FORMS.map(([tag, form]) => [tag, syntax, form] as const)))('%s under %s %j with the absolute ~/.ssh/authorized_keys path is the secret-location deny in manual, auto and bypassPermissions', async (_tag, syntax, form) => {
    const command = form.replace('<path>', path.join(home, '.ssh', 'authorized_keys'));
    for (const mode of MODES) {
      expect({ mode, decision: await decidedAs(command, syntax, mode, []) }).toEqual({ mode, decision: SECRET_WRITE_DENY() });
    }
  });

  it.each(BOTH.flatMap((syntax) => QUOTED_ABSOLUTE_FORMS.map(([tag, form]) => [tag, syntax, form] as const)))('%s under %s %j with the absolute path of protected.txt is the protected ask in manual, auto and bypassPermissions', async (_tag, syntax, form) => {
    const command = form.replace('<path>', path.join(project, 'protected.txt'));
    for (const mode of MODES) {
      expect({ mode, decision: await decidedAs(command, syntax, mode, [], guarded) }).toEqual({ mode, decision: PROTECTED_ASK() });
    }
  });

  it.each(BOTH)('(S1 ㉗A) under %s "echo hi --% > protected.txt" keeps no relative target of an unreadable command, so it is the ordinary unreadable ask in manual and the bypassPermissions allow', async (syntax) => {
    expect(await decidedAs('echo hi --% > protected.txt', syntax, 'manual', [], guarded)).toEqual({ kind: 'ask', source: 'mode', reason: 'shell commands require approval' });
    expect(await decidedAs('echo hi --% > protected.txt', syntax, 'bypassPermissions', [], guarded)).toEqual({ kind: 'allow', source: 'mode', reason: 'bypassPermissions mode allows everything not explicitly denied' });
  });
});

describe('(R3c ⑮B ㉗A) a moving or unreadable statement redirecting into a protected file carries the protected finding', () => {
  it.each(crossed(['cd . > protected.txt', '.\\s.ps1 > protected.txt']))('(R3c ⑮B ㉗A) under %s %j is the protected ask in manual, auto and bypassPermissions', async (syntax, command) => {
    for (const mode of MODES) {
      expect({ mode, decision: await decidedAs(command, syntax, mode, [], guarded) }).toEqual({ mode, decision: PROTECTED_ASK() });
    }
  });

  it.each(crossed(['& .\\s.ps1 > protected.txt', '. .\\s.ps1 > protected.txt']))('(R3c ⑮B) under %s %j is the protected ask in manual, auto and bypassPermissions', async (syntax, command) => {
    for (const mode of MODES) {
      expect({ mode, decision: await decidedAs(command, syntax, mode, [], guarded) }).toEqual({ mode, decision: PROTECTED_ASK() });
    }
  });

  it.each(BOTH)('(R3c ⑮B ㉗A) under %s "echo (cd x) > protected.txt" moves before the redirect is bound, so the redirect gives no protected finding and the command runs inside the sandbox in manual', async (syntax) => {
    expect(await decidedAs('echo (cd x) > protected.txt', syntax, 'manual', [], guarded)).toEqual({ kind: 'allow', source: 'mode', reason: SANDBOXED });
  });

  it.each(BOTH)('(R3c ⑮B ㉗A) under %s "echo { cd x } > protected.txt" is the protected ask in manual, auto and bypassPermissions: a script block argument is not evaluated', async (syntax) => {
    for (const mode of MODES) {
      expect({ mode, decision: await decidedAs('echo { cd x } > protected.txt', syntax, mode, [], guarded) }).toEqual({ mode, decision: PROTECTED_ASK() });
    }
  });

  it.each(crossed(['iex $x > protected.txt', '& $cmd > protected.txt']))('(R3c ⑮B ㉗A) under %s %j is the protected ask in manual, auto and bypassPermissions', async (syntax, command) => {
    for (const mode of MODES) {
      expect({ mode, decision: await decidedAs(command, syntax, mode, [], guarded) }).toEqual({ mode, decision: PROTECTED_ASK() });
    }
  });
});
